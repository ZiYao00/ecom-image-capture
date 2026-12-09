import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,mkdirSync,writeFileSync,existsSync,readFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createHash} from 'node:crypto';
import {buildLegacyRecoveryPlan,inspectPartialJournal} from '../scripts/v3-recovery-core.mjs';
import {processV3ImportedImages} from '../scripts/v3-eagle-import.mjs';
import {openFingerprintDatabase,makeIndexRows,assertFingerprintInventory,refreshFingerprintIndex} from '../scripts/v3-fingerprint.mjs';
import {loadJob} from '../scripts/v3-job-state.mjs';
import {deriveHistoricalSources,loadHistoricalSourceEvidence,historicalEvidencePath,assertCompletedHistoricalJob} from '../scripts/historical-source-evidence.mjs';
import {makeMap,saveMap,loadMap,compactMap} from '../scripts/eagle-product-map.mjs';
import {readCurrentEagleProduct} from '../scripts/eagle-current.mjs';
import {planEagleStitch} from '../scripts/stitch-eagle-core.mjs';
const tSql=Number(process.versions.node.split('.')[0])>=24?test:test.skip;
const productId='1023627416066',url='https://detail.tmall.com/item.htm?id='+productId;
const main='MAINFOLDER123',detail='DETAILFOLDER123';
const image=(n)=>{const bytes=Buffer.from([255,216,255,224,1,2,3,4,5,6,7,8,9,10,11,n]);return {bytes,ext:'jpg',sha256:createHash('sha256').update(bytes).digest('hex'),size:bytes.length,mime:'image/jpeg'}};
const slots=[{category:'main',order:1},{category:'detail',order:1},{category:'detail',order:2}].map((x,i)=>({...x,name:'Tmall-'+productId+'-'+x.category+'-'+String(x.order).padStart(3,'0'),url:'https://img.alicdn.com/imgextra/'+(i+1)+'.jpg'}));
const assets=slots.map((_,i)=>image(i+1));
function legacy(){
 const images=slots.map(x=>({...x}));
 Object.assign(images[0],{verified:true,itemId:'OLDMAIN12345',sha256:assets[0].sha256});
 Object.assign(images[2],{verified:false,submissionStatus:'not_submitted_due_to_prior_uncertain_batch'});
 const r={productId,phase:'incomplete',eagle:'partially_verified',selected:{main:1,detail:2},folderIds:{main,detail},images,
 eagleBatches:[{index:1,start:0,count:2,names:images.slice(0,2).map(x=>x.name),ids:['OLDMAIN12345','GHOSTITEM123'],status:'partial',halted:true,unsubmitted:1}],eagleReturnedItemIds:['OLDMAIN12345','GHOSTITEM123']};
 return {r,plan:buildLegacyRecoveryPlan(r,Buffer.from(JSON.stringify(r)))};
}
function setup(){
 const root=mkdtempSync(join(tmpdir(),'ecom-v3-partial-')),libraryPath=join(root,'library');
 mkdirSync(libraryPath,{recursive:true});
 const records=new Map(),indexPath=join(root,'data','fingerprints','v3-eagle.sqlite');
 function put(id,name,asset,folders){
   const dir=join(libraryPath,'images',id+'.info');mkdirSync(dir,{recursive:true});
   writeFileSync(join(dir,name+'.jpg'),asset.bytes);
   const row={id,name,ext:'jpg',width:20,height:30,folders,isDeleted:false};
   writeFileSync(join(dir,'metadata.json'),JSON.stringify(row));records.set(id,row);return row;
 }
 async function rebuild(){
   const rows=await makeIndexRows(libraryPath,[...records.values()]);
   assert.equal(rows.invalid.length,0);
   const db=await openFingerprintDatabase(indexPath,{libraryPath});
   db.writeGeneration(rows.rows,{libraryItemTotal:records.size});db.close();
 }
 const defaults={root,productId,url,libraryPath,folderIds:{main,detail},indexPath,
   getById:async id=>records.get(id)||null,checkLibrary:async()=>records.size,
   getVisibleItem:async(id,{folderId})=>{const item=records.get(id);return item&&(!folderId||item.folders.includes(folderId))?item:null;},verificationDelays:[0,0,0],
   fetchImage:async u=>assets[slots.findIndex(x=>x.url===u)],
   linkFolders:async()=>{throw Error('unexpected link')}};
 return {root,libraryPath,records,indexPath,put,rebuild,defaults};
}
test('legacy partial plan requires positive proof of every unsubmitted tail slot',()=>{
 const {r,plan}=legacy();
 assert.deepEqual(plan.slots.map(x=>x.kind),['historical_verified','historical_uncertain','unsubmitted']);
 delete r.images[2].submissionStatus;
 assert.throws(()=>buildLegacyRecoveryPlan(r,Buffer.from(JSON.stringify(r))),/zero-submission proof/);
});
tSql('legacy recovery reads both submitted positions and imports only the proven unsubmitted tail',async()=>{
 const f=setup(),{r,plan}=legacy();
 f.put('OLDMAIN12345',slots[0].name,assets[0],[main]);
 f.put('REUSEDDETAIL123','shared',assets[1],[detail]);
 await f.rebuild();
 let imports=0;
 const args={...f.defaults,images:r.images,legacyPlan:plan,importLocal:async x=>{
   imports++;assert.equal(x.name,slots[2].name);return f.put('NEWDETAIL123',x.name,assets[2],[detail]).id;
 }};
 const check=await processV3ImportedImages({...args,checkOnly:true});
 assert.equal(check.protected,2);assert.equal(check.pending,1);assert.equal(imports,0);
 assert.equal(loadJob(f.root,productId),null);
 const result=await processV3ImportedImages(args);
 assert.equal(result.status,'verified');assert.equal(imports,1);
 assert.deepEqual(result.images.map(x=>x.itemId),['OLDMAIN12345','REUSEDDETAIL123','NEWDETAIL123']);
 const again=await processV3ImportedImages({...args,resumePartial:true,checkOnly:true});
 assert.equal(again.protected,3);assert.equal(again.pending,0);
});
tSql('unresolved or ambiguous old submissions stop before any new Eagle writes',async()=>{
 const f=setup(),{r,plan}=legacy();
 f.put('OLDMAIN12345',slots[0].name,assets[0],[main]);
 f.put('DUPLICATE1234','a',assets[1],[detail]);
 f.put('DUPLICATE5678','b',assets[1],[detail]);
 await f.rebuild();let imports=0;
 const args={...f.defaults,images:r.images,legacyPlan:plan,importLocal:async()=>{imports++;throw Error('unexpected import')}};
 await assert.rejects(()=>processV3ImportedImages({...args,checkOnly:true}),/one exact existing target-folder match/);
 await assert.rejects(()=>processV3ImportedImages(args),/Protected slot not re-submitted/);
 assert.equal(imports,0);
});
tSql('partial V3 recovers a lost import acknowledgment by readback and never replays it',async()=>{
 const f=setup();await f.rebuild();let imports=0;
 const args={...f.defaults,images:slots.slice(0,2),importLocal:async x=>{
   imports++;
   if(x.name===slots[0].name){f.put('LOSTACKITEM123',x.name,assets[0],[main]);throw Error('lost response')}
   return f.put('LATERITEM123',x.name,assets[1],[detail]).id;
 }};
 await assert.rejects(()=>processV3ImportedImages(args),/lost response/);assert.equal(imports,1);
 await f.rebuild();
 const check=await processV3ImportedImages({...args,resumePartial:true,checkOnly:true});
 assert.equal(check.protected,1);assert.equal(check.pending,1);
 const result=await processV3ImportedImages({...args,resumePartial:true});
 assert.equal(result.status,'verified');assert.equal(imports,2);
 assert.deepEqual(result.images.map(x=>x.itemId),['LOSTACKITEM123','LATERITEM123']);
});
tSql('unresolved V3 write intent remains read-only and later slots stay untouched',async()=>{
 const f=setup();await f.rebuild();let imports=0;
 const args={...f.defaults,images:slots.slice(0,2),importLocal:async()=>{imports++;throw Error('unknown outcome')}};
 await assert.rejects(()=>processV3ImportedImages(args),/unknown outcome/);
 await assert.rejects(()=>processV3ImportedImages({...args,resumePartial:true}),/Protected slot not re-submitted/);
 assert.equal(imports,1);
});
tSql('same-count Eagle replacement is detected before write phase',async()=>{
 const f=setup();
 const old=f.put('OLDMAIN12345',slots[0].name,assets[0],[main]);await f.rebuild();
 const db=await openFingerprintDatabase(f.indexPath,{libraryPath:f.libraryPath});
 try{
   await assertFingerprintInventory(db,f.libraryPath,{listItems:async()=>({total:1,items:[old]})});
   const replacement=f.put('REPLACEMENT123','new',assets[1],[main]);
   await assert.rejects(()=>assertFingerprintInventory(db,f.libraryPath,{listItems:async()=>({total:1,items:[replacement]})}),/identity or physical metadata changed/);
 }finally{db.close()}
});
tSql('ledger and snapshot disagreement blocks partial recovery',async()=>{
 const f=setup();await f.rebuild();
 const args={...f.defaults,images:slots.slice(0,2),importLocal:async()=>{throw Error('unknown outcome')}};
 await assert.rejects(()=>processV3ImportedImages(args),/unknown outcome/);
 const job=loadJob(f.root,productId);job.events++;
 assert.throws(()=>inspectPartialJournal(f.root,job,args.images,f.libraryPath,url),/count mismatch/);
});

