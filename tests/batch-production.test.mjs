import test from 'node:test';
import assert from 'node:assert/strict';
import {parseBatchOptions,classifyBatchProduct,collectBatchBarriers,runBatchQueue,BATCH_BUDGETS,summarizeBatchStatus} from '../scripts/batch-core.mjs';
const a={index:1,productId:'12345678901',skuId:'100',fullUrl:'https://detail.tmall.com/item.htm?id=12345678901&skuId=100'};
const b={index:2,productId:'12345678902',skuId:'200',fullUrl:'https://detail.tmall.com/item.htm?id=12345678902&skuId=200'};
test('unified batch engine defaults to V3 and rejects V2; budgets cover nested CLI',()=>{
 assert.equal(parseBatchOptions(['a.json']).engine,'v3');
 assert.throws(()=>parseBatchOptions(['a.json','--engine','v2']),/retired/);
 assert.deepEqual(parseBatchOptions(['a.json','--engine','v3','--apply']),{file:'a.json',mode:'--apply',engine:'v3'});
 assert.throws(()=>parseBatchOptions(['a.json','--engine','v4']),/retired/);
 assert.ok(BATCH_BUDGETS.capture>60000+90000+BATCH_BUDGETS.worker);
 assert.ok(BATCH_BUDGETS.recovery>840000);
});
test('SKU conflict and unknown identities are never silently skipped as completed',()=>{
 const done={status:'success',workflowStatus:'complete',skuId:'100'};
 assert.equal(classifyBatchProduct(a,done,true,{skuId:'100'}),'skipped_existing_complete');
 assert.equal(classifyBatchProduct({...a,skuId:'101'},done,true,{skuId:'100'}),'existing_sku_conflict');
 assert.equal(classifyBatchProduct(a,done,true,{skuId:'101'}),'existing_sku_conflict');
 assert.equal(classifyBatchProduct({...a,skuId:null},done,true,{skuId:'100'}),'existing_sku_unknown');
 assert.equal(classifyBatchProduct(a,null,false,null,true),'existing_sku_unknown');
 assert.equal(classifyBatchProduct(a,null,false),'ready_for_new_capture');
});
test('prior persisted unresolved attempts and orphan V3 journals block new writes',()=>{
 const journals=[{items:[{productId:a.productId,status:'invoking_capture'},{productId:b.productId,status:'needs_browser_safe_resume',zeroWriteLocalScan:true}]}];
 assert.deepEqual(collectBatchBarriers({journals}).map(x=>x.productId),[a.productId]);
 assert.deepEqual(collectBatchBarriers({journals,products:{[a.productId]:{status:'success',workflowStatus:'complete'}}}),[]);
 assert.equal(collectBatchBarriers({jobs:[{productId:b.productId,state:'planned',slots:[{state:'planned'}]}]}).length,1);
});
test('verified historical non-content exclusions do not block later batches, but unproven or unfinished slots do',()=>{
 const proof={category:'detail',order:10,name:'Tmall-12345678901-detail-010',sourceUrl:'https://example.test/pixel.gif',
   reason:'loaded_exact_one_pixel',observation:{url:'https://example.test/pixel.gif',currentSrc:'https://example.test/pixel.gif',complete:true,width:1,height:1},
   historicalSubmission:'historical_uncertain',requestOutcome:'not_inferred',evidenceSha256:'a'.repeat(64)};
 const excluded={category:proof.category,order:proof.order,name:proof.name,url:proof.sourceUrl,state:'excluded_noncontent',itemId:null,submitIntentRecorded:false,exclusion:proof};
 const job={productId:a.productId,state:'verified',slots:[{state:'verified'},excluded],recovery:{exclusions:[proof]}};
 const products={[a.productId]:{status:'success',workflowStatus:'complete'}};
 const barriers=(j=job,p=products,verifyHistoricalJob=()=>true)=>collectBatchBarriers({jobs:[j],products:p,verifyHistoricalJob});
 const blocked=[{productId:a.productId,reason:'unfinished_v3_job'}];
 assert.deepEqual(barriers(),[]);
 assert.deepEqual(barriers(job,products,()=>false),blocked);
 assert.deepEqual(barriers(job,products,()=>{throw Error('missing persisted evidence')}),blocked);
 assert.deepEqual(barriers({...job,recovery:undefined}),blocked);
 assert.deepEqual(barriers({...job,slots:[{state:'verified'},{...excluded,exclusion:undefined}]}),blocked);
 assert.deepEqual(barriers({...job,slots:[{state:'verified'},{...excluded,submitIntentRecorded:true}]}),blocked);
 assert.deepEqual(barriers({...job,slots:[{state:'verified'},{...excluded,uncertain:true}]}),blocked);
 assert.deepEqual(barriers({...job,slots:[{state:'verified'},{...excluded,itemId:'unexpected'}]}),blocked);
 assert.deepEqual(barriers({...job,slots:[{state:'verified'},{...excluded,sha256:'b'.repeat(64)}]}),blocked);
 const badProof={...proof,observation:{...proof.observation,width:0}};
 assert.deepEqual(barriers({...job,slots:[{state:'verified'},{...excluded,exclusion:badProof}],recovery:{exclusions:[badProof]}}),blocked);
 assert.deepEqual(barriers({...job,slots:[{state:'verified'},excluded,{state:'import_intent'}]}),blocked);
 assert.deepEqual(barriers({...job,state:'planned'}),blocked);
 assert.deepEqual(barriers(job,{}),blocked);
 assert.deepEqual(barriers({...job,slots:[excluded]}),blocked);
});
function setup(overrides={}){
 const events=[],rows=[];
 const base={entries:[a,b],engine:'v3',classify:()=> 'ready_for_new_capture',barriers:()=>[],
  run:(kind,x)=>{events.push([kind,x.productId]);return{ok:true,result:{status:'complete'},recovered:kind==='recover'}},
  saveRow:(x,r)=>rows.push({id:x.productId,...r}),canRecover:()=>true,
  refreshIndex:()=>{events.push(['index']);return{ok:true}},
  verifyDelivery:(x,o)=>{events.push(['verify',x.productId,!!o?.apply]);return{ok:true,result:{status:'complete'}}}};
 return {events,rows,result:runBatchQueue({...base,...overrides})};
}
test('V3 batch uses one safe recovery then independent finalization before continuing',()=>{
 const order=[];
 const f=setup({run:(kind,x)=>{order.push([kind,x.productId]);if(kind==='capture'&&x===a)return{ok:false,result:{status:'incomplete'},code:2};return{ok:true,recovered:kind==='recover'};}});
 assert.deepEqual(order,[['capture',a.productId],['recover',a.productId],['capture',b.productId]]);
 assert.deepEqual(f.result.summary.map(x=>x.status),['complete','complete']);
 assert.ok(f.events.some(x=>x[0]==='verify'&&x[1]===a.productId&&x[2]===true));
});
test('V2 opt-in safe recovery can reconcile a protected partial attempt without capture replay',()=>{
 const order=[];
 const f=setup({engine:'v2',allowLegacyRecovery:true,run:(kind,x)=>{order.push([kind,x.productId]);if(kind==='capture'&&x===a)return{ok:false,result:{status:'incomplete'},code:2,uncertainProcess:false};return{ok:true,recovered:kind==='recover'};}});
 assert.deepEqual(order,[['capture',a.productId],['recover',a.productId],['capture',b.productId]]);
 assert.equal(f.result.halt,null);
});
test('one proven detached navigation may resume in the current engine; uncertain failure never resumes',()=>{
 for(const engine of ['v2','v3']){
   const calls=[];
   const f=setup({engine,canResumeDetached:()=>true,run:(kind,x)=>{calls.push([kind,x.productId]);return kind==='capture'&&x===a?{ok:false,code:2,uncertainProcess:false,result:{status:'incomplete_before_eagle'}}:{ok:true}}});
   assert.deepEqual(calls,[['capture',a.productId],['resume-detached',a.productId],['capture',b.productId]]);
   assert.equal(f.result.halt,null);
 }
 const calls=[];
 const f=setup({engine:'v3',canResumeDetached:()=>true,canAutoRecover:()=>false,run:kind=>{calls.push(kind);return {ok:false,code:2,uncertainProcess:true}}});
 assert.deepEqual(calls,['capture']);assert.ok(f.result.halt);
});
test('batch status identifies the bound active coordinator and never restarts an unbound journal',()=>{
 const journal={status:'running',engine:'v3',coordinatorPid:12,workflowStartedAt:'t',items:[{productId:a.productId,status:'invoking_capture'},{productId:b.productId,status:'planned'}]};
 const lock={status:'active',pid:12,startedAt:'t'},child={status:'active'};
 assert.equal(summarizeBatchStatus(journal,lock,child).status,'running');
 assert.equal(summarizeBatchStatus(journal,{...lock,pid:13},child).status,'active_owner_unconfirmed');
 assert.equal(summarizeBatchStatus(journal,{status:'absent'},child).status,'needs_read_only_review');
 const s=summarizeBatchStatus({...journal,status:'partial'},{status:'absent'},child,{[a.productId]:{status:'success',workflowStatus:'complete'}});
 assert.equal(s.registryComplete,1);assert.equal(s.journalComplete,0);assert.equal(s.noAutomaticRestart,true);
});
test('timeout or uncertain child does not trigger automatic recovery or later captures',()=>{
 let calls=0;
 const f=setup({run:()=>{calls++;return{ok:false,uncertainProcess:true}},canAutoRecover:x=>!x.uncertainProcess});
 assert.equal(calls,1);assert.equal(f.result.summary[1].status,'not_started_due_to_batch_halt');
});
test('new queue cannot bypass unresolved earlier batch attempt',()=>{
 const f=setup({barriers:()=>[{productId:'12345678909',reason:'unresolved_prior_batch_attempt'}]});
 assert.equal(f.events.length,0);assert.equal(f.result.summary[0].status,'blocked_by_prior_attempt');
});
test('completed entries are independently verified without a new capture; failed verification halts',()=>{
 const f=setup({classify:()=> 'skipped_existing_complete',verifyDelivery:()=>({ok:false})});
 assert.equal(f.events.length,0);assert.equal(f.result.summary[0].status,'needs_read_only_recovery');
 assert.equal(f.result.summary[1].status,'not_started_due_to_batch_halt');
});
test('V2 runner never selects V3 recovery implicitly',()=>{
 let calls=0;
 const f=setup({engine:'v2',run:()=>{calls++;return{ok:false,result:{status:'incomplete'}}}});
 assert.equal(calls,1);assert.equal(f.result.summary[1].status,'not_started_due_to_batch_halt');
});
