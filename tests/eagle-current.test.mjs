import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,mkdirSync,writeFileSync,readFileSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {createHash} from 'node:crypto';
import {expectedProductItems,findProductArchive,readCurrentEagleProduct,findVisibleFolderMember} from '../scripts/eagle-current.mjs';
import {planEagleStitch,stitchPartName,stitchEagleProduct} from '../scripts/stitch-eagle-core.mjs';
import {makeMap} from '../scripts/eagle-product-map.mjs';

const pid='999999999999',rootName='天猫批量采集_2026-11-19';
function mock(){
  const images=[
    {name:'Tmall-'+pid+'-main-001',category:'main',order:1,ext:'jpg',verified:true,itemId:'OLD1'},
    {name:'Tmall-'+pid+'-detail-001',category:'detail',order:1,ext:'gif',verified:false,itemId:'OLD2'},
    {name:'Tmall-'+pid+'-detail-002',category:'detail',order:2,ext:'jpg',verified:true,itemId:'OLD3'}
  ];
  const roots=[{id:'ROOT',name:rootName,children:[{id:'PROD',name:pid,children:[
    {id:'MAIN',name:'主图',children:[]},{id:'DETAIL',name:'详情页',children:[]}
  ]}]}];
  const entries={
    MAIN:[{id:'N1',name:images[0].name,ext:'jpg',width:750,height:500,folders:['MAIN'],filePath:'X:/eagle/images/N1.info/a.jpg'}],
    DETAIL:[
      {id:'NEW2',name:images[1].name,ext:'webp',width:750,height:400,folders:['DETAIL'],filePath:'X:/eagle/images/NEW2.info/b.webp'},
      {id:'N3',name:images[2].name,ext:'jpg',width:750,height:800,folders:['DETAIL'],filePath:'X:/eagle/images/N3.info/c.jpg'},
      {id:'SOURCE',name:'source URL thumbnail',ext:'jpg',width:200,height:100,folders:['DETAIL'],filePath:'X:/eagle/images/SOURCE.info/source.jpg'}
    ],
    PROD:[]
  };
  const calls=[];
  const rpc=async(name,args={})=>{
    calls.push({name,args});
    if(name==='folder_get')return structuredClone(roots);
    if(name==='item_get'){
      if(args.folders)return structuredClone(entries[args.folders[0]]||[]);
      if(args.ids)return Object.values(entries).flat().filter(x=>args.ids.includes(x.id));
    }
    throw Error('Unexpected Eagle write '+name);
  };
  const inspectFile=async item=>({filePath:item.filePath,bytes:12345,sha256:'sha-'+item.id});
  return {images,roots,entries,rpc,inspectFile,calls};
}
test('historical date is found from Eagle tree without using today',()=>{
  const m=mock();
  const x=findProductArchive(m.roots,pid);
  assert.equal(x.rootName,rootName);
  assert.equal(x.detailFolderId,'DETAIL');
  m.roots.push(structuredClone({...m.roots[0],id:'ROOT2',name:'天猫批量采集_2026-11-18'}));
  assert.throws(()=>findProductArchive(m.roots,pid),/Ambiguous/);
  assert.equal(findProductArchive(m.roots,pid,{rootName}).rootId,'ROOT');
});
test('current Eagle repaired new item ID overrides stale receipt flags without modifying receipt',async()=>{
  const m=mock(),before=JSON.stringify(m.images);
  const x=await readCurrentEagleProduct({rpc:m.rpc,productId:pid,images:m.images,inspectFile:m.inspectFile});
  assert.equal(x.status,'complete');
  assert.deepEqual(x.counts,{main:1,detail:2});
  assert.equal(x.items.find(y=>y.order===1&&y.category==='detail').id,'NEW2');
  assert.deepEqual(x.formatChanges,[{name:m.images[1].name,originalExt:'gif',actualExt:'webp'}]);
  assert.equal(x.unrelated.length,1);
  assert.equal(JSON.stringify(m.images),before);
  assert.ok(m.calls.every(z=>['folder_get','item_get'].includes(z.name)));
});
test('missing physical image or item is explicitly partial, no success',async()=>{
  const m=mock(),out=await readCurrentEagleProduct({
    rpc:m.rpc,productId:pid,images:m.images,
    inspectFile:async item=>{if(item.id==='NEW2')throw Error('file missing');return m.inspectFile(item)}
  });
  assert.equal(out.status,'partial');
  assert.ok(out.invalid.some(x=>x.reason==='file missing'));
  m.entries.DETAIL=m.entries.DETAIL.filter(x=>x.id!=='N3');
  const out2=await readCurrentEagleProduct({rpc:m.rpc,productId:pid,images:m.images,inspectFile:m.inspectFile});
  assert.equal(out2.status,'partial');
  assert.deepEqual(out2.missing,[m.images[2].name]);
});
test('duplicate exact image name and malformed order cannot pass',async()=>{
  const m=mock();
  m.entries.DETAIL.push(structuredClone({...m.entries.DETAIL[0],id:'N4'}));
  const out=await readCurrentEagleProduct({rpc:m.rpc,productId:pid,images:m.images,inspectFile:m.inspectFile});
  assert.equal(out.status,'partial');
  assert.ok(out.invalid.some(x=>x.reason==='duplicate_exact_name'));
  assert.throws(()=>expectedProductItems([m.images[2]],pid),/Missing\/duplicate detail image order/);
});
test('stitch preflight uses current Eagle source, not stale receipt verified flags',async()=>{
  const m=mock();
  const ready=await stitchEagleProduct({rpc:m.rpc,productId:pid,images:m.images,
    inspectFile:m.inspectFile,outputRoot:'data/stitch-tests/no-write',apply:false});
  assert.equal(ready.status,'ready');
  assert.equal(ready.sourceCount,2);
  assert.equal(ready.exportedSourceFiles,0);
  assert.equal(ready.width,750);
  assert.deepEqual(ready.partNames,[stitchPartName(pid,750,1,1)]);
  assert.equal(m.calls.filter(x=>x.name==='item_add').length,0);
});
test('existing long image is not imported again',async()=>{
  const m=mock(),name=stitchPartName(pid,750,1,1);
  m.entries.PROD.push({id:'EXISTING',name,ext:'jpg',width:750,height:1200,folders:['PROD'],
    filePath:'X:/eagle/images/EXISTING.info/long.jpg'});
  const s=await stitchEagleProduct({rpc:m.rpc,productId:pid,images:m.images,
    inspectFile:m.inspectFile,outputRoot:'data/stitch-tests/no-write',apply:false});
  assert.equal(s.status,'existing_eagle_targets_no_retry');
});
test('missing detail prevents stitching even with successful old receipt',async()=>{
  const m=mock();
  m.entries.DETAIL=m.entries.DETAIL.filter(x=>x.id!=='NEW2');
  const s=await stitchEagleProduct({rpc:m.rpc,productId:pid,images:m.images,
    inspectFile:m.inspectFile,outputRoot:'data/stitch-tests/no-write',apply:false});
  assert.equal(s.status,'incomplete_eagle_sources');
});
test('split naming has deterministic part numbers',()=>{
 assert.equal(stitchPartName(pid,750,1,2),'Tmall-'+pid+'-detail-long-750w-part1');
 assert.equal(stitchPartName(pid,750,2,2),'Tmall-'+pid+'-detail-long-750w-part2');
 const snapshot={status:'complete',productId:pid,expected:{detail:2},items:[
  {name:'Tmall-'+pid+'-detail-001',category:'detail',order:1,width:750,height:16000,id:'A',sha256:'A'},
  {name:'Tmall-'+pid+'-detail-002',category:'detail',order:2,width:750,height:16000,id:'B',sha256:'B'}
 ]};
 const p=planEagleStitch(snapshot,{width:750,maxHeight:20000});
 assert.equal(p.partCount,2);
 assert.equal(p.partHeights.reduce((a,b)=>a+b,0),32000);
});

