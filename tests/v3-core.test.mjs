import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,mkdirSync,writeFileSync,readFileSync,existsSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createHash} from 'node:crypto';
import {listWebApiItems,findVisibleEagleItem,commitVerifiedIndexRows,makeIndexRows,openFingerprintDatabase,chooseExactMatch,visibleEagleItemCount,syncV3StitchPartsToIndex,refreshFingerprintIndex,assertFingerprintInventory} from '../scripts/v3-fingerprint.mjs';
import {BROWSER_IMAGE_HEADERS,fetchOriginalBytes,validateOriginalRepresentation,saveCacheFile,prefetchOriginalRepresentation,preflightSourceMetadata,isLocalSourceMetadataFailure} from '../scripts/v3-prefetch.mjs';
import {nextState,maySubmitSlot,needsOnlyReadback,createJob,createStoredJob,recordJobEvent,loadJob,acquireLibraryLock} from '../scripts/v3-job-state.mjs';
import {resolveV3ExactMatch,eagleV2GetById,eagleV2AddFromPath} from '../scripts/v3-eagle-import.mjs';

const sqliteTest = Number(process.versions.node.split('.')[0]) >= 24 ? test : test.skip;
const id='ABCDEF12345678';
const fakeRoot=()=>mkdtempSync(join(tmpdir(),'ecom-v3-'));
const sha=data=>createHash('sha256').update(data).digest('hex');
const jpg=Buffer.from([255,216,255,224,1,2,3,4,5,6,7,8,9,10,11,12]);
const gif=Buffer.from('GIF89a'+('x'.repeat(20)),'ascii');
const url='https://img.alicdn.com/imgextra/a/test.jpg';
function fixture(root,{itemId=id,content=jpg,folder='FOLDER'}={}){
  const dir=join(root,'images',itemId+'.info');
  mkdirSync(dir,{recursive:true});
  writeFileSync(join(dir,'asset.jpg'),content);
  writeFileSync(join(dir,'metadata.json'),JSON.stringify({id:itemId,name:'asset',ext:'jpg',
    width:20,height:30,folders:[folder],isDeleted:false}));
  return {id:itemId,name:'asset',ext:'jpg',width:20,height:30,folders:[folder],isDeleted:false};
}
test('V3 browser-like Accept header avoids blind format conversion',()=>{
  assert.match(BROWSER_IMAGE_HEADERS.Accept,/image\/webp/);
  assert.match(BROWSER_IMAGE_HEADERS['User-Agent'],/Chrome/);
  assert.deepEqual(validateOriginalRepresentation(url,'jpg'),{status:'matched',sourceExt:'jpg'});
  assert.equal(validateOriginalRepresentation(url,'webp').status,'representation_changed');
});
test('V3 fetch never follows unsafe URLs and hashes the exact response bytes',async()=>{
  const f=async()=>new Response(jpg,{status:200,headers:{'content-type':'image/jpeg'}});
  const r=await fetchOriginalBytes(url,{fetchFn:f});
  assert.equal(r.sha256,sha(jpg));assert.equal(r.ext,'jpg');assert.deepEqual(r.bytes,jpg);
  await assert.rejects(()=>fetchOriginalBytes('http://evil.test/x.jpg',{fetchFn:f}),/allowed HTTPS/);
});
test('V3 safely renegotiates WebP to original JPEG without transcode or Eagle write',async()=>{
  const webp=Buffer.concat([Buffer.from('RIFF'),Buffer.from([8,0,0,0]),Buffer.from('WEBP'),Buffer.alloc(12)]);
  let calls=0;
  const result=await prefetchOriginalRepresentation(url,{fetchFn:async(_url,args)=>{
    calls++;const accept=args.headers.Accept;
    const bytes=accept.includes('image/avif')?webp:jpg;
    return new Response(bytes,{status:200,headers:{'content-type':bytes===webp?'image/webp':'image/jpeg'}});
  }});
  assert.equal(result.ext,'jpg');
  assert.equal(result.fetchAttempt,2);
  assert.equal(calls,2);
  assert.equal(result.sha256,sha(jpg));
});
test('V3 records consistent server-side PNG URL to JPEG response without transcoding',async()=>{
  let calls=0;
  const r=await prefetchOriginalRepresentation('https://img.alicdn.com/imgextra/i2/product.png',{
    fetchFn:async()=>{
      calls++;
      return new Response(jpg,{status:200,headers:{'content-type':'image/jpeg'}});
    }
  });
  assert.equal(r.ext,'jpg');
  assert.equal(r.sha256,sha(jpg));
  assert.equal(r.representation.status,'server_encoded_differently');
  assert.equal(r.representation.sourceExt,'png');
  assert.equal(r.representation.receivedExt,'jpg');
  assert.equal(calls,4);
});
test('V3 prefetch cache writes once, verifies duplicates and refuses unsafe identities',()=>{
  const root=fakeRoot(),slot={category:'main',order:1},result={bytes:jpg,sha256:sha(jpg),size:jpg.length,ext:'jpg'};
  const p=saveCacheFile(root,'1005836374256',slot,result);
  assert.ok(existsSync(p));assert.equal(saveCacheFile(root,'1005836374256',slot,result),p);
  assert.throws(()=>saveCacheFile(root,'1005836374256',{category:'main',order:-1},result),/identity/);
});
test('V3 exact-byte candidate choice prefers an already-associated physical Eagle item',()=>{
  const digest=sha(jpg);
  const selected=chooseExactMatch([
    {id:'A1111111',verified:true,sha256:digest,folders:[]},
    {id:'B2222222',verified:true,sha256:digest,folders:['D']}
  ],'D');
  assert.equal(selected.id,'B2222222');
  assert.equal(chooseExactMatch([{id:'C',verified:false,sha256:digest}], 'D'),null);
});
test('V3 Eagle enumeration is paginated and rejects overlapping item IDs',async()=>{
  let calls=0;
  const mocked=async()=>{
    calls++;const rows=calls===1?[{id:'A'},{id:'B'}]:[{id:'C'}];
    return {ok:true,json:async()=>({status:'success',data:{data:rows,total:3}})};
  };
  const listed=await listWebApiItems({fetchFn:mocked,pageSize:2});
  assert.equal(listed.items.length,3);assert.equal(calls,2);
  await assert.rejects(()=>listWebApiItems({fetchFn:async()=>({ok:true,
    json:async()=>({status:'success',data:{data:[{id:'A'},{id:'A'}],total:2}})})}),/Duplicate\/invalid/);
});
test('V3 uses /item/get visible total, not countAll which includes excluded records',async()=>{
  const requested=[];
  const n=await visibleEagleItemCount({fetchFn:async url=>{
    requested.push(url);
    return {ok:true,json:async()=>({status:'success',data:{data:[{id:'ABC'}],total:1409}})};
  }});
  assert.equal(n,1409);
  assert.match(requested[0],/\/item\/get/);
  assert.doesNotMatch(requested[0],/countAll/);
});
sqliteTest('V3 SQLite indexes verified physical files and supports active-generation lookup',async()=>{
  const root=fakeRoot(),item=fixture(root);
  const records=await makeIndexRows(root,[item,{id:'X',ext:'mp4'}]);
  assert.equal(records.invalid.length,0);assert.equal(records.rows.length,1);
  assert.equal(records.skipped,1);
  const db=await openFingerprintDatabase(':memory:',{libraryPath:root});
  const digest=sha(jpg);
  try{
    assert.equal(db.lookup(digest).length,0);
    db.writeGeneration(records.rows);
    assert.equal(db.lookup(digest)[0].id,id);
    assert.equal(db.lookup('f'.repeat(64)).length,0);
    db.upsertVerified({...records.rows[0],id:'ALTID123456',folders:['OTHER']});
    assert.equal(db.lookup(digest).length,2);
  }finally{db.close()}
});
sqliteTest('V3 indexes newly stitched output exactly once and adjusts visible count',async()=>{
  const root=fakeRoot(), item=fixture(root),indexPath=join(root,'v3-index.sqlite');
  const db=await openFingerprintDatabase(indexPath,{libraryPath:root});
  db.writeGeneration([],{libraryItemTotal:0});db.close();
  const parts=[{id:item.id,sha256:sha(jpg),width:item.width,height:item.height,folderId:item.folders[0]}];
  const result=await syncV3StitchPartsToIndex({
    indexPath,libraryPath:root,parts,getById:async id=>id===item.id?item:null,
    getLiveCount:async()=>1,listItems:async()=>({total:1,items:[item]})});
  assert.equal(result.status,'synced');
  assert.equal(result.added,1);
  const check=await openFingerprintDatabase(indexPath,{libraryPath:root});
  try{assert.equal(check.lookup(sha(jpg)).length,1);assert.equal(check.info().libraryItemTotal,'1')}
  finally{check.close()}
});
test('V3 journal refuses unsafe transitions and tracks uncertain submit attempts',()=>{
  const root=fakeRoot(),job=createJob({productId:'1005836374256',
    url:'https://detail.tmall.com/item.htm?id=1005836374256',libraryPath:'D:/test',
    slots:[{category:'main',order:1,name:'test',url}]});
  createStoredJob(root,job);
  assert.throws(()=>nextState('planned','verified'),/Unsafe/);
  recordJobEvent(root,job,{slotKey:'main:1',state:'prefetched',event:'download',metadata:{sha256:sha(jpg)}});
  assert.ok(maySubmitSlot(job.slots[0]));
  recordJobEvent(root,job,{slotKey:'main:1',state:'import_intent',event:'submit'});
  assert.equal(maySubmitSlot(job.slots[0]),false);
  assert.equal(needsOnlyReadback(job.slots[0]),true);
  assert.equal(loadJob(root,job.productId).slots[0].state,'import_intent');
  assert.throws(()=>nextState('import_intent','prefetched'),/Unsafe/);
});
test('V3 library lock blocks concurrent writers and archives released locks',()=>{
  const root=fakeRoot(),close=acquireLibraryLock(root,'D:/eagle/test');
  assert.throws(()=>acquireLibraryLock(root,'D:/eagle/test'),/already exists/);
  close();
  const next=acquireLibraryLock(root,'D:/eagle/test');next();
});
test('V3 resolved identity requires Web API and physical byte verification',async()=>{
  const root=fakeRoot(),item=fixture(root);
  const found=await resolveV3ExactMatch({
    index:{lookup:()=>[{id,sha256:sha(jpg)}]},sha256:sha(jpg),folderId:'FOLDER',
    getById:async requested=>requested===id?item:null,getVisibleItem:async requested=>requested===id?item:null,libraryPath:root
  });
  assert.equal(found.id,id);assert.equal(found.verified,true);
  await assert.rejects(()=>resolveV3ExactMatch({
    index:{lookup:()=>[{id,sha256:sha(jpg)}]},sha256:sha(jpg),folderId:'FOLDER',
    getById:async()=>({...item,width:21}),getVisibleItem:async()=>item,libraryPath:root
  }),/never reimport same bytes/);
});
test('V3 Web API add is single attempt, and requires a real returned ID',async()=>{
  const root=fakeRoot(),path=join(root,'source.jpg');writeFileSync(path,jpg);
  let calls=0;
  const good=async()=>{calls++;return {ok:true,json:async()=>({status:'success',data:{id:'ITEM123456'}})}};
  assert.equal(await eagleV2AddFromPath({path,name:'slot',folder:'FOLDER123',website:'https://detail.tmall.com/item.htm?id=1005836374256'},{fetchFn:good}),'ITEM123456');
  assert.equal(calls,1);
  await assert.rejects(()=>eagleV2AddFromPath({path,name:'slot',folder:'FOLDER123'},{fetchFn:async()=>({ok:true,json:async()=>({status:'success',data:{}})})}),/without valid item ID/);
});
test('V3 Web API get requires exact returned item ID',async()=>{
  const out=await eagleV2GetById(id,{fetchFn:async()=>({ok:true,json:async()=>({status:'success',data:{data:[{id:'OTHER'}],total:1}})})});
  assert.equal(out,null);
});

