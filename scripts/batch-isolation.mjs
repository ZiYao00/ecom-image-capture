// Explicit, input-scoped isolation after a verified Eagle service generation
// change. The held product remains incomplete and no old write is replayed.
// This is not proof that an earlier slot was never submitted.
import {readFileSync,existsSync,readdirSync,lstatSync,realpathSync} from 'node:fs';
import {join,resolve,dirname,basename} from 'node:path';
import {execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {createHash} from 'node:crypto';
import {readRegistry} from './capture-store.mjs';
import {inspectLock,lockPath} from './lock-health.mjs';
import {buildLegacyRecoveryPlan} from './v3-recovery-core.mjs';
import {eagleArchiveRpc,ensureEagleProductFolders,ECOM_ARCHIVE_ROOT} from './eagle-archive.mjs';
import {createV3ReadbackRpc} from './v3-web-readback.mjs';
import {listFolderItems,hashEagleFile} from './eagle-current.mjs';
import {normalizeCdnImageVariant} from './capture-policy.mjs';
const idOk=id=>/^\d{8,16}$/.test(String(id||''));
const sha=b=>createHash('sha256').update(b).digest('hex');
const samePath=(a,b)=>resolve(a).toLowerCase()===resolve(b).toLowerCase();
const timestamp=x=>{const t=Date.parse(x);if(!Number.isFinite(t))throw Error('Invalid terminal attempt timestamp');return t};
const canonicalFile=(root,file,folder)=>{
 const p=resolve(file),base=join(resolve(root),'data',folder);
 if(!samePath(dirname(p),base)||!samePath(realpathSync(p),p)||!lstatSync(p).isFile()||lstatSync(p).isSymbolicLink())
  throw Error('Invalid isolation journal path');
 return p;
};
export function validateRestartEpoch(epoch,finishedAt){
 const ended=timestamp(finishedAt);
 if(!Array.isArray(epoch?.owners)||epoch.owners.length!==2||
    !Array.isArray(epoch?.processes)||!epoch.processes.length)
  throw Error('Eagle listener/process identity incomplete');
 const owners=epoch.owners.slice().sort((a,b)=>a.port-b.port);
 const processes=epoch.processes.slice().sort((a,b)=>a.pid-b.pid);
 if(owners.map(x=>x.port).join(',')!=='41595,41596'||
    owners.some(x=>x.name.toLowerCase()!=='eagle'||x.responding!==true||timestamp(x.startUtc)<=ended||
      !processes.some(p=>p.pid===x.pid&&p.startUtc===x.startUtc))||
    processes.some(x=>!Number.isSafeInteger(x.pid)||x.pid<1||x.name.toLowerCase()!=='eagle'||
      x.responding!==true||timestamp(x.startUtc)<=ended))
  throw Error('No verified post-attempt Eagle process generation');
 // Only API endpoint ownership is the stable service generation identity.
 // Additional helper processes may start without changing either listener.
 return owners.map(x=>({port:x.port,pid:x.pid,startUtc:x.startUtc}));
}
export function readEagleEpoch(){
 if(process.platform!=='win32')throw Error('Isolation epoch check requires local Windows');
 const exe=join(process.env.SystemRoot||'C:\\Windows','System32','WindowsPowerShell','v1.0','powershell.exe');
 const command='[Console]::OutputEncoding=[System.Text.Encoding]::UTF8; $ErrorActionPreference="Stop"; '+
  '$ps=@(Get-Process -Name Eagle | ForEach-Object {[PSCustomObject]@{pid=$_.Id;name=$_.ProcessName;startUtc=$_.StartTime.ToUniversalTime().ToString("o");responding=$_.Responding}}); '+
  '$os=@(Get-NetTCPConnection -State Listen -LocalPort 41595,41596 | ForEach-Object {$p=Get-Process -Id $_.OwningProcess;[PSCustomObject]@{port=$_.LocalPort;pid=$p.Id;name=$p.ProcessName;startUtc=$p.StartTime.ToUniversalTime().ToString("o");responding=$p.Responding}}); '+
  '[PSCustomObject]@{owners=$os;processes=$ps}|ConvertTo-Json -Depth 4 -Compress';
 return JSON.parse(execFileSync(exe,['-NoProfile','-NonInteractive','-Command',command],{
  encoding:'utf8',windowsHide:true,timeout:15000,maxBuffer:256*1024}).trim());
}
export function terminalPriorEvidence({productId,receipt,receiptBytes,journal,row}){
 if(!idOk(productId)||receipt?.productId!==productId||journal?.status!=='partial'||
    journal.engine!=='v2'||journal.halt?.productId!==productId||
    row?.productId!==productId||row.status!=='needs_read_only_recovery'||
    journal.halt.status!==row.status||!journal.libraryPath||
    receipt.phase!=='incomplete'||receipt.eagle!=='partially_verified')
  throw Error('Prior failure is not a terminal V2 transport incident');
 const end=timestamp(journal.completedAt),rowEnd=timestamp(row.finishedAt);
 if(rowEnd>end||end-rowEnd>60000||timestamp(row.startedAt)>rowEnd)
  throw Error('Prior failure does not have a terminal attempt boundary');
 const last=receipt.eagleBatches?.at(-1);
 if(last?.status!=='partial'||last.failureStage!=='item_add'||last.outcomeUncertain!==true||last.halted!==true)
  throw Error('Prior item_add uncertainty is not durably recorded');
 const plan=buildLegacyRecoveryPlan(receipt,receiptBytes);
 if(!plan.slots.some(x=>x.kind==='historical_uncertain')||
    !plan.slots.some(x=>x.kind==='historical_verified'))
  throw Error('Prior failure does not have verifiable protected slots');
 const heldSources=[...new Set(receipt.images.filter((s,i)=>plan.slots[i].kind!=='unsubmitted').map(s=>normalizeCdnImageVariant(s.url)))].sort();
 return {receiptSha256:plan.receiptSha256,finishedAt:journal.completedAt,libraryPath:journal.libraryPath,
  protected:plan.slots.filter(x=>x.kind!=='unsubmitted').length,
  verified:plan.slots.filter(x=>x.kind==='historical_verified').length,heldSources,plan};
}
function readPrior(root,id,excludedJournal=null,expectedChildPid=null){
 if(!idOk(id))throw Error('Invalid held product ID');
 const folder=join(root,'data','batches'),files=readdirSync(folder).filter(n=>/^batch-.*\.json$/.test(n));
 const unresolved=[];
 for(const name of files){
  const file=join(folder,name);
  if(excludedJournal&&samePath(file,excludedJournal))continue;
  const raw=readFileSync(file),j=JSON.parse(raw);
  if(!Array.isArray(j.items))throw Error('Malformed historical batch journal');
  for(const row of j.items.filter(x=>x.productId===id&&['invoking_capture','invoking_recovery','invoking_finalize','needs_read_only_recovery','needs_browser_safe_resume'].includes(x.status)&&x.zeroWriteLocalScan!==true))
   unresolved.push({file,raw,j,row});
 }
 if(unresolved.length!==1)throw Error('Prior unresolved attempt is not unique');
 const {file,raw,j,row}=unresolved[0],rfile=join(root,'data','runs','stable-'+id,'receipt.json');
 const bytes=readFileSync(rfile),receipt=JSON.parse(bytes);
 const registry=readRegistry(root).products[id],child=inspectLock(root,'workflow-child');
 if(registry?.workflowStatus!=='incomplete'||registry?.skuId!==receipt.skuId||
    existsSync(join(root,'data','v3-jobs',id+'.json'))||existsSync(join(root,'data','v3-jobs',id+'.events.jsonl'))||
    inspectLock(root,id).status!=='absent'||(expectedChildPid===null?child.status!=='absent':child.status!=='active'||child.pid!==expectedChildPid)||
    existsSync(join(lockPath(root,'workflow'),'review.json')))
  throw Error('Held product or workflow has active/unverified state');
 const evidence=terminalPriorEvidence({productId:id,receipt,receiptBytes:bytes,journal:j,row});
 return {receipt,evidence,journalFile:basename(file),journalSha256:sha(raw)};
}
async function folderSnapshot(cfg,prior){
 const {receipt,evidence}=prior;
 const rpc=(name,args)=>eagleArchiveRpc(cfg.eagleMcpUrl,name,args);
 const app=await rpc('get_app_info',{});
 if(!app?.libraryPath||!samePath(app.libraryPath,evidence.libraryPath))throw Error('Held Eagle library changed');
 const folders=await ensureEagleProductFolders({rpc,productId:receipt.productId,
  rootName:cfg.eagleArchiveRootName||ECOM_ARCHIVE_ROOT,apply:false});
 if(!folders||['root','product','main','detail'].some(k=>folders[k]!==receipt.folderIds?.[k]))
  throw Error('Held product folder identity changed');
 const readRpc=createV3ReadbackRpc({eagleMcpUrl:cfg.eagleMcpUrl,libraryPath:app.libraryPath});
 const rows=[];
 for(const category of ['main','detail']){
  const found=await listFolderItems(readRpc,folders[category]);
  for(const item of found){
   if(!item.folders?.includes(folders[category]))throw Error('Held folder membership unverified');
   const proof=await hashEagleFile(item);
   if(!proof?.sha256||!proof.bytes)throw Error('Held physical source unavailable');
   rows.push({category,itemId:item.id,name:item.name,sha256:proof.sha256,bytes:proof.bytes});
  }
 }
 rows.sort((a,b)=>(a.category+':'+a.itemId).localeCompare(b.category+':'+b.itemId));
 if(!rows.length||new Set(rows.map(x=>x.category+':'+x.itemId)).size!==rows.length||
    receipt.images.filter(s=>s.verified===true).some(s=>!rows.some(r=>r.category===s.category&&r.itemId===s.itemId&&r.sha256===s.sha256)))
  throw Error('Held physical sources no longer preserve verified prefix');
 return {folderSha256:sha(JSON.stringify(rows)),physicalCount:rows.length};
}
function assertLocalApi(cfg){
 if(cfg.eagleMcpUrl!=='http://127.0.0.1:41596/mcp')
  throw Error('Isolation requires the verified local Eagle MCP and Web API');
}
export async function inspectPriorHold({root,cfg,productId,entries,inputSha256,expected=null,excludedJournal=null,
 epochReader=readEagleEpoch,snapshotReader=folderSnapshot,priorReader=readPrior}){
 assertLocalApi(cfg);
 const lock=inspectLock(root,'workflow');
 if(lock.status!=='absent'&&(lock.status!=='active'||!process.env.ECOM_WORKFLOW_LEASE||lock.token!==process.env.ECOM_WORKFLOW_LEASE))throw Error('Isolation workflow ownership unverified');
 const ids=entries.map(x=>x.productId);
 if(!idOk(productId)||!ids.length||ids.some(x=>!idOk(x)||x===productId)||
    new Set(ids).size!==ids.length||!/^[a-f0-9]{64}$/.test(inputSha256||''))
  throw Error('Isolation is limited to a separate explicit batch input');
 const prior=priorReader(root,productId,excludedJournal);
 const a=validateRestartEpoch(epochReader(),prior.evidence.finishedAt);
 const first=await snapshotReader(cfg,prior),second=await snapshotReader(cfg,prior);
 const b=validateRestartEpoch(epochReader(),prior.evidence.finishedAt);
 if(JSON.stringify(a)!==JSON.stringify(b)||JSON.stringify(first)!==JSON.stringify(second))
  throw Error('Held service or physical target changed during isolation check');
 const proof={schemaVersion:1,status:'held_incomplete',productId,inputSha256,allowedProductIds:ids,
  receiptSha256:prior.evidence.receiptSha256,journalFile:prior.journalFile,journalSha256:prior.journalSha256,
  finishedAt:prior.evidence.finishedAt,libraryPath:prior.evidence.libraryPath,epoch:a,
  protected:prior.evidence.protected,verified:prior.evidence.verified,heldSources:prior.evidence.heldSources,
  ...first,noHistoricalReplay:true};
 if(expected&&JSON.stringify(expected)!==JSON.stringify(proof))
  throw Error('Held product isolation evidence changed; stop this batch');
 return proof;
}
function checkedJournal(root,file){
 const path=canonicalFile(root,file,'batches');
 if(!/^batch-.*\.json$/.test(basename(path)))throw Error('Invalid isolation batch journal name');
 const j=JSON.parse(readFileSync(path,'utf8'));
 const lock=inspectLock(root,'workflow');
 if(j.status!=='running'||j.engine!=='v2'||j.isolation?.status!=='held_incomplete'||
    lock.status!=='active'||!process.env.ECOM_WORKFLOW_LEASE||lock.token!==process.env.ECOM_WORKFLOW_LEASE||
    existsSync(join(lockPath(root,'workflow'),'review.json')))
  throw Error('Isolation journal does not have an active verified coordinator');
 return {j,path};
}
export function assertSelectionDisjoint(proposed,heldSources){
 if(!Array.isArray(heldSources)||!heldSources.length)throw Error('Missing held submitted-source identities');
 const held=new Set(heldSources);
 if(proposed.some(x=>held.has(normalizeCdnImageVariant(x.url))))
  throw Error('New product shares an unresolved prior submitted source; stop before Eagle writes');
}
export async function assertIsolatedSelection(root,file,productId,proposed){
 const {j,path}=checkedJournal(root,file),hold=j.isolation;
 if(!idOk(hold.productId)||!/^batch-[a-zA-Z0-9-]+\.json$/.test(hold.journalFile)||!hold.allowedProductIds.includes(productId)||!j.items.some(x=>x.productId===productId&&x.status==='invoking_capture')||inspectLock(root,'workflow-child').pid!==process.pid||inspectLock(root,productId).pid!==process.pid)
  throw Error('Product is not authorized by the isolated batch journal');
 // This check runs while the single capture worker owns workflow-child.
 const heldReceipt=readFileSync(join(root,'data','runs','stable-'+hold.productId,'receipt.json'));
 const historical=readFileSync(join(root,'data','batches',hold.journalFile));
 if(sha(heldReceipt)!==hold.receiptSha256||sha(historical)!==hold.journalSha256)
  throw Error('Held historical evidence changed before Eagle writes');
 assertSelectionDisjoint(proposed,hold.heldSources);
 const cfg=JSON.parse(readFileSync(join(root,'config','local.json'),'utf8'));
 await inspectPriorHold({root,cfg,productId:hold.productId,entries:j.items,inputSha256:j.inputSha256,expected:hold,excludedJournal:path,priorReader:(r,i,e)=>readPrior(r,i,e,process.pid)});
}
async function main(){
 const [mode,file]=process.argv.slice(2);
 if(mode!=='--guard'||!file||process.argv.length!==4)throw Error('Usage: batch-isolation.mjs --guard <runningJournal>');
 const root=resolve(dirname(fileURLToPath(import.meta.url)),'..'),{j,path}=checkedJournal(root,file);
 const cfg=JSON.parse(readFileSync(join(root,'config','local.json'),'utf8'));
 const proof=await inspectPriorHold({root,cfg,productId:j.isolation.productId,entries:j.items,inputSha256:j.inputSha256,
   expected:j.isolation,excludedJournal:path});
 console.log(JSON.stringify({status:'hold_verified',productId:proof.productId,physicalCount:proof.physicalCount}));
}
if(process.argv[1]&&samePath(process.argv[1],fileURLToPath(import.meta.url)))
 main().catch(error=>{console.log(JSON.stringify({status:'needs_review',error:String(error.message||error)}));process.exitCode=2});
