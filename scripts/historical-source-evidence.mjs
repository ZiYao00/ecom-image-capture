// Immutable evidence from an explicit, read-only browser observation.
// A non-content delivery decision is NOT a terminal result of an old Eagle request.
// Never turns a submitted content position into an unsubmitted position.
import {readFileSync,writeFileSync,existsSync,mkdirSync,realpathSync,lstatSync} from 'node:fs';
import {join,resolve,relative,isAbsolute,dirname} from 'node:path';
import {fileURLToPath} from 'node:url';
import {createHash} from 'node:crypto';
import {classifyObservedSource} from './capture-policy.mjs';
import {canonicalProductUrl} from './capture-store.mjs';
import {buildLegacyRecoveryPlan,inspectPartialJournal} from './v3-recovery-core.mjs';
import {createRecoverySourceFetcher} from './browser-response.mjs';
import {eagleArchiveRpc,ensureEagleProductFolders,ECOM_ARCHIVE_ROOT} from './eagle-archive.mjs';
import {holdWorkflowLock} from './workflow-lock.mjs';
import {loadJob} from './v3-job-state.mjs';
import {sameLibraryBinding} from './library-relocation.mjs';
const sha=b=>createHash('sha256').update(b).digest('hex');
const same=(a,b)=>typeof a==='string'&&typeof b==='string'&&resolve(a).toLowerCase()===resolve(b).toLowerCase();
const key=s=>s.category+':'+s.order;
const pid=x=>/^\d{8,16}$/.test(String(x||''));
const json=x=>JSON.stringify(x);
export const historicalEvidencePath=(root,id)=>{
  if(!pid(id))throw Error('Invalid historical evidence product identity');
  return join(root,'data','reconciliations','historical-source-'+id+'.json');
};
export function deriveHistoricalSources(originalBytes,report){
  const receipt=JSON.parse(originalBytes),plan=buildLegacyRecoveryPlan(receipt,originalBytes);
  if(report?.productId!==receipt.productId||report.status!=='dry_run_complete'||
     report.eagle!=='not_called'||report.receiptModified!==false||
     report.scan?.stableAtTail!==true||!Array.isArray(report.scan.unresolvedImageIndices)||
     report.scan.unresolvedImageIndices.length||report.scan.browserReadiness?.status!=='browser_observed')
    throw Error('Historical source evidence requires a complete read-only page observation');
  const observations=report.scan.excludedOnePixelDetails;
  if(!Array.isArray(observations)||observations.length>10)throw Error('Invalid historical non-content observation set');
  const exclusions=[],excluded=new Set();
  for(const obs of observations){
    if(classifyObservedSource(obs,'detail').validity!=='noncontent')throw Error('Historical exclusion lacks exact positive pixel proof');
    const matches=receipt.images.filter(s=>s.category==='detail'&&s.url===obs.url);
    if(matches.length!==1)throw Error('Historical non-content source is not unique');
    const s=matches[0],p=plan.slots.find(x=>x.key===key(s));
    if(p?.kind!=='historical_uncertain'||s.itemId||s.sha256||s.verified===true||s.acknowledged||
       excluded.has(key(s)))throw Error('Historical non-content position has protected physical identity or duplicate evidence');
    excluded.add(key(s));
    exclusions.push({category:s.category,order:s.order,name:s.name,sourceUrl:s.url,
      reason:'loaded_exact_one_pixel',observation:{url:obs.url,currentSrc:obs.currentSrc,complete:true,width:1,height:1},
      historicalSubmission:'historical_uncertain',requestOutcome:'not_inferred'});
  }
  const retained=receipt.images.filter(s=>!excluded.has(key(s))),rows=report.scan.browserReadiness.rows;
  const counts={main:retained.filter(s=>s.category==='main').length,detail:retained.filter(s=>s.category==='detail').length};
  if(!counts.main||!counts.detail||report.main!==counts.main||report.detail!==counts.detail||
     !Array.isArray(rows)||rows.length!==retained.length||
     retained.some((s,i)=>rows[i]?.url!==s.url||rows[i]?.category!==s.category||
       !['loaded_exact','loaded_variant'].includes(rows[i]?.state)||rows[i]?.complete!==true||
       !Number.isInteger(rows[i]?.width)||!Number.isInteger(rows[i]?.height)||rows[i].width<1||rows[i].height<1||
       (rows[i].width===1&&rows[i].height===1)))
    throw Error('Current page does not preserve the exact remaining historical source sequence');
  // A response-bearing observation must retain every original position. This
  // avoids confusing shifted current display orders with old write identities.
  if(report.browserResponses&&exclusions.length)throw Error('Mixed shifted-order response evidence requires a separate review');
  if(report.browserResponses?.status!=='response_verified'&&report.sourcePreflight?.status!=='metadata_ready')
    throw Error('Incomplete source metadata/response observation');
  return {receipt,plan,exclusions,counts};
}
export function loadHistoricalSourceEvidence(root,originalBytes,libraryPath){
  const receipt=JSON.parse(originalBytes),path=historicalEvidencePath(root,receipt.productId);
  if(!existsSync(path))return null;
  const bytes=readFileSync(path),record=JSON.parse(bytes);
  if(record.schemaVersion!==1||record.productId!==receipt.productId||
     String(record.skuId||'')!==String(receipt.skuId||'')||record.receiptSha256!==sha(originalBytes)||
     !sameLibraryBinding(root,record.libraryPath,libraryPath)||record.reportSha256!==sha(json(record.report)))
    throw Error('Historical source evidence identity or digest mismatch');
  const derived=deriveHistoricalSources(originalBytes,record.report);
  const evidenceSha256=sha(bytes),exclusions=derived.exclusions.map(s=>({...s,evidenceSha256}));
  // Reuse the existing bounded raw/staged MIME, dimensions, hash, and exact
  // request validation. This is a derived read view, not a receipt mutation.
  const fetchImage=record.report.browserResponses?createRecoverySourceFetcher(root,{
    ...receipt,scan:record.report.scan,sourcePreflight:record.report.sourcePreflight,
    browserResponses:record.report.browserResponses}):null;
  return {path,record,evidenceSha256,exclusions,counts:derived.counts,fetchImage};
}
export function validateHistoricalExclusion(s,proof){
  if(!proof||proof.category!=='detail'||proof.category!==s.category||proof.order!==s.order||
     proof.name!==s.name||proof.sourceUrl!==(s.sourceUrl||s.url)||
     proof.reason!=='loaded_exact_one_pixel'||proof.historicalSubmission!=='historical_uncertain'||
     proof.requestOutcome!=='not_inferred'||!(/^[a-f0-9]{64}$/.test(proof.evidenceSha256||''))||
     proof.observation?.url!==proof.sourceUrl||
     classifyObservedSource(proof.observation,'detail').validity!=='noncontent')
    throw Error('Invalid historical delivery exclusion: '+s?.name);
  return proof;
}
export function assertPersistedMapExclusions(root,map){
  const exclusions=map.slots.filter(s=>s.resolution==='excluded_noncontent');
  if(!exclusions.length)return;
  const original=readFileSync(join(root,'data','runs','stable-'+map.productId,'receipt.json'));
  const originalReceipt=JSON.parse(original);
  if(map.slots.length!==originalReceipt.images.length||originalReceipt.images.some(x=>!map.slots.some(s=>s.category===x.category&&s.order===x.order&&s.name===x.name&&s.sourceUrl===x.url)))
    throw Error('Excluded map does not preserve the entire historical source manifest');
  const evidence=loadHistoricalSourceEvidence(root,original,map.libraryPath);
  if(!evidence||evidence.exclusions.length!==exclusions.length||
    exclusions.some(s=>json(s.exclusion)!==json(evidence.exclusions.find(p=>key(p)===key(s)))))
    throw Error('Historical excluded map lacks matching durable source evidence');
}
// Batch terminality must derive from immutable source evidence and the actual
// ledger/map, not merely matching proof objects in a mutable job snapshot.
export function assertCompletedHistoricalJob(root,job,map){
  if(!job||job.state!=='verified'||!map||map.productId!==job.productId||
     map.status!=='complete'||!sameLibraryBinding(root,job.libraryPath,map.libraryPath))
    throw Error('Historical job/map identity or completion mismatch');
  const original=readFileSync(join(root,'data','runs','stable-'+job.productId,'receipt.json'));
  const receipt=JSON.parse(original);
  if(receipt.productId!==job.productId||receipt.images.length!==job.slots.length)
    throw Error('Historical receipt/job identity mismatch');
  const identity=canonicalProductUrl(job.url);
  if(identity.productId!==job.productId||String(identity.skuId||'')!==String(receipt.skuId||''))
    throw Error('Historical job/receipt SKU mismatch');
  const evidence=loadHistoricalSourceEvidence(root,original,job.libraryPath);
  if(!evidence?.exclusions.length)throw Error('Historical job lacks durable exclusion proof');
  const plan={...buildLegacyRecoveryPlan(receipt,original),sourceEvidenceSha256:evidence.evidenceSha256,exclusions:evidence.exclusions};
  inspectPartialJournal(root,job,receipt.images,job.libraryPath,identity.url,plan);
  assertPersistedMapExclusions(root,map);
  if(map.slots.length!==job.slots.length||!map.slots.every(s=>{
    const j=job.slots.find(x=>x.category===s.category&&x.order===s.order);
    return j&&s.name===j.name&&s.sourceUrl===j.url&&s.itemId===(j.itemId??null)&&
      s.sha256===(j.sha256??null)&&JSON.stringify(s.exclusion??null)===JSON.stringify(j.exclusion??null)&&
      (s.resolution==='excluded_noncontent'?j.state==='excluded_noncontent':j.state==='verified');
  }))throw Error('Historical job/map slot proof mismatch');
  return true;
}
async function main(){
  const root=resolve(dirname(fileURLToPath(import.meta.url)),'..');
  const [mode,id,sourceUrl,reportFile]=process.argv.slice(2);
  if(!['--check','--record'].includes(mode)||!pid(id)||!sourceUrl||!reportFile||process.argv.length!==6)
    throw Error('Usage: historical-source-evidence.mjs --check|--record <ID> <originalURL> <runtime/dry-run-report.json>');
  const original=readFileSync(join(root,'data','runs','stable-'+id,'receipt.json')),receipt=JSON.parse(original);
  const identity=canonicalProductUrl(sourceUrl);
  if(identity.productId!==id||receipt.productId!==id||String(identity.skuId||'')!==String(receipt.skuId||'')||loadJob(root,id))
    throw Error('Historical source evidence identity conflicts with receipt or existing job');
  const runtime=realpathSync(join(root,'runtime')),absolute=resolve(root,reportFile),real=realpathSync(absolute),rel=relative(runtime,real);
  if(!same(absolute,real)||!rel||rel==='..'||rel.startsWith('..'+(process.platform==='win32'?'\\':'/'))||
     isAbsolute(rel)||!lstatSync(real).isFile()||lstatSync(absolute).isSymbolicLink()||!real.endsWith('.json'))
    throw Error('Expected a project-owned runtime JSON observation');
  const reportBytes=readFileSync(real);
  if(reportBytes.length>5*1024*1024)throw Error('Historical observation exceeds budget');
  const report=JSON.parse(reportBytes),derived=deriveHistoricalSources(original,report);
  const cfg=JSON.parse(readFileSync(join(root,'config','local.json'),'utf8'));
  if(!process.env.STITCH_FFPROBE&&cfg.ffprobeExecutablePath)process.env.STITCH_FFPROBE=cfg.ffprobeExecutablePath;
  const rpc=(n,a)=>eagleArchiveRpc(cfg.eagleMcpUrl,n,a);
  if(mode==='--record')holdWorkflowLock(root);
  const app=await rpc('get_app_info',{});
  if(!app?.libraryPath)throw Error('Active library unavailable');
  const folders=await ensureEagleProductFolders({rpc,productId:id,rootName:cfg.eagleArchiveRootName||ECOM_ARCHIVE_ROOT,apply:false});
  if(!folders||['main','detail','product'].some(c=>folders[c]!==receipt.folderIds?.[c]))
    throw Error('Historical source evidence target folder identity changed');
  const record={schemaVersion:1,productId:id,skuId:receipt.skuId||null,sourceUrl:identity.url,libraryPath:app.libraryPath,
    receiptSha256:sha(original),reportFileSha256:sha(reportBytes),reportSha256:sha(json(report)),
    recordedAt:new Date().toISOString(),report};
  // Validate the response evidence before persisting it.
  if(report.browserResponses){
    const fetchImage=createRecoverySourceFetcher(root,{...receipt,scan:report.scan,sourcePreflight:report.sourcePreflight,browserResponses:report.browserResponses});
    for(const proof of report.browserResponses.proofs){
      const slot=receipt.images.find(s=>s.name===proof.name);
      const result=await fetchImage(slot.url,slot);
      if(result.sha256!==proof.sha256)throw Error('Historical response bytes changed');
    }
  }
  const target=historicalEvidencePath(root,id);
  if(mode==='--record'){
    mkdirSync(dirname(target),{recursive:true});writeFileSync(target,json(record)+'\n',{flag:'wx'});
    loadHistoricalSourceEvidence(root,original,app.libraryPath);
  }
  console.log(JSON.stringify({status:mode==='--record'?'recorded':'checked',productId:id,exclusions:derived.exclusions.map(s=>s.name),
    counts:derived.counts,browserResponses:report.browserResponses?.count||0,requestOutcome:'not_inferred',
    originalReceiptModified:false,eagleWrites:0,record:mode==='--record'?target:null},null,2));
}
if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  try{await main()}catch(e){console.error(JSON.stringify({status:'needs_read_only_review',error:String(e.message||e),eagleWrites:0}));process.exitCode=2}
}
