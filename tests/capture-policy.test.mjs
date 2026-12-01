import test from 'node:test';
import assert from 'node:assert/strict';
import {resolve} from 'node:path';
import {resolveOutputRoot,enforceDirectFallback,DIRECT_FALLBACK_LIMIT,classifyObservedSource,projectVerifiedDelivery,projectCompleteSnapshot,assessBrowserDeliverySelection} from '../scripts/capture-policy.mjs';

test('output precedence: explicit > environment > per-machine config > project output',()=>{
 const root=resolve('C:/Example/ecom');
 assert.equal(resolveOutputRoot(root,undefined,undefined,{}),resolve(root,'output'));
 assert.equal(resolveOutputRoot(root,undefined,'custom',{}),resolve(root,'custom'));
 assert.equal(resolveOutputRoot(root,undefined,'custom',{ECOM_OUTPUT_ROOT:'env'}),resolve(root,'env'));
 assert.equal(resolveOutputRoot(root,'explicit','custom',{ECOM_OUTPUT_ROOT:'env'}),resolve(root,'explicit'));
});
test('direct fallback is never a primary downloader and accepts <=10 distinct unverified assets',()=>{
 const make=n=>({eagle:'partially_verified',images:Array.from({length:n},(_,i)=>({name:'detail-'+i}))});
 assert.equal(DIRECT_FALLBACK_LIMIT,10);
 assert.equal(enforceDirectFallback(make(10),make(10).images.map(x=>x.name)).remaining,0);
 assert.throws(()=>enforceDirectFallback(make(11),make(11).images.map(x=>x.name)),/limit exceeded/);
 assert.throws(()=>enforceDirectFallback({...make(1),eagle:'not_called'},['detail-0']),/partially verified/);
 assert.throws(()=>enforceDirectFallback({...make(1),eagle:'uncertain_no_retry'},['detail-0']),/partially verified/);
 assert.throws(()=>enforceDirectFallback(make(1),['detail-0','detail-0']),/Duplicate/);
 assert.throws(()=>enforceDirectFallback(make(1),['unknown']),/not in unverified/);
});
test('fallback budget remains cumulative across restarts',()=>{
 const receipt={eagle:'partially_verified',
   images:Array.from({length:11},(_,i)=>({name:'detail-'+i})),
   directFallback:Array.from({length:8},(_,i)=>({name:'detail-'+i}))};
 assert.equal(enforceDirectFallback(receipt,['detail-8','detail-9']).remaining,0);
 assert.throws(()=>enforceDirectFallback(receipt,['detail-8','detail-9','detail-10']),/limit exceeded/);
});

