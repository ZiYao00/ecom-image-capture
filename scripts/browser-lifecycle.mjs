// Single Profile identity across installations. No credentials are read or copied.
import {existsSync,realpathSync,statSync,mkdirSync,openSync,closeSync,readFileSync,writeFileSync,unlinkSync,renameSync} from 'node:fs';
import {resolve,join,dirname,isAbsolute,parse,relative,basename} from 'node:path';
import {spawnSync} from 'node:child_process';
import {randomUUID} from 'node:crypto';

const same=(a,b)=>a.toLowerCase()===b.toLowerCase();
const validPort=n=>Number.isInteger(n)&&n>=1024&&n<=65535;
const contains=(parent,child)=>{const r=relative(parent,child);return !r||(!isAbsolute(r)&&r!=='..'&&!r.startsWith('..'+(process.platform==='win32'?'\\':'/')));};
// Resolve existing ancestors too, so junctions/aliases cannot create independent locks.
export function canonicalPath(input){
 const full=resolve(input);
 if(existsSync(full))return realpathSync.native(full);
 const parent=dirname(full);
 return parent===full?full:join(canonicalPath(parent),basename(full));
}
export function browserPaths(root,config={},env=process.env){
 const legacy=canonicalPath(join(root,'runtime','chrome-profile'));
 const local=env.LOCALAPPDATA;
 const raw=config.chromeProfileDir??'auto';
 if(typeof raw!=='string'||!raw.trim())throw Error('Invalid chromeProfileDir; use auto, local-app-data, legacy, or an absolute dedicated directory');
 const mode=raw==='auto'&&existsSync(legacy)?'legacy':raw==='auto'?'local-app-data':raw;
 let profile;
 if(mode==='legacy')profile=legacy;
 else if(mode==='local-app-data'){
   if(!local||!isAbsolute(local))throw Error('LOCALAPPDATA unavailable; set chromeProfileDir to an absolute dedicated directory');
   profile=canonicalPath(join(local,'EcomImageCapture','chrome-profile'));
 }else{
   if(!isAbsolute(mode)||process.platform==='win32'&&!/^[a-z]:[\\/]/i.test(mode))throw Error('chromeProfileDir must be an absolute local directory, not a relative/UNC path');
   profile=canonicalPath(mode);
 }
 if(profile===parse(profile).root||contains(profile,canonicalPath(root))||(!same(profile,legacy)&&contains(canonicalPath(root),profile)))
   throw Error('chromeProfileDir must be outside the project (except explicit legacy compatibility)');
 if(local){
   const google=canonicalPath(join(local,'Google'));
   for(const name of ['Chrome','Chrome Beta','Chrome Dev','Chrome SxS']){
     const daily=canonicalPath(join(google,name,'User Data'));
     if(contains(daily,profile)||contains(profile,daily))throw Error('Do not use or enclose a normal Chrome User Data directory');
   }
   if(contains(profile,canonicalPath(local)))throw Error('Profile must be a dedicated subdirectory, not LOCALAPPDATA or its parent');
 }
 if(existsSync(profile)&&!statSync(profile).isDirectory())throw Error('Chrome Profile path is not a directory');
 const stateDir=join(profile,'.ecom-browser');
 if(existsSync(stateDir)&&(!statSync(stateDir).isDirectory()||!same(canonicalPath(stateDir),stateDir)))throw Error('Browser state directory is redirected or invalid; inspect it before continuing');
 return {profile,source:same(profile,legacy)?'legacy':mode==='local-app-data'?'local-app-data':'custom',
   stateDir,metaFile:join(stateDir,'browser-instance.json'),lockFile:join(stateDir,'launch.lock'),legacyProfile:legacy};
}

