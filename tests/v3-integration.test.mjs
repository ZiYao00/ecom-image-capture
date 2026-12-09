import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,mkdirSync,writeFileSync,readFileSync,existsSync} from 'node:fs';
import{tmpdir}from'node:os';
import{join}from'node:path';
import{createHash}from'node:crypto';
import{openFingerprintDatabase,makeIndexRows}from'../scripts/v3-fingerprint.mjs';
import{processV3ImportedImages,createV3LongDelivery}from'../scripts/v3-eagle-import.mjs';
import{loadJob,createJob,createStoredJob,recordJobEvent}from'../scripts/v3-job-state.mjs';
import{saveCacheFile}from'../scripts/v3-prefetch.mjs';
import{v3WebReadItems}from'../scripts/v3-web-readback.mjs';

// This entire integration suite exercises Node 24+ built-in SQLite. On Node 22,
// V2 remains supported; keep the experimental suite explicitly skipped.
const testSqlite = Number(process.versions.node.split('.')[0]) >= 24 ? test : test.skip;
const png=Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000b49444154789c636000020000050001a5f645400000000049454e44ae426082','hex');
const digest=createHash('sha256').update(png).digest('hex');
const root=()=>mkdtempSync(join(tmpdir(),'ecom-v3-e2e-'));
const id='1005836374256',url='https://detail.tmall.com/item.htm?id='+id;
const slot={category:'detail',order:1,name:'Tmall-'+id+'-detail-001',
  url:'https://img.alicdn.com/imgextra/i1/normal.png'};
