
(function () {
  "use strict";
  const panel=document.getElementById("staffSettingsPanel"),detail=document.getElementById("staffSettingsDetail");
  let mode="",token=0;
  const pending=()=>localStorage.getItem("as_cloud_sync_pending")==="1";
  function fit(){
    if(panel.classList.contains("hidden"))return;
    const nav=document.getElementById("bottomNav"),main=document.getElementById("mainApp");
    if(!nav||!main)return;
    if(main.scrollTop)main.scrollTop=0;
    const top=panel.getBoundingClientRect().top,bottom=Math.min(nav.getBoundingClientRect().top-4,main.getBoundingClientRect().bottom-(parseFloat(getComputedStyle(main).paddingBottom)||0));
    const h=Math.floor(bottom-top);
    if(h>0){panel.style.setProperty("height",h+"px","important");panel.style.setProperty("max-height",h+"px","important");panel.style.setProperty("--settings-tile-height",Math.max(30,Math.min(44,Math.floor((h-300)/4)))+"px");}
  }
  function draw(theme,title,rows,note="",action=null){
    detail.dataset.theme=theme;panel.querySelectorAll("[data-staff-setting]").forEach(b=>{const active=b.dataset.staffSetting===mode;b.classList.toggle("ci-selected",active);b.setAttribute("aria-pressed",String(active));});const heading=document.createElement("h3");heading.className="ci-title";heading.textContent=title;
    const grid=document.createElement("div");grid.className="ci-grid";
    for(const [label,value,wide] of rows){const cell=document.createElement("div");cell.className="ci-cell"+(wide?" ci-wide":"");const a=document.createElement("small"),b=document.createElement("strong");a.textContent=label;b.textContent=String(value??"—");if(["Internet","Supabase","Sync status"].includes(label)){const v=String(value).toUpperCase();b.dataset.live=["ONLINE","REACHABLE","API REACHABLE","UP TO DATE","SYNCED"].includes(v)?"good":["OFFLINE","SYNC FAILED","FAILED","CHECK FAILED"].includes(v)?"bad":"wait";b.textContent="● "+b.textContent;}cell.append(a,b);if(label==="Last confirmed sync"){const age=document.createElement("small");age.className="ci-age";cell.append(age);}grid.append(cell);}
    detail.replaceChildren(heading,grid);
    if(note){const p=document.createElement("p");p.className="ci-note";p.textContent=note;detail.append(p);}
    if(action){const b=document.createElement("button");b.type="button";b.className="ci-action";b.textContent=action[0];b.onclick=action[1];detail.append(b);}
    detail.classList.remove("hidden");updateAge();requestAnimationFrame(fit);
  }
  function profile(){let p={};try{p=JSON.parse(localStorage.getItem("as_current_staff")||"{}")||{}}catch{}draw("profile","◆ STAFF IDENTITY",[["Name",p.name],["Role",p.role],["Bank",p.bankName||p.bank,true],["Branch",p.branchName||p.branch],["Mobile",p.mobileNumber],["Staff ID",p.customId||p.id,true]]);}
  function updateAge(){const el=detail.querySelector(".ci-age");if(!el)return;const raw=el.closest(".ci-cell")?.querySelector("strong")?.textContent;const m=raw?.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4}),?\s+(\d{1,2}):(\d{2}):(\d{2})\s*(AM|PM)$/i);if(!m){el.textContent="";return}const date=new Date(+m[3],+m[2]-1,+m[1],(+m[4]%12)+(m[7].toUpperCase()==="PM"?12:0),+m[5],+m[6]);const n=Math.max(0,Math.floor((Date.now()-date.getTime())/60000));el.textContent=n<1?"Just now":n<60?n+" min ago":Math.floor(n/60)+" hr ago";}
  let healthBusy=false;
  function renderSyncHealth(s){
    const note=[s.reason,s.legacyUnknown?"Earlier pending work will be verified on retry.":"",s.heldBgl?String(s.heldBgl)+" earlier BGL photo(s) kept on this device; no upload scheduled.":"",...(s.details||[])].filter(Boolean).join("\n");
    draw("health","◆ SYNC STATUS",[["Synced entries",document.getElementById("syncedCount")?.textContent||"—"],["Sync status",s.label],["Pending entry",s.entries],["Pending payment",s.legacyUnknown?"Check pending":s.payments],["Pending BGL",s.bgl??"Unknown"],["Last confirmed sync",s.last||"Not recorded",true]],note||"Pending records remain saved on this device.",[s.hasWork||s.reason?"RETRY SYNC":"SYNC NOW",retrySyncHealth]);
  }
  async function retrySyncHealth(){
    if(healthBusy)return;healthBusy=true;
    draw("health","◆ SYNC STATUS",[["Sync status","SYNCING"]],"Checking Entry, Payment and BGL photo queue…");
    try{await window.asSettingsSync();const s=await window.asSyncSummary();if(mode==="health")renderSyncHealth(s);}
    catch(e){if(mode==="health"){const s=await window.asSyncSummary();renderSyncHealth({...s,reason:s.reason||String(e.message||"Sync could not complete")});}}
    finally{healthBusy=false;}
  }
  setInterval(()=>{if(mode==="health"&&!panel.classList.contains("hidden"))updateAge()},30000);
  window.addEventListener("as:sync-status",e=>{if(mode==="health"&&!healthBusy&&!panel.classList.contains("hidden"))renderSyncHealth(e.detail);});
  async function health(){
    const t=++token;healthBusy=true;
    draw("health","◆ SYNC STATUS",[["Sync status","Checking…"]]);
    try{const s=await window.asSyncSummary();if(t===token&&mode==="health")renderSyncHealth(s);}
    catch{if(t===token&&mode==="health")draw("health","◆ SYNC STATUS",[["Sync status","NOT VERIFIED"]],"Unable to verify cloud status.",["RETRY",retrySyncHealth]);}
    finally{healthBusy=false;}
  }
  async function apphealth(){const t=++token;draw("apphealth","◆ DB & APP HEALTH",[["API response","Checking…"],["Database","Checking…"]],"Running read-only diagnostics…");try{const s=await window.asAppHealth();if(t!==token||mode!=="apphealth")return;draw("apphealth","◆ DB & APP HEALTH",[["Database provider","SUPABASE"],["App version",s.version],["API response",s.ms],["Database",s.db],["DB permission",s.permission],["Local data",s.cache],["App storage",s.storage],["Page load",s.load],["API errors (last 20)",s.errors],["App status",s.status]],s.note,["RUN HEALTH CHECK",apphealth]);}catch(e){if(t===token&&mode==="apphealth")draw("apphealth","◆ APP HEALTH",[["Status","Check unavailable",true]],"Unable to complete diagnostics.",["RETRY",apphealth]);}}
  async function connection(){
    const request=++token;draw("connection","◆ CONNECTION",[["Internet",navigator.onLine?"ONLINE":"OFFLINE"],["Supabase","CHECKING…"]],"Checking connection status…");
    try{
      const c=await window.asConnectionInfo();if(request!==token||mode!=="connection")return;
      draw("connection","◆ CONNECTION",[["Internet",c.internet],["Supabase",c.supabase],["Google Drive",c.drive,true],["Telegram",c.telegram,true],["Google Sheets",c.sheets,true],["Background Sync",c.background,true]],"Configured ≠ delivery verified. Drive, Telegram and Sheets are not live-tested here.",["CHECK CONNECTION",connection]);
    }catch(e){if(request===token&&mode==="connection")draw("connection","◆ CONNECTION",[["Status","CHECK FAILED"]],"Connection verification unavailable.",["CHECK AGAIN",connection]);}
  }
  async function noticeBoard(){
    const request=++token;draw("notice","◆ NOTICE BOARD",[],"Checking Staff notices…");
    try{
      const result=await window.asNoticeBoard();if(request!==token||mode!=="notice")return;
      const fmt=value=>{const date=new Date(value||"");return Number.isFinite(+date)?date.toLocaleString("en-IN",{timeZone:"Asia/Kolkata",dateStyle:"short",timeStyle:"short"}):"";
      };
      const rows=result.rows.map(n=>[n.title+(n.createdAt?" · "+fmt(n.createdAt):""),n.message,true]);
      const note=result.live?(rows.length?"Notices published by Admin.":"No active notices."):result.available?"Offline copy · Last checked "+fmt(result.verifiedAt):"No verified notices on this device. Connect to the internet to check.";
      draw("notice","◆ NOTICE BOARD",rows,note,!result.live?["CHECK AGAIN",noticeBoard]:null);
    }catch(e){if(request===token&&mode==="notice")draw("notice","◆ NOTICE BOARD",[],"Notice check unavailable.",["CHECK AGAIN",noticeBoard]);}
  }
  function security(note=""){draw("security","◆ SECURE ACCESS",[["Session",localStorage.getItem("as_current_staff")?"Signed in":"Signed out"],["PIN","Personal · 4 digits"]],note||"Change your own PIN securely. Admin can still reset it if forgotten.",["CHANGE PIN",changePin]);}
  function changePin(){
    draw("security","◆ CHANGE PIN",[],"Current PIN is required. Keep your new PIN private.");
    detail.querySelector(".ci-grid")?.remove();
    const form=document.createElement("form");form.autocomplete="off";form.style.cssText="display:grid;gap:7px;margin-top:7px;";
    const input=(label,autocomplete)=>{
      const row=document.createElement("label");row.style.cssText="display:grid;grid-template-columns:minmax(88px,1fr) minmax(0,1fr);align-items:center;gap:6px;font-size:11px;font-weight:800;color:#334155;";
      const title=document.createElement("span");title.textContent=label;
      const field=document.createElement("input");
      field.type="password";field.inputMode="numeric";field.autocomplete=autocomplete;field.maxLength=4;field.minLength=4;field.pattern="[0-9]{4}";field.required=true;field.setAttribute("aria-label",label);
      field.style.cssText="height:34px;width:100%;min-width:0;text-align:center;letter-spacing:.35em;border-radius:8px;font-size:16px;background:#fff;color:#1e293b;box-sizing:border-box;";
      field.addEventListener("input",()=>{field.value=field.value.replace(/[^0-9]/g,"").slice(0,4);});
      row.append(title,field);form.append(row);return field;
    };
    const oldPin=input("CURRENT PIN","current-password"),newPin=input("NEW PIN","new-password"),confirmPin=input("CONFIRM PIN","new-password");
    const status=document.createElement("p");status.className="ci-note";status.setAttribute("role","status");status.setAttribute("aria-live","polite");form.append(status);
    const actions=document.createElement("div");actions.style.cssText="display:grid;grid-template-columns:1fr 1fr;gap:7px;";
    const cancel=document.createElement("button");cancel.type="button";cancel.className="ci-action";cancel.textContent="CANCEL";cancel.style.background="#64748b";cancel.onclick=()=>security();
    const save=document.createElement("button");save.type="submit";save.className="ci-action";save.textContent="SAVE PIN";
    actions.append(cancel,save);form.append(actions);detail.append(form);
    form.addEventListener("submit",async ev=>{
      ev.preventDefault();if(save.disabled)return;
      if(!navigator.onLine){status.textContent="Connect to the internet first.";status.style.color="#b42318";return;}
      if(newPin.value!==confirmPin.value){status.textContent="New PIN and confirmation do not match.";status.style.color="#b42318";confirmPin.value="";confirmPin.focus();return;}
      if(oldPin.value===newPin.value){status.textContent="Choose a different new PIN.";status.style.color="#b42318";return;}
      const oldValue=oldPin.value,newValue=newPin.value,confirmation=confirmPin.value;
      oldPin.value=newPin.value=confirmPin.value="";save.disabled=cancel.disabled=true;save.textContent="SAVING…";status.textContent="Verifying securely…";status.style.color="#345674";
      try{const result=await window.asChangeOwnPin(oldValue,newValue,confirmation);if(form.isConnected&&mode==="security")security(result.message||"PIN changed successfully.");}
      catch(err){if(form.isConnected){status.textContent=String(err?.message||"PIN change could not be confirmed.");status.style.color="#b42318";save.disabled=cancel.disabled=false;save.textContent="SAVE PIN";}}
    });
    if(!navigator.onLine){status.textContent="Connect to the internet to change PIN.";status.style.color="#b42318";}
    requestAnimationFrame(fit);
  }
  document.addEventListener("click",e=>{const nav=e.target.closest?.("#bottomNav [data-tab]");if(nav){token++;mode="";if(nav.dataset.tab==="settings"){mode="profile";profile();requestAnimationFrame(fit)}return}const b=e.target.closest?.("#staffSettingsPanel [data-staff-setting]");if(!b)return;token++;mode=b.dataset.staffSetting;if(mode==="profile")profile();else if(mode==="health")health();else if(mode==="security")security();else if(mode==="apphealth")apphealth();else if(mode==="connection")connection();else if(mode==="notice")noticeBoard();else if(mode==="logout"){window.asStaffLogout?.();}});
  window.addEventListener("resize",fit);window.visualViewport?.addEventListener("resize",fit);
  ["online","offline"].forEach(x=>window.addEventListener(x,()=>{if(mode==="health"&&!panel.classList.contains("hidden"))health();if(mode==="connection"&&!panel.classList.contains("hidden"))connection();if(navigator.onLine&&mode==="notice"&&!panel.classList.contains("hidden"))noticeBoard()}));
  profile();

})();
