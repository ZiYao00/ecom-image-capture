// Journaled Eagle import, bounded batches. Never retries item_add.
import {verifyEagleReadback} from './eagle-readback.mjs';

export async function importEagleInBatches(images,{add,read,exists,record=()=>{},
  batchSize=8,delays=[500,1200,2500],folderIds=null,resolveReused=null,proveRecord=null}={}){
  if(!Array.isArray(images)||!images.length||typeof add!=='function'||typeof read!=='function'||typeof exists!=='function')
    throw Error('Invalid Eagle import dependencies');
  if(!Number.isInteger(batchSize)||batchSize<1||batchSize>25)throw Error('Unsafe batch size');
  if(proveRecord!==null&&typeof proveRecord!=='function')throw Error('Invalid physical proof callback');
  const seen=new Set(),records=[],returnedIds=[],issues=[],groups=[];
  for(const image of images){
    if(!image.name||seen.has(image.name))throw Error('Duplicate/invalid planned image name');
    seen.add(image.name);
  }
  for(let start=0;start<images.length;start+=batchSize){
    const group=images.slice(start,start+batchSize);
    const batch={index:groups.length+1,start,count:group.length,
      names:group.map(x=>x.name),status:'submitting',ids:[],issues:[]};
    groups.push(batch);await record(structuredClone(batch),structuredClone(records));
    // Keep earlier verified positions even when a later transport/readback fails.
    // The current group is protected after intent; only the tail is known unsubmitted.
    const recordsBefore=records.length;
    let failureStage='item_add';
    try{
    const submitted=await add(group.map(x=>({
      source:{type:'url',url:x.url,website:x.website},name:x.name,
      ...(folderIds?{folders:[folderIds[x.category]]}:{})
    })));
    const rows=Array.isArray(submitted)?submitted:(submitted?.items||[]);
    batch.ids=[...new Set(rows.map(x=>x?.itemId||x?.id).filter(Boolean))];
    returnedIds.push(...batch.ids);
    batch.status='acknowledged';await record(structuredClone(batch),structuredClone(records));
    failureStage='item_get';
    const matched=await verifyEagleReadback(group,rows,read,{delays});
    batch.readbackAttempts=matched.attempts;
    // Metadata is not physical verification. Route ghost paths through reuse proof.
    const physicallyMissing=new Set();
    for(const r of matched.records)if(r.verified&&!exists(r.filePath,r)){
      r.verified=false;r.materialStatus='missing_physical_file';physicallyMissing.add(r.name);
    }
    failureStage='reuse_readback';
    const reuse=resolveReused?await resolveReused({
      group,submitted:rows,records:matched.records,unverified:matched.records.filter(x=>!x.verified),batchIndex:batch.index
    }):{resolved:[],unresolved:[]};
    const resolved=new Map((reuse.resolved||[]).map(x=>[x.name,x]));
    batch.reused=resolved.size;
    for(const original of matched.records){
      const result=resolved.get(original.name)||original;
      if(result.verified && !exists(result.filePath,result)){
        result.verified=false;result.materialStatus='missing_physical_file';
        batch.issues.push('Eagle material missing: '+result.name);
      }
      if(!result.verified&&physicallyMissing.has(result.name)&&
         !batch.issues.includes('Eagle material missing: '+result.name))
        batch.issues.push('Eagle material missing: '+result.name);
      if(result.verified&&proveRecord){
        try{
          const proof=await proveRecord(result,{batchIndex:batch.index,folderId:folderIds?.[result.category]});
          if(!proof?.filePath||!Number.isSafeInteger(proof.bytes)||proof.bytes<1||
             !/^[a-f0-9]{64}$/.test(proof.sha256||'')||
             (result.sha256&&result.sha256!==proof.sha256))
            throw Error('Missing or conflicting physical digest');
          result.sha256=proof.sha256;result.filePath=proof.filePath;result.bytes=proof.bytes;
        }catch(error){
          result.verified=false;result.materialStatus='physical_proof_failed';
          result.submissionStatus='submitted_outcome_uncertain';
          batch.issues.push('Eagle physical proof: '+result.name+' '+String(error?.message||error));
        }
      }
      records.push(result);
    }
    const confirmed=[...resolved.values()].filter(x=>x.verified);
    batch.issues.push(...matched.issues.filter(x=>
      !confirmed.some(r=>x==='No uniquely named verified item for '+r.name||
        (r.eagleName!==r.name&&x==='item_get returned unexpected name '+r.eagleName)))
      .map(x=>'Eagle mapping: '+x));
    batch.issues.push(...(reuse.unresolved||[]).map(x=>
      'Eagle reuse unresolved: '+x.name+' '+x.reason));
    batch.status=batch.issues.length||matched.records.some(x=>!x.verified&&!resolved.has(x.name))?'partial':'verified';
    }catch(error){
      // The failure may have occurred after an irreversible write. Preserve the
      // durable intent and never infer that the failed group was not submitted.
      records.splice(recordsBefore);
      records.push(...group.map(x=>({...x,verified:false,submissionStatus:'submitted_outcome_uncertain'})));
      batch.status='partial';batch.failureStage=failureStage;batch.outcomeUncertain=true;
      batch.issues.push('Eagle '+failureStage+': '+String(error?.message||error));
    }
    issues.push(...batch.issues);
    // Once any part of a batch is uncertain, never submit later batches in the same run.
    // Keep all logical slots in the receipt, marking future slots as NOT attempted.
    if(batch.status!=='verified'){
      batch.halted=true;
      batch.unsubmitted=images.length-(start+group.length);
      records.push(...images.slice(start+group.length).map(x=>({...x,verified:false,
        submissionStatus:'not_submitted_due_to_prior_uncertain_batch'})));
    }
    await record(structuredClone(batch),structuredClone(records));
    if(batch.halted)break;
  }
  return {records,returnedIds,issues,groups,readbackAttempts:groups.reduce((n,x)=>n+(x.readbackAttempts||0),0)};
}
