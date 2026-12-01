import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {parseBatchOptions,collectBatchBarriers} from '../scripts/batch-core.mjs';
import {validateRestartEpoch,inspectPriorHold,assertSelectionDisjoint} from '../scripts/batch-isolation.mjs';
const id='123456789012',next='123456789013',finishedAt='2026-01-01T00:00:00.000Z',startUtc='2026-01-01T01:00:00.000Z';
const owners=[{port:41595,pid:101,name:'Eagle',startUtc,responding:true},{port:41596,pid:102,name:'Eagle',startUtc,responding:true}];
const epoch={owners,processes:owners.map(({port,...row})=>row)};
const held='https://img.alicdn.com/a.jpg';
test('isolated batch option is explicit and V2 only; ordinary barrier remains',()=>{
 assert.equal(parseBatchOptions(['urls.txt']).isolatePrior,undefined);
 assert.equal(parseBatchOptions(['urls.txt','--isolate-prior',id]).isolatePrior,id);
 assert.throws(()=>parseBatchOptions(['urls.txt','--isolate-prior',id,'--engine','v3']));
 assert.throws(()=>parseBatchOptions(['urls.txt','--isolate-prior',id,'--isolate-prior',next]));
 assert.deepEqual(collectBatchBarriers({journals:[{items:[{productId:id,status:'needs_read_only_recovery'}]}]}),[{productId:id,reason:'unresolved_prior_batch_attempt'}]);
});
test('both API owners and all Eagle processes must postdate finished attempt',()=>{
 assert.equal(validateRestartEpoch(epoch,finishedAt).length,2);
 assert.throws(()=>validateRestartEpoch({...epoch,owners:owners.slice(0,1)},finishedAt));
 assert.throws(()=>validateRestartEpoch({...epoch,processes:[...epoch.processes,{pid:103,name:'Eagle',startUtc:finishedAt,responding:true}]},finishedAt));
 assert.throws(()=>validateRestartEpoch({...epoch,owners:[owners[0],{...owners[1],name:'Other'}]},finishedAt));
});
test('new product cannot share a protected historical source or its CDN variant',()=>{
 assert.doesNotThrow(()=>assertSelectionDisjoint([{url:'https://img.alicdn.com/b.jpg'}],[held]));
 assert.throws(()=>assertSelectionDisjoint([{url:held}],[held]));
 assert.throws(()=>assertSelectionDisjoint([{url:held+'_q90.jpg_.webp'}],[held]));
});
test('proof is input-scoped, repeatable, and fails closed on snapshot or service drift',async()=>{
 const root=mkdtempSync(join(tmpdir(),'ecom-isolation-test-'));
 try{
  const opts={root,cfg:{eagleMcpUrl:'http://127.0.0.1:41596/mcp'},productId:id,entries:[{productId:next}],inputSha256:'a'.repeat(64),
   priorReader:()=>({evidence:{finishedAt,libraryPath:'example.library',receiptSha256:'b'.repeat(64),protected:16,verified:8,heldSources:[held]},journalFile:'batch-example.json',journalSha256:'c'.repeat(64)}),
   epochReader:()=>epoch,snapshotReader:async()=>({folderSha256:'d'.repeat(64),physicalCount:15})};
  const proof=await inspectPriorHold(opts);
  assert.equal(proof.status,'held_incomplete');assert.equal(proof.noHistoricalReplay,true);
  await inspectPriorHold({...opts,expected:proof});
  await assert.rejects(inspectPriorHold({...opts,entries:[{productId:id}]}));
  await assert.rejects(inspectPriorHold({...opts,inputSha256:'e'.repeat(64),expected:proof}));
  await assert.rejects(inspectPriorHold({...opts,snapshotReader:async()=>({folderSha256:'f'.repeat(64),physicalCount:15}),expected:proof}));
  let count=0;
  await assert.rejects(inspectPriorHold({...opts,snapshotReader:async()=>({folderSha256:String(++count).repeat(64),physicalCount:15})}));
  await assert.rejects(inspectPriorHold({...opts,cfg:{eagleMcpUrl:'http://remote:41596/mcp'}}));
 }finally{rmSync(root,{recursive:true,force:true})}
});
