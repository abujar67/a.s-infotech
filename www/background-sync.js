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
  // Only explicit record rejection responses may be isolated. Never fan out
  // on authentication, network, quota, database permission or server failures.
  const isolatable=e=>e?.pendingRetained===true&&[400,403,409,423].includes(Number(e.status))&&!/bank and branch are not assigned/i.test(String(e.message||""));
  function splitBatch(batch){
    const entries=batch.entries||[],payments=batch.payments||[];
    if(entries.length&&payments.length)return [{entries,payments:[]},{entries:[],payments}];
    const list=entries.length?entries:payments,key=entries.length?"entries":"payments";
    if(list.length<2)return [];
    const middle=Math.ceil(list.length/2);
    return [list.slice(0,middle),list.slice(middle)].map(rows=>({entries:[],payments:[],[key]:rows}));
  }
  async function deliverBatches(batches,{send,onConfirmed=()=>{},maxRequests=48}){
    const queue=batches.slice(),rejected=[];let requests=0,firstError=null;
    // Breadth-first isolation lets unrelated batches and payments proceed
    // before narrowing an invalid entry. Cap calls to avoid retry storms.
    while(queue.length&&requests<maxRequests){
      const batch=queue.shift();requests++;
      try{await send(batch);}
      catch(error){
        if(!isolatable(error))throw error;
        if(!firstError)firstError=error;
        const parts=splitBatch(batch);
        if(parts.length)queue.push(...parts);else rejected.push({batch,error});
        continue;
      }
      await onConfirmed(batch);
    }
    return {error:rejected[0]?.error||(queue.length?(firstError||Error("More pending records will be retried.")):null),rejected,remaining:queue,requests};
  }
  // The worker acknowledges only the mirror. Actual local records and slip
  // blobs remain until the foreground verifies the existing server receipts.
  async function flush({read=readJob,clear=clearIf,disable=disableIf,send,upload,getSlip,notify=()=>{}}){
    const job=await read();if(!job?.token||!job.scope||!job.revision)return false;
    const current=async()=>{const latest=await read();if(!latest||latest.revision!==job.revision||latest.token!==job.token)throw Error("Background queue changed; retain newer work");};
    try{
      const unconfirmed=new Set((job.entries||[]).map(r=>String(r.id)));
      let confirmed=0;
      const result=await deliverBatches(batches(job.entries||[],job.payments||[]),{
        send:async batch=>{await current();await send(batch,job.token);},
        onConfirmed:batch=>{confirmed+=batch.entries.length+batch.payments.length;for(const row of batch.entries)unconfirmed.delete(String(row.id));}
      });
      let photoError=null;
      for(const id of job.bglIds||[]){
        if(unconfirmed.has(String(id)))continue;
        await current();const slip=await getSlip(id);
        if(!slip){photoError=photoError||Error("Saved BGL slip not available to background worker");continue;}
        if(!Number.isFinite(Date.parse(slip.queuedAt||""))||Date.parse(slip.queuedAt)<ACTIVE_BGL_START)continue;
        try{await upload(id,slip,job.token);confirmed++;}
        catch(e){if(e?.status===401)throw e;photoError=photoError||e;}
      }
      await current();
      if(result.error||photoError){if(confirmed)await notify();throw result.error||photoError;}
      await clear(job.revision);await notify();return true;
    }catch(e){if(e?.status===401){await disable(job.revision);return false;}throw e;}
  }
  // Shared upload transport for foreground and Service Worker. WebKit can
  // fail a request when its body is an IndexedDB-backed File. Materialize
  // exactly those bytes first; if raw transport fails, use the same working
  // authenticated JSON API as Entry sync. Base64 is transient transport only.
  async function uploadBglPhoto({url,key,token,id,name,file,relayUrl="",preferJson=false,fetcher=fetch,timeout=120000}){
    const fail=(message,status=0)=>{const e=Error(message);e.status=status;e.pendingRetained=true;return e;};
    if(!file||!Number.isFinite(file.size)||file.size<1||file.size>5*1024*1024)throw fail("Saved BGL file is unavailable or exceeds 5 MB.");
    let buffer;
    try{buffer=await file.arrayBuffer();}
    catch{try{buffer=await new Response(file).arrayBuffer();}catch{throw fail("Saved BGL photo could not be read. Photo remains on this device.");}}
    const bytes=new Uint8Array(buffer);
    if(bytes.byteLength!==file.size)throw fail("Saved BGL photo is incomplete. Photo remains on this device.");
    const baseHeaders={Authorization:"Bearer "+token,apikey:key};
    async function send(json,target=url,relay=false){
      const controller=new AbortController(),timer=setTimeout(()=>controller.abort(),timeout);
      try{
        const headers=json?{...baseHeaders,"Content-Type":"application/json"}:{...baseHeaders,"Content-Type":"application/octet-stream","X-BGL-Upload":"1","X-BGL-Entry-ID":encodeURIComponent(String(id)),"X-BGL-File-Name":encodeURIComponent(String(name||"BGL-slip").slice(0,160))};
        // Build bounded strings without spreading a multi-megabyte byte array.
        let body=buffer;
        if(json){let binary="";for(let i=0;i<bytes.length;i+=16384)binary+=String.fromCharCode(...bytes.subarray(i,i+16384));body=JSON.stringify({action:"staffBglDriveUpload",sessionToken:token,data:{entryId:String(id),fileName:String(name||"BGL-slip").slice(0,160),base64:btoa(binary)}});}
        let response,text;
        try{response=await fetcher(target,{method:"POST",headers,body,cache:"no-store",signal:controller.signal});text=await response.text();}
        catch{const e=fail(relay?"BGL same-origin connection failed. Photo remains pending.":json?"BGL JSON connection failed. Photo remains pending.":"BGL binary connection failed. Photo remains pending.");e.transportFailed=true;throw e;}
        let result;try{result=JSON.parse(text);}catch{}
        if(relay&&(result?.relayTransportFailed===true||!result&&[200,404,405,429,502,503,504].includes(response.status))){const e=fail(result?.message||"BGL relay unavailable.",response.status);e.transportFailed=true;throw e;}
        if(!response.ok||result?.success!==true||!result.fileId||!result.url){
          throw fail(result?.message||"BGL "+(json?"JSON":"binary")+" upload not confirmed (HTTP "+response.status+"). Photo remains pending.",response.status);
        }
        return result;
      }finally{clearTimeout(timer);}
    }
    // The existing Pages domain relay is preferred for every Staff device;
    // only a missing/transport-failed relay falls back to direct Supabase.
    if(relayUrl==="https://a-s-infotech.pages.dev/api/bgl-upload"){
      try{return await send(false,relayUrl,true);}catch(error){if(!error.transportFailed)throw error;}
    }
    // Do not retry a server rejection with another encoding. A lost response
    // may have committed; the exact same ID/hash makes fallback idempotent.
    try{return await send(Boolean(preferJson));}catch(error){if(!error.transportFailed)throw error;return await send(!preferJson);}
  }
  globalThis.AsStaffBackgroundSync={TAG,LOCK,readJob,saveJob,clearJob,clearIf,disableIf,flush,batches,deliverBatches,uploadBglPhoto};
})();
