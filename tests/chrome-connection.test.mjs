import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,mkdirSync,writeFileSync,rmSync} from 'node:fs';
import {resolve,join,dirname,basename} from 'node:path';
import {fileURLToPath} from 'node:url';
const testsRoot=resolve(fileURLToPath(new URL('..',import.meta.url)),'data','.capture-store-tests');
mkdirSync(testsRoot,{recursive:true});
import {chromeConnection,projectChromeMcpEntry,projectChromePort} from '../scripts/chrome-connection.mjs';
import {browserPaths} from '../scripts/browser-lifecycle.mjs';

const create=()=>{
 const root=mkdtempSync(join(testsRoot,'ecom-portable-chrome-'));
 const pkg=join(root,'node_modules','chrome-devtools-mcp');
 const cli='out/Default/gen/src/bin/chrome-devtools-mcp.js';
 mkdirSync(join(pkg,'out','Default','gen','src','bin'),{recursive:true});
 writeFileSync(join(pkg,'package.json'),JSON.stringify({name:'chrome-devtools-mcp',bin:{'chrome-devtools-mcp':'./'+cli}}));
 writeFileSync(join(pkg,cli),'// stub');
 return {root,entry:join(pkg,cli)};
};
test('public project mode resolves its own Chrome MCP package, not sibling workspace',()=>{
 const {root,entry}=create();
 try{
  const config={chromeMode:'project',chromeDebugPort:9333};
  const env={LOCALAPPDATA:join(dirname(root),basename(root)+'-appdata')};
  const paths=browserPaths(root,config,env);
  const snapshot=()=>({processes:[{pid:7,created:'2026-11-01T08:00:00Z',command:'chrome.exe "--user-data-dir='+paths.profile+'" --remote-debugging-port=9333'}],listeners:[{pid:7,port:9333,address:'127.0.0.1'}]});
  const link=chromeConnection(root,config,env,{snapshot});
  assert.equal(link.mode,'project');
  assert.equal(link.entry,entry);
  assert.equal(link.url,'http://127.0.0.1:9333');
  assert.ok(link.args.includes('--browserUrl=http://127.0.0.1:9333'));
 }finally{rmSync(root,{recursive:true,force:true})}
});
test('Chrome MCP missing fails explicitly with installation instructions',()=>{
 const root=mkdtempSync(join(testsRoot,'ecom-mcp-missing-'));
 try{assert.throws(()=>chromeConnection(root,{chromeMode:'project'},{}),/npm ci/)}
 finally{rmSync(root,{recursive:true,force:true})}
});
test('Chrome port must be a non-privileged local TCP port',()=>{
 assert.equal(projectChromePort({},{}),9222);
 assert.equal(projectChromePort({chromeDebugPort:9500},{}),9500);
 assert.throws(()=>projectChromePort({chromeDebugPort:0},{}),/Invalid/);
 assert.throws(()=>projectChromePort({chromeDebugPort:65536},{}),/Invalid/);
});
test('official autoConnect mode also uses project-local MCP entry',()=>{
 const {root,entry}=create();
 try{
  const link=chromeConnection(root,{chromeMode:'autoConnect'},{});
  assert.equal(link.entry,entry);
  assert.ok(link.args.includes('--autoConnect'));
 }finally{rmSync(root,{recursive:true,force:true})}
});

test('shared mode preserves external settings and does not inspect project Profile',()=>{
 const {root,entry}=create();
 try{
   const shared=join(root,'shared');mkdirSync(shared);
   mkdirSync(join(shared,'config'));
   const settings=join(shared,'config','settings.json');
   writeFileSync(settings,JSON.stringify({host:'127.0.0.1',port:9444,chromeMcpEntryRelative:'../node_modules/chrome-devtools-mcp/out/Default/gen/src/bin/chrome-devtools-mcp.js'}));
   const link=chromeConnection(root,{chromeMode:'shared',chromeAgentSettings:settings},{},{snapshot:()=>{throw Error('not called')}});
   assert.equal(link.mode,'shared');
   assert.equal(link.entry,entry);
   assert.equal(link.url,'http://127.0.0.1:9444');
 }finally{rmSync(root,{recursive:true,force:true})}
});
