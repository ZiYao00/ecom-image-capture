import test from 'node:test';
import assert from 'node:assert/strict';
import {parseBatchUrls,classifyBatchProduct,shouldHaltBatchAfterAttempt,isV2StitchProbeTimeout,runBatchQueue} from '../scripts/batch-core.mjs';
const a='https://detail.tmall.com/item.htm?abbucket=11&id=644572484093&pisk=literal-tracking-token';
const b='https://detail.tmall.com/item.htm?abbucket=4&id=976328773394&skuId=5946756932483&xxc=taobaoSearch';
test('batch parser preserves complete original URLs and ordered item IDs',()=>{
 const items=parseBatchUrls('\uFEFF'+a+'\r\n# comment\r\n'+b+'\r\n');
 assert.equal(items.length,2);
 assert.equal(items[0].fullUrl,a);assert.equal(items[0].productId,'644572484093');
 assert.equal(items[1].fullUrl,b);assert.equal(items[1].skuId,'5946756932483');
 assert.equal(items[1].index,2);
});
test('batch accepts a JSON string-array while refusing duplicate IDs and invalid domains',()=>{
 assert.deepEqual(parseBatchUrls(JSON.stringify([b])).map(x=>x.productId),['976328773394']);
 assert.throws(()=>parseBatchUrls(a+'\n'+a),/Duplicate product/);
 assert.throws(()=>parseBatchUrls('https://evil.example/item.htm?id=644572484093'),/Invalid Tmall/);
 assert.throws(()=>parseBatchUrls(' '),/Empty batch/);
 assert.throws(()=>parseBatchUrls(Array.from({length:41},(_,i)=>
  'https://detail.tmall.com/item.htm?id='+String(12345678901+i)).join('\n')),/Batch count/);
});
test('complete/partial/preexisting products are never silently resubmitted',()=>{
 const entry={productId:'644572484093'};
 assert.equal(classifyBatchProduct(entry,{status:'success',workflowStatus:'complete'},true),'skipped_existing_complete');
 assert.equal(classifyBatchProduct(entry,{status:'incomplete',workflowStatus:'incomplete'},true),'skipped_existing_needs_review');
 assert.equal(classifyBatchProduct(entry,null,true),'skipped_existing_needs_review');
 assert.equal(classifyBatchProduct(entry,{status:'incomplete'},false),'skipped_registry_without_receipt');
 assert.equal(classifyBatchProduct(entry,null,false),'ready_for_new_capture');
});

test('batch stops later writes on an uncertain import, timeout or shared failure',()=>{
 assert.equal(shouldHaltBatchAfterAttempt({status:'needs_read_only_recovery',result:{status:'incomplete'}}),true);
 assert.equal(shouldHaltBatchAfterAttempt({status:'needs_read_only_recovery',result:null}),true);
 assert.equal(shouldHaltBatchAfterAttempt({status:'needs_browser_safe_resume',result:{status:'incomplete_before_eagle',error:'Chrome: Tmall access abnormal'}}),true);
 assert.equal(shouldHaltBatchAfterAttempt({status:'complete'}),false);
});
test('batch continues only for proven product-local scan failure with no Eagle writes',()=>{
 const result={status:'incomplete_before_eagle',error:'Chrome: Main/detail images incomplete: main=5 detail=0'};
 const receipt={phase:'incomplete_before_eagle',eagle:'not_called',images:[]};
 assert.equal(shouldHaltBatchAfterAttempt({status:'needs_browser_safe_resume',result,receipt}),false);
 assert.equal(shouldHaltBatchAfterAttempt({status:'needs_browser_safe_resume',result,receipt:{...receipt,eagle:'may_have_submitted'}}),true);
 assert.equal(shouldHaltBatchAfterAttempt({status:'needs_browser_safe_resume',result,receipt:null}),true);
});

function probeTimeoutReceipt(){
 return {phase:'success',eagle:'verified',autoStitchEnabled:true,archive:{status:'complete'},productMap:{status:'complete',mirrorStatus:'complete'},
 selected:{main:1,detail:1},images:[{verified:true,itemId:'MAINITEM123',sha256:'a'.repeat(64)},{verified:true,itemId:'DETAILITEM123',sha256:'b'.repeat(64)}],
 eagleBatches:[{status:'verified'}],postprocess:{stitch:{status:'needs_read_only_review',error:'ffprobe.exe failed: spawnSync ffprobe.exe ETIMEDOUT'}}};
}
test('V2 stitch-only recovery requires complete original proof and a confirmed probe timeout',()=>{
 const receipt=probeTimeoutReceipt(),attempt={code:2,uncertainProcess:false,receipt};
 assert.equal(isV2StitchProbeTimeout(attempt),true);
 assert.equal(isV2StitchProbeTimeout({...attempt,uncertainProcess:true}),false);
 assert.equal(isV2StitchProbeTimeout({...attempt,receipt:{...receipt,archive:{status:'partial'}}}),false);
 assert.equal(isV2StitchProbeTimeout({...attempt,receipt:{...receipt,postprocess:{stitch:{status:'needs_read_only_review',error:'Eagle item_add timeout'}}}}),false);
});
test('V2 queue can finish an independently proven probe failure once, then continue without recapture',()=>{
 const entries=parseBatchUrls(a+'\n'+b),calls=[];
 const result=runBatchQueue({entries,classify:()=> 'ready_for_new_capture',barriers:()=>[],saveRow:()=>{},
  canFinishPostprocess:()=>true,
  run:(kind,e)=>{calls.push([kind,e.productId]);if(kind==='capture'&&e.index===1)return {ok:false,code:2,receipt:probeTimeoutReceipt(),uncertainProcess:false};
   return {ok:true,recovered:kind==='finish',finalized:false};},
  verifyDelivery:(_e,{apply=false}={})=>({ok:true,result:{apply}})});
 assert.equal(result.halt,null);assert.deepEqual(calls.map(x=>x[0]),['capture','finish','capture']);
 assert.equal(result.summary[0].verification.apply,true);
 const failed=runBatchQueue({entries,classify:()=> 'ready_for_new_capture',barriers:()=>[],saveRow:()=>{},
  canFinishPostprocess:()=>true,run:(kind)=>kind==='capture'?{ok:false,code:2,receipt:probeTimeoutReceipt(),uncertainProcess:false}:{ok:false,error:'unverified stitch marker'},
  verifyDelivery:()=>({ok:true})});
 assert.equal(failed.summary[1].status,'not_started_due_to_batch_halt');
});

