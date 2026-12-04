// V3.1 deterministic single-image import orchestration.
// PREVENTS duplicate item_add: write an intent before any official API mutation.
import {existsSync,statSync} from 'node:fs';
import {requestEagle,eagleFailureDetails} from './eagle-request.mjs';
import {openFingerprintDatabase,inspectIndexedItem,chooseExactMatch,sha256File,findVisibleEagleItem,commitVerifiedIndexRows,assertFingerprintInventory,refreshFingerprintIndex,listWebApiItems,visibleEagleItemCount} from './v3-fingerprint.mjs';
import {validateHistoricalExclusion} from './historical-source-evidence.mjs';
import {prefetchOriginalRepresentation,validateOriginalRepresentation,saveCacheFile} from './v3-prefetch.mjs';
import {createJob,createStoredJob,recordJobEvent,acquireLibraryLock,maySubmitSlot,loadJob,assertNoWriteResume} from './v3-job-state.mjs';
import {inspectPartialJournal,protectedSlots,proveProtectedSlot} from './v3-recovery-core.mjs';

const pause=ms=>new Promise(done=>setTimeout(done,ms));
const isId=id=>typeof id==='string'&&/^[A-Za-z0-9_-]{8,64}$/.test(id);

export async function eagleV2GetById(id,{baseUrl='http://127.0.0.1:41595',fetchFn=fetch}={}) {
  if(!isId(id))throw Error('Unsafe Eagle ID');
  const uri=new URL('/api/v2/item/get',baseUrl);
  uri.searchParams.set('id',id);
  const data=await requestEagle({endpoint:uri,operation:'item_get',timeoutMs:30000,fetchFn});
  if(data.status!=='success'||!Array.isArray(data.data?.data))
    throw Error('Eagle V2 get invalid response');
  const rows=data.data.data.filter(x=>x.id===id);
  if(rows.length>1)throw Error('Eagle duplicate ID in get result');
  return rows[0]||null;
}

export async function eagleV2AddFromPath(image,{baseUrl='http://127.0.0.1:41595',fetchFn=fetch}={}) {
  if(!image?.path||!image?.name||!isId(image.folder))throw Error('Unsafe V3 Eagle path import');
  if(!existsSync(image.path)||statSync(image.path).size<12)throw Error('V3 original cache unavailable');
  const data=await requestEagle({endpoint:new URL('/api/v2/item/add',baseUrl),operation:'item_add',
    timeoutMs:90000,fetchFn,options:{method:'POST',headers:{'Content-Type':'application/json'},
    body:JSON.stringify({path:image.path,name:image.name,folders:[image.folder],website:image.website})}});
  if(data.status!=='success')throw Error('Eagle V2 add rejected request: '+String(data.message||'unknown'));
  const payload=data.data;
  const id=typeof payload==='string'?payload:(payload?.id||payload?.itemId||payload?.item?.id);
  if(!isId(id))throw Error('Eagle acknowledged import without valid item ID; never automatically resubmit');
  return id;
}