// CommandLineToArgvW-compatible handling of quotes and backslashes for switch parsing.
export function windowsArgv(command){
 const args=[];let i=0;
 while(i<command.length){
   while(/\s/.test(command[i]??'')&&i<command.length)i++;
   if(i>=command.length)break;
   let arg='',quoted=false;
   while(i<command.length&&(quoted||!/\s/.test(command[i]))){
     let n=0;while(command[i]==='\\'){n++;i++;}
     if(command[i]==='"'){
       arg+='\\'.repeat(Math.floor(n/2));
       if(n%2)arg+='"';
       else if(quoted&&command[i+1]==='"'){arg+='"';i++;}
       else quoted=!quoted;
       i++;
     }else{
       arg+='\\'.repeat(n);
       if(i>=command.length||!quoted&&/\s/.test(command[i]))break;
       arg+=command[i++];
     }
   }
   args.push(arg);
 }
 return args;
}
function flag(args,name){
 const prefix='--'+name+'=';
 const values=args.filter(a=>a.toLowerCase().startsWith(prefix)).map(a=>a.slice(prefix.length));
 const bare=args.some(a=>a.toLowerCase()==='--'+name);
 return values.length===1&&!bare?values[0]:null;
}

// Use OS process identity and TCP listener ownership, not a persisted PID or
// the fact that /json/version happens to answer. Do not print process arguments.
export function windowsBrowserSnapshot(){
 if(process.platform!=='win32')throw Error('Managed Chrome requires Windows');
 const ps=String.raw`
$ErrorActionPreference='Stop'
[Console]::OutputEncoding=[System.Text.UTF8Encoding]::new($false)
$OutputEncoding=[Console]::OutputEncoding
$p=@(Get-CimInstance Win32_Process -Filter "Name='chrome.exe'" | ForEach-Object { @{pid=[int]$_.ProcessId;command=$_.CommandLine;created=if($_.CreationDate){$_.CreationDate.ToUniversalTime().ToString('o')}else{$null}} })
$l=@(Get-NetTCPConnection -State Listen -ErrorAction Stop | ForEach-Object { @{pid=[int]$_.OwningProcess;port=[int]$_.LocalPort;address=$_.LocalAddress} })
[Console]::WriteLine((ConvertTo-Json -Compress -Depth 5 @{processes=$p;listeners=$l}))
`;
 const executable=join(process.env.SystemRoot||'C:\\Windows','System32','WindowsPowerShell','v1.0','powershell.exe');
 const r=spawnSync(executable,['-NoProfile','-NonInteractive','-Command',ps],{encoding:'utf8',windowsHide:true,timeout:15000,maxBuffer:8*1024*1024});
 if(r.error||r.status!==0)throw Error('Cannot inspect Chrome process/listener ownership; inspect Windows permissions and retry');
 try{const snapshot=JSON.parse(r.stdout.trim().replace(/^\uFEFF/,''));if(!Array.isArray(snapshot.processes)||!Array.isArray(snapshot.listeners))throw Error();return snapshot;}catch{throw Error('Windows process/listener inventory was not valid JSON');}
}

