import test from 'node:test';
import assert from 'node:assert/strict';
import {existsSync,readFileSync} from 'node:fs';
import {dirname,join,relative,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {spawnSync} from 'node:child_process';
import {publicFiles} from '../scripts/public-files.mjs';

const root=resolve(dirname(fileURLToPath(import.meta.url)),'..');
const read=(file)=>readFileSync(join(root,file),'utf8');
const portable=(file)=>file.replaceAll('\\','/');
const publicSet=new Set(publicFiles(root));

test('published Markdown relative links resolve inside the public source package',()=>{
 const errors=[];
 let checked=0;
 for(const doc of publicSet){
   if(!doc.endsWith('.md'))continue;
   // Exclude fenced code, where Markdown link examples are not navigation.
   const body=read(doc).replace(/^\s*([^\S\r\n]*)(?:\x60{3,}|~{3,})[^\r\n]*\r?\n[\s\S]*?^\s*(?:\x60{3,}|~{3,})[^\r\n]*(?:\r?\n|$)/gm,'');
   for(const match of body.matchAll(/\[[^\]\r\n]+\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g)){
     const destination=match[1];
     if(destination.startsWith('#')||/^[A-Za-z][A-Za-z0-9+.-]*:/.test(destination)||destination.startsWith('//'))continue;
     const target=portable(relative(root,resolve(root,dirname(doc),decodeURIComponent(destination.split('#')[0]))));
     checked++;
     if(!publicSet.has(target)||!existsSync(join(root,target)))errors.push(doc+' -> '+destination);
   }
 }
 assert.ok(checked>=20,'expected actual public documentation navigation');
 assert.deepEqual(errors,[]);
});

test('documented default config matches the shipped template exactly',()=>{
 const m=read('config/README.md').match(/\x60{3}json\s+([\s\S]*?)\x60{3}/);
 assert.ok(m,'missing documented JSON template');
 const config=JSON.parse(read('config/local.example.json'));
 assert.deepEqual(JSON.parse(m[1]),config);
 assert.equal(config.chromeMode,'project');
 assert.equal(config.chromeProfileDir,'auto');
 assert.equal(config.storageMode,'copy');
 assert.equal(config.browserResponseFallback,false);
 assert.notEqual(config.v3Experimental,true);
});

test('public entry points and CLI help describe the current browser and industry behavior',()=>{
 for(const doc of ['README.md','README.en.md','docs/INSTALL-WINDOWS.md','docs/USER-GUIDE.md','config/README.md']){
   const body=read(doc);
   assert.match(body,/%LOCALAPPDATA%\\EcomImageCapture\\chrome-profile/);
 }
 for(const doc of ['README.md','README.en.md','docs/INSTALL-WINDOWS.md']){
   assert.ok(read(doc).includes('node scripts/ecom.mjs setup'));
   assert.ok(read(doc).includes('docs/USER-GUIDE.md')||read(doc).includes('(USER-GUIDE.md)'));
 }
 const r=spawnSync(process.execPath,[join(root,'scripts','ecom.mjs'),'help'],{cwd:root,encoding:'utf8',timeout:15000,windowsHide:true});
 assert.equal(r.status,0,r.stderr);
 const {usage}=JSON.parse(r.stdout);
 const sync=usage.find(line=>line.startsWith('ecom industry --sync-eagle'));
 assert.match(sync,/no smart-folder creation/);
 assert.doesNotMatch(sync,/materialize tags and native smart-folder views/);
 assert.match(usage.find(line=>line.startsWith('ecom setup ')),/--check does not install or start/);
});
