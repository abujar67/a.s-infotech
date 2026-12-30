// Durable BGL Telegram queue. Only verified Drive file references are stored.
// Compare-and-set claim prevents concurrent staff refreshes from double sending.
export const BGL_TELEGRAM_PREFIX="bgl.telegram.photo.";
export const BGL_TELEGRAM_RECOVERY_START="2026-12-29T10:00:13.000Z";
const iso=ms=>new Date(ms).toISOString();
export function newDeliveryJob(recordId,fileId,now=Date.now()){
 return {recordId,fileId,status:"pending",attempts:0,preSendFailures:0,at:iso(now),nextAt:iso(now)};
}
export function deliveryOutcome(job,outcome,now=Date.now()){
 const state={...job,...outcome,at:iso(now),nextAt:""};
 // Explicit Telegram 4xx rejection proves there was no delivery. Retry
 // with bounded backoff; unknown outcomes are never blindly duplicated.
 if(outcome.status==="rejected"&&Number(job.attempts)<4){
  const wait=Math.max(60000,Math.min(3600000,Number(outcome.retryAfter||0)*1000),60000*Math.pow(2,Math.min(4,Number(job.attempts||1)-1)));
  return {...state,status:"pending",lastOutcome:"rejected",nextAt:iso(now+wait)};
 }
 return state;
}
export function deferBeforeSend(job,now=Date.now()){
 const failures=Number(job.preSendFailures||0)+1;
 return {...job,status:"pending",preSendFailures:failures,nextAt:iso(now+Math.min(15*60000,60000*Math.pow(2,Math.min(4,failures-1)))),at:iso(now),lastOutcome:"pre_send_retry"};
}
export function dueDelivery(job,now=Date.now()){
 return job?.status==="pending"&&Number.isFinite(Date.parse(job.nextAt||""))&&Date.parse(job.nextAt)<=now;
}
export async function processBglDelivery({row,cas,loadSlip,deliver,clock=Date.now}){
 const job=row.meta_value;
 if(!dueDelivery(job,clock()))return "not_due";
 let current=row,claimed=false;
 try{
  // Download/read and verify before claiming the external send. A runtime
  // dying before this point leaves a pending job for the next refresh.
  const slip=await loadSlip(job);
  const outcome=await deliver({
   ...slip,
   claim:async()=>{
    const next={...job,status:"sending",attempts:Number(job.attempts||0)+1,at:iso(clock()),nextAt:""};
    const claimedRow=await cas(current,next);
    if(!claimedRow)return false;
    current=claimedRow;claimed=true;return true;
   },
   finish:async delivery=>{
    const next=deliveryOutcome(current.meta_value,delivery,clock());
    const finished=await cas(current,next);
    if(!finished)throw Error("Telegram delivery status could not be confirmed");
    current=finished;
   }
  });
  if(!claimed&&outcome.status!=="already_claimed")await cas(current,deferBeforeSend(current.meta_value,clock()));
  return outcome.status;
 }catch{
  // A pre-send failure is safe to retry. After a claimed send, the actual
  // delivery might have succeeded; leave the claim visible, do not resend.
  if(!claimed)await cas(current,deferBeforeSend(current.meta_value,clock()));
  return claimed?"unknown":"pre_send_retry";
 }
}

// Register the same task with the Edge runtime and await its actual outcome.
// All staff use the same path, even if their PWA closes right after upload.
// The caller already confirmed Entry + Drive; delivery failure cannot undo it.
export async function confirmNewBglDelivery(work,runtime=globalThis.EdgeRuntime){
 const task=Promise.resolve().then(work);
 if(typeof runtime?.waitUntil==="function"){
  try{runtime.waitUntil(task.catch(()=>{}));}catch{/* awaiting below remains safe */}
 }
 return await task;
}
export function matchVerifiedReceipt(job,receipt){
 if(!receipt||receipt.recordId!==job.recordId||receipt.fileId!==job.fileId||
    receipt.value?.bglPhotoFileId!==job.fileId||!receipt.value?.bglPhotoHash||
    !receipt.owner||!receipt.recordOwner||!(receipt.bytes instanceof Uint8Array)||!receipt.bytes.length)
  throw Error("Verified BGL receipt does not match notification job");
 return receipt;
}

// A new outbox job may retain a server-verified identity alias. Existing
// jobs remain subject to the original strict owner equality. No client
// supplied proof is accepted, and file/record/hash/folder checks remain.
export function verifiedJobOwnerMatches(job,recordOwner,reservedOwner){
 if(!recordOwner||!reservedOwner)return false;
 if(String(recordOwner)===String(reservedOwner))return true;
 return !!job?.verifiedOwner&&!!job?.verifiedRecordOwner&&
  String(recordOwner)===job.verifiedRecordOwner&&String(reservedOwner)===job.verifiedOwner;
}
