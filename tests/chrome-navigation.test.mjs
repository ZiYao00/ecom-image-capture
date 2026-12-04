import test from 'node:test';
import assert from 'node:assert/strict';
import {evaluateInNavigatedTab,isNavigationContextRace,canResumeDetachedNavigation} from '../scripts/chrome-navigation.mjs';
test('fresh navigation recovery is limited to a proven zero-write detached new_page failure',()=>{
 const receipt={productId:'12345678901',skuId:'100',phase:'incomplete_before_eagle',eagle:'not_called',images:[],timings:{chromeConnected:1},errors:['Chrome: new_page: Error: Navigating frame was detached'],copied:0};
 const entry={productId:receipt.productId,skuId:receipt.skuId,status:receipt.phase,eagleStatus:receipt.eagle,mainCount:0,detailCount:0,verifiedCount:0,copiedCount:0,directFallbackCount:0,workflowStatus:'incomplete',archiveStatus:null};
 const identity={productId:receipt.productId,skuId:receipt.skuId};
 const binding={engine:'v2',browserMode:'project',browserEndpoint:'http://127.0.0.1:9222',profile:'test-profile',libraryPath:'test-library',inputSha256:'a'.repeat(64)};
 const check=(r={...receipt,navigationContext:binding},e=entry,i=identity)=>canResumeDetachedNavigation(r,e,i,{binding});
 assert.equal(canResumeDetachedNavigation(receipt,entry,identity),false);
 assert.equal(canResumeDetachedNavigation(receipt,entry,identity,{binding,allowLegacy:true}),true);
 const shared={...binding,engine:'v3',browserMode:'shared',profile:null};
 const v3={...receipt,navigationContext:shared,captureVersion:'v3.1-experimental'};
 assert.equal(canResumeDetachedNavigation(v3,entry,{...identity,engine:'v3'},{binding:shared}),true);
 assert.equal(canResumeDetachedNavigation(v3,entry,identity,{binding:shared}),false);
 for(const change of [{browserMode:'project'},{browserEndpoint:'http://127.0.0.1:9333'},{libraryPath:'other'},{inputSha256:'b'.repeat(64)}])
   assert.equal(canResumeDetachedNavigation(v3,entry,{...identity,engine:'v3'},{binding:{...shared,...change}}),false);
 assert.equal(check(),true);
 for(const change of [{leftPageOpen:true},{eagle:'may_have_submitted'},{images:[{}]},{folderIds:{}},{eagleBatches:[]},{productMap:{}},{captureVersion:'v3.1-experimental'},{navigationResume:{}},{timings:{chromeConnected:1,pageOpened:2}},{errors:['Chrome: Captcha/login needed']},{errors:['Chrome: evaluate_script: Navigating frame was detached']}])assert.equal(check({...receipt,navigationContext:binding,...change}),false);
 assert.equal(check({...receipt,navigationContext:binding},{...entry,status:'success'}),false);
 assert.equal(check({...receipt,navigationContext:binding},{...entry,verifiedCount:1}),false);
 assert.equal(check({...receipt,navigationContext:binding},entry,{...identity,skuId:'101'}),false);
 assert.equal(check({...receipt,navigationContext:binding},entry,{...identity,skuId:null}),false);
 const noSku={...v3,skuId:null},noSkuEntry={...entry,skuId:null},noSkuIdentity={...identity,skuId:null,engine:'v3'};
 assert.equal(canResumeDetachedNavigation(noSku,noSkuEntry,noSkuIdentity,{binding:shared}),true);
 assert.equal(canResumeDetachedNavigation(noSku,noSkuEntry,noSkuIdentity,{binding:{...shared,inputSha256:'c'.repeat(64)}}),false);
 assert.equal(canResumeDetachedNavigation({...noSku,navigationContext:undefined},noSkuEntry,noSkuIdentity,{binding:shared}),false);
});
test('only transient Chrome destroyed context errors are retried in same tab',async()=>{
 let runs=0,retries=0;
 const res=await evaluateInNavigatedTab(async()=>{
  runs++;
  if(runs<3)throw Error('evaluate_script: Execution context was destroyed, most likely because of a navigation.');
  return {host:'detail.tmall.com',items:12};
 },{delays:[0,0],wait:async()=>{},onRetry:()=>retries++});
 assert.equal(runs,3);assert.equal(retries,2);
 assert.equal(res.items,12);
});
test('does not retry other Chrome errors or beyond the bounded limit',async()=>{
 let runs=0;
 await assert.rejects(evaluateInNavigatedTab(async()=>{
  runs++;throw Error('Captcha/login needed');
 },{delays:[0],wait:async()=>{}}),/Captcha/);
 assert.equal(runs,1);
 runs=0;
 await assert.rejects(evaluateInNavigatedTab(async()=>{
  runs++;throw Error('Execution context was destroyed');
 },{delays:[0,0],wait:async()=>{}}),/destroyed/);
 assert.equal(runs,3);
 assert.equal(isNavigationContextRace(Error('Chrome target closed')),false);
});