tSql('prewrite external additions are incrementally reconciled once before new recovery writes',async()=>{
 const f=setup(),{r,plan}=legacy();
 f.put('OLDMAIN12345',slots[0].name,assets[0],[main]);
 f.put('REUSEDDETAIL123','shared',assets[1],[detail]);await f.rebuild();
 f.put('EXTERNALIMG123','unrelated',image(17),['OTHER']);
 let refreshes=0,imports=0;
 const listItems=async()=>({total:f.records.size,items:[...f.records.values()]});
 const result=await processV3ImportedImages({...f.defaults,images:r.images,legacyPlan:plan,
  checkInventory:(db,path)=>assertFingerprintInventory(db,path,{listItems}),
  refreshInventory:async(db,path)=>{refreshes++;return refreshFingerprintIndex(db,path,{listItems});},
  importLocal:async x=>{imports++;assert.equal(x.name,slots[2].name);return f.put('NEWDETAIL123',x.name,assets[2],[detail]).id;}
 });
 assert.equal(result.status,'verified');assert.equal(refreshes,1);assert.equal(imports,1);
 assert.deepEqual(result.images.map(x=>x.itemId),['OLDMAIN12345','REUSEDDETAIL123','NEWDETAIL123']);
});
tSql('external drift after an import stops before the next slot; no automatic write-stage refresh',async()=>{
 const f=setup();await f.rebuild();let imports=0,refreshes=0;
 const listItems=async()=>({total:f.records.size,items:[...f.records.values()]});
 await assert.rejects(()=>processV3ImportedImages({...f.defaults,images:slots,
  checkInventory:(db,path)=>assertFingerprintInventory(db,path,{listItems}),
  refreshInventory:async(db,path)=>{refreshes++;return refreshFingerprintIndex(db,path,{listItems});},
  importLocal:async x=>{
   imports++;const row=f.put('NEWMAIN12345',x.name,assets[0],[main]);
   f.put('EXTERNALIMG123','unrelated',image(17),['OTHER']);return row.id;
  }
 }),/library changed since fingerprint indexing/);
 const job=loadJob(f.root,productId);
 assert.equal(imports,1);assert.equal(refreshes,0);assert.equal(job.slots[0].state,'needs_read_only_review');
 assert.equal(job.slots[1].submitIntentRecorded,false);assert.equal(job.slots[2].submitIntentRecorded,false);
});

