// Candidate-only verified Eagle source resolution. Read-only: no capture, stitch
// apply, database update, folder edits or historical receipt modifications.
import {existsSync,readFileSync,realpathSync} from 'node:fs';
import {join,resolve,relative,dirname,isAbsolute} from 'node:path';
import {fileURLToPath} from 'node:url';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {eagleArchiveRpc} from '../../scripts/eagle-archive.mjs';
import {createV3ReadbackRpc} from '../../scripts/v3-web-readback.mjs';
import {sameLibraryBinding} from '../../scripts/library-relocation.mjs';
import {listFolderItems,findVisibleFolderMember,hashEagleFile} from '../../scripts/eagle-current.mjs';

const root=resolve(dirname(fileURLToPath(import.meta.url)),'../..');
const pid=process.argv[2];
const read=p=>JSON.parse(readFileSync(p,'utf8'));
const norm=p=>resolve(p).toLowerCase();
const within=(base,p)=>{const rel=relative(base,p);return rel!==''&&rel!=='..'&&!rel.startsWith('..'+(process.platform==='win32'?'\\':'/'))&&!isAbsolute(rel)};
const cfg={...read(join(root,'config','local.example.json')),...(existsSync(join(root,'config','local.json'))?read(join(root,'config','local.json')):{})};
const endpoint=process.env.EAGLE_MCP_URL||cfg.eagleMcpUrl;
if(!/^\d{8,16}$/.test(pid||'')||!endpoint)throw Error('Invalid product or Eagle configuration');
const app=()=>eagleArchiveRpc(endpoint,'get_app_info',{});
const active=(await app())?.libraryPath;
if(!active)throw Error('No active Eagle library');
const raw=execFileSync(process.execPath,[join(root,'scripts','ecom.mjs'),'stitch-eagle',pid,'750','--check'],{cwd:root,encoding:'utf8',timeout:90000,windowsHide:true,maxBuffer:2*1024*1024});
const wrap=JSON.parse(raw),result=wrap.result;
if(result?.status!=='already_complete'||result.productId!==pid||result.partCount!==1||result.existing?.length!==1||!result.marker)
  throw Error('Unique verified existing single-part long image and historical marker required');
const marker=realpathSync(result.marker);
if(!within(join(root,'data','stitch-eagle',pid),marker))throw Error('Receipt outside product scope');
const bytes=readFileSync(marker),rec=JSON.parse(bytes.toString('utf8')),part=rec.parts?.[0],existing=result.existing[0];
if(rec.status!=='complete'||rec.productId!==pid||rec.folderId!==result.folderId||rec.parts.length!==1||
   part.status!=='verified'||part.itemId!==existing.id||part.sha256!==existing.sha256||
   part.bytes!==existing.bytes||part.width!==existing.width||part.height!==existing.height)
  throw Error('Historical receipt disagrees with verified current part');
const stored=dirname(dirname(dirname(resolve(part.eaglePath))));
if(!sameLibraryBinding(root,stored,active))throw Error('No verified old/current library binding');
const rpc=createV3ReadbackRpc({eagleMcpUrl:endpoint,libraryPath:active});
const member=findVisibleFolderMember(await listFolderItems(rpc,result.folderId),part.itemId,result.folderId);
if(!member||member.name!==(existing.physicalName||existing.name)||member.width!==part.width||member.height!==part.height)
  throw Error('Verified member changed during source readback');
const proof=await hashEagleFile(member);
if(!within(realpathSync(active),proof.filePath)||proof.sha256!==part.sha256||proof.bytes!==part.bytes)
  throw Error('Current source identity differs from historical receipt');
if(norm((await app())?.libraryPath||'.')!==norm(active))throw Error('Active library changed during readback');
if(createHash('sha256').update(readFileSync(marker)).digest('hex')!==createHash('sha256').update(bytes).digest('hex'))
  throw Error('Historical receipt changed during readback');
console.log(JSON.stringify({product_id:pid,input_mode:'eagle_live_read_only',
  receipt:relative(root,marker),receipt_sha256:createHash('sha256').update(bytes).digest('hex'),
  item_id:member.id,folder_id:result.folderId,source:proof.filePath,source_sha256:proof.sha256,
  bytes:proof.bytes,width:part.width,height:part.height,library_relocated:norm(stored)!==norm(active),
  old_library:stored,active_library:active}));
