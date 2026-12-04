#!/usr/bin/env node
// Stable Tmall capture: one Chrome product tab, adaptive image loading, one Eagle batch,
// then direct copies of verified local images. Original benchmark files remain untouched.
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { readFileSync, existsSync, mkdirSync, writeFileSync, copyFileSync, statSync, renameSync, constants } from 'node:fs';
import {createHash} from 'node:crypto';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { performance } from 'node:perf_hooks';
import { chromeConnection } from './chrome-connection.mjs';
import {createBrowserResponseScope,browserResponseConnection,collectBrowserResponses} from './browser-response.mjs';
import { reconcileEagleItems } from './eagle-reconcile.mjs';
import {repairCopyState} from './recovery-core.mjs';
import {captureSummary,updateProduct,readRegistry,acquireProductLock} from './capture-store.mjs';
import {resolveOutputRoot,classifyObservedSource,projectCompleteSnapshot,normalizeCdnImageVariant as normalize,assessBrowserDeliverySelection} from './capture-policy.mjs';
import {generateDetailPreview} from './html-preview.mjs';
import {archiveEagleProduct, ensureEagleProductFolders, ECOM_ARCHIVE_ROOT, eagleArchiveRpc} from './eagle-archive.mjs';
import {storageModeFromConfig, eagleOnlyReceiptState} from './storage-mode.mjs';
import {stitchEagleProduct} from './stitch-eagle-core.mjs';
import {evaluateInNavigatedTab,canResumeDetachedNavigation} from './chrome-navigation.mjs';
import {preflightSourceMetadata} from './v3-prefetch.mjs';
import {hashEagleFile,verifyEaglePhysicalFile,readCurrentEagleProduct} from './eagle-current.mjs';
import {makeMap,saveMap,compactMap} from './eagle-product-map.mjs';
import {mirrorEagleMap} from './eagle-map-mirror.mjs';
import {processV3ImportedImages,eagleV2GetById} from './v3-eagle-import.mjs';
import {visibleEagleItemCount,syncV3StitchPartsToIndex,assertFingerprintInventory,refreshFingerprintIndex,listWebApiItems,openFingerprintDatabase} from './v3-fingerprint.mjs';
import {createV3ReadbackRpc} from './v3-web-readback.mjs';
import {syncIndustryAfterProductComplete} from './industry-eagle.mjs';
import {classifyProductTitle,isConfidentClassification} from './industry-core.mjs';
import {assertIndustryMigrationNotActive} from './eagle-industry-move.mjs';
import {holdWorkflowLock} from './workflow-lock.mjs';
import {assertIsolatedSelection} from './batch-isolation.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
// CDN variant normalization is shared with the browser-observation policy.
const isCdn = u => /^https:\/\/(?:[a-z0-9-]+\.)*(?:alicdn\.com|taobaocdn\.com|tbcdn\.cn)\//i.test(u);
const isPlatform = u => /!!600000000\d+/.test(u) || /\/600000000\d+\//.test(u);
// Note on image identity: URLs look like
//   /imgextra/i4/2214789435593/O1CN01abc_!!2214789435593.jpg
// where 2214789435593 is the SELLER id and is identical for every image of that shop.
// Never dedup on the numeric segment or on !!<number>; that collapses the whole gallery.
// Dedup uses normalize(), which only strips CDN size/quality suffixes and leaves
// ~crop,x,y,w,h~ segments intact so long images split into parts stay separate.
const cleanUrl = value => {
  if (typeof value !== 'string') return '';
  let s = value.trim().replace(/&amp;/g, '&');
  if (s.startsWith('//')) s = 'https:' + s;
  return isCdn(s) ? s : '';
};
const unique = (images, type) => {
  const seen = new Set(), output = [];
  for (const im of images) {
    // Main images have always been normalized; keep that behaviour unchanged.
    const url = type === 'main' ? normalize(cleanUrl(im.url)) : cleanUrl(im.url);
    if (!url || (type === 'detail' && (isPlatform(url)||
      classifyObservedSource(im,type).validity==='noncontent'))) continue;
    // Detail images repeat as CDN size/quality variants of one file. Normalize only the
    // known size suffix for the dedup key; keep the exact loaded URL for download.
    // ~crop,x,y,w,h~ segments are distinct parts of a long image and MUST NOT collapse.
    const key = type === 'detail' ? normalize(url) : url;
    if (seen.has(key)) continue;
    seen.add(key);
    output.push({ url, category: type, order: output.length + 1 });
  }
  return output;
};
const readCfg = filename => {
  const path = join(root, 'config', filename);
  return existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : {};
};
const config = { ...readCfg('local.example.json'), ...readCfg('local.json') };
const started = performance.now(), ms = () => Math.round(performance.now() - started);
const receiptSave = (path, data) => {
  const tmp = path + '.tmp';
  writeFileSync(tmp, JSON.stringify(data, null, 2) + '\n', 'utf8');
  renameSync(tmp, path);
};
function copyAssets(receipt, destRoot) {
  let copied = 0, errors = [];
  const id = receipt.productId;
  for (const item of receipt.images || []) {
    if (!item.verified || !item.filePath || !existsSync(item.filePath)) {
      errors.push('Missing verified Eagle file ' + item.category + '-' + item.order);
      continue;
    }
    const ext = String(item.ext || 'jpg').toLowerCase().replace(/[^a-z0-9]/g, '') || 'jpg';
    const dest = join(destRoot, id, item.category, String(item.order).padStart(2, '0') + '.' + ext);
    try {
      mkdirSync(dirname(dest), { recursive: true });
      if (existsSync(dest)) {
        const hash=p=>createHash('sha256').update(readFileSync(p)).digest('hex');
        if (hash(dest)!==hash(item.filePath)) throw Error('Destination content conflict');
      } else {
        copyFileSync(item.filePath, dest, constants.COPYFILE_EXCL);
      }
      if (statSync(dest).size === 0 || statSync(dest).size !== statSync(item.filePath).size) throw Error('Copy invalid');
      copied++;
    } catch (e) {
      errors.push(item.category + '-' + item.order + ': ' + e.message);
    }
  }
  return { copied, errors, destination: join(destRoot, id) };
}
if (args[0] === '--self-test') {
  const examples = [
    ['https://gw.alicdn.com/imgextra/O1CN001.jpg_q50.jpg_.webp', true, 'https://gw.alicdn.com/imgextra/O1CN001.jpg'],
    ['https://img.alicdn.com/imgextra/i2/12345678/A.jpg', true, 'https://img.alicdn.com/imgextra/i2/12345678/A.jpg'],
    ['https://img.alicdn.com/imgextra/i2/O1CN_x_!!6000000002222-2-tps-12-12.png', true, 'https://img.alicdn.com/imgextra/i2/O1CN_x_!!6000000002222-2-tps-12-12.png'],
    ['data:image/png;base64,abc', false, ''],
    ['https://example.com/image.jpg', false, '']
  ];
  for (const [u, expected, result] of examples) {
    if (!!cleanUrl(u) !== expected) throw Error('CDN parser self-test failed');
    if (normalize(cleanUrl(u)) !== result) throw Error('Normalization self-test failed');
  }
  if (unique([{url:examples[0][0]},{url:examples[0][2]},{url:examples[1][0]}], 'main').length !== 2)
    throw Error('Main dedup self-test failed');
  if (unique([{url:examples[1][0]},{url:examples[2][0]}], 'detail').length !== 1)
    throw Error('Platform filter self-test failed');
  // Same asset at two CDN sizes must collapse; two ~crop~ segments of one long image must not.
  const detA   = 'https://img.alicdn.com/imgextra/i1/2222848616311/O1CN018Kt2HJ1wUUj9Yqs6M~crop,0,0,790,1580~_!!2222848616311.jpg';
  const detB   = 'https://img.alicdn.com/imgextra/i1/2222848616311/O1CN018Kt2HJ1wUUj9Yqs6M~crop,0,1580,790,150~_!!2222848616311.jpg';
  const sizeA  = 'https://img.alicdn.com/imgextra/i4/2214789435593/O1CN01abc_!!2214789435593.jpg_800x800.jpg';
  const sizeB  = 'https://img.alicdn.com/imgextra/i4/2214789435593/O1CN01abc_!!2214789435593.jpg_q90.jpg_.webp';
  if (unique([{url:detA},{url:detB}], 'detail').length !== 2)
    throw Error('Crop-segment self-test failed: long-image parts must stay separate');
  if (unique([{url:sizeA},{url:sizeB}], 'detail').length !== 1)
    throw Error('Size-variant self-test failed: same asset must collapse');
  const pixelUrl='https://img.alicdn.com/imgextra/placeholder.gif';
  const pixel={url:pixelUrl,currentSrc:pixelUrl,width:1,height:1,complete:true};
  if(unique([pixel,{url:detA}], 'detail').length!==1||unique([pixel], 'main').length!==1||
     unique([{...pixel,complete:false}], 'detail').length!==1||
     unique([{...pixel,currentSrc:detA}], 'detail').length!==1||
     unique([{...pixel,width:0,height:0}], 'detail').length!==1)
    throw Error('Only confirmed loaded detail pixels may be excluded');
  console.log('PASS: URL parsing, deduplication, platform filter, crop segments, size variants, one-pixel detail exclusion');
  process.exit(0);
}
if (args[0] === '--help' || args.length < 1) {
  console.log('node scripts/capture.mjs "<complete Tmall item URL>" ["<output root>"]');
  console.log('node scripts/capture.mjs --copy-only <itemId> ["<output root>"]');
  console.log('node scripts/capture.mjs --resume-existing <itemId> ["<output root>"]');
  console.log('node scripts/capture.mjs --resume-detached-navigation "<complete original Tmall item URL>" # one-time zero-write recovery; legacy alias uses unified engine');
  console.log('node scripts/capture.mjs --resume-detached-navigation-v3 "<complete original Tmall item URL>" # one-time zero-write recovery (unified engine)');
  console.log('node scripts/capture.mjs --dry-run "<complete Tmall item URL>" # scan and metadata preflight only; no Eagle or receipt writes');
  console.log('node scripts/capture.mjs --dry-run-browser-responses "<complete Tmall item URL>" # staged response proof only; no Eagle or receipt writes');
  console.log('node scripts/capture.mjs --self-test');
  process.exit(args[0] === '--help' ? 0 : 2);
}
if (args[0] === '--copy-only') {
  const id = args[1];
  if (!/^[0-9]{8,16}$/.test(id || '')) throw Error('Need product ID');
  holdWorkflowLock(root);acquireProductLock(root,id);
  const path = join(root, 'data', 'runs', 'stable-' + id, 'receipt.json');
  const receipt = JSON.parse(readFileSync(path, 'utf8'));
  const indexed=readRegistry(root).products[id];
  const dest=resolveOutputRoot(root,args[2]||(indexed?.outputDir?dirname(indexed.outputDir):null),config.outputRoot);
  if(indexed?.outputDir&&resolve(indexed.outputDir)!==resolve(dest,id))
    throw Error('Requested copy output differs from the recorded product outputDir');
  const copy = copyAssets(receipt, resolve(dest));
  // Exporting temporary/local copies does not change the original capture mode.
  receipt.lastExportAt=new Date().toISOString();
  Object.assign(receipt,repairCopyState(receipt,copy));
  receipt.localStatus=copy.copied===receipt.images.length&&!copy.errors.length?'complete':'incomplete';
  if(receipt.phase==='success'){ 
    try{receipt.postprocess={...receipt.postprocess,html:generateDetailPreview(join(copy.destination,'detail'),{productId:id})};}
    catch(e){receipt.postprocess={...receipt.postprocess,html:{status:'failed',error:String(e.message||e)}};}
  }
  receiptSave(path, receipt);
  await updateProduct(root,captureSummary(receipt,{outputDir:copy.destination}),{allowSuccessDowngrade:true});
  console.log(JSON.stringify({ status:receipt.phase, ...copy }, null, 2));
  process.exit(receipt.phase==='success' ? 0 : 2);
}
const responseCheck = args[0] === '--dry-run-browser-responses';
const dryRun = args[0] === '--dry-run'||responseCheck;
const resumeExisting = args[0] === '--resume-existing';
const resumeDetached = ['--resume-detached-navigation','--resume-detached-navigation-v3'].includes(args[0]);
// One engine for all original-image writes. Old flags and the on-disk
// captureVersion marker are compatibility identifiers, not an engine switch.
const explicitV3 = args[0]==='--v3';
const v3Capture = !dryRun;
if(!dryRun&&Number(process.versions.node.split('.')[0])<24)
  throw Error('Node >=24 required for the unified capture engine');