function stitchFixture({lost=false,missing=false,renderError=false,ghost=false}={}){
 const m=mock(),outputRoot=mkdtempSync(join(tmpdir(),'ecom-stitch-resume-'));
 let writes=0,renders=0,ghostRecord=null;
 const inspectFile=async item=>item.filePath.startsWith('X:/')?m.inspectFile(item):({
  filePath:item.filePath,bytes:readFileSync(item.filePath).length,
  sha256:createHash('sha256').update(readFileSync(item.filePath)).digest('hex')});
 const rpc=async(name,args)=>{
  if(name==='item_get'&&args.ids&&ghostRecord&&args.ids.includes(ghostRecord.id))return [ghostRecord];
  if(name!=='item_add')return m.rpc(name,args);
  writes++;
  const x=args.items[0],id='LONGITEM'+writes;
  const row={id,name:x.name,ext:'jpg',width:750,height:1200,folders:['PROD'],filePath:x.source.path};
  if(ghost)ghostRecord=row;else if(!missing)m.entries.PROD.push(row);
  if(lost||missing)throw Error('lost response');
  return [{success:true,itemId:id}];
 };
 const build=({outputDir})=>{
  renders++;mkdirSync(outputDir,{recursive:true});
  const f=join(outputDir,'part.jpg');writeFileSync(f,'rendered bytes');
  if(renderError&&renders===1)throw Error('render failed');
  return {status:'ok',width:750,height:1200,parts:[{file:f,width:750,height:1200}]};
 };
 return {args:{rpc,productId:pid,images:m.images,inspectFile,outputRoot,build,apply:true,wait:async()=>{}},
  writes:()=>writes,renders:()=>renders};
}
test('shared long image keeps the physical name and persists logical family with no repeated import',async()=>{
 const m=mock(),outputRoot=mkdtempSync(join(tmpdir(),'ecom-shared-long-'));
 let deliveries=0,mirrors=0;
 const folder=m.roots[0].children[0];folder.description='Original user notes';
 const inspectFile=async item=>item.id==='SHAREDLONG123'?{
   filePath:item.filePath,bytes:readFileSync(item.filePath).length,
   sha256:createHash('sha256').update(readFileSync(item.filePath)).digest('hex')}:m.inspectFile(item);
 const rpc=async(name,args)=>{
   if(name==='folder_update'){mirrors++;assert.equal(args.folders[0].id,'PROD');folder.description=args.folders[0].description;return [{success:true}]}
   return m.rpc(name,args);
 };
 const args={rpc,productId:pid,images:m.images,inspectFile,outputRoot,apply:true,
   build:({outputDir})=>{mkdirSync(outputDir,{recursive:true});const file=join(outputDir,'part.jpg');writeFileSync(file,'rendered bytes');return {status:'ok',width:750,height:1200,parts:[{file,width:750,height:1200}]}},
   deliverPart:async({part,folderId,recordIntent})=>{
     deliveries++;const row={id:'SHAREDLONG123',name:'Tmall-123456789012-detail-long-750w',width:750,height:1200,ext:'jpg',folders:['OLDPROD',folderId],filePath:part.file};
     recordIntent({kind:'reuse',itemId:row.id,physicalName:row.name,priorFolders:['OLDPROD']});m.entries.PROD.push(row);
     return {...row,sha256:part.sha256,size:part.bytes,reused:true};
   }};
 const result=await stitchEagleProduct(args);assert.equal(result.status,'complete');assert.equal(result.parts[0].reused,true);
 assert.equal(result.parts[0].name,stitchPartName(pid,750,1,1));assert.match(folder.description,/^Original user notes/);
 assert.match(folder.description,/ECOM-LONG-MAP-V1/);assert.equal(m.entries.PROD[0].name,'Tmall-123456789012-detail-long-750w');
 const check=await stitchEagleProduct({...args,apply:false});assert.equal(check.status,'already_complete');
 const mirroredOnly=await stitchEagleProduct({...args,outputRoot:mkdtempSync(join(tmpdir(),'ecom-shared-long-read-')),apply:false});
 assert.equal(mirroredOnly.status,'already_complete');assert.equal(deliveries,1);assert.equal(mirrors,1);
 m.entries.PROD[0].folders=['OLDPROD'];
 const broken=await stitchEagleProduct({...args,apply:false});assert.equal(broken.status,'previous_attempt_no_retry');
 assert.equal(deliveries,1);assert.equal(mirrors,1);
});
test('postprocess recovers a long-image lost acknowledgement by exact readback without reimport',async()=>{
 const f=stitchFixture({lost:true});
 await assert.rejects(()=>stitchEagleProduct(f.args),/lost response/);
 assert.equal(f.writes(),1);
 const result=await stitchEagleProduct(f.args);
 assert.equal(result.status,'already_complete');assert.equal(f.writes(),1);assert.equal(f.renders(),1);
});
test('postprocess refuses to replay unknown long-image submission without physical proof',async()=>{
 const f=stitchFixture({missing:true});
 await assert.rejects(()=>stitchEagleProduct(f.args),/lost response/);
 const result=await stitchEagleProduct(f.args);
 assert.equal(result.status,'previous_attempt_no_retry');assert.equal(f.writes(),1);
});
test('failed long-image rendering resumes in a fresh stage without overwriting or prior Eagle writes',async()=>{
 const f=stitchFixture({renderError:true});
 await assert.rejects(()=>stitchEagleProduct(f.args),/render failed/);assert.equal(f.writes(),0);
 assert.equal((await stitchEagleProduct(f.args)).status,'complete');
 assert.equal(f.writes(),1);assert.equal(f.renders(),2);
});

