import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync,mkdirSync,mkdtempSync,copyFileSync,rmSync} from 'node:fs';
import {join,resolve,dirname} from 'node:path';
import {tmpdir} from 'node:os';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {Script} from 'node:vm';
const root=resolve(dirname(fileURLToPath(import.meta.url)),'..');
test('source html3 and packaged Eagle window plugin have the same page and parseable JavaScript',()=>{
  const html=readFileSync(join(root,'html3.html'),'utf8');
  const packaged=readFileSync(join(root,'eagle-plugin','index.html'),'utf8');
  assert.equal(html,packaged);
  assert.match(html,/id="eagle-load"/);
  assert.match(html,/function chooseEagleDetailItems\(/);
  assert.match(html,/fileURL/);
  const script=html.match(/<script>([\s\S]*?)<\/script>/);
  assert.ok(script);
  assert.doesNotThrow(()=>new Script(script[1],{filename:'html3-inline.js'}));
});
test('manifest is valid for a resizable standalone Eagle window',()=>{
  const m=JSON.parse(readFileSync(join(root,'eagle-plugin','manifest.json'),'utf8'));
  assert.equal(m.main.url,'index.html');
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
    copyFileSync(join(root,'html3.html'),join(isolated,'html3.html'));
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
