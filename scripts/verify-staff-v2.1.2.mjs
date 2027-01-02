import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";
import {spawnSync} from "node:child_process";
import os from "node:os";
import path from "node:path";
import {pathToFileURL} from "node:url";

const read = file => fs.readFileSync(file, "utf8");
const js = read("www/script.js");
const rawHtml = read("www/index.html");
const rawStaff = read("www/staff.html");
// Reassemble the production CSS/JS for legacy static checks after the
// v2.2.48 extraction. Keep the actual page references and separately verify
// the deployed assets below rather than dropping any regression assertions.
const layoutCss = read("www/staff-legacy-layout.css");
const reportUiJs = read("www/staff-report-ui.js");
const settingsUiJs = read("www/staff-settings-ui.js");
function testPage(markup) {
  return markup
    .replace(/<link rel="stylesheet" href="staff-legacy-layout\.css\?v=[^"]+" \/>/,
      "<style id=\"staff-extracted-css-for-test\">\n" + layoutCss + "\n</style>")
    .replace(/<script src="staff-report-ui\.js\?v=[^"]+"><\/script>/,
      "<script>\n" + reportUiJs + "\n</script>")
    .replace(/<script src="staff-settings-ui\.js\?v=[^"]+"><\/script>/,
      "<script>\n" + settingsUiJs + "\n</script>");
}
const html = testPage(rawHtml);
const staff = testPage(rawStaff);
const sw = read("www/sw.js");
const backend = read("supabase/functions/app-api/index.ts");
let verified = 0;
const check = (condition, message) => { assert.ok(condition, message); verified++; };