sqliteTest('incremental index reuses unchanged physical signatures and hashes only added/changed files',async()=>{
 const root=fakeRoot(),one=fixture(root),two=fixture(root,{itemId:'SECOND123456'});
 let live=[one,two];const db=await openFingerprintDatabase(':memory:',{libraryPath:root});
 const listItems=async()=>({total:live.length,items:live});
 try{
   const first=await refreshFingerprintIndex(db,root,{listItems});assert.equal(first.hashed,2);assert.equal(first.reused,0);
   const second=await refreshFingerprintIndex(db,root,{listItems});assert.equal(second.hashed,0);assert.equal(second.reused,2);
   const three=fixture(root,{itemId:'THIRD1234567',content:Buffer.concat([jpg,Buffer.from([42])])});
   live=[one,three]; // same total, different identity
   await assert.rejects(()=>assertFingerprintInventory(db,root,{listItems}),/identity|inventory/);
   const replaced=await refreshFingerprintIndex(db,root,{listItems});
   assert.equal(replaced.hashed,1);assert.equal(replaced.reused,1);assert.equal(replaced.removed,1);
   assert.equal(db.inventory().some(x=>x.id===two.id),false);
   await assertFingerprintInventory(db,root,{listItems});
   fixture(root,{itemId:one.id,content:Buffer.concat([jpg,Buffer.from([43])])});
   const changed=await refreshFingerprintIndex(db,root,{listItems});assert.equal(changed.hashed,1);assert.equal(changed.reused,1);
 }finally{db.close();}
});
sqliteTest('index refresh never publishes a partial generation on unstable inventory',async()=>{
 const root=fakeRoot(),one=fixture(root),two=fixture(root,{itemId:'SECOND123456'});
 const db=await openFingerprintDatabase(':memory:',{libraryPath:root});
 try{
   await refreshFingerprintIndex(db,root,{listItems:async()=>({total:1,items:[one]})});
   const generation=db.info().activeGeneration;let calls=0;
   await assert.rejects(()=>refreshFingerprintIndex(db,root,{attempts:2,listItems:async()=>{
      const items=++calls%2?[one]:[two];return{total:1,items};
   }}),/inventory changed/);
   assert.equal(calls,4);assert.equal(db.info().activeGeneration,generation);
   assert.deepEqual(db.inventory().map(x=>x.id),[one.id]);
 }finally{db.close();}
});
sqliteTest('old index signatures require rehash and folder-only changes do not rehash',async()=>{
 const root=fakeRoot(),one=fixture(root),db=await openFingerprintDatabase(':memory:',{libraryPath:root});
 try{
   const records=await makeIndexRows(root,[one]);db.writeGeneration(records.rows.map(x=>({...x,signature:null})),{libraryItemTotal:1});
   const listItems=async()=>({total:1,items:[one]});
   await assert.rejects(()=>assertFingerprintInventory(db,root,{listItems}),/physical metadata changed/);
   const migrated=await refreshFingerprintIndex(db,root,{listItems});assert.equal(migrated.hashed,1);
   one.folders=['NEW_FOLDER'];
   const next=await refreshFingerprintIndex(db,root,{listItems});assert.equal(next.hashed,0);assert.equal(next.reused,1);
   assert.deepEqual(db.inventory()[0].folders,['NEW_FOLDER']);
 }finally{db.close();}
});

