// Explicit same-directory Eagle library rename. Never moves or writes an Eagle
// file, rewrites a historical receipt, or implicitly accepts a different library.
import {existsSync,readFileSync,writeFileSync,mkdirSync,realpathSync,statSync} from 'node:fs';
import {resolve,dirname,basename,join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {createHash,randomUUID} from 'node:crypto';
const norm=p=>typeof p==='string'&&p.length?resolve(p).toLowerCase():null;
const sha=x=>createHash('sha256').update(x).digest('hex');
const json=JSON.stringify;
function identity(path){const st=statSync(realpathSync(path),{bigint:true});if(!st.isDirectory())throw Error('Library root is not a directory');return {dev:String(st.dev),ino:String(st.ino),birthtimeNs:String(st.birthtimeNs)}}
function proofPath(root,from,to){return join(root,'data','reconciliations','library-rename-'+sha(json([norm(from),norm(to)])) + '.json')}
export function sameLibraryBinding(root,stored,active){
  if(!norm(stored)||!norm(active))return false;
  if(norm(stored)===norm(active))return true;
  try{
    const file=proofPath(root,stored,active);
    if(!existsSync(file)||existsSync(stored)||!existsSync(active))return false;
    const proof=JSON.parse(readFileSync(file,'utf8'));
    return proof.schemaVersion===1&&proof.status==='complete'&&norm(proof.from)===norm(stored)&&norm(proof.to)===norm(active)&&
      norm(realpathSync(active))===norm(active)&&proof.matched>0&&proof.changed===0&&
      json(proof.rootIdentity)===json(identity(active));
  }catch{return false}
}
export function validateRenameRows(oldRows,newRows,expectedMissing=[]){
  if(!Array.isArray(oldRows)||!oldRows.length||!Array.isArray(newRows)||!Array.isArray(expectedMissing)||new Set(expectedMissing).size!==expectedMissing.length)
    throw Error('Missing relocation proof inventory');
  const byId=new Map(newRows.map(r=>[r.id,r])),missing=[],changed=[];
  if(byId.size!==newRows.length||new Set(oldRows.map(r=>r.id)).size!==oldRows.length)throw Error('Duplicate relocation inventory IDs');
  let matched=0;
  for(const old of oldRows){
    const now=byId.get(old.id);
    if(!now){missing.push(old.id);continue}
    if(!old.signature||old.signature!==now.signature||old.sha256!==now.sha256||old.name!==now.name||old.size!==now.size){changed.push(old.id);continue}
    matched++;
  }
  if(changed.length||matched<1||matched/oldRows.length<0.95||json(missing.slice().sort())!==json(expectedMissing.slice().sort()))
    throw Error('Library rename evidence differs: matched='+matched+' changed='+changed.length+' missing='+missing.join(','));
  return {matched,missing:missing.sort(),changed:0,oldRows:oldRows.length,newRows:newRows.length};
}
async function main(){
  const root=resolve(dirname(fileURLToPath(import.meta.url)),'..');
  const [mode,fromArg,toArg,missingArg='',resumeNonce=null]=process.argv.slice(2),from=resolve(fromArg||'.'),to=resolve(toArg||'.');
  if(!['--check','--apply'].includes(mode)||!fromArg||!toArg||process.argv.length>7||(resumeNonce!==null&&(mode!=='--apply'||!(/^[a-f0-9-]{36}$/.test(resumeNonce))))||
     norm(from)===norm(to)||norm(dirname(from))!==norm(dirname(to))||
     !from.toLowerCase().endsWith('.library')||!to.toLowerCase().endsWith('.library')||existsSync(from)||
     !existsSync(to)||norm(realpathSync(to))!==norm(to))
    throw Error('Expected explicit same-parent renamed library; old path absent, current canonical path present');
  const expectedMissing=missingArg?missingArg.split(','):[];
  if(expectedMissing.some(x=>!(/^[A-Za-z0-9_-]{8,64}$/.test(x))))throw Error('Invalid expected missing ID list');
  const {eagleArchiveRpc}=await import('./eagle-archive.mjs');
  const {holdWorkflowLock}=await import('./workflow-lock.mjs');
  const {openFingerprintDatabase,listWebApiItems,makeIndexRows,imageItem,physicalImagePath,physicalSignature,assertFingerprintInventory}=await import('./v3-fingerprint.mjs');
  const {DatabaseSync,backup}=await import('node:sqlite');
  const cfg=JSON.parse(readFileSync(join(root,'config','local.json'),'utf8')),rpc=(n,a)=>eagleArchiveRpc(cfg.eagleMcpUrl,n,a);
  if(mode==='--apply')holdWorkflowLock(root);
  const file=join(root,'data','fingerprints','v3-eagle.sqlite'),proofFile=proofPath(root,from,to),rootIdentity=identity(to);
  if(existsSync(proofFile))throw Error('Relocation proof already exists; do not replay');
  const guard=async()=>{const app=await rpc('get_app_info',{});if(norm(app.libraryPath)!==norm(to)||existsSync(from)||json(identity(to))!==json(rootIdentity))throw Error('Active Eagle library changed');};
  const list=async()=>{await guard();return listWebApiItems();};
  await guard();
  const old=new DatabaseSync(file,{readOnly:true});
  let previous,oldInfo;
  try{
    oldInfo=Object.fromEntries(old.prepare('SELECT key,value FROM meta').all().map(x=>[x.key,x.value]));
    if(norm(oldInfo.libraryPath)!==norm(from)||!oldInfo.activeGeneration)throw Error('Old index is not bound to the specified previous library');
    previous=old.prepare('SELECT item_id AS id,sha256,size,ext,name,width,height,mtime,folders,signature FROM images WHERE generation=? ORDER BY item_id').all(oldInfo.activeGeneration).map(x=>({...x,folders:JSON.parse(x.folders)}));
  }finally{old.close()}
  const first=await list(),inspected=await makeIndexRows(to,first.items,{previousRows:previous});
  if(inspected.invalid.length)throw Error('Unavailable relocated image sources');
  const compared=validateRenameRows(previous,inspected.rows,expectedMissing);
  const last=await list(),byId=new Map(inspected.rows.map(x=>[x.id,x])),ids=new Set(first.items.map(x=>x.id));
  if(last.total!==first.total||last.items.some(x=>!ids.has(x.id))||last.items.filter(imageItem).length!==byId.size)throw Error('Library inventory changed during rename verification');
  for(const item of last.items.filter(imageItem)){
    const row=byId.get(item.id),physical=physicalImagePath(to,item);
    if(!row||!physical||row.signature!==physicalSignature(physical))throw Error('Physical identity changed during rename verification');
    row.folders=Array.isArray(item.folders)?item.folders:[];
  }
  const result={schemaVersion:1,status:'checked',from,to,rootIdentity,oldGeneration:oldInfo.activeGeneration,
    ...compared,total:last.total,reused:inspected.reused,hashed:inspected.hashed,eagleWrites:0};
  if(mode==='--check'){console.log(json(result));return;}
  const dir=join(root,'data','fingerprints','history');mkdirSync(dir,{recursive:true});
  const nonce=resumeNonce||randomUUID(),backupFile=join(dir,'before-rename-'+nonce+'.sqlite'),stage=join(dir,'new-rename-'+nonce+'.sqlite');
  if(!resumeNonce){
    const oldAgain=new DatabaseSync(file,{readOnly:true});
    try{
      const g=oldAgain.prepare('SELECT value FROM meta WHERE key=?').get('activeGeneration')?.value;
      if(g!==oldInfo.activeGeneration)throw Error('Old index generation changed');
      await backup(oldAgain,backupFile);
    }finally{oldAgain.close()}
  }else if(!existsSync(backupFile)||!existsSync(stage))throw Error('Explicit prepared backup or staged index missing');
  const backupDb=new DatabaseSync(backupFile,{readOnly:true});
  try{
    const m=Object.fromEntries(backupDb.prepare('SELECT key,value FROM meta').all().map(x=>[x.key,x.value]));
    if(m.activeGeneration!==oldInfo.activeGeneration||norm(m.libraryPath)!==norm(from))throw Error('Backup generation mismatch');
    const prior=backupDb.prepare('SELECT item_id AS id,sha256,size,ext,name,width,height,mtime,folders,signature FROM images WHERE generation=? ORDER BY item_id').all(m.activeGeneration).map(x=>({...x,folders:JSON.parse(x.folders)}));
    if(json(prior)!==json(previous))throw Error('Backup old generation contents differ');
  }finally{backupDb.close()}
  const next=await openFingerprintDatabase(stage,{libraryPath:to});
  let generation;
  try{
    if(resumeNonce){
      const meta=next.info(),actual=next.inventory(),byId=new Map(inspected.rows.map(x=>[x.id,x]));
      if(Number(meta.libraryItemTotal)!==last.total||actual.length!==inspected.rows.length||
         actual.some(row=>{const v=byId.get(row.id);return !v||v.signature!==row.signature||v.sha256!==row.sha256||json([...v.folders].sort())!==json([...row.folders].sort())}))
        throw Error('Prepared index does not match current verified inventory');
      generation=meta.activeGeneration;
    }else generation=next.writeGeneration(inspected.rows,{libraryItemTotal:last.total});
    await assertFingerprintInventory(next,to,{listItems:list});
  }finally{next.close()}
  await guard();
  const prepared={...result,status:'prepared',generation,backupFile,backupSha256:sha(readFileSync(backupFile)),stagedFile:stage,at:new Date().toISOString()};
  const preparedFile=proofFile+'.prepared-'+nonce;
  writeFileSync(preparedFile,json(prepared)+'\n',{flag:'wx'});
  // WAL/SHM presence is normal. Never delete a SQLite sidecar or replace the
  // database file while a connection may exist. Use a bounded SQLite write
  // transaction; if a concurrent writer holds the lock, abort and keep proof.
  const install=new DatabaseSync(file);
  try{
    install.exec('PRAGMA busy_timeout=1500');
    install.exec('BEGIN IMMEDIATE');
    try{
      const meta=Object.fromEntries(install.prepare('SELECT key,value FROM meta').all().map(x=>[x.key,x.value]));
      if(meta.activeGeneration!==oldInfo.activeGeneration||norm(meta.libraryPath)!==norm(from))throw Error('Old index binding/generation changed before installation');
      const insert=install.prepare('INSERT INTO images(item_id,sha256,size,ext,name,width,height,mtime,folders,generation,signature) VALUES (?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(item_id) DO UPDATE SET sha256=excluded.sha256,size=excluded.size,ext=excluded.ext,name=excluded.name,width=excluded.width,height=excluded.height,mtime=excluded.mtime,folders=excluded.folders,generation=excluded.generation,signature=excluded.signature');
      for(const row of inspected.rows)insert.run(row.id,row.sha256,row.size,row.ext,row.name,row.width,row.height,row.mtime,json(row.folders),generation,row.signature);
      const put=install.prepare('INSERT INTO meta(key,value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value');
      for(const [k,v] of Object.entries({libraryPath:to,activeGeneration:generation,indexedCount:String(inspected.rows.length),indexedAt:new Date().toISOString(),libraryItemTotal:String(last.total)}))put.run(k,v);
      install.exec('COMMIT');
    }catch(e){install.exec('ROLLBACK');throw e}
  }finally{install.close()}
  const installed=await openFingerprintDatabase(file,{libraryPath:to});
  try{
    if(installed.info().activeGeneration!==generation)throw Error('Installed rename index generation mismatch');
    await assertFingerprintInventory(installed,to,{listItems:list});
  }finally{installed.close()}
  const complete={...prepared,status:'complete',completedAt:new Date().toISOString()};
  writeFileSync(proofFile,json(complete)+'\n',{flag:'wx'});
  console.log(json({...complete,proofFile}));
}
if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  try{await main()}catch(e){console.error(json({status:'needs_read_only_review',error:String(e.message||e),eagleWrites:0,noAutomaticRetry:true}));process.exitCode=2}
}
