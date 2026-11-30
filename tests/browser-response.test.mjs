import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,writeFileSync,readFileSync,existsSync,mkdirSync,rmSync,realpathSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {createHash} from 'node:crypto';
import {createBrowserResponseScope,browserResponseConnection,findExactSuccessfulRequest,responseMimeFromDetail,verifyBrowserResponse,collectBrowserResponses,prepareBrowserPathItem,createRecoverySourceFetcher} from '../scripts/browser-response.mjs';
import {importEagleInBatches} from '../scripts/eagle-batch.mjs';
import {resolveV2ReuseWithReadback} from '../scripts/eagle-reuse-resolution.mjs';
const id='1234567890123';
const url='https://img.alicdn.com/imgextra/test.jpg',peer='https://img.alicdn.com/imgextra/peer.jpg';
const slot={name:'Tmall-'+id+'-detail-001',category:'detail',order:1,url};
const main={name:'Tmall-'+id+'-main-001',category:'main',order:1,url:peer};
const observation={...slot,state:'loaded_exact',observedUrl:url,complete:true,width:790,height:1200};
const bytes=Buffer.concat([Buffer.from('RIFF'),Buffer.from([20,0,0,0]),Buffer.from('WEBP'),Buffer.alloc(20,1)]);
const sha=createHash('sha256').update(bytes).digest('hex');
const probe=()=>({width:790,height:1200});
const bodyHeaders='## Request Headers\n- content-type: text/plain\n### Response Headers\n- content-type: image/webp\n### Response Body\nSaved to file';
function fixture(){
 const root=realpathSync(mkdtempSync(join(tmpdir(),'ecom-browser-response-'))),scope=createBrowserResponseScope(root,id),file=join(scope,slot.name+'.network-response');
 return {root,scope,file,dispose:()=>rmSync(root,{recursive:true,force:true})};
}
function report(){
 const rows=[{...main,httpStatus:200,mime:'image/jpeg',contentLength:100,state:'reachable'},
  {...slot,httpStatus:404,mime:'image/gif',contentLength:49,state:'unavailable'}];
 return {schemaVersion:1,stage:'pre_eagle',method:'HEAD',bodyDownloaded:false,expected:2,status:'local_unavailable',rows,
   reachable:1,unavailable:1,unknown:0};
}
const browserReadiness={status:'browser_observed',expected:2,unresolved:0,rows:[{...main,state:'loaded_exact',observedUrl:main.url,complete:true,width:750,height:750},observation]};
test('browser response root is scoped to one dedicated project run and normal Chrome arguments are not mutated',()=>{
 const f=fixture();try{
  const base={mode:'project',args:['chrome-entry','--browserUrl=http://127.0.0.1:9222']};
  const link=browserResponseConnection(f.root,base,f.scope);
  assert.equal(link.args.at(-2),'--filesystemRoot='+f.scope);assert.equal(link.args.at(-1),'--redactNetworkHeaders');
  assert.equal(base.args.length,2);
  assert.throws(()=>browserResponseConnection(f.root,{...base,mode:'shared'},f.scope),/dedicated/);
  assert.throws(()=>browserResponseConnection(f.root,base,f.root),/run directory/);
 }finally{f.dispose()}
});
test('network response matches the exact successful GET rather than URL prefix or ambiguous duplicate',()=>{
 const text='reqid=1 GET '+url+'_80x80.jpg [200]\nreqid=2 GET '+url+' [404]\nreqid=3 GET '+url+' [200]';
 assert.equal(findExactSuccessfulRequest(text,url),3);
 assert.throws(()=>findExactSuccessfulRequest(text+'\nreqid=4 GET '+url+' [200]',url),/unique/);
 assert.throws(()=>findExactSuccessfulRequest('reqid=1 GET '+url+'_80x80.jpg [200]',url),/unique/);
 assert.equal(responseMimeFromDetail(bodyHeaders),'image/webp');
 assert.equal(responseMimeFromDetail('## Request Headers\n- content-type: image/webp'),null);
});
test('actual response format is preserved, staged bytes verified, local path payload has exact source provenance',()=>{
 const f=fixture();try{
  writeFileSync(f.file,bytes);
  const proof=verifyBrowserResponse({scope:f.scope,file:f.file,slot,observation,requestId:3,mime:'image/webp',probeImage:probe});
  assert.deepEqual(proof.representation,{status:'browser_served_differently',sourceExt:'jpg',receivedExt:'webp'});
  assert.equal(proof.sha256,sha);assert.deepEqual(readFileSync(proof.filePath),bytes);
  const item={name:slot.name,source:{type:'url',url,website:'https://detail.tmall.com/item.htm?id='+id},folders:['DETAIL']};
  const p=prepareBrowserPathItem(item,proof,f.scope);
  assert.deepEqual(p.source,{type:'path',path:proof.filePath});assert.equal(p.annotation.includes(sha),true);
  assert.deepEqual(p.folders,item.folders);
  assert.throws(()=>prepareBrowserPathItem({...item,name:'wrong'},proof,f.scope),/proof mismatch/);
  assert.throws(()=>prepareBrowserPathItem({...item,source:{...item.source,url:peer}},proof,f.scope),/proof mismatch/);
  writeFileSync(proof.filePath,Buffer.concat([bytes,Buffer.from([1])]));
  assert.throws(()=>prepareBrowserPathItem(item,proof,f.scope),/changed/);
 }finally{f.dispose()}
});
test('browser response verification rejects mismatched MIME, pixel, crop, dimensions or file outside scope',()=>{
 const f=fixture();try{
  writeFileSync(f.file,bytes);
  const args={scope:f.scope,file:f.file,slot,observation,requestId:3,mime:'image/webp',probeImage:probe};
  assert.throws(()=>verifyBrowserResponse({...args,mime:'image/jpeg'}),/MIME/);
  assert.throws(()=>verifyBrowserResponse({...args,observation:{...observation,width:1,height:1}}),/Exact loaded/);
  assert.throws(()=>verifyBrowserResponse({...args,observation:{...observation,observedUrl:url+'_80x80.jpg'}}),/Exact loaded/);
  assert.throws(()=>verifyBrowserResponse({...args,probeImage:()=>({width:790,height:1199})}),/dimensions/);
  const outside=join(f.root,'outside.network-response');writeFileSync(outside,bytes);
  assert.throws(()=>verifyBrowserResponse({...args,file:outside}),/outside/);
  assert.equal(existsSync(join(f.scope,slot.name+'.webp')),false);
 }finally{f.dispose()}
});
test('only complete exact local pre-Eagle failures get browser bytes; no body retry or Eagle write',async()=>{
 const f=fixture();try{
  const calls=[],args={scope:f.scope,pageId:1,slots:[main,slot],browserReadiness,sourcePreflight:report(),probeImage:probe,
    chrome:async(name,p)=>{calls.push(name);if(name==='list_network_requests')return 'reqid=17 GET '+url+' [200]';
      assert.equal(name,'get_network_request');assert.equal(p.reqid,17);writeFileSync(p.responseFilePath,bytes,{flag:'wx'});return bodyHeaders;}};
  const r=await collectBrowserResponses(args);
  assert.equal(r.status,'response_verified');assert.equal(r.count,1);assert.equal(r.proofs[0].sha256,sha);
  assert.deepEqual(calls,['list_network_requests','get_network_request']);
  const bad=structuredClone(args.sourcePreflight);bad.rows[1].url=peer;
  await assert.rejects(()=>collectBrowserResponses({...args,sourcePreflight:bad}),/mismatch/);
  assert.equal(calls.length,2);
 }finally{f.dispose()}
});
test('path-backed source is never re-submitted after uncertain import; only exact readback is acceptable',async()=>{
 const f=fixture();try{
  writeFileSync(f.file,bytes);
  const proof=verifyBrowserResponse({scope:f.scope,file:f.file,slot,observation,requestId:3,mime:'image/webp',probeImage:probe});
  const source={...slot,website:'https://detail.tmall.com/item.htm?id='+id};let addCalls=0,readCalls=0;
  const result=await importEagleInBatches([source],{folderIds:{detail:'DETAIL'},add:async rows=>{
   addCalls++;const p=prepareBrowserPathItem(rows[0],proof,f.scope);assert.equal(p.source.type,'path');throw Error('transport timeout');
  },read:async()=>{readCalls++;return []},exists:()=>true});
  assert.equal(addCalls,1);assert.equal(readCalls,0);assert.equal(result.groups[0].outcomeUncertain,true);
  assert.equal(result.records[0].submissionStatus,'submitted_outcome_uncertain');
  const asset={id:'ASSET12345',name:'another',category:'detail',folders:['DETAIL'],width:790,height:1200,ext:'webp'};
  let fetches=0;
  const base={missing:[slot],knownSources:new Map([[url,[asset.id]]]),knownDigests:new Map([[slot.name,sha]]),
   folderIds:{detail:'DETAIL'},listMcp:async()=>[asset],delays:[0],sourceDigest:async()=>{fetches++;throw Error('must use proven browser bytes')},
   inspect:async()=>({filePath:'mock',bytes:bytes.length,sha256:'b'.repeat(64)})};
  const wrong=await resolveV2ReuseWithReadback(base);
  assert.equal(wrong.resolved.length,0);assert.equal(wrong.unresolved[0].reason,'source_hash_no_match');
  const exact=await resolveV2ReuseWithReadback({...base,inspect:async()=>({filePath:'mock',bytes:bytes.length,sha256:sha})});
  assert.equal(exact.resolved[0].itemId,asset.id);assert.equal(fetches,0);
 }finally{f.dispose()}
});
test('durable recovery reuses original response bytes only from the matching capture receipt',async()=>{
 const f=fixture();try{
  writeFileSync(f.file,bytes);
  const proof=verifyBrowserResponse({scope:f.scope,file:f.file,slot,observation,requestId:3,mime:'image/webp',probeImage:probe});
  const receipt={productId:id,images:[main,slot],sourcePreflight:report(),scan:{browserReadiness},
   browserResponses:{status:'response_verified',count:1,totalBytes:proof.bytes,scope:f.scope,proofs:[proof]}};
  let fallbackCalls=0;
  const opts={probeImage:probe,fallback:async()=>{fallbackCalls++;return {status:'ordinary_source'}}};
  const fetcher=createRecoverySourceFetcher(f.root,receipt,opts);
  const actual=await fetcher(url,slot);
  assert.equal(actual.sha256,sha);assert.equal(actual.ext,'webp');assert.deepEqual(actual.bytes,bytes);
  assert.equal(fallbackCalls,0);
  assert.equal((await fetcher(peer,main)).status,'ordinary_source');assert.equal(fallbackCalls,1);
  await assert.rejects(()=>fetcher(url,{...slot,order:2}),/slot identity/);
  const altered=structuredClone(receipt);altered.images[1].sha256='b'.repeat(64);
  assert.throws(()=>createRecoverySourceFetcher(f.root,altered,opts),/conflicts/);
  const wrong=structuredClone(receipt);wrong.browserResponses.scope=f.root;
  assert.throws(()=>createRecoverySourceFetcher(f.root,wrong,opts),/scope identity/);
  writeFileSync(proof.filePath,Buffer.alloc(bytes.length,4));
  await assert.rejects(()=>fetcher(url,slot),/bytes changed/);
  assert.equal(fallbackCalls,1);
 }finally{f.dispose()}
});
