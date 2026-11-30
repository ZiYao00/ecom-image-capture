// Shared, executable policy. Historical notes are not an execution authority.
import {resolve} from 'node:path';

export const DIRECT_FALLBACK_LIMIT = 10;

export function resolveOutputRoot(projectRoot, explicit, configured, environment=process.env) {
  const selected = explicit || environment.ECOM_OUTPUT_ROOT || configured || 'output';
  if(typeof selected!=='string' || !selected.trim()) throw Error('Invalid output root');
  return resolve(projectRoot,selected);
}
export function enforceDirectFallback(receipt, newNames) {
  if (!receipt || !Array.isArray(receipt.images) || !Array.isArray(newNames))
    throw Error('Fallback requires a receipt and an array of image names');
  if (!['partially_verified'].includes(receipt.eagle))
    throw Error('Direct fallback requires a finished, partially verified Eagle batch');
  const expected=new Set(receipt.images.filter(x=>x.verified!==true).map(x=>x.name));
  const already=new Set((receipt.directFallback||[]).map(x=>x.name));
  const requested=new Set(newNames);
  if(requested.size!==newNames.length)throw Error('Duplicate fallback image requested');
  for(const name of requested){
    if(typeof name!=='string'||!expected.has(name))throw Error('Fallback image not in unverified Eagle records: '+name);
  }
  const total=new Set([...already,...requested]);
  if(total.size>DIRECT_FALLBACK_LIMIT)
    throw Error('Direct fallback limit exceeded: '+total.size+'/'+DIRECT_FALLBACK_LIMIT);
  return {limit:DIRECT_FALLBACK_LIMIT,previous:already.size,requested:requested.size,remaining:DIRECT_FALLBACK_LIMIT-total.size};
}
export function readbackNeedsRetry(verification) {
  return !!verification && (
    verification.records?.some(item=>item.verified!==true) ||
    (verification.issues||[]).length>0
  );
}

// Browser observations concern content, not the outcome of Eagle writes.
// HTTP status, an unloaded element, or a different currentSrc never proves
// that a selected source is a non-content resource.
export function classifyObservedSource(observation,category){
  const o=observation||{};
  if(!['main','detail'].includes(category)||typeof o.url!=='string'||!o.url||
     o.complete!==true||o.currentSrc!==o.url||!Number.isInteger(o.width)||
     !Number.isInteger(o.height)||o.width<1||o.height<1)
    return {validity:'unknown',reason:'observation_not_proven'};
  if(category==='detail'&&o.width===1&&o.height===1)
    return {validity:'noncontent',reason:'loaded_exact_one_pixel'};
  return {validity:'valid',reason:'loaded_exact_image'};
}

// Pure, read-only delivery projection. Original identity and submission
// state are independent. It cannot persist a map, authorize imports, settle
// an uncertain write, or override an existing receipt. In particular a
// non-content observation never resolves an old submitted/unknown position.
export function projectVerifiedDelivery({productId,sources,folderIds}={}){
  if(!/^\d{8,16}$/.test(String(productId||''))||!Array.isArray(sources)||!sources.length||
     !folderIds?.main||!folderIds?.detail)throw Error('Invalid delivery projection identity');
  const categories=['main','detail'],seen=new Set(),ordered={main:[],detail:[]};
  for(const s of sources){
    if(!s||!categories.includes(s.category)||!Number.isInteger(s.order)||s.order<1||
       s.name!=='Tmall-'+productId+'-'+s.category+'-'+String(s.order).padStart(3,'0')||
       typeof s.url!=='string'||!s.url.startsWith('https://')||
       !['unsubmitted','uncertain','verified'].includes(s.submission?.state))
      throw Error('Invalid source projection position');
    if(seen.has(s.name))throw Error('Duplicate source projection position');
    seen.add(s.name);ordered[s.category].push(s);
  }
  const rows=[],counts={main:0,detail:0},expected={main:0,detail:0},excluded=[],unresolved=[];
  for(const category of categories){
    ordered[category].sort((a,b)=>a.order-b.order);
    if(!ordered[category].length||ordered[category].some((s,i)=>s.order!==i+1))
      throw Error('Original source positions must be complete and contiguous');
    for(const s of ordered[category]){
      const base={category,originalOrder:s.order,originalName:s.name,sourceUrl:s.url};
      const p=s.submission;
      const observation=s.observation?.url===s.url?s.observation:null;
      const assessment=classifyObservedSource(observation,category);
      const provenPhysical=p.state==='verified'&&p.sourceUrl===s.url&&p.folderId===folderIds[category]&&
        typeof p.itemId==='string'&&/^[A-Za-z0-9_-]{8,64}$/.test(p.itemId)&&
        /^[a-f0-9]{64}$/.test(p.sha256||'')&&p.physicalVerified===true&&
        Number.isInteger(p.width)&&p.width>0&&Number.isInteger(p.height)&&p.height>0&&
        (!s.itemId||s.itemId===p.itemId)&&(!s.sha256||s.sha256===p.sha256);
      if(p.state==='unsubmitted'&&assessment.validity==='noncontent'&&
         p.intentRecorded===false&&!p.itemId&&!p.sha256&&
         !s.itemId&&!s.sha256&&s.verified!==true&&!s.acknowledged){
        excluded.push({...base,reason:assessment.reason});continue;
      }
      expected[category]++;
      if(provenPhysical&&assessment.validity!=='noncontent'&&
         !(category==='detail'&&p.width===1&&p.height===1)){
        rows.push({...base,displayOrder:++counts[category],itemId:p.itemId,sha256:p.sha256});
      }else{
        unresolved.push({...base,validity:assessment.validity,submissionState:p.state,
          reason:p.state==='uncertain'?'write_outcome_unresolved':
            p.state==='verified'?'physical_or_content_proof_conflict':
            assessment.validity==='noncontent'?'exclusion_evidence_incomplete':
            assessment.validity==='unknown'?'source_validity_unknown':'not_yet_verified'});
      }
    }
  }
  const complete=unresolved.length===0&&expected.main>0&&expected.detail>0;
  // Never publish a partial or empty product. The original sequence is still
  // present in rows/excluded; only a complete view gets dense display orders.
  const previewMaps=complete?Object.fromEntries(categories.map(c=>[c,{v:1,pid:String(productId),c,
    items:rows.filter(x=>x.category===c).map(x=>[x.displayOrder,x.itemId])}])):null;
  return {status:complete?'complete_view':'needs_review',expected,verified:counts,
    rows,excluded,unresolved,previewMaps};
}