test('visible folder membership rejects temporary, deleted and duplicate entries',()=>{
  const item={id:'GHOSTITEM123',folders:['TARGET']};
  assert.equal(findVisibleFolderMember([],item.id,'TARGET'),null);
  assert.equal(findVisibleFolderMember([{...item,isDeleted:true}],item.id,'TARGET'),null);
  assert.equal(findVisibleFolderMember([{...item,folders:['OTHER']}],item.id,'TARGET'),null);
  assert.throws(()=>findVisibleFolderMember([item,item],item.id,'TARGET'),/Duplicate visible/);
  assert.equal(findVisibleFolderMember([item],item.id,'TARGET'),item);
});
test('long-image acknowledgement with physical bytes but no target member remains protected',async()=>{
  const f=stitchFixture({ghost:true});
  await assert.rejects(()=>stitchEagleProduct(f.args),/visible folder\/physical file\/sha not verified/);
  assert.equal(f.writes(),1);
  const r=await stitchEagleProduct(f.args);
  assert.equal(r.status,'previous_attempt_no_retry');assert.equal(f.writes(),1);
});

test('stitch accepts an explicit isolated product map with two positions sharing one real item',async()=>{
  const m=mock();
  const main={...m.entries.MAIN[0],id:'MAINIMAGE12345'};
  const shared={...m.entries.DETAIL[0],id:'SHAREDDETAIL123',name:'original-detail-001'};
  m.entries.MAIN=[main];m.entries.DETAIL=[shared];
  const images=m.images.map((x,i)=>({...x,url:'https://img.alicdn.com/synthetic/'+i+'.png'}));
  const digest=id=>createHash('sha256').update(id).digest('hex');
  const mapped=images.map((x,i)=>({...x,verified:true,itemId:i===0?main.id:shared.id,
    sha256:digest(i===0?main.id:shared.id),resolution:i===0?'imported':'reused'}));
  const productMap=makeMap(pid,mapped,{folders:{main:'MAIN',detail:'DETAIL'}});
  const outputRoot=mkdtempSync(join(tmpdir(),'ecom-stitch-isolated-map-'));
  const result=await stitchEagleProduct({rpc:m.rpc,productId:pid,images,productMap,outputRoot,apply:false,
    inspectFile:async item=>({filePath:item.filePath,bytes:12345,sha256:digest(item.id)})});
  assert.equal(result.status,'ready');assert.equal(result.sourceCount,2);
  assert.equal(result.height,800);assert.equal(m.calls.filter(x=>x.name==='item_add').length,0);
});
