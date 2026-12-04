#!/usr/bin/env node
// Read-only detail sources -> portable ZIP. No upload, no Eagle mutations.
import {existsSync,lstatSync,statSync,readdirSync,realpathSync,readFileSync,openSync,readSync,writeSync,closeSync,mkdirSync,renameSync,fsyncSync} from 'node:fs';
import {resolve,join,basename,dirname,extname,relative,isAbsolute} from 'node:path';
import {fileURLToPath} from 'node:url';
import {createHash,randomUUID} from 'node:crypto';
import {spawn} from 'node:child_process';
import {eagleArchiveRpc} from './eagle-archive.mjs';
import {readCurrentEagleProduct,listFolderItems,hashEagleFile} from './eagle-current.mjs';
import {loadMap,parseFolderMap} from './eagle-product-map.mjs';
import {loadJob} from './v3-job-state.mjs';
import {sameLibraryBinding} from './library-relocation.mjs';
import {createV3ReadbackRpc} from './v3-web-readback.mjs';
const root=resolve(dirname(fileURLToPath(import.meta.url)),'..');
export const uploadUrl='https://hsk.oray.com/drop/';
const allowed=new Set(['.jpg','.jpeg','.png','.gif','.webp']);
const usage='ecom share --dir <folder> | --product <id> | --eagle-folder <folderId> | --eagle-selected [--name-order] [--check|--no-open]';
const collator=new Intl.Collator('zh-CN',{numeric:true,sensitivity:'base'});
const MAX32=0xffffffff;
const esc=s=>String(s).replace(/[&<>"']/g,x=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[x]));
function ensureDir(p){
 const s=lstatSync(p);
 if(!s.isDirectory()||s.isSymbolicLink())throw Error('Expected ordinary directory: '+p);
 return realpathSync(p);
}
function ordinaryFile(p){
 const s=lstatSync(p);
 if(!s.isFile()||s.isSymbolicLink()||!s.size||s.size>=MAX32)throw Error('Invalid source file: '+p);
 return s;
}
function sourceFiles(p){
 const dir=ensureDir(p);
 return readdirSync(dir,{withFileTypes:true}).filter(x=>allowed.has(extname(x.name).toLowerCase())).map(x=>{
   const path=join(dir,x.name);ordinaryFile(path);return {name:x.name,path};
 });
}
function numberKey(name){
 const stem=name.slice(0,-extname(name).length);
 const product=stem.match(/^((?:Tmall|Taobao)-\d{8,16}-detail)-(\d+)$/i);
 if(product)return {prefix:product[1].toLowerCase(),n:Number(product[2])};
 const simple=stem.match(/^(\d+)(?:$|[ _.-]|[^\x00-\x7f])/);
 if(simple)return {prefix:'',n:Number(simple[1])};
 const tagged=stem.match(/^(.+?)[ _-](\d+)(?!\d)/);
 return tagged?{prefix:tagged[1].normalize('NFC').toLowerCase(),n:Number(tagged[2])}:null;
}
export function orderLocal(rows,{nameOrder=false}={}){
 if(!rows.length)throw Error('No supported detail slices');
 if(nameOrder){
   const out=[...rows].sort((a,b)=>collator.compare(a.name,b.name));
   if(out.some((x,i)=>i&&collator.compare(x.name,out[i-1].name)===0))throw Error('Ambiguous natural filename order');
   return out;
 }
 const keys=rows.map(r=>({...r,key:numberKey(r.name)}));
 if(keys.some(r=>!r.key||!Number.isSafeInteger(r.key.n)))throw Error('Cannot prove numeric slice order; explicitly choose --name-order after review');
 if(new Set(keys.map(r=>r.key.prefix)).size!==1)throw Error('Mixed filename families; select the intended detail version first');
 keys.sort((a,b)=>a.key.n-b.key.n);
 for(let i=0;i<keys.length;i++)if(keys[i].key.n!==i+1)throw Error('Missing or repeated slice number '+(i+1));
 return keys.map(({key,...r})=>r);
}
export function localRows(path,{nameOrder=false}={}){
 if(!isAbsolute(path))throw Error('Use an absolute source directory');
 const dir=ensureDir(path), groups=[{dir,rows:sourceFiles(dir)}];
 for(const sub of ['images','detail']){
   const d=join(dir,sub);
   if(existsSync(d))groups.push({dir:d,rows:sourceFiles(d)});
 }
 const found=groups.filter(g=>g.rows.length);
 if(found.length!==1)throw Error(found.length?'Several image directories; specify the exact detail folder':'No images in directory or supported immediate subdirectory');
 const leaf=basename(dir);
 return {title:/^(?:detail|images|详情页|详情页切片|详情切片)$/i.test(leaf)?basename(dirname(dir))||leaf:leaf,rows:orderLocal(found[0].rows,{nameOrder}),source:'local'};
}
export function dimensions(b,ext){
 let width,height,actual;
 if(b.length>=10&&['GIF87a','GIF89a'].includes(b.toString('ascii',0,6))){
   actual='.gif';width=b.readUInt16LE(6);height=b.readUInt16LE(8);
 }else if(b.length>=24&&b.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10]))&&b.toString('ascii',12,16)==='IHDR'){
   actual='.png';width=b.readUInt32BE(16);height=b.readUInt32BE(20);
 }else if(b.length>=4&&b[0]===255&&b[1]===216){
   actual='.jpg';let i=2;
   while(i+4<=b.length){
     if(b[i++]!==255)break;
     while(b[i]===255)i++;
     const marker=b[i++];
     if(marker===0xda||marker===0xd9)break;
     if(marker===1||(marker>=0xd0&&marker<=0xd7))continue;
     if(i+2>b.length)break;
     const n=b.readUInt16BE(i);
     if(n<2||i+n>b.length)break;
     if([0xc0,0xc1,0xc2,0xc3,0xc5,0xc6,0xc7,0xc9,0xca,0xcb,0xcd,0xce,0xcf].includes(marker)&&n>=7){
       height=b.readUInt16BE(i+3);width=b.readUInt16BE(i+5);break;
     }
     i+=n;
   }
 }else if(b.length>=25&&b.toString('ascii',0,4)==='RIFF'&&b.toString('ascii',8,12)==='WEBP'){
   actual='.webp';const kind=b.toString('ascii',12,16);
   if(kind==='VP8X'&&b.length>=30){width=1+b.readUIntLE(24,3);height=1+b.readUIntLE(27,3)}
   else if(kind==='VP8L'&&b[20]===0x2f){const v=b.readUInt32LE(21);width=1+(v&0x3fff);height=1+((v>>>14)&0x3fff)}
   else if(kind==='VP8 '&&b.length>=30&&b[23]===0x9d&&b[24]===1&&b[25]===0x2a){width=b.readUInt16LE(26)&0x3fff;height=b.readUInt16LE(28)&0x3fff}
 }
 if(ext==='.jpeg')ext='.jpg';
 if(ext!==actual||!Number.isInteger(width)||!Number.isInteger(height)||width<=0||height<=0)throw Error('Unrecognized or mismatched image header');
 return {width,height};
}
function readAt(fd,length,pos){
 const b=Buffer.alloc(length);let n=0;
 while(n<length){const k=readSync(fd,b,n,length-n,pos+n);if(!k)throw Error('Unexpected end of file');n+=k}
 return b;
}
function readDimensions(path,ext,bytes){
 const fd=openSync(path,'r');
 try{return dimensions(readAt(fd,Math.min(bytes,2*1024*1024),0),ext)}
 finally{closeSync(fd)}
}
export function inspectRows(rows){
 if(!rows.length||rows.length>9999)throw Error('Invalid detail slice count');
 const result=rows.map((r,i)=>{
   const ext=extname(r.path).toLowerCase();
   if(!allowed.has(ext))throw Error('Unsupported image format: '+r.name);
   const st=ordinaryFile(r.path), dims=readDimensions(r.path,ext,st.size);
   if(r.bytes!==undefined&&r.bytes!==st.size)throw Error('Source byte count changed: '+r.name);
   if(r.width!==undefined&&(r.width!==dims.width||r.height!==dims.height))throw Error('Source dimensions differ from Eagle metadata: '+r.name);
   return {...r,...dims,bytes:st.size,mtimeMs:st.mtimeMs,entry:'images/'+String(i+1).padStart(4,'0')+ext,ext};
 });
 if(result.reduce((n,r)=>n+r.bytes,0)>=MAX32-1024*1024)throw Error('Detail pack exceeds supported ZIP32 capacity');
 return result;
}
export function renderHtml(rows,title){
 return '<!doctype html>\n<html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex,nofollow,noarchive"><meta name="referrer" content="no-referrer"><title>'+esc(title)+' | 详情页预览</title><style>*{box-sizing:border-box}html,body{margin:0;padding:0;background:#fff}main{max-width:750px;margin:0 auto;width:100%;line-height:0}img{display:block;width:100%;height:auto;border:0;margin:0;padding:0}@media(min-width:751px){body{background:#eceef1}}</style></head><body><main aria-label="详情页">\n'+rows.map((r,i)=>'<img src="'+r.entry+'" width="'+r.width+'" height="'+r.height+'" loading="'+(i<3?'eager':'lazy')+'" alt="切片 '+(i+1)+'">').join('\n')+'\n</main></body></html>\n';
}
const crcTable=Array.from({length:256},(_,i)=>{let c=i;for(let j=0;j<8;j++)c=c&1?0xedb88320^(c>>>1):c>>>1;return c>>>0});
function updateCrc(crc,b){for(const x of b)crc=crcTable[(crc^x)&255]^(crc>>>8);return crc>>>0}
function writeAt(fd,b,pos){for(let n=0;n<b.length;){const k=writeSync(fd,b,n,b.length-n,pos+n);if(!k)throw Error('ZIP write failed');n+=k}}
function localHeader(name,crc,size){
 const h=Buffer.alloc(30);h.writeUInt32LE(0x04034b50,0);h.writeUInt16LE(20,4);h.writeUInt16LE(33,12);h.writeUInt32LE(crc,14);h.writeUInt32LE(size,18);h.writeUInt32LE(size,22);h.writeUInt16LE(name.length,26);return h;
}
function centralHeader(name,crc,size,offset){
 const h=Buffer.alloc(46);h.writeUInt32LE(0x02014b50,0);h.writeUInt16LE(20,4);h.writeUInt16LE(20,6);h.writeUInt16LE(33,14);h.writeUInt32LE(crc,16);h.writeUInt32LE(size,20);h.writeUInt32LE(size,24);h.writeUInt16LE(name.length,28);h.writeUInt32LE(offset,42);return h;
}
function digestRange(fd,pos,size){
 const sha=createHash('sha256');let crc=MAX32,left=size;const chunk=Buffer.alloc(128*1024);
 while(left){const n=readSync(fd,chunk,0,Math.min(chunk.length,left),pos);if(!n)throw Error('ZIP truncated');const b=chunk.subarray(0,n);sha.update(b);crc=updateCrc(crc,b);pos+=n;left-=n}
 return {sha256:sha.digest('hex'),crc:(crc^MAX32)>>>0};
}
export function verifyArchive(path,entries){
 const fd=openSync(path,'r');
 try{
   const size=statSync(path).size,end=readAt(fd,22,size-22);
   if(end.readUInt32LE(0)!==0x06054b50||end.readUInt16LE(8)!==entries.length||end.readUInt16LE(10)!==entries.length||end.readUInt16LE(20)!==0)throw Error('Invalid ZIP end record');
   const dirSize=end.readUInt32LE(12),dirOffset=end.readUInt32LE(16);
   if(dirOffset+dirSize!==size-22)throw Error('ZIP directory boundary mismatch');
   let central=dirOffset,local=0;
   for(const e of entries){
     const n=Buffer.from(e.name),header=readAt(fd,46,central);
     if(!header.equals(centralHeader(n,e.crc,e.size,local))||!readAt(fd,n.length,central+46).equals(n))throw Error('ZIP central record mismatch: '+e.name);
     if(!readAt(fd,30,local).equals(localHeader(n,e.crc,e.size))||!readAt(fd,n.length,local+30).equals(n))throw Error('ZIP local record mismatch: '+e.name);
     const data=local+30+n.length,proof=digestRange(fd,data,e.size);
     if(proof.sha256!==e.sha256||proof.crc!==e.crc)throw Error('ZIP image byte verification failed: '+e.name);
     local=data+e.size;central+=46+n.length;
   }
   if(local!==dirOffset||central!==size-22)throw Error('Unexpected archive data');
   return true;
 }finally{closeSync(fd)}
}
export function buildZip(target,rows,title,{deferPublish=false}={}){
 if(existsSync(target))throw Error('Output already exists');
 const part=target+'.part',fd=openSync(part,'wx+'),entries=[];
 let pos=0;
 function add(name,content,row){
   const n=Buffer.from(name,'ascii'),offset=pos;let size=0,crc=MAX32;const sha=createHash('sha256');
   writeAt(fd,localHeader(n,0,0),pos);pos+=30;writeAt(fd,n,pos);pos+=n.length;
   const consume=b=>{if(pos+b.length>=MAX32)throw Error('ZIP32 size exceeded');writeAt(fd,b,pos);pos+=b.length;size+=b.length;sha.update(b);crc=updateCrc(crc,b)};
   if(content){consume(content)}
   else{
     const before=ordinaryFile(row.path);
     if(before.size!==row.bytes||before.mtimeMs!==row.mtimeMs)throw Error('Source changed before packing: '+row.name);
     const input=openSync(row.path,'r');
     try{const chunk=Buffer.alloc(128*1024);let count;while((count=readSync(input,chunk,0,chunk.length,null)))consume(chunk.subarray(0,count))}
     finally{closeSync(input)}
     const after=ordinaryFile(row.path);
     if(size!==row.bytes||after.size!==before.size||after.mtimeMs!==before.mtimeMs)throw Error('Source changed while packing: '+row.name);
   }
   crc=(crc^MAX32)>>>0;const sha256=sha.digest('hex');
   if(row?.sha256&&row.sha256!==sha256)throw Error('Eagle original SHA-256 mismatch: '+row.name);
   writeAt(fd,localHeader(n,crc,size),offset);
   entries.push({name,offset,size,crc,sha256});
 }
 try{
   add('index.html',Buffer.from(renderHtml(rows,title),'utf8'));
   for(const row of rows)add(row.entry,null,row);
   const start=pos;
   for(const e of entries){const n=Buffer.from(e.name);const h=centralHeader(n,e.crc,e.size,e.offset);writeAt(fd,h,pos);pos+=h.length;writeAt(fd,n,pos);pos+=n.length}
   const end=Buffer.alloc(22);end.writeUInt32LE(0x06054b50,0);end.writeUInt16LE(entries.length,8);end.writeUInt16LE(entries.length,10);end.writeUInt32LE(pos-start,12);end.writeUInt32LE(start,16);writeAt(fd,end,pos);fsyncSync(fd);
 }finally{closeSync(fd)}
 verifyArchive(part,entries);
 // Eagle must confirm the active library once more before publishing the verified ZIP.
 if(!deferPublish)publishVerifiedZip(part,target);
 const path=deferPublish?part:target;
 return {path,bytes:statSync(path).size,entries:entries.length,sha256Verified:true};
}
function publishVerifiedZip(part,target){
 if(existsSync(target))throw Error('Unexpected output collision');
 renameSync(part,target);
}
function config(){
 const read=p=>existsSync(p)?JSON.parse(readFileSync(p,'utf8')):{};
 return {...read(join(root,'config','local.example.json')),...read(join(root,'config','local.json'))};
}
async function eagleSession(){
 const endpoint=process.env.EAGLE_MCP_URL||config().eagleMcpUrl;
 if(!endpoint)throw Error('Eagle MCP URL missing');
 const app=await eagleArchiveRpc(endpoint,'get_app_info',{});
 if(!app?.libraryPath)throw Error('No active Eagle library');
 const rpc=createV3ReadbackRpc({eagleMcpUrl:endpoint,libraryPath:app.libraryPath});
 return {endpoint,app,rpc,confirm:async()=>{
   const current=await eagleArchiveRpc(endpoint,'get_app_info',{});
   if(!current?.libraryPath||!sameLibraryBinding(root,app.libraryPath,current.libraryPath))throw Error('Active Eagle library changed');
 }};
}
function ensureLibraryPath(file,app){
 const rel=relative(realpathSync(app.libraryPath),realpathSync(file));
 if(rel.startsWith('..')||isAbsolute(rel)||!rel.replaceAll('\\','/').startsWith('images/'))throw Error('Eagle file is outside the active library');
}
async function eagleProduct(id,session){
 const {app,rpc}=session,receiptPath=join(root,'data','runs','stable-'+id,'receipt.json');
 if(!existsSync(receiptPath))throw Error('No recorded product; specify an exact Eagle detail folder ID');
 const receipt=JSON.parse(readFileSync(receiptPath,'utf8'));
 if(receipt.productId!==id||!Array.isArray(receipt.images))throw Error('Invalid product receipt');
 const map=loadMap(root,id,receipt.images),job=loadJob(root,id);
 for(const bound of [map?.libraryPath,job?.libraryPath,receipt.navigationContext?.libraryPath].filter(Boolean))
   if(!sameLibraryBinding(root,bound,app.libraryPath))throw Error('Recorded Eagle library does not match the active library');
 const snapshot=await readCurrentEagleProduct({rpc,productId:id,images:receipt.images,rootName:receipt.archive?.rootName||null,productMap:map});
 const rows=snapshot.items.filter(x=>x.category==='detail').sort((a,b)=>(a.displayOrder??a.order)-(b.displayOrder??b.order));
 if(!snapshot.folders?.detailFolderId||!rows.length||rows.length!==snapshot.expected.detail||rows.some((x,i)=>(x.displayOrder??x.order)!==i+1))throw Error('Eagle detail sequence incomplete or ambiguous');
 for(const r of rows)ensureLibraryPath(r.filePath,app);
 return {title:id,source:'eagle-product',rows:rows.map(x=>({...x,path:x.filePath}))};
}
export function resolveDetailFolder(tree,folderId){
 const matches=[];
 function visit(nodes,parent){for(const node of nodes||[]){if(node.id===folderId)matches.push({node,parent});visit(node.children,node)}}
 const nodes=Array.isArray(tree)?tree:tree?.folders;
 if(!Array.isArray(nodes))throw Error('Invalid Eagle folder hierarchy');
 visit(nodes,null);
 if(matches.length!==1)throw Error('Eagle folder missing or ambiguous');
 const {node,parent}=matches[0];
 if(node.name==='详情页')return {folder:node,title:parent?.name||node.name};
 // Accept a product folder only when exactly one detail child exists.
 const details=(node.children||[]).filter(x=>x.name==='详情页');
 if(details.length!==1)throw Error('Select the exact detail folder or product containing one detail folder');
 return {folder:details[0],title:node.name};
}
export function folderSequence(items,folder,title,{nameOrder=false}={}){
 const visible=items.filter(x=>x?.isDeleted!==true);
 const byId=new Map();
 for(const x of visible){
   if(!x.id||byId.has(x.id)||!x.folders?.includes(folder.id))throw Error('Invalid Eagle detail folder membership');
   byId.set(x.id,x);
 }
 const mapped=parseFolderMap(folder.description);
 if(mapped){
   if(mapped.c!=='detail'||(/^\d{8,16}$/.test(title)&&mapped.pid!==title))throw Error('Eagle detail map identity conflict');
   const sorted=[...mapped.items].sort((a,b)=>a[0]-b[0]);
   if(!sorted.length||sorted.some(([n,id],i)=>n!==i+1||!byId.has(id)))throw Error('Incomplete Eagle detail map');
   const ids=new Set(sorted.map(x=>x[1]));
   if(visible.some(x=>!ids.has(x.id)))throw Error('Unmapped Eagle detail members; review before sharing');
   return sorted.map(([,id])=>byId.get(id));
 }
 const rows=visible.map(x=>({name:x.name+(x.name?.toLowerCase().endsWith('.'+x.ext?.toLowerCase())?'':'.'+x.ext),item:x}));
 return orderLocal(rows,{nameOrder}).map(r=>r.item);
}
async function eagleFolder(id,session,opts){
 const {rpc,app}=session;
 const {folder,title}=resolveDetailFolder(await rpc('folder_get',{getAllHierarchy:true,fullDetails:true}),id);
 const ordered=folderSequence(await listFolderItems(rpc,folder.id),folder,title,opts);
 const rows=[];
 for(const item of ordered){
   const proof=await hashEagleFile(item);ensureLibraryPath(proof.filePath,app);
   rows.push({name:item.name,path:proof.filePath,sha256:proof.sha256,bytes:proof.bytes,width:item.width,height:item.height});
 }
 return {title,rows,source:'eagle-folder'};
}
function collection(result,key){
 if(Array.isArray(result))return result;
 if(Array.isArray(result?.[key]))return result[key];
 throw Error('Unexpected Eagle selected '+key+' collection');
}
export function resolveSelectedDetail(tree,selectedFolders,selectedItems){
 const folders=collection(selectedFolders,'folders'),items=collection(selectedItems,'items');
 if(folders.length>1)throw Error('Several Eagle folders are selected; select one detail/product folder');
 if(items.some(item=>!item.id||item.isDeleted===true||!Array.isArray(item.folders)))throw Error('Invalid selected Eagle item membership');
 const candidates=item=>{
   const results=new Map();
   for(const id of item.folders){
     try{const found=resolveDetailFolder(tree,id);results.set(found.folder.id,found)}catch{}
   }
   return results;
 };
 if(folders.length===1){
   const found=resolveDetailFolder(tree,folders[0].id);
   if(items.some(item=>!candidates(item).has(found.folder.id)))throw Error('Selected items conflict with selected Eagle folder');
   return found;
 }
 if(!items.length)throw Error('No Eagle folder or detail item selected; select one or use --product / --eagle-folder');
 const common=candidates(items[0]);
 for(const item of items.slice(1)){const next=candidates(item);for(const id of common.keys())if(!next.has(id))common.delete(id)}
 if(common.size!==1)throw Error('Selected Eagle items do not identify one unambiguous detail folder');
 return common.values().next().value;
}
async function eagleSelected(session,opts){
 const {rpc}=session;
 const tree=await rpc('folder_get',{getAllHierarchy:true,fullDetails:true});
 const folders=await rpc('folder_get',{isSelected:true,fullDetails:true});
 const items=await rpc('item_get_selected',{fullDetails:true});
 const {folder}=resolveSelectedDetail(tree,folders,items);
 const source=await eagleFolder(folder.id,session,opts);
 return {...source,source:'eagle-selected'};
}
export function parseArgs(args){
 const mode=args[0],selected=mode==='--eagle-selected';
 if(!selected&&(args.length<2||!['--dir','--product','--eagle-folder'].includes(mode)||!args[1]||args[1].startsWith('--')))throw Error(usage);
 const value=selected?null:args[1],flags=args.slice(selected?1:2);
 if(flags.some(x=>!['--name-order','--check','--no-open'].includes(x))||new Set(flags).size!==flags.length||mode==='--product'&&flags.includes('--name-order'))throw Error(usage);
 if(mode==='--product'&&!/^\d{8,16}$/.test(value)||mode==='--eagle-folder'&&!/^[A-Za-z0-9_-]{8,64}$/.test(value))throw Error('Invalid source ID');
 return {mode,value,nameOrder:flags.includes('--name-order'),check:flags.includes('--check'),noOpen:flags.includes('--no-open')};
}
function launch(exe,args){
 return new Promise(resolve=>{
   try{const child=spawn(exe,args,{shell:false,detached:true,stdio:'ignore',windowsHide:false});
     child.once('error',e=>resolve({status:'failed',error:e.message}));
     child.once('spawn',()=>{child.unref();resolve({status:'launch_requested',pid:child.pid})});
   }catch(e){resolve({status:'failed',error:String(e.message||e)})}
 });
}
async function openDesktop(path){
 if(process.platform!=='win32')return {explorer:{status:'unsupported'},browser:{status:'unsupported'}};
 const windows=process.env.SystemRoot||'C:\\Windows';
 const explorer=await launch(join(windows,'explorer.exe'),['/select,'+path]);
 const browser=await launch(join(windows,'System32','rundll32.exe'),['url.dll,FileProtocolHandler',uploadUrl]);
 return {explorer,browser};
}
async function main(){
 const opts=parseArgs(process.argv.slice(2));
 let source,session;
 if(opts.mode==='--dir')source=localRows(opts.value,opts);
 else{session=await eagleSession();source=opts.mode==='--product'?await eagleProduct(opts.value,session):opts.mode==='--eagle-selected'?await eagleSelected(session,opts):await eagleFolder(opts.value,session,opts)}
 const rows=inspectRows(source.rows);
 if(session)await session.confirm();
 const bytes=rows.reduce((n,x)=>n+x.bytes,0);
 const summary={operation:'share',source:source.source,title:source.title,images:rows.length,gif:rows.filter(r=>r.ext==='.gif').length,sourceBytes:bytes,uploadUrl,uploaded:false,warnings:bytes>500000000||rows.some(r=>r.bytes>200000000)?['May exceed hosting service limits; check actual upload allowance']:[]};
 if(opts.check){console.log(JSON.stringify({...summary,status:'ready',checkOnly:true},null,2));return}
 const output=join(root,'output','mobile-share');
 // Refuse redirecting an output directory through a junction/symlink.
 const parent=join(root,'output');
 if(!existsSync(parent))mkdirSync(parent);
 ensureDir(parent);
 if(!existsSync(output))mkdirSync(output);
 ensureDir(output);
 const name=String(source.title).replace(/[<>:"/\\|?*\u0000-\u001f]/g,'-').replace(/[. ]+$/,'').slice(0,48)||'detail';
 const target=join(output,name+'-'+new Date().toISOString().replace(/[-:.TZ]/g,'')+'-'+randomUUID().slice(0,8)+'.zip');
 const pack=buildZip(target,rows,source.title,{deferPublish:!!session});
 if(session){await session.confirm();publishVerifiedZip(pack.path,target);pack.path=target;}
 const desktop=opts.noOpen?{status:'skipped'}:await openDesktop(target);
 console.log(JSON.stringify({...summary,status:'packaged',...pack,desktop},null,2));
}
if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url)){
 try{await main()}catch(e){console.log(JSON.stringify({operation:'share',status:'failed',error:String(e.message||e),uploaded:false},null,2));process.exitCode=2}
}