test('legacy interrupted terminal intent protects every attempted slot even without acknowledgment',()=>{
 const {r}=legacy();
 r.eagle='uncertain_no_retry';r.errors=['Eagle: Eagle item_add transport: The operation was aborted due to timeout'];
 r.images=r.images.map(x=>({category:x.category,order:x.order,name:x.name,url:x.url}));
 r.eagleBatches=[{index:1,start:0,count:1,names:[r.images[0].name],ids:['OLDMAIN12345'],status:'verified'},
  {index:2,start:1,count:1,names:[r.images[1].name],ids:[],status:'submitting'}];
 r.eagleReturnedItemIds=['OLDMAIN12345'];
 const plan=buildLegacyRecoveryPlan(r,Buffer.from(JSON.stringify(r)));
 assert.deepEqual(plan.slots.map(x=>x.kind),['historical_uncertain','historical_uncertain','unsubmitted']);
 const bad=structuredClone(r);bad.eagleBatches[1].start=2;
 assert.throws(()=>buildLegacyRecoveryPlan(bad,Buffer.from(JSON.stringify(bad))),/inconsistent/);
 const later=structuredClone(r);later.images[2].itemId='UNKNOWNITEM01';
 assert.throws(()=>buildLegacyRecoveryPlan(later,Buffer.from(JSON.stringify(later))),/zero-submission proof/);
 const noError=structuredClone(r);noError.errors=[];
 assert.throws(()=>buildLegacyRecoveryPlan(noError,Buffer.from(JSON.stringify(noError))),/not a supported/);
});
test('new partial transport outcome may lack ack IDs but requires explicit unsubmitted tail',()=>{
 const {r}=legacy();r.eagleBatches[0].ids=['OLDMAIN12345'];r.eagleReturnedItemIds=['OLDMAIN12345'];
 r.eagleBatches[0].outcomeUncertain=true;r.eagleBatches[0].failureStage='item_add';
 const plan=buildLegacyRecoveryPlan(r,Buffer.from(JSON.stringify(r)));
 assert.deepEqual(plan.slots.map(x=>x.kind),['historical_verified','historical_uncertain','unsubmitted']);
 delete r.images[2].submissionStatus;
 assert.throws(()=>buildLegacyRecoveryPlan(r,Buffer.from(JSON.stringify(r))),/zero-submission proof/);
});