const headSlots=[
 {name:'main-001',category:'main',order:1,url:'https://img.alicdn.com/imgextra/fixture-a.jpg'},
 {name:'detail-001',category:'detail',order:1,url:'https://img.alicdn.com/imgextra/fixture-b.jpg'}
];
const headResponse=(status,mime='image/jpeg',length='102598')=>({status,
 headers:{get:key=>key==='content-type'?mime:key==='content-length'?length:null},
 get body(){throw Error('metadata probe must not access body')},
 arrayBuffer(){throw Error('metadata probe must not read body')}});
test('HEAD metadata probe performs no body reads and distinguishes 404 from valid source',async()=>{
 const calls=[];
 const report=await preflightSourceMetadata(headSlots,{fetchFn:async(url,args)=>{
   calls.push({url,method:args.method,redirect:args.redirect});
   return url.endsWith('fixture-b.jpg')?headResponse(404,'image/gif','49'):headResponse(200);
 }});
 assert.equal(report.status,'local_unavailable');assert.equal(report.bodyDownloaded,false);
 assert.equal(report.reachable,1);assert.equal(report.unavailable,1);
 assert.equal(report.rows[1].httpStatus,404);assert.equal(report.rows[1].contentLength,49);
 assert.ok(isLocalSourceMetadataFailure(report));
 assert.equal(calls.length,2);assert.ok(calls.every(x=>x.method==='HEAD'&&x.redirect==='error'));
 assert.equal(report.rows[1].sha256,undefined);
});
test('HEAD success is metadata_ready only, and identical URLs are requested once',async()=>{
 let calls=0;
 const slots=[headSlots[0],{...headSlots[1],url:headSlots[0].url}];
 const report=await preflightSourceMetadata(slots,{fetchFn:async()=>{calls++;return headResponse(200)}});
 assert.equal(report.status,'metadata_ready');assert.equal(report.reachable,2);assert.equal(calls,1);
 assert.equal(isLocalSourceMetadataFailure(report),false);
});
test('shared, ambiguous or cross-origin failures never authorize local continuation',async()=>{
 for(const bad of [403,429,500,405,302,200]){
  const report=await preflightSourceMetadata(headSlots,{fetchFn:async u=>u===headSlots[0].url?headResponse(200):headResponse(bad,'text/html','20')});
  assert.equal(report.status,'needs_review');assert.equal(isLocalSourceMetadataFailure(report),false);
 }
 const all404=await preflightSourceMetadata(headSlots,{fetchFn:async()=>headResponse(404)});
 assert.equal(all404.status,'needs_review');
 const separate=[headSlots[0],{...headSlots[1],url:'https://gw.alicdn.com/imgextra/fixture-b.jpg'}];
 assert.equal((await preflightSourceMetadata(separate,{fetchFn:async u=>headResponse(u.includes('gw.')?404:200)})).status,'needs_review');
 const failed=await preflightSourceMetadata(headSlots,{fetchFn:async u=>{if(u===headSlots[1].url)throw Error('timeout');return headResponse(200)}});
 assert.equal(failed.status,'needs_review');assert.equal(failed.unknown,1);
});
test('HEAD report cannot turn incomplete or inconsistent evidence into a local failure',async()=>{
 const report=await preflightSourceMetadata(headSlots,{fetchFn:async u=>headResponse(u===headSlots[0].url?200:404)});
 assert.equal(isLocalSourceMetadataFailure({...report,rows:report.rows.slice(0,1)}),false);
 assert.equal(isLocalSourceMetadataFailure({...report,bodyDownloaded:true}),false);
 const wrong=structuredClone(report);wrong.rows[1].httpStatus=500;
 assert.equal(isLocalSourceMetadataFailure(wrong),false);
 await assert.rejects(()=>preflightSourceMetadata([{...headSlots[0],url:'https://example.com/x.jpg'}]),/Invalid metadata/);
 let calls=0;const many=Array.from({length:513},(_,i)=>({...headSlots[0],name:'m'+i,order:i+1}));
 assert.equal((await preflightSourceMetadata(many,{fetchFn:async()=>{calls++;return headResponse(200)}})).status,'needs_review');
 assert.equal(calls,0);
});