// Adapt independently verified current snapshots to the same read-only view.
// The live original-receipt/map readers keep their existing strict contract.
// This adapter is for complete, already verified sets, not historical omissions.
export function projectCompleteSnapshot({productId,images,snapshot}={}){
  if(snapshot?.status!=='complete'||String(snapshot.productId)!==String(productId)||
     !Array.isArray(images)||!images.length||!Array.isArray(snapshot.items)||
     snapshot.items.length!==images.length||snapshot.missing?.length||snapshot.invalid?.length)
    throw Error('Complete independent snapshot required');
  const byName=new Map(snapshot.items.map(x=>[x.name,x]));
  if(byName.size!==images.length)throw Error('Independent snapshot contains duplicate positions');
  const folderIds={main:snapshot.folders?.mainFolderId,detail:snapshot.folders?.detailFolderId};
  const sources=images.map(s=>{
    const p=byName.get(s.name);
    if(!p||p.category!==s.category||p.order!==s.order||p.sourceUrl!==s.url)
      throw Error('Independent snapshot source mismatch: '+s.name);
    return {...s,submission:{state:'verified',sourceUrl:p.sourceUrl,folderId:p.folderId,
      itemId:p.id,sha256:p.sha256,width:p.width,height:p.height,
      physicalVerified:typeof p.filePath==='string'&&p.filePath.length>0&&Number.isSafeInteger(p.bytes)&&p.bytes>0}};
  });
  const view=projectVerifiedDelivery({productId,sources,folderIds});
  if(view.status!=='complete_view'||view.verified.main!==snapshot.counts?.main||
     view.verified.detail!==snapshot.counts?.detail||view.expected.main!==snapshot.expected?.main||
     view.expected.detail!==snapshot.expected?.detail)
    throw Error('Independent delivery projection did not verify');
  return view;
}

// Use the existing narrow size/quality suffix rules for source identity.
// Never treat crop segments or unrelated resources as interchangeable.
export const normalizeCdnImageVariant = s => s.replace(/(\.png|\.jpe?g)_q\d+\.jpg_\.webp$/i, '$1')
  .replace(/(\.png|\.jpe?g)_\d+x\d+.*$/i, '$1');
const observedCdnUrl=value=>{
  if(typeof value!=='string')return '';
  const url=value.trim().replace(/&amp;/g,'&').replace(/^\/\//,'https://');
  try{
    const p=new URL(url);
    if(p.protocol!=='https:'||p.username||p.password||
       !/(?:^|\.)(?:alicdn\.com|taobaocdn\.com|tbcdn\.cn)$/i.test(p.hostname))return '';
    return url;
  }catch{return ''}
};

// A displayed thumbnail or known variant is browser evidence only, not
// proof that the exact delivery URL is accessible or has identical bytes.
export function assessBrowserDeliverySelection(slots,{main=[],detail=[]}={}){
  if(!Array.isArray(slots)||!slots.length||!Array.isArray(main)||!Array.isArray(detail))
    throw Error('Invalid browser selection observations');
  const observations={main,detail},rows=[];
  for(const slot of slots){
    if(!['main','detail'].includes(slot?.category)||!observedCdnUrl(slot.url)||
       !Number.isInteger(slot.order)||slot.order<1||typeof slot.name!=='string')
      throw Error('Invalid selected source observation identity');
    const key=normalizeCdnImageVariant(slot.url);
    const candidates=observations[slot.category].filter(o=>{
      const selected=observedCdnUrl(o?.url),current=observedCdnUrl(o?.currentSrc);
      return selected&&current&&normalizeCdnImageVariant(selected)===key&&
        normalizeCdnImageVariant(current)===key&&o.complete===true&&
        Number.isInteger(o.width)&&Number.isInteger(o.height)&&o.width>0&&o.height>0&&
        !(o.width===1&&o.height===1);
    });
    const o=candidates.find(x=>observedCdnUrl(x.currentSrc)===slot.url)||candidates[0];
    rows.push({name:slot.name,category:slot.category,order:slot.order,url:slot.url,
      state:o?(observedCdnUrl(o.currentSrc)===slot.url?'loaded_exact':'loaded_variant'):'unresolved',
      ...(o?{observedUrl:observedCdnUrl(o.currentSrc),width:o.width,height:o.height,complete:true}:{})});
  }
  const unresolved=rows.filter(r=>r.state==='unresolved').length;
  return {status:unresolved?'needs_review':'browser_observed',expected:rows.length,
    exact:rows.filter(r=>r.state==='loaded_exact').length,
    variants:rows.filter(r=>r.state==='loaded_variant').length,unresolved,rows};
}
