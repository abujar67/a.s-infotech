/* Staff-only first-screen mandatory update gate. Storage markers never contain a PIN. */
(() => {
  "use strict";
  const CURRENT="2.2.30";
  const KEYS={accepted:"as_staff_update_accepted_v1",required:"as_staff_update_required_v1",requested:"as_staff_update_requested_v1"};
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
  function initialUpdatePolicy(current,accepted,required,requested,legacy){
    accepted=isVersion(accepted)?accepted:"";
    required=isVersion(required)?required:"";
    requested=isVersion(requested)?requested:"";
    // Only a real loaded shell at/above the requested version can finish an
    // explicitly requested update. A stale reload cannot clear the gate.
    if(requested&&compareVersions(current,requested)>=0&&(!required||compareVersions(current,required)>=0)){
      return {accepted:current,required:"",requested:"",locked:false,completed:true};
    }
    if(!accepted&&!required&&!requested&&!legacy)return {accepted:current,required:"",requested:"",locked:false,completed:false};
    if(!accepted&&legacy)required=higher(required,current);
    if(accepted&&compareVersions(current,accepted)>0)required=higher(required,current);
    if(accepted&&compareVersions(accepted,current)>0)required=higher(required,accepted);
    if(requested)required=higher(required,requested);
    return {accepted,required,requested,locked:Boolean(required),completed:false};
  }
  const read=k=>{try{return localStorage.getItem(k)||"";}catch{return "";}};
  const put=(k,v)=>{try{if(v)localStorage.setItem(k,v);else localStorage.removeItem(k);return true;}catch{return false;}};
  const hadAppData=["as_cloud_session","as_current_staff","as_login_cache_profile_v1","as_staff_cache_reset_v3","as_staff_list","as_entries","as_payments","as_last_confirmed_sync"].some(k=>Boolean(read(k)));
  let model=initialUpdatePolicy(CURRENT,read(KEYS.accepted),read(KEYS.required),read(KEYS.requested),hadAppData);
  put(KEYS.accepted,model.accepted);put(KEYS.required,model.required);put(KEYS.requested,model.requested);
  let checking=Boolean(navigator.onLine),busy=false,signInOnly=false,latest=CURRENT,lastCheck=0,overlay,button,title,versions,message;
  // Apply before the body paints. A short online version check blocks entry
  // screens; a device with no known newer version still works offline.
  const root=document.documentElement;
  if(model.locked||checking)root.classList.add("as-update-lock");
  function requiredTarget(){return higher(model.required,latest);}
  function persistRequirement(v){
    if(!isVersion(v))return;
    model.required=higher(model.required,v);model.locked=true;
    put(KEYS.required,model.required);
  }
  function setUi(lock,login=false){
    signInOnly=login;
    root.classList.toggle("as-update-lock",lock&&!login);
    root.classList.toggle("as-update-login",lock&&login);
    if(overlay)overlay.hidden=!lock||login;
    const container=document.querySelector(".app-container"),main=document.getElementById("mainApp");
    if(container)container.inert=Boolean(lock&&!login);
    if(main)main.inert=Boolean(lock);
    if(!lock)signInOnly=false;
  }
  function render(text=""){
    if(!overlay)return;
    if(signInOnly){setUi(true,true);return;}
    setUi(model.locked||checking,false);
    if(!model.locked&&!checking)return;
    title.textContent=checking&&!model.locked?"CHECKING APP VERSION":"UPDATE REQUIRED";
    versions.textContent=checking&&!model.locked?"V"+CURRENT:"Current "+(model.accepted?"V"+model.accepted:"older installation")+"  →  V"+requiredTarget();
    message.textContent=text||(checking&&!model.locked?"Checking the latest Staff App version…":navigator.onLine?"Update to continue. Saved Entry, Payment and BGL work will stay on this device.":"Connect to the internet to complete the required update. Your saved work remains on this device.");
    button.hidden=checking&&!model.locked;
    button.disabled=busy;
    button.textContent=busy?"UPDATING…":navigator.onLine?"UPDATE NOW":"RETRY";
  }
  async function checkVersion(){
    if(busy||signInOnly)return;
    if(!navigator.onLine){checking=false;render();return;}
    checking=true;render();lastCheck=Date.now();
    const abort=new AbortController(),timer=setTimeout(()=>abort.abort(),3000);
    try{
      const response=await fetch("./app-version.json?gate="+Date.now(),{cache:"no-store",signal:abort.signal});
      if(!response.ok)throw Error("Version not available");
      const data=await response.json();
      if(!isVersion(data.version))throw Error("Invalid version");
      latest=higher(CURRENT,data.version);
      if(compareVersions(latest,CURRENT)>0)persistRequirement(latest);
    }catch{
      // If the version endpoint is unreachable, never erase a previously
      // verified requirement or invent one for a fresh offline session.
    }finally{clearTimeout(timer);checking=false;render();}
  }
  async function waitForWorker(){
    if(!navigator.serviceWorker)return;
    const registration=await navigator.serviceWorker.getRegistration();
    if(!registration)return;
    await registration.update();
    const worker=registration.installing||registration.waiting;
    if(!worker||worker.state==="activated"||worker.state==="redundant")return;
    await new Promise(resolve=>{
      let done=false,timer;
      const finish=()=>{if(done)return;done=true;clearTimeout(timer);worker.removeEventListener("statechange",change);resolve();};
      const change=()=>{if(worker.state==="activated"||worker.state==="redundant")finish();};
      timer=setTimeout(finish,10000);worker.addEventListener("statechange",change);change();
    });
  }
  async function applyUpdate(target=requiredTarget()){
    if(busy)return;
    if(!isVersion(target))target=CURRENT;
    persistRequirement(target);
    if(!navigator.onLine){render("Connect to the internet and tap Retry. No local work has been deleted.");return;}
    busy=true;checking=false;render("Checking saved work before update…");
    try{
      if(typeof window.asUpdateSafety!=="function")throw Error("App is still loading. Try again.");
      // A release may be the fix for a broken network or BGL upload. Never
      // trap a Staff device behind a failed sync. The same-origin reload changes
      // only application assets; it does not clear localStorage or IndexedDB.
      // Mark pending work before updating, so even a legacy cache migration
      // cannot erase saved entries, payments or queued slip photographs.
      const preserve=()=>{
        if(!put("as_staff_update_preserve_pending_v1","1")||!put("as_cloud_sync_pending","1"))
          throw Error("Cannot protect saved work. Please retry without clearing app data.");
      };
      let safety=await window.asUpdateSafety();
      if(safety.needsSync){
        preserve();
        render("Saved work protected. Updating the app first; pending sync will retry afterwards.");
      }else render("Installing the update…");
      // A network-first reload can recover even if an older worker update fails.
      try{await waitForWorker();}catch(_workerError){}
      safety=await window.asUpdateSafety();
      if(safety.needsSync)preserve();
      model.requested=requiredTarget();
      if(!put(KEYS.required,model.required)||!put(KEYS.requested,model.requested))throw Error("Cannot save update status. Retry without clearing app data.");
      const next=new URL(location.href);
      next.searchParams.set("appv",model.requested+"-"+Date.now());
      location.replace(next.toString());
    }catch(error){
      busy=false;checking=false;render(String(error?.message||"Update could not complete")+". Saved work has not been deleted. Tap Update Now to retry.");
    }
  }
  window.asMandatoryUpdate={
    current:CURRENT,
    request:async v=>applyUpdate(higher(CURRENT,v)),
    blocksPages:()=>Boolean(model.locked||checking),
    // A pure policy helper is exposed for isolated browser/regression tests.
    policy:initialUpdatePolicy
  };
  window.addEventListener("as:staff-auth-ready",()=>{
    if(!signInOnly)return;signInOnly=false;setUi(true,false);render("Signed in. Syncing pending work…");applyUpdate(requiredTarget());
  });
  window.addEventListener("online",()=>{if(model.locked&&!signInOnly&&!busy)checkVersion();});
  document.addEventListener("DOMContentLoaded",()=>{
    overlay=document.getElementById("mandatoryUpdateGate");
    if(!overlay)return;
    title=document.getElementById("mandatoryUpdateTitle");versions=document.getElementById("mandatoryUpdateVersions");
    message=document.getElementById("mandatoryUpdateMessage");button=document.getElementById("mandatoryUpdateButton");
    button.addEventListener("click",()=>applyUpdate(requiredTarget()));
    render();
    if(navigator.onLine)checkVersion();else{checking=false;render();}
  });
})();