if (resumeExisting && !/^[0-9]{8,16}$/.test(args[1] || ''))
  throw Error('Resume requires a product ID');
if(((dryRun||resumeDetached)&&args.length!==2)||(resumeExisting&&args.length>3)||(explicitV3&&(args.length<2||args.length>3))||(!dryRun&&!resumeExisting&&!resumeDetached&&!explicitV3&&args.length>2))
  throw Error('Unexpected arguments; use --help');
const url = new URL(resumeExisting ? 'https://detail.tmall.com/item.htm?id=' + args[1] : ((dryRun||explicitV3||resumeDetached) ? args[1] : args[0]));
const productId = url.searchParams.get('id');
if (url.protocol !== 'https:' || url.hostname !== 'detail.tmall.com' ||
    url.pathname !== '/item.htm' || !/^[0-9]{8,16}$/.test(productId || ''))
  throw Error('Only a valid detail.tmall.com/item.htm product URL is accepted');
if(!dryRun){holdWorkflowLock(root);assertIndustryMigrationNotActive(root);acquireProductLock(root,productId);}
const indexedBefore=readRegistry(root).products[productId];
const explicitRoot=resumeDetached?(indexedBefore?.outputDir?dirname(indexedBefore.outputDir):null):resumeExisting?(args[2]||(indexedBefore?.outputDir?dirname(indexedBefore.outputDir):null)):(explicitV3?args[2]:args[1]);
const destRoot=dryRun?null:resolveOutputRoot(root,explicitRoot,config.outputRoot);
if(!dryRun && indexedBefore?.status==='success')throw Error('Already completed in captures.json; do not duplicate Eagle import');
if(!dryRun&&indexedBefore?.outputDir&&resolve(indexedBefore.outputDir)!==resolve(destRoot,productId))
  throw Error('Existing registry output directory differs from requested output');
