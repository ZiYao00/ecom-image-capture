// Deterministic, side-effect-free input and preflight state for the serial batch runner.
import {canonicalProductUrl} from './capture-store.mjs';
import {isLocalSourceMetadataFailure} from './v3-prefetch.mjs';
import {validateHistoricalExclusion} from './historical-source-evidence.mjs';
export function parseBatchUrls(content,{maxItems=40}={}){
 if(typeof content!=='string'||content.length>250000)throw Error('Invalid or oversized batch file');
 const source=content.replace(/^\uFEFF/,'').trim();
 if(!source)throw Error('Empty batch file');
 let lines;
 if(source.startsWith('[')){
  const value=JSON.parse(source);
  if(!Array.isArray(value)||!value.every(x=>typeof x==='string'))throw Error('JSON batch input must be an array of full URL strings');
  lines=value;
 }else lines=source.split(/\r?\n/).map(x=>x.trim()).filter(x=>x&&!x.startsWith('#'));
 if(!lines.length||lines.length>maxItems)throw Error('Batch count must be 1..'+maxItems);
 const used=new Set();
 return lines.map((fullUrl,index)=>{
  if(typeof fullUrl!=='string'||fullUrl.length>8192||/\s/.test(fullUrl))throw Error('Invalid URL line '+(index+1));
  const product=canonicalProductUrl(fullUrl);
  if(used.has(product.productId))throw Error('Duplicate product in batch: '+product.productId);
  used.add(product.productId);
  return {index:index+1,productId:product.productId,skuId:product.skuId,
    fullUrl,canonicalUrl:product.url};
 });
}
export const isRegistryComplete=existing=>existing?.status==='success'&&existing?.workflowStatus==='complete';
export function classifyBatchProduct(entry,existing,receiptExists,receipt=null,jobExists=false){
 if(!entry?.productId)throw Error('Invalid batch entry');
 // Product folders remain product-scoped. Never merge conflicting SKU identities.
 if(existing||receiptExists||jobExists){
  const known=[existing?.skuId,receipt?.skuId].filter(Boolean).map(String);
  if(new Set(known).size>1||entry.skuId&&known.some(id=>id!==String(entry.skuId)))
   return 'existing_sku_conflict';
  // Legacy callers without a SKU field keep their old classification;
  // parsed batch entries always have an explicit skuId or null.
  if(Object.hasOwn(entry,'skuId')&&(!entry.skuId||!known.length))return 'existing_sku_unknown';
 }
 if(receiptExists){
  return isRegistryComplete(existing)?'skipped_existing_complete':'skipped_existing_needs_review';
 }
 if(jobExists)return 'orphan_job_needs_review';
 if(existing)return 'skipped_registry_without_receipt';
 return 'ready_for_new_capture';
}

