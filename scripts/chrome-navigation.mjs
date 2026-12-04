// Safe bounded retry for Chrome evaluation during ordinary page navigation.
// Retry evaluate_script in the same owned tab, NEVER reopen a tab or repeat Eagle operations.
// A fresh navigation is permitted only for an explicit, zero-write new_page failure.
// All other incomplete receipts continue to use the established recovery paths.
export function canResumeDetachedNavigation(receipt,entry,identity,{binding=null,allowLegacy=false}={}){
 if(!receipt||!entry||!identity?.productId)return false;
 const sku=identity.skuId??null;
 if(receipt.productId!==identity.productId||entry.productId!==identity.productId||
    (receipt.skuId??null)!==sku||(entry.skuId??null)!==sku)return false;
 // Missing SKU is only safe with a full original URL and environment binding.
 if(sku===null&&(!receipt.navigationContext||!binding))return false;
 const engine=identity.engine||'v2';
 if(!['v2','v3'].includes(engine)||(engine==='v3'?receipt.captureVersion!=='v3.1-experimental':!!receipt.captureVersion))return false;
 if(receipt.navigationContext){
   const stored=receipt.navigationContext;
   if(!['project','shared'].includes(stored.browserMode)||stored.engine!==engine||
      !/^[a-f0-9]{64}$/.test(stored.inputSha256||'')||!stored.libraryPath||!stored.browserEndpoint)return false;
   if(!binding||['engine','browserMode','browserEndpoint','profile','inputSha256','libraryPath'].some(k=>(stored[k]??null)!==(binding[k]??null)))return false;
 }else if(!(allowLegacy&&engine==='v2'&&binding?.browserMode==='project'))return false;
 if(receipt.phase!=='incomplete_before_eagle'||receipt.eagle!=='not_called'||
    receipt.leftPageOpen||receipt.copied!==0||!Array.isArray(receipt.images)||receipt.images.length)return false;
 if(!Number.isFinite(receipt.timings?.chromeConnected)||Object.keys(receipt.timings).some(k=>k!=='chromeConnected'))return false;
 if(!Array.isArray(receipt.errors)||receipt.errors.length!==1||
    !/^Chrome: new_page: .*Navigating frame was detached/i.test(receipt.errors[0]))return false;
 if(['eagleBatches','eagleReturnedItemIds','folderIds','productMap','archive','postprocess','sourcePreflight','selected','navigationResume','directFallback','browserResponses'].some(k=>Object.hasOwn(receipt,k)))return false;
 return entry.status==='incomplete_before_eagle'&&entry.eagleStatus==='not_called'&&
    entry.workflowStatus==='incomplete'&&entry.archiveStatus==null&&
    ['mainCount','detailCount','verifiedCount','copiedCount','directFallbackCount'].every(k=>entry[k]===0);
}
export function isNavigationContextRace(error){
 const message=String(error?.message||error||'');
 return /Execution context was destroyed|Cannot find context with specified id/i.test(message);
}
export async function evaluateInNavigatedTab(evaluate,{delays=[350,800,1600,2600],wait=ms=>new Promise(resolve=>setTimeout(resolve,ms)),onRetry=()=>{}}={}){
 if(typeof evaluate!=='function')throw Error('Missing browser evaluator');
 for(let attempt=0;attempt<=delays.length;attempt++){
  try{return await evaluate();}
  catch(error){
   if(!isNavigationContextRace(error)||attempt===delays.length)throw error;
   onRetry(attempt+1,error);
   await wait(delays[attempt]);
  }
 }
 throw Error('Unreachable browser evaluation state');
}