for (const [name, source] of [["script.js", js], ["sw.js", sw], ["background-sync.js", read("www/background-sync.js")], ["entry-scroll-fit.js", read("www/entry-scroll-fit.js")]]) {
  new vm.Script(source, { filename: name });
  verified++;
}
for (const [name, source] of [["index.html", html], ["staff.html", staff]]) {
  let count = 0;
  for (const match of source.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)) {
    if (/\bsrc\s*=/.test(match[1])) continue;
    new vm.Script(match[2], { filename: name + " inline script " + count });
    count++;
  }
  check(count >= 10, name + ": expected active inline scripts");
  const ids = new Set([...source.matchAll(/\bid=["']([^"']+)["']/g)].map(x => x[1]));
  for (const id of ["loginPin","loginForm","tabDashboard","tabEntry","tabPayment","tabDue",
                    "formAgentEntry","formBankEntry","formBglEntry","formExpenseEntry",
                    "paymentForm","bottomNav","deskWorkRing","deskAmountRing","deskWeeklyButton","deskRefreshButton","deskBglRows","deskBglButton"]) {
    check(ids.has(id), name + ": missing required " + id);
  }
  for (const retired of ["deskDailyCards","deskWeeklyCards","deskBglCards","deskDateMode"]) {
    check(!ids.has(retired), name + ": retired Desk UI still present: " + retired);
  }
  check(!source.includes('class="desk-period-tabs"'), name + ": Desk period buttons still present");
  check(!ids.has("legacyDashboardData"), name + ": retired hidden dashboard still present");
  check(!ids.has("adminPanelModal"), name + ": retired admin modal still present");
  check(source.includes("V2.2.88"), name + ": release not updated");
}
for(const group of ["agentWorkChips","bankWorkChips"]){
 const part=html.match(new RegExp('<div class="chips-group" id="'+group+'">([\\s\\S]*?)<\\/div>'))?.[1]||"";
 check([...part.matchAll(/data-work="([^"]+)"/g)].map(m=>m[1]).join(",")==="NEW,NAME,BIO,DOB,GEN,MOB","Work button order differs: "+group);
}


/* Records date has actual entries, not unconditional zero cards after month rollover. */
{
  class FixtureNode {
    constructor(){this.children=[];this.className="";this.textContent="";this.style={setProperty:(k,v)=>{this.style[k]=v}};this.listeners={};this.dataset={};this.value="";this.classList={contains:()=>false};}
    replaceChildren(...nodes){this.children=[...nodes];} append(...nodes){this.children.push(...nodes);} appendChild(node){this.children.push(node);return node;}
    setAttribute(k,v){this[k]=v;} addEventListener(k,f){this.listeners[k]=f;} getBoundingClientRect(){return {top:100,bottom:700};}
  }
  class FixtureDate extends Date {constructor(...args){super(...(args.length?args:[2027,0,1,12,0,0]));}}
  const nodes=Object.fromEntries(["tabDue","quickReportDate","quickReportGrid","quickReportTotals","quickReportPager","quickReportPrev","quickReportNext","quickReportPageLabel","bottomNav"].map(k=>[k,new FixtureNode()]));
  let saved=[];
  const localStorage={getItem:()=>JSON.stringify(saved)};
  const window={innerHeight:800,addEventListener:()=>{},setInterval:()=>{},setTimeout:()=>{}};
  vm.runInNewContext(reportUiJs,{document:{getElementById:k=>nodes[k],createElement:()=>new FixtureNode(),addEventListener:()=>{},hidden:false},window,localStorage,Date:FixtureDate,MutationObserver:class {observe(){}},requestAnimationFrame:()=>{}});
  const grid=nodes.quickReportGrid,picker=nodes.quickReportDate;
  const refresh=rows=>{saved=rows;picker.value="2027-01-01";picker.listeners.change();};
  const row=(type,extra={})=>({dateKey:"2027-01-01",type,...extra});
  const titles=()=>grid.children.filter(n=>n.className.includes("quick-report-card")).map(n=>n.children.find(c=>c.className==="pearl-name")?.textContent);
  const labels=()=>grid.children.find(n=>n.className.includes("quick-bgl-card"))?.children[1].children.map(n=>n.dataset.label)||[];
  refresh([]);check(titles().length===0&&grid.children.length===1&&grid.children[0].textContent==="NO ENTRIES FOR THIS DATE"&&picker.value==="2027-01-01","New month empty Records must not show BANK/BGL placeholders");
  check(nodes.quickReportTotals.children.slice(0,3).map(n=>n.textContent).join(",")==="EXE 00,REJ 00,TOT 00","Empty Records counts or date header changed");
  refresh([row("agent",{agentName:"FIXTURE",status:"Executed"})]);check(titles().join(",")==="FIXTURE"&&grid.style.gridTemplateRows==="repeat(1, minmax(0, 1fr))","Associate-only day rendered extra financial cards");
  refresh([row("bank",{amount:0})]);check(titles().join(",")==="BANK","A real zero-amount Bank entry must remain visible");
  refresh([row("bgl",{bglAmount:0,bglDeposit:0})]);check(titles().join(",")==="BGL"&&labels().join(",")==="Amt.,Dep."&&grid.style.gridTemplateRows==="clamp(28px, 5dvh, 42px)","A real BGL entry must show its own compact card without an empty row or EXP field");
  refresh([row("expense",{total:100})]);check(titles().join(",")==="EXPENSES"&&labels().join(",")==="Exp.","Expense-only records should never show absent BANK/BGL values");
  refresh([row("agent",{agentName:"FIXTURE",status:"Rejected"}),row("bank",{amount:125}),row("bgl",{bglAmount:500,bglDeposit:300}),row("expense",{total:50})]);
  check(titles().join(",")==="FIXTURE,BANK,BGL & EXP"&&labels().join(",")==="Amt.,Dep.,Exp."&&grid.style.gridTemplateRows==="repeat(1, minmax(0, 1fr)) clamp(28px, 5dvh, 42px)","Mixed day should retain correct two-column layout and compact combined card");
  refresh([]);check(grid.children.length===1&&titles().length===0,"Date change retained stale report cards");
  console.log("Records empty/associate/bank/BGL/expense-only and mixed date rendering passed.");
}

const decorativeStyles=["www/style.css","www/ui-refresh.css","www/crystal.css","www/deep-crystal.css","www/mobile-login-nav.css"].map(read);
decorativeStyles.push(...[...html.matchAll(/<style\b[^>]*>([\s\S]*?)<\/style>/gi)].map(m=>m[1]));
decorativeStyles.push(js.slice(js.indexOf("    overlay.innerHTML = `<style>\n    #loginLoadingWelcome"),js.indexOf("</style>",js.indexOf("    overlay.innerHTML = `<style>\n    #loginLoadingWelcome"))));
// Bright UI deliberately uses subtle shadows. Reject expensive blur filters,
// not design-approved CSS shadows or transitions.
check(read("www/bright-ui.css").includes("backdrop-filter:none!important") &&
      read("www/bright-ui.css").includes("-webkit-backdrop-filter:none!important"),
      "Bright theme must explicitly disable old glass backdrop blur");
for(const source of decorativeStyles){
  check(!/(?:^|[;{]\s*)\s*filter\s*:[^;}]*(?:blur|drop-shadow)\(/gmi.test(source),"Staff stylesheet still uses a heavy filter");
}
check(!html.includes('data-sync-state="synced"')&&!js.includes("button.dataset.syncState=status.state"),"Retired refresh sync dot remains");

const elementIds = new Set([...html.matchAll(/\bid=["']([^"']+)["']/g)].map(x => x[1]));
for (const m of js.matchAll(/document\.getElementById\(["']([^"']+)["']\)\.addEventListener\(/g)) {
  check(elementIds.has(m[1]), "Unprotected listener is missing DOM node: " + m[1]);
}
const core = ["handleLogin","handleAgentEntrySubmit","handleBankEntrySubmit","handleBglEntrySubmit",
              "handleExpenseEntrySubmit","handlePaymentSubmit","refreshCloudSharedData",
              "syncAppData","processBglUploadQueue","renderCompactDeskDashboard","renderDashboard"];
for (const name of core) check(js.includes("function " + name + "("), "Critical function missing: " + name);

for (const path of ["www/style.css","www/crystal.css","www/deep-crystal.css",
                    "www/mobile-login-nav.css","www/ui-refresh.css"]) {
  const css = read(path);
  let depth = 0, quote = "", escaped = false, comment = false;
  for (let i = 0; i < css.length; i++) {
    const c = css[i], next = css[i + 1];
    if (comment) { if (c === "*" && next === "/") { comment = false; i++; } continue; }
    if (quote) { if (escaped) escaped = false; else if (c === "\\") escaped = true; else if (c === quote) quote = ""; continue; }
    if (c === "/" && next === "*") { comment = true; i++; continue; }
    if (c === "'" || c === '"') { quote = c; continue; }
    if (c === "{") depth++;
    if (c === "}") depth--;
    check(depth >= 0, path + " has extra close brace");
  }
  check(depth === 0, path + " has unmatched braces");
}
check(sw.includes("v2.2.88-auto-update") && !sw.includes("2.1.0"), "Service Worker cache version mismatch");
for (const asset of ["style.css","crystal.css","deep-crystal.css","mobile-login-nav.css",
                     "ui-refresh.css","script.js","entry-scroll-fit.js"]) {
  check(sw.includes(asset + "?v=" + {"style.css":"2.2.88","ui-refresh.css":"2.2.88","crystal.css":"2.2.88","deep-crystal.css":"2.2.88","mobile-login-nav.css":"2.2.88","entry-scroll-fit.js":"2.2.88","script.js":"2.2.88"}[asset]), "Service Worker missing versioned asset: " + asset);
}
check(sw.includes("event.request.mode === 'navigate'"), "Offline shell route removed");
check(js.includes("CLOUD_SYNC_PENDING_KEY") && js.includes("cloudRetryDelay(error)"), "Retry policy missing");
check(js.includes("deleteBglQueueItem(item.id)") && js.includes('result.success !== true'),
      "BGL upload acknowledgement guard missing");
check(!js.includes("desk-period-tab") && !js.includes("deskDateMode"), "Desk period handlers must be removed");
check(js.includes("const weeklyTotals =") && js.includes("class=\"payment-weekly-total\""), "Weekly fixed total missing");
check(html.includes("grid-template-columns:repeat(3,minmax(0,1fr)) minmax(0,4fr)!important")&&html.includes("min-width:max-content!important"),"Report date navigator has incorrect tracks");
check(layoutCss.includes("#paymentHistoryList") && layoutCss.includes(".payment-weekly-total") && staff.includes("payment-total-table"), "Fixed total layout missing");
check(js.includes("snapshot?.entries") && js.includes("snapshot?.payments"),
      "Desk snapshot optimization missing");
check(js.includes("staffSession ? (checkNow?5000:20000) : 60000"), "Staff refresh throttling missing");
check(js.includes("await ensureReportLibraries()"), "On-demand PDF library loader missing");

function extract(name) {
  const pos = js.search(new RegExp("^  (?:async )?function " + name + "\\(", "m"));
  assert.ok(pos >= 0, "Function definition missing: " + name);
  const end = js.indexOf("\n  }", pos);
  assert.ok(end > pos, "No function end: " + name);
  return js.slice(pos, end + 4);
}
const batchFn = vm.runInNewContext(extract("staffSyncBatches") + "\nstaffSyncBatches;");
const entries = Array.from({length:451}, (_,i)=>({id:"E" + i}));
const payments = Array.from({length:222}, (_,i)=>({id:"P" + i}));
const batches = batchFn(entries, payments);
check(batches.length === 3, "451 entry batch count");
check(batches.every(x=>x.entries.length <= 200 && x.payments.length <= 200), "oversized Staff sync batch");
check(batches.flatMap(x=>x.entries).map(x=>x.id).join(",") === entries.map(x=>x.id).join(","),
      "Offline entry batch missing or duplicated");
check(batches.flatMap(x=>x.payments).map(x=>x.id).join(",") === payments.map(x=>x.id).join(","),
      "Payment batch missing or duplicated");
check(batchFn([],[]).length === 0, "Empty queue should avoid needless API calls");

const accounting = vm.runInNewContext(extract("accountingRecords") + "\naccountingRecords;", {
  STORAGE_KEYS: {ENTRIES:"entries", PAYMENTS:"payments"},
  dateInRange: (date,start,end)=>date >= start && date <= end,
  getAgentStatsMap: ()=>({}),
  getEntryAmount: e => Number(e.amount || 0),
  readJSON: ()=>{throw Error("The Desk snapshot must not read localStorage repeatedly");}
});
const snapshot = {entries:[{dateKey:"2026-12-25",amount:250},{dateKey:"2026-12-26",amount:100}],
  payments:[{dateKey:"2026-12-25",amount:110},{dateKey:"2026-12-26",amount:90}],statsMap:{}};
const result = accounting("2026-12-25","2026-12-25",snapshot);
check(result.entries.length === 1 && result.payments.length === 1, "Scoped daily accounting failed");
check(result.amount === 250 && result.paid === 110, "Scoped totals were changed");

const rows = {
  staff:[{id:"S1",value:{id:"S1",name:"STAFF"}}],
  entries:Array.from({length:1103},(_,i)=>({id:"E"+String(i).padStart(5,"0"),
    value:{id:"E"+i,dateKey:"2026-12-26",amount:1}})),
  agents:[{id:"ASSOC",value:{name:"ASSOC",rate:250}}],
  payments:[{id:"PAY1",value:{id:"PAY1",amount:70}}]
};
const requested = [];
const loadCloudPages = vm.runInNewContext(extract("loadCloudPages") + "\nloadCloudPages;", {
  APP_MODE:"staff", Date, Promise,
  todayDateKey: ()=>"2026-12-26",
  callCloudApi: async (action,payload)=>{
    if(action==="associateDueCarry")return {success:true,before:"2026-12-20",rows:[]};
    assert.equal(action,"loadPage");
    const items = rows[payload.collection];
    assert.ok(items, "Staff requested an Admin-only collection");
    const start = payload.after ? items.findIndex(x=>x.id === payload.after)+1 : 0;
    const page = items.slice(start,start+500);
    requested.push(payload.collection);
    return {rows:page,next:page.length===500 ? page[page.length-1].id : null};
  }
});
const loaded = await loadCloudPages({staffOnly:true});
check(loaded.entries.length === 1103, "Cloud pagination dropped Staff rows");
check(loaded.dueCarry && loaded.dueCarry.before==="2026-12-20" && loaded.dueCarry.rows.length===0, "Staff missing verified carry snapshot");
check(loaded.staff.length === 1 && loaded.payments.length === 1, "Cloud collections mismatch");
check(Object.keys(loaded.agents).length === 1, "Associate registry missing");
check(requested.filter(x=>x === "entries").length === 3, "Cloud pagination did not advance");
check(requested.every(x=>["staff","entries","agents","payments"].includes(x)), "Admin data requested by Staff");

check(backend.includes('if(ADMIN_ONLY.has(name))return json({success:true,rows:[],next:null});'),
      "Server Admin-only pagination guard missing");
check(backend.includes('query=query.gt("record_id",cursor)'),
      "Backend stable keyset cursor missing");
check(backend.includes('sameBranch(value,user,staffRows)'),
      "Backend branch visibility check missing");
check(backend.includes('if(page.length===pageSize){filled=true;break;}'),
      "Backend must stop at page size");
const syncStart = js.indexOf("async function syncAppData(");
const sendStart=js.indexOf('await callCloudApi("sync"',syncStart);
const ackStart=js.indexOf("writeJSON(STORAGE_KEYS.SYNCED_ENTRY_IDS",syncStart);
const deliveryStart=js.indexOf("deliverBatches(batches,{send,onConfirmed})",syncStart);
check(syncStart>=0&&sendStart>syncStart&&ackStart>sendStart&&deliveryStart>ackStart&&js.includes("confirmedUnchangedEntryIds(batch.entries")&&js.includes("acknowledgePayments(batch.payments.map"),
 "Only confirmed per-batch IDs may be acknowledged");



const nav = vm.runInNewContext(
  "let navigationSwitchToken = 0;\n" + extract("scheduleNavigationTask") + "\nscheduleNavigationTask;",
  (() => {
    const callbacks = [], timers = [];
    const environment = {
      callbacks, timers,
      requestAnimationFrame: callback => { callbacks.push(callback); return callbacks.length; },
      window: { setTimeout: callback => { timers.push(callback); return timers.length; } }
    };
    return environment;
  })()
);
// Independent cancellation test of the scheduler used by the live navigation.
const frames = [], timeouts = [], navResult = [];
const scheduler = vm.runInNewContext(
  "let navigationSwitchToken = 0;\n" + extract("scheduleNavigationTask") + "\nscheduleNavigationTask;",
  {
    requestAnimationFrame: callback => frames.push(callback),
    window: { setTimeout: callback => timeouts.push(callback) }
  }
);
scheduler(() => navResult.push("old page"));
scheduler(() => navResult.push("new page"));
while (frames.length) frames.shift()();
while (timeouts.length) timeouts.shift()();
check(navResult.join(",") === "new page", "Rapid navigation must cancel outdated page rendering");

let deskRenderCount = 0, paymentRenderCount = 0;
const page = { classList: { contains: name => false } };
const renderContext = {
  navigationRenderedVersion: new Map(), navigationDataVersion: 1,
  document: {getElementById: id => ["tabDashboard","tabPayment"].includes(id) ? page : null},
  renderDashboard: () => deskRenderCount++,
  renderPaymentTab: () => paymentRenderCount++,
  console
};
const renderNav = vm.runInNewContext(
  extract("renderCurrentNavigationTab") + "\nrenderCurrentNavigationTab;",renderContext);
renderNav("dashboard");
renderNav("dashboard");
check(deskRenderCount === 1, "Unchanged Desk data should be rendered once");
renderContext.navigationDataVersion = 2;
renderNav("dashboard");
check(deskRenderCount === 2, "Desk must rerender after data invalidation");
renderNav("payment");
renderNav("payment");
check(paymentRenderCount === 1, "Payment table should not be recreated unnecessarily");
renderNav("settings");
check(paymentRenderCount === 1, "Settings should not render Payment");
check(js.includes("scheduleNavigationTask(() =>"), "Deferred page navigation missing");
const switchStart = js.indexOf("function switchMainTab(");
const switchEnd = js.indexOf("function switchLogsView(",switchStart);
const switchSource = js.slice(switchStart,switchEnd);
check(switchSource.includes("scheduleNavigationTask"), "Page navigation must defer expensive work");
check(!switchSource.includes("refreshStaffPageData(true)"), "Page tap must not launch forced full load");
check(js.includes('new CustomEvent("as:records-changed"'), "Record update notification missing");
for (const source of [html,staff]) {
  check(source.includes('window.addEventListener("as:records-changed"'),
    "Report is missing event-driven refresh");
  check(!source.includes("window.setInterval(()=>{if(!document.hidden)render(false);},3000)"),
    "Report still runs heavy 3-second polling");
  check(!source.includes('mo.observe(grid,{childList:true})')&&source.includes('id="deskHome"'),
    "Retired Desk resize observer remains or new Desk missing");
}
check(read("www/mobile-login-nav.css").includes("touch-action: manipulation"),
      "Fast tap handling missing");

// Lifetime Due regression: never charge settled work through Dec 27;
// carry later unpaid amounts across a month and seven-day cache boundary.
const dueSource=js.slice(js.indexOf("  const ASSOCIATE_DUE_START_DATE"),js.indexOf("  function getEntryAmount("));
const fixtureProfile={role:"STAFF",id:"fixture",bankName:"UNION BANK OF INDIA",branchName:"SURI"};
const fixtureScope=JSON.stringify([fixtureProfile.role,fixtureProfile.id,fixtureProfile.bankName,fixtureProfile.branchName]);
const entry=(id,dateKey,status="Executed")=>({id,dateKey,type:"agent",agentName:"TEST-ALPHA",status,bankName:fixtureProfile.bankName,branchName:fixtureProfile.branchName});
const settlement=(dateKey,amount,type="payment")=>({dateKey,agentName:"TEST-ALPHA",amount,type,waivedAmount:type==="waiver"?amount:0,bankName:fixtureProfile.bankName,branchName:fixtureProfile.branchName});
const prior=[{agentName:"TEST-ALPHA",dateKey:"2026-12-28",executed:1,rejected:1,paid:100,waived:50}];
function dueAt(today,entries,payments,carry,before){
  const local={agents:{"test-alpha":{name:"TEST-ALPHA",rate:250}},entries,payments,carry:{scope:fixtureScope,before,rows:carry,verifiedAt:today}};
  const stats=vm.runInNewContext(dueSource+"\ngetAgentStatsMap();", {
    APP_MODE:"staff", STORAGE_KEYS:{AGENTS:"agents",ENTRIES:"entries",PAYMENTS:"payments",ASSOCIATE_DUE_CARRY:"carry"},
    normalizeKey:value=>String(value||"").trim().toLowerCase(),readJSON:(key,fallback)=>local[key]??fallback,
    getCurrentStaff:()=>fixtureProfile,LOGIN_CACHE_PROFILE_KEY:"profile",todayDateKey:()=>today,
    dateKeyForDate:d=>d.toISOString().slice(0,10),snapshotScope:p=>JSON.stringify([p.role,p.id,p.bankName,p.branchName])
  });
  return stats["test-alpha"].dueAmount;
}
check(dueAt("2026-12-27",[entry("old","2026-12-27")],[],[],"2026-12-21")===0,"Old settled entries charged");
check(dueAt("2026-12-28",[entry("new","2026-12-28"),entry("rej","2026-12-28","Rejected")],[settlement("2026-12-28",100),settlement("2026-12-28",50,"waiver")],[],"2026-12-22")===100,"Partial payment and waiver not counted");
check(dueAt("2027-01-01",[],[],prior,"2027-01-01")===100,"Due dropped at month rollover");
check(dueAt("2027-01-08",[],[],prior,"2027-01-02")===100,"Due dropped at week rollover");
check(dueAt("2027-01-08",[],[settlement("2027-01-07",100)],prior,"2027-01-02")===0,"Carry settlement not applied");


// Test the exact new Staff PIN action with fictional credentials and an
// isolated database stub; no production API, PINs, or records are used.
const pinBlock=backend.slice(backend.indexOf('    if(action==="changeOwnPin"){'),backend.indexOf('    if(action==="setStaffPin"){'));
check(pinBlock.length>1000,"Staff own PIN change endpoint missing");
for(const source of [html,staff]){
  check(source.includes('"CHANGE PIN",changePin')&&source.includes('field.type="password"')&&source.includes('CONFIRM PIN'),"Staff secure Change PIN UI missing");
}
check(js.includes('callCloudApi("changeOwnPin",{oldPin,newPin})'),"Secure PIN API wrapper missing");
const pinAction=vm.runInNewContext("(async function(action,session,user,body,db,json,norm,sha,hmac,pinHash,authSecret,b64,crypto,console){"+pinBlock+"})");
function fixturePinDb(){
 const tables={app_login_attempts:[],app_auth_credentials:[
  {credential_id:"fixture-own",account_id:"A",role:"STAFF",is_active:true,lookup_digest:"digest:1234",pin_salt:"salt",pin_verifier:"hash:1234:salt",kdf_iterations:100000},
  {credential_id:"fixture-other",account_id:"B",role:"ADMIN",is_active:true,lookup_digest:"digest:9999",pin_salt:"salt",pin_verifier:"hash:9999:salt",kdf_iterations:100000}],
  app_sessions:[{account_id:"A",token_hash:"keep"},{account_id:"A",token_hash:"old"},{account_id:"B",token_hash:"other"}],app_audit_log:[]};
 const from=name=>{
  let op="select",payload,filters=[],ret=false;
  const q={select(){ret=true;return q},eq(k,v){filters.push(x=>x[k]===v);return q},neq(k,v){filters.push(x=>x[k]!==v);return q},insert(v){op="insert";payload=v;return q},update(v){op="update";payload=v;return q},delete(){op="delete";return q},maybeSingle(){const r=execute();return Promise.resolve({...r,data:r.data?.[0]??null})},then(resolve){resolve(execute())}};
  function execute(){const tab=tables[name],rows=tab.filter(x=>filters.every(f=>f(x)));if(op==="select")return {data:rows,error:null};
   if(op==="insert"){if(name==="app_login_attempts"&&tab.some(x=>x.attempt_key===payload.attempt_key))return {error:{code:"23505"}};tab.push({...payload});return {data:ret?[payload]:null,error:null};}
   if(op==="update"){if(name==="app_auth_credentials"&&tab.some(x=>!rows.includes(x)&&x.lookup_digest===payload.lookup_digest))return {error:{code:"23505"}};rows.forEach(x=>Object.assign(x,payload));return {data:ret?rows:null,error:null};}
   tables[name]=tab.filter(x=>!rows.includes(x));return {error:null};
  }
  return q;
 };
 return {tables,from};
}
async function pinFixtureCall(db,oldPin,newPin,role="STAFF",extra={}){
 return pinAction("changeOwnPin",{account_id:"A",role,token_hash:"keep"},{role,status:"Active",name:"Fixture Staff"},{data:{oldPin,newPin,...extra}},db,(x,status=200)=>({status,...x}),x=>String(x||"").toLowerCase(),async x=>"key:"+x,async(_,x)=>"digest:"+x.split(":").pop(),async(pin,salt)=>"hash:"+pin+":"+salt,()=>"fixture-secret",()=>"new-salt",{getRandomValues:x=>x},{warn:()=>{}});
}
const pinDb=fixturePinDb();
check((await pinFixtureCall(pinDb,"8765","2345")).status===400,"Incorrect current PIN accepted");
check((await pinFixtureCall(pinDb,"1234","9999")).status===409,"Existing Admin PIN accepted");
check((await pinFixtureCall(pinDb,"1234","2345","STAFF",{staffId:"B"})).success===true,"Own PIN change failed");
check(pinDb.tables.app_auth_credentials[0].lookup_digest==="digest:2345"&&pinDb.tables.app_auth_credentials[1].lookup_digest==="digest:9999","PIN change touched another account");
check(pinDb.tables.app_sessions.map(x=>x.token_hash).join(",")==="keep,other","Session revocation touched wrong account or current device");
check((await pinFixtureCall(pinDb,"1234","3456")).status===400,"Previous PIN still accepted");
check((await pinFixtureCall(pinDb,"2345","3456","ADMIN")).status===403,"Non-Staff self change accepted");
check(!JSON.stringify(pinDb.tables.app_audit_log).includes("2345"),"PIN visible in audit history");
const lockedPinDb=fixturePinDb(),pinAttempts=[];
for(let i=0;i<6;i++)pinAttempts.push((await pinFixtureCall(lockedPinDb,"8765","2345")).status);
check(pinAttempts.join(",")==="400,400,400,400,400,429","PIN attempt limit ineffective");


// Cleanup must never disable report tools, the offline shell, or the new PIN / Due code.
for (const source of [html,staff]) {
 check(!source.includes('<script src="vendor/html2canvas.js">') && !source.includes('<script src="vendor/jspdf.umd.min.js">'),"Report libraries are eagerly evaluated");
 check(source.includes("staff-logo.webp"),"Optimized logo missing");
}
check(sw.includes("vendor/html2canvas.js")&&sw.includes("vendor/jspdf.umd.min.js"),"Offline report library cache removed");
check(sw.includes("staff-logo.webp"),"Offline logo cache missing");
check(!js.includes("adminD1PrimaryReadiness")&&!js.includes("Admin-only UI absent in Staff edition"),"Retired D1/Admin handlers remain");
check(js.includes("window.AsStaffBackgroundSync?.uploadBglPhoto")&&js.includes("file:item.file")&&read("www/background-sync.js").includes('"X-BGL-Upload":"1"')&&read("www/background-sync.js").includes("BGL JSON connection failed")&&js.includes("processBglUploadQueue"),"BGL upload queue, shared authenticated raw/JSON transport missing");


// Both installed-shortcut and direct Staff entry paths must have the same
// UI; app identity and offline storage are not changed when refreshing.
check(rawHtml===rawStaff && html===staff,"Staff shortcut root and staff.html diverged");
for (const [asset,body] of [["staff-legacy-layout.css",layoutCss],["staff-report-ui.js",reportUiJs],["staff-settings-ui.js",settingsUiJs]]) {
 check(body.length>1000 && rawHtml.includes(asset+"?v=2.2.88") && sw.includes(asset+"?v=2.2.88"), "Extracted app asset missing or not cached: "+asset);
}
const manifest=JSON.parse(read("www/manifest.json"));
check(manifest.start_url==="./index.html"&&manifest.scope==="./"&&manifest.display==="standalone","Installed app identity changed");
check(manifest.icons.every(icon=>icon.src.includes("?v=2.2.8")),"Manifest icon refresh version missing");
check(sw.includes("./staff.html")&&sw.includes("manifest.json?v=2.2.8"),"Offline shell/manifest not cached");
check(layoutCss.includes(".payment-total-table") && layoutCss.includes("table-layout:fixed!important")&&html.includes('payment-weekly-column-sync-v226'),"Pinned weekly payment total alignment missing");
check(html.includes('const shortLabels=["EXE","REJ","TOT"]')&&html.includes("reportEntryDateKey(e)"),"Report labels/date normalization differ");
const gate=read("www/update-gate.js");
check(gate.includes('next.searchParams.set("appv"')&&gate.includes('worker.addEventListener("statechange"')&&gate.includes('put("as_staff_update_preserve_pending_v1","1")')&&!html.includes('data-staff-setting="update"')&&gate.includes("setInterval(()=>tick(),10000)"),"Safe installed-app refresh missing");
for(const file of ["shortcut-48.png","shortcut-192.png","shortcut-512.png"]){check(fs.existsSync("www/"+file), "Launcher icon absent: "+file);}


// Weekly history must include actual payments from before the new Due start,
// without adding those transactions to lifetime Due or double-counting carry.
const historyFn=vm.runInNewContext(extract("recordDateKey")+"\n"+extract("dateInRange")+"\n"+extract("getWeeklyAssociateHistoryRows")+"\ngetWeeklyAssociateHistoryRows;",{
  ASSOCIATE_DUE_START_DATE:"2026-12-28",normalizeKey:v=>String(v||"").trim().toLowerCase(),
  getEntryAmount:e=>String(e.status||"").toLowerCase()==="rejected"?0:250
});
const historyAssociate={name:"Fixture",rate:250,entries:[{dateKey:"2026-12-21"}],carry:[],dueAmount:0};
const historyPayment=(day,type,amount,extra={})=>({agentName:"Fixture",dateKey:day,type,amount,...extra});
const historyRows=historyFn([historyAssociate],{},[
 historyPayment("2026-12-21","payment",120),historyPayment("2026-12-26","waiver",30,{waivedAmount:30}),
 historyPayment("2026-12-20","payment",500),historyPayment("2026-12-28","payment",600),
 historyPayment("2026-12-26","payment",999,{testOnly:true})
],{start:"2026-12-21",end:"2026-12-27"},{before:"2026-12-21"});
check(historyRows.length===1&&historyRows[0].previous===0&&historyRows[0].amount===250&&historyRows[0].paid===120&&historyRows[0].waived===30&&historyRows[0].due===0,"Settled week's actual paid/waive history lost");
const paymentOnly=historyFn([{...historyAssociate,entries:[]}],{},[historyPayment("2026-12-25","payment",70)],{start:"2026-12-21",end:"2026-12-27"},{before:"2026-12-21"});
check(paymentOnly.length===1&&paymentOnly[0].paid===70,"Payment-only associate missing from weekly history");
const nextRows=historyFn([{...historyAssociate,entries:[],carry:[{dateKey:"2026-12-28",executed:1,paid:100,waived:50}],dueAmount:100}],{},[
 historyPayment("2026-12-28","payment",100),historyPayment("2027-01-01","payment",30)
],{start:"2026-12-28",end:"2027-01-03"},{before:"2027-01-01"});
check(nextRows[0].previous===0&&nextRows[0].paid===130&&nextRows[0].waived===50&&nextRows[0].amount===250&&nextRows[0].due===100,"Weekly carry double-counted or lifetime due overwritten");
const oldBalanceRows=historyFn([{...historyAssociate,entries:[],dueAmount:100}],{},[],{start:"2027-01-04",end:"2027-01-10"},{before:"2027-01-02"});
check(oldBalanceRows.length===1&&oldBalanceRows[0].paid===0&&oldBalanceRows[0].due===100,"Unpaid associate dropped in later week");

const openingRows=historyFn([{...historyAssociate,entries:[{dateKey:"2027-01-02",status:"Executed"},{dateKey:"2027-01-04",status:"Executed"}],carry:[{dateKey:"2026-12-28",executed:2,paid:100,waived:50}],dueAmount:500}],{},[
 historyPayment("2027-01-02","payment",200,{bankName:"Fixture Bank",branchName:"Fixture Branch"}),
 historyPayment("2027-01-04","payment",150,{bankName:"Fixture Bank",branchName:"Fixture Branch"})
],{start:"2027-01-04",end:"2027-01-10"},{before:"2027-01-01"});
check(openingRows[0].previous===400&&openingRows[0].amount===250&&openingRows[0].paid===150&&openingRows[0].due===500,"Opening due / carry / weekly payment calculation incorrect");
check(js.includes('weeklyPaymentValueCell(weeklyTotals.previous,"previous")')&&js.includes('colspan="9"')&&js.includes('>Exe</th>')&&js.includes('>Rej</th>')&&js.includes('>P.Due</th>')&&js.includes('>T.Due</th>'),"Eight-column history or totals missing");
check(html.includes('if(headers.length!==9||cells.length!==9)return;')&&layoutCss.includes(".payment-data-table") && layoutCss.includes(".payment-total-table")&&html.includes('asFitWeeklyPaymentCell'),"Eight-column alignment or small screen fitting missing");


// Count-only activity is visible; truly all-zero rows are hidden.
// actual payments, waivers, amounts and any old/current due remain visible.
const zeroWeek={start:"2026-12-21",end:"2026-12-27"};
const zeroAssoc={...historyAssociate,entries:[{dateKey:"2026-12-21",status:"Rejected"},{dateKey:"2026-12-27",status:"Rejected"}],dueAmount:0};
const rejectRows=historyFn([zeroAssoc],{},[historyPayment("2026-12-27","payment",0),historyPayment("2026-12-21","waiver",0)],zeroWeek,{before:"2026-12-21"});
check(rejectRows.length===1&&rejectRows[0].rejected===2&&rejectRows[0].executed===0&&rejectRows[0].amount===0,"Reject-only associate counts missing");
check(historyFn([{...zeroAssoc,entries:[]}],{},[],zeroWeek,{before:"2026-12-21"}).length===0,"All-zero associate remains visible");
const carryCount=historyFn([{...zeroAssoc,entries:[{dateKey:"2027-01-01",status:"Executed"},{dateKey:"2027-01-02",status:"Rejected"},{dateKey:"2027-01-04",status:"Executed"}],carry:[{dateKey:"2026-12-28",executed:3,rejected:2,paid:0,waived:0}]}],{},[],{start:"2026-12-28",end:"2027-01-03"},{before:"2027-01-01"});
check(carryCount.length===1&&carryCount[0].executed===4&&carryCount[0].rejected===3,"Weekly counts and cross-month carry incorrect");
check(historyFn([{...zeroAssoc,entries:[],dueAmount:50}],{},[],zeroWeek,{before:"2026-12-21"}).length===1,"Associate with outstanding due hidden");
check(historyFn([zeroAssoc],{},[historyPayment("2026-12-27","waiver",5)],zeroWeek,{before:"2026-12-21"})[0].waived===5,"Sunday waiver-only associate hidden");
check(historyFn([{...zeroAssoc,entries:[{dateKey:"2026-12-21",status:"Executed"}]}],{},[],zeroWeek,{before:"2026-12-21"})[0].amount===250,"Monday activity hidden");
check(historyFn([{...zeroAssoc,entries:[{dateKey:"2026-12-28",status:"Executed"}]}],{},[historyPayment("2026-12-20","payment",100)],zeroWeek,{before:"2026-12-21"}).length===0,"Activity outside Monday-Sunday leaks into week");

// Selected Associate card must match weekly history, not lifetime counts.
const card={innerHTML:"",classList:{add(){},remove(){}}},amountField={value:""},selectField={value:"fixture"};
const snapshotFixture={...historyAssociate,key:"fixture",name:"Fixture",rate:250,totalEntries:7,rejectedCount:1,validCount:6,totalAmount:1500,paidAmount:0,dueAmount:900,entries:[
 {dateKey:"2026-12-27",status:"Rejected"},...Array.from({length:4},()=>({dateKey:"2026-12-28",status:"Executed"}))
],carry:[{dateKey:"2026-12-28",executed:0,rejected:0,paid:0,waived:0},{dateKey:"2026-12-27",executed:1,rejected:0,paid:0,waived:0}]};
let currentSnapshot=snapshotFixture,currentWeek={start:"2026-12-28",end:"2027-01-03"},currentPayments=[historyPayment("2026-12-28","payment",100)];
const scopedSnapshotFn=vm.runInNewContext(extract("renderPaymentSnapshot")+"\nrenderPaymentSnapshot;",{
 paymentAmountEdited:false,document:{getElementById:id=>({payAgentSelect:selectField,payAgentSnapshot:card,payAmount:amountField}[id]||null)},
 getAgentStatsMap:()=>({fixture:currentSnapshot}),getWeeklyAssociateHistoryRows:historyFn,
 weeklyDateRange:()=>currentWeek,todayDateKey:()=>"2026-12-28",currentAssociateCarry:()=>({before:"2026-12-28"}),
 readJSON:()=>currentPayments,STORAGE_KEYS:{PAYMENTS:"payments"},
 formatMoney:n=>"₹"+n,escapeHtml:s=>s
});
const cardText=()=>card.innerHTML.replace(/<[^>]*>/g,"").replace(/\s+/g," ").trim();
scopedSnapshotFn();
check(!cardText().includes("Rate:")&&cardText().includes("Previous Due: ₹0")&&cardText().includes("Total: 04 &bull; EXE: 04 &bull; REJ: 00")&&cardText().includes("Amt: ₹1000 &bull; Paid: ₹100 &bull; Waive: ₹0")&&cardText().includes("Total Due: ₹0 + ₹900 = ₹900")&&amountField.value==="900"&&(card.innerHTML.match(/class="weekly-snapshot-line/g)||[]).length===5,"Selected card mixes lifetime and weekly activity or changes total payable");
currentSnapshot={...snapshotFixture,entries:[{dateKey:"2027-01-02",status:"Executed"},{dateKey:"2027-01-04",status:"Executed"}],carry:[{dateKey:"2026-12-28",executed:2,paid:100,waived:50}],dueAmount:500};
currentWeek={start:"2027-01-04",end:"2027-01-10"};
currentPayments=[historyPayment("2027-01-02","payment",200,{bankName:"Fixture Bank",branchName:"Fixture Branch"}),historyPayment("2027-01-04","payment",150,{bankName:"Fixture Bank",branchName:"Fixture Branch"})];
scopedSnapshotFn();
check(cardText().includes("Total: 01 &bull; EXE: 01 &bull; REJ: 00")&&cardText().includes("Previous Due: ₹400")&&cardText().includes("Amt: ₹250 &bull; Paid: ₹150")&&cardText().includes("Total Due: ₹400 + ₹100 = ₹500")&&amountField.value==="500","Previous Due not reconciled between card and table");
currentSnapshot={...currentSnapshot,dueAmount:100};currentPayments=[...currentPayments.slice(0,1),historyPayment("2027-01-04","payment",550,{bankName:"Fixture Bank",branchName:"Fixture Branch"})];
scopedSnapshotFn();
check(cardText().includes("Total Due: ₹400 − ₹300 = ₹100")&&amountField.value==="100","Older due settlement must subtract from opening balance");
check(card.innerHTML.includes("color:#ff1738!important")&&card.innerHTML.includes("color:#159447!important")&&card.innerHTML.includes("color:#1672e8!important")&&card.innerHTML.includes("color:#000000!important")&&layoutCss.includes("#payAgentSnapshot:not(.hidden)>.weekly-snapshot-line"),"Snapshot color or centered layout missing");


const colorCell=vm.runInNewContext(extract("weeklyPaymentValueCell")+"\nweeklyPaymentValueCell;",{formatMoney:n=>"₹"+n});
for(const [kind,ink] of [["executed","#159447"],["rejected","#ff1738"],["previous","#ff1738"],["amount","#1672e8"],["paid","#159447"],["waived","#b88600"],["due","#ff1738"]]){
 check(colorCell(0,kind).includes("color:#000000!important")&&colorCell(0,kind).includes("-webkit-text-fill-color:#000000!important"),"Zero "+kind+" not black");
 check(colorCell(100,kind).includes("color:"+ink+"!important")&&colorCell(100,kind).includes("-webkit-text-fill-color:"+ink+"!important"),"Positive "+kind+" wrong color");
 check(js.includes('weeklyPaymentValueCell(row.'+kind+',"'+kind+'")')&&js.includes('weeklyPaymentValueCell(weeklyTotals.'+kind+',"'+kind+'")'),"Body/footer color renderer differs for "+kind);
}

check(!colorCell(4,"executed").includes("₹")&&!colorCell(2,"rejected").includes("₹")&&colorCell(4,"amount").includes("₹"),"Count cells incorrectly currency-formatted");
// Use an actual Chromium browser on CI if available. The fixture loads the
// production light-theme styles (including the old !important WebKit ink)
// and exactly the same HTML cell generator used by rows and the TOTAL footer.
const colorBrowser=["google-chrome","google-chrome-stable","chromium","chromium-browser"].find(cmd=>spawnSync(cmd,["--version"],{encoding:"utf8",timeout:5000}).status===0);
if(colorBrowser){
  const tmp=fs.mkdtempSync(path.join(os.tmpdir(),"staff-payment-ink-"));
  try{
    const kinds=["executed","rejected","previous","amount","paid","waived","due"];
    const positive=["rgb(21, 148, 71)","rgb(255, 23, 56)","rgb(255, 23, 56)","rgb(22, 114, 232)","rgb(21, 148, 71)","rgb(184, 134, 0)","rgb(255, 23, 56)"];
    const row=(value)=>"<tr><th>ROW</th>"+kinds.map(k=>colorCell(value,k)).join("")+"</tr>";
    const links=["style.css","ui-refresh.css","crystal.css","deep-crystal.css","mobile-login-nav.css"].map(f=>'<link rel="stylesheet" href="'+pathToFileURL(path.resolve("www",f)).href+'">').join("");
    const inline=[...html.matchAll(/<style\b[^>]*>[\s\S]*?<\/style>/gi)].map(m=>m[0]).join("");
    const script='<script>window.addEventListener("load",()=>{const black="rgb(0, 0, 0)",positive='+JSON.stringify(positive)+';const expected=[...Array(7).fill(black),...positive,...Array(7).fill(black),...positive];const cells=[...document.querySelectorAll("#paymentHistoryList td")];const bad=cells.map((c,i)=>{const s=getComputedStyle(c);return s.color===expected[i]&&s.webkitTextFillColor===expected[i]?null:[i,s.color,s.webkitTextFillColor,expected[i]]}).filter(Boolean);document.querySelector("#result").textContent=cells.length===28&&!bad.length?"PASS":JSON.stringify(bad);});<\/script>';
    const fixture='<!doctype html><html><head><meta charset="utf-8">'+links+inline+'</head><body data-as-app-mode="staff"><div id="mainApp"><div id="tabPayment"><div id="paymentHistoryList"><table class="payment-data-table"><tbody>'+row(0)+row(100)+'</tbody></table><div class="payment-weekly-total"><table class="payment-total-table"><tbody>'+row(0)+row(100)+'</tbody></table></div></div></div></div><pre id="result">PENDING</pre>'+script+'</body></html>';
    const file=path.join(tmp,"ink.html");fs.writeFileSync(file,fixture);
    const browser=spawnSync(colorBrowser,["--headless","--no-sandbox","--disable-gpu","--disable-dev-shm-usage","--allow-file-access-from-files","--user-data-dir="+path.join(tmp,"profile"),"--dump-dom",pathToFileURL(file).href],{encoding:"utf8",timeout:30000,maxBuffer:4*1024*1024});
    check(browser.status===0&&browser.stdout.includes('<pre id="result">PASS</pre>'),"Chromium real CSS payment ink: "+(browser.stdout.match(/<pre id="result">[^<]*<\/pre>/)||[])[0]+" "+String(browser.error||""));
    console.log("Chromium computed color and text-fill-color verified across 28 payment cells.");


// Actual production nav markup and all styles: check 5 equal active targets,
// transparent inactive glass, no circular backing, gold active ink, and no
// overflow or geometry change as the selection moves through all five tabs.
    const dockMarkup=html.match(/<nav id="bottomNav"[^>]*>[\s\S]*?<\/nav>/)[0].replace('class="bottom-nav hidden"','class="bottom-nav"');
    const dockScript='<script>window.addEventListener("load",()=>{const n=document.getElementById("bottomNav"),b=[...n.querySelectorAll(".nav-item")],bad=[];const color=["rgb(7, 90, 168)","rgb(112, 53, 164)","rgb(8, 117, 61)","rgb(166, 83, 8)","rgb(170, 41, 67)"],gold="rgb(255, 229, 139)";const expected=["dashboard","due","entry","payment","settings"];for(const width of [288,320,360,390,430,640]){n.style.setProperty("width",width+"px","important");let reference=null;for(let selected=0;selected<5;selected++){b.forEach((e,i)=>e.classList.toggle("active",i===selected));const r=n.getBoundingClientRect(),g=b.map(e=>e.getBoundingClientRect()),nc=getComputedStyle(n);if(!reference)reference=[r.width,r.height,...g.map(x=>x.width),...g.map(x=>x.height)];const now=[r.width,r.height,...g.map(x=>x.width),...g.map(x=>x.height)];if(b.length!==5||b.some((e,i)=>e.dataset.tab!==expected[i])||r.height<=0||!nc.backgroundImage.includes("linear-gradient")||nc.boxShadow!=="none"||now.some((v,i)=>Math.abs(v-reference[i])>.5)||g.some((x,i)=>Math.abs(x.width-g[0].width)>.5||x.height!==54||x.left<r.left-1||x.right>r.right+1||(i>0&&x.left<g[i-1].right-.5)))bad.push([width,selected,"geometry",now,reference]);b.forEach((e,i)=>{const s=getComputedStyle(e),label=e.querySelector(".nav-label"),ls=getComputedStyle(label),icon=e.querySelector(".nav-icon"),is=getComputedStyle(icon),svg=icon.querySelector("svg"),path=svg.querySelector("path"),ps=getComputedStyle(path),active=i===selected,ink=active?gold:color[i];if(ls.color!==ink||ls.webkitTextFillColor!==ink||ps.fill!==ink||is.backgroundImage!=="none"||is.backgroundColor!=="rgba(0, 0, 0, 0)"||is.borderTopWidth!=="0px"||getComputedStyle(svg).width!=="24px"||label.scrollWidth>e.clientWidth||(!active&&(s.backgroundImage!=="none"||s.backgroundColor!=="rgba(0, 0, 0, 0)"||s.borderTopColor!=="rgba(0, 0, 0, 0)"))||(active&&(!s.backgroundImage.includes("linear-gradient")||s.boxShadow!=="none")))bad.push([width,selected,i,ls.color,ls.webkitTextFillColor,ps.fill,is.backgroundImage,is.backgroundColor,is.borderTopWidth,s.backgroundImage,s.backgroundColor,s.borderTopColor,s.boxShadow,label.scrollWidth,e.clientWidth,getComputedStyle(svg).width,getComputedStyle(svg).height,ls.fontSize,is.padding]);});}}n.classList.add("hidden");if(getComputedStyle(n).display!=="none")bad.push("hidden nav visible");document.querySelector("#result").textContent=bad.length?JSON.stringify(bad):"PASS";});<\/script>';
    const dockFixture='<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">'+links+inline+'</head><body data-as-app-mode="staff">'+dockMarkup+'<pre id="result">PENDING</pre>'+dockScript+'</body></html>';
    const dockFile=path.join(tmp,"nav-dock.html");fs.writeFileSync(dockFile,dockFixture);
    const dockBrowser=spawnSync(colorBrowser,["--headless","--no-sandbox","--disable-gpu","--disable-dev-shm-usage","--allow-file-access-from-files","--user-data-dir="+path.join(tmp,"dock-profile"),"--dump-dom",pathToFileURL(dockFile).href],{encoding:"utf8",timeout:30000,maxBuffer:4*1024*1024});
    check(dockBrowser.status===0&&dockBrowser.stdout.includes('<pre id="result">PASS</pre>'),"Chromium Floating Crystal Dock: "+(dockBrowser.stdout.match(/<pre id="result">[^<]*<\/pre>/)||[])[0]+" "+String(dockBrowser.error||""));
    console.log("Chromium Floating Crystal Dock verified at six widths and all five active tabs.");


// Actual header markup plus production CSS. Check a single status and a separate
// Sync Now button at mobile widths, including two largest text/status combinations.
    const headerMarkup=html.match(/<header class="app-header">[\s\S]*?<\/header>/)[0].replace('class="staff-profile hidden"','class="staff-profile"').replace('>AS INFOTECH<','>A.S. INFOTECH<').replace('>AADHAAR DATA ENTRY PORTAL<','>UNION BANK OF INDIA · SURI<').replace('id="operatorName" class="staff-profile-name"></strong>','id="operatorName" class="staff-profile-name">D.P REX</strong>');
    const headerScript='<script>window.addEventListener("load",()=>{const p=document.getElementById("staffProfile"),h=document.querySelector(".app-header"),b=document.getElementById("operatorLogoutAction"),r=p.querySelector(".header-connection-row"),c=document.getElementById("headerConnectionBadge"),s=document.getElementById("headerSyncStatus"),name=document.getElementById("operatorName"),bad=[];const box=e=>e.getBoundingClientRect();for(const width of [280,320,360,390,430]){h.style.setProperty("width",width+"px","important");p.style.setProperty("--staff-card-width",Math.max(76,Math.min(92,width*.225))+"px");const base=box(h).height;for(const [conn,state,label] of [["online","synced","SYNCED"],["offline","pending","PENDING"],["online","failed","FAILED"]]){c.textContent=conn.toUpperCase();c.dataset.connection=conn;s.textContent=label;s.dataset.state=state;const ph=box(p),hr=box(h),rr=box(r),sr=box(s),nm=box(name),cr=box(c);const ink=getComputedStyle(c).color,mid=(ph.left+ph.right)/2;const ok=ph.width>0&&ph.width<=92.5&&ph.right<=hr.right+1&&ph.top>=hr.top-1&&ph.bottom<=hr.bottom+1&&hr.height<=base+1&&sr.left>=ph.left-1&&sr.right<=ph.right+1&&rr.top>=nm.bottom-.5&&sr.top>=rr.bottom-.5&&r.scrollWidth<=r.clientWidth+1&&s.scrollWidth<=s.clientWidth+1&&Math.abs((cr.left+cr.right)/2-mid)<2&&Math.abs((sr.left+sr.right)/2-mid)<2&&b.tagName==="DIV"&&!p.querySelector("button")&&getComputedStyle(s).backgroundColor==="rgba(0, 0, 0, 0)"&&ink===(conn==="online"?"rgb(8, 120, 56)":"rgb(183, 25, 54)");if(!ok)bad.push([width,conn,state,ph.width,rr.width,sr.width,ink,b.tagName,p.querySelector("button")?.id]);}}document.querySelector("#result").textContent=bad.length?JSON.stringify(bad):"PASS";});<\/script>';
    const headerFixture='<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">'+links+inline+'</head><body data-as-app-mode="staff"><div class="app-container">'+headerMarkup+'</div><pre id="result">PENDING</pre>'+headerScript+'</body></html>';
    const headerFile=path.join(tmp,"header-status.html");fs.writeFileSync(headerFile,headerFixture);
    const headerBrowser=spawnSync(colorBrowser,["--headless","--no-sandbox","--disable-gpu","--disable-dev-shm-usage","--allow-file-access-from-files","--user-data-dir="+path.join(tmp,"header-profile"),"--dump-dom",pathToFileURL(headerFile).href],{encoding:"utf8",timeout:30000,maxBuffer:4*1024*1024});
    check(headerBrowser.status===0&&headerBrowser.stdout.includes('<pre id="result">PASS</pre>'),"Chromium compact staff header: "+(headerBrowser.stdout.match(/<pre id="result">[^<]*<\/pre>/)||[])[0]+" "+String(headerBrowser.error||""));
    console.log("Chromium narrow read-only Staff header, centered connection and status verified.");


// Existing Settings tile markup and production styles, without invoking live
// staff actions. Assert centered content, flat surfaces, no motion and same grid.
    const settingsMarkup=html.match(/<section id="staffSettingsPanel"[^>]*>[\s\S]*?<\/section>/)[0].replace('class="tab-panel hidden"','class="tab-panel"');
    const settingsScript='<script>window.addEventListener("load",()=>{const g=document.querySelector(".staff-settings-grid"),cards=[...g.querySelectorAll(".staff-settings-card")],bad=[];const box=e=>e.getBoundingClientRect();for(const width of [280,320,360,390,430]){g.style.setProperty("width",width+"px","important");let ref=null;for(let selected=0;selected<8;selected++){cards.forEach((e,i)=>e.classList.toggle("ci-selected",i===selected));const rectangles=cards.map(box),sizes=rectangles.map(r=>[r.width,r.height]);if(!ref)ref=sizes;const gbox=box(g);if(cards.length!==8||sizes.some((v,i)=>Math.abs(v[0]-ref[i][0])>.5||Math.abs(v[1]-ref[i][1])>.5||Math.abs(v[1]-sizes[0][1])>.5)||rectangles.some((r,i)=>Math.abs(r.width-rectangles[0].width)>.5))bad.push([width,selected,"grid",sizes]);cards.forEach((e,i)=>{const s=getComputedStyle(e),icon=e.querySelector("span"),label=e.querySelector("strong"),ir=box(icon),lr=box(label),r=box(e),lc=getComputedStyle(label),src=getComputedStyle(icon);const mid=(r.left+r.right)/2;const aligned=Math.abs((ir.left+ir.right)/2-mid)<1&&Math.abs((lr.left+lr.right)/2-mid)<1&&ir.bottom<=lr.top+1;const inside=ir.left>=r.left-1&&lr.right<=r.right+1&&ir.top>=r.top-1&&lr.bottom<=r.bottom+1;if(!aligned||!inside||label.scrollWidth>e.clientWidth||!icon.querySelector("svg")||s.backgroundImage!=="none"||s.boxShadow!=="none"||s.backdropFilter!=="none"||s.animationName!=="none"||s.transitionDuration!=="0s"||src.backgroundImage!=="none"||lc.color!==(i===selected?"rgb(255, 255, 255)":getComputedStyle(e).color))bad.push([width,selected,i,aligned,inside,lc.color,s.color,s.backgroundImage,s.boxShadow,s.backdropFilter,s.animationName,s.transitionDuration]);});}}document.querySelector("#result").textContent=bad.length?JSON.stringify(bad):"PASS";});<\/script>';
    const settingsFixture='<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">'+links+inline+'</head><body data-as-app-mode="staff"><main id="mainApp">'+settingsMarkup+'</main><pre id="result">PENDING</pre>'+settingsScript+'</body></html>';
    const settingsFile=path.join(tmp,"settings-tiles.html");fs.writeFileSync(settingsFile,settingsFixture);
    const settingsBrowser=spawnSync(colorBrowser,["--headless","--no-sandbox","--disable-gpu","--disable-dev-shm-usage","--allow-file-access-from-files","--user-data-dir="+path.join(tmp,"settings-profile"),"--dump-dom",pathToFileURL(settingsFile).href],{encoding:"utf8",timeout:30000,maxBuffer:4*1024*1024});
    check(settingsBrowser.status===0&&settingsBrowser.stdout.includes('<pre id="result">PASS</pre>'),"Chromium flat settings tiles: "+(settingsBrowser.stdout.match(/<pre id="result">[^<]*<\/pre>/)||[])[0]+" "+String(settingsBrowser.error||""));
    console.log("Chromium flat Settings tile alignment, icons, colors and selected state verified.");

    // Actual Desk CSS, compact portrait sizes and large date-wise BGL table.
    const deskMarkup=html.slice(html.indexOf('<section id="tabDashboard"'),html.indexOf('<!-- 1. ENTRY TAB -->')).replace('desk-v56 hidden','desk-v56');
    const deskStyles=links+inline+'<link rel="stylesheet" href="'+pathToFileURL(path.resolve("www","staff-legacy-layout.css")).href+'"><link rel="stylesheet" href="'+pathToFileURL(path.resolve("www","bright-ui.css")).href+'">';
    const deskScript='<script>'+extract("fitDeskScreen")+"\nwindow.addEventListener(\"load\",()=>{const main=document.getElementById(\"mainApp\"),panel=document.getElementById(\"tabDashboard\"),home=document.getElementById(\"deskHome\"),details=document.getElementById(\"deskBglDetails\"),rows=document.getElementById(\"deskBglRows\"),header=document.querySelector(\".app-header\"),nav=document.getElementById(\"bottomNav\"),bad=[];const testViewport=new EventTarget();Object.defineProperty(window,\"visualViewport\",{configurable:true,value:testViewport});for(const [w,h] of [[280,568],[320,640],[360,720],[390,844],[430,932]]){testViewport.height=h;header.getBoundingClientRect=()=>({height:70,bottom:80});nav.getBoundingClientRect=()=>({height:70,top:h-75});main.style.setProperty(\"width\",w+\"px\",\"important\");home.classList.remove(\"hidden\");details.classList.add(\"hidden\");fitDeskScreen();document.getElementById(\"deskStaffName\").textContent=\"D.P REX\";document.getElementById(\"deskStaffScope\").textContent=\"UNION BANK OF INDIA • SURI\";document.getElementById(\"deskDateTime\").textContent=\"WED, 30 DEC 2026\";document.getElementById(\"deskLastUpdated\").textContent=\"30 DEC • 06:31 PM\";for(const e of home.querySelectorAll(\".desk-ring-center strong,.desk-chart-item strong,.desk-income-row strong,.desk-bgl-today strong\")){e.textContent=e.id.includes(\"Today\")?\"₹61,100\":\"734\";e.style.setProperty(\"--desk-amount-chars\",e.textContent.length);}const r=panel.getBoundingClientRect(),btn=document.getElementById(\"deskBglButton\").getBoundingClientRect();if(Math.abs(r.top-86)>2||Math.abs(r.bottom-(h-83))>3||r.bottom-btn.bottom>9||r.height<h-175)bad.push([w,h,\"unused screen\",r.top,r.bottom,btn.bottom,r.height]);for(const e of [document.getElementById(\"deskRefreshButton\"),document.getElementById(\"deskBglButton\"),document.getElementById(\"deskWeeklyButton\"),...home.querySelectorAll(\".desk-ring-center strong,.desk-chart-item strong,.desk-income-row strong,.desk-bgl-today strong\")]){const p=e.getBoundingClientRect();if(p.bottom>r.bottom+1||p.top<r.top-1||p.left<r.left-1||p.right>r.right+1||e.scrollWidth>e.clientWidth+2||!p.height)bad.push([w,h,e.id,\"clipped\",p.left,p.right,p.top,p.bottom,r.left,r.right,r.top,r.bottom,e.scrollWidth,e.clientWidth,p.height]);}const ink=(id,color)=>{const s=getComputedStyle(document.getElementById(id));if(s.color!==color||s.webkitTextFillColor!==color)bad.push([w,h,id,s.color,s.webkitTextFillColor,color])};ink(\"deskExe\",\"rgb(8, 126, 86)\");ink(\"deskRej\",\"rgb(183, 30, 66)\");ink(\"deskBank\",\"rgb(22, 105, 173)\");ink(\"deskTotal\",\"rgb(90, 64, 156)\");ink(\"deskTodayNet\",\"rgb(90, 64, 156)\");ink(\"deskRefreshLabel\",\"rgb(255, 255, 255)\");const icon=getComputedStyle(document.querySelector(\"#deskRefreshButton span\"));if(icon.webkitTextFillColor!==\"rgb(255, 226, 154)\")bad.push([w,h,\"refresh icon\",icon.webkitTextFillColor]);for(const ring of home.querySelectorAll(\".desk-chart-ring\")){const b=ring.getBoundingClientRect(),p=ring.parentElement.getBoundingClientRect();if(Math.abs(b.width-b.height)>2||b.bottom>p.bottom+1||b.width<30)bad.push([w,h,ring.id,\"ring fit\",b.width,b.height,b.bottom,p.bottom]);}home.classList.add(\"hidden\");details.classList.remove(\"hidden\");rows.replaceChildren();for(let i=0;i<31;i++){const row=document.createElement(\"div\");row.className=\"desk-bgl-row\";row.innerHTML=\"<span>30/12/2026</span><span>₹13,500</span><span>₹10,000</span><span>₹3,500</span>\";rows.append(row);}rows.scrollTop=100;const overflow=rows.scrollHeight-rows.clientHeight,expected=Math.max(0,31*15-rows.clientHeight),rowHeight=rows.firstElementChild.getBoundingClientRect().height;if(overflow>expected+3||(overflow>2&&rows.scrollTop<=0)||rowHeight<14.9||rowHeight>24.1||getComputedStyle(rows).overflowY!==\"auto\"||getComputedStyle(panel).overflowY!==\"hidden\"||document.querySelector(\".desk-bgl-total\").getBoundingClientRect().bottom>panel.getBoundingClientRect().bottom+1)bad.push([w,h,\"compact BGL body/fixed footer\",overflow,expected,rowHeight]);rows.replaceChildren();for(let i=0;i<5;i++){const row=document.createElement(\"div\");row.className=\"desk-bgl-row\";row.innerHTML=\"<span>30/12/2026</span><span>₹13,500</span><span>₹10,000</span><span>₹3,500</span>\";rows.append(row);}if(rows.scrollHeight>rows.clientHeight+2)bad.push([w,h,\"unnecessary 5-row scroll\"]);}document.querySelector(\"#result\").textContent=bad.length?JSON.stringify(bad):\"PASS\";});</script>";
    const deskFixture='<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">'+deskStyles+'</head><body data-as-app-mode="staff"><header class="app-header"></header><main id="mainApp" class="main-app">'+deskMarkup+'</main><nav id="bottomNav" class="bottom-nav"></nav><pre id="result">PENDING</pre>'+deskScript+'</body></html>';
    const deskFile=path.join(tmp,"desk-fit.html");fs.writeFileSync(deskFile,deskFixture);
    const deskBrowser=spawnSync(colorBrowser,["--headless","--no-sandbox","--disable-gpu","--disable-dev-shm-usage","--allow-file-access-from-files","--user-data-dir="+path.join(tmp,"desk-profile"),"--dump-dom",pathToFileURL(deskFile).href],{encoding:"utf8",timeout:30000,maxBuffer:4*1024*1024});
    check(deskBrowser.status===0&&deskBrowser.stdout.includes('<pre id="result">PASS</pre>'),"Chromium Desk fit and BGL scrolling: "+(deskBrowser.stdout.match(/<pre id="result">[^<]*<\/pre>/)||[])[0]+" "+String(deskBrowser.error||""));
    console.log("Desk measured header/nav fit, full height, font colors and fixed BGL total verified from 280×568 to 430×932.");

{const reportFunctions=["staffIsScheduledHoliday","deskReportDailyRows","deskReportTotals","deskReportVerifiedMonth","deskVerifiedMonth","deskReportWeekRows","deskAssociateWorkDaily","deskComparisonRangeStart","deskPriorComparisonHistory","deskComparisonRows","deskComparisonHighlights","deskComparisonModel","deskCumulativePoints","deskChartRange","deskCumulativeChart","deskWeeklyHighlights","deskReportMoney","deskReportCount","deskReportStat","deskText","deskReportDate","renderDeskReport","selectDeskReport","dateKeyForDate","weeklyDateRange","fitDeskScreen"].map(extract).join("\n");
    const reportBrowserStub=`
const STORAGE_KEYS={STAFF_MONTHLY_SUMMARY:"summary",AGENTS:"agents",ENTRIES:"entries",PAYMENTS:"payments"};const ASSOCIATE_DUE_START_DATE="2026-12-28";
const todayDateKey=()=>"2026-12-30",getCurrentStaff=()=>({scope:"SURI"}),syncOwnerScope=p=>p.scope,recordDateKey=r=>r.dateKey,isLegacyAssociateEntry=r=>false,normalizeKey=n=>String(n||"").toLowerCase(),effectiveAssociateRate=()=>250;
const entries=[...Array.from({length:26},()=>({dateKey:"2026-12-30",type:"agent",status:"Executed",agentName:"A"})),{dateKey:"2026-12-30",type:"bank",amount:100},{dateKey:"2026-12-30",type:"bgl",bglAmount:1950,bglDeposit:3000},{dateKey:"2026-12-30",type:"expense",total:345}];
const summary={month:"2026-12",scope:"SURI",verifiedAt:"2026-12-30T00:00:00Z",bglDaily:[],reportDaily:deskReportDailyRows(entries,()=>250,"2026-12","2026-12-30"),workingDays:1,collected:1000,due:5500,bglDue:0};
const payments=[{dateKey:"2026-12-30",agentName:"A",type:"payment",amount:1000,bankName:"UBI",branchName:"SURI"}];function readJSON(key,fallback){return key==="summary"?summary:key==="entries"?entries:key==="agents"?{}:key==="payments"?payments:fallback;}
summary.reportAssociateWorkDaily=deskAssociateWorkDaily(entries,{},()=>250,"2026-12","2026-12-30");
function escapeHtml(value){return String(value).replaceAll("&","&amp;").replaceAll("<","&lt;").replaceAll(">","&gt;").replaceAll('"',"&quot;");}
let deskReportMode="weekly",deskReportWeek="";
window.addEventListener("load",()=>{
 const main=document.getElementById("mainApp"),panel=document.getElementById("tabDashboard"),home=document.getElementById("deskHome"),details=document.getElementById("deskBglDetails"),host=document.getElementById("deskReportStatement"),header=document.querySelector(".app-header"),nav=document.getElementById("bottomNav"),bad=[];
 const vv=new EventTarget();Object.defineProperty(window,"visualViewport",{configurable:true,value:vv});home.classList.add("hidden");details.classList.remove("hidden");
 for(const [w,h] of [[280,568],[320,640],[360,720],[390,844],[430,932]]){
  vv.height=h;header.getBoundingClientRect=()=>({height:70,bottom:80});nav.getBoundingClientRect=()=>({height:70,top:h-75});main.style.setProperty("width",w+"px","important");fitDeskScreen();
  for(const mode of ["weekly"]){
   selectDeskReport(mode);
   const r=host.getBoundingClientRect(),net=host.querySelector(".desk-week-total"),n=net.getBoundingClientRect();
   if(r.height<=0||n.bottom>r.bottom+1||n.top<r.top-1||host.scrollWidth>host.clientWidth+2||host.scrollHeight>host.clientHeight+2)bad.push([w,h,mode,"overflow",r.height,n.bottom,r.bottom,host.scrollHeight,host.clientHeight]);
   if(mode==="weekly"){
    const days=host.querySelectorAll(".desk-week-body .desk-week-row");
    if(days.length!==6||host.textContent.includes("WORKING DAYS:")||host.textContent.includes("HOLIDAY")||getComputedStyle(host.querySelector(".desk-week-body")).overflowY!=="hidden")bad.push([mode,"week rows"]);
    const highlights=host.querySelector(".desk-highlights"),chart=host.querySelector(".desk-comparison-chart"),svg=chart?.querySelector("svg");
    if(!highlights||!chart||!svg||highlights.querySelectorAll(".desk-highlight-row").length!==5||!highlights.textContent.includes("26.00")||!highlights.textContent.includes("A · ₹6,500")||host.textContent.includes("ASSOCIATE ACCOUNTS")||chart.getBoundingClientRect().bottom>r.bottom+1||svg.getBoundingClientRect().height<35||chart.getBoundingClientRect().top<highlights.getBoundingClientRect().bottom-1)bad.push([w,h,mode,"comparison chart or highlight fit",svg?.getBoundingClientRect().height,chart?.getBoundingClientRect().bottom,r.bottom]);
    if(svg&&!svg.textContent.includes("₹0"))bad.push([w,h,mode,"zero axis"]);
    const point=svg?.querySelector("[data-net-point]");if(point){point.dispatchEvent(new MouseEvent("click"));if(!chart.querySelector(".desk-comparison-legend").textContent.includes("OPENING"))bad.push([w,h,mode,"chart point touch"]);}
    renderDeskReport();
    for(const row of [...host.querySelectorAll(".desk-week-body .desk-week-row"),host.querySelector(".desk-week-total")]){
     const r=row.getBoundingClientRect();
     if(r.height>31.1||r.height<20.9)bad.push([w,h,mode,"weekly row height",r.height]);
     for(const pair of row.querySelectorAll(".desk-report-double")){const a=pair.firstElementChild.getBoundingClientRect(),b=pair.lastElementChild.getBoundingClientRect(),p=pair.getBoundingClientRect();if(a.top<p.top-1||b.bottom>p.bottom+1||a.bottom>b.top+1)bad.push([w,h,mode,"two-line clip",pair.textContent]);}
     for(const i of [0,5,6]){
       const cell=row.children[i],content=cell.firstElementChild,b=content.getBoundingClientRect(),a=cell.getBoundingClientRect();
       if(Math.abs((r.top+r.bottom)/2-(b.top+b.bottom)/2)>1.5||Math.abs((a.left+a.right)/2-(b.left+b.right)/2)>1.5)bad.push([w,h,mode,"content alignment",i,content.textContent,r.top,r.bottom,b.top,b.bottom]);
     }
     for(const e of row.querySelectorAll(".desk-week-money"))if(!e.textContent.includes("₹"))bad.push([mode,"missing rupee",e.textContent]);
   }
   }
   for(const e of host.querySelectorAll(".desk-week-row strong")){const b=e.getBoundingClientRect(),p=e.parentElement.getBoundingClientRect();if(b.width>p.width+2||b.left<p.left-2||b.right>p.right+2)bad.push([w,h,mode,"clipped",e.textContent]);}
  }
 }
 document.querySelector("#result").textContent=bad.length?JSON.stringify(bad):"PASS";
});`;
    const reportFixtureHtml='<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">'+deskStyles+'</head><body data-as-app-mode="staff"><header class="app-header"></header><main id="mainApp" class="main-app">'+deskMarkup+'</main><nav id="bottomNav" class="bottom-nav"></nav><pre id="result">PENDING</pre><script>'+reportFunctions+"\n"+reportBrowserStub+'<\/script></body></html>';
    const reportFile=path.join(tmp,"desk-report-fit.html");fs.writeFileSync(reportFile,reportFixtureHtml);
    const reportBrowser=spawnSync(colorBrowser,["--headless","--no-sandbox","--disable-gpu","--disable-dev-shm-usage","--allow-file-access-from-files","--user-data-dir="+path.join(tmp,"report-profile"),"--dump-dom",pathToFileURL(reportFile).href],{encoding:"utf8",timeout:30000,maxBuffer:4*1024*1024});
    check(reportBrowser.status===0&&reportBrowser.stdout.includes('<pre id="result">PASS</pre>'),"Chromium Staff Report fit: "+(reportBrowser.stdout.match(/<pre id="result">[^<]*<\/pre>/)||[])[0]+" "+String(reportBrowser.error||""));
    console.log("Weekly Report fit and totals verified: 280×568 to 430×932.");
    }

// Real compact Settings panel + DB Health content in short mobile viewports.
    const settingsScreenCheck='<script>window.addEventListener("load",()=>{const main=document.getElementById("mainApp"),panel=document.getElementById("staffSettingsPanel"),detail=document.getElementById("staffSettingsDetail"),bad=[];const profiles=[[["App update","CURRENT"],["App version","2.2.88"],["API response","4511 MS"],["Database","READ OK"],["DB permission","META READ OK"],["Local data","0.18 MB"],["App storage","6.39 MB"],["Page load","1.74 S"],["API errors","0/20"],["App status","CHECK PASSED"]],[["Internet","ONLINE"],["Supabase","API REACHABLE"],["Google Drive","CONFIGURED · NOT VERIFIED",1],["Telegram","CONFIGURED · NOT VERIFIED",1],["Google Sheets","ADMIN ONLY · CONFIGURED",1],["Background Sync","SUPPORTED",1]],[["Name","D.P REX"],["Role","STAFF"],["Bank","UNION BANK OF INDIA",1],["Branch","SURI"],["Mobile","0000000000"],["Staff ID","FB5522BB-FB90-453F-8C4F-43E6A2436D46",1]]];for(const [width,height] of [[280,568],[320,640],[360,720],[390,844]]){const available=height-125;main.style.setProperty("width",width+"px","important");main.style.setProperty("height",available+"px","important");panel.style.setProperty("height",available+"px","important");panel.style.setProperty("max-height",available+"px","important");panel.style.setProperty("--settings-tile-height",Math.max(30,Math.min(44,Math.floor((available-300)/4)))+"px");for(const rows of profiles){detail.replaceChildren();const heading=document.createElement("h3");heading.className="ci-title";heading.textContent="◆ DB & APP HEALTH";const grid=document.createElement("div");grid.className="ci-grid";for(const [key,value,wide] of rows){const cell=document.createElement("div");cell.className="ci-cell"+(wide?" ci-wide":"");const small=document.createElement("small"),strong=document.createElement("strong");small.textContent=key;strong.textContent=value;cell.append(small,strong);grid.append(cell);}const note=document.createElement("p");note.className="ci-note";note.textContent="Read-only DB check; writes not tested. Local data excludes IndexedDB/cache; App storage is estimated.";const button=document.createElement("button");button.className="ci-action";button.textContent="RUN HEALTH CHECK";detail.append(heading,grid,note,button);if(detail.scrollHeight>detail.clientHeight+1||panel.scrollHeight>panel.clientHeight+1||getComputedStyle(main).overflowY!=="hidden"||button.getBoundingClientRect().bottom>detail.getBoundingClientRect().bottom+1)bad.push([width,height,rows.length,detail.clientHeight,detail.scrollHeight,panel.clientHeight,panel.scrollHeight]);}}document.querySelector("#result").textContent=bad.length?JSON.stringify(bad):"PASS";});<\/script>';
    const compactSettingsFixture='<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">'+links+inline+'</head><body data-as-app-mode="staff"><main id="mainApp" style="display:flex;flex-direction:column">'+settingsMarkup+'</main><pre id="result">PENDING</pre>'+settingsScreenCheck+'</body></html>';
    const compactSettingsFile=path.join(tmp,"settings-fit.html");fs.writeFileSync(compactSettingsFile,compactSettingsFixture);
    const compactSettingsBrowser=spawnSync(colorBrowser,["--headless","--no-sandbox","--disable-gpu","--disable-dev-shm-usage","--allow-file-access-from-files","--window-size=800,900","--user-data-dir="+path.join(tmp,"settings-fit-profile"),"--dump-dom",pathToFileURL(compactSettingsFile).href],{encoding:"utf8",timeout:30000,maxBuffer:4*1024*1024});
    check(compactSettingsBrowser.status===0&&compactSettingsBrowser.stdout.includes('<pre id="result">PASS</pre>'),"Settings no-scroll normal panels: "+(compactSettingsBrowser.stdout.match(/<pre id="result">[^<]*<\/pre>/)||[])[0]);
    console.log("Compact Settings normal panels fit at 280×568 through 390×844.");


// Actual three-pill Entry footer and positive message across mobile widths.
    const footerMarkup=html.match(/<footer id="deskSyncFooter"[\s\S]*?<\/footer>/)?.[0].replace("desk-sync-footer hidden","desk-sync-footer");
    const positiveMarkup=html.match(/<div id="entryPositiveMessage"[\s\S]*?<\/div>/)?.[0];
    check(!!footerMarkup&&!!positiveMarkup,"Entry footer markup missing");
    const footerCheck='<script>window.addEventListener("load",()=>{const f=document.getElementById("deskSyncFooter"),p=[...f.querySelectorAll(".sync-pill")],m=document.getElementById("entryPositiveMessage"),bad=[];document.getElementById("syncedCount").textContent="162";document.getElementById("unuploadedCount").textContent="40";document.getElementById("lastSyncCount").textContent="22:10";for(const w of [280,320,360,390,430]){f.style.setProperty("width",w+"px","important");const a=p.map(e=>e.getBoundingClientRect());if(p.length!==3||a.some(r=>Math.abs(r.width-a[0].width)>1)||p.some(e=>e.scrollWidth>e.clientWidth+1)||p.some(e=>!e.querySelector("svg")))bad.push([w,a.map(r=>r.width),p.map(e=>[e.scrollWidth,e.clientWidth])]);}if(getComputedStyle(m).textAlign!=="center")bad.push("not centered");document.querySelector("#result").textContent=bad.length?JSON.stringify(bad):"PASS";});<\/script>';
    const footerFixture='<!doctype html><html><head><meta charset="utf-8">'+links+inline+'</head><body data-as-app-mode="staff"><div id="mainApp" style="display:flex;flex-direction:column;height:700px"><section id="tabEntry">Entry</section>'+footerMarkup+positiveMarkup+'</div><pre id="result">PENDING</pre>'+footerCheck+'</body></html>';
    const footerFile=path.join(tmp,"entry-footer.html");fs.writeFileSync(footerFile,footerFixture);
    const footerBrowser=spawnSync(colorBrowser,["--headless","--no-sandbox","--disable-gpu","--disable-dev-shm-usage","--allow-file-access-from-files","--window-size=800,900","--user-data-dir="+path.join(tmp,"footer-profile"),"--dump-dom",pathToFileURL(footerFile).href],{encoding:"utf8",timeout:30000,maxBuffer:4*1024*1024});
    check(footerBrowser.status===0&&footerBrowser.stdout.includes('<pre id="result">PASS</pre>'),"Chromium compact three-cell Entry footer: "+(footerBrowser.stdout.match(/<pre id="result">[^<]*<\/pre>/)||[])[0]);
    console.log("Chromium Entry footer three icons, mobile widths and centered positive message verified.");


// Production Report navigation CSS: verify it uses the reserved fourth track
// and never overlaps DATE / PREV / NEXT on narrow mobile layout widths.
    const reportScript='<script>window.addEventListener("load",()=>{const totals=document.getElementById("quickReportTotals"),nav=totals.querySelector(".report-date-nav");const failures=[];for(const width of [288,320,350,390]){totals.style.setProperty("width",width+"px","important");const outer=totals.getBoundingClientRect(),parts=[...nav.children].map(e=>e.getBoundingClientRect()),navRect=nav.getBoundingClientRect(),badge=totals.children[2].getBoundingClientRect();const nowrap=[...nav.children].every(e=>e.scrollWidth<=e.clientWidth+1);if(!(badge.right<=navRect.left&&parts[0].right<=parts[1].left&&parts[1].right<=parts[2].left&&parts.every(p=>p.width>0)&&Math.abs(navRect.right-outer.right)<2&&nowrap&&getComputedStyle(nav.children[1]).whiteSpace==="nowrap"))failures.push({width,navWidth:navRect.width,nowrap,parts:parts.map(p=>[p.left,p.right])});}document.querySelector("#result").textContent=failures.length?JSON.stringify(failures):"PASS";});<\/script>';
    const reportFixture='<!doctype html><html><head><meta charset="utf-8">'+links+inline+'</head><body data-as-app-mode="staff"><div id="mainApp"><div id="tabDue"><div id="quickReportPage"><div id="quickReportTotals"><span>EXE 27</span><span class="rej">REJ 02</span><span>TOT 29</span><div class="report-date-nav"><button>PREV</button><strong>24-12-2026</strong><button disabled>NEXT</button></div></div></div></div></div><pre id="result">PENDING</pre>'+reportScript+'</body></html>';
    const reportFile=path.join(tmp,"report-date.html");fs.writeFileSync(reportFile,reportFixture);
    const reportBrowser=spawnSync(colorBrowser,["--headless","--no-sandbox","--disable-gpu","--disable-dev-shm-usage","--allow-file-access-from-files","--user-data-dir="+path.join(tmp,"report-profile"),"--dump-dom",pathToFileURL(reportFile).href],{encoding:"utf8",timeout:30000,maxBuffer:4*1024*1024});
    check(reportBrowser.status===0&&reportBrowser.stdout.includes('<pre id="result">PASS</pre>'),"Chromium report date navigation layout: "+(reportBrowser.stdout.match(/<pre id="result">[^<]*<\/pre>/)||[])[0]+" "+String(reportBrowser.error||""));
    console.log("Chromium report PREV/date/NEXT fit checked at widths 288,320,350,390.");

// Exercise the *actual Staff login shell* with real local assets and no session.
// This catches event-wiring ReferenceErrors left by removing old modules.
    const startupHead='<base href="'+pathToFileURL(path.resolve("www")+path.sep).href+'"><script>window.__startupErrors=[];window.addEventListener("error",e=>{if(e.message)window.__startupErrors.push(e.message)});window.addEventListener("unhandledrejection",e=>window.__startupErrors.push(String(e.reason)));<\/script>';
    const startupCheck='<script>window.addEventListener("load",()=>{const login=document.getElementById("loginSection"),main=document.getElementById("mainApp"),badge=document.getElementById("headerSyncStatus"),profile=document.getElementById("staffProfile");const wasHidden=profile.classList.contains("hidden");profile.classList.remove("hidden");const inks=["synced","pending","failed"].map(state=>{badge.dataset.state=state;const style=getComputedStyle(badge);return style.backgroundImage;});const colors=inks.every(ink=>ink&&ink.includes("gradient"))&&new Set(inks).size===3;profile.classList.toggle("hidden",wasHidden);document.body.setAttribute("data-cleanup-shell",login&&!login.classList.contains("hidden")&&main&&main.classList.contains("hidden")&&window.__startupErrors.length===0&&colors?"PASS":"FAIL:"+[window.__startupErrors.join("|"),"states="+JSON.stringify(inks),"login="+login?.className,"main="+main?.className].join("|"));});<\/script>';
    const startupFile=path.join(tmp,"staff-shell.html");fs.writeFileSync(startupFile,html.replace("<head>","<head>"+startupHead).replace("</body>",startupCheck+"</body>"));
    const startupBrowser=spawnSync(colorBrowser,["--headless","--no-sandbox","--disable-gpu","--disable-dev-shm-usage","--allow-file-access-from-files","--user-data-dir="+path.join(tmp,"startup-profile"),"--dump-dom",pathToFileURL(startupFile).href],{encoding:"utf8",timeout:30000,maxBuffer:4*1024*1024});
    check(startupBrowser.status===0&&startupBrowser.stdout.includes('data-cleanup-shell="PASS"'),"Staff startup after cleanup: "+(startupBrowser.stdout.match(/data-cleanup-shell="[^"]+"/)||[])[0]+" "+String(startupBrowser.error||""));
    console.log("Chromium opened actual Staff login shell with no uncaught errors.");

// Open the actual Staff shell as a returning old installation. Network lookup
// is mocked to the current release; no production session/data is accessed.
    const legacyGateHead='<script>localStorage.setItem("as_staff_cache_reset_v3","done");const realFetch=window.fetch;window.fetch=(url,opts)=>String(url).includes("app-version.json")?Promise.resolve(new Response(JSON.stringify({version:"2.2.88"}),{status:200,headers:{"Content-Type":"application/json"}})):realFetch(url,opts);<\/script>';
    const legacyGateCheck='<script>window.addEventListener("load",()=>setTimeout(()=>{const container=document.querySelector(".app-container");document.body.setAttribute("data-update-gate",!document.documentElement.classList.contains("as-update-lock")&&!document.getElementById("mandatoryUpdateGate")&&!container.inert&&localStorage.getItem("as_staff_update_accepted_v1")==="2.2.88"?"PASS":"FAIL");},100));<\/script>';
    const legacyGateFile=path.join(tmp,"legacy-update.html");fs.writeFileSync(legacyGateFile,html.replace("<head>","<head>"+startupHead+legacyGateHead).replace("</body>",legacyGateCheck+"</body>"));
    const legacyGateBrowser=spawnSync(colorBrowser,["--headless","--no-sandbox","--disable-gpu","--disable-dev-shm-usage","--allow-file-access-from-files","--virtual-time-budget=1500","--user-data-dir="+path.join(tmp,"legacy-gate-profile"),"--dump-dom",pathToFileURL(legacyGateFile).href],{encoding:"utf8",timeout:30000,maxBuffer:4*1024*1024});
    check(legacyGateBrowser.status===0&&legacyGateBrowser.stdout.includes('data-update-gate="PASS"'),"Non-blocking auto update browser fixture: "+(legacyGateBrowser.stdout.match(/data-update-gate="[^"]+"/)||[])[0]+" "+String(legacyGateBrowser.error||""));
    console.log("Chromium returning Staff installation opens without an update popup.");

// The real Staff Entry markup and styles, with a simulated overlay keyboard:
// this exercises visualViewport shrinking independently of layout viewport.
    const entryMarkup=html.match(/<section id="tabEntry"[\s\S]*?<\/section>/)?.[0];
    check(!!entryMarkup&&["formAgentEntry","formBankEntry","formBglEntry","formExpenseEntry"].every(id=>entryMarkup.includes('id="'+id+'"')),"Entry keyboard fixture missing actual forms");
    const viewportMock='<script>const testViewport=new EventTarget();testViewport.height=window.innerHeight;testViewport.offsetTop=0;Object.defineProperty(window,"visualViewport",{configurable:true,value:testViewport});<\/script>';
    const entryTest='<script>window.addEventListener("load",async()=>{const bad=[],wait=()=>new Promise(r=>setTimeout(r,100));let chipReference=null;try{const main=document.getElementById("mainApp"),entry=document.getElementById("tabEntry"),nav=document.getElementById("bottomNav"),root=document.documentElement,container=document.querySelector(".app-container"),grid=entry.querySelector(".entry-type-grid"),full=testViewport.height;for(const [formId,fieldId] of [["formAgentEntry","agentNameInput"],["formBankEntry","bankRemarks"],["formBglEntry","bglDeposit"],["formExpenseEntry","expenseStationery"]]){for(const f of entry.querySelectorAll(".entry-form"))f.classList.toggle("hidden",f.id!==formId);main.scrollTop=0;await wait();const form=document.getElementById(formId),field=document.getElementById(fieldId),gap=form.getBoundingClientRect().top-grid.getBoundingClientRect().bottom;if(gap>14||gap< -2||field.getBoundingClientRect().height<25)bad.push([formId,"normal gap/field",gap,field.getBoundingClientRect().height]);if(formId==="formAgentEntry"||formId==="formBankEntry"){const group=form.querySelector(".chips-group"),buttons=[...group.querySelectorAll(".chip-btn")],rects=buttons.map(b=>b.getBoundingClientRect()),base=getComputedStyle(group),styles=b=>{const c=getComputedStyle(b);return [c.height,c.borderRadius,c.fontSize,c.backgroundImage,c.color,c.webkitTextFillColor,c.borderTopColor,c.boxShadow].join("|");};if(buttons.map(b=>b.dataset.work).join(",")!=="NEW,NAME,BIO,DOB,GEN,MOB"||buttons.length!==6||base.backgroundImage!=="none"||base.backgroundColor!=="rgba(0, 0, 0, 0)"||rects.some(r=>Math.abs(r.top-rects[0].top)>1||Math.abs(r.width-rects[0].width)>1)||buttons.some(b=>b.scrollWidth>b.clientWidth+2))bad.push([formId,"chips geometry",rects.map(r=>[r.top,r.width]),base.backgroundImage,base.backgroundColor]);const normal=styles(buttons[0]);buttons[2].classList.add("selected");const selected=styles(buttons[2]);if(getComputedStyle(buttons[2]).webkitTextFillColor!=="rgb(255, 255, 255)"||selected===normal)bad.push([formId,"selected color"]);buttons[2].classList.remove("selected");if(chipReference&&(chipReference.normal!==normal||chipReference.selected!==selected||Math.abs(chipReference.width-rects[0].width)>2))bad.push([formId,"different chips",chipReference.width,rects[0].width,normal,selected]);else chipReference={normal,selected,width:rects[0].width};}field.focus({preventScroll:true});if(document.activeElement!==field)bad.push([formId,"focus failed",document.activeElement?.id]);document.body.classList.add("keyboard-open");testViewport.height=320;testViewport.dispatchEvent(new Event("resize"));await wait();await wait();const r=field.getBoundingClientRect(),mr=main.getBoundingClientRect();if(!root.classList.contains("entry-keyboard-open")||Math.abs(container.getBoundingClientRect().height-320)>2||getComputedStyle(main).overflowY!=="auto"||getComputedStyle(nav).display!=="none"||r.bottom>Math.min(mr.bottom,320)+2||r.top<mr.top-2)bad.push([formId,"keyboard",r.top,r.bottom,mr.top,mr.bottom,main.scrollTop,container.getBoundingClientRect().height,root.className]);field.blur();document.body.classList.remove("keyboard-open");testViewport.height=full;testViewport.dispatchEvent(new Event("resize"));await wait();if(root.classList.contains("entry-keyboard-open")||root.style.getPropertyValue("--entry-visible-height"))bad.push([formId,"not reset"]);}entry.classList.add("hidden");await wait();if(root.classList.contains("entry-keyboard-open"))bad.push(["outside entry"]);}catch(e){bad.push(String(e));}document.querySelector("#result").textContent=bad.length?JSON.stringify(bad):"PASS";});<\/script>';
    const entryFixture='<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">'+links+inline+viewportMock+'</head><body data-as-app-mode="staff"><div class="app-container"><header class="app-header"><div class="brand-text"><h1>A.S. INFOTECH</h1><p>UNION BANK OF INDIA · SURI</p></div></header><nav id="bottomNav" class="bottom-nav"><button class="nav-item">ENTRY</button></nav><main id="mainApp" class="main-app">'+entryMarkup+'<footer class="desk-sync-footer">SYNCED</footer></main></div><pre id="result" style="position:fixed;right:0;top:0">PENDING</pre><script src="'+pathToFileURL(path.resolve("www","entry-scroll-fit.js")).href+'"><\/script>'+entryTest+'</body></html>';
    const entryFile=path.join(tmp,"entry-keyboard.html");fs.writeFileSync(entryFile,entryFixture);
    const entryBrowser=spawnSync(colorBrowser,["--headless","--no-sandbox","--disable-gpu","--disable-dev-shm-usage","--allow-file-access-from-files","--window-size=390,844","--virtual-time-budget=5000","--user-data-dir="+path.join(tmp,"entry-profile"),"--dump-dom",pathToFileURL(entryFile).href],{encoding:"utf8",timeout:30000,maxBuffer:4*1024*1024});
    check(entryBrowser.status===0&&/id="result"[^>]*>PASS<\/pre>/.test(entryBrowser.stdout),"Staff Entry keyboard viewport: "+(entryBrowser.stdout.match(/<pre id="result"[^>]*>[^<]*<\/pre>/)||[])[0]+" "+String(entryBrowser.error||""));
    console.log("Chromium identical ASSOC/BANK six Work Details chips (order, geometry, gradients and selected colors), Entry gap and keyboard viewport verified for all four forms.");

    // All latest-day entries are reachable within the table only; the page
    // and heading stay fixed, with seven rows visible at a time.
    const recentMarkup=html.match(/<section id="entryRecentPanel"[\s\S]*?<\/section>/)?.[0];
    check(!!recentMarkup,"Recent table markup missing");
    const recentCheck=`<script>window.addEventListener("load",async()=>{
      const bad=[],wait=()=>new Promise(r=>setTimeout(r,70));
      const main=document.getElementById("mainApp"),entry=document.getElementById("tabEntry"),container=document.querySelector(".app-container"),panel=document.getElementById("entryRecentPanel"),host=document.getElementById("entryRecentRows"),root=document.documentElement;
      const tones=["executed","rejected","bank","expense","bgl"],inks=["rgb(8, 126, 86)","rgb(183, 30, 66)","rgb(22, 105, 173)","rgb(179, 106, 16)","rgb(112, 65, 180)"];for(let i=0;i<18;i++){const row=document.createElement("div");row.className="entry-recent-row";row.dataset.entryTone=tones[i%tones.length];row.innerHTML="<span>23:40</span><span>ASSOC</span><span>CUSTOMER / ASSOC</span><span class='entry-recent-amount' style='--entry-cell-chars:17'>₹1,950 / ₹3,000</span><span class='entry-recent-name'>REZWAN</span>";host.append(row);}
      for(const [w,h] of [[280,568],[320,640],[360,720],[390,844],[430,932]]){
        container.style.setProperty("width",w+"px","important");container.style.setProperty("height",h+"px","important");container.style.setProperty("max-height",h+"px","important");testViewport.height=h;testViewport.dispatchEvent(new Event("resize"));
        for(const id of ["formAgentEntry","formBankEntry","formBglEntry","formExpenseEntry"]){
          for(const form of entry.querySelectorAll(".entry-form"))form.classList.toggle("hidden",form.id!==id);
          await wait();await wait();
          const p=panel.getBoundingClientRect(),m=main.getBoundingClientRect(),f=document.getElementById(id).getBoundingClientRect(),foot=document.getElementById("deskSyncFooter").getBoundingClientRect(),rr=[...host.querySelectorAll(".entry-recent-row")],r=rr.map(x=>x.getBoundingClientRect());
          for(const row of rr){const expected=inks[tones.indexOf(row.dataset.entryTone)];[...row.children].forEach((cell,i)=>{const st=getComputedStyle(cell),color=i===0?"rgb(0, 0, 0)":expected;if(st.color!==color||st.webkitTextFillColor!==color)bad.push([w,h,id,"row color",row.dataset.entryTone,i,st.color,st.webkitTextFillColor,color]);});}
          const heading=panel.querySelector(".entry-recent-heading"),headingTop=heading.getBoundingClientRect().top;
          host.scrollTop=host.scrollHeight;const last=rr.at(-1).getBoundingClientRect(),end=host.getBoundingClientRect();
          if(rr.length!==18||p.top<foot.bottom-1||foot.top<f.bottom-1||p.bottom>m.bottom+1||r.some(b=>b.height<5)||main.scrollHeight>main.clientHeight+2||getComputedStyle(main).overflowY!=="hidden"||getComputedStyle(host).overflowY!=="auto"||host.scrollTop<=0||last.bottom>end.bottom+2||last.top<end.top-2||Math.abs(heading.getBoundingClientRect().top-headingTop)>1)bad.push([w,h,id,"fit/scroll",p.height,m.height,p.top,p.bottom,m.bottom,f.bottom,foot.bottom,main.scrollHeight,main.clientHeight,host.scrollTop,last.bottom,end.bottom,r.map(b=>b.height),root.className]);host.scrollTop=0;
        }
      }
      document.body.classList.add("keyboard-open");root.classList.add("entry-keyboard-open");if(getComputedStyle(panel).display!=="none")bad.push("keyboard table not hidden");document.body.classList.remove("keyboard-open");root.classList.remove("entry-keyboard-open");
      document.querySelector("#result").textContent=bad.length?JSON.stringify(bad):"PASS";
    });<\/script>`;
    const recentFixture='<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">'+links+inline+viewportMock+'</head><body data-as-app-mode="staff"><div class="app-container"><header class="app-header"><div class="brand-text"><h1>A.S. INFOTECH</h1><p>UNION BANK OF INDIA · SURI</p></div></header><nav id="bottomNav" class="bottom-nav"><button class="nav-item">ENTRY</button></nav><main id="mainApp" class="main-app">'+entryMarkup+footerMarkup+recentMarkup+positiveMarkup+'</main></div><pre id="result">PENDING</pre><script src="'+pathToFileURL(path.resolve("www","entry-scroll-fit.js")).href+'"><\/script>'+recentCheck+'</body></html>';
    const recentFile=path.join(tmp,"recent-entry-fit.html");fs.writeFileSync(recentFile,recentFixture);
    const recentBrowser=spawnSync(colorBrowser,["--headless","--no-sandbox","--disable-gpu","--disable-dev-shm-usage","--allow-file-access-from-files","--window-size=390,844","--virtual-time-budget=10000","--user-data-dir="+path.join(tmp,"recent-profile"),"--dump-dom",pathToFileURL(recentFile).href],{encoding:"utf8",timeout:30000,maxBuffer:4*1024*1024});
    check(recentBrowser.status===0&&/id="result"[^>]*>PASS<\/pre>/.test(recentBrowser.stdout),"Recent entry list in all four forms, five mobile sizes: "+(recentBrowser.stdout.match(/<pre id="result"[^>]*>[^<]*<\/pre>/)||[])[0]+" "+String(recentBrowser.error||""));
    console.log("Chromium internal latest-day table scrolling, four forms, five phone sizes and keyboard suppression verified.");




  }finally{fs.rmSync(tmp,{recursive:true,force:true});}
}else{console.log("Chromium unavailable; payment ink markup checked.");}


// Refresh must not re-confirm local edits that haven't reached Supabase.
const pendingIdsFn=vm.runInNewContext(extract("staffOwnsPendingRecord")+"\n"+extract("pendingStaffEntryIds")+"\npendingStaffEntryIds;",{normalizeMobileNumber:v=>String(v||"").replace(/\D/g,"").slice(-10)});
const pendingFixture=[{id:"saved",staffId:"A"},{id:"edit",staffId:"A"},{id:"other",staffId:"B"},{id:"legacy",staffId:"A",isLegacy:true}];
check([...pendingIdsFn(pendingFixture,["saved"],{id:"A"})].join(",")==="edit","Pending Staff edit lost or foreign record included");
const unchangedFn=vm.runInNewContext(extract("confirmedUnchangedEntryIds")+"\nconfirmedUnchangedEntryIds;");
check(unchangedFn([{id:"one",amount:10},{id:"two",amount:20}],[{id:"one",amount:10},{id:"two",amount:30}]).join(",")==="one","Edit made during sync incorrectly confirmed");
check(js.includes("entries.filter(entry=>!pendingIds.has(String(entry.id)))")&&js.includes("keepRecent(r)||pendingIds.has(String(r.id))"),"Pending edit pruned or confirmed during refresh");
check(!extract("writeJSON").includes("localStorage.removeItem(key)"),"Quota failure erases existing local work");

// Staff shell must not retain the retired Admin modal navigation or legacy
// unbound controls, and the legacy Staff cache fallback must still work.
for(const name of ["switchSettingsHistory","drawReportHeader","switchLogsView","mountAdminViewDesk","mountAdminFinancePayment","switchAdminTab","showAdminHome","refreshCloudAgents","downloadAdminLedgerPdf","downloadReportPdfDirect","exportReportCsv"]){
 check(!new RegExp("\\b"+name+"\\b").test(js),"Retired Staff frontend function remains: "+name);
}
check(js.includes('const APP_MODE = "staff";')&&!js.includes("adminPanelModal")&&!js.includes("Entry deleted from D1"),"Old Admin/D1 frontend remains");
const fixtureStaff={id:"A",name:"Fixture",mobileNumber:"9000000001",bankName:"Fixture Bank",branchName:"SURI",role:"STAFF",status:"Active"};
function profileAt(session,hasToken){
 return vm.runInNewContext(extract("getCurrentStaff")+"\ngetCurrentStaff();",{
  APP_MODE:"staff",STORAGE_KEYS:{CURRENT_STAFF:"session",STAFF:"staff"},CLOUD_SESSION_KEY:"token",cloudSessionStorage:{getItem:()=>hasToken?"token":null},
  readJSON:(key,fallback)=>key==="session"?session:key==="staff"?[fixtureStaff]:fallback,
  localStorage:{removeItem:()=>{}},normalizeKey:v=>String(v||"").trim().toLowerCase(),writeJSON:()=>{}
 });
}
check(profileAt({...fixtureStaff,role:"OPERATOR"},true).role==="STAFF","Legacy Staff token migration broken");
check(profileAt(fixtureStaff,false).bankName==="Fixture Bank"&&profileAt(fixtureStaff,false).branchName==="SURI","Offline cached profile branch fallback broken");
check(profileAt({...fixtureStaff,role:"ADMIN"},true)===null,"Staff shell accepted cached Admin role");


// The eliminated Admin-only modules must not leave dangling references.
// Shared Staff Report PNG/PDF export and weekly payment helpers must remain.
for(const name of ["countBankEntries","weeklyRead","weeklyCanonicalBranch","weeklyScope","weeklyMoney","weeklyTable","renderWeeklyWithdrawalLedger","renderDailyClosingTab","addWeeklyFundEvent","renderWeeklyClosingHistory","saveDailyClosingRecord","getStaffSalaryStats","renderAccountingCard","exportHtmlCanvas","renderLedgerAgentOptions","renderLedgerTab","getReportData","renderReportsTab","downloadCsv","exportJsonBackup","validateBackupData","restoreJsonBackup","pendingBackupValue","renderLocalRestoreStatus","importRestoredBackupToCloud","exportLedgerCsv","printAccountingView","isAdminPaymentManager","editPaymentRecord","handleAgentDueWaiver","switchStaffManagementView","renderLoginActivityTab","renderAuditHistoryTab"])check(!new RegExp("\\b"+name+"\\b").test(js),"Retired module left a reference: "+name);
for(const name of ["exportCustomAssociateStylePng","printAssociateLedgerPdf","generateUnifiedLedgerPdf","downloadCrystalEntryReport","weeklyDateRange","getWeeklyAssociateHistoryRows","getAgentStatsMap","weeklyPaymentValueCell","handlePaymentSubmit","processBglUploadQueue","syncAppData","handleAgentEntrySubmit","saveEditedEntryRecord","ensureReportLibraries"]){
 check(js.includes("function "+name+"("),"Staff shared feature lost: "+name);
}
check(html.includes('id="crystalLedgerDownload"')&&html.includes('id="customReportDownloadBtn"')&&html.includes('id="crystalReportDownload"'),"Staff Report share controls removed");
check(js.includes('window.asEditEntryRecord = (entryId) => editEntryRecord(entryId)')&&html.includes("window.asEditEntryRecord"),"Staff report detail edit bridge removed");


// Staff sync indicator and correct distinction between local/payment and
// durable cloud acknowledgements. No real records are used in this test.
const derive=vm.runInNewContext(extract("deriveStaffSyncState")+"\nderiveStaffSyncState;");
const healthy={online:true,active:false,hasWork:false,queueKnown:true,error:"",last:"now"};
check(derive(healthy).state==="synced","Confirmed sync should be green");
check(derive({...healthy,hasWork:true}).state==="pending","Pending sync should be yellow");
check(derive({...healthy,hasWork:true,error:"test failure"}).state==="failed","Failed sync should be red");
check(derive({...healthy,active:true}).label==="SYNCING","Sync in progress must not show green");
check(derive({...healthy,online:false}).label==="OFFLINE","Offline status inaccurate");
check(derive({...healthy,queueKnown:false}).state!=="synced","Unverified BGL queue incorrectly green");
check(derive({...healthy,last:""}).state!=="synced","Never-confirmed sync incorrectly green");

/* Startup/online/resume must acknowledge a new-day empty queue automatically,
   while normal pending work still uses the durable queue. */
{
  const user={id:"fixture",role:"STAFF",bankName:"UBI",branchName:"SURI"},scope="fixture-scope",data=new Map(),calls=[],timers=[];
  let current=user,token="fixture-token",pending=false,writes=0,acks=0,failures=0;
  const env={APP_MODE:"staff",getCurrentStaff:()=>current,cloudSessionStorage:{getItem:()=>token},CLOUD_SESSION_KEY:"session",navigator:{onLine:true},document:{hidden:false},syncOwnerScope:p=>p?.id===user.id?scope:"other",scopedSyncFailure:()=>"",readJSON:(k,f)=>data.get(k)??f,STAFF_SYNC_LAST_KEY:"last",STORAGE_KEYS:{ENTRIES:"entries",SYNCED_ENTRY_IDS:"confirmed"},CLOUD_SYNC_PENDING_KEY:"pending",localStorage:{getItem:()=>null},pendingStaffEntryIds:()=>new Set(pending?["pending-entry"]:[]),scopedPendingPaymentIds:()=>[],setTimeout:(fn,ms)=>{timers.push(fn);return timers.length;},clearTimeout:()=>{},Date,activeSyncTask:null,cloudAutoSyncInFlight:false,scheduleSyncIndicator:()=>{},queueCloudAutoSync:()=>writes++,syncAppData:async options=>{calls.push(options);}};
  const api=vm.runInNewContext("let idleStaffSyncTimer=null,idleStaffSyncKey='',idleStaffSyncRetryAt=0,idleStaffSyncFailures=0;"+["staffHasPendingCloudWork","staffNeedsIdleVerification","requestAutomaticStaffSync"].map(extract).join("\n")+"\n({staffHasPendingCloudWork,staffNeedsIdleVerification,requestAutomaticStaffSync});",env);
  check(api.staffNeedsIdleVerification(user,new Date("2027-01-01T05:00:00Z")),"New Staff day must require actual acknowledgement");
  api.requestAutomaticStaffSync();api.requestAutomaticStaffSync();check(timers.length===1,"Multiple opening/focus checks must coalesce");
  await timers.shift()();check(calls.length===1&&calls[0].verifyOnly===true&&calls[0].silent===true&&!writes,"Idle app starts a silent authenticated verification, not a fake write");
  pending=true;api.requestAutomaticStaffSync();check(writes===1&&api.staffHasPendingCloudWork(user),"Actual unmatched local Entry must trigger normal auto sync even when legacy pending flag missing");pending=false;
  data.set("last",{scope,verifiedAt:"2027-01-01T01:00:00Z"});
  check(!api.staffNeedsIdleVerification(user,new Date("2027-01-01T05:00:00Z"))&&api.staffNeedsIdleVerification(user,new Date("2027-01-02T05:00:00Z")),"Idle verification must run per India working date, not continuously");
  const sent=[],env2={getCurrentStaff:()=>current,cloudSessionStorage:{getItem:()=>token},CLOUD_SESSION_KEY:"session",navigator:{onLine:true},staffHasPendingCloudWork:()=>false,syncOwnerScope:env.syncOwnerScope,callCloudApi:async(action,payload)=>{sent.push([action,payload]);return {success:true};},recordConfirmedStaffSync:()=>acks++,clearScopedSyncFailure:()=>{},reportCloudSyncError:()=>failures++,scheduleSyncIndicator:()=>{},Date};
  const perform=vm.runInNewContext(extract("performStaffSync")+"\nperformStaffSync;",env2);
  await perform({silent:true,verifyOnly:true});check(sent.length===1&&sent[0][0]==="sync"&&sent[0][1].entries.length===0&&sent[0][1].payments.length===0&&acks===1,"Idle sync must acknowledge empty queue without replaying cached payments");
  env2.callCloudApi=async()=>{throw Error("fixture failure");};await assert.rejects(()=>perform({silent:true,verifyOnly:true}),/fixture failure/);check(acks===1&&failures===1,"Failed idle verification must not claim synced");
  check(extract("handleLogin").includes("requestAutomaticStaffSync(300)")&&js.includes('event.persisted)scheduleResumeRefresh()')&&js.split("requestAutomaticStaffSync(300)").length>=6,"Startup/login/online/resume auto verification wiring missing");
  console.log("Staff silent new-day sync, coalescing, actual pending work, empty authenticated acknowledgement and failure state verified.");
}

const headerView=vm.runInNewContext(extract("headerSyncPresentation")+"\nheaderSyncPresentation;");
const hs={state:"synced",label:"SYNCED",entries:0,payments:0,bgl:0,known:true,legacyUnknown:false,hasWork:false,active:false};
check(headerView(hs,true,12).label==="SYNCED"&&headerView(hs,true,12).connectionLabel==="ONLINE","Header synced status inaccurate");
check(headerView({...hs,hasWork:true,state:"pending",label:"PENDING",entries:2,payments:1,bgl:1},true,12).label==="PENDING","Header pending status inaccurate");
check(headerView({...hs,hasWork:true,state:"pending",label:"PENDING",legacyUnknown:true,entries:2},true,12).label==="PENDING","Header claims exact unknown count");
check(headerView({...hs,state:"failed",label:"FAILED",hasWork:true},true,12).label==="FAILED","Header failure not shown");
check(headerView({...hs,state:"pending",label:"SYNCING",active:true},true,12).label==="SYNCING","Sync-in-progress display inaccurate");
check(headerView(hs,false,12).connectionLabel==="OFFLINE"&&headerView(hs,false,12).label!=="SYNCED","Header falsely reports current sync online while offline");
check(headerView({...hs,state:"unknown",label:"NOT VERIFIED",known:false},true,12).label==="CHECK","Header unverified state must not claim sync");
check(!html.includes('id="headerSyncNow"')&&!html.includes('id="syncNowBtn"')&&html.includes('id="lastSyncCount"')&&html.includes('id="headerConnectionBadge"'),"Header or existing entry sync action missing");
check(!html.includes('id="headerSyncNow"')&&!html.includes('id="accountMenu"')&&!js.includes('getElementById("staffProfile").addEventListener("click"')&&html.includes("window.asStaffLogout?.()"),"Header must be status-only; Settings logout must remain");
check(js.includes("queueCloudAutoSync")&&js.includes("queueStaffBackgroundRetry")&&html.includes("RETRY SYNC"),"Automatic sync, retry or Settings recovery removed");
const paymentMeta=new Map(),scope={id:"A",bankName:"Fixture",branchName:"SURI"};
const metaFns=vm.runInNewContext(extract("syncOwnerScope")+"\n"+extract("writeSyncMeta")+"\n"+extract("scopedPendingPaymentIds")+"\n"+extract("markPaymentPending")+"\n"+extract("acknowledgePayments")+"\n({scopedPendingPaymentIds,markPaymentPending,acknowledgePayments});",{
 STAFF_PENDING_PAYMENT_KEY:"payment",normalizeKey:v=>String(v||"").toLowerCase(),readJSON:(key,fallback)=>paymentMeta.get(key)??fallback,localStorage:{setItem:(key,val)=>paymentMeta.set(key,JSON.parse(val))},scheduleSyncIndicator:()=>{}
});
metaFns.markPaymentPending("first",scope);metaFns.markPaymentPending("later",scope);
check(metaFns.scopedPendingPaymentIds(scope).length===2,"Local saved payment not tracked");
check(metaFns.acknowledgePayments(["first"],scope)===1&&metaFns.scopedPendingPaymentIds(scope).join(",")==="later","Payment acknowledged before its own cloud confirmation");
check(metaFns.scopedPendingPaymentIds({...scope,id:"B"}).length===0,"Pending payment status leaked across Staff accounts");
check(js.includes("Pending work may not have reached the cloud")&&js.includes("if(!window.confirm(message))return;")&&js.includes("local data stays saved"),"Logout pending warning missing");
check(js.includes("Payment saved on this device · Pending Cloud Sync.")&&js.includes("Payment synced successfully."),"Payment confirmation labels missing");
check(html.includes('id="headerSyncStatus"')&&html.includes("RETRY SYNC")&&html.includes("Pending BGL"),"Sync status/Retry or BGL details missing");

// Cancellation must preserve the local session and every pending record.
let logoutCalls=0,removedKeys=[],confirmMessage="";
const logoutFixture={hasWork:true,known:true,entries:2,payments:1,bgl:1,active:false};
const logoutEnv={logoutCheckInFlight:false,clearStaffBackgroundRetry:async()=>{},staffSyncSummary:async()=>logoutFixture,window:{confirm:m=>{confirmMessage=m;return false;}},callCloudApi:async()=>{logoutCalls++},cloudSessionStorage:{removeItem:k=>removedKeys.push(k)},localStorage:{removeItem:k=>removedKeys.push(k)},CLOUD_SESSION_KEY:"session",STORAGE_KEYS:{CURRENT_STAFF:"profile"},staffDataLoadedForSession:true,updateAuthUI:()=>{},scheduleSyncIndicator:()=>{},showToast:()=>{}};
const logoutFn=vm.runInNewContext(extract("handleLogout")+"\nhandleLogout;",logoutEnv);
await logoutFn();
check(logoutCalls===0&&removedKeys.length===0&&confirmMessage.includes("Entry: 2")&&confirmMessage.includes("Payment: 1"),"Cancel pending logout erased or signed out");
logoutEnv.window.confirm=()=>true;
await logoutFn();
check(logoutCalls===1&&removedKeys.join(",")==="session,profile","Confirmed logout cleared more than sign-in state");

check(!js.includes("__asAdminCloudSyncCaptureBound")&&!js.includes("adminSyncDashboardBtn"),"Old Admin sync listener remains");


// Auto-update state machine with a deterministic idle clock and no real network.
function gateFixture(seed={},online=false,shellRequested=''){
 const values=new Map(Object.entries(seed)),loads=[],listeners={},clock={now:100000},net={version:"2.2.89",shell:"2.2.89",ready:true,needsSync:false,onShell:null};
 const w={addEventListener:(name,fn)=>listeners[name]=fn,asAutoUpdateReady:()=>net.ready,asUpdateSafety:async()=>({needsSync:net.needsSync,authenticated:true})};
 const env={window:w,navigator:{onLine:online},localStorage:{getItem:k=>values.get(k)??null,setItem:(k,v)=>values.set(k,String(v)),removeItem:k=>values.delete(k)},document:{hidden:false,currentScript:shellRequested?{src:"https://fixture.example/update-gate.js?v="+shellRequested}:undefined,addEventListener:(name,fn)=>listeners[name]=fn},location:{href:"https://fixture.example/staff",replace:url=>loads.push(url)},URL,AbortController,setTimeout,clearTimeout,setInterval,Date:{now:()=>clock.now},fetch:async url=>({ok:true,json:async()=>({version:net.version}),text:async()=>{net.onShell?.();return '<script src="update-gate.js?v='+net.shell+'"><'+'/script>';}})};
 vm.runInNewContext(gate,env);return {w,values,loads,env,clock,net,listeners};
}
const freshGate=gateFixture();const policy=freshGate.w.asMandatoryUpdate.policy;
check(!policy("2.2.88","","","").locked,"Fresh installation wrongly blocked");
check(!policy("2.2.88","2.2.18","","").locked&&policy("2.2.88","2.2.18","","").accepted==="2.2.88","Already-loaded newer shell not automatically accepted");
check(policy("2.2.88","2.2.18","2.2.88","2.2.88").completed,"Verified loaded update not acknowledged");
check(!policy("2.2.18","2.2.17","2.2.88","2.2.88").locked&&policy("2.2.18","2.2.17","2.2.88","2.2.88").required==="2.2.88","Stale shell erased known update");
check(policy("2.2.88","2.2.89","","").required==="2.2.89","Downgrade target lost");
const existingGate=gateFixture({as_login_cache_profile_v1:"{}",as_entries:"[]"},false);
check(!existingGate.w.asMandatoryUpdate.blocksPages()&&existingGate.values.get("as_staff_update_accepted_v1")==="2.2.88","Legacy shortcut wrongly blocked");
const oldLock=gateFixture({as_staff_update_accepted_v1:"2.2.41",as_staff_update_required_v1:"2.2.41",as_staff_update_requested_v1:"",as_entries:"saved records",as_payments:"saved payments"},false);
check(!oldLock.w.asMandatoryUpdate.blocksPages()&&!oldLock.values.has("as_staff_update_required_v1")&&oldLock.values.get("as_entries")==="saved records"&&oldLock.values.get("as_payments")==="saved payments","Legacy equal-version lock survives upgrade or saved work changed");
check(sw.includes('const SHELL_VERSION = "2.2.88"')&&sw.includes("Staff shell version mismatch")&&sw.includes("Staff updater version mismatch")&&!sw.includes("ignoreSearch: true"),"Offline cache can mix release versions");
const cacheHeaders=read("www/_headers");
for(const route of ["/","/index","/index.html","/staff","/staff/","/staff.html","/app-version.json","/sw.js","/update-gate.js"])check(cacheHeaders.includes(route+"\n  Cache-Control: no-store"),"Update cache header missing: "+route);
check(html.includes("updateViaCache:'none'")&&staff.includes("updateViaCache:'none'"),"Service worker update may use browser cache");
const resume=gateFixture({},true);resume.clock.now+=13000;resume.listeners.pageshow({persisted:true});await new Promise(resolve=>setTimeout(resolve,0));check(resume.loads.length===1,"Restored browser page did not check for updates");
const automatic=gateFixture({as_entries:"saved records",as_payments:"saved payments"},true);
automatic.net.needsSync=true;
await automatic.w.asMandatoryUpdate.check();
check(automatic.loads.length===0&&automatic.values.get("as_staff_update_required_v1")==="2.2.89","New release interrupted recent activity or was not detected");
automatic.clock.now+=13000;automatic.net.ready=false;
await automatic.w.asMandatoryUpdate.tick();
check(automatic.loads.length===0,"Dirty form or in-flight sync was interrupted");
automatic.net.ready=true;
await automatic.w.asMandatoryUpdate.tick();
check(automatic.loads.length===1&&new URL(automatic.loads[0]).pathname==="/staff"&&automatic.values.get("as_staff_update_requested_v1")==="2.2.89"&&automatic.values.get("as_staff_update_preserve_pending_v1")==="1"&&automatic.values.get("as_cloud_sync_pending")==="1"&&automatic.values.get("as_entries")==="saved records"&&automatic.values.get("as_payments")==="saved payments","Safe idle auto update lost pending work or changed link");
const offline=gateFixture({},false);offline.clock.now+=13000;await offline.w.asMandatoryUpdate.check();
check(offline.loads.length===0,"Offline app tried to reload");
offline.env.navigator.onLine=true;await offline.w.asMandatoryUpdate.check();
check(offline.loads.length===1,"Auto update did not resume online");
const stale=gateFixture({},true);stale.clock.now+=13000;stale.net.shell="2.2.88";await stale.w.asMandatoryUpdate.check();
check(stale.loads.length===0,"Auto update reloaded an unverified older shell");
const activity=gateFixture({},true);activity.clock.now+=13000;activity.net.onShell=()=>activity.listeners.input();await activity.w.asMandatoryUpdate.check();
check(activity.loads.length===0,"Typing during download did not postpone auto update");
const failedProtection=gateFixture({as_entries:"saved"},true);
failedProtection.net.needsSync=true;failedProtection.clock.now+=13000;
const originalPut=failedProtection.env.localStorage.setItem;
failedProtection.env.localStorage.setItem=(k,v)=>{if(k==="as_staff_update_preserve_pending_v1")throw Error("storage unavailable");originalPut(k,v)};
await failedProtection.w.asMandatoryUpdate.check();
check(failedProtection.loads.length===0&&failedProtection.values.get("as_entries")==="saved","Update reloaded without protecting pending records");

const mixed=gateFixture({as_staff_update_accepted_v1:"2.2.88",as_staff_update_required_v1:"2.2.88",as_entries:"saved",as_payments:"saved payments"},true,"2.2.32");
const rootClasses=new Set(["as-update-lock","as-update-login"]),container={inert:true},main={inert:true};let overlayRemoved=false;
mixed.env.document.documentElement={classList:{contains:c=>rootClasses.has(c),remove:(...items)=>items.forEach(c=>rootClasses.delete(c))}};
mixed.env.document.getElementById=id=>id==="mandatoryUpdateGate"&&!overlayRemoved?{remove:()=>{overlayRemoved=true;}}:id==="mainApp"?main:null;
mixed.env.document.querySelector=()=>container;
mixed.listeners.load();
check(mixed.w.asMandatoryUpdate.current==="2.2.32"&&overlayRemoved&&rootClasses.size===0&&!main.inert&&!container.inert&&!mixed.w.asMandatoryUpdate.blocksPages(),"New updater recognizes old requested shell and removes only obsolete popup");
mixed.clock.now+=13000;mixed.net.needsSync=true;await mixed.w.asMandatoryUpdate.check();
check(mixed.loads.length===1&&mixed.values.get("as_entries")==="saved"&&mixed.values.get("as_payments")==="saved payments"&&mixed.values.get("as_staff_update_preserve_pending_v1")==="1","Legacy shell recovers same link with pending records protected");
const equal=gateFixture({},true);equal.clock.now+=13000;equal.net.version="2.2.88";equal.net.shell="2.2.88";await equal.w.asMandatoryUpdate.request("2.2.88");check(equal.loads.length===0,"Equal-version update must not reload");
const rolling=gateFixture({},true);rolling.clock.now+=13000;rolling.net.shell="2.2.89";await rolling.w.asMandatoryUpdate.check();check(rolling.loads.length===1&&new URL(rolling.loads[0]).searchParams.get("appv").startsWith("2.2.89-"),"Rapid successive deployment reloads verified newer shell without a stale-target loop");
const gateRouter=vm.runInNewContext(sw.slice(sw.indexOf("function staffGateVersionAtMost("),sw.indexOf("self.addEventListener('fetch'"))+"\n staffGateVersionAtMost;");
check(gateRouter("2.2.32","2.2.88")&&gateRouter("2.2.88","2.2.88")&&!gateRouter("2.2.89","2.2.88"),"Service Worker gate routing heals legacy requests and never downgrades a newer request");

// Reproduce old HTML with current JS, without running login/migration or storage writes.
const repairFn=extract("recoverMismatchedStaffShell");
let repairLoads=[],repairTimers=[],repairWrites=new Map(),repairSession=new Map(),repairDraft=[],repairHtml='<script src="update-gate.js?v=2.2.88"><'+'/script><div id="deskWorkRing"></div><div id="deskAmountRing"></div><div id="deskReportStatement"></div>',repairNow=100000;
const repairRoot={appendChild:()=>{}},repairNodes=new Set(["tabDashboard"]);
const repairEnv={document:{hidden:false,getElementById:id=>repairNodes.has(id)?repairRoot:null,createElement:()=>({setAttribute(){},style:{}}),querySelectorAll:()=>repairDraft,addEventListener(){}},window:{addEventListener(){}},navigator:{onLine:true},localStorage:{setItem:(k,v)=>repairWrites.set(k,v)},sessionStorage:{getItem:k=>repairSession.get(k),setItem:(k,v)=>repairSession.set(k,v)},Date:{now:()=>repairNow},URL,AbortController,location:{href:"https://fixture.example/staff",replace:v=>repairLoads.push(v)},fetch:async()=>({ok:true,text:async()=>repairHtml}),setTimeout:fn=>{repairTimers.push(fn);return 1;},clearTimeout(){},setInterval(){}};
const repair=vm.runInNewContext(repairFn+"\nrecoverMismatchedStaffShell;",repairEnv);
check(repair()===true,"Old Dashboard HTML not detected");
repairNow+=4000;repairDraft=[{type:"text",value:"Customer",defaultValue:""}];await repairTimers[0]();
check(!repairLoads.length&&!repairWrites.size,"Mixed shell repair interrupted draft");
repairDraft=[];await repairTimers[0]();
check(repairLoads.length===1&&repairWrites.get("as_staff_update_preserve_pending_v1")==="1"&&repairWrites.get("as_cloud_sync_pending")==="1"&&new URL(repairLoads[0]).pathname==="/staff","Mixed shell repair failed to protect queued data or recover same URL");
for(const id of ["deskWorkRing","deskAmountRing","deskReportStatement"])repairNodes.add(id);
check(repair()===false,"Normal current Staff shell incorrectly repaired");
check(sw.includes("staffGateVersionAtMost(SHELL_VERSION,version)")&&sw.includes("Reject stale edge responses"),"Worker can serve a stale navigation");
// Exercise the actual Service Worker navigation handler with stale edge HTML.
let navHandler,navResponse,navNetwork;
const cachedShell={marker:"verified offline current shell"};
const redirectedCached=new Response("verified offline current shell",{headers:{"Content-Type":"text/html"}});
Object.defineProperty(redirectedCached,"redirected",{value:true});
let navRootCache=cachedShell,navAliasCache=redirectedCached;
const navWorker={location:{origin:"https://fixture.example"},registration:{scope:"https://fixture.example/"},addEventListener:(name,fn)=>{if(name==="fetch")navHandler=fn;}};
vm.runInNewContext(sw.slice(0,sw.indexOf("/* One-shot browser-managed background retry")),{
  self:navWorker,URL,Response,importScripts(){},caches:{open:async()=>({match:async key=>key==="./"?navRootCache:navAliasCache})},
  fetch:async()=>{if(!navNetwork)throw Error("offline");return navNetwork;}
});
const simulateNavigation=async response=>{navNetwork=response;navHandler({request:{method:"GET",url:"https://fixture.example/index.html",mode:"navigate"},respondWith:value=>{navResponse=value;}});return await navResponse;};
const staleResponse=new Response('<script src="update-gate.js?v=2.2.67"><'+'/script><h2>MONTHLY REPORT</h2>');
check(await simulateNavigation(staleResponse)===cachedShell,"Stale edge HTML escaped current worker fallback");
const latestResponse=new Response('<script src="update-gate.js?v=2.2.88"><'+'/script><div id="deskWorkRing"></div><div id="deskReportStatement"></div>');
check(await simulateNavigation(latestResponse)===latestResponse,"Verified latest navigation rejected");
check(await simulateNavigation(null)===cachedShell,"Offline navigation lost verified canonical cached shell");
// Cloudflare Pages redirects .html to its canonical route. A navigate request
// receives an opaque redirect, not an OK document. Let Chromium follow it.
const opaqueRedirect={type:"opaqueredirect",ok:false,status:0};
check(await simulateNavigation(opaqueRedirect)===opaqueRedirect,"Installed shortcut's Cloudflare redirect must reach browser, not a redirected cache response");
navRootCache=null;
const recoveredAlias=await simulateNavigation(null);
check(recoveredAlias!==redirectedCached&&!recoveredAlias.redirected&&await recoveredAlias.text()==="verified offline current shell","Offline legacy cached redirect must be rewrapped as a valid navigation response");
navRootCache=cachedShell;
check(!/deep-crystal\.css\?v=2\.2\.798/.test(sw)&&sw.includes('deep-crystal.css?v=2.2.88"'),"Exact asset version typo must not reappear");
const uiEnv={document:{hidden:false,querySelector:()=>null,querySelectorAll:()=>[],getElementById:()=>null,activeElement:null},activeSyncTask:null,cloudAutoSyncInFlight:false,bglQueueWorkerRunning:false,cloudSharedRefreshInFlight:false,logoutCheckInFlight:false,paymentSubmitLocked:false,paymentAmountEdited:false,currentBglSlipLoading:false,bglSubmitBusy:false,currentBglSlipFile:null,todayDateKey:()=>"2026-12-28",getAgentStatsMap:()=>({})};
const uiReady=vm.runInNewContext(extract("autoUpdateUiReady")+"\nautoUpdateUiReady;",uiEnv);
check(uiReady(),"Idle Staff should permit auto update");
uiEnv.paymentAmountEdited=true;check(!uiReady(),"Manual payment draft must postpone update");uiEnv.paymentAmountEdited=false;
uiEnv.activeSyncTask={};check(!uiReady(),"Active entry sync must postpone reload");uiEnv.activeSyncTask=null;
uiEnv.document.querySelectorAll=()=>[{id:"agentCustomerName",type:"text",value:"Draft"}];check(!uiReady(),"Unsaved hidden/visible draft must postpone reload");uiEnv.document.querySelectorAll=()=>[];
uiEnv.currentBglSlipFile={};check(!uiReady(),"Selected unsaved slip must postpone reload");uiEnv.currentBglSlipFile=null;
uiEnv.document.querySelector=()=>({});check(!uiReady(),"Active modal/PIN form must postpone reload");
uiEnv.document.querySelector=selector=>selector.includes("#staffSettingsDetail form")?{}:null;
uiEnv.document.getElementById=id=>id==="tabDue"||id==="tabPayment"?{classList:{contains:()=>false}}:null;
check(uiReady(),"A cached hidden PIN form or idle read-only page must not block a safe update");
uiEnv.document.getElementById=()=>null;uiEnv.document.querySelector=()=>null;
check(js.includes('localStorage.getItem("as_staff_update_preserve_pending_v1")==="1"')&&read('www/background-sync.js').includes('Photo remains pending.')&&read('www/background-sync.js').includes('!result.fileId||!result.url'),"Recovery cache guard or BGL confirmation guard missing");
check(!html.includes('id="mandatoryUpdateGate"')&&sw.includes("./update-gate.js?v=2.2.88")&&js.includes("window.asAutoUpdateReady=autoUpdateUiReady"),"Non-blocking auto update shell or draft guard missing");
check(js.includes("window.asUpdateSafety=async")&&js.includes('window.dispatchEvent(new Event("as:staff-auth-ready"))'),"Pending data safety and sign-in recovery missing");


// Background retry mirrors only pending IDs; never acknowledges page storage.
// Use an isolated fake service worker queue plus exact stable record IDs.
const bgContext={};vm.runInNewContext(read("www/background-sync.js"),bgContext);
const bg=bgContext.AsStaffBackgroundSync;
let mirror={revision:"r1",token:"synthetic-session",scope:"dummy-bank/branch",entries:[{id:"one",type:"bgl"},{id:"two",type:"bank"}],payments:[{id:"payment-one"}],bglIds:["one","old"]};
const called=[],cleared=[],disabled=[];let shouldFail=false;
const bgDeps={read:async()=>mirror,clear:async rev=>{cleared.push(rev);if(mirror?.revision===rev)mirror=null;},disable:async rev=>{disabled.push(rev);if(mirror?.revision===rev)mirror={...mirror,token:""};},
 send:async(batch,token)=>{check(token==="synthetic-session","Worker used wrong session");called.push(["records",...batch.entries.map(r=>r.id),...batch.payments.map(r=>r.id)]);if(shouldFail)throw Error("network");},
 getSlip:async id=>({id,queuedAt:id==="old"?"2026-12-28T10:04:47Z":"2026-12-28T10:04:49Z"}),
 upload:async id=>called.push(["photo",id]),notify:async()=>called.push(["notification-to-client"])};
shouldFail=true;try{await bg.flush(bgDeps);}catch{}
check(mirror?.revision==="r1"&&cleared.length===0,"Failed background upload discarded work");
shouldFail=false;await bg.flush(bgDeps);
check(mirror===null&&cleared.join(",")==="r1"&&called.filter(x=>x[0]==="photo").map(x=>x[1]).join(",")==="one","Unconfirmed / old photos sent or queue not acknowledged");
mirror={revision:"r2",token:"synthetic-session",scope:"fixture",entries:[{id:"pending"}],payments:[],bglIds:[]};
const authFail={...bgDeps,send:async()=>{throw Object.assign(Error("expired"),{status:401});}};
await bg.flush(authFail);
check(mirror?.revision==="r2"&&mirror.token===""&&disabled.join(",")==="r2","Expired worker session not disabled or pending rows lost");
mirror={revision:"r3",token:"synthetic-session",scope:"fixture",entries:[{id:"before-edit"}],payments:[],bglIds:[]};
const race={...bgDeps,send:async()=>{mirror={...mirror,revision:"r4",entries:[{id:"after-edit"}]};}};
try{await bg.flush(race);}catch{}
check(mirror?.revision==="r4"&&mirror.entries[0].id==="after-edit"&&!cleared.includes("r3"),"Older worker result erased new pending changes");
check(bg.batches(Array.from({length:85},(_,i)=>({id:i})),[]).map(x=>x.entries.length).join(",")==="40,40,5","Background batch size incorrect");
 // Confirm the shared foreground/worker splitter keeps valid records moving
 // while retaining a single stale edit, including good payments and BGL rows.
 const badSync=Object.assign(Error("Entry changed since your last copy. Pending work retained."),{status:409,pendingRetained:true});
 const isolationAck=[],isolatedPayload={entries:[{id:"bad"},{id:"good1"},{id:"good2"},{id:"goodBgl",type:"bgl"}],payments:[{id:"goodPay"}]};
 const isolationResult=await bg.deliverBatches([isolatedPayload],{
   send:async batch=>{if(batch.entries.some(r=>r.id==="bad"))throw badSync;},
   onConfirmed:batch=>isolationAck.push(...batch.entries.map(r=>r.id),...batch.payments.map(r=>r.id))
 });
 check(isolationResult.error===badSync&&isolationResult.rejected.length===1&&isolationResult.rejected[0].batch.entries[0].id==="bad"&&isolationAck.sort().join(",")==="good1,good2,goodBgl,goodPay","Conflicted entry blocked valid work or was acknowledged");
 let outages=0;try{await bg.deliverBatches([isolatedPayload],{send:async()=>{outages++;throw Object.assign(Error("permission denied"),{status:500});}});}catch{}
 check(outages===1,"Database permission failure caused a retry storm");
 let denied=0;try{await bg.deliverBatches([isolatedPayload],{send:async()=>{denied++;throw Object.assign(Error("session expired"),{status:401,pendingRetained:true});}});}catch{}
 check(denied===1,"Expired session was retried");
 let bounded=0;const limitResult=await bg.deliverBatches([isolatedPayload],{maxRequests:2,send:async()=>{bounded++;throw badSync;}});
 check(bounded===2&&limitResult.error&&limitResult.remaining.length>0,"Isolation budget dropped pending records");
 mirror={revision:"r5",token:"synthetic-session",scope:"fixture",entries:isolatedPayload.entries,payments:isolatedPayload.payments,bglIds:["bad","goodBgl"]};
 const uploaded=[],workerAck=[];
 try{await bg.flush({...bgDeps,send:async batch=>{if(batch.entries.some(r=>r.id==="bad"))throw badSync;workerAck.push(...batch.entries.map(r=>r.id),...batch.payments.map(r=>r.id));},
 getSlip:async id=>({id,queuedAt:"2026-12-28T10:04:49Z"}),upload:async id=>uploaded.push(id)});}catch(e){check(e===badSync,"Worker lost rejection reason");}
 check(mirror?.revision==="r5"&&!cleared.includes("r5")&&uploaded.join(",")==="goodBgl"&&workerAck.sort().join(",")==="good1,good2,goodBgl,goodPay","Partial worker sync discarded failed work or skipped valid BGL");
 // Exercise the real foreground function, not only the splitter.
 const actualProfile={id:"fixture"},actualStore={entries:isolatedPayload.entries.map(x=>({...x,staffId:"fixture"})),payments:isolatedPayload.payments.map(x=>({...x,staffId:"fixture"})),synced:[]};
 const actualMeta=new Map([["pending","1"],["revision","r1"]]);let actualPaymentIds=["goodPay"],actualBgl=0,actualError,actualSyncCount=0;
 const actualEnv={getCurrentStaff:()=>actualProfile,navigator:{onLine:true},cloudSessionStorage:{getItem:()=>"token"},CLOUD_SESSION_KEY:"session",CLOUD_LOCAL_REVISION_KEY:"revision",CLOUD_SYNC_PENDING_KEY:"pending",CLOUD_RETRY_AT_KEY:"retry",CLOUD_RETRY_COUNT_KEY:"retryCount",
 localStorage:{getItem:k=>actualMeta.get(k)||null,setItem:(k,v)=>actualMeta.set(k,v),removeItem:k=>actualMeta.delete(k)},
 STORAGE_KEYS:{ENTRIES:"entries",PAYMENTS:"payments",SYNCED_ENTRY_IDS:"synced",CURRENT_STAFF:"staff"},readJSON:(k,f)=>actualStore[k]??f,writeJSON:(k,v)=>{actualStore[k]=v;},
 staffOwnsPendingRecord:(r,p)=>r.staffId===p.id,syncOwnerScope:p=>p.id,staffSyncBatches:batchFn,
 callCloudApi:async(_action,batch)=>{if(batch.entries.some(r=>r.id==="bad"))throw badSync;return {success:true};},
 confirmedUnchangedEntryIds:(sent,local)=>sent.filter(x=>JSON.stringify(x)===JSON.stringify(local.find(r=>r.id===x.id))).map(r=>r.id),
 acknowledgePayments:ids=>{const before=actualPaymentIds.length;actualPaymentIds=actualPaymentIds.filter(id=>!ids.includes(id));return before-actualPaymentIds.length;},
 scopedPendingPaymentIds:()=>actualPaymentIds,recordConfirmedStaffSync:()=>actualSyncCount++,updateCounters:()=>{},queueCloudAutoSync:()=>{},clearScopedSyncFailure:()=>{},
 processBglUploadQueue:async()=>{actualBgl++;},queueStaffBackgroundRetry:async()=>{},document:{getElementById:()=>null},showToast:()=>{},reportCloudSyncError:e=>{actualError=e;},safeSyncReason:e=>e.message,scheduleSyncIndicator:()=>{},window:{AsStaffBackgroundSync:bg}};
 const actualPerform=vm.runInNewContext(extract("performStaffSync")+"\nperformStaffSync;",actualEnv);
 try{await actualPerform({silent:true});}catch(e){check(e===badSync,"Foreground error reason missing");}
 check(actualStore.synced.sort().join(",")==="good1,good2,goodBgl"&&actualPaymentIds.length===0&&actualMeta.get("pending")==="1"&&actualBgl===1&&actualError===badSync&&actualSyncCount>0,"Foreground acknowledged wrong IDs, lost failure or skipped valid BGL");
 console.log("Staff partial sync: actual foreground and background isolate conflicting records, retain failures, acknowledge valid entries/payments, and cap retry calls.");

// Foreground queue mirror must not include previously acknowledged payments
// or another Staff member's slip. A full App close only uses these IDs.
const mirrorWrites=[],registrations=[],mirrorProfile={id:"staff-a",bankName:"Fixture",branchName:"SURI"},mirrorData={
 entries:[{id:"new",staffId:"staff-a",type:"bgl",bankName:"Fixture",branchName:"SURI"},{id:"confirmed",staffId:"staff-a",type:"bank"},{id:"other",staffId:"staff-b",type:"bgl",bankName:"Fixture",branchName:"SURI"}],
 synced:["confirmed"],payments:[{id:"new-pay",staffId:"staff-a"},{id:"old-pay",staffId:"staff-a"},{id:"other-pay",staffId:"staff-b"}],
 as_staff_pending_bgl_ids_v1:["new","other"]};
const mirrorApi={TAG:"fixture-background",saveJob:async job=>mirrorWrites.push(job),clearJob:async()=>{}};
const mirrorEnv={backgroundSuspended:false,backgroundMirrorTask:Promise.resolve(),APP_MODE:"staff",window:{AsStaffBackgroundSync:mirrorApi,SyncManager:function(){}},navigator:{serviceWorker:{getRegistration:async()=>({active:true,sync:{register:async tag=>registrations.push(tag)}})}},
 getCurrentStaff:()=>mirrorProfile,cloudSessionStorage:{getItem:()=>"synthetic-session"},CLOUD_SESSION_KEY:"session",STORAGE_KEYS:{ENTRIES:"entries",PAYMENTS:"payments",SYNCED_ENTRY_IDS:"synced"},readJSON:(k,f)=>mirrorData[k]??f,
 pendingStaffEntryIds:(rows,ack,p)=>new Set(rows.filter(r=>r.staffId===p.id&&!ack.includes(r.id)).map(r=>r.id)),scopedPendingPaymentIds:()=>["new-pay","other-pay"],staffOwnsPendingRecord:(r,p)=>r.staffId===p.id,normalizeKey:s=>String(s||"").toLowerCase(),syncOwnerScope:p=>p.id};
const mirrorFn=vm.runInNewContext(extract("bglUploadScopeMatches")+"\n"+extract("queueStaffBackgroundRetry")+"\nqueueStaffBackgroundRetry;",mirrorEnv);
await mirrorFn();
check(mirrorWrites.length===1&&mirrorWrites[0].entries.map(r=>r.id).join(",")==="new"&&mirrorWrites[0].payments.map(r=>r.id).join(",")==="new-pay"&&mirrorWrites[0].bglIds.join(",")==="new"&&registrations.join(",")==="fixture-background","Background mirror included historical/cross-staff work or missed retry registration");
check(js.includes("await queueStaffBackgroundRetry()")&&js.includes("scopedPendingPaymentIds(profile)")&&sw.includes('self.addEventListener("sync"')&&sw.includes('api.uploadBglPhoto(')&&read("www/background-sync.js").includes('"Content-Type":"application/octet-stream"')&&!sw.includes("new FormData()")&&html.includes("background-sync.js?v=2.2.88"),"Background queue not connected to saved work / same API");


// Auto refresh reads only the cheap revision while no change is observed.
// It reconciles fully at a scope/day change or after at most five minutes.
const skipStaff=vm.runInNewContext(extract("staffRefreshUnchanged")+"\nstaffRefreshUnchanged;");
const syncRev={previous:{scope:"staff/suri",day:"2026-12-28",revision:"123",at:100000},scope:"staff/suri",day:"2026-12-28",revision:"123",now:160000,force:false,pending:false,carryUnavailable:false};
check(skipStaff(syncRev),"Unchanged Staff revision unnecessarily reloads entire month");
check(!skipStaff({...syncRev,now:280001})&&js.includes("staffLastVerifiedCheck")&&rawHtml.includes("LAST CHECKED")&&js.includes("}, 30000);")&&js.includes("refreshCloudSharedData(false,true)")&&js.includes("refreshDeskOnOpen()")&&extract("refreshDeskOnOpen").includes("refreshDeskManually(deskRefreshButton,true)"),"Auto refresh verifies revision, runs same forced read on opening, and displays verified check time");
check(!skipStaff({...syncRev,revision:"124"})&&!skipStaff({...syncRev,scope:"staff/bazar"})&&!skipStaff({...syncRev,day:"2026-12-29"})&&!skipStaff({...syncRev,now:400001})&&!skipStaff({...syncRev,pending:true})&&!skipStaff({...syncRev,carryUnavailable:true}),"Auto refresh suppressed a necessary reconciliation");
check(js.includes("localStorage.getItem(CLOUD_LOCAL_REVISION_KEY)!==localRevision")&&js.includes("localStorage.getItem(CLOUD_SYNC_PENDING_KEY)!==pendingAtStart")&&js.includes("!staffRefreshViewSafe()"),"Auto refresh can overwrite pending or active Staff work");
check(html.includes('id="deskRefreshButton"')&&!html.includes('id="globalRefreshButton"')&&!html.includes('aria-label="Refresh page"')&&!html.includes('>REFRESH</small>')&&!html.includes('data-staff-setting="update"')&&!js.includes('"as_refresh_to_first_page"'),"Manual refresh or update option remains");


// Desk summaries use exact date keys, aggregated monthly BGL and no stale partial-cache totals.
const deskDate="2026-12-30",deskScope="scope/SURI";
const deskTest=vm.runInNewContext(extract("deskBglDailyRows")+"\n"+["deskTodayStats","deskReportDailyRows","deskReportTotals","deskChartSegments","deskVerifiedMonth"].map(extract).join("\n")+"\n({deskBglDailyRows,deskTodayStats,deskChartSegments,deskVerifiedMonth});",{recordDateKey:r=>r.dateKey||"",isLegacyAssociateEntry:r=>false,syncOwnerScope:p=>p.scope});
const deskRows=[
 {dateKey:deskDate,type:"agent",status:"Executed"},{dateKey:deskDate,type:"agent",status:"Rejected"},{dateKey:deskDate,type:"bank",count:6},
 {dateKey:deskDate,type:"bgl",bglAmount:2000,bglDeposit:500},{dateKey:deskDate,type:"bgl",bglAmount:1000,bglDeposit:500},
 {dateKey:"2026-12-24",type:"bgl",bglAmount:3800,bglDeposit:5000},{dateKey:"2026-11-30",type:"bgl",bglAmount:10000,bglDeposit:1000},
 {dateKey:"2026-12-31",type:"bgl",bglAmount:10000,bglDeposit:0},{dateKey:deskDate,type:"expense",total:500}
];
const daily=deskTest.deskTodayStats(deskRows,deskDate,()=>250),bglDaily=deskTest.deskBglDailyRows(deskRows,"2026-12",deskDate);
check(daily.executed===1&&daily.rejected===1&&daily.bank===6&&daily.total===8&&daily.bglAmount===3000&&daily.bglDeposit===1000&&daily.expenses===500&&daily.assocAmount===250&&daily.totalAmount===250&&daily.net===-1250,"Desk daily counts/amounts disagreed with exact-day rows");
check(deskTest.deskChartSegments([26,0,1])[0]===26/27*100&&deskTest.deskChartSegments([26,0,1])[1]===26/27*100&&deskTest.deskChartSegments([0,0,0])===null&&deskTest.deskChartSegments([-1,1,1])===null,"Chart proportions, zero days or negative net");
const accountChart=deskTest.deskChartSegments([3280,3000,345]);check(accountChart[0]===3280/6625*100&&accountChart[1]===6280/6625*100,"Net, BGL deposit and expense chart exact split");
check(bglDaily.length===2&&bglDaily[0].date===deskDate&&bglDaily[0].amount===3000&&bglDaily[0].deposit===1000&&bglDaily[0].due===2000&&bglDaily[1].due===0,"Monthly BGL date aggregation or due wrong");
const verifiedDesk={scope:deskScope,month:"2026-12",verifiedAt:"2026-12-30T13:00:00.000Z",bglDaily};
check(deskTest.deskVerifiedMonth({scope:deskScope},deskDate,verifiedDesk)===verifiedDesk&&!deskTest.deskVerifiedMonth({scope:"scope/BAZAR"},deskDate,verifiedDesk)&&!deskTest.deskVerifiedMonth({scope:deskScope},"2027-01-01",verifiedDesk)&&!deskTest.deskVerifiedMonth({scope:deskScope},deskDate,null),"Desk accepted a wrong branch, month, or unverified cache");
check(js.includes('remoteData.staffMonthLoaded === todayDateKey().slice(0,7)+"-01"')&&js.includes("bglDaily: deskBglDailyRows")&&js.includes('data.staffMonthLoaded=options.fromDate')&&!js.includes("entry(count+bankTotalCount)"),"Partial login cache or removed undeclared count can corrupt Desk monthly data");
check(js.includes("#staffSettingsPanel:not(.hidden) #staffSettingsDetail:not(.hidden) form")&&js.includes('result=await refreshCloudSharedData(true)')&&js.includes('if(result==="updated")showToast("Latest data refreshed.")'),"Manual refresh skipped read, claimed an unconfirmed result, or hidden PIN form blocks refresh");
check(layoutCss.includes(".desk-bgl-rows{flex:1 1 0;overflow-y:auto")&&layoutCss.includes(".desk-v56 .desk-home:not(.hidden)")&&html.includes('id="deskBglBack"'),"Desk BGL detail cannot scroll independently or return to Desk");

check(!extract("deskClock").includes("toLocaleTimeString")&&extract("renderDeskCheckedAt").includes("toLocaleTimeString"),"Welcome time should be hidden while verified Last Updated still includes time");
// Last Sync refers to a genuine confirmed request, not an empty queue timer.
const lastLabel=vm.runInNewContext(extract("verifiedSyncLabel")+"\nverifiedSyncLabel;");
check(lastLabel("",new Date("2026-12-28T16:30:00Z"))==="—"&&lastLabel("2026-12-28T16:30:00Z",new Date("2026-12-28T16:31:00Z"))==="22:00","Last Sync time or unknown display wrong");
check(lastLabel("2026-12-27T16:30:00Z",new Date("2026-12-28T16:31:00Z"))==="27/12","Earlier day Last Sync timestamp ambiguous");
check(js.includes("paymentsConfirmed+=acknowledgePayments(batch.payments.map(p=>p.id),currentUser);\n        recordConfirmedStaffSync(currentUser);")&&js.includes("recordConfirmedStaffSync(uploadProfile)")&&js.includes("verifiedAt:date.toISOString()"),"Empty sync or unverified photo can alter Last Sync");
check(html.includes('id="entryPositiveMessage"')&&html.includes("EVERY ENTRY COUNTS")&&layoutCss.includes("#entryPositiveMessage")&&!js.includes('getElementById("syncNowBtn")'),"Entry footer duplicate sync or encouragement missing");


// Notice visibility is exact branch/bank; Staff are read-only and cache per account.
const noticeSource=read("supabase/functions/app-api/notice-board.mjs");
const noticeEnv={};vm.runInNewContext(noticeSource.replace(/export /g,"")+"\nthis.noticeTest={noticeScopes,normalizeNotice,noticeVisible,publicNotice,readNotices,publishNotice,archiveNotice};",noticeEnv);
const nt=noticeEnv.noticeTest,scopes=nt.noticeScopes([{role:"STAFF",status:"Active",bankName:"UBI",branchName:"SURI"},{role:"STAFF",bankName:"UBI",branchName:"BAZAR"},{role:"STAFF",status:"Inactive",bankName:"UBI",branchName:"Other"}]);
const fixtureNotice={id:"00000000-0000-4000-8000-000000000001",title:"Synthetic notice",message:"<script>not executable data</script>",active:true,audience:"BRANCH",bankName:"UBI",branchName:"SURI"};
check(scopes.length===2&&nt.noticeVisible(fixtureNotice,{role:"STAFF",bankName:"UBI",branchName:"SURI"})&&!nt.noticeVisible(fixtureNotice,{role:"STAFF",bankName:"UBI",branchName:"BAZAR"})&&!nt.noticeVisible(fixtureNotice,{role:"STAFF",bankName:"UBI other",branchName:"SURI"})&&!nt.noticeVisible({...fixtureNotice,active:false},{role:"STAFF",bankName:"UBI",branchName:"SURI"}),"Notice branch isolation or archive failed");
check(nt.noticeVisible({...fixtureNotice,audience:"ALL"},{role:"STAFF",bankName:"UBI",branchName:"BAZAR"})&&!nt.noticeVisible(fixtureNotice,{role:"ADMIN",bankName:"UBI",branchName:"SURI"}),"Notice read role or all audience incorrect");
check(nt.normalizeNotice(fixtureNotice,scopes).branchName==="SURI"&&nt.publicNotice({...fixtureNotice,createdBy:"private",pin:"private"}).createdBy===undefined,"Notice audience validation or field minimization failed");
let badScope=false;try{nt.normalizeNotice({...fixtureNotice,branchName:"Other"},scopes)}catch{badScope=true;}check(badScope,"Invalid notice scope accepted");
// Isolated app_meta adapter: idempotent publish, scoped reads and non-destructive archive.
const noticeRows=new Map(),noticeDb={from(table){
 if(table!=="app_meta")throw Error("Notice touched another table");
 let filters=[],operation="read",value=null;
 const matching=()=>[...noticeRows.values()].filter(r=>filters.every(([key,val])=>key==="meta_value->>active"?String(r.meta_value.active)===val:r[key]===val));
 const q={select(){return q},like(){return q},eq(k,v){filters.push([k,v]);return q},order(){return q},limit(){return q},gt(){return q},update(v){operation="update";value=v;return q},
 insert:async row=>{if(noticeRows.has(row.meta_key))return {error:{code:"23505"}};noticeRows.set(row.meta_key,{...row});return {error:null};},
 maybeSingle:async()=>{const row=matching()[0];if(operation==="update"&&row){Object.assign(row,value);return {data:{meta_key:row.meta_key},error:null};}return {data:row||null,error:null};},
 then(resolve,reject){return Promise.resolve({data:matching(),error:null}).then(resolve,reject);}};return q;}};
const staffS={role:"STAFF",bankName:"UBI",branchName:"SURI"},staffB={role:"STAFF",bankName:"UBI",branchName:"BAZAR"},adminFixture={id:"fixture-admin",role:"ADMIN"};
const posted=await nt.publishNotice(noticeDb,fixtureNotice,scopes,adminFixture);
check(posted.created&&noticeRows.size===1&&(await nt.readNotices(noticeDb,staffS)).length===1&&(await nt.readNotices(noticeDb,staffB)).length===0,"Scoped notice publish/read failed");
const retried=await nt.publishNotice(noticeDb,fixtureNotice,scopes,adminFixture);check(!retried.created&&noticeRows.size===1,"Notice retry duplicated broadcast");
let changedRejected=false;try{await nt.publishNotice(noticeDb,{...fixtureNotice,title:"changed retry"},scopes,adminFixture);}catch{changedRejected=true;}check(changedRejected,"Conflicting repeat publish was not rejected");
const archived=await nt.archiveNotice(noticeDb,fixtureNotice.id,adminFixture);
check(archived.archived&&noticeRows.size===1&&(await nt.readNotices(noticeDb,staffS)).length===0,"Archive deleted record or remained visible");
check(html.includes('data-staff-setting="connection"')&&html.includes("DB &amp; App Health")&&js.includes("window.asConnectionInfo")&&backend.includes("driveConfigured"),"Database and connection settings not separated");
check(backend.includes('if(!admin)return requireAdmin();')&&backend.includes('action==="staffNoticeList"')&&backend.includes('action==="staffAppHealth"')&&js.includes('scope===scope')&&html.includes('data-staff-setting="notice"')&&html.includes("DB permission")&&html.includes("App storage"),"Notice role guard, scoped cache, or health probes absent");

const bglCurrent=vm.runInNewContext('const BGL_UPLOAD_START="2026-12-28T10:04:48.000Z";'+extract("bglQueueIsCurrent")+"\nbglQueueIsCurrent;");
check(!bglCurrent({queuedAt:"2026-12-28T10:04:47Z"})&&bglCurrent({queuedAt:"2026-12-28T10:04:49Z"})&&!bglCurrent({queuedAt:""}),"Old BGL files must stay on device; new ones automatically upload");
check(js.includes("all.filter(bglQueueIsCurrent)")&&js.includes("heldBgl")&&js.includes("as_staff_pending_bgl_ids_v1")&&html.includes("no upload scheduled"),"BGL queue cutoff/status protection missing");
await import("./verify-bgl-drive.mjs");
await import("./verify-staff-sync.mjs");
await import("./verify-admin-security.mjs");
await import("./verify-login-model.mjs");

// Authenticated metadata-only diagnostics: no data, secrets or delivery side effects.
const {probeStaffDatabase,verifyStaffConnections,verifyTelegramChat}=await import(pathToFileURL(path.resolve("supabase/functions/app-api/staff-health.mjs")).href);
const probeCalls=[];
const healthDb={from(table){const q={select(col,opts){probeCalls.push([table,col,opts]);return q;},eq(){return q;},limit(){return Promise.resolve({error:table==="app_meta"?{code:"42501"}:null});}};return q;}};
const dbHealth=await probeStaffDatabase(healthDb,"fixture-account");
check(Object.keys(dbHealth).length===8&&dbHealth.meta==="DENIED"&&dbHealth.entries==="READ OK"&&probeCalls.every(c=>c[2]?.head===true),"Metadata-only DB diagnostics must report denied app_meta and avoid record contents");
const healthConnections=await verifyStaffConnections({driveConfigured:true,telegramConfigured:true,sheetsConfigured:false,driveCheck:async()=>"FOLDER ACCESS OK",telegramCheck:async()=>{throw Error("secret must not leak");},sheetsCheck:async()=>{throw Error("should not be called");}});
check(healthConnections.drive==="FOLDER ACCESS OK"&&healthConnections.telegram==="CHECK FAILED"&&healthConnections.sheets==="NOT CONFIGURED"&&!JSON.stringify(healthConnections).includes("secret"),"Integration diagnostic checks or error redaction failed");
let tgCalls=[];
const tgResult=await verifyTelegramChat({env:k=>k==="TELEGRAM_BOT_TOKEN"?"dummy-token":"123",fetcher:async(url,options)=>{tgCalls.push([url,options]);return {ok:true,json:async()=>({ok:true,result:{id:123,title:"private"}})};}});
check(tgResult&&tgCalls.length===1&&tgCalls[0][0].includes("/getChat?")&&!tgCalls[0][0].includes("send")&&!tgCalls[0][1].body,"Telegram connection health should not send notification");
check(backend.includes('if(sessionError)return json({success:false')&&backend.includes('if(profileReadError)return json({success:false')&&backend.includes('if(staffReadError)return json({success:false')&&backend.includes('if(error)return json({success:false,message:"Data revision check unavailable'),"Temporary database errors may be treated as expired sessions or empty revisions");
check(js.includes('Boolean(response.ok&&result?.success===true)')&&js.includes('staffConnectionCheck')&&settingsUiJs.includes('Read-only connection check'),"Staff Settings diagnostic wiring missing");
check(js.includes('if(e.status!==501)throw e;data=await callCloudApi("staffAppHealth",{});')&&js.includes("Limited legacy backend check"),"Rolling deployment needs compatible read-only diagnostics");

const reportFns=vm.runInNewContext(["staffIsScheduledHoliday","deskReportDailyRows","deskReportTotals","deskReportWeekRows","deskReportVerifiedMonth","deskVerifiedMonth","dateKeyForDate"].map(extract).join("\n")+"\n({staffIsScheduledHoliday,deskReportDailyRows,deskReportTotals,deskReportWeekRows,deskReportVerifiedMonth});",{recordDateKey:r=>r.dateKey||"",isLegacyAssociateEntry:r=>r.dateKey<"2026-12-20",syncOwnerScope:p=>p.scope});
const reportFixture=[{"dateKey":"2026-12-28","type":"agent","status":"Executed","agentName":"A"},{"dateKey":"2026-12-28","type":"agent","status":"Rejected"},{"dateKey":"2026-12-28","type":"bank","count":2,"amount":400},{"dateKey":"2026-12-28","type":"bgl","bglAmount":800,"bglDeposit":500,"expenses":25},{"dateKey":"2026-12-28","type":"expense","total":100},{"dateKey":"2026-12-10","type":"agent","status":"Executed"},{"dateKey":"2026-11-30","type":"bank","amount":9999},{"dateKey":"2026-12-31","type":"bank","amount":9999}];
const reportDays=reportFns.deskReportDailyRows(reportFixture,()=>250,"2026-12","2026-12-30");
const reportTotal=reportFns.deskReportTotals(reportDays);
check(reportDays.length===2&&reportTotal.executed===2&&reportTotal.rejected===1&&reportTotal.bank===2&&reportTotal.total===5&&reportTotal.assocAmount===250&&reportTotal.bankAmount===400&&reportTotal.totalAmount===650&&reportTotal.bglDeposit===500&&reportTotal.expenses===125&&reportTotal.net===25,"Report daily/monthly financial totals, legacy and future exclusions");
const reportSummary={scope:deskScope,month:"2026-12",verifiedAt:"2026-12-30T13:00:00Z",bglDaily,reportDaily:reportDays};
const reportWeek=reportFns.deskReportWeekRows(reportSummary,"2026-12-28","2026-12-30");
check(reportWeek.length===7&&reportWeek[0].values.net===25&&reportWeek[1].values.total===0&&reportWeek.slice(3).every(r=>!r.available&&r.values===null),"Weekly report dates and future rows");
const fullWeekSummary={reportDaily:[{date:"2027-01-01",bankAmount:400}],comparisonHistory:{from:"2026-12-21",before:"2027-01-01",daily:[{date:"2026-12-28",executed:2,assocAmount:500,bank:1,bankAmount:350,bglAmount:300,bglDeposit:200,expenses:50},{date:"2026-12-29",bankAmount:200}]}};
const fullWeek=reportFns.deskReportWeekRows(fullWeekSummary,"2026-12-28","2027-01-01",true),fullTotal=reportFns.deskReportTotals(fullWeek.filter(r=>r.available&&!r.holiday).map(r=>r.values));
check(fullWeek[0].values.net===600&&fullWeek[1].values.net===200&&fullWeek[2].available&&fullWeek[2].values.net===0&&fullWeek[4].values.net===400&&!fullWeek[5].available&&fullTotal.net===1200&&fullTotal.executed===2&&fullTotal.bglDeposit===200&&fullTotal.expenses===50,"Month-crossing full week includes prior month daily totals exactly once");
check(reportFns.deskReportWeekRows(fullWeekSummary,"2026-12-28","2027-01-01")[0].values===null,"Month-only helper remains unchanged outside the weekly table");
const missingHistory=reportFns.deskReportWeekRows({reportDaily:fullWeekSummary.reportDaily},"2026-12-28","2027-01-01",true);
check(missingHistory.slice(0,4).every(r=>!r.available&&r.values===null)&&missingHistory[4].values.net===400&&js.includes("PREVIOUS MONTH DATA NOT YET VERIFIED · TOTAL PENDING")&&js.includes("summary&&!historyPending?deskReportTotals"),"Missing prior history shows unavailable totals instead of false weekly total");
check(reportFns.deskReportWeekRows({reportDaily:[{date:"2027-02-01",bankAmount:100}],comparisonHistory:{from:"2027-01-18",before:"2027-02-01",daily:[{date:"2027-01-31",bankAmount:9000}]}},"2027-02-01","2027-02-02",true)[0].values.net===100,"Ordinary current-month week ignores unrelated previous-month totals");
check(reportFns.deskReportVerifiedMonth({scope:deskScope},deskDate,reportSummary)===reportSummary&&!reportFns.deskReportVerifiedMonth({scope:"other"},deskDate,reportSummary)&&!reportFns.deskReportVerifiedMonth({scope:deskScope},deskDate,verifiedDesk),"Report requires same-scope verified aggregate");
check(rawHtml.includes('class="nav-label">Records')&&rawHtml.includes('id="deskWeeklyButton"')&&rawHtml.includes('id="deskBglButton"')&&!rawHtml.includes('data-desk-report=')&&!js.includes('deskReportMode==="monthly"')&&!js.includes('deskReportMode==="daily"')&&js.includes("const reportDaily=deskReportDailyRows"),"Report navigation and current-month aggregate wiring");


check(["2026-12-06","2026-12-12","2026-12-13","2026-12-20","2026-12-26","2026-12-27","2027-01-03","2027-01-09","2027-01-23"].every(reportFns.staffIsScheduledHoliday),"Sunday/second/fourth Saturday holiday mapping");
check(["2026-12-05","2026-12-19","2027-01-02","2027-01-16","2027-01-30","2026-12-30"].every(x=>!reportFns.staffIsScheduledHoliday(x)),"First/third/fifth Saturdays and weekdays are working days");
const holidayData=reportFns.deskReportDailyRows([{dateKey:"2026-12-26",type:"bank",amount:100} ],()=>250,"2026-12","2026-12-30");
const holidayWeek=reportFns.deskReportWeekRows({reportDaily:holidayData},"2026-12-21","2026-12-30");
check(holidayWeek[5].holiday&&holidayWeek[5].hasActivity&&holidayWeek[5].values.bankAmount===100&&holidayWeek[6].holiday&&!holidayWeek[6].hasActivity&&reportFns.deskReportTotals(holidayData).net===100,"Holiday real activity must remain in weekly and monthly totals");
check(js.includes("visibleRows=rows.filter(row=>!row.holiday)")&&js.includes("deskReportTotals(visibleRows.filter(row=>row.available)")&&!js.includes("MONTHLY DAY STATUS")&&!js.includes("data-report-calendar")&&!layoutCss.includes(".desk-month-calendar"),"Weekly Mon–Fri/Sat excludes holidays, monthly retains all entries");
check(reportFns.deskReportWeekRows(reportSummary,"2026-12-21","2026-12-30").filter(r=>!r.holiday).length===5&&reportFns.deskReportWeekRows(reportSummary,"2026-12-28","2026-12-30").filter(r=>!r.holiday).length===6,"Weekly schedules Monday–Friday on fourth Saturday and Monday–Saturday otherwise");


const cmpFns=vm.runInNewContext(["staffIsScheduledHoliday","deskReportDailyRows","deskReportTotals","deskReportWeekRows","deskAssociateWorkDaily","deskComparisonRangeStart","deskPriorComparisonHistory","deskComparisonRows","deskComparisonHighlights","deskComparisonModel","deskCumulativePoints","deskChartRange","dateKeyForDate"].map(extract).join("\n")+"\n({deskAssociateWorkDaily,deskComparisonRangeStart,deskPriorComparisonHistory,deskComparisonRows,deskComparisonModel,deskCumulativePoints,deskChartRange});",{recordDateKey:r=>r.dateKey||"",normalizeKey:n=>String(n||"").trim().toLowerCase(),isLegacyAssociateEntry:r=>r.dateKey<"2026-12-21"});
const cmpEntries=[{type:"agent",dateKey:"2026-12-28",agentName:"TOP",status:"Executed"},{type:"agent",dateKey:"2026-12-28",agentName:"TOP",status:"Rejected"},{type:"agent",dateKey:"2026-12-28",agentName:"TEST",status:"Executed",testOnly:true},{type:"agent",dateKey:"2026-12-29",agentName:"TOP",status:"Executed"},{type:"agent",dateKey:"2026-12-29",agentName:"OTHER",status:"Executed"}];
const workRows=cmpFns.deskAssociateWorkDaily(cmpEntries,{},()=>250,"2026-12","2026-12-30");
check(workRows.length===3&&workRows.filter(r=>r.key==="top").reduce((n,r)=>n+r.amount,0)===500,"Top associate excludes rejected/test rows and aggregates across days");
const summaryCmp={reportDaily:[{date:"2026-12-21",executed:4,assocAmount:1000,expenses:100},{date:"2026-12-22",executed:6,assocAmount:1500},{date:"2026-12-28",executed:8,assocAmount:2000},{date:"2026-12-29",executed:2,assocAmount:500,expenses:1000}],reportAssociateWorkDaily:[...workRows,{date:"2026-12-21",key:"a",name:"A",amount:1000},{date:"2026-12-22",key:"a",name:"A",amount:1500}]};
const cmp=cmpFns.deskComparisonModel(summaryCmp,"2026-12-28","2026-12-30");
check(cmp.nowHighlights.avgExe===5&&cmp.nowHighlights.avgNet===750&&cmp.nowHighlights.top.name==="TOP"&&cmp.prevHighlights.avgExe===5&&cmp.prevHighlights.avgNet===1200,"Comparable elapsed-week averages, best/top work and real net");
const points=cmpFns.deskCumulativePoints(cmp.now,"2026-12-30");
check(points.length===3&&points[0].value===0&&points[1].value===2000&&points[2].value===1500,"Cumulative net starts at zero, includes loss, skips unfinished day");
const range=cmpFns.deskChartRange([[{value:-4000},{value:15500}]]);
check(range.min===-5000&&range.max===20000&&range.ticks.join(",")==="-5000,0,5000,10000,15000,20000","Chart includes negative net and evenly distributed adaptive ticks");
const historyRaw={from:"2026-12-21",before:"2027-01-01",daily:[{date:"2026-12-21",executed:5,expenses:100},{date:"2026-12-28",executed:2,bankAmount:100}],work:[{date:"2026-12-21",name:"PAST",executed:5},{date:"2026-12-28",name:"TOP",executed:2}]};
const hist=cmpFns.deskPriorComparisonHistory(historyRaw,"2027-01-01",{},()=>250);
check(hist&&hist.daily[0].assocAmount===1250&&hist.work[1].amount===500&&cmpFns.deskComparisonRangeStart("2027-01-01")==="2026-12-21","Prior month compact totals and top work calculated at current associate rates");
const rollover=cmpFns.deskComparisonModel({reportDaily:[],reportAssociateWorkDaily:[],comparisonHistory:hist},"2026-12-28","2027-01-01");
check(rollover.nowHighlights.top.name==="TOP"&&rollover.prevHighlights.top.name==="PAST"&&cmpFns.deskCumulativePoints(rollover.now,"2027-01-01").at(-1).value===600,"January rollover preserves December current/previous-week data");
check(!cmpFns.deskCumulativePoints(cmpFns.deskComparisonRows({reportDaily:[]},"2026-12-28","2027-01-01"),"2027-01-01").length,"Missing prior-month history must not fabricate a zero cumulative line");
check(!js.includes("function deskWeeklyAccountsTable")&&!layoutCss.includes(".desk-week-account-panel")&&js.includes("deskWeeklyHighlights(summary,deskReportWeek,today)")&&layoutCss.includes(".desk-comparison-chart svg"),"Old Associate Accounts removed, new Highlights and chart present");
check(js.includes('async function ensureDeskComparisonHistory()')&&!extract("loadCloudPages").includes("staffWeeklyHistory")&&js.includes('if(mode==="weekly")return ensureDeskComparisonHistory()'),"History read must be lazy and never block login or entry sync");
const histSource=backend.slice(backend.indexOf('if(action==="staffWeeklyHistory")'),backend.indexOf('if(action==="staffRecentPriorEntries")'));
check(histSource.includes('sameBranch(v,user,staffRows)')&&histSource.includes('.gte("payload_json->>dateKey",from).lt("payload_json->>dateKey",currentMonthStart)')&&histSource.includes('if(admin||user.role!=="STAFF")')&&histSource.includes("daily:[...days.values()],work:[...work.values()]"),"Prior comparison endpoint is scoped, read only and aggregate only");
// Execute the real read-only historical handler against mixed-scope fixtures.
{
const sample=[{record_id:"a",bank_name:"UBI",branch_name:"SURI",payload_json:{dateKey:"2026-12-21",type:"agent",status:"Executed",agentName:"PAST",customerName:"PRIVATE CUSTOMER"}},{record_id:"b",bank_name:"UBI",branch_name:"BAZAR",payload_json:{dateKey:"2026-12-21",type:"agent",status:"Executed",agentName:"OTHER BRANCH"}},{record_id:"c",bank_name:"UBI",branch_name:"SURI",payload_json:{dateKey:"2026-12-21",type:"bgl",bglAmount:1000,bglDeposit:500,slipName:"PRIVATE SLIP"}},{record_id:"d",bank_name:"UBI",branch_name:"SURI",payload_json:{dateKey:"2026-12-21",type:"agent",status:"Rejected",agentName:"PAST"}},{record_id:"e",bank_name:"UBI",branch_name:"SURI",payload_json:{dateKey:"2026-12-21",type:"agent",status:"Executed",agentName:"TEST",testOnly:true}},{record_id:"f",bank_name:"UBI",branch_name:"SURI",payload_json:{dateKey:"2027-01-01",type:"bank",amount:10000}}];
const ops=[],q={};
for(const n of ["select","eq","gte","lt","order","limit","ilike","gt"])q[n]=(...args)=>{ops.push([n,...args]);return q;};
q.then=resolve=>resolve({data:sample,error:null});
const ctx={action:"staffWeeklyHistory",admin:false,user:{role:"STAFF",bankName:"UBI",branchName:"SURI"},currentMonthStart:"2027-01-01",getStaffRows:async()=>[],db:{from:()=>q},norm:v=>String(v||"").trim().toLowerCase(),sameBranch:(v,u)=>v.bankName===u.bankName&&v.branchName===u.branchName,json:(result,status=200)=>({result,status})};
const handler=vm.runInNewContext("(async()=>{"+histSource.replaceAll("new Map<string,any>()","new Map()")+"})",ctx);
const result=await handler();
check(result.status===200&&result.result.from==="2026-12-21"&&result.result.daily.length===1&&result.result.daily[0].executed===1&&result.result.daily[0].rejected===1&&result.result.daily[0].bglDeposit===500&&result.result.work.length===1&&result.result.work[0].name==="PAST","Historical aggregate respects scope, cutoff, rejected/test rows and BGL");
check(!/PRIVATE|OTHER BRANCH|customerName|slipName|record_id/.test(JSON.stringify(result.result))&&ops.every(op=>!["insert","update","delete"].includes(op[0])),"Historical endpoint must not return raw private records or write data");
ctx.admin=true;check((await handler()).status===403,"Prior history must not accept admin or unscoped calls");
}
console.log("V2.2.88 Staff static and isolated behavior checks passed (" + verified + " assertions).");


check(!rawHtml.includes("deskMonthMetrics")&&!rawHtml.includes("MONTHLY SUMMARY")&&!js.includes("function deskReportMonthCounts")&&!layoutCss.includes(".desk-monthly-ledger"),"Retired staff monthly report must be removed, not hidden");

// Opening uses the same manual forced read, but does not require a tap.
// Repeated focus events within five seconds of a verified read are coalesced.
{
 let openCalls=0,hiddenDesk=false;const btn={};
 const openEnv={document:{getElementById:()=>({classList:{contains:()=>hiddenDesk}})},getCurrentStaff:()=>({id:"fixture",scope:"SURI"}),snapshotScope:p=>p.scope,todayDateKey:()=>"2026-12-30",staffLastVerifiedCheck:null,deskRefreshButton:btn,refreshDeskManually:async(button,automatic)=>{check(button===btn&&automatic===true,"Opening must use actual refresh button operation");openCalls++;return "updated";}};
 const open=vm.runInNewContext(extract("refreshDeskOnOpen")+"\nrefreshDeskOnOpen;",openEnv);
 check(await open()==="updated"&&openCalls===1,"Authenticated Desk opening did not auto refresh");
 openEnv.staffLastVerifiedCheck={scope:"SURI",day:"2026-12-30",at:Date.now()};
 check(await open()==="updated"&&openCalls===1,"Frequent focus duplicated a verified read");
 openEnv.staffLastVerifiedCheck=null;hiddenDesk=true;
 check(await open()==="unavailable"&&openCalls===1,"Hidden Desk refresh should not run");
}

// Cross-month prior-day table is read-only, lazy, scoped and stripped of private payload fields.
{
const source=backend.slice(backend.indexOf('if(action==="staffRecentPriorEntries")'),backend.indexOf('if(action==="me")')).replace('rows:any[]=[]','rows=[]').replace('(value:unknown)','(value)');
const base={id:"a",type:"bgl",dateKey:"2026-12-31",staffName:"RIPON",bankName:"UBI",branchName:"SURI",staffId:"fixture-owner",bglAmount:900,bglDeposit:1700,slipName:"private.jpg",imageData:"PRIVATE_BINARY",staffMobileNumber:"PRIVATE_MOBILE"};
const records=[{record_id:"a",payload_json:base},{record_id:"b",payload_json:{...base,id:"b",dateKey:"2026-12-30",type:"agent",customerName:"SAMPLE CUSTOMER",agentName:"TARA",status:"Rejected",workDetails:["BIO"]}},{record_id:"c",payload_json:{...base,id:"c",dateKey:"2026-12-29"}},{record_id:"d",payload_json:{...base,id:"d",branchName:"BAZAR"}},{record_id:"e",payload_json:{...base,id:"e",testOnly:true}}];
const ops=[],q={};for(const n of ["select","eq","gte","lt","order","limit","ilike","gt"])q[n]=(...args)=>{ops.push(n);return q;};q.then=resolve=>resolve({data:records,error:null});
const ctx={action:"staffRecentPriorEntries",admin:false,user:{role:"STAFF",bankName:"UBI",branchName:"SURI"},indiaToday:"2027-01-01",currentMonthStart:"2027-01-01",getStaffRows:async()=>[],db:{from:()=>q},norm:v=>String(v||"").trim().toLowerCase(),bankNorm:v=>String(v||"").trim().toLowerCase(),branchNorm:v=>String(v||"").trim().toLowerCase(),sameBranch:(v,u)=>v.bankName===u.bankName&&v.branchName===u.branchName,json:(result,status=200)=>({result,status})};
const fn=vm.runInNewContext("(async()=>{"+source+"})",ctx),result=await fn();
check(result.status===200&&result.result.rows.length===2&&result.result.rows[0].staffName==="RIPON"&&result.result.rows[0].slipName==="ATTACHED"&&result.result.rows[1].customerName==="SAMPLE CUSTOMER"&&result.result.rows[1].status==="Rejected"&&!/PRIVATE|private.jpg|staffMobileNumber|staffId/.test(JSON.stringify(result)),"Prior tail returns only latest two same-branch dates and minimal display fields");
ctx.admin=true;check((await fn()).status===403,"Prior entry rows restricted to staff");
check(ops.every(op=>!["update","insert","delete"].includes(op))&&js.includes('callCloudApi("staffRecentPriorEntries",{})')&&!extract("loadCloudPages").includes("staffRecentPriorEntries"),"Prior entry history never mutates records or blocks login");
}

// Daily Sheet catch-up is India-time and independent of Staff writes; export verifies the actual ID column.
{
const a=backend.indexOf("function dueSheetBackupDay("),b=backend.indexOf("let lastSheetBackupCheck",a);
const due=vm.runInNewContext(backend.slice(a,b)+"\ndueSheetBackupDay;",{Date});
check(due(Date.parse("2026-12-31T17:29:59Z"))==="2026-12-30"&&due(Date.parse("2026-12-31T17:30:00Z"))==="2026-12-31"&&due(Date.parse("2027-01-01T03:00:00Z"))==="2026-12-31","11 PM IST backup day/next-morning catch-up");
check(backend.includes('"/values/"+idRange+"?majorDimension=ROWS"')&&backend.includes("Google Sheet ID verification failed.")&&backend.includes('status:"verified",entries:receipt.exported')&&backend.includes("backgroundNotification(()=>runDailySheetEntryBackup(db))")&&!backend.includes('call(":clear")'),"Sheet backup verified, background isolated and no clear-before-write");
const source=backend.slice(backend.indexOf("async function runDailySheetEntryBackup("),backend.indexOf("async function scheduleSheetEntryBackup("));
let record=null,seq=0,exports=0,backupNow=Date.parse("2026-12-31T17:35:00Z"),failFirst=true;
const mockDb={from(){return{select(){return {eq(){return {maybeSingle:async()=>({data:record?structuredClone(record):null})}}}},insert:async v=>{if(record)return {error:{code:"23505"}};record={...v,updated_at:String(++seq)};return {error:null};}}}};
const dbEnv={Date:{now:()=>backupNow},dueSheetBackupDay:due,SHEET_ENTRY_BACKUP_START:"2026-12-31",bglTelegramFields:"meta_key,meta_value,updated_at",console:{warn(){}},casBglTelegramJob:async(_db,old,value)=>{if(!record||old.updated_at!==record.updated_at)return null;record={...record,meta_value:structuredClone(value),updated_at:String(++seq)};return structuredClone(record);},exportSheetCollection:async()=>{exports++;if(failFirst)throw Error("Google Sheets request failed: 503");return {verified:true,exported:19,verifiedAt:"2026-12-31T17:51:00Z"};}};
// Preserve the constructor as well as the fixture clock.
dbEnv.Date=class extends Date{static now(){return backupNow;}};
const daily=vm.runInNewContext(source.replace("db:any","db").replace("(error as any)","error")+"\nrunDailySheetEntryBackup;",dbEnv);
await daily(mockDb,backupNow);check(record.meta_value.status==="pending"&&exports===1&&record.meta_value.lastError==="HTTP 503","Failed backup stays pending with actual error");
await daily(mockDb,backupNow);check(exports===1,"Daily Sheet backoff not respected");
backupNow+=15*60000;failFirst=false;await Promise.all([daily(mockDb,backupNow),daily(mockDb,backupNow)]);
check(exports===2&&record.meta_value.status==="verified"&&record.meta_value.entries===19,"Concurrent daily backup must write only once and record verified receipt");
await daily(mockDb,backupNow);check(exports===2,"Verified daily backup duplicated");

}

// Queue scope matches the server, and a missing cloud acknowledgement schedules repair.
{
const scopeMatch=vm.runInNewContext(extract("bglUploadScopeMatches")+"\nbglUploadScopeMatches;",{normalizeKey:v=>String(v||"").trim().toLowerCase().replace(/\s+/g," ")});
const p={bankName:"Union Bank of India",branchName:"SURI"};
check(scopeMatch({bankName:"UBI",branchName:"SURI BRANCH"},p)&&!scopeMatch({bankName:"UBI",branchName:"BAZAR"},p)&&!scopeMatch({bankName:"Union Bank",branchName:"SURI"},p),"BGL upload bank alias, strict bank and branch scope");
check(extract("processBglUploadQueue").includes("queueCloudAutoSync(300)")&&extract("queueStaffBackgroundRetry").includes("bglUploadScopeMatches"),"Foreground/background BGL retry and common scope guard");
}

// Latest work dates, all types, staff attribution, strict bank/branch, no mutation.
{
const recent=vm.runInNewContext(["recordDateKey","entryRecentScope","entryRecentMoment","entryRecentRows"].map(extract).join("\n")+"\nentryRecentRows;",{normalizeKey:x=>String(x||"").trim().toLowerCase().replace(/\s+/g," "),formatMoney:x=>"₹"+Number(x).toLocaleString("en-IN")});
const profile={id:"fixture",role:"STAFF",bankName:"UNION BANK OF INDIA",branchName:"SURI"};
const types=["agent","bank","bgl","expense","agent","bank","bgl","expense","agent"];
const rows=types.map((type,i)=>({id:"id_"+(1798644600000+i*1000)+"_x",type,bankName:"UBI",branchName:"SURI",dateKey:"2026-12-30",timestamp:"2026-12-30T12:00:00+05:30",customerName:"CUSTOMER",agentName:"ASSOC",workDetails:["BIO"],status:i===4?"Rejected":"Executed",staffName:i%2?"RIPON":"REZWAN",staffId:"other-staff",amount:125,bglAmount:1950,bglDeposit:3000,slipName:"fixture.jpg",welfare:100,total:100}));
const source=[...rows,{...rows[8],id:"id_1798644999999_x",branchName:"BAZAR"},{...rows[8],id:"id_1798644999998_x",bankName:"OTHER BANK"},{...rows[8],id:"id_1798644999997_x",testOnly:true},{...rows[8],id:"id_1798644999996_x",branchName:""}];
const before=JSON.stringify(source),latest=recent(source,profile,"2026-12-30");
check(latest.length===9&&latest[0].id===rows[8].id&&latest[1].id===rows[7].id&&latest[1].type==="EXP"&&latest.some(r=>r.type==="BGL"&&r.work==="₹1,950 / ₹3,000")&&latest[0].staffName==="REZWAN"&&latest[1].staffName==="RIPON"&&new Set(latest.map(r=>r.type)).size===4,"All latest-day mixed entries, newest save time, names and branch scope");
const expectedTones=["executed","bank","bgl","expense","rejected","bank","bgl","expense","executed"];
check(rows.every((r,i)=>latest.find(n=>n.id===r.id)?.tone===expectedTones[i]),"Recent rows must carry the correct Associate status and entry-type color");
check(recent([{...rows[0],status:""},{...rows[1],id:"another",type:"expenses"}],profile,"2026-12-30").some(r=>r.tone==="neutral"),"Unknown Associate status must not be fabricated as executed");
check(recent([{...rows[0],status:"REJECTED",dateKey:"2026-12-31"}],profile,"2027-01-01")[0].tone==="rejected","Prior-month Associate status must retain rejected color");
const older=rows.map((r,i)=>({...r,id:"older_"+i,dateKey:"2026-12-29",timestamp:"2026-12-29T12:00:00+05:30"})),oldest={...older[0],id:"oldest",dateKey:"2026-12-28"};
const sparse=recent([rows[0],rows[1],...older,oldest],profile,"2026-12-30");
check(sparse.length===11&&sparse.slice(0,2).every(r=>r.day==="2026-12-30")&&sparse.slice(2).every(r=>r.day==="2026-12-29"),"Few latest-day entries must include complete preceding day, not truncate or pull older days");
check(recent([...rows,...older],profile,"2026-12-30").length===9,"Sufficient latest-day entries must not mix earlier days");
check(recent([{...rows[0],staffName:"",staffId:"other"}],{...profile,name:"CURRENT"},"2026-12-30")[0].staffName==="—","Never misattribute another staff's entry to current staff");
check(JSON.stringify(source)===before&&recent(source,null,"2026-12-30").length===0&&recent(source,{...profile,branchName:"OTHER"},"2026-12-30").length===0,"Recent display must not mutate records or reveal another scope");
}

// Retired View/Profile and hidden entry/search widgets are deleted, not merely hidden.
for(const id of ["tabView","tabProfile","staffRecordsNavProxy","staffReportSearchInput","staffReportSearchResults","staffLastDayEditList","whatsappContactLink"]){check(!rawHtml.includes('id="'+id+'"')&&!rawStaff.includes('id="'+id+'"'),"Retired markup remains: "+id);}
for(const name of ["renderViewTab","renderTotalView","renderAgentWiseView","renderCrystalRecord","renderEntryCardHTML","deleteEntryRecord","downloadBglSlip","switchViewSubtab"])check(!js.includes("function "+name+"("),"Retired View code remains: "+name);
check(js.includes("window.asEditEntryRecord = (entryId) => editEntryRecord(entryId)")&&js.includes("window.shareQuickAssociateReport")&&reportUiJs.includes("openAssociateDetails")&&reportUiJs.includes("window.asEditEntryRecord?.(e.id)")&&reportUiJs.includes("window.shareQuickAssociateReport(item.name, date)"),"Active Records search-free detail/edit/share path lost");
check(!/\.desk-meta-chips|#tabView\b|#staffRecordsNavProxy\b/.test(layoutCss)&&!reportUiJs.includes("renderSearchRows"),"Retired hidden styles or search renderer remain");

// Pulse runs only for foreground logged-in Staff; does not depend on form state.
{const src=read("www/script.js");const code=src.slice(src.indexOf("function staffPresencePulseAllowed("),src.indexOf("  function pulseStaffPresence("));const allowed=new Function(code+";return staffPresencePulseAllowed")();const input={mode:"staff",hidden:false,online:true,role:"STAFF",token:"fixture",now:100000,last:0,inFlight:null};check(allowed(input),"foreground Staff presence pulse blocked");for(const x of [{hidden:true},{online:false},{mode:"admin"},{role:"ADMIN"},{token:""},{inFlight:true},{last:99999}])check(!allowed({...input,...x}),"invalid presence pulse accepted");}
