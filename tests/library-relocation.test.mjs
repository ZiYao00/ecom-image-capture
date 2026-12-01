import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,mkdirSync,statSync,writeFileSync,renameSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {tmpdir} from 'node:os';
import {createHash} from 'node:crypto';
import {sameLibraryBinding,validateRenameRows} from '../scripts/library-relocation.mjs';
const oldRows=Array.from({length:40},(_,i)=>({id:'IMAGE'+String(i).padStart(8,'0'),name:'name'+i,size:10,signature:'physical-'+i,sha256:'a'.repeat(64)}));
test('same-parent relocation requires exact retained physical identities and explicitly enumerated missing IDs',()=>{
 const retained=oldRows.slice(0,39).map(x=>({...x})),missing=[oldRows[39].id];
 assert.equal(validateRenameRows(oldRows,retained,missing).matched,39);
 assert.throws(()=>validateRenameRows(oldRows,retained),/evidence differs/);
 assert.throws(()=>validateRenameRows(oldRows,[{...retained[0],signature:'changed'},...retained.slice(1)],missing),/changed=1/);
 assert.throws(()=>validateRenameRows(oldRows,oldRows.slice(0,2),oldRows.slice(2).map(x=>x.id)),/evidence differs/);
});
test('relocation aliases require recorded completion, absent old root and identical live root identity',()=>{
 const root=mkdtempSync(join(tmpdir(),'ecom-library-binding-')),from=join(root,'old.library'),to=join(root,'new.library');
 mkdirSync(to);assert.equal(sameLibraryBinding(root,from,to),false);assert.equal(sameLibraryBinding(root,to,to),true);
 const st=statSync(to,{bigint:true}),rootIdentity={dev:String(st.dev),ino:String(st.ino),birthtimeNs:String(st.birthtimeNs)};
 const folder=join(root,'data','reconciliations');mkdirSync(folder,{recursive:true});
 const hash=createHash('sha256').update(JSON.stringify([resolve(from).toLowerCase(),resolve(to).toLowerCase()])).digest('hex');
 const proof={schemaVersion:1,status:'complete',from,to,matched:40,changed:0,rootIdentity};
 const file=join(folder,'library-rename-'+hash+'.json');
 writeFileSync(file,JSON.stringify({...proof,status:'prepared'}));assert.equal(sameLibraryBinding(root,from,to),false);
 writeFileSync(file,JSON.stringify(proof));assert.equal(sameLibraryBinding(root,from,to),true);
 mkdirSync(from);assert.equal(sameLibraryBinding(root,from,to),false);
 renameSync(from,join(root,'other.library'));renameSync(to,join(root,'prior.library'));mkdirSync(to);
 assert.equal(sameLibraryBinding(root,from,to),false);
});
