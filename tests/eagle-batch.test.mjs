import test from 'node:test';
import assert from 'node:assert/strict';
import {importEagleInBatches} from '../scripts/eagle-batch.mjs';
const source=Array.from({length:9},(_,n)=>({name:'Tmall-1234567890123-detail-'+String(n+1).padStart(3,'0'),
  category:'detail',order:n+1,url:'https://img.alicdn.com/item-'+n+'.jpg',website:'https://detail.tmall.com/item.htm?id=1234567890123'}));
test('journaled batches submit each source once, verify physical files and classification',async()=>{
  const adds=[],events=[],records=new Map();
  const result=await importEagleInBatches(source,{
    batchSize:4,
    add:async items=>{adds.push(items.map(x=>x.name));return items.map(x=>{
      const id='ID'+(records.size+1);
      records.set(id,{id,name:x.name,ext:'jpg',filePath:'X:/images/'+id+'.info/a.jpg',width:750,height:450,folders:['DETAIL']});
      return {itemId:id,success:true,name:x.name};
    });},
    read:async ids=>ids.map(id=>records.get(id)),
    exists:()=>true,
    record:async e=>events.push(e)
  });
  assert.deepEqual(adds.map(x=>x.length),[4,4,1]);
  assert.equal(new Set(adds.flat()).size,9);
  assert.equal(result.records.filter(x=>x.verified).length,9);
  assert.equal(result.groups.length,3);
  assert.ok(result.groups.every(x=>x.status==='verified'));
  assert.equal(events.filter(x=>x.status==='submitting').length,3);
});
test('acknowledged item with no physical file stays partial; item_add is never retried',async()=>{
  let submissions=0;
  const result=await importEagleInBatches(source.slice(0,1),{
    batchSize:4,
    add:async items=>{submissions++;return [{itemId:'BAD',name:items[0].name,success:true}]},
    read:async()=>[{id:'BAD',name:source[0].name,ext:'jpg',
      filePath:'X:/images/BAD.info/a.jpg',width:750,height:450}],
    exists:()=>false,
    delays:[0],record:()=>{}
  });
  assert.equal(submissions,1);
  assert.equal(result.records[0].verified,false);
  assert.equal(result.groups[0].status,'partial');
});

test('transport failure preserves completed prefix and the protected intent, never submits tail',async()=>{
 const calls=[],events=[],known=new Map();
 const result=await importEagleInBatches(source,{batchSize:4,delays:[0],
  add:async items=>{calls.push(items.map(x=>x.name));if(calls.length===2)throw Error('transport timeout');
   return items.map((x,i)=>{const id='VERIFIEDITEM'+i;known.set(id,{id,name:x.name,width:750,height:450,ext:'jpg',filePath:'mock/'+id});return {itemId:id,name:x.name,success:true};});},
  read:async ids=>ids.map(id=>known.get(id)),exists:()=>true,
  record:(batch,positions)=>events.push({batch,positions})
 });
 assert.equal(calls.length,2);assert.equal(result.records.length,source.length);
 assert.equal(result.records.filter(x=>x.verified).length,4);
 assert.equal(result.groups[0].status,'verified');assert.equal(result.groups[1].status,'partial');
 assert.equal(result.groups[1].outcomeUncertain,true);assert.equal(result.groups[1].failureStage,'item_add');
 assert.equal(result.groups[1].unsubmitted,1);assert.equal(result.returnedIds.length,4);
 assert.ok(result.records.slice(4,8).every(x=>x.submissionStatus==='submitted_outcome_uncertain'));
 assert.equal(result.records[8].submissionStatus,'not_submitted_due_to_prior_uncertain_batch');
 const intent=events.find(x=>x.batch.index===2&&x.batch.status==='submitting');
 assert.equal(intent.positions.filter(x=>x.verified).length,4);
});
test('readback transport failure never loses recorded acknowledgment or resubmits',async()=>{
 let added=0,reads=0;
 const result=await importEagleInBatches(source,{batchSize:4,delays:[0],
  add:async items=>{added++;return items.map((x,i)=>({itemId:'READBACKITEM'+i,name:x.name,success:true}));},
  read:async()=>{reads++;throw Error('readback timeout')},exists:()=>true
 });
 assert.equal(added,1);assert.equal(reads,1);
 assert.equal(result.groups[0].failureStage,'item_get');
 assert.equal(result.groups[0].ids.length,4);assert.equal(result.groups[0].unsubmitted,5);
 assert.equal(result.records.length,9);
});
test('physical hash proof is durable before a later batch intent; no re-submit on transport loss',async()=>{
 const records=new Map(),events=[],calls=[];
 const result=await importEagleInBatches(source,{batchSize:4,delays:[0],
   add:async items=>{calls.push(items);if(calls.length===2)throw Error('transport timeout');
     return items.map((x,i)=>{const id='PROVENITEM'+i;records.set(id,{id,name:x.name,ext:'jpg',filePath:'mock/'+id,width:750,height:450});return {itemId:id,name:x.name,success:true};});},
   read:async ids=>ids.map(id=>records.get(id)),exists:()=>true,
   proveRecord:async r=>({filePath:r.filePath,bytes:20,sha256:'a'.repeat(64)}),
   record:(batch,positions)=>events.push({batch,positions})
 });
 const first=events.find(x=>x.batch.index===1&&x.batch.status==='verified');
 const next=events.find(x=>x.batch.index===2&&x.batch.status==='submitting');
 assert.ok(first.positions.every(x=>x.sha256==='a'.repeat(64)));
 assert.deepEqual(next.positions,first.positions);
 assert.equal(result.records.filter(x=>x.verified).length,4);
 assert.equal(calls.length,2);
});
test('failed physical digest stops the next group and preserves already proved peers',async()=>{
 const records=new Map();let calls=0;
 const result=await importEagleInBatches(source,{batchSize:4,delays:[0],
   add:async items=>{calls++;return items.map((x,i)=>{const id='HASHITEM'+i;records.set(id,{id,name:x.name,ext:'jpg',filePath:'mock/'+id,width:750,height:450});return {itemId:id,name:x.name,success:true};});},
   read:async ids=>ids.map(id=>records.get(id)),exists:()=>true,
   proveRecord:async r=>{if(r.order===2)throw Error('hash read failed');return {filePath:r.filePath,bytes:20,sha256:'b'.repeat(64)}}
 });
 assert.equal(calls,1);assert.equal(result.groups[0].status,'partial');
 assert.equal(result.records.filter(x=>x.verified).length,3);
 assert.equal(result.records[1].submissionStatus,'submitted_outcome_uncertain');
 assert.equal(result.records[1].materialStatus,'physical_proof_failed');
 assert.equal(result.records[4].submissionStatus,'not_submitted_due_to_prior_uncertain_batch');
});