const imageResult={bytes:png,ext:'png',sha256:digest,size:png.length,mime:'image/png'};
const folderId='DETAILFOLDER123';
function eagleRecord(lib,assetId,folders=[folderId]){
  const dir=join(lib,'images',assetId+'.info');
  mkdirSync(dir,{recursive:true});
  writeFileSync(join(dir,'test.png'),png);
  writeFileSync(join(dir,'metadata.json'),JSON.stringify({id:assetId,name:'test',ext:'png',
    width:1,height:1,isDeleted:false,folders}));
  return {id:assetId,name:'test',ext:'png',width:1,height:1,isDeleted:false,folders};
}
async function openIndex(project,library,rows,libraryItemTotal) {
  const path=join(project,'data','fingerprints','v3-eagle.sqlite');
  mkdirSync(join(project,'data','fingerprints'),{recursive:true});
  const db=await openFingerprintDatabase(path,{libraryPath:library});
  db.writeGeneration(rows,{libraryItemTotal});db.close();
  return path;
}
testSqlite('V3 full mocked capture reuses the same verified Eagle bytes without item_add',async()=>{
  const project=root(),library=join(project,'eagle');
  const row=eagleRecord(library,'ORIGINAL123',[]);
  const evidence=await makeIndexRows(library,[row]);
  const indexPath=await openIndex(project,library,evidence.rows,1);
  let imported=0,links=0,member=row;
  const result=await processV3ImportedImages({root:project,productId:id,url,images:[slot],
    libraryPath:library,folderIds:{main:'MAINFOLDER123',detail:folderId},indexPath,
    fetchImage:async()=>imageResult,checkLibrary:async()=>1,
    getById:async requested=>requested===member.id?member:null,
    getVisibleItem:async (requested,{folderId:f})=>requested===member.id&&(!f||member.folders.includes(f))?member:null,verificationDelays:[0,0,0],
    importLocal:async()=>{imported++;throw Error('MUST_NOT_IMPORT')},
    linkFolders:async()=>{links++;member={...member,folders:[folderId]}}
  });
  assert.equal(result.status,'verified');
  assert.equal(result.images.length,1);
  assert.equal(result.images[0].itemId,'ORIGINAL123');
  assert.equal(imported,0);assert.equal(links,1);
  assert.equal(loadJob(project,id).slots[0].state,'verified');
});
testSqlite('V3 full mocked capture creates one new Eagle item, verifies it, updates index',async()=>{
  const project=root(),library=join(project,'eagle');mkdirSync(library,{recursive:true});
  const indexPath=await openIndex(project,library,[],0);
  let imported=0,items=0,record=null;
  const result=await processV3ImportedImages({root:project,productId:id,url,images:[slot],
    libraryPath:library,folderIds:{main:'MAINFOLDER123',detail:folderId},indexPath,
    fetchImage:async()=>imageResult,checkLibrary:async()=>items,
    getById:async requested=>record?.id===requested?record:null,
    getVisibleItem:async (requested,{folderId:f})=>record?.id===requested&&(!f||record.folders.includes(f))?record:null,verificationDelays:[0,0,0],
    linkFolders:async()=>{throw Error('MUST_NOT_LINK')},
    importLocal:async()=>{imported++;record=eagleRecord(library,'NEWITEM12345');items++;return record.id}
  });
  assert.equal(result.status,'verified');assert.equal(imported,1);
  assert.equal(result.images[0].resolution,'imported');
  const db=await openFingerprintDatabase(indexPath,{libraryPath:library});
  try{assert.equal(db.lookup(digest)[0].id,'NEWITEM12345');assert.equal(Number(db.info().libraryItemTotal),1)}
  finally{db.close()}
});
testSqlite('V3 long delivery imports the first verified bytes once and links the same bytes to subsequent logical owners',async()=>{
  const project=root(),library=join(project,'eagle');mkdirSync(library,{recursive:true});
  const indexPath=await openIndex(project,library,[],0);
  const jpeg=Buffer.from('ffd8ffe000104a46494600010100000100010000ffd9','hex');
  const stage=join(project,'part.jpg');writeFileSync(stage,jpeg);
  const hash=createHash('sha256').update(jpeg).digest('hex');
  const part={file:stage,name:'Tmall-'+id+'-detail-long-750w',width:750,height:1500,bytes:jpeg.length,sha256:hash};
  let member=null,imports=0,links=0,intents=[],acks=[];
  const delivery=createV3LongDelivery({root:project,libraryPath:library,indexPath,
    listItems:async()=>({items:member?[member]:[],total:member?1:0}),checkLibrary:async()=>member?1:0,
    getById:async id=>member?.id===id?member:null,
    getVisibleItem:async(id,{folderId:f})=>member?.id===id&&(!f||member.folders.includes(f))?member:null,verificationDelays:[0,0],
    linkFolders:async(ids,folders)=>{links++;assert.deepEqual(ids,[member.id]);member={...member,folders:[...member.folders,...folders]}},
    importLocal:async({path,name,folder})=>{
      imports++;assert.equal(intents.at(-1).kind,'import');
      const assetId='LONGITEM12345',dir=join(library,'images',assetId+'.info');mkdirSync(dir,{recursive:true});
      writeFileSync(join(dir,name+'.jpg'),readFileSync(path));member={id:assetId,name,ext:'jpg',width:750,height:1500,isDeleted:false,folders:[folder]};
      writeFileSync(join(dir,'metadata.json'),JSON.stringify(member));return assetId;
    }
  });
  const run=(p,folderId)=>delivery({part:p,folderId,recordIntent:v=>intents.push(v),recordAck:id=>acks.push(id)});
  const first=await run(part,'PRODUCTFIRST123');
  const second=await run({...part,name:'Tmall-123456789012-detail-long-750w'},'PRODUCTSECOND123');
  const third=await run({...part,name:'Tmall-123456789012-detail-long-750w'},'PRODUCTSECOND123');
  assert.equal(first.reused,false);assert.equal(second.reused,true);assert.equal(third.reused,true);
  assert.equal(imports,1);assert.equal(links,1);assert.equal(acks.length,1);
  assert.equal(member.name,part.name);assert.deepEqual(member.folders,['PRODUCTFIRST123','PRODUCTSECOND123']);
  assert.equal(second.id,first.id);assert.equal(second.sha256,hash);
  assert.deepEqual(intents.map(x=>x.kind),['import','reuse','reuse']);
  writeFileSync(stage,'changed bytes');
  await assert.rejects(()=>run(part,'PRODUCTTHIRD123'),/Rendered long image changed/);
  assert.equal(imports,1);assert.equal(links,1);assert.equal(intents.length,3);
});
testSqlite('V3 uncertain item_add stops after one attempt and forbids a second run',async()=>{
  const project=root(),library=join(project,'eagle');mkdirSync(library,{recursive:true});
  const indexPath=await openIndex(project,library,[],0);
  let attempted=0;
  const cfg={root:project,productId:id,url,images:[slot],
    libraryPath:library,folderIds:{main:'MAINFOLDER123',detail:folderId},indexPath,
    fetchImage:async()=>imageResult,checkLibrary:async()=>0,
    getById:async()=>null,getVisibleItem:async()=>null,verificationDelays:[0,0,0],linkFolders:async()=>{},
    importLocal:async()=>{attempted++;throw Error('Eagle request outcome unknown')}};
  await assert.rejects(()=>processV3ImportedImages(cfg),/journal/);
  assert.equal(attempted,1);
  assert.equal(loadJob(project,id).slots[0].state,'needs_read_only_review');
  await assert.rejects(()=>processV3ImportedImages(cfg),/EEXIST|already exists/);
  assert.equal(attempted,1);
});
testSqlite('V3 missing verified index generation leaves no durable job or Eagle import',async()=>{
  const project=root(),library=join(project,'eagle');mkdirSync(library,{recursive:true});
  const path=join(project,'data','fingerprints','empty.sqlite');
  const db=await openFingerprintDatabase(path,{libraryPath:library});db.close();
  let imports=0;
  await assert.rejects(()=>processV3ImportedImages({
    root:project,productId:id,url,images:[slot],libraryPath:library,
    folderIds:{main:'MAINFOLDER123',detail:folderId},indexPath:path,
    getById:async()=>null,getVisibleItem:async()=>null,verificationDelays:[0,0,0],checkLibrary:async()=>0,
    fetchImage:async()=>imageResult,linkFolders:async()=>{},
    importLocal:async()=>{imports++;throw Error('SHOULD_NOT_IMPORT')}
  }),/no verified generation/);
  assert.equal(imports,0);
  assert.equal(loadJob(project,id),null);
});
testSqlite('V3 stale hash candidate never causes an unintended new import',async()=>{
  const project=root(),library=join(project,'eagle');mkdirSync(library,{recursive:true});
  const path=await openIndex(project,library,[{id:'STALEITEM123',sha256:digest,size:png.length,
    ext:'png',name:'stale',width:1,height:1,mtime:0,folders:[]}],1);
  let imports=0;
  await assert.rejects(()=>processV3ImportedImages({
    root:project,productId:id,url,images:[slot],libraryPath:library,
    folderIds:{main:'MAINFOLDER123',detail:folderId},indexPath:path,
    getById:async()=>null,getVisibleItem:async()=>null,verificationDelays:[0,0,0],checkLibrary:async()=>1,
    fetchImage:async()=>imageResult,linkFolders:async()=>{},
    importLocal:async()=>{imports++;throw Error('SHOULD_NOT_IMPORT')}
  }),/never reimport same bytes/);
  assert.equal(imports,0);
  assert.equal(loadJob(project,id).slots[0].state,'needs_read_only_review');
});
testSqlite('V3 proven zero-write recovery can reuse verified cached bytes without new prefetch',async()=>{
  const project=root(),library=join(project,'eagle');mkdirSync(library,{recursive:true});
  const indexPath=await openIndex(project,library,[],0);
  const job=createJob({productId:id,url,libraryPath:library,slots:[slot]});
  createStoredJob(project,job);
  const cachePath=saveCacheFile(project,id,slot,imageResult);
  recordJobEvent(project,job,{slotKey:'detail:1',state:'prefetched',
    event:'original_bytes_verified',metadata:{sha256:digest,cachePath,bytes:png.length,ext:'png'}});
  recordJobEvent(project,job,{slotKey:'detail:1',state:'needs_read_only_review',
    event:'eagle_outcome_uncertain',metadata:{error:'Eagle library changed since fingerprint indexing; safely stop before any new item_add'}});
  let fetched=0,imported=0,record=null,items=0;
  const result=await processV3ImportedImages({root:project,productId:id,url,images:[slot],
    libraryPath:library,folderIds:{main:'MAINFOLDER123',detail:folderId},indexPath,
    resumeNoWrite:true,checkLibrary:async()=>items,
    getById:async requested=>requested===record?.id?record:null,
    getVisibleItem:async(requested,{folderId:f})=>record?.id===requested&&(!f||record.folders.includes(f))?record:null,verificationDelays:[0,0,0],
    linkFolders:async()=>{},fetchImage:async()=>{fetched++;throw Error('should use cache')},
    importLocal:async()=>{imported++;record=eagleRecord(library,'RESUMED12345');items++;return record.id}
  });
  assert.equal(result.status,'verified');
  assert.equal(imported,1);assert.equal(fetched,0);
  assert.equal(loadJob(project,id).slots[0].state,'verified');
});
testSqlite('V3 cannot resume a job whose durable ledger contains an import intent',async()=>{
  const project=root(),library=join(project,'eagle');mkdirSync(library,{recursive:true});
  const indexPath=await openIndex(project,library,[],0);
  const job=createJob({productId:id,url,libraryPath:library,slots:[slot]});createStoredJob(project,job);
  recordJobEvent(project,job,{slotKey:'detail:1',state:'prefetched',event:'original_bytes_verified',
    metadata:{sha256:digest,cachePath:saveCacheFile(project,id,slot,imageResult),bytes:png.length,ext:'png'}});
  recordJobEvent(project,job,{slotKey:'detail:1',state:'import_intent',event:'single_eagle_import_submitting'});
  let imported=0;
  await assert.rejects(()=>processV3ImportedImages({root:project,productId:id,url,images:[slot],
    libraryPath:library,folderIds:{main:'MAINFOLDER123',detail:folderId},indexPath,resumeNoWrite:true,
    getById:async()=>null,getVisibleItem:async()=>null,verificationDelays:[0,0,0],checkLibrary:async()=>0,linkFolders:async()=>{},
    importLocal:async()=>{imported++;throw Error('should never import')}}),/write intent exists/);
  assert.equal(imported,0);
});
testSqlite('V3 Web API readback recovers an item that Eagle MCP failed to list',async()=>{
  const project=root(),library=join(project,'library');
  const row=eagleRecord(library,'EXISTING123');
  let count=0;
  const result=await v3WebReadItems({libraryPath:library,query:{ids:[row.id]},
    fetchFn:async()=>{count++;return {ok:true,json:async()=>({status:'success',data:{data:[row],total:1}})}}});
  assert.equal(count,1);assert.equal(result.length,1);
  assert.equal(result[0].filePath?.endsWith('test.png'),true);
  assert.equal(existsSync(result[0].filePath),true);
});