export function parseBatchOptions(args){
 if(!Array.isArray(args)||!args[0]||args[0].startsWith('--'))throw Error('Missing batch input file');
 let mode='--check',engine='v3',modeSeen=false,engineSeen=false;
 for(let i=1;i<args.length;i++){
  const a=args[i];
  if(['--check','--apply'].includes(a)&&!modeSeen){mode=a;modeSeen=true;continue}
  if(a==='--engine'&&!engineSeen&&args[i+1]==='v3'){i++;engineSeen=true;continue} // deprecated same-engine alias
  if(a==='--engine'||a==='--isolate-prior')throw Error('Legacy batch engine/isolation retired; resolve prior writes with recover --check');
  throw Error('Invalid batch option: '+a);
 }
 return {file:args[0],mode,engine};
}
export const BATCH_BUDGETS=Object.freeze({worker:1200000,capture:1400000,recovery:2400000,read:240000,index:310000});
export function summarizeBatchStatus(journal,workflow,child,products={}){
 if(!journal||!Array.isArray(journal.items)||!['running','partial','complete'].includes(journal.status))
   throw Error('Invalid persisted batch status');
 const ownerBound=Number.isInteger(journal.coordinatorPid)&&journal.coordinatorPid===workflow?.pid&&
    !!journal.workflowStartedAt&&journal.workflowStartedAt===workflow?.startedAt;
 const active=journal.status==='running'&&ownerBound&&workflow.status==='active';
 const state=journal.status==='running'?(active?'running':workflow?.status==='active'?'active_owner_unconfirmed':'needs_read_only_review'):journal.status;
 const items=journal.items.map(r=>({productId:r.productId,skuId:r.skuId,status:r.status,
   registryComplete:isRegistryComplete(products[r.productId]),startedAt:r.startedAt,finishedAt:r.finishedAt,error:r.error}));
 return {status:state,journalStatus:journal.status,ownerBound,engine:journal.engine,
   inputSha256:journal.inputSha256,createdAt:journal.createdAt,completedAt:journal.completedAt,
   itemCount:items.length,registryComplete:items.filter(x=>x.registryComplete).length,
   journalComplete:items.filter(x=>['complete','skipped_existing_complete'].includes(x.status)).length,
   workflowStatus:workflow?.status,childStatus:child?.status,halt:journal.halt??null,items,
   noAutomaticRestart:true,registryCompletionIsNotLiveVerification:true};
}
// Only old persisted attempts/jobs can block a later batch; unrelated legacy
// receipts are not globally reclassified by this queue.
function isCompletedV3Slot(slot,job){
 if(slot?.state==='verified')return true;
 if(slot?.state!=='excluded_noncontent'||slot.submitIntentRecorded!==false||
    slot.uncertain||slot.itemId||slot.sha256||slot.verified||slot.acknowledged)return false;
 const proofs=job.recovery?.exclusions;
 if(!Array.isArray(proofs))return false;
 const matching=proofs.filter(p=>p?.category===slot.category&&p.order===slot.order);
 if(matching.length!==1||JSON.stringify(matching[0])!==JSON.stringify(slot.exclusion))return false;
 try{validateHistoricalExclusion(slot,slot.exclusion);return true}catch{return false}
}
export function collectBatchBarriers({journals=[],jobs=[],products={},verifyHistoricalJob=()=>false}={}){
 const out=new Map();
 const add=(id,reason)=>{if(!/^\d{8,16}$/.test(String(id)))throw Error('Invalid persisted batch product');if(!out.has(id))out.set(id,{productId:id,reason})};
 for(const job of jobs){
  if(!job||!Array.isArray(job.slots)||!job.slots.length)throw Error('Malformed persisted V3 job');
  const complete=isRegistryComplete(products[job.productId])&&job.state==='verified'&&
      job.slots.some(x=>x?.state==='verified')&&job.slots.every(x=>isCompletedV3Slot(x,job));
  let durable=complete;
  if(complete&&job.slots.some(x=>x.state==='excluded_noncontent')){
    try{durable=verifyHistoricalJob(job)===true}catch{durable=false}
  }
  if(!durable)
   add(job.productId,'unfinished_v3_job');
 }
 for(const journal of journals){
  if(!Array.isArray(journal.items))throw Error('Malformed prior batch journal');
  for(const row of journal.items){
   const id=row.productId||row.id;
   if(isRegistryComplete(products[id]))continue;
   if(['invoking_capture','invoking_recovery','invoking_finalize','needs_read_only_recovery','needs_browser_safe_resume'].includes(row.status)&&row.zeroWriteLocalScan!==true)
    add(id,'unresolved_prior_batch_attempt');
  }
 }
 return [...out.values()];
}
// Only a finished V2 original-image delivery with a specific read-only
// FFprobe timeout may enter the separate stitch-only recovery path.
export function isV2StitchProbeTimeout(attempt){
 const r=attempt?.receipt,s=r?.postprocess?.stitch;
 return !!(!attempt?.uncertainProcess&&[0,2].includes(attempt?.code)&&r&&!r.captureVersion&&
   r.phase==='success'&&r.eagle==='verified'&&r.autoStitchEnabled===true&&
   r.archive?.status==='complete'&&r.productMap?.status==='complete'&&r.productMap?.mirrorStatus==='complete'&&
   Array.isArray(r.images)&&r.images.length>0&&r.images.length===r.selected?.main+r.selected?.detail&&
   r.images.every(x=>x.verified===true&&x.itemId&&/^[a-f0-9]{64}$/.test(x.sha256||''))&&
   Array.isArray(r.eagleBatches)&&r.eagleBatches.length>0&&r.eagleBatches.every(b=>b.status==='verified')&&
   s?.status==='needs_read_only_review'&&/ffprobe(?:\.exe)? failed:.*ETIMEDOUT/i.test(s.error||''));
}
export function runBatchQueue({entries,engine='v3',classify,barriers,run,saveRow,canRecover=()=>false,
  verifyDelivery,canAutoRecover=()=>true,canFinishPostprocess=()=>false,canResumeDetached=()=>false,allowLegacyRecovery=false}){
 const summary=[];
 let halt=null;
 const finish=(entry,status,extra={})=>{
  const row={id:entry.productId,status,...extra};saveRow(entry,row);summary.push(row);return row;
 };
 const fail=(entry,status,extra={})=>{
  halt={productId:entry.productId,status,error:extra.error||status};
  return finish(entry,status,extra);
 };
 for(const entry of entries){
  if(halt){finish(entry,'not_started_due_to_batch_halt',{error:'Blocked by '+halt.productId});continue}
  const state=classify(entry),currentBarriers=barriers(),blocking=currentBarriers.filter(x=>x.productId!==entry.productId);
  if(state==='skipped_existing_complete'){
   const checked=verifyDelivery(entry);
   if(checked.ok){finish(entry,state,{verification:checked.result});continue}
   fail(entry,'needs_read_only_recovery',{error:checked.error||'Existing product failed live verification'});continue;
  }
  // No unrelated new writes while an earlier batch/job remains unresolved.
  if(blocking.length){
   fail(entry,'blocked_by_prior_attempt',{error:'Resolve prior persisted attempt first: '+blocking[0].productId,blockers:blocking});continue;
  }
  if(state==='ready_for_new_capture'&&currentBarriers.some(x=>x.productId===entry.productId)){
   fail(entry,'needs_read_only_recovery',{error:'Prior attempt without authoritative receipt; no new capture'});continue;
  }
  let attempt;
  if(state==='ready_for_new_capture'){
   // The capture worker initializes/refreshes the bound index before any Eagle write.
   // Avoid a redundant full inventory refresh in the parent coordinator.
   saveRow(entry,{status:'invoking_capture'});
   attempt=run('capture',entry);
    if(!attempt.ok&&attempt.code===2&&attempt.uncertainProcess===false&&canResumeDetached(entry,attempt)){
      saveRow(entry,{status:'invoking_recovery',captureError:attempt.error,recoveryKind:'zero_write_detached_navigation'});
      attempt=run('resume-detached',entry);
    }
   if(!attempt.ok&&isV2StitchProbeTimeout(attempt)&&canFinishPostprocess(entry)){
     saveRow(entry,{status:'invoking_finalize',captureError:'FFprobe timeout; verified original-image delivery, stitch-only recovery'});
     attempt=run('finish',entry);
    }else if(!attempt.ok&&(engine==='v3'||allowLegacyRecovery)&&canAutoRecover(attempt)&&canRecover(entry)){
    // The recovery command itself must prove every submitted slot by readback.
    // One bounded recovery path, not a repeat of capture/item_add.
    saveRow(entry,{status:'invoking_recovery',captureError:attempt.error});
     attempt=run('recover',entry);
   }
  }else if(state==='skipped_existing_needs_review'&&(engine==='v3'||allowLegacyRecovery)&&canRecover(entry)){
   saveRow(entry,{status:'invoking_recovery'});
   attempt=run('recover',entry);
  }else{
   fail(entry,state,{error:'Existing identity or durable state needs review'});continue;
  }
  if(!attempt?.ok){
   const status=attempt?.result?.status==='incomplete_before_eagle'?'needs_browser_safe_resume':'needs_read_only_recovery';
   // Only the explicitly proven local scan failure can continue.
   if(attempt?.code===2&&attempt.uncertainProcess===false&&
       !shouldHaltBatchAfterAttempt({status,result:attempt?.result,receipt:attempt?.receipt})){
    finish(entry,status,{error:attempt.error,zeroWriteLocalScan:true});continue;
   }
   fail(entry,status,{error:attempt?.error||'Capture or recovery did not complete'});continue;
  }
  saveRow(entry,{status:'invoking_finalize'});
  const verified=verifyDelivery(entry,{apply:attempt.recovered===true&&!attempt.finalized});
  if(!verified.ok){fail(entry,'needs_read_only_recovery',{error:verified.error||'Independent verification failed'});continue}
  finish(entry,'complete',{verification:verified.result});
 }
 return {summary,halt};
}