const baseChromeLink = chromeConnection(root, config);
const browserResponseEnabled=dryRun&&responseCheck;
if(browserResponseEnabled&&baseChromeLink.mode!=='project')throw Error('Browser response trial requires dedicated project Chrome');
const responseScope=browserResponseEnabled?createBrowserResponseScope(root,productId):null;
const chromeLink=responseScope?browserResponseConnection(root,baseChromeLink,responseScope):baseChromeLink;
const eagleUrl = process.env.EAGLE_MCP_URL || config.eagleMcpUrl;
if (!dryRun && !eagleUrl) throw Error('Eagle MCP URL missing');
const dir = join(root, 'data', 'runs', 'stable-' + productId);
const receiptPath = join(dir, 'receipt.json');
let previous = null, navigationResume = null, navigationContext = null;
if(!dryRun){
  const currentApp=await eagleArchiveRpc(eagleUrl,'get_app_info',{});
  if(!currentApp?.libraryPath)throw Error('No active Eagle library for capture');
  const libraryPath=resolve(currentApp.libraryPath).toLowerCase();
  if(process.env.ECOM_BATCH_LIBRARY&&resolve(process.env.ECOM_BATCH_LIBRARY).toLowerCase()!==libraryPath)
    throw Error('Batch Eagle library identity changed before navigation');
  navigationContext={engine:v3Capture?'v3':'v2',browserMode:baseChromeLink.mode,browserEndpoint:baseChromeLink.url??null,
    profile:baseChromeLink.profile??null,inputSha256:createHash('sha256').update(args[resumeDetached||explicitV3?1:0]).digest('hex'),libraryPath};
}
if(resumeDetached){
  if(!['project','shared'].includes(baseChromeLink.mode)||!existsSync(receiptPath))throw Error('Detached recovery requires an existing receipt and identified Chrome connection');
  const bytes=readFileSync(receiptPath),old=JSON.parse(bytes);
  const priorEngine=old.captureVersion==='v3.1-experimental'?'v3':'v2';
  if(!canResumeDetachedNavigation(old,indexedBefore,{productId,skuId:url.searchParams.get('skuId'),engine:priorEngine},
    {binding:{...navigationContext,engine:priorEngine},allowLegacy:!process.env.ECOM_WORKFLOW_LEASE}))
    throw Error('Detached recovery blocked: prior zero-write navigation proof is incomplete');
  if(!indexedBefore?.outputDir||old.storageMode!==storageModeFromConfig(config)||old.autoStitchEnabled!==(config.autoStitch!==false))
    throw Error('Detached recovery blocked: storage or postprocess configuration changed');
  const backup=join(dir,'receipt-before-detached-navigation.json');
  if([backup,join(root,'data','product-maps',productId+'.json'),join(root,'data','v3-jobs',productId+'.json'),
      join(root,'data','v3-jobs',productId+'.events.jsonl')].some(p=>existsSync(p)))
    throw Error('Detached recovery blocked: prior recovery, map or V3 evidence exists');
  const folders=await eagleArchiveRpc(eagleUrl,'folder_get',{getAllHierarchy:true,fullDetails:true});
  const roots=Array.isArray(folders)?folders:folders?.folders;
  if(!Array.isArray(roots))throw Error('Detached recovery blocked: cannot verify Eagle folder hierarchy');
  const hasProduct=nodes=>nodes.some(f=>f?.name===productId||hasProduct(f?.children||[]));
  if(hasProduct(roots))throw Error('Detached recovery blocked: an Eagle product folder already exists');
  // Preserve the original bytes before beginning a single new navigation. A prior
  // backup is a durable one-time guard even if this invocation is interrupted.
  writeFileSync(backup,bytes,{flag:'wx'});
  navigationResume={originalReceipt:backup,originalReceiptSha256:createHash('sha256').update(bytes).digest('hex'),
    startedAt:new Date().toISOString(),reason:'zero_write_new_page_frame_detached'};
}
if (resumeExisting) {
  if (!existsSync(receiptPath)) throw Error('No existing failed run to resume');
  const original=readFileSync(receiptPath);
  previous = JSON.parse(original.toString('utf8'));
  if (previous.productId !== productId || previous.phase !== 'incomplete_before_eagle' ||
      previous.eagle !== 'not_called' || !previous.leftPageOpen ||
      !Array.isArray(previous.images)||previous.images.length||previous.copied!==0||
      previous.folderIds||previous.eagleBatches||previous.v3Job||previous.archive||previous.productMap||previous.postprocess||
      previous.captureVersion&&previous.captureVersion!=='v3.1-experimental')
    throw Error('Resume blocked: retained-page zero-write evidence incomplete');
  if(previous.navigationContext&&['libraryPath','browserMode','browserEndpoint','profile'].some(k=>(previous.navigationContext[k]??null)!==(navigationContext[k]??null)))
    throw Error('Resume blocked: browser or library binding changed');
  if((indexedBefore?.skuId??null)!==(previous.skuId??null)||!indexedBefore?.outputDir||
      previous.storageMode!==storageModeFromConfig(config)||previous.autoStitchEnabled!==(config.autoStitch!==false))
    throw Error('Resume blocked: recorded SKU, output or delivery configuration changed');
  const backup=join(dir,'receipt-before-retained-page-resume.json');
  if([backup,join(root,'data','product-maps',productId+'.json'),join(root,'data','v3-jobs',productId+'.json'),join(root,'data','v3-jobs',productId+'.events.jsonl')].some(p=>existsSync(p)))
    throw Error('Resume blocked: prior recovery, map or journal exists');
  const folders=await eagleArchiveRpc(eagleUrl,'folder_get',{getAllHierarchy:true,fullDetails:true});
  const roots=Array.isArray(folders)?folders:folders?.folders;
  const hasProduct=nodes=>nodes.some(f=>f?.name===productId||hasProduct(f?.children||[]));
  if(!Array.isArray(roots)||hasProduct(roots))throw Error('Resume blocked: existing or unknown Eagle product folder');
  writeFileSync(backup,original,{flag:'wx'});
  navigationContext.inputSha256=previous.navigationContext?.inputSha256||createHash('sha256').update(indexedBefore.url||url.href).digest('hex');
  navigationResume={originalReceipt:backup,originalReceiptSha256:createHash('sha256').update(original).digest('hex'),startedAt:new Date().toISOString(),reason:'retained_page_zero_write'};
} else if (!dryRun && !resumeDetached && [receiptPath,join(root,'data','product-maps',productId+'.json'),join(root,'data','v3-jobs',productId+'.json'),join(root,'data','v3-jobs',productId+'.events.jsonl')].some(p=>existsSync(p))) {
  throw Error('Existing receipt, map or journal. Do not repeat Eagle import; inspect evidence or use --copy-only.');
}
if(!dryRun)mkdirSync(dir, { recursive:true });
const skuId = resumeExisting ? previous.skuId : (url.searchParams.get('skuId') || null);
const receipt = resumeExisting ? {
  ...previous, skuId, phase:'resuming_existing_page', images:[],errors:[],copied:0,
  captureVersion:'v3.1-experimental',navigationContext,navigationResume
} : {
  productId, skuId, phase:'started', eagle:'not_called', images:[],
  ...(v3Capture?{captureVersion:'v3.1-experimental'}:{}),
  ...(navigationResume?{navigationResume}:{}),
  ...(navigationContext?{navigationContext}:{}),
  timings:{}, errors:[], copied:0
};
receipt.storageMode=receipt.storageMode||storageModeFromConfig(config);
receipt.autoStitchEnabled = config.autoStitch !== false;
if (resumeExisting) {delete receipt.debug;delete receipt.sourcePreflight;delete receipt.browserResponses;}
const save = () => {if(!dryRun)receiptSave(receiptPath, receipt)};
const mark = label => {receipt.timings[label] = ms();save();};
save();
if(!dryRun)await updateProduct(root,captureSummary(receipt,{url:resumeExisting?(indexedBefore?.url||url.href):url.href,outputDir:resolve(destRoot,productId)}));
let proc, ownPage = null, pageWasLeftOpen = resumeExisting, seq = 1;
const pending = new Map();
const rejectAll = msg => {
  for (const p of pending.values()) { clearTimeout(p.timer);p.reject(Error(msg)); }
  pending.clear();
};
function chromeRpc(method, params = {}, timeout = 20000) {
  return new Promise((resolve,reject) => {
    const id = seq++;
    const timer = setTimeout(() => {pending.delete(id);reject(Error('Chrome RPC timeout: '+method))},timeout);
    pending.set(id,{resolve,reject,timer});
    proc.stdin.write(JSON.stringify({jsonrpc:'2.0',id,method,params})+'\n');
  });
}
async function chrome(name, parameters = {}, timeout=90000) {
  const output = await chromeRpc('tools/call',{name,arguments:parameters}, timeout);
  if (output?.isError) throw Error(name + ': ' + JSON.stringify(output.content).slice(0,700));
  return (output?.content||[]).filter(x=>x.type==='text').map(x=>x.text).join('\n');
}
function parseObject(str) {
  const left = str.indexOf('{'), right = str.lastIndexOf('}');
  if (left < 0 || right <= left) throw Error('No valid browser JSON');
  return JSON.parse(str.slice(left,right+1));
}
// Page-side scanner. Dynamic image list + adaptive waiting; no fixed document height,
// image number, or expectation of a particular network loading time.
function scanProduct() {
  return (async () => {
    const sleep = t => new Promise(ok => setTimeout(ok,t));
    const maxTimeMs = 100000; // Safety bound, NOT a fixed wait.
    const started = Date.now();
    const mainSel = 'img[class*="thumbnailPic"]';
    const detailSel = '#imageTextInfo-content .descV8-container img'; // Includes richImg and singleImage; do not prefer platform-only selector.
    const detailAnySel = '#imageTextInfo-content img, [class*="descV8"] img, #J_DivItemDesc img';
    const cdnPattern = /^https?:\/\/(?:[a-z0-9-]+\.)*(?:alicdn\.com|taobaocdn\.com|tbcdn\.cn)\//i;
    const platformPattern = /!!600000000\d+|\/600000000\d+\//;
    // Valid external certification images are informational, not Tmall merchant CDN assets.
    const certificatePattern = /^https:\/\/oss\.gds\.org\.cn\/userfile2\/Product\/Voucher\/Images\//i;
    const isCertificationImage = el => [el.currentSrc,el.getAttribute('src'),el.src]
      .filter(Boolean).some(x=>certificatePattern.test(x));
    const imgUrl = el => {
      const srcset = el.getAttribute('srcset') || '';
      const candidates = [
        el.getAttribute('data-original'),el.getAttribute('data-src'),
        el.getAttribute('data-ks-lazyload'),el.getAttribute('data-lazyload'),
        el.getAttribute('data-lazy'),el.getAttribute('data-img'),
        el.currentSrc,el.getAttribute('src'),el.src,
        srcset ? srcset.split(',')[0]?.trim().split(/\s+/)[0] : ''
      ].filter(Boolean);
      for (let x of candidates) {
        if (x.startsWith('//'))x='https:'+x;
        if (cdnPattern.test(x))return x;
      }
      return '';
    };
    const mainEls = () => [...document.querySelectorAll(mainSel)];
    const detailEls = () => {
      const preferred=[...document.querySelectorAll(detailSel)];
      return preferred.length ? preferred : [...document.querySelectorAll(detailAnySel)];
    };
    const detailRegion=()=>document.querySelector('#imageTextInfo-content') ||
      document.querySelector('[class*="descV8-container"]') ||
      document.querySelector('[class*="descV8"]');
    const isMerchantUrl = u => !!u && !platformPattern.test(u);
    const countReady=els=>els.filter(e=>isMerchantUrl(imgUrl(e))).length;
    const signature=els=>els.map(el=>imgUrl(el)).join('|');
    const canSee = el => {
      const r=el.getBoundingClientRect();
      return r.width>0 && r.height>0;
    };
    // Activate the explicit detail tab when it exists. Does not navigate away.
    let detailClicked=false;
    const clickDetail=()=>{
      const labels=[...document.querySelectorAll('span,a,button,[role="tab"],div')].filter(el=>
        el.children.length<3 && (el.textContent||'').trim()==='图文详情' && canSee(el));
      const button=labels.find(el=>el.matches('button,a,[role="tab"]')) ||
        labels.map(el=>el.closest('button,a,[role="tab"],[class*="tab"],[class*="Tab"]')||el)
          .find(canSee);
      if(button){button.click();detailClicked=true;return true;}
      return false;
    };
    if (countReady(detailEls())===0) {
      clickDetail();
      await sleep(500);
    }
    let area=detailRegion();
    if (area) {
      area.scrollIntoView({block:'start',behavior:'instant'});
      await sleep(450);
    }
    let position=0,stable=0,tailPass=0,lastSig='',lastHeight=0;
    let lastProgress=Date.now(),peakReady=0,peakNodes=0,scrollMoves=0;
    const unresolvedImageIndices=[];
    const totalTime=()=>Date.now()-started;
    // Iterate image DOM nodes dynamically. A new item appended by lazy loading gets visited.
    while(totalTime()<maxTimeMs) {
      const imgs=detailEls();
      if (imgs.length > peakNodes || countReady(imgs) > peakReady) {
        peakNodes=Math.max(peakNodes,imgs.length);
        peakReady=Math.max(peakReady,countReady(imgs));
        lastProgress=Date.now();
      }
      if(position<imgs.length){
        const el=imgs[position];
        el.scrollIntoView({block:'center',behavior:'instant'});
        scrollMoves++;
        await sleep(280);
        if(!imgUrl(el)){
          // A slow network may need multiple polls; do not race straight past the image.
          const localUntil=Date.now()+3500;
          while(Date.now()<localUntil && Date.now()-started<maxTimeMs && !imgUrl(el)){
            await sleep(350);
          }
        }else{
          // Even with a usable URL, allow the next lazy element to mount.
          await sleep(90);
        }
        // Visiting another image is progress; reserve the idle window for tail checks.
        lastProgress=Date.now();
        position++;
        continue;
      }
      area=detailRegion();
      if(area && area.lastElementChild){
        area.lastElementChild.scrollIntoView({block:'end',behavior:'instant'});
        scrollMoves++;
      }
      await sleep(520);
      const now=detailEls();
      const height=detailRegion()?.scrollHeight||document.scrollingElement?.scrollHeight||document.documentElement.scrollHeight;
      const sig=signature(now);
      const ready=countReady(now);
      const pending=now.map((el,i)=>!imgUrl(el)&&!isCertificationImage(el)?i:null).filter(x=>x!==null);
      if(now.length>position){position=Math.min(position,now.length-1);stable=0;continue;}
      if(sig===lastSig && height===lastHeight && pending.length===0 && ready>0)stable++;
      else stable=0;
      lastSig=sig;lastHeight=height;tailPass++;
      if(stable>=2)break;
      if(pending.length){
        // Revisit missing items, not the entire web page. Respect a finite idle deadline.
        if(Date.now()-lastProgress>14000)break;
        position=pending[0];
      } else if(ready===0 && !detailClicked && tailPass>=2){
        clickDetail();detailClicked=true;position=0;await sleep(550);
      } else if(Date.now()-lastProgress>14000)break;
    }
    // Revisit unloaded image elements within the existing scan deadline.
    const priorSignature=signature(detailEls());
    const revisitDeadline=Math.min(started+maxTimeMs,Date.now()+8000);
    const notLoaded=el=>!el.complete||el.naturalWidth<1||el.naturalHeight<1;
    for(const el of [...mainEls(),...detailEls()].filter(el=>isMerchantUrl(imgUrl(el))&&notLoaded(el))){
      if(Date.now()>=revisitDeadline)break;
      el.scrollIntoView({block:'center',behavior:'instant'});scrollMoves++;
      const until=Math.min(revisitDeadline,Date.now()+750);
      while(notLoaded(el)&&Date.now()<until)await sleep(150);
    }
    if(signature(detailEls())!==priorSignature)stable=0;
    const main=mainEls().map(el=>({url:imgUrl(el),width:el.naturalWidth,height:el.naturalHeight,
      currentSrc:el.currentSrc,complete:el.complete}));
    const detail=detailEls().map(el=>{
       const url=imgUrl(el);
       // A loaded 1x1 resource is a tracking/placeholder pixel, not a product image.
       // Never drop 0x0, unloaded, or uncertain URLs based only on their dimensions.
       return {url,width:el.naturalWidth,height:el.naturalHeight,
         currentSrc:el.currentSrc,complete:el.complete};
     });
    const finalDetailEls=detailEls();
    for(let i=0;i<detail.length;i++)if(!detail[i].url&&!isCertificationImage(finalDetailEls[i]))unresolvedImageIndices.push(i+1);
    const platformDetail=detail.filter(d=>platformPattern.test(d.url)).length;
    const merchantDetail=detail.filter(d=>isMerchantUrl(d.url)).length;
    const debug=merchantDetail>0 && unresolvedImageIndices.length===0 ? null : {
      detailRegionFound:!!detailRegion(),detailClicked,
      imgAttributes:detailEls().slice(0,20).map(el=>({
        className:el.className,html:el.outerHTML.slice(0,500),
        visible:canSee(el),naturalWidth:el.naturalWidth
      })),
      iframeCount:document.querySelectorAll('iframe').length,
      pageTitle:document.title
    };
    return {
      host:location.host,url:location.href,title:document.title,
      login:!!document.querySelector('input[type="password"]'),
      accessAbnormal:/访问异常提示|系统检测到当前访问存在异常/.test(document.body?.innerText||''),
      captcha:!!document.querySelector('[id*="captcha"],iframe[src*="captcha"],[class*="captcha"]'),
      main,detail,metrics:{
        scanMs:totalTime(),scrollMoves,detailNodes:detail.length,
        merchantDetail,platformDetail,excludedCertification:finalDetailEls.filter(isCertificationImage).length,
        unresolvedImageIndices,
        stableAtTail:stable>=2,peakNodes,peakReady
      },debug
    };
  })();
}
let selection=[],page;
const browserProofs=new Map();
try {
  proc=spawn(process.execPath,chromeLink.args,
    {windowsHide:true,env:{...process.env,CHROME_DEVTOOLS_MCP_NO_UPDATE_CHECKS:'1'}});
  proc.on('error',e=>rejectAll('Chrome spawn: '+e.message));
  proc.on('exit',()=>rejectAll('Chrome MCP process exited'));
  createInterface({input:proc.stdout}).on('line',line=>{
    let msg;try{msg=JSON.parse(line)}catch{return}
    const p=pending.get(msg.id);if(!p)return;
    pending.delete(msg.id);clearTimeout(p.timer);
    msg.error?p.reject(Error(JSON.stringify(msg.error))):p.resolve(msg.result);
  });
  await chromeRpc('initialize',{protocolVersion:'2025-03-26',capabilities:{},
    clientInfo:{name:'ecom-stable-capture',version:'1.0'}},16000);
  proc.stdin.write(JSON.stringify({jsonrpc:'2.0',method:'notifications/initialized'})+'\n');
  mark('chromeConnected');
  if (resumeExisting) {
    const list = await chrome('list_pages',{},25000);
    const matches = [...list.matchAll(/^\s*(\d+):\s*([^\r\n]+)/gm)].filter(p=>{
      const m=p[2].match(/https:\/\/detail\.tmall\.com\/item\.htm[^\s\]]+/);
      if(!m)return false;
      try{return new URL(m[0]).searchParams.get('id')===productId}catch{return false}
    });
    if(matches.length!==1)throw Error('Cannot safely identify retained product tab: matches='+matches.length);
    ownPage=Number(matches[0][1]);
    receipt.leftPageOpen=true;
    mark('existingPageReused');
  } else {
    // Always navigate using the user's complete original URL. Do not strip campaign parameters.
    const opened=await chrome('new_page',{url:url.href},90000);
    const match=opened.match(/(?:^|\n)\s*(\d+):[^\n]*\[selected\]/);
    if(!match)throw Error('Cannot identify newly opened Chrome page; do not close unknown tab');
    ownPage=Number(match[1]);mark('pageOpened');
  }
  page=parseObject(await evaluateInNavigatedTab(
    ()=>chrome('evaluate_script',{pageId:ownPage,function:scanProduct.toString()},150000),
    {onRetry:attempt=>{receipt.navigationRaceRetries=attempt;save();}}
   ));
  mark('pageScanned');
  receipt.title=page.title;
  receipt.scan={...page.metrics,excludedOnePixelDetails:page.detail
     .filter(x=>cleanUrl(x.url)&&!isPlatform(cleanUrl(x.url))&&classifyObservedSource(x,'detail').validity==='noncontent')
     .map(x=>({url:x.url,currentSrc:x.currentSrc,complete:x.complete,width:x.width,height:x.height,
       reason:'loaded_exact_one_pixel'}))};
  if(page.accessAbnormal)throw Error('Tmall access abnormal; keep the product tab; use the complete original URL to inspect');
  if(page.host!=='detail.tmall.com' || page.login || page.captcha)
    throw Error('Unexpected domain, login prompt or captcha');
   const observedUrl=new URL(page.url);
   if(observedUrl.pathname!=='/item.htm'||observedUrl.searchParams.get('id')!==productId||
      (skuId&&observedUrl.searchParams.get('skuId')&&observedUrl.searchParams.get('skuId')!==skuId))
     throw Error('Observed product or explicit SKU does not match requested identity');
  const mains=unique(page.main,'main');
  const details=unique(page.detail,'detail');
  // Image counts vary per product. A page with unresolved detail images is NOT complete.
  if(!mains.length || !details.length ||
     page.metrics.unresolvedImageIndices.length || !page.metrics.stableAtTail) {
    receipt.debug=page.debug||{unresolvedImageIndices:page.metrics.unresolvedImageIndices};
    throw Error('Main/detail images incomplete: main='+mains.length+' detail='+details.length+
      ' unresolved='+page.metrics.unresolvedImageIndices.length+' tailStable='+page.metrics.stableAtTail);
  }
  const proposed=[...mains,...details].map(x=>({category:x.category,order:x.order,url:x.url,
    name:'Tmall-'+productId+'-'+x.category+'-'+String(x.order).padStart(3,'0')}));
  receipt.selected={main:mains.length,detail:details.length};
  {
    const observed=assessBrowserDeliverySelection(proposed,{main:page.main,detail:page.detail});
    receipt.scan.browserReadiness=observed;
    if(observed.status!=='browser_observed')
      throw Error('Main/detail images incomplete: selected browser observations unresolved='+observed.unresolved);
    // V3 validates original bytes during prefetch; the legacy diagnostic also checks HEAD.
    if(!v3Capture){
    receipt.sourcePreflight=await preflightSourceMetadata(proposed);
    if(receipt.sourcePreflight.status==='local_unavailable'){
      if(!responseScope)
        throw Error('Source metadata preflight unavailable: '+receipt.sourcePreflight.unavailable+' selected source(s)');
      if(config.ffprobeExecutablePath&&!process.env.STITCH_FFPROBE)process.env.STITCH_FFPROBE=config.ffprobeExecutablePath;
      try{
        const checked=await collectBrowserResponses({scope:responseScope,pageId:ownPage,chrome,
          slots:proposed,browserReadiness:observed,sourcePreflight:receipt.sourcePreflight});
        receipt.browserResponses=checked;
        for(const p of checked.proofs)browserProofs.set(p.name,p);
      }catch(error){
        receipt.browserResponses={status:'needs_review',error:String(error.message||error).slice(0,300)};
        throw Error('Browser response proof failed before Eagle writes: '+receipt.browserResponses.error);
      }
    }else if(receipt.sourcePreflight.status!=='metadata_ready')
      throw Error('Source metadata preflight needs review: '+receipt.sourcePreflight.status);
    mark('sourceMetadataReady');
    }
  }
  if(!dryRun&&process.env.ECOM_ISOLATED_BATCH_JOURNAL)await assertIsolatedSelection(root,process.env.ECOM_ISOLATED_BATCH_JOURNAL,productId,proposed);
  selection=[...mains,...details];
  receipt.phase='selection_ready';receipt.images=proposed;
  mark('selectionReady');
}catch(e) {
  receipt.errors.push('Chrome: '+String(e?.message||e).slice(0,750));
  receipt.phase='incomplete_before_eagle';
  // Keep the owned diagnostic tab open after incomplete scanning instead of reopening it.
  if(ownPage!==null&&!dryRun){receipt.leftPageOpen=true;pageWasLeftOpen=true;}
  save();
}finally {
  if(ownPage!==null && !pageWasLeftOpen){
    try{await chrome('close_page',{pageId:ownPage},16000)}catch(e){receipt.errors.push('Close own page: '+e.message)}
  }
  if(proc){try{proc.stdin.end();proc.kill()}catch{}}
}
if(!selection.length) {
  receipt.totalMs=ms();save();
  if(!dryRun)await updateProduct(root,captureSummary(receipt,{url:resumeExisting?(indexedBefore?.url||url.href):url.href,outputDir:resolve(destRoot,productId)}));
  console.log(JSON.stringify({status:receipt.phase,productId,scan:receipt.scan,sourcePreflight:receipt.sourcePreflight,
    selected:receipt.selected,browserResponses:receipt.browserResponses,eagle:receipt.eagle,receiptModified:!dryRun,
    error:receipt.errors[0],pageKeptOpen:pageWasLeftOpen,receipt:receiptPath,totalMs:ms()},null,2));
  process.exit(2);
}
if(dryRun){
  console.log(JSON.stringify({status:'dry_run_complete',productId,title:receipt.title,
    main:receipt.selected.main,detail:receipt.selected.detail,
    scan:receipt.scan,sourcePreflight:receipt.sourcePreflight,browserResponses:receipt.browserResponses,eagle:'not_called',receiptModified:false,totalMs:ms()},null,2));
  process.exit(0);
}
assertIndustryMigrationNotActive(root);
const effectiveIndustryClassification=indexedBefore?.classification?.manualLocked
  ?indexedBefore.classification:classifyProductTitle(receipt.title);
