/* Same-origin, device-local mirror of pending Staff work; never stores a PIN.
 * The existing Staff API remains the authority for scope, locks and idempotency. */
(() => {
  "use strict";
  const DB="as_staff_background_outbox_v1", STORE="jobs", KEY="active", TAG="as-staff-pending-sync-v1", LOCK="as-staff-cloud-sync-v1";
  const ACTIVE_BGL_START=Date.parse("2026-12-28T10:04:48.000Z");
  function openDb(){
    return new Promise((resolve,reject)=>{
      const req=indexedDB.open(DB,1);
      req.onupgradeneeded=()=>{if(!req.result.objectStoreNames.contains(STORE))req.result.createObjectStore(STORE,{keyPath:"id"});};
      req.onsuccess=()=>resolve(req.result);req.onerror=()=>reject(req.error||Error("Background queue unavailable"));
    });
  }
  async function readJob(){
    const db=await openDb();
    try{return await new Promise((resolve,reject)=>{
      const tx=db.transaction(STORE,"readonly"),req=tx.objectStore(STORE).get(KEY);
      req.onsuccess=()=>resolve(req.result||null);req.onerror=()=>reject(req.error);
    });}finally{db.close();}
  }
  async function changeJob(change){
    const db=await openDb();
    try{return await new Promise((resolve,reject)=>{
      const tx=db.transaction(STORE,"readwrite"),store=tx.objectStore(STORE),request=store.get(KEY);
      let changed=false;
      request.onsuccess=()=>{
        try{
          const next=change(request.result||null);
          if(next===undefined)return;
          changed=true;if(next===null)store.delete(KEY);else store.put({...next,id:KEY});
        }catch(e){tx.abort();reject(e);}
      };
      tx.oncomplete=()=>resolve(changed);tx.onerror=()=>reject(tx.error||Error("Background queue write failed"));tx.onabort=()=>reject(tx.error||Error("Background queue write cancelled"));
    });}finally{db.close();}
  }
  const samePayload=(a,b)=>a&&a.token===b.token&&a.scope===b.scope&&JSON.stringify(a.entries)===JSON.stringify(b.entries)&&JSON.stringify(a.payments)===JSON.stringify(b.payments)&&JSON.stringify(a.bglIds)===JSON.stringify(b.bglIds);
  const saveJob=job=>changeJob(old=>samePayload(old,job)?undefined:job);
  const clearJob=()=>changeJob(old=>old?null:undefined);
  const clearIf=revision=>changeJob(old=>old?.revision===revision?null:undefined);
  const disableIf=revision=>changeJob(old=>old?.revision===revision?{...old,token:""}:undefined);
  function batches(entries,payments,size=40){
    const out=[];for(let i=0;i<Math.max(entries.length,payments.length);i+=size)out.push({entries:entries.slice(i,i+size),payments:payments.slice(i,i+size)});return out;
  }
  // The worker acknowledges only the mirror. Actual local records and slip
  // blobs remain until the foreground verifies the existing server receipts.
  async function flush({read=readJob,clear=clearIf,disable=disableIf,send,upload,getSlip,notify=()=>{}}){
    const job=await read();if(!job?.token||!job.scope||!job.revision)return false;
    const current=async()=>{const latest=await read();if(!latest||latest.revision!==job.revision||latest.token!==job.token)throw Error("Background queue changed; retain newer work");};
    try{
      for(const batch of batches(job.entries||[],job.payments||[])){
        await current();await send(batch,job.token);
      }
      for(const id of job.bglIds||[]){
        await current();const slip=await getSlip(id);
        if(!slip)throw Error("Saved BGL slip not available to background worker");
        if(!Number.isFinite(Date.parse(slip.queuedAt||""))||Date.parse(slip.queuedAt)<ACTIVE_BGL_START)continue;
        await upload(id,slip,job.token);
      }
      await current();await clear(job.revision);await notify();return true;
    }catch(e){if(e?.status===401){await disable(job.revision);return false;}throw e;}
  }
  globalThis.AsStaffBackgroundSync={TAG,LOCK,readJob,saveJob,clearJob,clearIf,disableIf,flush,batches};
})();
