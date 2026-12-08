#!/usr/bin/env node
// Optional Agent-assisted semantic detail analysis. No implicit capture,
// stitching, Eagle writes, dependency installation or visual model calls.
import {existsSync,readFileSync} from 'node:fs';
import {resolve,join,dirname,isAbsolute} from 'node:path';
import {fileURLToPath} from 'node:url';
import {spawnSync} from 'node:child_process';
const root=resolve(dirname(fileURLToPath(import.meta.url)),'..');
const modern=join(root,'scripts','detail-analysis','detail_pilot.py');
const legacy=join(root,'runtime','segment-lab','detail_pilot.py');
const usage='detail-analyze check | start --run <run> (--product <id> | --source <absolute static image>) | advance|status --run <run> | batch --manifest <project JSON> --batch-action start|advance|status';
const emit=(value,code=0)=>{console.log(JSON.stringify(value));process.exitCode=code};
function safeRun(v){return typeof v==='string'&&/^[A-Za-z0-9_-]{1,100}$/.test(v)&&!/^(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])$/i.test(v)}
function readConfig(){const f=join(root,'config','local.json');return existsSync(f)?JSON.parse(readFileSync(f,'utf8')):{}}
function runtime(){
 const c=readConfig(),bundled=join(root,'runtime','ocr','.venv','Scripts','python.exe'),compat=join(root,'..','AI-Runtime','ocr','.venv','Scripts','python.exe');
 return resolve(root,process.env.ECOM_OCR_PYTHON||c.ocrPython||(existsSync(bundled)?bundled:c.chromeMode==='shared'&&existsSync(compat)?compat:bundled));
}
function parse(args){
 const phase=args.shift();
 if(!['check','start','advance','status','batch'].includes(phase))throw Error(usage);
 const opts={};
 for(let i=0;i<args.length;i+=2){const k=args[i],v=args[i+1];if(!['--run','--product','--source','--manifest','--batch-action'].includes(k)||!v||v.startsWith('--')||k in opts)throw Error(usage);opts[k]=v}
 if(phase==='check'){if(args.length)throw Error(usage);return{phase,opts}}
 if(phase==='batch'){
  if(Object.keys(opts).length!==2||!opts['--manifest']||!['start','advance','status'].includes(opts['--batch-action']))throw Error(usage);
 }else{
  if(!safeRun(opts['--run'])||opts['--manifest']||opts['--batch-action'])throw Error(usage);
  if(phase==='start'){
   if(!!opts['--product']===!!opts['--source']||opts['--product']&&!/^\d{8,16}$/.test(opts['--product'])||opts['--source']&&!isAbsolute(opts['--source']))throw Error(usage);
  }else if(Object.keys(opts).length!==1)throw Error(usage);
 }
 return{phase,opts};
}
function legacyRun(run){return existsSync(join(root,'runtime','segment-lab',run,'cohort.json'))}
function modernRun(run){return existsSync(join(root,'runtime','detail-analysis',run,'cohort.json'))}
try{
 const {phase,opts}=parse(process.argv.slice(2));
 const python=runtime();
 if(!existsSync(python)){emit({status:'needs_ocr_runtime',message:'Configure ECOM_OCR_PYTHON or config/local.json ocrPython; see docs/SHARED-RUNTIME.md. No automatic installation.'},10)}
 else if(phase==='check'){
  const r=spawnSync(python,['-B','-c','import json,sys,importlib.metadata as m;import cv2,numpy,PIL,rapidocr_onnxruntime,onnxruntime;print(json.dumps({"python":sys.version.split()[0],"rapidocr":m.version("rapidocr-onnxruntime"),"onnxruntime":m.version("onnxruntime"),"opencv":cv2.__version__}))'],{cwd:root,encoding:'utf8',windowsHide:true,timeout:20000});
  if(r.error||r.status!==0)emit({status:'needs_ocr_runtime',error:String(r.error||r.stderr).slice(-1800)},10);
  else emit({status:'ready',worker:existsSync(modern)?'available':'missing',runtime:JSON.parse(r.stdout),semantic_provider:'host_agent_required',independent_accuracy:'not_yet_measured'},existsSync(modern)?0:10);
 }else{
  let worker=modern;
  if(phase==='batch'){
   // Batch manifests can contain only a single worker generation. Individual
   // existing legacy runs remain usable; never migrate or rewrite old receipts.
   const path=resolve(root,opts['--manifest']);const rel=path.slice(root.length);
   if(!path.toLowerCase().startsWith((root+ (process.platform==='win32'?'\\':'/')).toLowerCase()))throw Error('Batch manifest must be inside project');
   const j=JSON.parse(readFileSync(path,'utf8'));if(j.schema!==1||!Array.isArray(j.items)||!j.items.length||j.items.some(x=>!safeRun(x.run)))throw Error('Invalid batch manifest');
   const count=j.items.filter(x=>legacyRun(x.run)).length;
   if(j.items.some(x=>legacyRun(x.run)&&modernRun(x.run)))throw Error('Conflicting run identity');
   if(count===j.items.length)worker=legacy;
   else if(count)throw Error('Separate legacy and new-worker runs into different manifests; no migration performed');
   opts['--manifest']=path;
  }else{
   const run=opts['--run'];if(legacyRun(run)&&modernRun(run))throw Error('Conflicting run identity');
   if(legacyRun(run))worker=legacy;
  }
  if(!existsSync(worker)){emit({status:'worker_unavailable',message:'The recorded worker is not available. Preserve existing evidence; do not reprocess automatically.'},10)}
  else{
   const argv=['-B',worker,phase,...Object.entries(opts).flat(),'--node',process.execPath];
   const r=spawnSync(python,argv,{cwd:root,encoding:'utf8',windowsHide:true,timeout:0,maxBuffer:8*1024*1024,env:{...process.env,PYTHONIOENCODING:'utf-8',PYTHONDONTWRITEBYTECODE:'1'}});
   let result=null;const lines=(r.stdout||'').trim().split(/\r?\n/);
   for(let i=lines.length-1;i>=0;i--){try{result=JSON.parse(lines[i]);break}catch{}}
   const meta={worker_generation:worker===legacy?'legacy_candidate':'integrated',semantic_provider:'host_agent_required',human_verified:false,independent_accuracy:'not_yet_measured'};
   if(r.error||r.status===null)emit({status:'execution_unknown',...meta,error:String(r.error||'Process did not return').slice(-1600),next:'Check status of the same run or batch; do not resubmit blindly'},2);
   else if(!result)emit({status:'failed',...meta,error:String(r.stderr||r.stdout||'No worker result').slice(-2200),next:'Inspect same run status and receipts'},2);
   else emit({...result,...meta,...(r.status!==0?{exitCode:r.status,error:String(r.stderr||'').slice(-1200)}:{})},r.status===0?0:2);
  }
 }
}catch(e){emit({status:'invalid_or_blocked',error:String(e.message||e),usage},2)}
