// Logical long-image families. A shared physical item never changes its old name.
// Only the product folder description contains the logical order/identity.
const OPEN='[ECOM-LONG-MAP-V1]',CLOSE='[/ECOM-LONG-MAP-V1]';
const sha=x=>/^[a-f0-9]{64}$/.test(x||'');
const id=x=>typeof x==='string'&&/^[A-Za-z0-9_-]{8,64}$/.test(x);
const pid=x=>/^\d{8,16}$/.test(x||'');
const integer=x=>Number.isSafeInteger(x)&&x>0;
export function validateLongMap(map,productId){
 if(!map||map.v!==1||map.pid!==productId||!pid(productId)||!Array.isArray(map.families)||!map.families.length)
   throw Error('Invalid Eagle long map identity');
 const widths=new Set();
 for(const f of map.families){
   if(!integer(f.width)||f.width<32||f.width>8192||widths.has(f.width)||!sha(f.signature)||
      !Array.isArray(f.parts)||!f.parts.length)throw Error('Invalid Eagle long family');
   widths.add(f.width);
   const seen=new Map();
   for(let i=0;i<f.parts.length;i++){
     const p=f.parts[i],prefix=p.name?.match(/^(Tmall|Taobao)-/)?.[1];
     const expected=prefix+'-'+productId+'-detail-long-'+f.width+'w'+(f.parts.length>1?'-part'+(i+1):'');
     if(!prefix||p.name!==expected||!id(p.id)||typeof p.physicalName!=='string'||!p.physicalName||
       p.width!==f.width||!integer(p.height)||!integer(p.bytes)||!sha(p.sha256)||typeof p.reused!=='boolean')
       throw Error('Invalid logical long-image part');
     if(!p.reused&&p.physicalName!==p.name)throw Error('Imported long-image physical name mismatch');
     const proof=JSON.stringify([p.physicalName,p.width,p.height,p.bytes,p.sha256]);
     if(seen.has(p.id)&&seen.get(p.id)!==proof)throw Error('Conflicting shared long-image proof');
     seen.set(p.id,proof);
   }
 }
 return map;
}
export function parseLongMap(description,productId){
 const text=String(description||''),a=text.indexOf(OPEN),b=text.indexOf(CLOSE);
 if(a<0&&b<0)return null;
 if(a<0||b<a||text.indexOf(OPEN,a+OPEN.length)>=0||text.indexOf(CLOSE,b+CLOSE.length)>=0)
   throw Error('Ambiguous Eagle long map marker');
 return validateLongMap(JSON.parse(text.slice(a+OPEN.length,b).trim()),productId);
}
export function longFamilyForPlan(map,productId,plan){
 if(!map)return null;
 validateLongMap(map,productId);
 const f=map.families.find(x=>x.width===plan.width);
 if(!f)return null;
 if(f.signature!==plan.inputSignature||f.parts.length!==plan.names.length||
    f.parts.some((p,i)=>p.name!==plan.names[i]||p.height!==plan.partHeights[i]))
   throw Error('Persisted long map differs from current verified source plan');
 return f;
}
export function mergeLongFamily(description,productId,family){
 const text=String(description||''),existing=parseLongMap(text,productId);
 const old=existing?.families.find(x=>x.width===family.width);
 if(old&&JSON.stringify(old)!==JSON.stringify(family))throw Error('Conflicting existing Eagle long family; no overwrite');
 const map=validateLongMap({v:1,pid:productId,families:old?existing.families:[...(existing?.families||[]),family].sort((a,b)=>a.width-b.width)},productId);
 const block=OPEN+JSON.stringify(map)+CLOSE;
 if(!existing)return text+(text&&!text.endsWith('\n')?'\n':'')+block;
 const a=text.indexOf(OPEN),b=text.indexOf(CLOSE)+CLOSE.length;
 return text.slice(0,a)+block+text.slice(b);
}
export async function readLongFolder(rpc,folderId,productId){
 const raw=await rpc('folder_get',{ids:[folderId],fullDetails:true});
 const roots=Array.isArray(raw)?raw:raw?.folders;
 if(!Array.isArray(roots))throw Error('Long folder metadata unavailable');
 const matches=[];
 function walk(rows){for(const x of rows){if(x.id===folderId)matches.push(x);if(Array.isArray(x.children))walk(x.children)}}
 walk(roots);
 if(matches.length!==1||String(matches[0].name)!==productId)
   throw Error('Long folder identity not unique');
 return {description:String(matches[0].description||''),folder:matches[0]};
}