test('folder-visible pagination uses the folder filter, not direct item ID lookup',async()=>{
  const root=fakeRoot(),item=fixture(root,{folder:'FOLDER123'});
  const second={...item,id:'SECONDITEM1234'};
  const requests=[];
  const listItems=opts=>listWebApiItems({...opts,pageSize:1,fetchFn:async(url,args)=>{
    const query=JSON.parse(args.body);requests.push(query);
    assert.equal(args.method,'POST');assert.deepEqual(query.folders,['FOLDER123']);
    assert.equal(Object.hasOwn(query,'id'),false);assert.equal(Object.hasOwn(query,'ids'),false);
    const data=query.offset===0?[second]:query.offset===1?[item]:[];
    return {ok:true,json:async()=>({status:'success',data:{total:2,data}})};
  }});
  assert.equal((await findVisibleEagleItem(item.id,{folderId:'FOLDER123',listItems})).id,item.id);
  assert.equal(requests.length,3);
  assert.equal(await findVisibleEagleItem('GHOSTITEM123',{folderId:'FOLDER123',listItems}),null);
});
sqliteTest('verified index row and count commit is atomic on local failure',async()=>{
  const root=fakeRoot(),item=fixture(root),evidence=await makeIndexRows(root,[item]);
  const db=await openFingerprintDatabase(join(root,'atomic.sqlite'),{libraryPath:root});
  try{
    db.writeGeneration([],{libraryItemTotal:0});
    assert.throws(()=>commitVerifiedIndexRows(db,evidence.rows,-1),/Invalid Eagle library count/);
    assert.equal(db.lookup(sha(jpg)).length,0);assert.equal(db.info().libraryItemTotal,'0');
  }finally{db.close()}
});
sqliteTest('stitch index sync rejects a real physical temporary item absent from visible inventory',async()=>{
  const root=fakeRoot(),item=fixture(root),indexPath=join(root,'v3-index.sqlite');
  const db=await openFingerprintDatabase(indexPath,{libraryPath:root});
  db.writeGeneration([],{libraryItemTotal:0});db.close();
  await assert.rejects(()=>syncV3StitchPartsToIndex({indexPath,libraryPath:root,
    parts:[{id:item.id,sha256:sha(jpg),width:item.width,height:item.height,folderId:item.folders[0]}],
    getById:async()=>item,getLiveCount:async()=>0,listItems:async()=>({total:0,items:[]})}),/not a verified visible folder member/);
  const check=await openFingerprintDatabase(indexPath,{libraryPath:root});
  try{assert.equal(check.lookup(sha(jpg)).length,0);assert.equal(check.info().libraryItemTotal,'0')}finally{check.close()}
});
