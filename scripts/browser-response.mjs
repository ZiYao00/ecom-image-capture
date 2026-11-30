// Bounded browser-response delivery. Only already-loaded exact image resources;
// no independent download, transcoding, or historical write authorization.
import {mkdirSync,realpathSync,lstatSync,existsSync,readFileSync,writeFileSync} from 'node:fs';
import {resolve,join,dirname,basename} from 'node:path';
import {createHash,randomUUID} from 'node:crypto';
import {detectImageFormat,validateOriginalRepresentation,imageUrlAllowed,V3_MAX_IMAGE_BYTES,isLocalSourceMetadataFailure,prefetchOriginalRepresentation} from './v3-prefetch.mjs';
import {probe} from './stitch-core.mjs';
export const BROWSER_RESPONSE_LIMIT=10;
const TOTAL_BYTES=100*1024*1024;
const digest=b=>createHash('sha256').update(b).digest('hex');
const mimeFor={jpg:'image/jpeg',png:'image/png',gif:'image/gif',webp:'image/webp'};
const samePath=(a,b)=>process.platform==='win32'?a.toLowerCase()===b.toLowerCase():a===b;
function canonicalDir(path){
 const absolute=resolve(path),s=lstatSync(absolute),real=realpathSync(absolute);
 if(!s.isDirectory()||s.isSymbolicLink()||!samePath(absolute,real))throw Error('Invalid browser response directory identity');
 return real;
}
export function createBrowserResponseScope(root,productId){
 if(!/^\d{8,16}$/.test(String(productId)))throw Error('Invalid response product identity');
 const base=canonicalDir(root),runtime=join(base,'runtime');
 mkdirSync(runtime,{recursive:true});canonicalDir(runtime);
 const parent=join(runtime,'browser-responses');mkdirSync(parent,{recursive:true});canonicalDir(parent);
 const path=join(parent,String(productId)+'-'+randomUUID());mkdirSync(path);
 return canonicalDir(path);
}
export function browserResponseConnection(root,link,scope){
 if(link?.mode!=='project'||!Array.isArray(link.args))throw Error('Browser response scope requires dedicated project Chrome');
 const dir=canonicalDir(scope),parent=join(canonicalDir(root),'runtime','browser-responses');
 if(!samePath(dirname(dir),parent)||!/^\d{8,16}-[a-f0-9-]{36}$/.test(basename(dir)))
  throw Error('Browser response scope is not a project-owned run directory');
 // Supported MCP workspace scope for this one project-owned subprocess.
 return {...link,args:[...link.args,'--filesystemRoot='+dir,'--redactNetworkHeaders']};
}
export function findExactSuccessfulRequest(networkText,url){
 if(!imageUrlAllowed(url)||typeof networkText!=='string')throw Error('Invalid browser request identity');
 const found=[];
 for(const line of networkText.split(/\r?\n/)){
  const m=line.trim().match(/^reqid=(\d+)\s+GET\s+(\S+)\s+\[(\d{3})\]$/);
  if(m&&m[2]===url&&Number(m[3])===200)found.push(Number(m[1]));
 }
 if(found.length!==1||!Number.isSafeInteger(found[0])||found[0]<1)throw Error('No unique exact successful browser image request');
 return found[0];
}
export function responseMimeFromDetail(text){
 if(typeof text!=='string')return null;
 const block=text.match(/(?:^|\n)#{1,6}\s+Response Headers\s*\r?\n([\s\S]*?)(?=\r?\n#{1,6}\s|$)/i)?.[1]||'';
 const values=[...block.matchAll(/^\s*(?:-\s*)?content-type\s*:\s*([^\r\n]+)$/gim)]
  .map(m=>m[1].trim().split(';')[0].trim().toLowerCase());
 return values.length===1?values[0]:null;
}
function safeRead(scope,file,maxBytes=V3_MAX_IMAGE_BYTES){
 const dir=canonicalDir(scope),absolute=resolve(file);
 if(!samePath(dirname(absolute),dir))throw Error('Browser response outside dedicated directory');
 const s=lstatSync(absolute);
 if(!s.isFile()||s.isSymbolicLink()||!samePath(realpathSync(absolute),absolute)||
    s.size<12||s.size>maxBytes)throw Error('Browser response file invalid or over budget');
 const bytes=readFileSync(absolute),after=lstatSync(absolute);
 if(bytes.length!==s.size||after.size!==s.size||after.mtimeMs!==s.mtimeMs||after.ino!==s.ino)
  throw Error('Browser response changed during reading');
 return bytes;
}
export function verifyBrowserResponse({scope,file,slot,observation,requestId,mime,probeImage=probe}){
 if(!slot||!imageUrlAllowed(slot.url)||!/^[A-Za-z0-9_-]{1,100}$/.test(slot.name||'')||
    !['main','detail'].includes(slot.category)||!Number.isInteger(slot.order)||slot.order<1||
    !Number.isSafeInteger(requestId)||requestId<1||
    observation?.state!=='loaded_exact'||observation.complete!==true||
    observation.name!==slot.name||observation.category!==slot.category||observation.order!==slot.order||
    observation.url!==slot.url||observation.observedUrl!==slot.url||
    !Number.isInteger(observation.width)||!Number.isInteger(observation.height)||
    observation.width<2||observation.height<2)
  throw Error('Exact loaded source observation required');
 const bytes=safeRead(scope,file),ext=detectImageFormat(bytes),sha256=digest(bytes);
 if(mime!==mimeFor[ext])throw Error('Browser response MIME does not match image payload');
 const repr=validateOriginalRepresentation(slot.url,ext);
 if(repr.status==='unmarked'||(repr.sourceExt==='gif')!==(ext==='gif'))
  throw Error('Unsupported or animation-ambiguous browser representation');
 const dimensions=probeImage(file);
 if(dimensions.width!==observation.width||dimensions.height!==observation.height||
    digest(safeRead(scope,file))!==sha256)throw Error('Browser image dimensions or hash changed');
 // Preserve the actual served format instead of lying about the URL suffix.
 const representation={status:repr.status==='matched'?'matched':'browser_served_differently',sourceExt:repr.sourceExt,receivedExt:ext};
 const stagedPath=join(canonicalDir(scope),slot.name+'.'+ext);
 writeFileSync(stagedPath,bytes,{flag:'wx'});
 if(digest(safeRead(scope,stagedPath))!==sha256)throw Error('Staged browser response hash mismatch');
 return {name:slot.name,category:slot.category,order:slot.order,url:slot.url,
  evidence:'exact_loaded_browser_response',httpStatus:200,requestId,mime,format:ext,
  width:dimensions.width,height:dimensions.height,bytes:bytes.length,sha256,representation,
  filePath:stagedPath,rawPath:resolve(file)};
}
export async function collectBrowserResponses({scope,pageId,chrome,slots,browserReadiness,sourcePreflight,probeImage=probe}){
 if(!Number.isSafeInteger(pageId)||typeof chrome!=='function'||!Array.isArray(slots)||
    !isLocalSourceMetadataFailure(sourcePreflight)||browserReadiness?.status!=='browser_observed'||
    !Array.isArray(browserReadiness.rows)||browserReadiness.rows.length!==slots.length||
    sourcePreflight.expected!==slots.length)
  throw Error('Browser response fallback requires a proven pre-Eagle local metadata failure');
 const missing=sourcePreflight.rows.filter(x=>x.state==='unavailable');
 if(!missing.length||missing.length>BROWSER_RESPONSE_LIMIT)throw Error('Browser response fallback count exceeds budget');
 const byName=new Map(slots.map(s=>[s.name,s])),observed=new Map(browserReadiness.rows.map(s=>[s.name,s]));
 if(byName.size!==slots.length||observed.size!==slots.length||
    sourcePreflight.rows.some(r=>byName.get(r.name)?.url!==r.url||byName.get(r.name)?.category!==r.category||
      byName.get(r.name)?.order!==r.order||observed.get(r.name)?.url!==r.url||
      observed.get(r.name)?.category!==r.category||observed.get(r.name)?.order!==r.order)||
    missing.some(r=>observed.get(r.name)?.state!=='loaded_exact'))
  throw Error('Browser fallback source selection mismatch');
 const dir=canonicalDir(scope);
 const network=await chrome('list_network_requests',{pageId,resourceTypes:['image'],pageSize:200},15000);
 const proofs=[];let totalBytes=0;
 const deadline=Date.now()+45000;
 for(const row of missing){
  if(Date.now()>=deadline)throw Error('Browser response budget exceeded');
  const slot=byName.get(row.name),reqid=findExactSuccessfulRequest(network,slot.url);
  const raw=join(dir,slot.name+'.network-response');
  if(existsSync(raw))throw Error('Browser response file already exists');
  const detail=await chrome('get_network_request',{pageId,reqid,responseFilePath:raw},Math.max(1,Math.min(20000,deadline-Date.now())));
  const mime=responseMimeFromDetail(detail);
  const proof=verifyBrowserResponse({scope:dir,file:raw,slot,observation:observed.get(slot.name),requestId:reqid,mime,probeImage});
  totalBytes+=proof.bytes;if(totalBytes>TOTAL_BYTES)throw Error('Browser response total byte budget exceeded');
  proofs.push(proof);
 }
 return {status:'response_verified',count:proofs.length,totalBytes,scope:dir,proofs};
}
export function prepareBrowserPathItem(item,proof,scope){
 if(!proof||proof.evidence!=='exact_loaded_browser_response'||proof.httpStatus!==200||
    proof.name!==item?.name||proof.url!==item?.source?.url||
    !/^[a-f0-9]{64}$/.test(proof.sha256||'')||!mimeFor[proof.format]||
    proof.mime!==mimeFor[proof.format]||basename(proof.filePath||'')!==proof.name+'.'+proof.format||
    typeof item.source.website!=='string'||!/^https:\/\/detail\.tmall\.com\/item\.htm\?id=\d{8,16}(?:&skuId=\d+)?$/.test(item.source.website))
  throw Error('Browser path import proof mismatch');
 const bytes=safeRead(scope,proof.filePath);
 if(bytes.length!==proof.bytes||detectImageFormat(bytes)!==proof.format||digest(bytes)!==proof.sha256)
  throw Error('Browser staged asset changed before import');
 // MCP path schema only accepts type/path. Preserve product URL in annotation
 // as well as the unchanged receipt/source mapping.
 return {...item,source:{type:'path',path:proof.filePath},annotation:'Source: '+item.source.website+'\nBrowser response SHA-256: '+proof.sha256};
}

// Read durable browser evidence only from a new capture's original receipt.
// Never attach diagnostic bytes to an old receipt or authorize an Eagle write.
export function createRecoverySourceFetcher(root,receipt,{fallback=prefetchOriginalRepresentation,probeImage=probe}={}){
 if(!receipt?.browserResponses)return (url)=>fallback(url);
 const report=receipt.browserResponses,id=receipt.productId;
 const observed=receipt.scan?.browserReadiness,metadata=receipt.sourcePreflight;
 if(!/^\d{8,16}$/.test(id||'')||report.status!=='response_verified'||
    !isLocalSourceMetadataFailure(metadata)||observed?.status!=='browser_observed'||
    !Array.isArray(observed.rows)||!Array.isArray(receipt.images)||
    observed.rows.length!==receipt.images.length||metadata.expected!==receipt.images.length||
    !Array.isArray(report.proofs)||!report.proofs.length||report.proofs.length>BROWSER_RESPONSE_LIMIT||
    report.count!==report.proofs.length||report.totalBytes!==report.proofs.reduce((n,p)=>n+p.bytes,0)||
    report.totalBytes>TOTAL_BYTES)throw Error('Durable browser response recovery evidence invalid');
 const scope=canonicalDir(report.scope),parent=join(canonicalDir(root),'runtime','browser-responses');
 if(!samePath(dirname(scope),parent)||!basename(scope).startsWith(id+'-')||
    !/^\d{8,16}-[a-f0-9-]{36}$/.test(basename(scope)))
   throw Error('Browser recovery scope identity mismatch');
 const originals=new Map(receipt.images.map(s=>[s.name,s]));
 const observations=new Map(observed.rows.map(s=>[s.name,s]));
 const proofs=new Map(report.proofs.map(p=>[p.name,p]));
 const unavailable=metadata.rows.filter(x=>x.state==='unavailable');
 if(originals.size!==receipt.images.length||observations.size!==observed.rows.length||
    proofs.size!==report.proofs.length||proofs.size!==unavailable.length||
    unavailable.some(r=>!proofs.has(r.name))||
    metadata.rows.some(r=>originals.get(r.name)?.url!==r.url||
      originals.get(r.name)?.category!==r.category||originals.get(r.name)?.order!==r.order))
  throw Error('Browser recovery source positions differ');
 for(const p of report.proofs){
  const s=originals.get(p.name),o=observations.get(p.name);
  if(!s||p.url!==s.url||!imageUrlAllowed(p.url)||p.category!==s.category||p.order!==s.order)
   throw Error('Browser recovery proof conflicts with original source: '+p.name);
  const expected=validateOriginalRepresentation(p.url,p.format);
  if(o?.state!=='loaded_exact'||o.complete!==true||o.url!==s.url||o.observedUrl!==s.url||
     o.category!==s.category||o.order!==s.order||o.width!==p.width||o.height!==p.height||
     !Number.isInteger(p.width)||p.width<2||!Number.isInteger(p.height)||p.height<2||
     p.evidence!=='exact_loaded_browser_response'||p.httpStatus!==200||
     !Number.isSafeInteger(p.requestId)||p.requestId<1||
     !Number.isSafeInteger(p.bytes)||p.bytes<12||p.bytes>V3_MAX_IMAGE_BYTES||
     !/^[a-f0-9]{64}$/.test(p.sha256||'')||!mimeFor[p.format]||p.mime!==mimeFor[p.format]||
     expected.status==='unmarked'||(expected.sourceExt==='gif')!==(p.format==='gif')||
     p.representation?.status!==(expected.status==='matched'?'matched':'browser_served_differently')||
     p.representation.sourceExt!==expected.sourceExt||p.representation.receivedExt!==p.format||
     basename(p.filePath||'')!==p.name+'.'+p.format||
     basename(p.rawPath||'')!==p.name+'.network-response'||
     (s.sha256&&s.sha256!==p.sha256))
    throw Error('Browser recovery proof conflicts with original source: '+p.name);
 }
 return async (url,slot)=>{
   const original=originals.get(slot?.name);
   if(!original||original.url!==url||original.category!==slot.category||original.order!==slot.order)
     throw Error('Recovery source slot identity changed');
   const p=proofs.get(slot.name);
   if(!p)return fallback(url);
   const raw=safeRead(scope,p.rawPath),bytes=safeRead(scope,p.filePath);
   if(raw.length!==p.bytes||bytes.length!==p.bytes||digest(raw)!==p.sha256||digest(bytes)!==p.sha256||
      detectImageFormat(bytes)!==p.format)throw Error('Durable browser response bytes changed');
   const dimensions=probeImage(p.filePath);
   if(dimensions.width!==p.width||dimensions.height!==p.height||
      digest(safeRead(scope,p.filePath))!==p.sha256)throw Error('Durable browser response image proof changed');
   return {bytes,ext:p.format,size:p.bytes,sha256:p.sha256,mime:p.mime,representation:p.representation};
 };
}
