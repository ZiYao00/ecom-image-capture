import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,writeFileSync,mkdirSync,readFileSync,readdirSync,unlinkSync,rmdirSync,existsSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createHash} from 'node:crypto';
import {orderLocal,localRows,dimensions,inspectRows,renderHtml,buildZip,verifyArchive,resolveDetailFolder,resolveSelectedDetail,folderSequence,parseArgs} from '../scripts/share-preview.mjs';
const gif=Buffer.from('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7','base64');
const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jR9sAAAAASUVORK5CYII=','base64');
function fixture(t){
 const dir=mkdtempSync(join(tmpdir(),'ecom-share-test-')), files=[],folders=[];
 t.after(()=>{for(const p of files.reverse())if(existsSync(p))unlinkSync(p);for(const p of folders.reverse())if(existsSync(p))rmdirSync(p);rmdirSync(dir)});
 return {dir,file(name,bytes=gif){const p=join(dir,name);files.push(p);writeFileSync(p,bytes);return p},sub(name){const p=join(dir,name);mkdirSync(p);folders.push(p);return p},track(p){files.push(p);return p}};
}
const rows=(...names)=>names.map(name=>({name,path:name}));
test('numeric slices honor first slice number, not suffix numbers',()=>{
 assert.deepEqual(orderLocal(rows('详情_03.gif','详情_01.gif','详情_02-3档.gif')).map(r=>r.name),['详情_01.gif','详情_02-3档.gif','详情_03.gif']);
 assert.deepEqual(orderLocal(rows('02.gif','01.png')).map(r=>r.name),['01.png','02.gif']);
});
test('mixed versions, duplicate or missing numbers fail closed',()=>{
 for(const names of [['V5a_01.gif','V5b_02.gif'],['V5a_01.gif','V5a_01.jpg'],['01.gif','03.gif']])assert.throws(()=>orderLocal(rows(...names)));
 assert.throws(()=>orderLocal(rows('hero.gif','intro.gif')),/numeric/);
 assert.equal(orderLocal(rows('hero.gif','intro.gif'),{nameOrder:true}).length,2);
});
test('single images subdirectory resolves; simultaneous sources fail',t=>{
 const f=fixture(t),d=f.sub('images');f.file('images/01.gif');f.file('images/02.png',png);
 assert.equal(localRows(f.dir).rows.length,2);
 f.file('01.gif');assert.throws(()=>localRows(f.dir),/Several image directories/);
});
test('header dimensions and extension agreement',()=>{
 assert.deepEqual(dimensions(gif,'.gif'),{width:1,height:1});
 assert.deepEqual(dimensions(png,'.png'),{width:1,height:1});
 assert.throws(()=>dimensions(gif,'.png'),/mismatched/);
 assert.throws(()=>dimensions(Buffer.from('fake'),'.gif'));
});
test('HTML uses local ASCII paths, dimensions and lazy loading, escapes title',()=>{
 const list=Array.from({length:5},(_,i)=>({entry:'images/000'+(i+1)+'.gif',width:750,height:100}));
 const html=renderHtml(list,'A<&"');
 assert.match(html,/A&lt;&amp;&quot;/);
 assert.equal((html.match(/loading="eager"/g)||[]).length,3);
 assert.equal((html.match(/loading="lazy"/g)||[]).length,2);
 assert.doesNotMatch(html,/https?:\/\//);
 assert.match(html,/width="750" height="100"/);
});
test('archive has exact original bytes and one HTML at root',t=>{
 const f=fixture(t);f.file('01.gif');f.file('02.png',png);
 const list=inspectRows(localRows(f.dir).rows),out=f.track(join(f.dir,'result.zip'));f.track(out+'.part');
 const result=buildZip(out,list,'test');assert.equal(result.entries,3);assert.equal(result.sha256Verified,true);
 const zip=readFileSync(out);let p=0;const entries=[];
 while(zip.readUInt32LE(p)===0x04034b50){
   const size=zip.readUInt32LE(p+18),len=zip.readUInt16LE(p+26),name=zip.toString('ascii',p+30,p+30+len),start=p+30+len;
   entries.push([name,zip.subarray(start,start+size)]);p=start+size;
 }
 assert.deepEqual(entries.map(e=>e[0]),['index.html','images/0001.gif','images/0002.png']);
 assert.deepEqual(entries[1][1],gif);assert.deepEqual(entries[2][1],png);
 assert.equal(existsSync(out+'.part'),false);
 assert.throws(()=>buildZip(out,list,'test'),/already exists/);
});
test('Eagle pack can defer publication until library re-confirmation',t=>{
 const f=fixture(t);f.file('01.gif');const out=f.track(join(f.dir,'pending.zip'));f.track(out+'.part');
 const pack=buildZip(out,inspectRows(localRows(f.dir).rows),'test',{deferPublish:true});
 assert.equal(pack.path,out+'.part');assert.equal(pack.sha256Verified,true);assert.equal(existsSync(out),false);
});
test('source mismatch does not publish finished ZIP',t=>{
 const f=fixture(t);f.file('01.gif');const list=inspectRows(localRows(f.dir).rows);
 list[0].sha256='0'.repeat(64);const out=f.track(join(f.dir,'bad.zip'));f.track(out+'.part');
 assert.throws(()=>buildZip(out,list,'test'),/SHA-256 mismatch/);assert.equal(existsSync(out),false);
});
test('Eagle folder resolution rejects ambiguous or non-detail folders',()=>{
 const d={id:'detail-001',name:'详情页'},p={id:'product-001',name:'12345678',children:[d]};
 assert.deepEqual(resolveDetailFolder([p],p.id),{folder:d,title:p.name});
 assert.deepEqual(resolveDetailFolder([p],d.id),{folder:d,title:p.name});
 assert.throws(()=>resolveDetailFolder([p,{...p}],p.id),/ambiguous/);
 assert.throws(()=>resolveDetailFolder([{id:'a',name:'主图'}],'a'));
});
test('Eagle map preserves reused logical slots and rejects missing membership',()=>{
 const id='detail-001',a={id:'image-001',name:'old',ext:'gif',folders:[id]},b={id:'image-002',name:'new',ext:'jpg',folders:[id]};
 const map={v:1,pid:'12345678',c:'detail',items:[[1,a.id],[2,b.id],[3,a.id]]};
 const folder={id,description:'[ECOM-PRODUCT-MAP-V1]\n'+JSON.stringify(map)+'\n[/ECOM-PRODUCT-MAP-V1]'};
 assert.deepEqual(folderSequence([a,b],folder,map.pid),[a,b,a]);
 assert.throws(()=>folderSequence([a],folder,map.pid),/Incomplete/);
 assert.throws(()=>folderSequence([a,{...b,folders:[]}],folder,map.pid),/membership/);
});
test('Eagle live selection resolves one detail folder and fails closed on ambiguity',()=>{
 const d={id:'detail-001',name:'详情页'},p={id:'product-001',name:'12345678',children:[d]};
 const d2={id:'detail-002',name:'详情页'},p2={id:'product-002',name:'87654321',children:[d2]};
 const tree=[p,p2],shared={id:'image-001',folders:[d.id,d2.id]},unique={id:'image-002',folders:[d.id]};
 assert.equal(resolveSelectedDetail(tree,[p],[]).folder.id,d.id);
 assert.equal(resolveSelectedDetail(tree,[],[unique]).folder.id,d.id);
 assert.equal(resolveSelectedDetail(tree,[d],[shared]).folder.id,d.id);
 assert.equal(resolveSelectedDetail(tree,[],[shared,unique]).folder.id,d.id);
 assert.throws(()=>resolveSelectedDetail(tree,[],[]),/No Eagle/);
 assert.throws(()=>resolveSelectedDetail(tree,[],[shared]),/unambiguous/);
 assert.throws(()=>resolveSelectedDetail(tree,[d,d2],[]),/Several/);
 assert.throws(()=>resolveSelectedDetail(tree,[d2],[unique]),/conflict/);
});
test('CLI source and ID validation',()=>{
 assert.equal(parseArgs(['--dir','D:\\x','--check']).check,true);
 assert.equal(parseArgs(['--product','12345678']).mode,'--product');
 assert.equal(parseArgs(['--eagle-selected','--check']).mode,'--eagle-selected');
 for(const a of [['--product','../x'],['--eagle-folder','../x'],['--dir','D:\\x','--upload'],['--eagle-selected','invalid']])assert.throws(()=>parseArgs(a));
});