// Reproduce the actual Eagle dialog behavior: ID and bytes may exist before
// the visible folder member does. A successful acknowledgement is not delivery.
testSqlite('V3 invisible acknowledged entity never contaminates the index or later slots',async()=>{
  const project=root(),library=join(project,'eagle');mkdirSync(library,{recursive:true});
  const indexPath=await openIndex(project,library,[],0);
  let direct=null,imports=0,visibleCount=0;
  const cfg={root:project,productId:id,url,images:[slot,{...slot,order:2,name:slot.name+'-2'}],
    libraryPath:library,folderIds:{main:'MAINFOLDER123',detail:folderId},indexPath,
    fetchImage:async()=>imageResult,checkLibrary:async()=>visibleCount,
    getById:async requested=>direct?.id===requested?direct:null,getVisibleItem:async()=>null,
    verificationDelays:[0,0,0],linkFolders:async()=>{throw Error('MUST_NOT_LINK')},
    importLocal:async()=>{imports++;direct=eagleRecord(library,'TEMPORARY12345');return direct.id}};
  await assert.rejects(()=>processV3ImportedImages(cfg),/visible member\/physical proof unverified/);
  const job=loadJob(project,id),db=await openFingerprintDatabase(indexPath,{libraryPath:library});
  try{
    assert.equal(imports,1);assert.equal(job.slots[0].state,'needs_read_only_review');
    assert.equal(job.slots[0].acknowledgedItemId,'TEMPORARY12345');
    assert.equal(job.slots[1].submitIntentRecorded,false);
    assert.equal(db.lookup(digest).length,0);assert.equal(Number(db.info().libraryItemTotal),0);
  }finally{db.close()}
  await assert.rejects(()=>processV3ImportedImages(cfg),/already exists|EEXIST/);assert.equal(imports,1);
});
testSqlite('V3 waits for two stable visible member observations, not merely a direct ID',async()=>{
  const project=root(),library=join(project,'eagle');mkdirSync(library,{recursive:true});
  const indexPath=await openIndex(project,library,[],0);
  let direct=null,reads=0,items=0,imports=0;
  const result=await processV3ImportedImages({root:project,productId:id,url,images:[slot],
    libraryPath:library,folderIds:{main:'MAINFOLDER123',detail:folderId},indexPath,
    fetchImage:async()=>imageResult,checkLibrary:async()=>items,
    getById:async requested=>direct?.id===requested?direct:null,
    getVisibleItem:async()=>{reads++;if(reads===1)return null;items=1;return direct;},
    verificationDelays:[0,0,0,0],linkFolders:async()=>{throw Error('MUST_NOT_LINK')},
    importLocal:async()=>{imports++;direct=eagleRecord(library,'LATEVISIBLE123');return direct.id}});
  assert.equal(result.status,'verified');assert.equal(imports,1);assert.equal(reads,3);
  assert.equal(loadJob(project,id).slots[0].confirmation.stableReads,2);
});
testSqlite('V3 reuse rejects a replacement of old folder relations and performs no second link',async()=>{
  const project=root(),library=join(project,'eagle');
  let item=eagleRecord(library,'PRESERVEOLD123',['OLD_FOLDER123']);
  const rows=await makeIndexRows(library,[item]),indexPath=await openIndex(project,library,rows.rows,1);
  let links=0;
  await assert.rejects(()=>processV3ImportedImages({root:project,productId:id,url,images:[slot],libraryPath:library,
    folderIds:{main:'MAINFOLDER123',detail:folderId},indexPath,fetchImage:async()=>imageResult,
    checkLibrary:async()=>1,getById:async()=>item,
    getVisibleItem:async(requested,{folderId:f})=>item.id===requested&&(!f||item.folders.includes(f))?item:null,
    verificationDelays:[0,0,0],linkFolders:async()=>{links++;item={...item,folders:[folderId]}},
    importLocal:async()=>{throw Error('MUST_NOT_IMPORT')}}),/folder link outcome uncertain/);
  assert.equal(links,1);assert.equal(loadJob(project,id).slots[0].state,'needs_read_only_review');
});
testSqlite('V3 read-only recovery resolves a different real delivery ID despite residual acknowledgement metadata',async()=>{
  const project=root(),library=join(project,'eagle');mkdirSync(library,{recursive:true});
  const indexPath=await openIndex(project,library,[],0);
  const ack={id:'ACKRESIDUAL123',name:'temporary',ext:'png',width:1,height:1,folders:[folderId],noThumbnail:true,isDeleted:false};
  let real=null,imports=0;
  const cfg={root:project,productId:id,url,images:[slot],libraryPath:library,
    folderIds:{main:'MAINFOLDER123',detail:folderId},indexPath,
    fetchImage:async()=>imageResult,checkLibrary:async()=>real?1:0,
    getById:async requested=>requested===ack.id?ack:requested===real?.id?real:null,
    getVisibleItem:async(requested,{folderId:f})=>requested===real?.id&&(!f||real.folders.includes(f))?real:null,
    verificationDelays:[0,0,0],linkFolders:async()=>{throw Error('MUST_NOT_LINK')},
    importLocal:async()=>{imports++;return ack.id}};
  await assert.rejects(()=>processV3ImportedImages(cfg),/unverified; no retry/);
  real=eagleRecord(library,'ACTUALREUSED123',[folderId,'OLD_FOLDER123']);
  const current=await makeIndexRows(library,[real]),db=await openFingerprintDatabase(indexPath,{libraryPath:library});
  try{db.writeGeneration(current.rows,{libraryItemTotal:1})}finally{db.close()}
  const check=await processV3ImportedImages({...cfg,resumePartial:true,checkOnly:true});
  assert.equal(check.protected,1);assert.equal(check.evidence[0].itemId,real.id);
  const result=await processV3ImportedImages({...cfg,resumePartial:true});
  const job=loadJob(project,id);
  assert.equal(result.status,'verified');assert.equal(result.images[0].itemId,real.id);
  assert.equal(job.slots[0].acknowledgedItemId,ack.id);assert.equal(job.slots[0].itemId,real.id);
  assert.equal(imports,1);assert.equal(result.images[0].resolution,'reused');
  const recheck=await processV3ImportedImages({...cfg,resumePartial:true,checkOnly:true});
  assert.equal(recheck.protected,1);
});
