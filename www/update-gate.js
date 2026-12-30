/* Staff-only automatic, non-blocking same-origin updates. */
(() => {
  "use strict";
  const CURRENT="2.2.75";
  const KEYS={accepted:"as_staff_update_accepted_v1",required:"as_staff_update_required_v1",requested:"as_staff_update_requested_v1",attempt:"as_staff_update_attempt_v1"};
  const isVersion=v=>typeof v==="string"&&/^\d{1,5}\.\d{1,5}\.\d{1,5}$/.test(v);
  function compareVersions(a,b){
    if(!isVersion(a)||!isVersion(b))return 0;
    const x=a.split(".").map(Number),y=b.split(".").map(Number);
    for(let i=0;i<3;i++)if(x[i]!==y[i])return x[i]>y[i]?1:-1;
    return 0;
  }
  function higher(a,b){
    if(!isVersion(a))return isVersion(b)?b:"";
    return isVersion(b)&&compareVersions(b,a)>0?b:a;
  }
  function initialUpdatePolicy(current,accepted,required,requested){
    const target=higher(higher(accepted,required),requested);
    // A genuinely loaded newer shell is automatically accepted. A stale shell
    // never clears a known newer target, but it does not block work or sign-in.
    const pending=isVersion(target)&&compareVersions(target,current)>0;
    return {accepted:higher(current,accepted),required:pending?target:"",requested:pending&&isVersion(requested)?requested:"",locked:false,completed:!pending&&isVersion(requested)};
  }
  const read=k=>{try{return localStorage.getItem(k)||"";}catch{return "";}};
  const put=(k,v)=>{try{if(v)localStorage.setItem(k,v);else localStorage.removeItem(k);return true;}catch{return false;}};
  // A new updater can be served to old cached HTML: identify the shell
  // from the requested script URL rather than assuming the gate is the shell.
  const shellRequested=(()=>{try{return new URL(document.currentScript?.src||"",location.href).searchParams.get("v")||"";}catch{return "";}})();
  const LOADED=isVersion(shellRequested)&&compareVersions(shellRequested,CURRENT)<0?shellRequested:CURRENT;
  let model=initialUpdatePolicy(LOADED,read(KEYS.accepted),read(KEYS.required),read(KEYS.requested));
  if(compareVersions(CURRENT,LOADED)>0)model.required=higher(model.required,CURRENT);
  put(KEYS.accepted,model.accepted);put(KEYS.required,model.required);put(KEYS.requested,model.requested);
  if(!model.required)put(KEYS.attempt,"");
  let busy=false,checking=false,lastCheck=0,lastInteraction=Date.now(),retryAt=0,manualTarget="";
  const idleMs=12000,checkMs=45000,retryMs=30000;
  function rememberTarget(v){
    if(isVersion(v)&&compareVersions(v,LOADED)>0){model.required=higher(model.required,v);put(KEYS.required,model.required);}
  }
  function canReload(manual=false){
    if(!navigator.onLine||document.hidden||typeof window.asAutoUpdateReady!=="function"||typeof window.asUpdateSafety!=="function")return false;
    if(!manual&&Date.now()-lastInteraction<idleMs)return false;
    try{return window.asAutoUpdateReady()===true;}catch{return false;}
  }
  async function fetchWithDeadline(url,asJson=false){
    const abort=new AbortController(),timer=setTimeout(()=>abort.abort(),5000);
    try{
      const response=await fetch(url,{cache:"no-store",signal:abort.signal});
      if(!response.ok)throw Error("Update endpoint unavailable");
      return asJson?await response.json():await response.text();
    }finally{clearTimeout(timer);}
  }
  async function waitForWorker(){
    if(!navigator.serviceWorker)return;
    const registration=await navigator.serviceWorker.getRegistration();
    if(!registration)return;
    await registration.update();
    const worker=registration.installing||registration.waiting;
    if(!worker||worker.state==="activated")return;
    if(worker.state==="redundant")throw Error("Update could not be downloaded");
    await new Promise((resolve,reject)=>{
      let done=false,timer;
      const finish=(ok)=>{if(done)return;done=true;clearTimeout(timer);worker.removeEventListener("statechange",change);ok?resolve():reject(Error("Update download not confirmed"));};
      const change=()=>{if(worker.state==="activated")finish(true);else if(worker.state==="redundant")finish(false);};
      timer=setTimeout(()=>finish(false),20000);worker.addEventListener("statechange",change);change();
    });
  }
  async function applyUpdate(target,manual=false){
    if(busy||!isVersion(target)||compareVersions(target,LOADED)<=0||!canReload(manual))return false;
    if(!manual&&Date.now()<Math.max(retryAt,Number(read(KEYS.attempt)||0)+retryMs))return false;
    busy=true;
    try{
      // A newer version can fix failed sync; protect the durable queue but
      // never reload during an active send, draft form, PIN change or edit.
      const preserve=()=>{
        if(!put("as_staff_update_preserve_pending_v1","1")||!put("as_cloud_sync_pending","1"))throw Error("Cannot protect saved work");
      };
      const first=await window.asUpdateSafety();
      if(first.needsSync)preserve();
      if(!canReload(manual))return false;
      // Verify the new shell before navigating, not just its version number.
      const next=new URL(location.href);
      next.searchParams.set("appv",target+"-"+Date.now());
      const shell=await fetchWithDeadline(next.toString());
      const fresh=shell.match(/update-gate\.js\?v=(\d{1,5}\.\d{1,5}\.\d{1,5})["']/)?.[1];
      if(!isVersion(fresh)||compareVersions(fresh,target)<0||compareVersions(fresh,LOADED)<=0)throw Error("New app shell not available yet");
      if(compareVersions(fresh,target)>0){target=fresh;rememberTarget(fresh);next.searchParams.set("appv",target+"-"+Date.now());}
      if(!canReload(manual))return false;
      // Check whether interaction began while the update downloaded.
      await waitForWorker();
      const final=await window.asUpdateSafety();
      if(final.needsSync)preserve();
      if(!canReload(manual))return false;
      if(!put(KEYS.required,model.required)||!put(KEYS.requested,target)||!put(KEYS.attempt,String(Date.now())))throw Error("Cannot save update status");
      manualTarget="";
      location.replace(next.toString());
      return true;
    }catch{
      retryAt=Date.now()+retryMs;
      return false;
    }finally{busy=false;}
  }
  async function tick(force=false){
    if(busy||checking||!navigator.onLine||document.hidden)return;
    if(force||Date.now()-lastCheck>=checkMs){
      checking=true;lastCheck=Date.now();
      try{const data=await fetchWithDeadline("./app-version.json?auto="+Date.now(),true);rememberTarget(data.version);}catch{/* No update popup or loss of existing work. */}
      finally{checking=false;}
    }
    const target=higher(model.required,manualTarget);
    if(isVersion(target))await applyUpdate(target,Boolean(manualTarget));
  }
  // Remove only the retired mandatory modal and its specific inert locks.
  // Never clear storage, the session, entry queues, or legitimate dialogs.
  function recoverLegacyGate(){
    const root=document.documentElement,overlay=document.getElementById?.("mandatoryUpdateGate");
    if(!overlay&&!root?.classList?.contains("as-update-lock")&&!root?.classList?.contains("as-update-login"))return;
    root?.classList?.remove("as-update-lock","as-update-login");overlay?.remove();
    const container=document.querySelector?.(".app-container"),main=document.getElementById?.("mainApp");
    if(container)container.inert=false;if(main)main.inert=false;
  }
  window.asMandatoryUpdate={
    current:LOADED,
    request:async v=>{const target=higher(higher(LOADED,CURRENT),v);if(compareVersions(target,LOADED)<=0){recoverLegacyGate();return false;}rememberTarget(target);manualTarget=target;return await applyUpdate(target,true);},
    blocksPages:()=>false,
    policy:initialUpdatePolicy,
    check:()=>tick(true),
    tick:()=>tick(false)
  };
  const activity=()=>{lastInteraction=Date.now();};
  for(const name of ["pointerdown","keydown","input","change","submit","focusin"])document.addEventListener(name,activity,{capture:true,passive:true});
  document.addEventListener("visibilitychange",()=>{if(!document.hidden){recoverLegacyGate();activity();tick(true);}});
  window.addEventListener("online",()=>tick(true));
  // Resume from browser history or an installed app kept in memory.
  window.addEventListener("pageshow",event=>{recoverLegacyGate();if(event.persisted)tick(true);});
  navigator.serviceWorker?.addEventListener?.("message",event=>{if(event.data?.type==="as-staff-shell-ready"){rememberTarget(event.data.version);tick(true);}});
  window.addEventListener("load",recoverLegacyGate);
  window.addEventListener("as:staff-auth-ready",activity);
  document.addEventListener("DOMContentLoaded",()=>{
    recoverLegacyGate();
    tick(true);
    setInterval(()=>tick(),10000);
  });
})();
