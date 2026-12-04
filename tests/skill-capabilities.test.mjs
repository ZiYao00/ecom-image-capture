import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync,existsSync} from 'node:fs';
import {join,dirname,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {spawnSync} from 'node:child_process';
const root=resolve(dirname(fileURLToPath(import.meta.url)),'..');
const skill=join(root,'.agents','skills','ecom-image-capture');
const index=JSON.parse(readFileSync(join(skill,'references','capabilities.json'),'utf8'));
const source=readFileSync(join(root,'scripts','ecom.mjs'),'utf8');
const commands=new Map(index.commands.map(x=>[x.command,x]));
const domainSet=new Set(index.domains);
const run=(args)=>spawnSync(process.execPath,[join(root,'scripts','ecom.mjs'),...args],{cwd:root,encoding:'utf8',timeout:15000,windowsHide:true});
test('Skill registry covers every actual CLI dispatcher case and no stale commands',()=>{
 const dispatch=source.slice(source.indexOf('switch(command){'));
 assert.ok(dispatch.length>1000);
 const actual=[...dispatch.matchAll(/\bcase\s+'([a-z0-9-]+)'\s*:/g)].map(m=>m[1]);
 assert.ok(actual.length>=30);
 assert.equal(new Set(actual).size,actual.length);
 assert.equal(commands.size,index.commands.length);
 assert.deepEqual([...commands.keys()].sort(),actual.sort());
});
test('Skill registry entries are complete and link live authoritative documents',()=>{
 assert.equal(index.schemaVersion,1);
 assert.equal(domainSet.size,6);
 const ids=new Set();
 for(const x of [...index.commands,...index.additional]){
   const id=x.command||x.id;
   assert.ok(id&&!ids.has(id),id);ids.add(id);
   assert.ok(domainSet.has(x.domain),id);
   assert.ok(Object.hasOwn(index.platforms,x.platform),id);
   for(const k of ['intent','input','entry','permissions','documentation'])assert.ok(typeof x[k]==='string'&&x[k].trim(),id+' '+k);
   assert.ok(x.documentation.startsWith('docs/')&&existsSync(join(root,x.documentation)),id);
   if(x.script)assert.ok(existsSync(join(root,x.script)),id);
 }
 for(const d of index.domains)assert.ok(index.commands.some(x=>x.domain===d));
 const skillText=readFileSync(join(skill,'SKILL.md'),'utf8');
 for(const f of ['references/capabilities.json','references/operation-guide.md']){assert.ok(skillText.includes(f));assert.ok(existsSync(join(skill,f)))}
 assert.match(skillText,/name: ecom-image-capture/);
});
test('legacy aliases, guarded recovery and privileged maintenance are not routine automatic actions',()=>{
 for(const c of ['capture-v3','resume-detached-v3'])assert.equal(commands.get(c).status,'alias');
 for(const c of ['v3-resume','v3-resume-partial','v3-prefetch'])assert.equal(commands.get(c).status,'internal');
 for(const c of ['source-closeout','industry-folders','migrate-eagle','v3-index','setup','ocr-install'])assert.equal(commands.get(c).status,'maintenance');
 for(const c of ['recover','verify-live','map-eagle','reconcile-reused'])assert.equal(commands.get(c).status,'guarded');
 assert.ok(index.retired.some(x=>x.name==='--isolate-prior'));
});
test('platform registration agrees with direct-capture URL gate; unsupported URLs stop before browser/Eagle',()=>{
 assert.match(source,/url\.hostname!=='detail\.tmall\.com'/);
 assert.match(source,/url\.pathname!=='\/item\.htm'/);
 assert.match(index.platforms['tmall-url'].verifiedRoute,/detail\.tmall\.com\/item\.htm/);
 assert.match(index.platforms['tmall-url'].jd,/Not accepted/);
 for(const command of ['capture','scan']){
   for(const url of ['https://item.taobao.com/item.htm?id=123456789012','https://item.jd.com/123456789012.html']){
     const r=run([command,url]);
     assert.equal(r.status,2,r.stderr||r.stdout);
     assert.equal(JSON.parse(r.stdout).status,'invalid_url');
   }
 }
 assert.equal(commands.get('share').platform,'local-or-eagle');
 assert.equal(index.additional.find(x=>x.id==='local-stitch').platform,'local-or-eagle');
});
test('actual CLI help and registry are consistent for all commands',()=>{
 const r=run(['help']);assert.equal(r.status,0,r.stderr);
 const h=JSON.parse(r.stdout);
 assert.equal(h.status,'help');
 const help=h.usage.join('\n');
 for(const c of commands.keys()){
   if(c==='help')continue;
   assert.ok(new RegExp('(?:^ecom |\\|\\s*|\\|)'+c.replaceAll('-','\\-')+'(?=\\s|\\||$)','m').test(help),'Help missing '+c);
 }
});
