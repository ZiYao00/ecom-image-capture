// Per-product logical image positions, independent from globally named Eagle assets.
import {readFileSync,writeFileSync,existsSync,mkdirSync,renameSync} from 'node:fs';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {validateHistoricalExclusion,assertPersistedMapExclusions} from './historical-source-evidence.mjs';
import {sameLibraryBinding} from './library-relocation.mjs';
const start='[ECOM-PRODUCT-MAP-V1]',end='[/ECOM-PRODUCT-MAP-V1]';
const pid=x=>/^\d{8,16}$/.test(String(x));
const eid=x=>typeof x==='string'&&/^[A-Za-z0-9_-]{8,64}$/.test(x);
export const mapPath=(root,id)=>join(root,'data','product-maps',String(id)+'.json');
export function validateMap(map,images=null){
 if(!map||map.schemaVersion!==1||map.platform!=='tmall'||!pid(map.productId)||
    !Array.isArray(map.slots)||!map.slots.length)throw Error('Invalid Eagle product map');
 const unique=new Set(),counts={main:0,detail:0};
 for(const s of map.slots){
  if(!s||!['main','detail'].includes(s.category)||!Number.isInteger(s.order)||s.order<1||
     !s.name?.startsWith('Tmall-'+map.productId+'-'+s.category+'-')||
     typeof s.sourceUrl!=='string'||!s.sourceUrl.startsWith('https://')||
     !['imported','reused','pending','excluded_noncontent'].includes(s.resolution)||
     (s.itemId!==null&&!eid(s.itemId))||
     (['pending','excluded_noncontent'].includes(s.resolution))!==(s.itemId===null)||
     (s.itemId&&!/^[a-f0-9]{64}$/.test(s.sha256||'')))
    throw Error('Invalid map slot '+s?.name);
  if(s.resolution==='excluded_noncontent'){
    validateHistoricalExclusion(s,s.exclusion);
    if(s.sha256!==null)throw Error('Non-content exclusion cannot have a physical digest');
  }else if(s.exclusion)throw Error('Unexpected historical exclusion on content position');
  const key=s.category+':'+s.order;if(unique.has(key))throw Error('Duplicate image position '+key);
  unique.add(key);counts[s.category]++;
 }
 for(const category of ['main','detail'])
  for(let i=1;i<=counts[category];i++)if(!unique.has(category+':'+i))throw Error('Noncontiguous order');
 if(images){
  if(images.length!==map.slots.length)throw Error('Map/receipt count disagreement');
  for(const x of images){
   const s=map.slots.find(s=>s.category===x.category&&s.order===x.order);
   if(!s||s.name!==x.name||s.sourceUrl!==x.url||
       (s.resolution==='excluded_noncontent'&&(x.verified===true||x.itemId||x.sha256||x.acknowledged)))
      throw Error('Map/receipt source conflict '+x.name);
  }
 }
 if(map.status!==(map.slots.every(x=>x.itemId||x.resolution==='excluded_noncontent')?'complete':'partial'))
  throw Error('Map status/slots disagree');
 return map;
}
export function makeMap(productId,images,{libraryPath=null,folders=null,exclusions=[]}={}){
 const excluded=new Map(exclusions.map(p=>[p.category+':'+p.order,p]));
 if(excluded.size!==exclusions.length||exclusions.some(p=>!images.some(x=>x.category===p.category&&x.order===p.order)))throw Error('Historical exclusion position not present');
 const slots=images.map(x=>{
  const p=excluded.get(x.category+':'+x.order);
  if(p){
    validateHistoricalExclusion(x,p);
    if(x.itemId||x.sha256||x.verified===true||x.acknowledged)throw Error('Cannot exclude verified content');
    return {category:x.category,order:x.order,name:x.name,sourceUrl:x.url,itemId:null,resolution:'excluded_noncontent',sha256:null,exclusion:p};
  }
  return {
  category:x.category,order:x.order,name:x.name,sourceUrl:x.url,
  itemId:x.verified&&x.itemId?x.itemId:null,
  resolution:x.verified&&x.itemId?(x.resolution==='reused'?'reused':'imported'):'pending',
  sha256:x.verified&&x.itemId?x.sha256:null
 };});
 return validateMap({schemaVersion:1,platform:'tmall',productId:String(productId),
  libraryPath,folders,status:slots.every(x=>x.itemId||x.resolution==='excluded_noncontent')?'complete':'partial',
  updatedAt:new Date().toISOString(),slots});
}
export function loadMap(root,id,images=null){
 const p=mapPath(root,id);if(!existsSync(p))return null;
 const map=JSON.parse(readFileSync(p,'utf8'));
 if(String(map.productId)!==String(id))throw Error('Map product mismatch');
 validateMap(map,images);assertPersistedMapExclusions(root,map);return map;
}
export function saveMap(root,map){
 validateMap(map);assertPersistedMapExclusions(root,map);
 const p=mapPath(root,map.productId),dir=join(root,'data','product-maps');
 if(existsSync(p)){
  const old=loadMap(root,map.productId);
  if(old.libraryPath&&map.libraryPath&&!sameLibraryBinding(root,old.libraryPath,map.libraryPath))
   throw Error('Eagle library mismatch across mappings');
  for(const prev of old.slots){
   const curr=map.slots.find(s=>s.category===prev.category&&s.order===prev.order);
   if(!curr||curr.sourceUrl!==prev.sourceUrl||curr.name!==prev.name||
      (prev.itemId&&(prev.itemId!==curr.itemId||prev.sha256!==curr.sha256))||
      (prev.resolution==='excluded_noncontent'&&JSON.stringify(prev.exclusion)!==JSON.stringify(curr.exclusion)))
    throw Error('Overwriting mapped source/identity is unsafe: '+prev.name);
  }
  if(JSON.stringify(old.slots)===JSON.stringify(map.slots))return {path:p,changed:false};
  mkdirSync(join(dir,'history'),{recursive:true});
  writeFileSync(join(dir,'history',map.productId+'-'+Date.now()+'-'+randomUUID().slice(0,6)+'.json'),
   JSON.stringify(old,null,2)+'\n',{flag:'wx'});
 }
 mkdirSync(dir,{recursive:true});
 const tmp=p+'.'+randomUUID().slice(0,6)+'.tmp';
 writeFileSync(tmp,JSON.stringify(map,null,2)+'\n',{flag:'wx'});
 renameSync(tmp,p);
 return {path:p,changed:true};
}
export function compactMap(map,category){
 validateMap(map);
 if(!['main','detail'].includes(category))throw Error('Invalid map category');
 const rows=map.slots.filter(s=>s.category===category&&s.resolution!=='excluded_noncontent').sort((a,b)=>a.order-b.order);
 return {v:1,pid:map.productId,c:category,
   items:rows.map((s,i)=>s.itemId?[i+1,s.itemId]:null).filter(Boolean)};
}
export function parseFolderMap(description){
 const value=String(description||''),a=value.indexOf(start),b=value.indexOf(end);
 if(a<0&&b<0)return null;
 if(a<0||b<a||value.indexOf(start,a+start.length)>=0||value.indexOf(end,b+end.length)>=0)
  throw Error('Ambiguous folder-map metadata');
 const map=JSON.parse(value.slice(a+start.length,b).trim());
 if(map.v!==1||!pid(map.pid)||!['main','detail'].includes(map.c)||
    !Array.isArray(map.items)||!map.items.every(x=>Array.isArray(x)&&x.length===2&&
      Number.isInteger(x[0])&&x[0]>0&&eid(x[1]))||
    new Set(map.items.map(x=>x[0])).size!==map.items.length)throw Error('Invalid folder-map metadata');
 return map;
}
export function embedFolderMap(description,map,category){
 const old=String(description||'');
 const block=start+'\n'+JSON.stringify(compactMap(map,category))+'\n'+end;
 const a=old.indexOf(start),b=old.indexOf(end);
 let next;
 if(a<0&&b<0)next=old?old.trimEnd()+'\n\n'+block:block;
 else{parseFolderMap(old);next=old.slice(0,a)+block+old.slice(b+end.length)}
 if(next.length>10000)throw Error('Folder description would exceed safety limit');
 return next;
}