// A shared Eagle/browser failure can poison every later product in the same queue.
// Only a positively identified, product-local failure before any Eagle write
// may continue. Old uncertain journals still block all new writes.
export function shouldHaltBatchAfterAttempt({status,result,receipt}={}){
  if(status==='complete')return false;
  const zeroWrite=result?.status==='incomplete_before_eagle'&&
    receipt?.phase==='incomplete_before_eagle'&&receipt?.eagle==='not_called'&&
    Array.isArray(receipt?.images)&&receipt.images.length===0&&
    !(receipt?.eagleBatches?.length)&&!(receipt?.eagleReturnedItemIds?.length)&&
    !receipt.folderIds&&!receipt.productMap&&!receipt.archive&&!receipt.v3Job;
  if(!zeroWrite)return true;
  const error=String(result?.error||'');
  if(/^Chrome: Main\/detail images incomplete:/.test(error))return false;
  if(!/^Chrome: Source metadata preflight unavailable:/.test(error)||
     !isLocalSourceMetadataFailure(receipt.sourcePreflight))return true;
  const rows=receipt.sourcePreflight.rows,observed=receipt.scan?.browserReadiness;
  if(observed?.status!=='browser_observed'||observed.expected!==rows.length||observed.unresolved!==0||
     !Array.isArray(observed.rows)||observed.rows.length!==rows.length||
     rows.filter(r=>r.category==='main').length!==receipt.selected?.main||
     rows.filter(r=>r.category==='detail').length!==receipt.selected?.detail)return true;
  const byName=new Map(observed.rows.map(r=>[r?.name,r]));
  if(byName.size!==rows.length)return true;
  return rows.some(r=>{
    const p=byName.get(r.name);
    return !p||p.category!==r.category||p.order!==r.order||p.url!==r.url||
      !['loaded_exact','loaded_variant'].includes(p.state)||p.complete!==true||
      !Number.isInteger(p.width)||p.width<1||!Number.isInteger(p.height)||p.height<1||
      p.width===1&&p.height===1;
  });
}