const effectiveIndustryCode=isConfidentClassification(effectiveIndustryClassification)
  ?effectiveIndustryClassification.industryCode:null;
let v3ReadbackRpc=null;
const canonical='https://detail.tmall.com/item.htm?id='+productId+(skuId?'&skuId='+skuId:'');
async function eagleRpc(name, params={}, limit=30000){
  return eagleArchiveRpc(eagleUrl,name,params,limit);
}
try {
  // This is a non-idempotent operation. Persist "may have submitted" BEFORE the call.
  if(v3Capture){
    receipt.phase='v3_prefetch_and_import';
    const indexPath=join(root,'data','fingerprints','v3-eagle.sqlite');
    const app=await eagleRpc('get_app_info',{},45000);
    if(!app?.libraryPath||resolve(app.libraryPath).toLowerCase()!==navigationContext.libraryPath)throw Error('Active Eagle library identity changed before import');
    // Initialize/refresh before creating any Eagle folder or submitting any item.
    // A cache bound to another library fails closed, never gets overwritten.
    const index=await openFingerprintDatabase(indexPath,{libraryPath:app.libraryPath});
    try{
      receipt.fingerprintIndex=await refreshFingerprintIndex(index,app.libraryPath,{listItems:async()=>{
        const active=await eagleRpc('get_app_info',{});
        if(!active?.libraryPath||resolve(active.libraryPath).toLowerCase()!==navigationContext.libraryPath)
          throw Error('Active Eagle library identity changed before index refresh');
        return listWebApiItems();
      }});
    }finally{index.close()}
    save();
    const folders=await ensureEagleProductFolders({
      rpc:(name,params)=>eagleRpc(name,params,45000),productId,
      rootName:config.eagleArchiveRootName||ECOM_ARCHIVE_ROOT,
      industryCode:effectiveIndustryCode,apply:true});
    receipt.folderIds=folders;save();
    const imported=await processV3ImportedImages({
      root,productId,url:canonical,images:receipt.images,libraryPath:app.libraryPath,
      folderIds:folders,indexPath,
      linkFolders:(ids,fids)=>eagleRpc('item_add_to_folders',{ids,folders:fids},60000),
      checkLibrary:async()=>{
        const current=await eagleRpc('get_app_info',{});
        if(!current?.libraryPath||resolve(current.libraryPath).toLowerCase()!==resolve(app.libraryPath).toLowerCase())throw Error('Active Eagle library identity changed');
        return visibleEagleItemCount();
      },checkInventory:assertFingerprintInventory,
      refreshInventory:(index,path)=>refreshFingerprintIndex(index,path,{listItems:async()=>{
        const current=await eagleRpc('get_app_info',{});
        if(!current?.libraryPath||resolve(current.libraryPath).toLowerCase()!==resolve(path).toLowerCase())throw Error('Active Eagle library identity changed');
        return listWebApiItems();
      }})
    });
    receipt.images=imported.images;
    receipt.eagle='verified';
    receipt.eagleBatches=[];
    receipt.v3Job={status:imported.status,verified:imported.images.length};
    v3ReadbackRpc=createV3ReadbackRpc({eagleMcpUrl:eagleUrl,libraryPath:app.libraryPath});
    mark('eagleReadback');
  }
}catch(e){
  receipt.errors.push('Eagle: '+String(e?.message||e));
  receipt.eagle='uncertain_no_retry';
}
const storageMode=receipt.storageMode;
receipt.storageMode=storageMode;
receipt.phase=storageMode==='copy'?'copying':'eagle_only';
save();
let copies;
if(storageMode==='copy'){
  copies=copyAssets(receipt,destRoot);
  Object.assign(receipt,repairCopyState(receipt,copies));
  receipt.localStatus=copies.copied===receipt.images.length&&!copies.errors.length?'complete':'incomplete';
  if(receipt.phase==='success'){
    try{receipt.postprocess={...receipt.postprocess,html:generateDetailPreview(join(copies.destination,'detail'),{productId})};}
    catch(e){receipt.postprocess={...receipt.postprocess,html:{status:'failed',error:String(e.message||e)}};receipt.phase='incomplete';receipt.localStatus='incomplete';receipt.errors.push('HTML: '+e.message);}
  }
}else{
  Object.assign(receipt,eagleOnlyReceiptState(receipt,destRoot));
  copies={copied:0,errors:[],destination:receipt.destination};
}
// Classification is an independent, readback-verified stage. Never repeat item_add.
try {
  receipt.archive = await archiveEagleProduct({
    rpc: (name, params) => v3ReadbackRpc ? v3ReadbackRpc(name,params) : eagleArchiveRpc(eagleUrl, name, params),
    productId, images: receipt.images,
    rootName: config.eagleArchiveRootName || ECOM_ARCHIVE_ROOT,
    industryCode:effectiveIndustryCode,apply: true
  });
} catch (error) {
  receipt.archive = {status:'needs_read_only_review', rootName:config.eagleArchiveRootName || ECOM_ARCHIVE_ROOT,
    error:String(error?.message||error)};
}
receipt.totalMs=ms();
save();
// Persist a per-library product-position map, then mirror only a COMPLETE map
// to Eagle folder descriptions. Never infer success from item_add IDs alone.
try{
  const checkedIds=[...new Set(receipt.images.filter(x=>x.verified&&x.itemId).map(x=>x.itemId))];
  const actual=new Map();
  for(let i=0;i<checkedIds.length;i+=100){
    const response=await (v3ReadbackRpc ? v3ReadbackRpc('item_get',{ids:checkedIds.slice(i,i+100),fullDetails:true}) : eagleRpc('item_get',{ids:checkedIds.slice(i,i+100),fullDetails:true},60000));
    for(const item of (Array.isArray(response)?response:response.items||[]))actual.set(item.id,item);
  }
  const cache=new Map();
  for(const image of receipt.images){
    if(!image.verified||!image.itemId)continue;
    const item=actual.get(image.itemId),fid=receipt.folderIds?.[image.category];
    if(!item||!item.folders?.includes(fid)||item.isDeleted===true){
      image.verified=false;continue;
    }
    if(!cache.has(item.id))cache.set(item.id,await hashEagleFile(item));
    const proof=cache.get(item.id);
    if(image.resolution==='reused'&&image.eagleName!==item.name)
      throw Error('Eagle reused item changed its global name');
    if(image.sha256&&image.sha256!==proof.sha256){
      image.verified=false;
      throw Error('Previously recorded physical digest changed: '+image.name);
    }
    image.sha256=proof.sha256;
    image.filePath=proof.filePath;
    image.eagleName=item.name;
  }
  const appInfo=await eagleRpc('get_app_info',{},45000);
  const mapping=makeMap(productId,receipt.images,{libraryPath:appInfo.libraryPath||null,
    folders:{main:receipt.folderIds.main,detail:receipt.folderIds.detail}});
  const independent=await readCurrentEagleProduct({
    rpc:(name,params)=>v3ReadbackRpc ? v3ReadbackRpc(name,params) : eagleRpc(name,params,60000),
    productId,images:receipt.images,rootName:receipt.archive?.rootName||config.eagleArchiveRootName||ECOM_ARCHIVE_ROOT,
    productMap:mapping
  });
  if(independent.status!==mapping.status||independent.invalid.length)
    throw Error('Product mapping conflicts with independent Eagle verification');
  // Complete fresh captures must agree with the shared read-only delivery view
  // and the unchanged V1 plugin interface before publishing the map.
  let deliveryView=null;
  if(independent.status==='complete'){
    deliveryView=projectCompleteSnapshot({productId,images:receipt.images,snapshot:independent});
    for(const category of ['main','detail']){
      if(JSON.stringify(deliveryView.previewMaps[category])!==JSON.stringify(compactMap(mapping,category)))
        throw Error('Delivery preview disagrees with the V1 product map');
    }
  }
  const saved=saveMap(root,mapping);
  receipt.productMap={status:mapping.status,path:saved.path,sourceMode:'product_map',
    ...(deliveryView?{deliveryView:{version:1,status:deliveryView.status,verified:deliveryView.verified}}:{})};
  if(mapping.status==='complete'&&receipt.archive?.status==='complete'){
    const mirror=await mirrorEagleMap({
      rpc:(name,params)=>v3ReadbackRpc ? v3ReadbackRpc(name,params) : eagleRpc(name,params,60000),map:mapping,apply:true});
    receipt.productMap.mirrorStatus=mirror.status;
  }else receipt.productMap.mirrorStatus='blocked_incomplete';
}catch(e){
  receipt.productMap={status:'needs_read_only_review',error:String(e.message||e)};
  receipt.errors.push('Product mapping: '+String(e.message||e));
}
save();
// Automatically stitch only after source files and Eagle classification are complete.
if(receipt.autoStitchEnabled){
  if(receipt.archive?.status==='complete' && receipt.eagle==='verified'){
    if(!process.env.STITCH_FFMPEG&&config.ffmpegExecutablePath)
      process.env.STITCH_FFMPEG=config.ffmpegExecutablePath;
    if(!process.env.STITCH_FFPROBE&&config.ffprobeExecutablePath)
      process.env.STITCH_FFPROBE=config.ffprobeExecutablePath;
    try{
      receipt.postprocess={...receipt.postprocess,stitch:await stitchEagleProduct({
        rpc:(name,params)=>v3ReadbackRpc ? v3ReadbackRpc(name,params) : eagleArchiveRpc(eagleUrl,name,params,name==='item_add'?90000:45000),
        productId,images:receipt.images,rootName:receipt.archive.rootName,width:750,apply:true,
        outputRoot:join(root,'data','stitch-eagle'),
        ...(v3Capture?{fingerprints:{root,indexPath:join(root,'data','fingerprints','v3-eagle.sqlite'),libraryPath:navigationContext.libraryPath}}:{})
      })};
      if(v3Capture&&receipt.postprocess.stitch?.status==='complete'){
        try{
          const currentApp=await eagleRpc('get_app_info',{});
          receipt.postprocess.indexSync=await syncV3StitchPartsToIndex({
            indexPath:join(root,'data','fingerprints','v3-eagle.sqlite'),
            libraryPath:currentApp.libraryPath,parts:receipt.postprocess.stitch.parts,
            getById:eagleV2GetById,getLiveCount:visibleEagleItemCount
          });
        }catch(indexError){
          receipt.postprocess.indexSync={status:'needs_read_only_review',
            error:String(indexError.message||indexError)};
        }
      }
    }catch(e){
      receipt.postprocess={...receipt.postprocess,stitch:{status:'needs_read_only_review',error:String(e.message||e)}};
    }
  }else receipt.postprocess={...receipt.postprocess,stitch:{status:'blocked_incomplete_eagle_sources'}};
}
receipt.totalMs=ms();save();
await updateProduct(root,captureSummary(receipt,{url:canonical,outputDir:copies.destination}));
console.log(JSON.stringify({
  industrySync:await syncIndustryAfterProductComplete(root,productId),
  status:receipt.phase,workflowStatus:receipt.phase==='success'&&receipt.archive?.status==='complete'&&
    (!receipt.autoStitchEnabled||['complete','already_complete'].includes(receipt.postprocess?.stitch?.status))&&
     (!receipt.productMap||receipt.productMap.status==='complete'&&receipt.productMap.mirrorStatus==='complete')?'complete':'incomplete',productId,title:receipt.title,
  main:receipt.selected.main,detail:receipt.selected.detail,
  selected:selection.length,
  submitted:receipt.eagle==='verified'?receipt.images.filter(x=>x.resolution==='imported').length:null,
  reused:receipt.eagle==='verified'?receipt.images.filter(x=>x.resolution==='reused').length:null,
  submissionIntents:null,
  verified:receipt.images.filter(x=>x.verified).length,
  copied:copies.copied,destination:copies.destination,totalMs:ms(),
  eagleReadbackAttempts:receipt.eagleReadbackAttempts||0,
  html:receipt.postprocess?.html||{status:'skipped'},
  stitch:receipt.postprocess?.stitch||{status:'skipped'},
  archive:receipt.archive,
  productMap:receipt.productMap||{status:'legacy'},
  timings:receipt.timings,errors:receipt.errors
},null,2));
if(receipt.phase!=='success'||receipt.archive?.status!=='complete'||
  (receipt.autoStitchEnabled&&!['complete','already_complete'].includes(receipt.postprocess?.stitch?.status))||
  (receipt.productMap&&!(receipt.productMap.status==='complete'&&receipt.productMap.mirrorStatus==='complete')))process.exitCode=2;
