#!/usr/bin/env node
// Project-owned Chrome using a persistent per-user Profile; shared/autoConnect untouched.
import {readFileSync,existsSync} from 'node:fs';
import {join,resolve,dirname,basename} from 'node:path';
import {fileURLToPath} from 'node:url';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {projectChromePort} from './chrome-connection.mjs';
import {loopbackPortOccupied} from './browser-port.mjs';
import {browserPaths,windowsBrowserSnapshot,assessBrowser,portCandidates,acquireLaunchLock,saveBrowserInstance,probeOwnedCdp} from './browser-lifecycle.mjs';

const root=resolve(dirname(fileURLToPath(import.meta.url)),'..');
const sleep=ms=>new Promise(ok=>setTimeout(ok,ms));
const print=(value,code=0)=>{console.log(JSON.stringify({kind:'ecom_project_browser',mode:'project',...value},null,2));process.exitCode=code;};
async function main(){
 const action=process.argv[2]||'status';
 if(!['status','start'].includes(action)||process.argv.length>3)throw Error('Usage: node scripts/browser.mjs [status|start]');
 if(process.platform!=='win32')throw Error('Project Chrome launcher currently supports Windows');
 const read=name=>{const file=join(root,'config',name);return existsSync(file)?JSON.parse(readFileSync(file,'utf8')):{};};
 const cfg={...read('local.example.json'),...read('local.json')};
 const mode=process.env.CHROME_CONNECTION_MODE||cfg.chromeMode||'project';
 if(mode!=='project')throw Error('Browser command is only for chromeMode=project (current: '+mode+')');
 const preferred=projectChromePort(cfg);
 const paths=browserPaths(root,cfg);
 const explicitPort=process.env.ECOM_CHROME_DEBUG_PORT!=null;
 const inspect=(snapshot=windowsBrowserSnapshot())=>assessBrowser(paths,preferred,snapshot,{explicitPort});
 const check=async state=>state.status==='owned_listener'?
   {...state,status:await probeOwnedCdp(state.port)?'running':'profile_busy',reason:undefined}:state;
 if(action==='status'){
   const state=await check(inspect());
   print({...state,launchLocked:existsSync(paths.lockFile)});
   return;
 }
 const release=acquireLaunchLock(paths);
 try{
   const snapshot=windowsBrowserSnapshot();
   const state=await check(inspect(snapshot));
   if(state.status==='running'){
     saveBrowserInstance(paths,state);
     print({...state,status:'already_running',launchLocked:false});
     return;
   }
   if(!['stopped','port_conflict'].includes(state.status))throw Error(state.reason||'Existing Chrome Profile is not ready; inspect the window and browser status before retrying');
   const occupied=new Set(snapshot.listeners.map(x=>x.port));
   let port=null;
   for(const candidate of portCandidates(preferred,explicitPort)){
     if(!occupied.has(candidate)&&!(await loopbackPortOccupied(candidate)).occupied){port=candidate;break;}
   }
   if(port===null)throw Error('No safe Chrome debug port is available; choose an unused chromeDebugPort. No process was terminated.');
   const supplied=cfg.chromeExecutablePath;
   const candidates=supplied?[resolve(root,supplied)]:[
     join(process.env.PROGRAMFILES||'C:\\Program Files','Google','Chrome','Application','chrome.exe'),
     join(process.env['PROGRAMFILES(X86)']||'C:\\Program Files (x86)','Google','Chrome','Application','chrome.exe'),
     join(process.env.LOCALAPPDATA||'','Google','Chrome','Application','chrome.exe')
   ];
   const executable=candidates.find(p=>existsSync(p)&&basename(p).toLowerCase()==='chrome.exe');
   if(!executable)throw Error('Google Chrome not found; install Chrome or set chromeExecutablePath to chrome.exe');
   const args=['--remote-debugging-address=127.0.0.1','--remote-debugging-port='+port,
     '--user-data-dir='+paths.profile,'--no-first-run','about:blank'];
   const child=spawn(executable,args,{detached:true,windowsHide:false,stdio:'ignore'});
   await once(child,'spawn');
   child.unref();
   // Never trust a successful CDP response until OS ownership is confirmed.
   // An unrelated listener winning the port race is a failure, not an attach.
   let observed=null;
   const deadline=Date.now()+12000;
   while(Date.now()<deadline){
     await sleep(350);
     if(await probeOwnedCdp(port)){
       observed=inspect();
       if(observed.status==='owned_listener'&&observed.port===port&&await probeOwnedCdp(port)){
         saveBrowserInstance(paths,observed);
         print({...observed,status:'started',launchLocked:false,portChanged:port!==preferred,
           action:'Sign in to Tmall in this Chrome window; keep it open while capturing'});
         return;
       }
       // A responding but unowned endpoint is not a reason to retry or attach.
       break;
     }
   }
   print({status:'needs_action',profile:paths.profile,port,managedPid:child.pid,
     reason:'Chrome was launched but its exact Profile and loopback listener were not verified; inspect browser status and close the window normally before retrying. No process was terminated.'},2);
 }finally{release();}
}
try{await main();}catch(e){print({status:'needs_action',reason:String(e.message||e)},2);}