const foldersOf=item=>Array.isArray(item?.folders)?[...new Set(item.folders)].sort():null;
function sameVisibleMetadata(a,b){
  const af=foldersOf(a),bf=foldersOf(b);
  return !!a&&!!b&&a.id===b.id&&a.isDeleted!==true&&b.isDeleted!==true&&
    a.name===b.name&&a.width===b.width&&a.height===b.height&&
    String(a.ext||'').toLowerCase()===String(b.ext||'').toLowerCase()&&
    af!==null&&bf!==null&&JSON.stringify(af)===JSON.stringify(bf);
}
// Two independent evidence sources: exact ID lookup and visible-list
// membership without an ID filter. The physical hash is necessary, not sufficient.
async function readVisibleProof(id,{getById,libraryPath,expectedSha,folderId=null,
  getVisibleItem=findVisibleEagleItem,preserveFolders=[],preserveName=null,item=null}){
  item=item||await getById(id);
  const folders=foldersOf(item);
  if(!item||item.id!==id||item.isDeleted===true||folders===null||
     (folderId&&!folders.includes(folderId))||preserveFolders.some(f=>!folders.includes(f))||
     (preserveName!==null&&item.name!==preserveName))return null;
  const primary=folderId||folders[0]||null;
  const visible=await getVisibleItem(id,{folderId:primary});
  if(!sameVisibleMetadata(item,visible)|| (primary&&!visible.folders.includes(primary)))return null;
  // Reuse must not silently remove any previous folder association.
  for(const f of new Set(preserveFolders)){
    if(f===primary)continue;
    const old=await getVisibleItem(id,{folderId:f});
    if(!sameVisibleMetadata(item,old)||!old.folders.includes(f))return null;
  }
  const physical=await inspectIndexedItem(libraryPath,visible);
  return physical?.sha256===expectedSha&&physical.name===visible.name&&physical.ext===String(visible.ext).toLowerCase()?{...physical,verified:true}:null;
}
export async function validateEagleCandidate(candidate,{getById,libraryPath,expectedSha,folderId,getVisibleItem=findVisibleEagleItem}) {
  if(!candidate?.id||candidate.sha256!==expectedSha)return null;
  const item=await getById(candidate.id);
  if(!item)return null;
  const proof=await readVisibleProof(candidate.id,{getById,libraryPath,expectedSha,
    folderId:item.folders?.includes(folderId)?folderId:null,getVisibleItem,item});
  return proof?{...proof,targetFolderId:folderId}:null;
}

export async function verifyEagleById(id,{getById,libraryPath,expectedSha,folderId,
  getVisibleItem=findVisibleEagleItem,checkLibrary=null,expectedTotal=null,preserveFolders=[],preserveName=null,
  delays=[0,200,400,1000,2300]}) {
  if(expectedTotal!==null&&(typeof checkLibrary!=='function'||!Number.isInteger(expectedTotal)||expectedTotal<0))
    throw Error('Missing Eagle visible count confirmation');
  let last=null,countMismatch=false;
  for(const delay of delays){
    if(delay)await pause(delay);
    const proof=await readVisibleProof(id,{getById,libraryPath,expectedSha,folderId,getVisibleItem,preserveFolders,preserveName});
    if(!proof){last=null;continue}
    if(expectedTotal!==null&&await checkLibrary()!==expectedTotal){
      countMismatch=true;last=null;continue;
    }
    const signature=JSON.stringify([proof.id,proof.sha256,proof.signature,foldersOf(proof)]);
    if(signature===last)return {...proof,confirmation:{visibleMembership:true,stableReads:2,visibleTotal:expectedTotal}};
    last=signature;
  }
  if(countMismatch)throw Error('Eagle library changed since fingerprint indexing during confirmation; no retry');
  return null;
}

export async function resolveV3ExactMatch({index,sha256,folderId,getById,libraryPath,getVisibleItem=findVisibleEagleItem}) {
  const rows=index.lookup(sha256),checked=[];
  for(const candidate of rows){
    const proof=await validateEagleCandidate(candidate,{getById,libraryPath,expectedSha:sha256,folderId,getVisibleItem});
    if(proof)checked.push(proof);
  }
  if(rows.length&&checked.length===0)
    throw Error('Existing Eagle hash candidate is not verifiable; refresh read-only evidence, never reimport same bytes');
  return chooseExactMatch(checked,folderId);
}

