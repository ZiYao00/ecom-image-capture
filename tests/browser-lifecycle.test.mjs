import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,mkdirSync,writeFileSync,existsSync,readFileSync,rmSync} from 'node:fs';
import {resolve,join,dirname} from 'node:path';
import {fileURLToPath} from 'node:url';
import {browserPaths,windowsArgv,assessBrowser,portCandidates,acquireLaunchLock,saveBrowserInstance} from '../scripts/browser-lifecycle.mjs';

const testsRoot=resolve(fileURLToPath(new URL('..',import.meta.url)),'data','.capture-store-tests');
mkdirSync(testsRoot,{recursive:true});
function fixture(t){
 const base=mkdtempSync(join(testsRoot,'browser-lifecycle-'));
 const root=join(base,'project'),local=join(base,'Local App Data');
 mkdirSync(root);mkdirSync(local);
 t.after(()=>rmSync(base,{recursive:true,force:true}));
 return {base,root,local,env:{LOCALAPPDATA:local}};
}
const proc=(profile,port=9222,pid=77,extras='')=>({pid,created:'2026-11-01T08:00:00Z',command:'"C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe" "--user-data-dir='+profile+'" --remote-debugging-port='+port+' '+extras});
const listen=(port=9222,pid=77,address='127.0.0.1')=>({port,pid,address});
const snapshot=(processes=[],listeners=[])=>({processes,listeners});
test('new installs use a common per-user Profile, independent of source path',t=>{
 const {base,root,env,local}=fixture(t);
 const other=join(base,'new-version');mkdirSync(other);
 const a=browserPaths(root,{},env),b=browserPaths(other,{},env);
 assert.equal(a.profile,join(local,'EcomImageCapture','chrome-profile'));
 assert.equal(a.profile,b.profile);assert.equal(a.lockFile,b.lockFile);
 assert.equal(a.metaFile,b.metaFile);assert.equal(a.source,'local-app-data');
 assert.equal(existsSync(a.profile),false,'path resolution must not create directories');
});
test('legacy auto compatibility and explicit external opt-in',t=>{
 const {root,env,local}=fixture(t);
 const old=join(root,'runtime','chrome-profile');mkdirSync(old,{recursive:true});
 assert.equal(browserPaths(root,{},env).profile,old);
 assert.equal(browserPaths(root,{chromeProfileDir:'legacy'},env).profile,old);
 assert.equal(browserPaths(root,{chromeProfileDir:'local-app-data'},env).profile,join(local,'EcomImageCapture','chrome-profile'));
 assert.equal(existsSync(old),true);
});
test('custom path must be dedicated and outside project or daily Chrome',t=>{
 const {base,root,env,local}=fixture(t);
 assert.equal(browserPaths(root,{chromeProfileDir:join(base,'dedicated profile')},env).profile,join(base,'dedicated profile'));
 for(const p of ['relative/path',root,join(root,'data'),local,join(local,'Google','Chrome','User Data'),join(local,'Google','Chrome','User Data','Default'),dirname(root)]){
  assert.throws(()=>browserPaths(root,{chromeProfileDir:p},env),/absolute|outside|normal Chrome|dedicated/);
 }
 assert.throws(()=>browserPaths(root,{},{}),/LOCALAPPDATA/);
});
test('quoted Windows arguments with spaces are parsed exactly',()=>{
 assert.deepEqual(windowsArgv(String.raw`"C:\Program Files\Google\Chrome\Application\chrome.exe" "--user-data-dir=C:\My App\Chrome Data" --remote-debugging-port=9222`),[String.raw`C:\Program Files\Google\Chrome\Application\chrome.exe`,String.raw`--user-data-dir=C:\My App\Chrome Data`,'--remote-debugging-port=9222']);
});
test('unrelated occupied port does not establish browser ownership',t=>{
 const {root,env,base}=fixture(t),p=browserPaths(root,{},env);
 assert.equal(assessBrowser(p,9222,snapshot([proc(join(base,'other'),9222)], [listen()])).status,'port_conflict');
 assert.equal(assessBrowser(p,9222,snapshot([], [listen(9222,999)])).owned,false);
 assert.equal(assessBrowser(p,9222,snapshot()).status,'stopped');
});
test('only exact Profile root process with exact loopback listener can be attached',t=>{
 const {root,env}=fixture(t),p=browserPaths(root,{},env);
 const s=assessBrowser(p,9222,snapshot([proc(p.profile,9223)], [listen(9223)]));
 assert.equal(s.status,'owned_listener');assert.equal(s.port,9223);assert.equal(s.managedPid,77);
 assert.equal(assessBrowser(p,9222,snapshot([proc(p.profile,9223)], [listen(9223)]),{explicitPort:true}).status,'profile_busy');
 for(const listeners of [[],[listen(9222,88)],[listen(9222,77,'0.0.0.0')],[listen(),listen(9222,99,'::1')]]){
  assert.equal(assessBrowser(p,9222,snapshot([proc(p.profile)],listeners)).status,'profile_busy');
 }
 assert.equal(assessBrowser(p,9222,snapshot([proc(p.profile),proc(p.profile,9223,88)],[listen()])).status,'profile_busy');
 assert.equal(assessBrowser(p,9222,snapshot([proc(p.profile,9222,77,'--type=renderer')],[listen()])).status,'profile_busy');
 assert.equal(assessBrowser(p,9222,snapshot([{pid:77,command:null}],[])).status,'unknown');
});
test('port preference and explicit environment port policy',()=>{
 assert.deepEqual(portCandidates(9222,true),[9222]);
 assert.equal(portCandidates(9222)[0],9222);
 assert.equal(portCandidates(9222).at(-1),9250);
 assert.equal(new Set(portCandidates(9224)).size,portCandidates(9224).length);
});
test('per-Profile launch lock prevents competing versions and records state',t=>{
 const {base,root,env}=fixture(t),p=browserPaths(root,{},env);
 const other=join(base,'version2');mkdirSync(other);
 const q=browserPaths(other,{},env);
 const release=acquireLaunchLock(p);
 try{
  assert.throws(()=>acquireLaunchLock(q),/locked/);
  assert.ok(existsSync(p.lockFile));
  saveBrowserInstance(p,{managedPid:77,port:9223,created:'2026-11-01T08:00:00Z'});
  const meta=JSON.parse(readFileSync(q.metaFile,'utf8'));
  assert.equal(meta.port,9223);assert.equal(meta.profile,p.profile);
 }finally{release();}
 assert.equal(existsSync(p.lockFile),false);
 const again=acquireLaunchLock(q);again();
});