const sampleId='1234567890123',folderIds={main:'MAIN-FOLDER',detail:'DETAIL-FOLDER'};
const source=(category,order,{width=750,height=450,complete=true,currentSrc,state='verified',intentRecorded=true}={})=>{
  const name='Tmall-'+sampleId+'-'+category+'-'+String(order).padStart(3,'0');
  const url='https://img.alicdn.com/fixture/'+category+'-'+order+'.gif';
  return {name,category,order,url,observation:{url,currentSrc:currentSrc??url,width,height,complete},
    submission:state==='verified'?{state,itemId:'ITEM_'+category+'_'+order,sha256:'a'.repeat(64),
      sourceUrl:url,folderId:folderIds[category],physicalVerified:true,width,height,intentRecorded}:
      {state,intentRecorded}};
};
test('browser classification separates confirmed content, confirmed one-pixel detail, and unknown',()=>{
 const o=source('detail',1,{width:1,height:1}).observation;
 assert.equal(classifyObservedSource(o,'detail').validity,'noncontent');
 assert.equal(classifyObservedSource(o,'main').validity,'valid');
 for(const variant of [{...o,complete:false},{...o,currentSrc:o.url+'?other'},{...o,width:0},{url:o.url,httpStatus:404}]){
   assert.equal(classifyObservedSource(variant,'detail').validity,'unknown');
 }
 assert.equal(classifyObservedSource({...o,width:750,height:450},'detail').validity,'valid');
});
test('read-only projection preserves original IDs while giving a confirmed never-submitted pixel no display position',()=>{
 const sources=[source('main',1),source('detail',1),source('detail',2,{width:1,height:1,state:'unsubmitted',intentRecorded:false}),source('detail',3)];
 const original=JSON.stringify(sources);
 const v=projectVerifiedDelivery({productId:sampleId,sources,folderIds});
 assert.equal(v.status,'complete_view');assert.deepEqual(v.expected,{main:1,detail:2});
 assert.deepEqual(v.rows.filter(x=>x.category==='detail').map(x=>[x.originalOrder,x.displayOrder,x.itemId]),[[1,1,'ITEM_detail_1'],[3,2,'ITEM_detail_3']]);
 assert.deepEqual(v.previewMaps.detail.items,[[1,'ITEM_detail_1'],[2,'ITEM_detail_3']]);
 assert.equal(v.excluded[0].originalOrder,2);assert.equal(JSON.stringify(sources),original);
});
test('projection never settles a submitted or uncertain pixel and never omits real unavailable sources',()=>{
 for(const state of ['uncertain','verified','unsubmitted']){
   const s=source('detail',2,{width:1,height:1,state,intentRecorded:true});
   const v=projectVerifiedDelivery({productId:sampleId,folderIds,sources:[source('main',1),source('detail',1),s]});
   assert.equal(v.status,'needs_review');assert.equal(v.excluded.length,0);assert.equal(v.previewMaps,null);
 }
 const missing=source('detail',2,{complete:false,state:'unsubmitted',intentRecorded:false});
 const v=projectVerifiedDelivery({productId:sampleId,folderIds,sources:[source('main',1),source('detail',1),missing]});
 assert.equal(v.status,'needs_review');assert.equal(v.expected.detail,2);assert.equal(v.unresolved[0].reason,'source_validity_unknown');
});
test('projection refuses cross-folder or hash conflicts, missing positions and all-empty detail sets',()=>{
 const bad=source('detail',1);bad.submission.folderId='WRONG';
 const v=projectVerifiedDelivery({productId:sampleId,folderIds,sources:[source('main',1),bad]});
 assert.equal(v.status,'needs_review');assert.equal(v.previewMaps,null);
 assert.throws(()=>projectVerifiedDelivery({productId:sampleId,folderIds,sources:[source('main',1),source('detail',2)]}),/contiguous/);
 assert.throws(()=>projectVerifiedDelivery({productId:sampleId,folderIds,sources:[source('main',1),source('detail',1),source('detail',1)]}),/Duplicate/);
 const empty=projectVerifiedDelivery({productId:sampleId,folderIds,sources:[source('main',1),source('detail',1,{width:1,height:1,state:'unsubmitted',intentRecorded:false})]});
 assert.equal(empty.status,'needs_review');assert.equal(empty.previewMaps,null);
});
test('a durable original identity or intent prevents omission even when a later observation is a pixel',()=>{
 const candidate=source('detail',2,{width:1,height:1,state:'unsubmitted',intentRecorded:false});
 candidate.itemId='ALREADYKNOWN1';
 const v=projectVerifiedDelivery({productId:sampleId,folderIds,sources:[source('main',1),source('detail',1),candidate]});
 assert.equal(v.status,'needs_review');assert.equal(v.excluded.length,0);
 const conflict=source('detail',1);conflict.sha256='b'.repeat(64);
 assert.equal(projectVerifiedDelivery({productId:sampleId,folderIds,sources:[source('main',1),conflict]}).status,'needs_review');
});
test('independent complete snapshot projects the exact V1 delivery; conflicting source, counts or digest fail closed',()=>{
 const images=[source('main',1),source('detail',1)].map(s=>({name:s.name,category:s.category,order:s.order,url:s.url,itemId:s.submission.itemId,sha256:s.submission.sha256}));
 const snapshot={productId:sampleId,status:'complete',expected:{main:1,detail:1},counts:{main:1,detail:1},folders:{mainFolderId:folderIds.main,detailFolderId:folderIds.detail},missing:[],invalid:[],
   items:images.map(s=>({name:s.name,category:s.category,order:s.order,sourceUrl:s.url,id:s.itemId,folderId:folderIds[s.category],sha256:s.sha256,width:750,height:450,filePath:'mock/'+s.itemId,bytes:20}))};
 const p=projectCompleteSnapshot({productId:sampleId,images,snapshot});
 assert.equal(p.status,'complete_view');assert.deepEqual(p.previewMaps.detail.items,[[1,'ITEM_detail_1']]);
 const wrong=structuredClone(snapshot);wrong.items[1].sourceUrl+='?changed';
 assert.throws(()=>projectCompleteSnapshot({productId:sampleId,images,snapshot:wrong}),/source mismatch/);
 const digest=structuredClone(snapshot);digest.items[1].sha256='c'.repeat(64);
 assert.throws(()=>projectCompleteSnapshot({productId:sampleId,images,snapshot:digest}),/projection did not verify/);
 const pixel=structuredClone(snapshot);pixel.items[1].width=1;pixel.items[1].height=1;
 assert.throws(()=>projectCompleteSnapshot({productId:sampleId,images,snapshot:pixel}),/projection did not verify/);
 assert.throws(()=>projectCompleteSnapshot({productId:sampleId,images,snapshot:{...snapshot,counts:{main:1,detail:2}}}),/projection did not verify/);
});

test('browser source readiness distinguishes exact loaded image, known size variant and unresolved source',()=>{
 const base='https://img.alicdn.com/imgextra/product.jpg';
 const s={name:'main-001',category:'main',order:1,url:base};
 const obs={url:base,currentSrc:base,complete:true,width:750,height:450};
 assert.equal(assessBrowserDeliverySelection([s],{main:[obs]}).rows[0].state,'loaded_exact');
 const thumb={...obs,url:base+'_80x80.jpg',currentSrc:base+'_80x80.jpg',width:80,height:80};
 const v=assessBrowserDeliverySelection([s],{main:[thumb]});
 assert.equal(v.status,'browser_observed');assert.equal(v.rows[0].state,'loaded_variant');
 assert.equal(v.rows[0].observedUrl,thumb.currentSrc);assert.equal(v.rows[0].url,base);
 for(const bad of [{...obs,complete:false},{...obs,width:0},{...obs,width:1,height:1},
  {...obs,currentSrc:base.replace('product','other')},{...obs,currentSrc:'https://other.example/product.jpg'}]){
   assert.equal(assessBrowserDeliverySelection([s],{main:[bad]}).status,'needs_review');
 }
});
test('browser observations do not cross category or crop identity and do not prove original bytes',()=>{
 const base='https://img.alicdn.com/imgextra/crop~crop,0,0,790,1500~.jpg';
 const s={name:'detail-001',category:'detail',order:1,url:base};
 const other=base.replace('0,0,790','0,1500,790');
 const obs={url:base,currentSrc:other,complete:true,width:790,height:1500};
 assert.equal(assessBrowserDeliverySelection([s],{detail:[obs]}).unresolved,1);
 assert.equal(assessBrowserDeliverySelection([s],{main:[{...obs,currentSrc:base}]}).unresolved,1);
 const accepted=assessBrowserDeliverySelection([s],{detail:[{...obs,currentSrc:base}]});
 assert.equal(accepted.exact,1);assert.equal(accepted.rows[0].sha256,undefined);
});