function sourceMetadataFailure(){
 const rows=[
  {name:'main-001',category:'main',order:1,url:'https://img.alicdn.com/imgextra/a.jpg',httpStatus:200,mime:'image/jpeg',contentLength:100,state:'reachable'},
  {name:'detail-001',category:'detail',order:1,url:'https://img.alicdn.com/imgextra/b.jpg',httpStatus:404,mime:'image/gif',contentLength:49,state:'unavailable'}
 ];
 const sourcePreflight={schemaVersion:1,stage:'pre_eagle',method:'HEAD',bodyDownloaded:false,
  expected:2,status:'local_unavailable',rows,reachable:1,unavailable:1,unknown:0};
 return {result:{status:'incomplete_before_eagle',error:'Chrome: Source metadata preflight unavailable: 1 selected source(s)'},
  receipt:{phase:'incomplete_before_eagle',eagle:'not_called',images:[],selected:{main:1,detail:1},
    scan:{browserReadiness:{status:'browser_observed',expected:2,unresolved:0,rows:rows.map(x=>({name:x.name,category:x.category,order:x.order,url:x.url,state:'loaded_exact',observedUrl:x.url,width:100,height:100,complete:true}))}},sourcePreflight}};
}
test('confirmed local metadata failure may continue only before all Eagle writes',()=>{
 const x=sourceMetadataFailure();
 assert.equal(shouldHaltBatchAfterAttempt({status:'needs_browser_safe_resume',...x}),false);
 for(const mutation of [{folderIds:{detail:'DETAIL'}},{archive:{status:'partial'}},{eagle:'may_have_submitted'},{eagleBatches:[{status:'submitting'}]},{images:[{name:'main-001'}]},{selected:{main:1,detail:2}}]){
  assert.equal(shouldHaltBatchAfterAttempt({status:'needs_browser_safe_resume',...x,receipt:{...x.receipt,...mutation}}),true);
 }
 const bad=structuredClone(x);bad.receipt.sourcePreflight.rows[1].httpStatus=429;
 assert.equal(shouldHaltBatchAfterAttempt({status:'needs_browser_safe_resume',...bad}),true);
});
test('only confirmed exited zero-write metadata failure can continue to next product',()=>{
 const entries=parseBatchUrls(a+'\n'+b);
 const run=(uncertainProcess)=>{
  const calls=[];
  const r=runBatchQueue({entries,classify:()=> 'ready_for_new_capture',barriers:()=>[],saveRow:()=>{},
   run:(kind,e)=>{calls.push(e.productId);return e.index===1?{ok:false,code:2,uncertainProcess,...sourceMetadataFailure()}:{ok:true};},
   verifyDelivery:()=>({ok:true})});
  return {r,calls};
 };
 const safe=run(false);assert.equal(safe.r.halt,null);assert.equal(safe.calls.length,2);
 assert.equal(safe.r.summary[0].zeroWriteLocalScan,true);assert.equal(safe.r.summary[1].status,'complete');
 const uncertain=run(true);assert.equal(uncertain.calls.length,1);assert.equal(uncertain.r.summary[1].status,'not_started_due_to_batch_halt');
});
test('local source failure must match the same complete browser-observed selection',()=>{
 const a=sourceMetadataFailure();
 for(const mutate of [
  x=>{x.receipt.scan.browserReadiness.rows[1].url+='?changed'},
  x=>{x.receipt.scan.browserReadiness.rows[1].state='unresolved'},
  x=>{x.receipt.scan.browserReadiness.rows[1].width=0},
  x=>{x.receipt.scan.browserReadiness.rows.pop()},
  x=>{x.receipt.scan.browserReadiness.unresolved=1}
 ]){
  const x=structuredClone(a);mutate(x);
  assert.equal(shouldHaltBatchAfterAttempt({status:'needs_browser_safe_resume',...x}),true);
 }
});
