import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync,mkdirSync,mkdtempSync,copyFileSync,rmSync,writeFileSync,unlinkSync,rmdirSync,existsSync} from 'node:fs';
import {join,resolve,dirname} from 'node:path';
import {tmpdir} from 'node:os';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {createRequire} from 'node:module';
const nodeRequire=createRequire(import.meta.url);
import {Script} from 'node:vm';
const root=resolve(dirname(fileURLToPath(import.meta.url)),'..');
test('canonical plugin page is self-contained and has parseable JavaScript',()=>{
  const html=readFileSync(join(root,'eagle-plugin','index.html'),'utf8');
  assert.match(html,/id="eagle-load"/);
  assert.match(html,/function chooseEagleDetailItems\(/);
  assert.match(html,/fileURL/);
  const script=html.match(/<script>([\s\S]*?)<\/script>/);
  assert.ok(script);
  assert.doesNotThrow(()=>new Script(script[1],{filename:'eagle-plugin-inline.js'}));
});
test('manifest is valid for a resizable standalone Eagle window',()=>{
  const m=JSON.parse(readFileSync(join(root,'eagle-plugin','manifest.json'),'utf8'));
  assert.equal(m.main.url,'index.html');
  assert.equal(m.id,'ECOMPREVIEW26');
  assert.equal(m.platform,'win');
  assert.equal(m.main.resizable,true);
  assert.ok(m.main.width>=900&&m.main.height>=650);
  assert.ok(m.id&&m.name);
});
test('Eagle plugin builds and validates from a clean source tree, without preexisting release/',()=>{
  const isolated=mkdtempSync(join(tmpdir(),'ecom-plugin-'));
  try{
    mkdirSync(join(isolated,'scripts'),{recursive:true});
    mkdirSync(join(isolated,'eagle-plugin'),{recursive:true});
    copyFileSync(join(root,'scripts','build-eagle-plugin.mjs'),join(isolated,'scripts','build-eagle-plugin.mjs'));
    copyFileSync(join(root,'eagle-plugin','index.html'),join(isolated,'eagle-plugin','index.html'));
    copyFileSync(join(root,'eagle-plugin','manifest.json'),join(isolated,'eagle-plugin','manifest.json'));
    const build=spawnSync(process.execPath,[join(isolated,'scripts','build-eagle-plugin.mjs')],
      {encoding:'utf8',timeout:20000,windowsHide:true});
    assert.equal(build.status,0,String(build.stderr||build.error?.message||''));
    const version=JSON.parse(readFileSync(join(root,'eagle-plugin','manifest.json'),'utf8')).version;
    const bytes=readFileSync(join(isolated,'release','Eagle-Detail-Preview-'+version+'.eagleplugin'));
    let off=0;const names=[];
    while(off+30<=bytes.length&&bytes.readUInt32LE(off)===0x04034b50){
      const method=bytes.readUInt16LE(off+8),sz=bytes.readUInt32LE(off+18),
        nameSize=bytes.readUInt16LE(off+26),extra=bytes.readUInt16LE(off+28);
      assert.equal(method,0);
      const name=bytes.toString('utf8',off+30,off+30+nameSize);
      const dataOffset=off+30+nameSize+extra;
      assert.equal(bytes.subarray(dataOffset,dataOffset+sz).compare(readFileSync(join(isolated,'eagle-plugin',name))),0);
      names.push(name);off=dataOffset+sz;
    }
    assert.deepEqual(names,['manifest.json','logo.png','index.html']);
    assert.equal(bytes.readUInt32LE(off),0x02014b50);
    const png=readFileSync(join(isolated,'eagle-plugin','logo.png'));
    assert.equal(png.readUInt32BE(20),128);
    assert.equal(png.readUInt32BE(24),128);
  }finally{
    rmSync(isolated,{recursive:true,force:true});
  }
});
test('dense read-only delivery preview is accepted by the unchanged V1 plugin parser',async()=>{
 const {projectVerifiedDelivery}=await import('../scripts/capture-policy.mjs');
 const pid='1234567890123',folderIds={main:'MAIN',detail:'DETAIL'};
 const row=(category,order,noncontent=false)=>{
   const url='https://img.alicdn.com/fixture/'+category+order+'.gif';
   return {category,order,name:'Tmall-'+pid+'-'+category+'-'+String(order).padStart(3,'0'),url,
    observation:{url,currentSrc:url,complete:true,width:noncontent?1:750,height:noncontent?1:450},
    submission:noncontent?{state:'unsubmitted',intentRecorded:false}:{state:'verified',sourceUrl:url,
     folderId:folderIds[category],physicalVerified:true,width:750,height:450,itemId:'ASSET_'+category+'_'+order,sha256:'a'.repeat(64)}};
 };
 const projected=projectVerifiedDelivery({productId:pid,folderIds,sources:[row('main',1),row('detail',1),row('detail',2,true),row('detail',3)]});
 assert.equal(projected.status,'complete_view');
 const html=readFileSync(join(root,'eagle-plugin','index.html'),'utf8');
 const start=html.indexOf('function parseEagleFolderMap('),end=html.indexOf('function filterEagleDetailRows(',start);
 assert.ok(start>=0&&end>start);
 const parse=new Script(html.slice(start,end)+';parseEagleFolderMap').runInNewContext();
 const block='[ECOM-PRODUCT-MAP-V1]\n'+JSON.stringify(projected.previewMaps.detail)+'\n[/ECOM-PRODUCT-MAP-V1]';
 assert.equal(JSON.stringify(parse(block,pid)),JSON.stringify(projected.previewMaps.detail));
 const wrong={...projected.previewMaps.detail,items:[[1,'ASSET_detail_1'],[3,'ASSET_detail_3']]};
 assert.throws(()=>parse('[ECOM-PRODUCT-MAP-V1]\n'+JSON.stringify(wrong)+'\n[/ECOM-PRODUCT-MAP-V1]',pid));
});


// Exercise the actual self-contained script, not a second navigation implementation.
function navigationHarness({selection='long',missing=[],broken=[],sliceMissing=[],delay=null,locationAPI=true,showAPI=true,dropPaths=false,modernPaths=false,nativeFs=false,fsOverride=null,standalone=false}={}){
  const html=readFileSync(join(root,'eagle-plugin','index.html'),'utf8'),script=html.match(/<script>([\s\S]*?)<\/script>/)[1];
  class Element{
    constructor(){this.children=[];this.listeners=new Map();this.styles=new Map();this.style={setProperty:(k,v)=>this.styles.set(k,v)};this.hidden=false;this.disabled=false;this.value='';this.textContent='';this.attrs={};this.classList={add(){},remove(){}};}
    addEventListener(type,fn){if(!this.listeners.has(type))this.listeners.set(type,[]);this.listeners.get(type).push(fn);}
    fire(type,event={}){return Promise.all((this.listeners.get(type)||[]).map(fn=>fn(event)));}
    setAttribute(k,v){this.attrs[k]=v;}
    setPointerCapture(id){this.captured=id;}
    hasPointerCapture(id){return this.captured===id;}
    releasePointerCapture(id){if(this.captured===id)this.captured=null;}
    focus(){}
    appendChild(child){if(child.fragment)this.children.push(...child.children);else this.children.push(child);}
    replaceChildren(...children){this.children=children;}
    replaceWith(){}
    click(){if(!this.disabled)return this.fire('click');}
  }
  const nodes=new Map(),get=id=>{if(!nodes.has(id))nodes.set(id,new Element());return nodes.get(id)};
  get('zoom-slider').value='100';get('images').hidden=true;get('browse-nav').hidden=true;
  const document=new Element();document.getElementById=get;document.querySelectorAll=()=>[get('test-folder-button')];
  document.createElement=()=>new Element();document.createDocumentFragment=()=>Object.assign(new Element(),{fragment:true});
  document.body=new Element();
  const pids=['1234567890123','1234567890124','1234567890125','1234567890126'];
  const roots=new Map(),add=(id,name,parent,children=[])=>{const x={id,name,parent,children};roots.set(id,x);return x;};
  const products=pids.map((pid,i)=>add('PRODUCT'+i,pid,i===3?'OTHER':'CATEGORY'));
  const details=products.map((p,i)=>add('DETAIL'+i,'详情页',p.id));
  products.forEach((p,i)=>p.children=[details[i]]);
  const cat=add('CATEGORY','示例类目','ROOT',products.slice(0,3));
  const other=add('OTHER','其他类目','ROOT',[products[3]]);
  add('ROOT','电商平台批量采集',null,[cat,other]);
  const long=(i,width,part)=>({id:'LONG'+i+'_'+width+'_'+(part??0),name:'Tmall-'+pids[i]+'-detail-long-'+width+'w'+(part?'-part'+part:''),
    ext:'jpg',width,height:1500,folders:[products[i].id],fileURL:'file:///fixture/'+i+'-'+width+'-'+(part??0)+'.jpg'});
  const itemGroups=products.map((p,i)=>missing.includes(i)?[]:broken.includes(i)?[long(i,750,1),long(i,750,3)]:[long(i,750)]);
  itemGroups[1]=[long(1,750),long(1,900,2),long(1,900,1)];
  const sliceGroups=products.map((p,i)=>[{id:'SLICE'+i,name:'Tmall-'+pids[i]+'-detail-001',ext:'gif',folders:[details[i].id],fileURL:'file:///fixture/'+i+'.gif'}]);
  if(dropPaths)for(const item of [...itemGroups.flat(),...sliceGroups.flat()]){
    item.filePath='D:\\Fixture\\eagle.library\\images\\'+item.id+'.info\\'+item.name+'.'+item.ext;
    item.fileURL='file:///'+item.filePath.replace(/\\/g,'/').split('/').map((x,i)=>i===0?x:encodeURIComponent(x)).join('/');
    item.size=1000;
  }
  // V1 supports two logical positions referencing a shared original physical ID.
  details[1].description='[ECOM-PRODUCT-MAP-V1]\n'+JSON.stringify({v:1,pid:pids[1],c:'detail',items:[[1,'SLICE1'],[2,'SLICE1']]})+'\n[/ECOM-PRODUCT-MAP-V1]';
  for(const i of sliceMissing){sliceGroups[i]=[];delete details[i].description;}
  const state={folders:selection==='slice'?[details[1]]:[products[1]],items:selection==='slice'?[]:[itemGroups[1][1]],failFolder:null,scrolls:0,queries:[],delay,libraryPath:dropPaths?'D:\\Fixture\\eagle.library':'fixture-library',itemReads:[],itemDelay:null,opens:[],shows:0,openDelay:null,folderDelay:null,openFault:false,showResult:true,showFault:false,confirmSelection:true};
  const api={library:{get path(){return state.libraryPath}},folder:{getSelected:async()=>state.folders,getById:async id=>{if(state.folderDelay)await state.folderDelay(id);return roots.get(id)||null}},
    app:{},
    item:{getSelected:async()=>state.items,getById:async id=>{state.itemReads.push(id);if(state.itemDelay)await state.itemDelay(id);return [...itemGroups.flat(),...sliceGroups.flat()].find(x=>x.id===id)||null;},get:async options=>{
      const id=options.folders?.[0];state.queries.push(id||'keyword');
      if(state.failFolder===id)throw Error('simulated transport fault');
      if(state.delay)await state.delay(id);
      const p=products.findIndex(x=>x.id===id),d=details.findIndex(x=>x.id===id);
      // Include an unrelated item to ensure even wide host responses stay scoped.
      return p>=0?[...itemGroups[p],...(p===3?[]:[long(3,750)])]:d>=0?sliceGroups[d]:[];
    },getAll(){throw Error('unscoped full-library query');}},
    onPluginCreate(){},onPluginRun(fn){state.rerun=fn},onLibraryChanged(fn){state.libraryChanged=fn}};
  if(locationAPI)api.folder.open=async id=>{state.opens.push(id);if(state.openDelay)await state.openDelay(id);if(state.openFault)throw Error('open fault');if(state.confirmSelection)state.folders=[roots.get(id)];};
  if(showAPI)api.app.show=async()=>{state.shows++;if(state.showFault)throw Error('show fault');return state.showResult};
  const window=new Element();Object.assign(window,{eagle:standalone?undefined:api,innerWidth:1160,scrollY:0,getComputedStyle:()=>({paddingLeft:'24px',paddingRight:'24px'}),scrollTo(x,y){state.scrolls++;this.scrollY=y;}});
  const stage=get('preview-stage'),phone=get('phone');stage.clientWidth=800;stage.scrollLeft=0;
  Object.defineProperty(phone,'offsetWidth',{get(){return (parseFloat(phone.styles.get('--screen-width'))||390)+14}});
  Object.defineProperty(stage,'scrollWidth',{get(){return Math.max(stage.clientWidth,phone.offsetWidth+48)}});
  class FixtureURL extends URL{static createObjectURL(file){return 'blob:fixture/'+file.name;}static revokeObjectURL(){}}
  const globals={document,window,URL:FixtureURL,Intl,console,setTimeout:(fn)=>setImmediate(fn)};
  if(nativeFs||modernPaths)globals.require=id=>{
    if(id==='electron')return {webUtils:{getPathForFile:file=>file.modernPath||''}};
    if(nativeFs&&id==='fs'&&fsOverride)return {promises:fsOverride};
    if(nativeFs)return nodeRequire(id);
    throw Error('module not exposed');
  };
  new Script(script,{filename:'eagle-plugin-inline.js'}).runInNewContext(globals);
  const tick=()=>new Promise(r=>setImmediate(r));
  async function waitFor(predicate,label){for(let i=0;i<100;i++){if(predicate())return;await tick();}throw Error('Timed out: '+label);}
  const title=()=>get('page-title').textContent,position=()=>get('browse-position').textContent,imgs=()=>get('images').children.map(f=>f.children[0]);
  const key=async(key,extra={})=>{
    let prevented=false;await document.fire('keydown',{key,target:{closest:()=>null},preventDefault(){prevented=true},...extra});return prevented;
  };
  const drop=(files,items=[])=>document.fire('drop',{dataTransfer:{types:['Files'],files,items},preventDefault(){}});
  const fileFor=item=>({name:item.name+'.'+item.ext,size:item.size,path:item.filePath});
  return {state,roots,products,details,pids,itemGroups,sliceGroups,get,api,document,window,title,position,imgs,key,waitFor,drop,fileFor,
    ready:()=>waitFor(()=>!get('browse-nav').hidden&&!get('browse-next').disabled,'initial browse queue')};
}
test('canvas pan clamps to free width, preserves position through zoom and paging, and centers without changing zoom',async()=>{
 const h=navigationHarness();await h.ready();
 const stage=h.get('preview-stage'),phone=h.get('phone'),slider=h.get('zoom-slider');
 const x=()=>parseFloat(phone.styles.get('--pan-x'));
 const fire=(type,opts)=>stage.fire(type,{pointerId:7,isPrimary:true,button:0,pointerType:'mouse',clientX:300,clientY:400,target:phone,preventDefault(){},...opts});
 assert.equal(x(),174);
 await fire('pointerdown',{});assert.equal(stage.captured,7);
 await fire('pointermove',{clientX:420,clientY:250});assert.equal(x(),294);assert.equal(h.window.scrollY,150);
 await fire('pointermove',{clientX:1500});assert.equal(x(),348);
 await fire('pointerup',{});assert.equal(stage.captured,null);
 await h.get('browse-next').click();assert.equal(x(),348);
 slider.value='150';await slider.fire('input');assert.equal(x(),153);
 await h.get('preview-center').click();assert.equal(x(),77);assert.equal(h.get('zoom-value').textContent,'150%');
 await h.get('pan-handle').fire('keydown',{key:'ArrowLeft',preventDefault(){},stopPropagation(){}});assert.ok(Math.abs(x()-45)<=1);
 await h.get('pan-handle').fire('keydown',{key:'Home',preventDefault(){},stopPropagation(){}});assert.equal(x(),77);
 await fire('pointerdown',{pointerType:'touch'});assert.equal(stage.captured,null);
 await fire('pointerdown',{});await fire('pointercancel',{});assert.equal(stage.captured,null);
 stage.clientWidth=500;await h.window.fire('resize');
 assert.equal(x(),0);assert.ok(stage.scrollLeft>0);
 const before=stage.scrollLeft;await fire('pointerdown',{});await fire('pointermove',{clientX:250});await fire('pointerup',{});
 assert.ok(stage.scrollLeft>before);
 await h.get('preview-center').click();assert.equal(stage.scrollLeft,Math.round((stage.scrollWidth-stage.clientWidth)/2));
});
test('mapped shared long family uses logical names and retains physical ID, including repeated logical parts',async()=>{
 const h=navigationHarness({selection:'slice'});await h.ready();
 const shared={...h.itemGroups[0][0],folders:[h.products[0].id,h.products[1].id]};
 h.itemGroups[0][0]=shared;h.itemGroups[1]=[shared];
 const family={width:750,signature:'b'.repeat(64),parts:[1,2].map(n=>({
   name:'Tmall-'+h.pids[1]+'-detail-long-750w-part'+n,id:shared.id,physicalName:shared.name,
   width:750,height:1500,bytes:1000,sha256:'a'.repeat(64),reused:true
 }))};
 h.products[1].description='[ECOM-LONG-MAP-V1]'+JSON.stringify({v:1,pid:h.pids[1],families:[family]})+'[/ECOM-LONG-MAP-V1]';
 h.state.folders=[h.products[1]];h.state.items=[shared];
 await h.get('eagle-load').click();
 assert.match(h.title(),new RegExp(h.pids[1]+' .*详情预览'));
 assert.deepEqual(h.imgs().map(x=>x.src),[h.sliceGroups[1][0].fileURL,h.sliceGroups[1][0].fileURL]);
 delete h.details[1].description;h.sliceGroups[1]=[];
 await h.get('eagle-load').click();
 await h.waitFor(()=>h.title().includes('长图预览'),'shared long mapping fallback');
 assert.match(h.title(),new RegExp(h.pids[1]));assert.equal(h.imgs().length,2);
 assert.deepEqual(h.imgs().map(x=>x.src),[shared.fileURL,shared.fileURL]);
 assert.ok(h.imgs()[1].alt.endsWith('-part2'));
 h.state.folders=[];h.state.items=[shared];
 await h.get('eagle-load').click();
 assert.match(h.get('load-status').textContent,/共享长图关联多个商品/);
});
test('long preview uses same-category snapshot order, groups parts, preserves zoom and leaves scroll/slider keys alone',async()=>{
  const h=navigationHarness({sliceMissing:[0,1,2]});await h.ready();
  assert.match(h.title(),new RegExp(h.pids[1]+' .*长图预览'));assert.equal(h.position(),'2 / 3');
  assert.equal(h.imgs().length,2);
  assert.deepEqual(h.imgs().map(x=>x.src),['file:///fixture/1-900-1.jpg','file:///fixture/1-900-2.jpg']);
  assert.deepEqual(h.state.queries,['DETAIL1','PRODUCT1']);
  h.get('zoom-slider').value='145';await h.get('zoom-slider').fire('input');
  assert.equal(h.get('zoom-value').textContent,'145%');
  assert.equal(await h.key('ArrowDown'),false);
  assert.equal(await h.key('ArrowLeft',{target:{closest:()=>({})}}),false);
  assert.equal(await h.key('ArrowRight',{ctrlKey:true}),false);
  assert.equal(h.position(),'2 / 3');
  assert.equal(await h.key('ArrowLeft'),true);await h.waitFor(()=>h.position()==='1 / 3','keyboard navigation settled');assert.equal(h.position(),'1 / 3');
  assert.equal(h.get('browse-prev').disabled,true);assert.equal(h.imgs().length,1);assert.match(h.imgs()[0].src,/0-750/);
  await h.get('browse-next').click();assert.equal(h.position(),'2 / 3');assert.equal(h.imgs().length,2);
  await h.get('browse-next').click();assert.equal(h.position(),'3 / 3');assert.equal(h.get('browse-next').disabled,true);
  assert.equal(h.get('zoom-value').textContent,'145%');assert.ok(h.state.scrolls>=4);
  assert.equal(await h.key('ArrowRight',{repeat:true}),true);assert.equal(h.position(),'3 / 3');
  assert.deepEqual(h.state.queries,['DETAIL1','PRODUCT1','DETAIL0','PRODUCT0','DETAIL1','PRODUCT1','DETAIL2','PRODUCT2']);
});
test('right-click long image and every paging direction resolve slices first, then fall back per product',async()=>{
  const h=navigationHarness({sliceMissing:[2]});await h.ready();
  assert.match(h.title(),/详情预览/);assert.deepEqual(h.state.queries,['DETAIL1']);
  assert.equal(h.imgs().length,2);assert.match(h.imgs()[0].src,/1\.gif$/);
  assert.match(h.get('browse-scope').textContent,/切片/);
  await h.get('browse-next').click();assert.equal(h.position(),'3 / 3');
  assert.match(h.title(),/长图预览/);assert.match(h.get('browse-scope').textContent,/长图/);
  assert.match(h.get('load-status').textContent,/没有可用详情切片.*已使用拼接长图/);
  await h.get('eagle-locate').click();assert.deepEqual(h.state.opens,['PRODUCT2']);
  await h.get('browse-prev').click();assert.equal(h.position(),'2 / 3');
  assert.match(h.title(),/详情预览/);assert.match(h.get('browse-scope').textContent,/切片/);
  assert.deepEqual(h.state.queries,['DETAIL1','DETAIL2','PRODUCT2','DETAIL1']);
  h.state.folders=[h.products[0]];h.state.items=[h.itemGroups[0][0]];
  h.products[0].children=[];
  await h.state.rerun();assert.match(h.title(),/长图预览/);
  assert.match(h.get('load-status').textContent,/没有详情页目录.*已使用拼接长图/);
});
test('explicit detail folder with no slices falls back, partial legacy slices do not',async()=>{
  const h=navigationHarness({selection:'slice',sliceMissing:[1]});await h.ready();
  assert.match(h.title(),/长图预览/);assert.match(h.get('load-status').textContent,/已使用拼接长图/);
  h.sliceGroups[1]=[{...h.sliceGroups[0][0],id:'SLICE_MISSING_1',name:'Tmall-'+h.pids[1]+'-detail-003',folders:[h.details[1].id]}];
  await h.get('eagle-load').click();assert.match(h.title(),/详情预览/);
  assert.match(h.get('load-status').textContent,/缺少序号 1、2/);
});
test('damaged detail mapping, duplicate folders and query errors are never mistaken for absent slices',async()=>{
  const h=navigationHarness();await h.ready();const old=h.title(),urls=h.imgs().map(x=>x.src);
  h.details[1].description='[ECOM-PRODUCT-MAP-V1]bad';
  await h.get('eagle-load').click();assert.match(h.get('load-status').textContent,/映射标记不完整/);
  delete h.details[1].description;
  h.products[1].children=[h.details[1],{id:'DUP',name:'详情页'}];
  await h.get('eagle-load').click();assert.match(h.get('load-status').textContent,/多个详情页目录/);
  h.products[1].children=[h.details[1]];
  h.state.failFolder='DETAIL1';
  await h.get('eagle-load').click();assert.match(h.get('load-status').textContent,/transport fault/);
  assert.equal(h.title(),old);assert.deepEqual(h.imgs().map(x=>x.src),urls);
  assert.ok(!h.state.queries.includes('PRODUCT1'));
});
test('verified dragged long with a broken detail map reports the issue instead of silently showing long image',async()=>{
  const h=navigationHarness({dropPaths:true});await h.ready();const old=h.title();
  h.details[0].description='[ECOM-PRODUCT-MAP-V1]bad';
  await h.drop([h.fileFor(h.itemGroups[0][0])]);
  assert.equal(h.title(),old);assert.match(h.get('load-status').textContent,/保留当前画面.*映射标记不完整/);
  assert.doesNotMatch(h.get('load-status').textContent,/离线预览/);
});
test('missing or ambiguous long family does not replace current content or cross the category',async()=>{
  const h=navigationHarness({broken:[0],missing:[2],sliceMissing:[0,1,2]});await h.ready();const old=h.title();
  await h.get('browse-prev').click();assert.equal(h.title(),old);assert.equal(h.position(),'2 / 3');assert.equal(h.get('browse-prev').disabled,true);
  assert.match(h.get('load-status').textContent,/跳过.*分段不连续/);
  await h.get('browse-next').click();assert.equal(h.title(),old);assert.equal(h.get('browse-next').disabled,true);
  assert.match(h.get('load-status').textContent,/跳过.*没有可用/);
  assert.ok(!h.state.queries.includes('PRODUCT3'));
});
test('transport failure keeps old page and permits retry; library switch invalidates the queue',async()=>{
  const h=navigationHarness();await h.ready();const old=h.title();h.state.failFolder='DETAIL0';
  await h.get('browse-prev').click();assert.equal(h.title(),old);assert.equal(h.position(),'2 / 3');assert.equal(h.get('browse-prev').disabled,false);
  assert.match(h.get('load-status').textContent,/保留当前画面.*transport fault/);
  h.state.failFolder=null;await h.get('browse-prev').click();assert.equal(h.position(),'1 / 3');
  h.state.libraryPath='different';await h.get('browse-next').click();assert.equal(h.get('browse-nav').hidden,true);assert.match(h.get('load-status').textContent,/素材库已切换/);
});
test('slice mode keeps V1 repeated positions, changes products and clears navigation on local folder load',async()=>{
  const h=navigationHarness({selection:'slice'});await h.ready();assert.equal(h.imgs().length,2);
  assert.equal(h.imgs()[0].src,h.imgs()[1].src);assert.match(h.get('load-status').textContent,/按商品映射排序/);
  await h.get('browse-next').click();assert.equal(h.position(),'3 / 3');assert.equal(h.imgs().length,1);
  assert.match(h.imgs()[0].src,/2\.gif$/);
  const input=h.get('folder-input');input.files=[{name:'02.gif',webkitRelativePath:'demo/02.gif'},{name:'01.jpg',webkitRelativePath:'demo/01.jpg'},{name:'nested.png',webkitRelativePath:'demo/child/nested.png'}];
  await input.fire('change');assert.equal(h.get('browse-nav').hidden,true);assert.deepEqual(h.imgs().map(x=>x.src),['blob:fixture/01.jpg','blob:fixture/02.gif']);
  assert.equal(await h.key('ArrowLeft'),false);
});
test('slow previous navigation cannot overwrite a newer Eagle reload or queue',async()=>{
  const h=navigationHarness();await h.ready();let release;h.state.delay=id=>id==='DETAIL0'?new Promise(r=>{release=r}):Promise.resolve();
  const pending=h.get('browse-prev').click();await h.waitFor(()=>!!release,'slow previous read');
  assert.equal(h.get('browse-prev').disabled,true);assert.equal(h.get('browse-next').disabled,true);
  await h.key('ArrowRight'); // ignored while one navigation is in flight
  h.state.folders=[h.products[2]];h.state.items=[h.itemGroups[2][0]];
  await h.get('eagle-load').click();await h.waitFor(()=>h.position()==='3 / 3'&&!h.get('browse-nav').hidden,'new queue');
  release();await pending;assert.match(h.title(),new RegExp(h.pids[2]));assert.equal(h.position(),'3 / 3');
});
test('selected long image can anchor navigation from its industry folder, not a different category',async()=>{
  const h=navigationHarness();await h.ready();
  h.state.folders=[h.roots.get('CATEGORY')];h.state.items=[h.itemGroups[0][0]];
  await h.get('eagle-load').click();assert.equal(h.position(),'1 / 3');assert.match(h.title(),new RegExp(h.pids[0]));
  h.state.items=[h.itemGroups[3][0]];await h.get('eagle-load').click();
  assert.equal(h.get('browse-nav').hidden,true);assert.match(h.title(),new RegExp(h.pids[0]));assert.match(h.get('load-status').textContent,/不属于当前商品或类目/);
});


test('locate follows the last rendered product, not the starting selection, and preserves preview on return',async()=>{
  const h=navigationHarness();await h.ready();const locate=h.get('eagle-locate');
  assert.equal(h.get('locate-panel').hidden,false);assert.equal(locate.disabled,false);
  await h.get('browse-next').click();assert.equal(h.position(),'3 / 3');
  const old=h.title(),urls=h.imgs().map(x=>x.src),queries=h.state.queries.length;
  h.get('zoom-slider').value='145';await h.get('zoom-slider').fire('input');
  await locate.click();
  assert.deepEqual(h.state.opens,['PRODUCT2']);assert.equal(h.state.shows,1);
  assert.match(h.get('load-status').textContent,/已定位商品 1234567890125.*显示子文件夹内容/);
  assert.equal(h.title(),old);assert.deepEqual(h.imgs().map(x=>x.src),urls);
  assert.equal(h.position(),'3 / 3');assert.equal(h.get('zoom-value').textContent,'145%');
  assert.equal(h.state.queries.length,queries);
  // Reopening plugin once after locating the exact root keeps the current preview/queue.
  await h.state.rerun();assert.equal(h.title(),old);assert.equal(h.state.queries.length,queries);
  await h.get('browse-prev').click();await locate.click();
  assert.deepEqual(h.state.opens,['PRODUCT2','PRODUCT1']);assert.equal(h.imgs().length,2);
});
test('slice mode locates root rather than the detail child; local preview clears the target',async()=>{
  const h=navigationHarness({selection:'slice'});await h.ready();
  await h.get('eagle-locate').click();assert.deepEqual(h.state.opens,['PRODUCT1']);
  assert.equal(h.imgs().length,2);assert.match(h.title(),/详情预览/);
  const input=h.get('folder-input');input.files=[{name:'01.jpg',webkitRelativePath:'local/01.jpg'}];
  await input.fire('change');assert.equal(h.get('locate-panel').hidden,true);assert.equal(h.get('eagle-locate').disabled,true);
  await h.get('eagle-locate').click();assert.equal(h.state.opens.length,1);
});
test('locate works without a category queue and checks exact root/child ownership',async()=>{
  const h=navigationHarness({selection:'slice'});await h.ready();
  h.roots.get('ROOT').name='legacy root';await h.get('eagle-load').click();
  assert.equal(h.get('browse-nav').hidden,true);assert.equal(h.get('eagle-locate').disabled,false);
  await h.get('eagle-locate').click();assert.deepEqual(h.state.opens,['PRODUCT1']);
  h.details[1].parent='PRODUCT0';await h.get('eagle-locate').click();
  assert.deepEqual(h.state.opens,['PRODUCT1']);assert.match(h.get('load-status').textContent,/详情页目录归属已变更/);
  h.details[1].parent='PRODUCT1';h.products[1].parent='OTHER';
  await h.get('eagle-locate').click();assert.deepEqual(h.state.opens,['PRODUCT1']);assert.match(h.get('load-status').textContent,/商品目录已移动/);
});
test('directory absence, missing API, foreground failure and unconfirmed selection never produce false success',async()=>{
  const h=navigationHarness();await h.ready();const old=h.title();
  h.roots.delete('PRODUCT1');await h.get('eagle-locate').click();assert.equal(h.state.opens.length,0);assert.match(h.get('load-status').textContent,/已移动、改名或删除/);
  h.roots.set('PRODUCT1',h.products[1]);h.state.openFault=true;
  await h.get('eagle-locate').click();assert.equal(h.state.opens.length,1);assert.equal(h.state.shows,0);assert.match(h.get('load-status').textContent,/定位未完成.*open fault/);
  h.state.openFault=false;h.state.folders=[h.products[0]];h.state.confirmSelection=false;
  await h.get('eagle-locate').click();assert.equal(h.state.opens.length,2);assert.match(h.get('load-status').textContent,/已发送目录定位，但未确认/);
  h.state.confirmSelection=true;h.state.showFault=true;
  await h.get('eagle-locate').click();assert.equal(h.state.opens.length,3);assert.match(h.get('load-status').textContent,/已定位商品.*主窗口唤起失败/);
  h.state.showFault=false;h.state.showResult=false;await h.get('eagle-locate').click();
  assert.match(h.get('load-status').textContent,/已定位商品.*请切换至 Eagle 主窗口/);assert.equal(h.title(),old);
  const no=navigationHarness({locationAPI:false});await no.ready();assert.equal(no.get('eagle-locate').disabled,true);await no.get('eagle-locate').click();assert.equal(no.state.opens.length,0);
  const partial=navigationHarness({showAPI:false});await partial.ready();await partial.get('eagle-locate').click();
  assert.deepEqual(partial.state.opens,['PRODUCT1']);assert.equal(partial.state.shows,0);assert.match(partial.get('load-status').textContent,/请切换至 Eagle 主窗口/);
});
test('pending navigation disables locator and failed navigation preserves the previous valid target',async()=>{
  const h=navigationHarness();await h.ready();let release;h.state.delay=id=>id==='DETAIL0'?new Promise(r=>{release=r}):Promise.resolve();
  const nav=h.get('browse-prev').click();await h.waitFor(()=>!!release,'navigation started');
  assert.equal(h.get('eagle-locate').disabled,true);await h.get('eagle-locate').click();assert.equal(h.state.opens.length,0);
  release();await nav;assert.equal(h.get('eagle-locate').disabled,false);
  h.state.failFolder='DETAIL1';await h.get('browse-next').click();await h.get('eagle-locate').click();assert.deepEqual(h.state.opens,['PRODUCT0']);
});
test('location locks out overlapping navigation/reload and repeated clicks while keeping old preview',async()=>{
  const h=navigationHarness();await h.ready();let release;h.state.openDelay=()=>new Promise(r=>{release=r});
  const pending=h.get('eagle-locate').click();await h.waitFor(()=>!!release,'location started');
  for(const id of ['browse-prev','browse-next','eagle-locate','eagle-load'])assert.equal(h.get(id).disabled,true);
  await h.key('ArrowRight');await h.get('eagle-locate').click();await h.state.rerun();
  assert.deepEqual(h.state.opens,['PRODUCT1']);assert.equal(h.state.queries.length,1);assert.equal(h.position(),'2 / 3');
  release();await pending;assert.equal(h.get('eagle-locate').disabled,false);assert.equal(h.get('browse-next').disabled,false);
  await h.get('browse-next').click();assert.equal(h.position(),'3 / 3');
});
test('library switch aborts stale location before open and invalidates preview identity immediately',async()=>{
  const h=navigationHarness();await h.ready();let release;h.state.folderDelay=id=>id==='PRODUCT1'?new Promise(r=>{release=r}):Promise.resolve();
  const pending=h.get('eagle-locate').click();await h.waitFor(()=>!!release,'folder revalidation');
  h.state.libraryPath='other-library';h.state.libraryChanged();
  assert.equal(h.get('locate-panel').hidden,true);assert.equal(h.get('browse-nav').hidden,true);
  release();await pending;assert.equal(h.state.opens.length,0);assert.equal(h.state.shows,0);
  assert.match(h.get('load-status').textContent,/素材库已切换/);
});
test('failed reload cannot locate an earlier retained preview and new selection overrides return preservation',async()=>{
  const h=navigationHarness();await h.ready();await h.get('eagle-locate').click();
  h.state.folders=[h.products[2]];h.state.items=[h.itemGroups[2][0]];
  await h.state.rerun();assert.equal(h.position(),'3 / 3');await h.get('eagle-locate').click();
  assert.deepEqual(h.state.opens,['PRODUCT1','PRODUCT2']);
  h.state.failFolder='DETAIL2';await h.get('eagle-load').click();
  assert.equal(h.get('locate-panel').hidden,true);await h.get('eagle-locate').click();assert.equal(h.state.opens.length,2);
});


test('dropping a different Eagle long image restores navigation and locator without using stale host selection',async()=>{
  const h=navigationHarness({dropPaths:true});await h.ready();
  h.get('zoom-slider').value='145';await h.get('zoom-slider').fire('input');
  const item=h.itemGroups[0][0];
  await h.drop([h.fileFor(item)]);
  assert.equal(h.position(),'1 / 3');assert.match(h.title(),new RegExp(h.pids[0]+' .*详情预览'));
  assert.equal(h.imgs()[0].src,h.sliceGroups[0][0].fileURL);assert.equal(h.get('locate-panel').hidden,false);
  assert.equal(h.get('browse-prev').disabled,true);assert.equal(h.get('browse-next').disabled,false);
  assert.equal(h.get('zoom-value').textContent,'145%');assert.deepEqual(h.state.itemReads,[item.id]);
  assert.deepEqual(h.state.queries,['DETAIL1','PRODUCT0','DETAIL0']);
  await h.get('eagle-locate').click();assert.deepEqual(h.state.opens,['PRODUCT0']);
  await h.key('ArrowRight');await h.waitFor(()=>h.position()==='2 / 3','drop keyboard next');
  assert.match(h.title(),new RegExp(h.pids[1]));
});
test('dropping one part falls back to the complete selected width family when slices are absent; another category rebuilds scope',async()=>{
  const h=navigationHarness({dropPaths:true,sliceMissing:[1]});await h.ready();
  await h.drop([h.fileFor(h.itemGroups[1][1])]);
  assert.equal(h.position(),'2 / 3');assert.deepEqual(h.imgs().map(x=>x.src),[h.itemGroups[1][2].fileURL,h.itemGroups[1][1].fileURL]);
  await h.drop([h.fileFor(h.itemGroups[3][0])]);
  assert.equal(h.position(),'1 / 1');assert.match(h.get('browse-scope').textContent,/其他类目/);
  assert.equal(h.get('browse-prev').disabled,true);assert.equal(h.get('browse-next').disabled,true);
  await h.get('eagle-locate').click();assert.deepEqual(h.state.opens,['PRODUCT3']);
});
test('modern Electron path API works without File.path; path provider disagreement fails closed',async()=>{
  const h=navigationHarness({dropPaths:true,modernPaths:true});await h.ready();
  const item=h.itemGroups[2][0],file=h.fileFor(item);
  await h.drop([{name:file.name,size:file.size,modernPath:file.path}]);
  assert.equal(h.position(),'3 / 3');assert.equal(h.get('locate-panel').hidden,false);
  const calls=h.state.itemReads.length;
  await h.drop([{...file,modernPath:'C:\\external\\'+file.name}]);
  assert.equal(h.state.itemReads.length,calls);assert.equal(h.get('browse-nav').hidden,true);
  assert.equal(h.get('locate-panel').hidden,true);assert.match(h.get('load-status').textContent,/离线预览/);
});
test('external same-name, temp copy, thumbnail, other library and absent path never bind an Eagle product',async()=>{
  const h=navigationHarness({dropPaths:true});await h.ready();const f=h.fileFor(h.itemGroups[0][0]);
  for(const path of ['C:\\Users\\Demo\\'+f.name,'C:\\Temp\\'+f.name,f.path.replace(f.name,'thumbnail.jpg'),f.path.replace('eagle.library','different.library'),undefined]){
    await h.drop([{...f,path}]);assert.equal(h.get('browse-nav').hidden,true);assert.equal(h.get('locate-panel').hidden,true);
    assert.match(h.imgs()[0].src,/^blob:/);
  }
  assert.equal(h.state.itemReads.length,0);assert.deepEqual(h.state.queries,['DETAIL1']);
});
test('stale or wrong original path, deleted item and size mismatch are rejected after bounded direct lookup',async()=>{
  const h=navigationHarness({dropPaths:true});await h.ready();const item=h.itemGroups[0][0],file=h.fileFor(item),original=item.filePath;
  item.filePath=original.replace('D:\\Fixture','C:\\elsewhere');
  await h.drop([file]);assert.match(h.get('load-status').textContent,/身份校验未通过/);
  item.filePath=original;item.isDeleted=true;await h.drop([file]);assert.equal(h.get('browse-nav').hidden,true);
  item.isDeleted=false;await h.drop([{...file,size:999}]);assert.equal(h.get('locate-panel').hidden,true);
  assert.deepEqual(h.state.queries,['DETAIL1']);assert.equal(h.state.itemReads.length,3);
});
test('multi-file drops are all-or-nothing, matching one width family only',async()=>{
  const h=navigationHarness({dropPaths:true});await h.ready();
  await h.drop([h.fileFor(h.itemGroups[1][1]),h.fileFor(h.itemGroups[1][2])]);
  assert.equal(h.imgs().length,2);assert.equal(h.position(),'2 / 3');
  for(const files of [[h.fileFor(h.itemGroups[0][0]),h.fileFor(h.itemGroups[2][0])],
    [h.fileFor(h.itemGroups[1][0]),h.fileFor(h.itemGroups[1][1])],
    [h.fileFor(h.itemGroups[0][0]),{name:'outside.jpg',path:'C:\\outside.jpg'}],
    [h.fileFor(h.itemGroups[0][0]),h.fileFor(h.itemGroups[0][0])]]){
    await h.drop(files);assert.equal(h.get('browse-nav').hidden,true);assert.equal(h.get('locate-panel').hidden,true);
    assert.equal(h.imgs().length,2);
  }
});
test('dropped detail uses V1 mapping, including shared old name; ambiguous membership falls back',async()=>{
  const h=navigationHarness({dropPaths:true});await h.ready();const item=h.sliceGroups[1][0];
  item.name='Tmall-'+h.pids[0]+'-detail-007';
  item.filePath=item.filePath.replace(/[^\\]+$/,item.name+'.'+item.ext);
  item.fileURL='file:///'+item.filePath.replace(/\\/g,'/');
  const f=h.fileFor(item);await h.drop([f]);
  assert.equal(h.position(),'2 / 3');assert.equal(h.imgs().length,2);assert.equal(h.imgs()[0].src,h.imgs()[1].src);
  assert.match(h.title(),/详情预览/);
  item.folders.push(h.details[0].id);
  await h.drop([f]);assert.match(h.get('load-status').textContent,/归属不存在或不唯一/);
  assert.equal(h.get('browse-nav').hidden,true);
});
test('drop rechecks target membership and rendered family, rejecting missing or changed query result',async()=>{
  const h=navigationHarness({dropPaths:true});await h.ready();
  const item=h.itemGroups[0][0],f=h.fileFor(item);
  const get=h.api.item.get;h.api.item.get=async opts=>opts.folders?.[0]==='PRODUCT0'?[]:get(opts);
  await h.drop([f]);assert.equal(h.get('browse-nav').hidden,true);assert.match(h.get('load-status').textContent,/离线预览/);
});
test('newer drop and library switch prevent stale asynchronous drop from restoring old controls',async()=>{
  const h=navigationHarness({dropPaths:true});await h.ready();let release;
  h.state.itemDelay=id=>id===h.itemGroups[0][0].id?new Promise(r=>{release=r}):Promise.resolve();
  const pending=h.drop([h.fileFor(h.itemGroups[0][0])]);await h.waitFor(()=>!!release,'first drop read started');
  assert.equal(h.get('locate-panel').hidden,true);
  await h.drop([h.fileFor(h.itemGroups[2][0])]);assert.equal(h.position(),'3 / 3');
  release();await pending;assert.equal(h.position(),'3 / 3');assert.match(h.title(),new RegExp(h.pids[2]));
  release=null;const stale=h.drop([h.fileFor(h.itemGroups[0][0])]);await h.waitFor(()=>!!release,'second read started');
  h.state.libraryPath='D:\\Other.library';h.state.libraryChanged();release();await stale;
  assert.equal(h.get('browse-nav').hidden,true);assert.equal(h.get('locate-panel').hidden,true);assert.match(h.get('load-status').textContent,/素材库已切换/);
});
test('directory drop still reads only direct children, with no Eagle lookup',async()=>{
  const h=navigationHarness({dropPaths:true});await h.ready();
  let once=false;const f={name:'direct.jpg'},dir={isDirectory:true,name:'local',createReader(){return {readEntries(ok){if(once)ok([]);else{once=true;ok([{isFile:true,file(cb){cb(f)}},{isDirectory:true}])}}}}};
  await h.drop([],[{kind:'file',webkitGetAsEntry:()=>dir}]);
  assert.equal(h.imgs().length,1);assert.match(h.imgs()[0].src,/direct.jpg$/);
  assert.equal(h.get('browse-nav').hidden,true);assert.equal(h.state.itemReads.length,0);
});

const localNames=h=>h.imgs().map(img=>img.alt.replace(/^详情图 \d+：/,''));
async function changeOrder(h,mode){const input=h.get('order-mode');input.value=mode;await input.fire('change');}
test('local natural, first/last digit, reverse and manual ordering never alter source names or Eagle ordering',async()=>{
  const h=navigationHarness();await h.ready();
  const files=['Z_01_9.gif','A_10_2.jpg','M_02_10.png','N_02_2.webp','unlabeled.bmp'].map(name=>({name}));
  await h.drop(files);assert.equal(h.get('local-sort').hidden,false);
  assert.deepEqual(localNames(h),['A_10_2.jpg','M_02_10.png','N_02_2.webp','unlabeled.bmp','Z_01_9.gif']);
  const imageNodes=h.imgs();
  await changeOrder(h,'first');
  assert.deepEqual(localNames(h),['Z_01_9.gif','M_02_10.png','N_02_2.webp','A_10_2.jpg','unlabeled.bmp']);
  assert.match(h.get('order-hint').textContent,/无数字.*重复/);
  await changeOrder(h,'last');
  assert.deepEqual(localNames(h),['A_10_2.jpg','N_02_2.webp','Z_01_9.gif','M_02_10.png','unlabeled.bmp']);
  assert.ok(h.imgs().every(img=>imageNodes.includes(img)),'reordering reuses image elements');
  await h.get('order-list').children[1].children[2].click();
  assert.equal(h.get('order-mode').value,'manual');
  assert.equal(localNames(h)[0],'N_02_2.webp');
  const list=h.get('order-list').children;
  const data={types:[],setData(k,v){this.types.push(k);this[k]=v},getData(k){return this[k]}};
  await list[0].fire('dragstart',{dataTransfer:data});
  await list[3].fire('drop',{dataTransfer:data,preventDefault(){},stopPropagation(){}});
  assert.equal(localNames(h)[3],'N_02_2.webp');
  await changeOrder(h,'reverse');
  assert.deepEqual(localNames(h),['Z_01_9.gif','unlabeled.bmp','N_02_2.webp','M_02_10.png','A_10_2.jpg']);
  await h.get('eagle-load').click();await h.ready();
  assert.equal(h.get('local-sort').hidden,true);
  assert.equal(h.imgs().length,2);
  assert.deepEqual(files.map(x=>x.name),['Z_01_9.gif','A_10_2.jpg','M_02_10.png','N_02_2.webp','unlabeled.bmp']);
});
test('standalone directory handle fallback reads only direct children and requests handle synchronously',async()=>{
  const h=navigationHarness({standalone:true});assert.equal(h.get('local-path-panel').hidden,true);
  const f={name:'10.gif'},g={name:'2.jpg'};
  let called=0;
  const handle={kind:'directory',name:'授权目录',async *values(){
    yield {kind:'file',getFile:async()=>f};
    yield {kind:'directory',name:'nested',values(){throw Error('recursive scan')}};
    yield {kind:'file',getFile:async()=>g};
  }};
  const dropped=h.drop([],[{kind:'file',webkitGetAsEntry:()=>null,getAsFileSystemHandle(){called++;return Promise.resolve(handle)}}]);
  assert.equal(called,1);await dropped;
  assert.deepEqual(localNames(h),['2.jpg','10.gif']);assert.match(h.title(),/授权目录/);
});
test('directory entry failure can fall back to handle; empty or failed drops retain previous preview with feedback',async()=>{
  const h=navigationHarness({standalone:true});await h.drop([{name:'prior.gif'}]);
  const dir={isDirectory:true,name:'broken',createReader(){return {readEntries(ok,fail){fail(Error('denied'))}}}};
  const handle={kind:'directory',name:'fallback',async *values(){yield {kind:'file',getFile:async()=>({name:'ok.png'})}}};
  await h.drop([],[{kind:'file',webkitGetAsEntry:()=>dir,getAsFileSystemHandle:async()=>handle}]);
  assert.deepEqual(localNames(h),['ok.png']);
  await h.drop([],[{kind:'file',webkitGetAsEntry:()=>dir}]);assert.match(h.get('load-status').textContent,/拖入未完成.*保留当前画面/);
  await h.drop([{name:'readme.txt'}]);assert.match(h.get('load-status').textContent,/没有发现.*保留当前画面/);
  assert.deepEqual(localNames(h),['ok.png']);
});
test('mixed directories or directory with loose files is rejected instead of silently dropping content',async()=>{
  const h=navigationHarness({standalone:true});await h.drop([{name:'prior.gif'}]);
  const dir={isDirectory:true,name:'dir',createReader(){throw Error('must not enumerate')}};
  await h.drop([],[{kind:'file',webkitGetAsEntry:()=>dir},{kind:'file',webkitGetAsEntry:()=>dir}]);
  assert.match(h.get('load-status').textContent,/一次拖入一个文件夹/);assert.deepEqual(localNames(h),['prior.gif']);
});
test('native Windows path and Explorer path-only drop enumerate direct real files, handle quotes, Unicode and special characters', {skip:process.platform!=='win32'},async()=>{
  const dir=mkdtempSync(join(tmpdir(),'Ecom 切片 ')),sub=join(dir,'nested');
  const names=['Z_01_9.gif','A_10_2.jpg','M_02_10 #中文.png','readme.txt'];
  const bodies=['GIF89a','jpegfixture','pngfixture','text'];
  mkdirSync(sub);writeFileSync(join(sub,'nested.png'),'nested');
  names.forEach((name,i)=>writeFileSync(join(dir,name),bodies[i]));
  try{
    const h=navigationHarness({nativeFs:true});await h.ready();assert.equal(h.get('local-path-panel').hidden,false);
    h.get('local-path').value='"'+dir+'"';await h.get('local-path-load').click();
    assert.deepEqual(localNames(h),['A_10_2.jpg','M_02_10 #中文.png','Z_01_9.gif']);
    assert.equal(h.get('local-path').value,dir);
    assert.equal(fileURLToPath(h.imgs()[1].src),join(dir,names[2]));
    assert.match(h.get('load-status').textContent,/跳过 2 项/);
    h.get('local-path').value='relative\\nope';await h.get('local-path-load').click();
    assert.match(h.get('load-status').textContent,/绝对文件夹路径.*保留当前画面/);
    h.get('local-path').value=join(dir,'missing');await h.get('local-path-load').click();
    assert.match(h.get('load-status').textContent,/文件夹读取失败.*保留当前画面/);
    await h.drop([{name:'folder',path:dir}]);assert.equal(h.get('local-path').value,dir);assert.equal(h.imgs().length,3);
    await h.drop([{name:'folder',modernPath:dir}]);assert.equal(h.imgs().length,3);
    h.api.dialog={showOpenDialog:async options=>{assert.deepEqual(Array.from(options.properties),['openDirectory']);return {canceled:false,filePaths:[dir]}}};
    await h.get('test-folder-button').click();assert.equal(h.imgs().length,3);
    h.api.dialog.showOpenDialog=async()=>({canceled:true,filePaths:[]});
    await h.get('test-folder-button').click();assert.equal(h.imgs().length,3);
    names.forEach((name,i)=>assert.equal(readFileSync(join(dir,name),'utf8'),bodies[i]));
    assert.equal(readFileSync(join(sub,'nested.png'),'utf8'),'nested');
  }finally{
    for(const name of names)unlinkSync(join(dir,name));
    unlinkSync(join(sub,'nested.png'));rmdirSync(sub);rmdirSync(dir);
  }
});
test('newer local folder request beats delayed native result; library switch does not erase local preview',async()=>{
  let release;
  const fakeFs={readdir:()=>new Promise(r=>{release=r}),stat:async()=>({isDirectory:()=>false})};
  const h=navigationHarness({nativeFs:true,fsOverride:fakeFs});await h.ready();
  h.get('local-path').value='C:\\Slow';const pending=h.get('local-path-load').click();
  await h.waitFor(()=>!!release,'native readdir started');
  await h.drop([{name:'new.jpg'}]);
  release([{isFile:()=>true,name:'old.jpg'}]);await pending;
  assert.deepEqual(localNames(h),['new.jpg']);
  h.state.libraryPath='D:\\Another.library';h.state.libraryChanged();
  assert.deepEqual(localNames(h),['new.jpg']);assert.equal(h.get('local-sort').hidden,false);
});