function historicalFixture(f,{excluded=true}={}){
 const {r}=legacy();
 const original=Buffer.from(JSON.stringify(r));
 const retained=excluded?r.images.filter((_,i)=>i!==1):r.images;
 const report={status:'dry_run_complete',productId,eagle:'not_called',receiptModified:false,
   main:1,detail:retained.length-1,sourcePreflight:{status:'metadata_ready'},
   scan:{stableAtTail:true,unresolvedImageIndices:[],excludedOnePixelDetails:excluded?[{url:r.images[1].url,currentSrc:r.images[1].url,complete:true,width:1,height:1}]:[],
     browserReadiness:{status:'browser_observed',rows:retained.map(x=>({...x,state:'loaded_exact',observedUrl:x.url,complete:true,width:20,height:30}))}}};
 const sha=b=>createHash('sha256').update(b).digest('hex');
 const path=join(f.root,'data','runs','stable-'+productId,'receipt.json');mkdirSync(join(path,'..'),{recursive:true});writeFileSync(path,original);
 const evidencePath=historicalEvidencePath(f.root,productId);mkdirSync(join(evidencePath,'..'),{recursive:true});
 const record={schemaVersion:1,productId,skuId:null,libraryPath:f.libraryPath,receiptSha256:sha(original),reportSha256:sha(JSON.stringify(report)),report};
 writeFileSync(evidencePath,JSON.stringify(record));
 const evidence=loadHistoricalSourceEvidence(f.root,original,f.libraryPath);
 return {r,report,record,original,path,evidencePath,evidence,plan:{...buildLegacyRecoveryPlan(r,original),sourceEvidenceSha256:evidence.evidenceSha256,exclusions:evidence.exclusions}};
}
test('historical exclusion requires positive exact 1x1 observation and unchanged full retained sequence',()=>{
 const f=setup(),x=historicalFixture(f);
 assert.equal(x.evidence.exclusions.length,1);assert.equal(x.evidence.exclusions[0].requestOutcome,'not_inferred');
 assert.deepEqual(x.evidence.counts,{main:1,detail:1});
 for(const mutation of [
  r=>{r.scan.excludedOnePixelDetails[0].width=2},
  r=>{r.scan.excludedOnePixelDetails[0].currentSrc+='?variant'},
  r=>{r.scan.excludedOnePixelDetails[0].complete=false},
  r=>{r.scan.browserReadiness.rows[1].url+='?changed'},
  r=>{r.scan.unresolvedImageIndices=[1]},
  r=>{r.eagle='may_have_submitted'},
  r=>{r.receiptModified=true}
 ]){const copy=structuredClone(x.report);mutation(copy);assert.throws(()=>deriveHistoricalSources(x.original,copy));}
 const old=structuredClone(x.r);old.images[1].itemId='OLDDETAIL123';old.images[1].verified=true;old.images[1].sha256=assets[1].sha256;
 assert.throws(()=>deriveHistoricalSources(Buffer.from(JSON.stringify(old)),x.report),/protected physical identity/);
 assert.throws(()=>loadHistoricalSourceEvidence(f.root,Buffer.from(JSON.stringify({...x.r,title:'changed'})),f.libraryPath),/digest mismatch/);
});
tSql('historical noncontent preserves unknown request history and never fetches, imports or maps the excluded slot',async()=>{
 const f=setup(),x=historicalFixture(f);
 f.put('OLDMAIN12345',slots[0].name,assets[0],[main]);await f.rebuild();
 const listItems=async()=>({total:f.records.size,items:[...f.records.values()]});
 let imports=0,fetches=[];
 const args={...f.defaults,images:x.r.images,legacyPlan:x.plan,checkInventory:(db,path)=>assertFingerprintInventory(db,path,{listItems}),
 fetchImage:async u=>{fetches.push(u);assert.notEqual(u,slots[1].url);return assets[slots.findIndex(s=>s.url===u)]},
 importLocal:async row=>{imports++;assert.equal(row.name,slots[2].name);return f.put('NEWDETAIL123',row.name,assets[2],[detail]).id;}};
 const check=await processV3ImportedImages({...args,checkOnly:true});assert.equal(check.status,'ready_partial_recovery');assert.equal(check.protected,1);assert.equal(check.excluded,1);assert.equal(check.pending,1);
 const result=await processV3ImportedImages(args);assert.equal(imports,1);assert.equal(result.images[1].resolution,'excluded_noncontent');assert.equal(result.images[1].verified,false);assert.equal(result.job.slots[1].state,'excluded_noncontent');
 assert.equal(result.job.recovery.slots[1].kind,'historical_uncertain');assert.equal(result.job.slots[1].submitIntentRecorded,false);
 const again=await processV3ImportedImages({...args,resumePartial:true,checkOnly:true});assert.equal(again.protected,2);assert.equal(again.pending,0);assert.equal(imports,1);
 const map=makeMap(productId,result.images,{libraryPath:f.libraryPath,folders:{main,detail},exclusions:x.evidence.exclusions});
 assert.equal(map.slots.length,3);assert.equal(map.status,'complete');assert.deepEqual(compactMap(map,'detail').items,[[1,'NEWDETAIL123']]);
 saveMap(f.root,map);assert.equal(loadMap(f.root,productId,x.r.images).slots[1].resolution,'excluded_noncontent');
 assert.equal(assertCompletedHistoricalJob(f.root,result.job,map),true);
 const invalidJob=structuredClone(result.job);invalidJob.events++;
 assert.throws(()=>assertCompletedHistoricalJob(f.root,invalidJob,map),/ledger\/snapshot count mismatch/);
 assert.ok(readFileSync(x.path).equals(x.original));
 const folderTree=[{id:'ROOTFOLDER123',name:'天猫批量采集_2026-11-19',children:[{id:'PRODUCTFOLDER123',name:productId,children:[{id:main,name:'主图'},{id:detail,name:'详情页'}]}]}];
 const rpc=async(n,a)=>n==='folder_get'?folderTree:[...f.records.values()].filter(row=>row.folders.includes(a.folders[0]));
 const inspectFile=async item=>({filePath:join(f.libraryPath,'images',item.id+'.info',item.name+'.jpg'),bytes:16,sha256:item.id==='OLDMAIN12345'?assets[0].sha256:assets[2].sha256});
 const snapshot=await readCurrentEagleProduct({rpc,productId,images:x.r.images,productMap:map,inspectFile});
 assert.equal(snapshot.status,'complete');assert.deepEqual(snapshot.historicalExpected,{main:1,detail:2});assert.deepEqual(snapshot.expected,{main:1,detail:1});assert.equal(snapshot.items[1].order,2);assert.equal(snapshot.items[1].displayOrder,1);
 assert.equal(planEagleStitch(snapshot,{width:750}).detail.length,1);
 // A late entity with the excluded position's original name blocks delivery.
 f.put('LATEPLACEHOLDER123',slots[1].name,assets[1],[detail]);
 const later=await readCurrentEagleProduct({rpc,productId,images:x.r.images,productMap:map,inspectFile});assert.equal(later.status,'partial');assert.ok(later.invalid.some(v=>v.reason==='excluded_source_now_has_physical_name'));
 const altered=structuredClone(x.record);altered.report.scan.excludedOnePixelDetails[0].width=2;writeFileSync(x.evidencePath,JSON.stringify(altered));
 assert.throws(()=>loadMap(f.root,productId,x.r.images),/digest mismatch/);
 assert.throws(()=>assertCompletedHistoricalJob(f.root,result.job,map),/digest mismatch/);
});
tSql('historical content without a unique existing target match remains blocked after source observation',async()=>{
 const f=setup(),x=historicalFixture(f,{excluded:false});
 f.put('OLDMAIN12345',slots[0].name,assets[0],[main]);await f.rebuild();
 let imports=0;
 const args={...f.defaults,images:x.r.images,legacyPlan:x.plan,importLocal:async()=>{imports++;throw Error('unexpected write')}};
 const checked=await processV3ImportedImages({...args,checkOnly:true});assert.equal(checked.status,'needs_read_only_review');assert.equal(checked.blocked.length,1);assert.equal(checked.blocked[0].name,slots[1].name);
 await assert.rejects(()=>processV3ImportedImages(args),/Protected slot not re-submitted/);assert.equal(imports,0);
});
tSql('historical noncontent cannot omit an existing entity or another protected content position',async()=>{
 const f=setup(),x=historicalFixture(f);f.put('OLDMAIN12345',slots[0].name,assets[0],[main]);
 f.put('LATEPLACEHOLDER123',slots[1].name,assets[1],[detail]);await f.rebuild();
 const listItems=async()=>({total:f.records.size,items:[...f.records.values()]});let imports=0;
 const args={...f.defaults,images:x.r.images,legacyPlan:x.plan,checkInventory:(db,path)=>assertFingerprintInventory(db,path,{listItems}),importLocal:async()=>{imports++;throw Error('unexpected write')}};
 await assert.rejects(()=>processV3ImportedImages({...args,checkOnly:true}),/existing physical name/);assert.equal(imports,0);
});