export function assessBrowser(paths,preferred,snapshot,{explicitPort=false}={}){
 if(!validPort(preferred)||!Array.isArray(snapshot?.processes)||!Array.isArray(snapshot?.listeners))throw Error('Invalid browser inventory');
 const members=[],roots=[];
 let unknown=false;
 for(const proc of snapshot.processes){
   if(typeof proc.command!=='string'||!proc.command.trim()){unknown=true;continue;}
   const args=windowsArgv(proc.command).slice(1);
   const profile=flag(args,'user-data-dir');
   if(!profile||!isAbsolute(profile)){
     if(args.some(a=>/^--user-data-dir(?:=|$)/i.test(a)))unknown=true;
     continue;
   }
   let canonical;try{canonical=canonicalPath(profile);}catch{unknown=true;continue;}
   if(!same(canonical,paths.profile))continue;
   members.push(proc);
   if(!args.some(a=>a.toLowerCase().startsWith('--type=')||a.toLowerCase()==='--type')){
     roots.push({...proc,port:Number(flag(args,'remote-debugging-port'))});
   }
 }
 const occupied=snapshot.listeners.some(x=>x.port===preferred);
 const base={profile:paths.profile,profileSource:paths.source,preferredPort:preferred,port:preferred,owned:false,managedPid:null};
 if(roots.length===1){
   const owner=roots[0],port=owner.port;
   const listeners=snapshot.listeners.filter(x=>x.port===port);
   const proof=validPort(port)&&typeof owner.created==='string'&&!!owner.created&&
     listeners.length>0&&listeners.every(x=>x.pid===owner.pid&&['127.0.0.1','::1'].includes(x.address))&&
     listeners.some(x=>x.address==='127.0.0.1');
   if(proof&&(!explicitPort||port===preferred))return {...base,status:'owned_listener',port,owned:true,managedPid:owner.pid,created:owner.created};
   return {...base,status:'profile_busy',managedPid:owner.pid,reason:proof?'Explicit port differs from running Profile; close its Chrome window first':'Profile has a Chrome process without a proven loopback CDP listener; close it normally or inspect'};
 }
 if(members.length||roots.length>1)return {...base,status:'profile_busy',reason:'Profile is in use or multiple Chrome processes claim it'};
 if(unknown)return {...base,status:'unknown',reason:'At least one Chrome process identity is unavailable; no launch or attach'};
 return {...base,status:occupied?'port_conflict':'stopped'};
}
export function inspectProjectBrowser(root,config,env,preferred,options={}){
 const paths=browserPaths(root,config,env);
 const snapshot=(options.snapshot||windowsBrowserSnapshot)();
 return {...assessBrowser(paths,preferred,snapshot,{explicitPort:env.ECOM_CHROME_DEBUG_PORT!=null}),launchLocked:existsSync(paths.lockFile)};
}
export function portCandidates(preferred,explicit=false){
 if(!validPort(preferred))throw Error('Invalid Chrome debug port');
 return explicit?[preferred]:[...new Set([preferred,...Array.from({length:28},(_,i)=>9223+i)])];
}
export function acquireLaunchLock(paths){
 mkdirSync(paths.stateDir,{recursive:true});
 if(!same(canonicalPath(paths.stateDir),paths.stateDir))throw Error('Browser state directory changed during startup');
 const token=randomUUID();
 let fd;
 try{fd=openSync(paths.lockFile,'wx');}
 catch(e){if(e.code==='EEXIST')throw Error('Chrome Profile launch is locked; inspect browser status and lock owner before recovering');throw e;}
 try{writeFileSync(fd,JSON.stringify({pid:process.pid,token,startedAt:new Date().toISOString()})+'\n','utf8');}finally{closeSync(fd);}
 return ()=>{
   const owner=JSON.parse(readFileSync(paths.lockFile,'utf8'));
   if(owner.token!==token)throw Error('Chrome launch lock ownership changed; not removing');
   unlinkSync(paths.lockFile);
 };
}
export function saveBrowserInstance(paths,state){
 const tmp=paths.metaFile+'.'+randomUUID()+'.tmp';
 writeFileSync(tmp,JSON.stringify({schemaVersion:1,pid:state.managedPid,port:state.port,profile:paths.profile,created:state.created,verifiedAt:new Date().toISOString()},null,2)+'\n',{flag:'wx'});
 renameSync(tmp,paths.metaFile);
}
export async function probeOwnedCdp(port){
 try{
   const r=await fetch('http://127.0.0.1:'+port+'/json/version',{signal:AbortSignal.timeout(1300)});
   if(!r.ok)return false;
   const info=await r.json(),ws=new URL(info.webSocketDebuggerUrl);
   return ws.protocol==='ws:'&&ws.hostname==='127.0.0.1'&&Number(ws.port)===port&&ws.pathname.startsWith('/devtools/browser/');
 }catch{return false;}
}