// A generated JPEG uses the same exact-byte index and official write protocol as
// source images. The caller owns the durable stitch marker and logical name.
export function createV3LongDelivery({root,libraryPath,indexPath,linkFolders,checkLibrary=visibleEagleItemCount,
  listItems=listWebApiItems,getById=eagleV2GetById,getVisibleItem=findVisibleEagleItem,
  importLocal=eagleV2AddFromPath,verificationDelays}={}){
 if(!root||!libraryPath||!indexPath||typeof linkFolders!=='function'||typeof checkLibrary!=='function')
   throw Error('Missing V3 long delivery binding');
 return async({part,folderId,recordIntent,recordAck})=>{
   const release=acquireLibraryLock(root,libraryPath);
   let db;
   try{
     db=await openFingerprintDatabase(indexPath,{libraryPath}); // initialize or refresh for the verified active library
     const inventory=await refreshFingerprintIndex(db,libraryPath,{listItems});
     const total=inventory.libraryItemTotal,generation=db.info().activeGeneration;
     if(await checkLibrary()!==total)throw Error('Long image library inventory changed before write');
     const match=await resolveV3ExactMatch({index:db,sha256:part.sha256,folderId,getById,libraryPath,getVisibleItem});
     if(match&&(match.width!==part.width||match.height!==part.height||match.size!==part.bytes||!/^jpe?g$/i.test(match.ext)))
       throw Error('Long duplicate physical metadata conflicts with the rendered part');
     await assertFingerprintInventory(db,libraryPath,{listItems});
     if(!existsSync(part.file)||statSync(part.file).size!==part.bytes||await sha256File(part.file)!==part.sha256)
       throw Error('Rendered long image changed before submission');
     if(await checkLibrary()!==total||db.info().activeGeneration!==generation)
       throw Error('Long image inventory changed at submission guard');
     let id;
     if(match){
       id=match.id;
       recordIntent({kind:'reuse',itemId:id,physicalName:match.name,priorFolders:match.folders});
       if(!match.folders.includes(folderId))await linkFolders([id],[folderId]);
     }else{
       recordIntent({kind:'import'});
       id=await importLocal({path:part.file,name:part.name,folder:folderId});
       recordAck(id);
       if(db.hasItemId(id))throw Error('Long import acknowledged existing ID; no retry');
     }
     const proof=await verifyEagleById(id,{getById,libraryPath,expectedSha:part.sha256,folderId,getVisibleItem,
       checkLibrary,expectedTotal:total+(match?0:1),preserveFolders:match?.folders||[],
       preserveName:match?.name||part.name,delays:verificationDelays});
     if(!proof||proof.width!==part.width||proof.height!==part.height||proof.size!==part.bytes)
       throw Error('Long image import/link not independently verified; no retry');
     if(db.info().activeGeneration!==generation)throw Error('Long fingerprint generation changed');
     commitVerifiedIndexRows(db,[proof],total+(match?0:1));
     await assertFingerprintInventory(db,libraryPath,{listItems});
     return {...proof,reused:!!match};
   }finally{db?.close();release()}
 };
}
export async function processV3ImportedImages({root,productId,url,images,libraryPath,folderIds,
  indexPath,getById=eagleV2GetById,importLocal=eagleV2AddFromPath,getVisibleItem=findVisibleEagleItem,
  verificationDelays=undefined,linkFolders,fetchImage=(sourceUrl)=>prefetchOriginalRepresentation(sourceUrl),checkLibrary=null,checkInventory=null,refreshInventory=null,
  resumeNoWrite=false,resumePartial=false,legacyPlan=null,checkOnly=false}={}){
  if(!root||!libraryPath||!url||!Array.isArray(images)||!images.length||
     !folderIds?.main||!folderIds?.detail||typeof linkFolders!=='function')
    throw Error('Incomplete V3 import dependencies');
  if(getById!==eagleV2GetById&&getVisibleItem===findVisibleEagleItem)
    throw Error('Custom Eagle ID reader requires an independent visible-member reader');
  const index=await openFingerprintDatabase(indexPath,{libraryPath});
  const out=[];
  let job=null;
  try {
    const indexInfo=index.info();
    if(!indexInfo.activeGeneration)throw Error('V3 fingerprint index has no verified generation');
    let expectedLibraryTotal=Number(indexInfo.libraryItemTotal),activeGeneration=indexInfo.activeGeneration,refreshes=0;
    if(!Number.isInteger(expectedLibraryTotal)||expectedLibraryTotal<0||typeof checkLibrary!=='function')
      throw Error('V3 needs a current full-library index and read-only count verifier');
    const recoveryMode=!!legacyPlan||resumePartial;
    if((resumeNoWrite&&recoveryMode)||(checkOnly&&!recoveryMode))
      throw Error('Incompatible V3 recovery modes');
    let journalProofs=null;
    if(resumeNoWrite){
      job=loadJob(root,productId);
      assertNoWriteResume(root,job,images,libraryPath,url);
    }else if(resumePartial){
      job=loadJob(root,productId);
      journalProofs=inspectPartialJournal(root,job,images,libraryPath,url,legacyPlan);
    }else{
      job=createJob({productId,url,slots:images,libraryPath});
      if(legacyPlan)job.recovery=legacyPlan;
      if(!checkOnly)createStoredJob(root,job); // Refuse existing jobs instead of overwriting history.
    }
    const protectedMap=recoveryMode?protectedSlots(images,legacyPlan,journalProofs):new Map();
    const exclusions=new Map();
    for(const p of legacyPlan?.exclusions||[]){
      const k=p.category+':'+p.order,slot=job.slots.find(s=>s.category+':'+s.order===k);
      if(!slot||exclusions.has(k)||legacyPlan.sourceEvidenceSha256!==p.evidenceSha256||
         protectedMap.get(k)?.kind!=='historical_uncertain'||slot.itemId||slot.sha256||slot.verified||slot.acknowledged||
         slot.submitIntentRecorded||!['planned','excluded_noncontent'].includes(slot.state)||typeof checkInventory!=='function')
        throw Error('Historical non-content slot cannot be independently excluded');
      validateHistoricalExclusion(slot,p);exclusions.set(k,p);
    }
    const verifiedProtected=new Map();
    const checkExclusions=()=>{
      for(const p of exclusions.values())if(index.inventory().some(row=>row.name===p.name))
        throw Error('Historical non-content slot has an existing physical name; inspect before exclusion: '+p.name);
    };
    async function prove(slot,proof){
      return proveProtectedSlot({slot,proof,index,folderId:folderIds[slot.category],
        getById,libraryPath,getVisibleItem,checkLibrary,expectedTotal:expectedLibraryTotal,
        delays:verificationDelays,verifyById:verifyEagleById});
    }
    async function guardInventory({allowRefresh=false}={}){
      const check=async()=>{
        if(index.info().activeGeneration!==activeGeneration)throw Error('Eagle fingerprint generation changed during operation');
        if(await checkLibrary()!==expectedLibraryTotal)
          throw Error('Eagle library changed since fingerprint indexing; safely stop before any new item_add');
        if(checkInventory)await checkInventory(index,libraryPath);
      };
      try{await check();}
      catch(error){
        const drift=/library changed since fingerprint indexing|inventory differs|inventory identity or physical metadata changed/.test(String(error.message||error));
        if(!allowRefresh||!drift||refreshes||typeof refreshInventory!=='function')throw error;
        // One incremental refresh, only before the first new import/link phase.
        // Prior protected positions are subsequently re-proved by exact bytes.
        refreshes++;
        const refreshed=await refreshInventory(index,libraryPath);
        if(refreshed?.status!=='index_ready')throw Error('Incremental inventory refresh did not complete');
        const info=index.info();activeGeneration=info.activeGeneration;expectedLibraryTotal=Number(info.libraryItemTotal);
        await check();
        recordJobEvent(root,job,{event:'prewrite_inventory_refreshed',metadata:{generation:activeGeneration,libraryItemTotal:expectedLibraryTotal}});
      }
    }
    if(checkOnly){
      await guardInventory();checkExclusions();
      const evidence=[],blocked=[];
      for(const slot of job.slots){
        const key=slot.category+':'+slot.order,proof=protectedMap.get(key);
        if(exclusions.has(key)||!proof)continue;
        try{
        let digest;
        if(slot.cachePath){
          if(!existsSync(slot.cachePath)||!slot.sha256||statSync(slot.cachePath).size!==slot.bytes||
             await sha256File(slot.cachePath)!==slot.sha256)throw Error('Protected cache changed: '+slot.name);
          digest=slot.sha256;
        }else{
          const bytes=await fetchImage(slot.url,slot);
          const repr=bytes.representation||validateOriginalRepresentation(slot.url,bytes.ext);
          if(repr.status==='representation_changed'||(slot.sha256&&slot.sha256!==bytes.sha256))
            throw Error('Protected source representation/hash changed: '+slot.name);
          digest=bytes.sha256;
        }
        const found=await prove({...slot,sha256:digest},proof);
        evidence.push({name:slot.name,itemId:found.id,sha256:found.sha256,kind:proof.kind});
        }catch(e){if(!legacyPlan?.sourceEvidenceSha256)throw e;blocked.push({name:slot.name,kind:proof.kind,error:String(e.message||e)});}
      }
      await guardInventory();checkExclusions();
      return {status:blocked.length?'needs_read_only_review':'ready_partial_recovery',protected:evidence.length,
        pending:job.slots.length-protectedMap.size,excluded:exclusions.size,exclusions:[...exclusions.values()],
        evidence,blocked,eagleWrites:0};
    }
    if(exclusions.size){await guardInventory();checkExclusions();}
    // Prefetch ALL effective content originals before the first irreversible Eagle write.
    // A zero-write recovery may reuse exact verified cache bytes; no Eagle writes are repeated.
    for(const slot of job.slots){
      const key=slot.category+':'+slot.order,protectedSlot=protectedMap.has(key);
      if(exclusions.has(key)){
        if(slot.state==='planned')recordJobEvent(root,job,{slotKey:key,state:'excluded_noncontent',
          event:'historical_noncontent_delivery_excluded',metadata:{exclusion:exclusions.get(key)}});
        continue;
      }
      try{
        if(recoveryMode&&slot.cachePath){
          if(!existsSync(slot.cachePath)||!slot.sha256||statSync(slot.cachePath).size!==slot.bytes||
             await sha256File(slot.cachePath)!==slot.sha256)
            throw Error('Existing recovery cache changed; never overwrite or silently redownload');
          if(!protectedSlot&&slot.state!=='prefetched')
            recordJobEvent(root,job,{slotKey:key,event:'partial_prewrite_reset',
              metadata:{state:'prefetched',itemId:null,error:null}});
          continue;
        }
        if(resumeNoWrite&&slot.cachePath){
          if(!existsSync(slot.cachePath)||!slot.sha256||statSync(slot.cachePath).size!==slot.bytes||
             await sha256File(slot.cachePath)!==slot.sha256)
            throw Error('Existing V3 cache changed; never overwrite or silently redownload');
          if(slot.state!=='prefetched')
            recordJobEvent(root,job,{slotKey:key,event:'prewrite_guard_resumed_using_verified_cache',
              metadata:{state:'prefetched',error:null}});
          continue;
        }
        const bytes=await fetchImage(slot.url,slot);
        const repr=bytes.representation||validateOriginalRepresentation(slot.url,bytes.ext);
        if(repr.status==='representation_changed')throw Error('CDN returned a different file representation');
        if(slot.sha256&&slot.sha256!==bytes.sha256)
          throw Error('CDN source hash changed from previously verified value');
        const cachePath=saveCacheFile(root,productId,slot,bytes);
        const metadata={sha256:bytes.sha256,cachePath,bytes:bytes.size,ext:bytes.ext,error:null,
          ...(['server_encoded_differently','browser_served_differently'].includes(repr.status)?{representationDeviation:repr}:{})};
        if(recoveryMode&&protectedSlot&&slot.state!=='planned'){
          // Preserve all old write/verification states; refresh only proven immutable source evidence.
          recordJobEvent(root,job,{slotKey:key,event:'protected_source_verified',metadata});
        }else if(recoveryMode&&slot.state!=='planned'){
          recordJobEvent(root,job,{slotKey:key,event:'partial_prewrite_reset',
            metadata:{...metadata,state:'prefetched',itemId:null}});
        }else if(resumeNoWrite&&slot.state==='needs_read_only_review')
          recordJobEvent(root,job,{slotKey:key,event:'prewrite_guard_resumed_after_safe_prefetch',
            metadata:{...metadata,state:'prefetched'}});
        else
          recordJobEvent(root,job,{slotKey:key,state:'prefetched',
            event:'original_bytes_verified',metadata});
      }catch(error){
        if(slot.state==='needs_read_only_review'||slot.state==='verified')
          recordJobEvent(root,job,{slotKey:key,event:'prefetch_still_failed',
            metadata:{error:String(error.message||error)}});
        else recordJobEvent(root,job,{slotKey:key,state:'needs_read_only_review',
            event:'prefetch_failed',metadata:{error:String(error.message||error)}});
        throw Error('V3 prefetch failed before Eagle writes: '+slot.name+' '+error.message);
      }
    }
    // Verify the full inventory and every previously submitted slot BEFORE any new write.
    // Even an unresolved historical/uncertain slot stops the entire product.
    if(checkInventory||recoveryMode)await guardInventory({allowRefresh:true});
    checkExclusions();
    for(const slot of job.slots){
      const key=slot.category+':'+slot.order,proof=protectedMap.get(key);
      if(!proof||exclusions.has(key))continue;
      try{
        const found=await prove(slot,proof);
        const resolution=slot.resolution==='reused'||found.name!==slot.name?'reused':'imported';
        if(slot.state==='prefetched')
          recordJobEvent(root,job,{slotKey:key,state:'matched',event:'protected_item_readback',
            metadata:{itemId:found.id,resolution}});
        if(slot.state!=='verified')
          recordJobEvent(root,job,{slotKey:key,state:'verified',event:'protected_item_verified',
            metadata:{itemId:found.id,sha256:found.sha256,resolution,error:null,
              acknowledgedItemId:slot.acknowledgedItemId||proof.acknowledgedItemId||null,
              confirmation:found.confirmation}});
        verifiedProtected.set(key,{...slot,verified:true,itemId:found.id,eagleName:found.name,
          filePath:found.filePath,sha256:found.sha256,resolution,
          savedWidth:found.width,savedHeight:found.height,ext:found.ext});
      }catch(error){
        recordJobEvent(root,job,{slotKey:key,event:'protected_readback_blocked',
          metadata:{error:String(error.message||error)}});
        throw Error('Protected slot not re-submitted; '+slot.name+': '+error.message);
      }
    }
    for(const slot of job.slots){
      const key=slot.category+':'+slot.order;
      if(exclusions.has(key)){
        if(slot.state!=='excluded_noncontent'||JSON.stringify(slot.exclusion)!==JSON.stringify(exclusions.get(key)))
          throw Error('Historical non-content decision was not durably recorded');
        out.push({...slot,verified:false,itemId:null,sha256:null,resolution:'excluded_noncontent'});continue;
      }
      if(verifiedProtected.has(key)){out.push(verifiedProtected.get(key));continue}
      const release=acquireLibraryLock(root,libraryPath);
      const folderId=folderIds[slot.category];
      try{
        if(index.info().activeGeneration!==activeGeneration)throw Error('Eagle fingerprint generation changed during operation');
        const actualCount=await checkLibrary();
        if(actualCount!==expectedLibraryTotal)throw Error('Eagle library changed since fingerprint indexing; safely stop before any new item_add');
        const match=await resolveV3ExactMatch({index,sha256:slot.sha256,folderId,getById,libraryPath,getVisibleItem});
        if(match){
          recordJobEvent(root,job,{slotKey:key,state:'matched',event:'exact_eagle_bytes_matched',
            metadata:{itemId:match.id,resolution:'reused'}});
          if(!match.folders.includes(folderId)){
            recordJobEvent(root,job,{slotKey:key,state:'reuse_link_intent',event:'eagle_folder_link_submitting',
              metadata:{itemId:match.id}});
            await linkFolders([match.id],[folderId]);
          }
          const verified=await verifyEagleById(match.id,{getById,libraryPath,expectedSha:slot.sha256,folderId,getVisibleItem,
            checkLibrary,expectedTotal:expectedLibraryTotal,preserveFolders:match.folders,preserveName:match.name,delays:verificationDelays});
          if(!verified)throw Error('Eagle folder link outcome uncertain; never retry link blindly');
          if(index.info().activeGeneration!==activeGeneration)throw Error('Eagle fingerprint generation changed during confirmation');
          commitVerifiedIndexRows(index,[verified],expectedLibraryTotal);
          recordJobEvent(root,job,{slotKey:key,state:'verified',event:'reuse_physical_verified',
            metadata:{itemId:verified.id,sha256:verified.sha256,resolution:'reused',confirmation:verified.confirmation}});
          out.push({...slot,verified:true,itemId:verified.id,eagleName:verified.name,
            filePath:verified.filePath,sha256:verified.sha256,resolution:'reused',
            savedWidth:verified.width,savedHeight:verified.height,ext:verified.ext});
        }else{
          if(!maySubmitSlot(slot))throw Error('V3 slot may have been submitted; never auto resubmit');
           if(!existsSync(slot.cachePath)||statSync(slot.cachePath).size!==slot.bytes||await sha256File(slot.cachePath)!==slot.sha256)
             throw Error('V3 original cache changed before submission; no Eagle write');
          recordJobEvent(root,job,{slotKey:key,state:'import_intent',
            event:'single_eagle_import_submitting',metadata:{submitIntentRecorded:true}});
          const id=await importLocal({path:slot.cachePath,name:slot.name,folder:folderId,website:url});
          recordJobEvent(root,job,{slotKey:key,state:'import_acknowledged',event:'single_eagle_import_acknowledged',
            metadata:{itemId:id,acknowledgedItemId:id}});
          // Do not reinterpret a different existing ID as a new import. A late
          // duplicate decision is reconciled read-only from the durable journal.
          if(index.hasItemId(id))throw Error('Eagle returned an existing ID for new import; read-only reconciliation required');
          const verified=await verifyEagleById(id,{getById,libraryPath,expectedSha:slot.sha256,folderId,getVisibleItem,
            checkLibrary,expectedTotal:expectedLibraryTotal+1,delays:verificationDelays});
          if(!verified)throw Error('Eagle import accepted but visible member/physical proof unverified; no retry');
          if(index.info().activeGeneration!==activeGeneration)throw Error('Eagle fingerprint generation changed during confirmation');
          commitVerifiedIndexRows(index,[verified],expectedLibraryTotal+1);
          expectedLibraryTotal++;
          recordJobEvent(root,job,{slotKey:key,state:'verified',event:'single_eagle_import_verified',
            metadata:{itemId:id,acknowledgedItemId:id,sha256:verified.sha256,resolution:'imported',confirmation:verified.confirmation}});
          out.push({...slot,verified:true,itemId:id,eagleName:verified.name,
            filePath:verified.filePath,sha256:verified.sha256,resolution:'imported',
            savedWidth:verified.width,savedHeight:verified.height,ext:verified.ext});
        }
      }catch(error){
        if(slot.state!=='needs_read_only_review'&&slot.state!=='verified')
          recordJobEvent(root,job,{slotKey:key,state:'needs_read_only_review',
            event:'eagle_outcome_uncertain',metadata:{error:String(error.message||error),requestFailure:eagleFailureDetails(error)}});
        throw Error('V3 stop with journal; '+slot.name+': '+error.message);
      }finally{release()}
    }
    // Full identity/signature reconciliation once per product, not per image.
    // Any drift blocks publishing a complete product map.
    await guardInventory();checkExclusions();
    job.state='verified';
    recordJobEvent(root,job,{event:exclusions.size?'effective_content_slots_verified':'all_slots_physically_verified',metadata:{excluded:exclusions.size}});
    return {status:'verified',job,images:out};
  }finally{index.close()}
}
