import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { prepareStaffSync, commitStaffSync, StaffSyncError, backgroundNotification } from "./staff-sync.mjs";
import { SecurityActionError, readStaffEntryLock, enforceEntryLocks, listStaffEntryLocks, listValidSessions, forceStaffLogout, setStaffEntryLock } from "./admin-security.mjs";
import { failedLoginDetails, loginDeviceDetails } from "./login-model.mjs";
import { BGL_UPLOAD_START, BglUploadError, identifyBglMime, makeBglDrive, readStaffBglRaw, readStaffBglJson, uploadStaffBgl, validateBglRow } from "./bgl-drive.mjs";
import { deliverVerifiedBglSlip, waitForBglSlip } from "./bgl-telegram.mjs";
import { BGL_TELEGRAM_PREFIX, BGL_TELEGRAM_RECOVERY_START, newDeliveryJob, processBglDelivery, confirmNewBglDelivery, matchVerifiedReceipt, verifiedJobOwnerMatches } from "./bgl-telegram-outbox.mjs";
import { NoticeError, noticeScopes, readNotices, publishNotice, archiveNotice } from "./notice-board.mjs";
import { probeStaffDatabase, verifyStaffConnections, verifyTelegramChat } from "./staff-health.mjs";
import { HEALTH_KEY, HEALTH_START, HEALTH_INTERVAL, verifyMonitorToken, cleanHealthLabel, healthObservation, mergeHealth, healthView, pendingNotices, alertText, sheetHealthDays, sheetHealthObservation, claimHourlyHealth, hourlyHealthText, staffPresenceAdvance, staffPresenceClassify, staffOnlineText } from "./system-health.mjs";

const COLLECTIONS = ["staff","entries","agents","payments","salaryPayments","attendance","investments","weeklyFundEvents","weeklyClosings","dailyClosings"];
const ADMIN_ONLY = new Set(["salaryPayments","attendance","investments","weeklyFundEvents","weeklyClosings","dailyClosings"]);
const MAX_BATCH = 2500;
const SESSION_HOURS = 12;
const authSecret = () => { const value=Deno.env.get("AUTH_LOOKUP_SECRET")||""; if(value.length<32) throw new Error("AUTH_LOOKUP_SECRET must contain at least 32 characters."); return value; };

const json = (data: unknown, status = 200) => new Response(JSON.stringify(data), {
  status, headers: { "Content-Type":"application/json; charset=utf-8", "Cache-Control":"no-store", "Access-Control-Allow-Origin":"*", "Access-Control-Allow-Headers":"authorization, apikey, content-type, x-bgl-upload, x-bgl-entry-id, x-bgl-file-name", "Access-Control-Allow-Methods":"POST, OPTIONS" }
});
const norm = (v: unknown) => String(v ?? "").trim().replace(/\s+/g," ").toLowerCase();
const mobile = (v: unknown) => String(v ?? "").replace(/\D/g,"").slice(-10);
const bankNorm = (v: unknown) => norm(v).replace(/[^a-z0-9]+/g,"").replace(/^the/,"");
const bankMatches = (a: unknown,b: unknown) => {
  const left=bankNorm(a), right=bankNorm(b);
  return !!left && !!right && (left===right || left.startsWith(right) || right.startsWith(left));
};
const branchNorm = (v: unknown) => norm(v).replace(/[._-]+/g," ").replace(/\s+branch$/i,"").replace(/\s+/g," ").trim();
const enc = new TextEncoder();
const b64 = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes));
const fromB64 = (s: string) => Uint8Array.from(atob(s), c=>c.charCodeAt(0));
const hex = (b: ArrayBuffer) => [...new Uint8Array(b)].map(x=>x.toString(16).padStart(2,"0")).join("");
async function sha(value:string){return hex(await crypto.subtle.digest("SHA-256",enc.encode(value)));}
async function hmac(secret:string,value:string){
  const key=await crypto.subtle.importKey("raw",enc.encode(secret),{name:"HMAC",hash:"SHA-256"},false,["sign"]);
  return hex(await crypto.subtle.sign("HMAC",key,enc.encode(value)));
}
async function pinHash(pin:string,salt:string,iterations:number){
  const key=await crypto.subtle.importKey("raw",enc.encode(pin),"PBKDF2",false,["deriveBits"]);
  return b64(new Uint8Array(await crypto.subtle.deriveBits({name:"PBKDF2",salt:fromB64(salt),iterations,hash:"SHA-256"},key,256)));
}
function safeProfile(p:any){const x={...(p||{})};for(const k of ["pin","password","passcode","pinHash","passwordHash"])delete x[k];return x;}
function sameBranch(record:any,user:any,staff:any[]){
  let bank=record.bankName||record.bank||"", branch=record.branchName||record.branch||"";
  if(!bank||!branch){
    const owner=staff.find(m=>String(m.id||"").toLowerCase()===String(record.staffId||"").toLowerCase() ||
      mobile(m.mobileNumber||m.id)===mobile(record.staffMobileNumber||record.staffId) ||
      (!!record.staffName&&norm(m.name)===norm(record.staffName)));
    if(owner){bank=bank||owner.bankName||owner.bank||"";branch=branch||owner.branchName||owner.branch||"";}
  }
  const userOwner=staff.find(m=>String(m.id||"").toLowerCase()===String(user.id||"").toLowerCase() ||
    mobile(m.mobileNumber||m.id)===mobile(user.mobileNumber||user.id) ||
    (!!user.name&&norm(m.name)===norm(user.name)));
  const userBank=user.bankName||user.bank||userOwner?.bankName||userOwner?.bank||"";
  const userBranch=user.branchName||user.branch||userOwner?.branchName||userOwner?.branch||"";
  return !!norm(userBank)&&!!norm(userBranch)&&bankMatches(bank,userBank)&&branchNorm(branch)===branchNorm(userBranch);
}
function belongs(record:any,user:any){
  return String(record.staffId||"")===String(user.id||"") ||
    mobile(record.staffMobileNumber||"")===mobile(user.mobileNumber||"") ||
    (!!record.staffName && !!user.name && norm(record.staffName)===norm(user.name));
}
function recordId(r:any){return String(r?.id||"").trim();}
function rowsFor(data:any,name:string){
  if(name==="agents")return Object.keys(data.agents||{}).map(k=>({id:k,...(data.agents[k]||{})}));
  return Array.isArray(data[name])?data[name]:[];
}

const SHEET_TABS:Record<string,string>={entries:"MASTER ENTRIES",agents:"ASSOCIATES",payments:"PAYMENTS",staff:"STAFF",salaryPayments:"SALARY",attendance:"ATTENDANCE",investments:"INVESTMENTS",weeklyFundEvents:"WEEKLY FUND",weeklyClosings:"WEEKLY CLOSING",dailyClosings:"DAILY CLOSING"};
const SHEET_FIELDS=["dateKey","date","timestamp","type","status","customerName","workDetail","workDetails","agentName","associateName","agentKey","name","rate","staffId","staffName","bankName","branchName","amount","bglAmount","bglDeposit","waivedAmount","paymentMode","category","note","remarks","role","workedDays","earnedAmount","kind","openingBalance","closingBalance","weekStart","weekEnd","slipUrl"];
const TELEGRAM_DEPLOY_VERSION="2026-12-24-telegram-v2";
async function telegramNotify(text:string){
 const bot=String(Deno.env.get("TELEGRAM_BOT_TOKEN")||"").trim(),chat=String(Deno.env.get("TELEGRAM_CHAT_ID")||"").trim();
 if(!bot||!chat){console.warn("Telegram notification credentials missing");return false;}
 try{const r=await fetch("https://api.telegram.org/bot"+bot+"/sendMessage",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({chat_id:chat,text,disable_web_page_preview:true,...(text.includes("<pre>")?{parse_mode:"HTML"}:{})}),signal:AbortSignal.timeout(10000)});if(!r.ok){console.warn("Telegram sendMessage failed",r.status);return false;}const result=await r.json();return result?.ok===true&&Boolean(result.result?.message_id);}catch{console.warn("Telegram sendMessage request failed");return false;}
}
async function telegramSendPhoto(dataUrl:string,caption:string){
 const bot=String(Deno.env.get("TELEGRAM_BOT_TOKEN")||"").trim(),chat=String(Deno.env.get("TELEGRAM_CHAT_ID")||"").trim();
 if(!bot||!chat||!/^data:image\/[^;]+;base64,/i.test(dataUrl))return false;
 try{const m=dataUrl.match(/^data:(image\/[^;]+);base64,(.+)$/i);if(!m)return false;const bytes=fromB64(m[2]);const form=new FormData();form.append("chat_id",chat);form.append("caption",caption);form.append("photo",new Blob([bytes],{type:m[1]}),"BGL_Slip");const r=await fetch("https://api.telegram.org/bot"+bot+"/sendPhoto",{method:"POST",body:form,signal:AbortSignal.timeout(30000)});return r.ok;}catch{return false;}
}
function entryNotificationText(value:any,user:any,verifiedSlip=false){
  const kind=String(value.type||"").toLowerCase(),title=kind==="agent"?"Associate":kind==="bank"?"Bank":kind==="bgl"?"BGL":kind==="expense"||kind==="expenses"?"Expenses":kind;
  const msg=(kind==="agent"?"🆕 A.S. INFOTECH\nNEW ENTRY\nType: Associate\n":kind==="bank"?"🆕 A.S. INFOTECH\nNEW ENTRY\nType: Bank\n":kind==="bgl"?(verifiedSlip?"🧾 A.S. INFOTECH\nBGL SLIP UPLOADED\n":"🧾 A.S. INFOTECH\nBGL ENTRY SAVED\n"):"💰 A.S. INFOTECH\nEXPENSE ENTRY\n")+("Date: "+(value.dateKey||"—")+"\nCustomer: "+(value.customerName||"—")+"\nWork: "+(value.workDetail||value.workDetails||"—")+"\n")+(kind==="agent"?"Associate: "+(value.agentName||"—")+"\nStatus: "+(value.status||"—")+"\n":kind==="bgl"?"BGL Amount: ₹"+(value.bglAmount||0)+"\nDeposit: ₹"+(value.bglDeposit||0)+"\n":kind==="bank"?"Amount: ₹"+(value.amount||0)+"\n":"Category: "+(value.category||value.expenseCategory||"—")+"\nAmount: ₹"+(value.amount||value.total||0)+"\n")+"Bank: "+(value.bankName||user.bankName||"")+"\nBranch: "+(value.branchName||user.branchName||"")+"\nStaff: "+(value.staffName||user.name||"");

  return msg;
}
async function sendEntryNotification(value:any,user:any){
  const kind=String(value.type||"").toLowerCase();
  const photo=kind==="bgl"?String(value.slipData||value.slipImage||value.slipBase64||""):"";
  const msg=entryNotificationText(value,user,Boolean(photo));
  const sent=photo?await telegramSendPhoto(photo,msg.slice(0,1024)):false;
  return sent||await telegramNotify(entryNotificationText(value,user));
}

// The outbox is separate from Staff sync; only IDs, state and timestamps
// are stored. The photo remains in the existing private Drive folder.
const bglDriveRoot="1oJZgxbY3buDXelbA2FlMMQHzcN50uFgI";
const bglEnv=(name:string)=>Deno.env.get(name)||"";
const bglTelegramFields="meta_key,meta_value,updated_at";
let staffConnectionCache:{at:number,promise:Promise<any>}|null=null;
async function readBglTelegramJob(db:any,key:string){
 const {data,error}=await db.from("app_meta").select(bglTelegramFields).eq("meta_key",key).maybeSingle();
 if(error)throw error;return data;
}
async function casBglTelegramJob(db:any,row:any,value:any){
 const {data,error}=await db.from("app_meta").update({meta_value:value,updated_at:new Date().toISOString()})
  .eq("meta_key",row.meta_key).eq("updated_at",row.updated_at).eq("meta_value->>status",row.meta_value.status).select(bglTelegramFields).maybeSingle();
 if(error)throw error;return data;
}
async function ensureBglTelegramJob(db:any,recordId:string,fileId:string,receipt:any=null){
 const key=BGL_TELEGRAM_PREFIX+await sha(recordId);
 let row=await readBglTelegramJob(db,key);
 if(!row){
  const pending:any=newDeliveryJob(recordId,fileId);
  if(receipt){
   const verified=matchVerifiedReceipt(pending,receipt);
   pending.verifiedOwner=verified.owner;pending.verifiedRecordOwner=verified.recordOwner;
  }
  const {error}=await db.from("app_meta").insert({meta_key:key,meta_value:pending,updated_at:new Date().toISOString()});
  if(error&&error.code!=="23505")throw error;
  row=await readBglTelegramJob(db,key);
 }else if(row.meta_value?.recordId===recordId&&row.meta_value?.fileId===fileId&&row.meta_value?.status==="rejected"&&row.meta_value?.attempts===undefined){
  // Recover known-rejected claims from the previous backend only. An unknown
  // or claimed send may have been delivered, so it cannot be resent blindly.
  const recovered=await casBglTelegramJob(db,row,{...newDeliveryJob(recordId,fileId),attempts:1,lastOutcome:"legacy_rejection"});
  if(recovered)row=recovered;
 }
 return row?.meta_value?.fileId===fileId&&row?.meta_value?.recordId===recordId?row:null;
}
async function readBglSlipForTelegram(db:any,job:any,sourceFile:any){
 const {data:row,error}=await db.from("app_records").select("record_id,staff_id,bank_name,branch_name,record_type,payload_json,created_at")
  .eq("collection","entries").eq("record_id",job.recordId).maybeSingle();
 if(error)throw error;
 const value=row?.payload_json||{},hash=String(value.bglPhotoHash||"");
 if(!row||String(value.type||row.record_type).toLowerCase()!=="bgl"||value.bglPhotoFileId!==job.fileId||!hash||!row.staff_id)throw Error("BGL receipt unavailable");
 const reserveKey="bgl.drive.file."+await sha(String(job.recordId));
 const {data:reservation,error:reserveError}=await db.from("app_meta").select("meta_value").eq("meta_key",reserveKey).maybeSingle();
 if(reserveError)throw reserveError;
 const reserved=reservation?.meta_value;
 if(reserved?.id!==job.fileId||reserved?.recordId!==job.recordId||reserved?.hash!==hash||!verifiedJobOwnerMatches(job,String(row.staff_id),reserved?.owner)||!reserved?.folder)throw Error("BGL reservation not verified");
 let bytes:Uint8Array,mime:string,name:string;
 if(sourceFile){
  bytes=new Uint8Array(await sourceFile.arrayBuffer());
  if(hex(await crypto.subtle.digest("SHA-256",bytes))!==hash)throw Error("BGL source photo changed");
  [mime]=identifyBglMime(bytes);name=String(value.slipName||sourceFile.name||"BGL-slip");
 }else{
  const drive=makeBglDrive({env:bglEnv,rootId:bglDriveRoot});
  await drive.token();
  const downloaded=await drive.download({fileId:job.fileId,folderId:reserved.folder,hash});
  bytes=downloaded.bytes;mime=downloaded.mime;name=String(value.slipName||downloaded.name||"BGL-slip");
 }
 return {bytes,mime,name,caption:entryNotificationText(value,{name:value.staffName,bankName:row.bank_name,branchName:row.branch_name},true)};
}
async function runBglTelegramJob(db:any,row:any,receipt:any=null){
 if(!row)return "no_job";
 const result=await processBglDelivery({row,cas:(old:any,next:any)=>casBglTelegramJob(db,old,next),loadSlip:async(job:any)=>{
  if(!receipt)return await readBglSlipForTelegram(db,job,null);
  const verified=matchVerifiedReceipt(job,receipt);
  return {bytes:verified.bytes,mime:verified.mime,name:verified.name,
   caption:entryNotificationText({...verified.value,staffName:verified.staffName,bankName:verified.bankName,branchName:verified.branchName},verified,true)};
 },deliver:(args:any)=>deliverVerifiedBglSlip({env:bglEnv,...args})});
 if(!["sent","already_claimed","not_due"].includes(result))console.warn("BGL Telegram queue result",{status:result});
 return result;
}
let bglLastDrain=0,bglLastRecovery=0;
async function drainBglTelegramQueue(db:any){
 const now=Date.now();
 // Reconcile a small recent window for receipts saved while a previous
 // worker stopped before creating its claim. Never scan old pre-launch data.
 if(now-bglLastRecovery>=5*60000){
  bglLastRecovery=now;
  try{
   const since=new Date(Math.max(Date.parse(BGL_TELEGRAM_RECOVERY_START),now-48*3600000)).toISOString();
   const {data,error}=await db.from("app_records").select("record_id,payload_json,created_at").eq("collection","entries").eq("record_type","bgl")
    .gte("created_at",since).not("payload_json->>bglPhotoFileId","is",null).order("created_at",{ascending:false}).limit(12);
   if(error)throw error;
   for(const row of data||[]){
    const fileId=String(row.payload_json?.bglPhotoFileId||"");
    if(fileId)await ensureBglTelegramJob(db,String(row.record_id),fileId);
   }
  }catch{console.warn("BGL Telegram receipt reconciliation paused");}
 }
 const {data,error}=await db.from("app_meta").select(bglTelegramFields).like("meta_key",BGL_TELEGRAM_PREFIX+"%")
  .eq("meta_value->>status","pending").lte("meta_value->>nextAt",new Date(now).toISOString()).order("updated_at",{ascending:true}).limit(2);
 if(error)throw error;
 // A slow Drive or Telegram API cannot delay an Entry or status response.
 for(const job of data||[]){try{await runBglTelegramJob(db,job);}catch{console.warn("BGL Telegram queue item paused");}}
}
async function scheduleBglTelegramDrain(db:any){
 if(typeof (globalThis as any).EdgeRuntime?.waitUntil!=="function"||Date.now()-bglLastDrain<30000)return;
 bglLastDrain=Date.now();
 await backgroundNotification(()=>drainBglTelegramQueue(db));
}

async function sheetAccess(checkTimeout=0){
 const id=Deno.env.get("GOOGLE_SHEET_ID")||"";
 if(!id)throw new Error("GOOGLE_SHEET_ID is not configured.");
 const rawAccount=String(Deno.env.get("GOOGLE_SERVICE_ACCOUNT_JSON")||"").trim();
 let account:any={};
 if(rawAccount){try{if(rawAccount.startsWith("{"))account=JSON.parse(rawAccount);else if(rawAccount.startsWith("base64:"))account=JSON.parse(new TextDecoder().decode(fromB64(rawAccount.slice(7))));else account=JSON.parse(new TextDecoder().decode(fromB64(rawAccount)));}catch{account={};}}
 account.client_email=account.client_email||Deno.env.get("GOOGLE_SERVICE_ACCOUNT_CLIENT_EMAIL")||"";
 account.private_key=account.private_key||Deno.env.get("GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY")||"";
 let access="";
 if(account.client_email&&account.private_key){
  const url="https://oauth2.googleapis.com/token",now=Math.floor(Date.now()/1000);
  const base=(v:any)=>b64(enc.encode(JSON.stringify(v))).replace(/=/g,"").replace(/\+/g,"-").replace(/\//g,"_");
  const unsigned=base({alg:"RS256",typ:"JWT"})+"."+base({iss:account.client_email,scope:"https://www.googleapis.com/auth/spreadsheets",aud:url,iat:now,exp:now+3600});
  const key=await crypto.subtle.importKey("pkcs8",fromB64(String(account.private_key).replace(/-----[^-]+-----/g,"").replace(/\s/g,"")),{name:"RSASSA-PKCS1-v1_5",hash:"SHA-256"},false,["sign"]);
  const sig=b64(new Uint8Array(await crypto.subtle.sign("RSASSA-PKCS1-v1_5",key,enc.encode(unsigned)))).replace(/=/g,"").replace(/\+/g,"-").replace(/\//g,"_");
  const token=await fetch(url,{method:"POST",body:new URLSearchParams({grant_type:"urn:ietf:params:oauth:grant-type:jwt-bearer",assertion:unsigned+"."+sig}),signal:AbortSignal.timeout(checkTimeout||30000)});
  if(!token.ok)throw new Error("Google Service Account authentication failed: "+token.status);
  access=(await token.json()).access_token;
 }else{
  const client_id=Deno.env.get("GOOGLE_DRIVE_CLIENT_ID")||"",client_secret=Deno.env.get("GOOGLE_DRIVE_CLIENT_SECRET")||"",refresh_token=Deno.env.get("GOOGLE_DRIVE_REFRESH_TOKEN")||"";
  if(!client_id||!client_secret||!refresh_token)throw new Error("Google OAuth credentials are incomplete.");
  const token=await fetch("https://oauth2.googleapis.com/token",{method:"POST",body:new URLSearchParams({client_id,client_secret,refresh_token,grant_type:"refresh_token"}),signal:AbortSignal.timeout(checkTimeout||30000)});
  if(!token.ok)throw new Error("Google OAuth authentication failed: "+token.status);
  access=(await token.json()).access_token;
 }
 return async(path:string,body?:any)=>{const response=await fetch("https://sheets.googleapis.com/v4/spreadsheets/"+id+path,{method:body?"POST":"GET",headers:{Authorization:"Bearer "+access,"Content-Type":"application/json"},body:body?JSON.stringify(body):undefined,signal:AbortSignal.timeout(checkTimeout||120000)});if(!response.ok)throw new Error("Google Sheets request failed: "+response.status);return await response.json();};
}
async function writeSheetCollection(db:any,collection:string){
 const title=SHEET_TABS[collection];if(!title)throw new Error("Invalid collection.");
 const call=await sheetAccess();const meta=await call("?fields=sheets(properties(sheetId,title,gridProperties))");
 const rows:any[]=[["Record ID",...SHEET_FIELDS]];let last="";
 for(let page=0;page<100;page++){
  let q=db.from("app_records").select("record_id,payload_json").eq("collection",collection).order("record_id").limit(500);
  if(last)q=q.gt("record_id",last);
  const {data,error}=await q;if(error)throw error;
  for(const r of data||[]){const v=r.payload_json||{};rows.push([r.record_id,...SHEET_FIELDS.map(k=>{const x=v[k];return typeof x==="string"?x.slice(0,5000):typeof x==="number"||typeof x==="boolean"?x:"";})]);last=r.record_id;}
  if(!data||data.length<500)break;if(page===99)throw new Error("Export size limit reached.");
 }
 let prop=meta.sheets?.find((x:any)=>x.properties.title===title)?.properties;
 if(!prop){const added=await call(":batchUpdate",{requests:[{addSheet:{properties:{title,gridProperties:{rowCount:Math.max(1000,rows.length),columnCount:SHEET_FIELDS.length+1}}}}]});prop=added.replies[0].addSheet.properties;}
 const requests:any[]=[];
 const count=Math.max(prop.gridProperties.rowCount,rows.length),cols=Math.max(prop.gridProperties.columnCount,SHEET_FIELDS.length+1);
 if(count!==prop.gridProperties.rowCount||cols!==prop.gridProperties.columnCount)requests.push({updateSheetProperties:{properties:{sheetId:prop.sheetId,gridProperties:{rowCount:count,columnCount:cols}},fields:"gridProperties(rowCount,columnCount)"}});
 requests.push({updateCells:{range:{sheetId:prop.sheetId,startRowIndex:0,endRowIndex:count,startColumnIndex:0,endColumnIndex:SHEET_FIELDS.length+1},rows:rows.map(row=>({values:row.map((v:any)=>({userEnteredValue:typeof v==="number"?{numberValue:v}:typeof v==="boolean"?{boolValue:v}:{stringValue:String(v??"")}}))})),fields:"userEnteredValue"}});
 await call(":batchUpdate",{requests});
 // Write success is not proof of delivery: independently re-read the ID column.
 const idRange=encodeURIComponent("'"+title.replaceAll("'","''")+"'!A:A");
 const checked=await call("/values/"+idRange+"?majorDimension=ROWS");
 const expected=rows.map(row=>String(row[0])),actual=(checked.values||[]).map((row:any)=>String(row?.[0]??""));
 if(actual.length!==expected.length||actual.some((id:string,i:number)=>id!==expected[i]))throw Error("Google Sheet ID verification failed.");
 return {collection,title,exported:rows.length-1,verified:true,verifiedAt:new Date().toISOString()};
}


// Manual and automatic MASTER ENTRIES backups must not race or replace a
// newer snapshot with an older one. Use a short durable lease; never clear.
async function exportSheetCollection(db:any,collection:string){
 if(collection!=="entries")return await writeSheetCollection(db,collection);
 const key="sheet.entries.export.lock",now=Date.now();
 const read=async()=>{const {data,error}=await db.from("app_meta").select(bglTelegramFields).eq("meta_key",key).maybeSingle();if(error)throw error;return data;};
 let row=await read();if(!row){const inserted=await db.from("app_meta").insert({meta_key:key,meta_value:{status:"idle",nextAt:""},updated_at:new Date(now).toISOString()});if(inserted.error&&inserted.error.code!=="23505")throw inserted.error;row=await read();}
 if(!row||row.meta_value?.status==="running"&&Date.parse(row.meta_value.nextAt||"")>now)throw Error("Google Sheet backup already running.");
 const claim=await casBglTelegramJob(db,row,{status:"running",nextAt:new Date(now+5*60000).toISOString()});
 if(!claim)throw Error("Google Sheet backup already running.");
 try{return await writeSheetCollection(db,collection);}
 finally{try{await casBglTelegramJob(db,claim,{status:"idle",nextAt:""});}catch{console.warn("Sheet backup lease will expire automatically");}}
}

// Daily entry backup: no Staff request waits for Sheets, and all Staff share
// one durable daily claim. If every app is closed at 23:00, the next ordinary
// authenticated request catches up. A failure stays pending, never "success".
const SHEET_ENTRY_BACKUP_START="2026-12-31";
function dueSheetBackupDay(now=Date.now()){
 const ist=new Date(now+330*60000);
 if(ist.getUTCHours()<23)ist.setUTCDate(ist.getUTCDate()-1);
 return ist.toISOString().slice(0,10);
}
let lastSheetBackupCheck=0;
async function runDailySheetEntryBackup(db:any,now=Date.now()){
 const day=dueSheetBackupDay(now);if(day<SHEET_ENTRY_BACKUP_START)return;
 const key="sheet.entries.daily."+day;
 const read=async()=>{const {data,error}=await db.from("app_meta").select(bglTelegramFields).eq("meta_key",key).maybeSingle();if(error)throw error;return data;};
 let row=await read();
 if(!row){const created=await db.from("app_meta").insert({meta_key:key,meta_value:{status:"pending",day,attempts:0,nextAt:new Date(now).toISOString()},updated_at:new Date(now).toISOString()});if(created.error&&created.error.code!=="23505")throw created.error;row=await read();}
 const job=row?.meta_value;
 if(!job||job.status==="verified"||Date.parse(job.nextAt||"")>now)return;
 if(job.status!=="pending"&&job.status!=="running")return;
 const claimed=await casBglTelegramJob(db,row,{...job,status:"running",attempts:Number(job.attempts||0)+1,nextAt:new Date(now+20*60000).toISOString()});
 if(!claimed)return;
 try{
  const receipt=await exportSheetCollection(db,"entries");
  if(!receipt.verified)throw Error("Google Sheet ID verification failed.");
  await casBglTelegramJob(db,claimed,{...claimed.meta_value,status:"verified",entries:receipt.exported,verifiedAt:receipt.verifiedAt,nextAt:""});
 }catch(error){
  const status=String((error as any)?.message||"").match(/HTTP (\d{3})|failed: (\d{3})/i),reason=status?"HTTP "+(status[1]||status[2]):"BACKUP_OR_VERIFICATION_FAILED";
  await casBglTelegramJob(db,claimed,{...claimed.meta_value,status:"pending",lastError:reason,nextAt:new Date(Date.now()+15*60000).toISOString()});
  console.warn("Daily Sheet Entry backup pending",{reason});
 }
}
async function scheduleSheetEntryBackup(db:any){
 if(typeof (globalThis as any).EdgeRuntime?.waitUntil!=="function"||Date.now()-lastSheetBackupCheck<60000||dueSheetBackupDay()<SHEET_ENTRY_BACKUP_START)return;
 lastSheetBackupCheck=Date.now();await backgroundNotification(()=>runDailySheetEntryBackup(db));
}


const HEALTH_SIGNAL_PREFIX="system.health.signal.";
async function healthRead(db:any,key:string){
 const {data,error}=await db.from("app_meta").select(bglTelegramFields).eq("meta_key",key).maybeSingle();
 if(error)throw error;return data;
}
async function healthSignal(db:any,user:any,kind:string,ok:boolean,detail:string){
 try{
  const key=HEALTH_SIGNAL_PREFIX+kind+"."+await sha(String(user.id||user.mobileNumber||""))+"."+(ok?"ok":"failed");
  const value={kind,ok,staff:cleanHealthLabel(user.name),branch:cleanHealthLabel(user.branchName),owner:await sha(String(user.id||user.mobileNumber||"")),detail,at:new Date().toISOString()};
  const {error}=await db.from("app_meta").upsert({meta_key:key,meta_value:value,updated_at:value.at},{onConflict:"meta_key"});
  if(error)console.warn("Health signal not recorded");
 }catch{console.warn("Health signal unavailable");}
}
async function healthSignals(db:any,prior:any,now:number){
 const {data,error}=await db.from("app_meta").select("meta_value").like("meta_key",HEALTH_SIGNAL_PREFIX+"%").limit(500);
 if(error)throw error;if((data||[]).length>=500)throw Error("Health signal scan incomplete");
 const groups=new Map<string,any>();
 for(const row of data||[]){const v=row.meta_value;if(!v?.kind||!v.owner)continue;const id=v.kind+":"+v.owner,g=groups.get(id)||{};g[v.ok?"ok":"failed"]=v;groups.set(id,g);}
 const all:any[]=[];
 for(const [id,g] of groups){const f=g.failed,o=g.ok;if(!f)continue;
  const key="signal:"+id,old=prior?.active?.[key],newer=o&&Date.parse(o.at)>Date.parse(f.at);
  const title=(f.kind==="sync"?"ENTRY / PAYMENT SYNC":"ENTRY TELEGRAM DELIVERY")+" · "+f.staff+" · "+f.branch;
  if(!newer)all.push(healthObservation(key,title,f.detail,false));
  else if(old)all.push(healthObservation(key,title,f.kind==="sync"?"A subsequent non-empty Staff sync was confirmed.":"A newer Telegram delivery was confirmed; earlier unconfirmed delivery was not replayed.",true));
  else if(f.kind==="telegram"&&Date.parse(f.at)>Date.parse(prior?.checkedAt||HEALTH_START))all.push(healthObservation(key,title,"Earlier notification was unconfirmed. A newer delivery succeeded; earlier notification was not replayed.",false));
 }
 return all;
}
async function collectHealth(db:any,prior:any,now:number){
 const observations:any[]=[];
 const service=async(key:string,title:string,fn:()=>Promise<boolean>)=>{try{const ok=await fn();return healthObservation("service:"+key,title,ok?"Connection check passed.":"Connection check failed.",ok);}catch{return healthObservation("service:"+key,title,"Connection check failed.",false);}};
 const services=await Promise.all([
  service("database","DATABASE / ENTRY READ",async()=>{const r=await db.from("app_records").select("record_id",{head:true}).eq("collection","entries").limit(1);return !r.error;}),
  service("drive","GOOGLE DRIVE",async()=>{const drive=makeBglDrive({env:bglEnv,rootId:bglDriveRoot,checkTimeout:5000});await drive.token();return await drive.checkRoot()==="FOLDER ACCESS OK";}),
  service("sheets","GOOGLE SHEETS",async()=>{const access=await sheetAccess(5000);return Boolean((await access("?fields=spreadsheetId"))?.spreadsheetId);}),
  service("telegram","TELEGRAM CONNECTION",()=>verifyTelegramChat({env:bglEnv}))
 ]);
 observations.push(...services);
 if(services[0].ok){
  try{
   const since=new Date(Math.max(Date.parse(HEALTH_START),now-7*86400000)).toISOString();
   const select="record_id,staff_id,bank_name,branch_name,payload_json,created_at";
   const {data,error}=await db.from("app_records").select(select).eq("collection","entries").eq("record_type","bgl").gte("created_at",since).order("created_at",{ascending:false}).limit(250);
   if(error||(data||[]).length>=250)throw Error("BGL scan incomplete");
   const rows=new Map((data||[]).map((r:any)=>[r.record_id,r]));
   // Recheck unresolved older IDs, avoiding a false recovery from ageing out.
   const older=Object.values(prior?.active||{}).filter((x:any)=>x.recordId&&!rows.has(x.recordId)).map((x:any)=>String(x.recordId));
   for(let i=0;i<older.length;i+=50){const r=await db.from("app_records").select(select).eq("collection","entries").eq("record_type","bgl").in("record_id",older.slice(i,i+50));if(r.error)throw r.error;for(const x of r.data||[])rows.set(x.record_id,x);}
   const eligible=(Array.from(rows.values()) as any[]).filter(row=>waitForBglSlip(row.payload_json||{},BGL_UPLOAD_START)&&now-Date.parse(row.created_at)>=5*60000);
   const hashes=await Promise.all(eligible.map(row=>sha(String(row.record_id))));
   const keys=hashes.flatMap(hash=>["bgl.upload.state."+hash,BGL_TELEGRAM_PREFIX+hash]);const meta=new Map<string,any>();
   for(let i=0;i<keys.length;i+=50){const r=await db.from("app_meta").select(bglTelegramFields).in("meta_key",keys.slice(i,i+50));if(r.error)throw r.error;for(const item of r.data||[])meta.set(item.meta_key,item);}
   for(const row of eligible){
    const v=row.payload_json||{},id=String(row.record_id);if(!waitForBglSlip(v,BGL_UPLOAD_START)||now-Date.parse(row.created_at)<5*60000)continue;
    const key="bgl:"+await sha(id),scope=cleanHealthLabel(v.staffName)+" · "+cleanHealthLabel(row.branch_name||v.branchName),title="BGL PHOTO · "+scope;
    const hash=await sha(id);const upload=meta.get("bgl.upload.state."+hash);
    const job=meta.get(BGL_TELEGRAM_PREFIX+hash);
    const drive=Boolean(v.bglPhotoFileId),telegram=job?.meta_value?.status==="sent";
    const phase=String(upload?.meta_value?.phase||"");
    const code=String(upload?.meta_value?.httpStatus||"");
    const detail="Entry: SAVED\nGoogle Drive: "+(drive?"CONFIRMED":"PENDING / FAILED"+(/^[A-Z_]{1,40}$/.test(phase)?" ("+phase+(/^[0-9]{3}$/.test(code)?" "+code:"")+")":""))+"\nTelegram photo: "+(telegram?"DELIVERED":job?.meta_value?.status==="unknown"||job?.meta_value?.status==="sending"?"UNCONFIRMED — not replayed":drive?"PENDING":"WAITING FOR DRIVE");
    observations.push(healthObservation(key,title,detail,drive&&telegram,{recordId:id}));
   }
   observations.push(healthObservation("scan:bgl","BGL DELIVERY CHECK","BGL delivery metadata checked.",true));
  }catch{observations.push(healthObservation("scan:bgl","BGL DELIVERY CHECK","Delivery records could not be verified.",false));}
  try{observations.push(...await healthSignals(db,prior,now));observations.push(healthObservation("scan:sync","SYNC / DELIVERY CHECK","Server sync and delivery signals checked.",true));}
  catch{observations.push(healthObservation("scan:sync","SYNC / DELIVERY CHECK","Sync or delivery state unavailable.",false));}
  try{
   const days=sheetHealthDays(prior,now);
   for(let i=0;i<days.length;i+=50){
    const batch=days.slice(i,i+50),keys=batch.map(day=>"sheet.entries.daily."+day);
    const result=await db.from("app_meta").select(bglTelegramFields).in("meta_key",keys);
    if(result.error)throw result.error;
    const jobs=new Map((result.data||[]).map((r:any)=>[r.meta_key,r.meta_value]));
    for(const day of batch){const job:any=jobs.get("sheet.entries.daily."+day);
     observations.push(sheetHealthObservation(day,job?.status==="verified"&&job?.day===day&&Boolean(job?.verifiedAt)));
    }
   }
   observations.push(healthObservation("scan:sheet","DAILY SHEET RECEIPT CHECK","Due-date backup receipts checked.",true));
  }catch{observations.push(healthObservation("scan:sheet","DAILY SHEET RECEIPT CHECK","Backup status could not be verified.",false));}
 }
 return observations;
}
// One bounded latest-contact record per authenticated Staff account.
// A CAS transition is the exclusive claim for its new online notice.
let staffPresenceThrottle=new Map<string,number>();
async function recordStaffPresence(db:any,accountId:string,user:any,notify=true){
 try{
  const now=Date.now(),key="staff.presence."+await sha(accountId);
  for(let attempt=0;attempt<3;attempt++){
   const current=await healthRead(db,key),next=staffPresenceAdvance(current?.meta_value,now);
   if(!next.write)return;
   let claimed=false;
   if(!current){
    const r=await db.from("app_meta").insert({meta_key:key,meta_value:next.value,updated_at:new Date(now).toISOString()});
    if(r.error&&r.error.code!=="23505")throw r.error;claimed=!r.error;
   }else claimed=Boolean(await casBglTelegramJob(db,current,next.value));
   if(!claimed)continue;
   // A successful Staff login already sends its existing LOGIN SUCCESS with
   // the online timestamp; avoid duplicating the online notice on that path.
   if(next.newlyOnline&&notify)await telegramNotify(staffOnlineText(user,next.value.onlineSince));
   return;
  }
 }catch{console.warn("Staff presence temporarily unverified");}
}
async function scheduleStaffPresence(db:any,accountId:string,user:any){
 const now=Date.now();
 if(now-(staffPresenceThrottle.get(accountId)||0)<60000)return;
 if(staffPresenceThrottle.size>=500)staffPresenceThrottle=new Map([...staffPresenceThrottle].filter(([,at])=>now-at<60000));
 staffPresenceThrottle.set(accountId,now);
 await backgroundNotification(()=>recordStaffPresence(db,accountId,user,true));
}
async function collectStaffPresence(db:any){
 try{
  const {data:profiles,error}=await db.from("app_profiles").select("account_id").eq("role","STAFF").eq("is_active",true).limit(500);
  if(error||(profiles||[]).length>=500)throw Error("Staff presence roster incomplete");
  const ids=(profiles||[]).map((r:any)=>String(r.account_id));
  const rows:any[]=[];
  for(let i=0;i<ids.length;i+=50){
   const staff=await db.from("app_records").select("record_id,payload_json").eq("collection","staff").in("record_id",ids.slice(i,i+50));
   if(staff.error)throw staff.error;
   const roster=(staff.data||[]).filter((r:any)=>String(r.payload_json?.status||"Active").toLowerCase()==="active");
   const hashes=await Promise.all(roster.map((r:any)=>sha(String(r.record_id))));
   const keys=hashes.map(hash=>"staff.presence."+hash);
   if(!keys.length)continue;
   const seen=await db.from("app_meta").select("meta_key,meta_value").in("meta_key",keys);
   if(seen.error)throw seen.error;
   const byKey=new Map((seen.data||[]).map((r:any)=>[r.meta_key,r.meta_value]));
   for(let j=0;j<roster.length;j++){const v=roster[j].payload_json||{};rows.push({name:cleanHealthLabel(v.name),branch:cleanHealthLabel(v.branchName||v.branch),...staffPresenceClassify(byKey.get(keys[j]),Date.now())});}
  }
  return {verified:true,rows:rows.sort((x,y)=>x.branch.localeCompare(y.branch)||x.name.localeCompare(y.name))};
 }catch{return {verified:false,rows:[]};}
}

async function runSystemMonitor(db:any){
 const now=Date.now();
 let row=await healthRead(db,HEALTH_KEY);
 if(!row){const r=await db.from("app_meta").insert({meta_key:HEALTH_KEY,meta_value:{status:"idle",nextAt:"",snapshot:null},updated_at:new Date(now).toISOString()});if(r.error&&r.error.code!=="23505")throw r.error;row=await healthRead(db,HEALTH_KEY);}
 if(!row||Date.parse(row.meta_value?.nextAt||"")>now)return {skipped:true};
 let claim=await casBglTelegramJob(db,row,{...row.meta_value,status:"running",nextAt:new Date(now+5*60000).toISOString()});
 if(!claim)return {skipped:true};
 try{
  const prior=claim.meta_value.snapshot;
  // Existing authorized nightly export catches up even if all phones are closed.
  try{await scheduleSheetEntryBackup(db);}catch{console.warn("Scheduled Sheet backup check paused");}
  const observations=await collectHealth(db,prior,now);
  const snapshot=mergeHealth(prior,observations,now);
  const pending=pendingNotices(snapshot,now);
  const hourly=claimHourlyHealth(snapshot,observations,now);
  // Claim the alert attempt before the external send. Uncertain sends back off.
  for(const [key] of pending)snapshot.notices[key].attemptAt=new Date(now).toISOString();
  const saved=await casBglTelegramJob(db,claim,{status:"running",nextAt:new Date(now+5*60000).toISOString(),snapshot});
  if(!saved)throw Error("Health monitor claim changed");claim=saved;
  if(pending.length&&observations.some(o=>o.key==="service:telegram"&&o.ok)){
   const delivered=await telegramNotify(alertText(pending,now));
   if(delivered)for(const [key] of pending)delete snapshot.notices[key];
  }else if(pending.length){for(const [key] of pending)snapshot.notices[key].attemptAt="";}
  let hourlyReportSent=false;
  if(hourly){const presence=await collectStaffPresence(db);hourlyReportSent=await telegramNotify(hourlyHealthText(snapshot,observations,now,presence));if(hourlyReportSent)snapshot.hourlyReport.deliveredAt=new Date().toISOString();}
  const result=await casBglTelegramJob(db,claim,{status:"idle",nextAt:new Date(now+HEALTH_INTERVAL-60000).toISOString(),snapshot});
  if(!result)throw Error("Health monitor could not confirm state");
  return {state:healthView(snapshot,now).state,issues:Object.keys(snapshot.active).length,hourlyReportSent};
 }catch(e){try{await casBglTelegramJob(db,claim,{...claim.meta_value,status:"idle",nextAt:new Date(now+60000).toISOString()});}catch{}throw e;}
}

// If the external scheduler is delayed, an authenticated app request can
// run the same durable monitor. All callers share its atomic 15-minute lease.
// Never defer or block Staff work on an alert; no unauthenticated trigger.
let lastHealthFallback=0;
async function scheduleHealthFallback(db:any){
 if(typeof (globalThis as any).EdgeRuntime?.waitUntil!=="function"||Date.now()-lastHealthFallback<60000)return;
 lastHealthFallback=Date.now();await backgroundNotification(()=>runSystemMonitor(db));
}
async function readBglMultipart(req:Request){
  const limit=6*1024*1024;
  const invalid=(reason:string)=>new BglUploadError("BGL multipart "+reason+". Saved photo remains pending.",400);
  const match=(req.headers.get("content-type")||"").match(/;\s*boundary=(?:"([^"]+)"|([^;\s]+))/i);
  const boundary=match?.[1]||match?.[2]||"";
  if(!boundary||boundary.length>70||!/^[\x21-\x7e]+$/.test(boundary))throw invalid("BOUNDARY");
  const reader=req.body?.getReader();if(!reader)throw invalid("BODY");
  const chunks:Uint8Array[]=[];let total=0;
  try{while(true){const {done,value}=await reader.read();if(done)break;total+=value.length;if(total>limit){await reader.cancel();throw new BglUploadError("BGL file exceeds 5 MB.",413);}chunks.push(value);}}finally{reader.releaseLock();}
  const bytes=new Uint8Array(total);let offset=0;for(const chunk of chunks){bytes.set(chunk,offset);offset+=chunk.length;}
  const enc=new TextEncoder(),dec=new TextDecoder();
  const marker=enc.encode("--"+boundary),sep=enc.encode("\r\n--"+boundary),headerEnd=enc.encode("\r\n\r\n");
  const at=(needle:Uint8Array,i:number)=>i>=0&&i+needle.length<=bytes.length&&needle.every((v,j)=>bytes[i+j]===v);
  const find=(needle:Uint8Array,start:number,end=bytes.length)=>{for(let i=start;i+needle.length<=end;i++)if(bytes[i]===needle[0]&&at(needle,i))return i;return -1;};
  // Some gateways prepend a MIME preamble. Accept only the declared boundary
  // followed by CRLF, within a bounded preamble; never infer a different boundary.
  let opening=at(marker,0)?0:find(marker,0,Math.min(bytes.length,8192));
  if(opening<0||!at(enc.encode("\r\n"),opening+marker.length))throw invalid("OPENING_BOUNDARY");
  
  let pos=opening+marker.length,action="",entryId="",file:File|undefined;const seen=new Set<string>();
  for(let count=0;count<4;count++){
    if(at(enc.encode("--"),pos)){if(!file||!action||!entryId)throw invalid("MISSING_FIELDS");return {action,entryId,file};}
    if(!at(enc.encode("\r\n"),pos))throw invalid("PART_LINE");pos+=2;
    const end=find(headerEnd,pos,Math.min(bytes.length,pos+8192));if(end<0)throw invalid("HEADERS");
    const headers=dec.decode(bytes.subarray(pos,end));
    const disposition=headers.split("\r\n").find(h=>/^content-disposition:\s*form-data\b/i.test(h))||"";
    const name=disposition.match(/;\s*name="([^"]+)"/i)?.[1]||"";
    if(!["action","entryId","file"].includes(name)||seen.has(name))throw invalid("FIELD_NAME");seen.add(name);
    const begin=end+4;let next=find(sep,begin);
    while(next>=0&&!at(enc.encode("--"),next+sep.length)&&!at(enc.encode("\r\n"),next+sep.length))next=find(sep,next+1);
    if(next<0)throw invalid("PART_END");
    const data=bytes.subarray(begin,next);
    if(name==="file"){if(!data.length||data.length>5*1024*1024)throw new BglUploadError("BGL file exceeds 5 MB or is empty.",413);const filename=disposition.match(/;\s*filename="([^"]*)"/i)?.[1]||"BGL-slip";file=new File([data],filename);}
    else{if(data.length>800)throw invalid("FIELD_SIZE");if(name==="action")action=dec.decode(data);else entryId=dec.decode(data);}
    pos=next+sep.length;
  }
  throw invalid("PART_COUNT");
}

async function main(req:Request){
  if(req.method==="OPTIONS")return new Response("ok",{headers:{"Access-Control-Allow-Origin":"*","Access-Control-Allow-Headers":"authorization, apikey, content-type, x-bgl-upload, x-bgl-entry-id, x-bgl-file-name","Access-Control-Allow-Methods":"POST, OPTIONS"}});
  const url=Deno.env.get("SUPABASE_URL")!, service=Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
  if(!url||!service)return json({success:false,message:"Supabase server configuration is missing."},503);
  const db=createClient(url,service,{auth:{persistSession:false,autoRefreshToken:false}});
  const multipart=/^multipart\/form-data\b/i.test(req.headers.get("content-type")||"");
  const rawBgl=req.headers.get("x-bgl-upload")==="1" && /^application\/octet-stream\b/i.test(req.headers.get("content-type")||"");
  let body:any;
  if(multipart||rawBgl)body={action:"staffBglDriveUpload"};
  else try{body=await req.json();}catch{return json({success:false,message:"Invalid JSON request."},400);}
  const action=String(body?.action||"");
  const fail=(e:any)=>json({success:false,message:String(e?.message||e||"Request failed").slice(0,500)},500);
  try{
    if(action==="systemHealthMonitor"){
      const jwt=(req.headers.get("Authorization")||"").replace(/^Bearer\s+/i,"");
      if(req.method!=="POST"||!await verifyMonitorToken(jwt))return json({success:false,message:"Monitor authorization required."},401);
      return json({success:true,...await runSystemMonitor(db)});
    }
    if(action==="bootstrapAdmin"){
      const secret=Deno.env.get("ADMIN_BOOTSTRAP_SECRET")||"";
      if(!secret||body.bootstrapSecret!==secret)return json({success:false,message:"Unauthorized."},401);
      const pin=String(body.pin||"");const phone=mobile(Deno.env.get("ADMIN_MOBILE_NUMBER")||body.mobileNumber);
      if(!/^\d{4}$/.test(pin)||phone.length!==10)return json({success:false,message:"Configure a 10-digit ADMIN_MOBILE_NUMBER and a 4-digit PIN."},400);
      const {data:existing}=await db.from("app_auth_credentials").select("credential_id").eq("role","ADMIN").eq("is_active",true).limit(1);
      if(existing?.length)return json({success:false,message:"Admin is already configured."},409);
      const account=phone,salt=b64(crypto.getRandomValues(new Uint8Array(16))),iterations=100000;
      const verifier=await pinHash(pin,salt,iterations),digest=await hmac(authSecret(), "AS-DESK-PIN:"+pin);
      const {error:e1}=await db.from("app_profiles").upsert({account_id:account,role:"ADMIN",mobile_number:phone,profile_json:{id:account,name:"ADMIN",mobileNumber:phone,role:"ADMIN",status:"Active"}},{onConflict:"account_id"});
      if(e1)throw e1;
      const {error:e2}=await db.from("app_auth_credentials").insert({account_id:account,role:"ADMIN",lookup_digest:digest,pin_salt:salt,pin_verifier:verifier,kdf_iterations:iterations});
      if(e2)throw e2;
      return json({success:true,message:"Admin configured. Remove ADMIN_BOOTSTRAP_SECRET after first setup."});
    }
    if(action==="login"){
      const pin=String(body.pin||"");
      if(!/^\d{4}$/.test(pin))return json({success:false,message:"Enter your 4-digit PIN."},400);
      const lookupSecret=Deno.env.get("AUTH_LOOKUP_SECRET")||"";
      if(lookupSecret.length<32)return json({success:false,message:"Server authentication secret is not configured securely."},503);
      const ip=String(req.headers.get("x-forwarded-for")||req.headers.get("cf-connecting-ip")||"unknown").split(",")[0].trim();
      const attemptKey=await sha("AS-DESK-LOGIN:"+ip);
      const {data:attempt}=await db.from("app_login_attempts").select("*").eq("attempt_key",attemptKey).maybeSingle();
      const recent=attempt&&Date.now()-new Date(attempt.window_started_at).getTime()<15*60*1000;
      if(recent&&Number(attempt.attempt_count)>=5)return json({success:false,message:"Too many attempts. Try again in 15 minutes."},429);
      const digest=await hmac(lookupSecret, "AS-DESK-PIN:"+pin);
      const {data:cred,error}=await db.from("app_auth_credentials").select("*").eq("lookup_digest",digest).eq("is_active",true).maybeSingle();
      if(error||!cred){
        await db.from("app_login_attempts").upsert({attempt_key:attemptKey,attempt_count:recent?Number(attempt.attempt_count)+1:1,window_started_at:recent?attempt.window_started_at:new Date().toISOString(),updated_at:new Date().toISOString()});
        await db.from("app_audit_log").insert({actor_role:"UNKNOWN",action:"LOGIN_FAILED",details_json:failedLoginDetails(req.headers)});
        return json({success:false,message:"PIN is incorrect or the account is inactive."},401);
      }
      const candidate=await pinHash(pin,cred.pin_salt,Number(cred.kdf_iterations));
      if(candidate!==cred.pin_verifier){
        await db.from("app_login_attempts").upsert({attempt_key:attemptKey,attempt_count:recent?Number(attempt.attempt_count)+1:1,window_started_at:recent?attempt.window_started_at:new Date().toISOString(),updated_at:new Date().toISOString()});
        await db.from("app_audit_log").insert({actor_role:"UNKNOWN",action:"LOGIN_FAILED",details_json:failedLoginDetails(req.headers)});
        return json({success:false,message:"PIN is incorrect or the account is inactive."},401);
      }
      await db.from("app_login_attempts").delete().eq("attempt_key",attemptKey);
      const profileQuery=db.from("app_profiles").select("*").eq("account_id",cred.account_id).eq("is_active",true).maybeSingle();
      const staffQuery=cred.role==="STAFF"
        ? db.from("app_records").select("payload_json").eq("collection","staff").eq("record_id",cred.account_id).maybeSingle()
        : Promise.resolve({data:null});
      const [{data:profileRow},{data:staff}]=await Promise.all([profileQuery,staffQuery]);
      if(!profileRow)return json({success:false,message:"Account is inactive."},401);
      let profile=safeProfile(profileRow.profile_json);
      if(cred.role==="STAFF"){
        if(!staff)return json({success:false,message:"Staff account is not active."},401);
        profile=safeProfile(staff.payload_json);
      }
      profile={...profile,id:profile.id||cred.account_id,role:cred.role,mobileNumber:profile.mobileNumber||profileRow.mobile_number};
      const token=b64(crypto.getRandomValues(new Uint8Array(48))).replace(/=/g,"").replace(/\+/g,"-").replace(/\//g,"_");
      const tokenHash=await sha(token);
      const expiresAt=new Date(Date.now()+(cred.role==="STAFF"?720:SESSION_HOURS)*3600000).toISOString();
      const [sessionResult]=await Promise.all([
        db.from("app_sessions").insert({token_hash:tokenHash,account_id:cred.account_id,role:cred.role,expires_at:expiresAt}),
        db.from("app_audit_log").insert({actor_account_id:profile.id,actor_role:cred.role,action:"LOGIN_SUCCESS",details_json:{staffName:profile.name||"",mobileNumber:profile.mobileNumber||"",...loginDeviceDetails(req.headers)}})
      ]);
      if(sessionResult.error)throw sessionResult.error;
      const loginNotice=()=>telegramNotify("🔐 A.S. INFOTECH\nLOGIN SUCCESS\nStaff: "+(profile.name||"User")+"\nStaff ID: "+(profile.customId||profile.id||cred.account_id)+"\nRole: "+cred.role+"\nBank: "+(profile.bankName||"—")+"\nBranch: "+(profile.branchName||"—")+(cred.role==="STAFF"?"\n🟢 STAFF ONLINE\nTime: "+new Intl.DateTimeFormat("en-IN",{timeZone:"Asia/Kolkata",dateStyle:"short",timeStyle:"short"}).format(new Date())+" IST":""));
      if(cred.role==="STAFF")await backgroundNotification(async()=>{await recordStaffPresence(db,String(cred.account_id),profile,false);await loginNotice();});
      else await backgroundNotification(loginNotice);
      return json({success:true,sessionToken:token,profile,expiresAt});
    }
    const token=(req.headers.get("Authorization")||"").replace(/^Bearer\s+/i,"")||String(body.sessionToken||"");
    if(action==="logout"){
      if(token)await db.from("app_sessions").delete().eq("token_hash",await sha(token));
      return json({success:true});
    }
    const {data:session,error:sessionError}=await db.from("app_sessions").select("*").eq("token_hash",await sha(token)).gt("expires_at",new Date().toISOString()).maybeSingle();
    if(sessionError)return json({success:false,message:"Session check temporarily unavailable. Saved work remains on this device."},503);
    if(!session)return json({success:false,message:"Session expired. Please log in again."},401);
    const {data:profileRow,error:profileReadError}=await db.from("app_profiles").select("*").eq("account_id",session.account_id).maybeSingle();
    if(profileReadError)return json({success:false,message:"Profile check temporarily unavailable. Saved work remains on this device."},503);
    if(!profileRow?.is_active)return json({success:false,message:"Session expired. Account inactive."},401);
    let user=safeProfile(profileRow?.profile_json);
    if(session.role==="STAFF"){
      const {data:staff,error:staffReadError}=await db.from("app_records").select("payload_json").eq("collection","staff").eq("record_id",session.account_id).maybeSingle();
      if(staffReadError)return json({success:false,message:"Staff access check temporarily unavailable. Saved work remains on this device."},503);
      if(!staff || String(staff.payload_json?.status||"Active").toLowerCase()!=="active")return json({success:false,message:"Session expired. Staff inactive."},401);
      user=safeProfile(staff?.payload_json);
      if(new Date(session.expires_at).getTime()-Date.now()<29*86400000){
        const renewed=await db.from("app_sessions").update({expires_at:new Date(Date.now()+30*86400000).toISOString()}).eq("token_hash",session.token_hash);
        if(renewed.error)throw renewed.error;
      }
    }
    user={...user,id:user.id||session.account_id,role:session.role,mobileNumber:user.mobileNumber||profileRow?.mobile_number};
    const admin=user.role==="ADMIN";
    const indiaToday=new Intl.DateTimeFormat("en-CA",{timeZone:"Asia/Kolkata",year:"numeric",month:"2-digit",day:"2-digit"}).format(new Date());
    const currentMonthStart=indiaToday.slice(0,7)+"-01";
    const requireAdmin=()=>json({success:false,message:"Admin access required."},403);
    const loadCollection=async(name:string,fromDate="")=>{
      // PostgREST caps each response; exhaust cursor pages before filtering.
      const data:any[]=[];
      let cursor="";
      for(let page=0;page<200;page++){
        let q=db.from("app_records").select("record_id,payload_json,staff_id,bank_name,branch_name").eq("collection",name).order("record_id").limit(500);
        if(!admin && name==="entries"){
          // Restored and new entries carry ISO dateKey. Filter at PostgREST
          // before transferring rows, not after downloading historical data.
          q=q.gte("payload_json->>dateKey",currentMonthStart).lte("payload_json->>dateKey",indiaToday);
          const bank=String(user.bankName||user.bank||"").trim();
          const branch=String(user.branchName||user.branch||"").trim().replace(/\s+branch$/i,"");
          if(bank && branch && !/[%_*]/.test(bank+branch)){
            q=q.ilike("bank_name",bank).ilike("branch_name",branch+"%");
          }
        }
        if(cursor)q=q.gt("record_id",cursor);
        const {data:chunk,error}=await q;
        if(error)throw error;
        data.push(...(chunk||[]));
        if(!chunk||chunk.length<500)break;
        const next=String(chunk[chunk.length-1].record_id);
        if(next===cursor||page===199)throw new Error("Collection pagination incomplete.");
        cursor=next;
      }
      const staffRows=name==="staff"?[]:await getStaffRows(db);
      return (data||[]).filter(row=>{
        if(admin)return true;
        if(ADMIN_ONLY.has(name))return false;
        if(name==="staff"||name==="agents")return true;
        const value={...(row.payload_json||{})};
        // Use indexed row metadata when a legacy payload omitted Staff/scope fields.
        if(!value.staffId&&row.staff_id)value.staffId=row.staff_id;
        if(!value.staffMobileNumber&&row.staff_id)value.staffMobileNumber=row.staff_id;
        if(!value.bankName&&row.bank_name)value.bankName=row.bank_name;
        if(!value.branchName&&row.branch_name)value.branchName=row.branch_name;
        // Staff receives only the current month's entries. Older records remain
        // safely stored in Supabase and remain fully available to Admin.
        if(!admin && name==="entries"){
          const entryDate=String(value.dateKey||value.date||value.createdAt||"").slice(0,10);
          if(!/^\d{4}-\d{2}-\d{2}$/.test(entryDate)||entryDate<currentMonthStart||entryDate>indiaToday)return false;
        }
        if(name==="payments"){
          const ownerIsStaff=staffRows.some(member=>
            (!!value.staffId&&String(member.id||"").toLowerCase()===String(value.staffId).toLowerCase()) ||
            (!!(value.staffMobileNumber||value.staffId)&&mobile(member.mobileNumber||member.id)===mobile(value.staffMobileNumber||value.staffId)) ||
            (!!value.staffName&&norm(member.name)===norm(value.staffName))
          );
          // Admin-entered settlements without Bank/Branch are global;
          // branch-tagged payments follow the same Bank + Branch scope as entries.
          if(!ownerIsStaff)return (!value.bankName && !value.branchName) || sameBranch(value,user,staffRows);
        }
        // Staff visibility is scoped by Bank + Branch. Multiple Staff
        // accounts in the same branch must see the same shared records.
        // Entry/payment scope is finalized by the Staff frontend using the
        // verified Bank + Branch profile. The API must not drop legacy rows
        // merely because their denormalized scope columns are missing.
        if(name==="entries")return sameBranch(value,user,staffRows);
        if(name==="payments")return sameBranch(value,user,staffRows);
        return belongs(value,user)||sameBranch(value,user,staffRows);
      }).map(row=>{
        const value={...(row.payload_json||{})};
        if(!value.staffId&&row.staff_id)value.staffId=row.staff_id;
        if(!value.staffMobileNumber&&row.staff_id)value.staffMobileNumber=row.staff_id;
        if(!value.bankName&&row.bank_name)value.bankName=row.bank_name;
        if(!value.branchName&&row.branch_name)value.branchName=row.branch_name;
        return {id:row.record_id,value:name==="staff"?safeProfile(value):value};
      });
    };
    // Read-only carry-forward ledger. Keep historical customer/slip data out of Staff devices.
    // Business rule: all Associate balances through 27 Dec 2026 are settled.
    if(action==="associateDueCarry"){
      if(admin)return json({success:false,message:"Staff scope required."},403);
      const dueStart="2026-12-28";
      const day=new Date(indiaToday+"T12:00:00Z");
      day.setUTCDate(day.getUTCDate()-6);
      const recentStart=day.toISOString().slice(0,10);
      const before=recentStart>currentMonthStart?recentStart:currentMonthStart;
      const bank=String(user.bankName||user.bank||"").trim(),branch=String(user.branchName||user.branch||"").trim();
      if(!bank||!branch)return json({success:false,message:"Staff Bank and Branch are not assigned."},403);
      if(before<=dueStart)return json({success:true,before,rows:[]});
      const staffRows=await getStaffRows(db);
      const grouped=new Map<string,any>();
      const excluded=new Set(["xxx","yyy","zzz"]);
      for(const collection of ["entries","payments"]){
        let cursor="",finished=false;
        for(let page=0;page<200;page++){
          let query=db.from("app_records").select("record_id,payload_json,staff_id,bank_name,branch_name")
            .eq("collection",collection).gte("payload_json->>dateKey",dueStart).lt("payload_json->>dateKey",before)
            .order("record_id").limit(500);
          if(collection==="entries")query=query.in("payload_json->>type",["agent","associate"]);
          if(cursor)query=query.gt("record_id",cursor);
          const {data:chunk,error}=await query;
          if(error)throw error;
          for(const row of chunk||[]){
            const v={...(row.payload_json||{})};
            if(!v.staffId&&row.staff_id)v.staffId=row.staff_id;
            if(!v.bankName&&row.bank_name)v.bankName=row.bank_name;
            if(!v.branchName&&row.branch_name)v.branchName=row.branch_name;
            if(!sameBranch(v,user,staffRows))continue;
            const date=String(v.dateKey||"").slice(0,10);
            if(!/^\d{4}-\d{2}-\d{2}$/.test(date)||date<dueStart||date>=before)continue;
            const name=String(v.agentName||v.associateName||v.agentKey||"").trim(),key=norm(name);
            if(!key||excluded.has(key)||v.testOnly===true)continue;
            const id=key+"|"+date;
            if(!grouped.has(id))grouped.set(id,{agentName:name,dateKey:date,executed:0,rejected:0,paid:0,waived:0});
            const g=grouped.get(id);
            if(collection==="entries"){
              if(norm(v.type)!=="agent"&&norm(v.type)!=="associate")continue;
              if(norm(v.status)==="rejected")g.rejected++;else if(norm(v.status)==="executed")g.executed++;
            }else if(norm(v.type)==="waiver")g.waived+=Math.max(0,Number(v.waivedAmount??v.amount)||0);
            else g.paid+=Math.max(0,Number(v.amount)||0);
          }
          if(!chunk||chunk.length<500){finished=true;break;}
          const next=String(chunk[chunk.length-1].record_id);
          if(next===cursor)throw new Error("Associate carry pagination stalled.");
          cursor=next;
        }
        if(!finished)throw new Error("Associate carry pagination incomplete.");
      }
      return json({success:true,before,rows:[...grouped.values()]});
    }
    // Read only the narrow prior-month tail needed by the earliest visible
    // weekly comparison. Return date/associate aggregates, never customer rows,
    // slip attachments, IDs, payments, or raw historical record payloads.
    if(action==="staffWeeklyHistory"){
      if(admin||user.role!=="STAFF")return json({success:false,message:"Staff access required."},403);
      const bank=String(user.bankName||user.bank||"").trim(),branch=String(user.branchName||user.branch||"").trim().replace(/\s+branch$/i,"");
      if(!bank||!branch)return json({success:false,message:"Staff Bank and Branch are not assigned."},403);
      const first=new Date(currentMonthStart+"T12:00:00Z");
      first.setUTCDate(first.getUTCDate()-((first.getUTCDay()+6)%7)-7);
      const from=first.toISOString().slice(0,10),staffRows=await getStaffRows(db);
      const days=new Map<string,any>(),work=new Map<string,any>();
      let cursor="",complete=false;
      for(let scan=0;scan<200;scan++){
        let query=db.from("app_records").select("record_id,payload_json,staff_id,bank_name,branch_name")
          .eq("collection","entries").gte("payload_json->>dateKey",from).lt("payload_json->>dateKey",currentMonthStart).order("record_id").limit(500);
        if(bank&&branch&&!/[%_*]/.test(bank+branch))query=query.ilike("bank_name",bank).ilike("branch_name",branch+"%");
        if(cursor)query=query.gt("record_id",cursor);
        const {data:chunk,error}=await query;
        if(error)throw error;
        for(const item of chunk||[]){
          const v={...(item.payload_json||{})};
          if(!v.staffId&&item.staff_id)v.staffId=item.staff_id;
          if(!v.staffMobileNumber&&item.staff_id)v.staffMobileNumber=item.staff_id;
          if(!v.bankName&&item.bank_name)v.bankName=item.bank_name;
          if(!v.branchName&&item.branch_name)v.branchName=item.branch_name;
          if(!sameBranch(v,user,staffRows))continue;
          const date=String(v.dateKey||""),type=norm(v.type);
          if(v.testOnly===true||!/^\d{4}-\d{2}-\d{2}$/.test(date)||date<from||date>=currentMonthStart||!["agent","bank","bgl","expense","expenses"].includes(type))continue;
          const r=days.get(date)||{date,executed:0,rejected:0,bank:0,assocAmount:0,bankAmount:0,bglAmount:0,bglDeposit:0,expenses:0};
          if(type==="agent"){
            if(norm(v.status)==="rejected")r.rejected++;
            else{
              r.executed++;
              // Same revenue cutoff as the Staff report, not the due cutoff.
              const name=String(v.agentName||v.associateName||"").trim(),key=norm(name);
              if(date>="2026-12-21"&&key){
                const id=date+"|"+key,g=work.get(id)||{date,name,executed:0};g.executed++;work.set(id,g);
              }
            }
          }else if(type==="bank"){
            const n=Number(v.count||v.qty||v.pcs);r.bank+=n>0?n:1;r.bankAmount+=Number(v.amount)||0;
          }else if(type==="bgl"){
            r.bglAmount+=Number(v.bglAmount)||0;r.bglDeposit+=Number(v.bglDeposit)||0;r.expenses+=Number(v.expenses)||0;
          }else r.expenses+=Number(v.total)||Number(v.expenses)||Number(v.amount)||Number(v.welfare)+Number(v.fuel)+Number(v.stationery)||0;
          days.set(date,r);
        }
        if(!chunk||chunk.length<500){complete=true;break;}
        const next=String(chunk[chunk.length-1].record_id);
        if(next===cursor)throw Error("Weekly comparison pagination stalled.");
        cursor=next;
      }
      if(!complete)throw Error("Weekly comparison pagination incomplete.");
      return json({success:true,from,before:currentMonthStart,daily:[...days.values()],work:[...work.values()]});
    }
    // Read-only prior-month tail for the Entry table only. Never merge into
    // accounting data, expose raw records, or run a notification/sync queue.
    if(action==="staffRecentPriorEntries"){
      if(admin||user.role!=="STAFF")return json({success:false,message:"Staff access required."},403);
      const bank=String(user.bankName||user.bank||"").trim(),branch=String(user.branchName||user.branch||"").trim().replace(/\s+branch$/i,"");
      if(!bank||!branch)return json({success:false,message:"Staff Bank and Branch are not assigned."},403);
      const start=new Date(indiaToday+"T12:00:00Z");start.setUTCDate(start.getUTCDate()-6);
      const from=start.toISOString().slice(0,10);
      if(from>=currentMonthStart)return json({success:true,rows:[]});
      const staffRows=await getStaffRows(db),rows:any[]=[];
      const canonicalBank=(value:unknown)=>{const n=bankNorm(value);return n==="ubi"?"unionbankofindia":n;};
      let cursor="",complete=false;
      for(let scan=0;scan<200;scan++){
        let query=db.from("app_records").select("record_id,payload_json,staff_id,bank_name,branch_name")
          .eq("collection","entries").gte("payload_json->>dateKey",from).lt("payload_json->>dateKey",currentMonthStart).order("record_id").limit(500);
        if(!/[%_*]/.test(branch))query=query.ilike("branch_name",branch+"%");
        if(cursor)query=query.gt("record_id",cursor);
        const {data:chunk,error}=await query;if(error)throw error;
        for(const row of chunk||[]){
          const v={...(row.payload_json||{})},type=norm(v.type),date=String(v.dateKey||"");
          if(!v.staffId&&row.staff_id)v.staffId=row.staff_id;
          if(!v.bankName&&row.bank_name)v.bankName=row.bank_name;
          if(!v.branchName&&row.branch_name)v.branchName=row.branch_name;
          if(canonicalBank(v.bankName)!==canonicalBank(bank)||branchNorm(v.branchName)!==branchNorm(branch)||!sameBranch(v,user,staffRows))continue;
          if(v.testOnly===true||v.isLegacy===true||String(v.staffId)==="LEGACY"||!/^\d{4}-\d{2}-\d{2}$/.test(date)||date<from||date>=currentMonthStart||!["agent","bank","bgl","expense","expenses"].includes(type))continue;
          const id=String(v.id||row.record_id||"");if(!id)continue;
          const owner=staffRows.find(member=>String(member.id||"")!==""&&String(member.id)===String(v.staffId||""));
          // Only the fields the table renders, never slip paths, image data,
          // mobile numbers, auth data, payments, or other branch records.
          const tiny={id,type,dateKey:date,createdAt:String(v.createdAt||v.timestamp||""),bankName:bank,branchName:branch,staffName:String(v.staffName||owner?.name||"")};
          if(type==="agent")Object.assign(tiny,{status:String(v.status||""),customerName:String(v.customerName||""),agentName:String(v.agentName||v.associateName||""),workDetails:Array.isArray(v.workDetails)?v.workDetails.map(String):String(v.workDetails||v.workDetail||"")});
          else if(type==="bank")Object.assign(tiny,{customerName:String(v.customerName||""),amount:v.amount});
          else if(type==="bgl")Object.assign(tiny,{bglAmount:v.bglAmount,bglDeposit:v.bglDeposit,slipName:v.slipName&&!/^no slip attached$/i.test(String(v.slipName).trim())?"ATTACHED":""});
          else Object.assign(tiny,{welfare:v.welfare,fuel:v.fuel,stationery:v.stationery,total:v.total??v.expenses??v.amount});
          rows.push(tiny);
        }
        if(!chunk||chunk.length<500){complete=true;break;}
        const next=String(chunk[chunk.length-1].record_id);if(next===cursor)throw Error("Recent history pagination stalled.");cursor=next;
      }
      if(!complete)throw Error("Recent history pagination incomplete.");
      const dates=[...new Set(rows.map(row=>row.dateKey))].sort().reverse().slice(0,2);
      return json({success:true,rows:rows.filter(row=>dates.includes(row.dateKey))});
    }
    if(action==="me")return json({success:true,profile:user});
    // Notice Board is isolated from record sync and only writable by Admin.
    if(["staffNoticeList","adminNoticeList","adminNoticePublish","adminNoticeArchive"].includes(action)){
      if(action==="staffNoticeList"){
        if(admin||user.role!=="STAFF")return json({success:false,message:"Staff access required."},403);
        try{return json({success:true,rows:await readNotices(db,user)});}catch(error){if(error instanceof NoticeError)return json({success:false,message:error.message},error.status);throw error;}
      }
      if(!admin)return requireAdmin();
      try{
        if(action==="adminNoticeArchive"){
          const result=await archiveNotice(db,body.data?.id,user);
          if(result.archived)await db.from("app_audit_log").insert({actor_account_id:user.id,actor_role:"ADMIN",action:"ADMIN_NOTICE_ARCHIVED",record_id:body.data.id,details_json:{noticeId:body.data.id}});
          return json({success:true,...result});
        }
        const {data,error}=await db.from("app_records").select("payload_json").eq("collection","staff").limit(1000);
        if(error)throw error;const scopes=noticeScopes((data||[]).map((r:any)=>r.payload_json));
        if(action==="adminNoticeList")return json({success:true,rows:await readNotices(db,user,true),scopes});
        const result=await publishNotice(db,body.data||{},scopes,user);
        if(result.created)await db.from("app_audit_log").insert({actor_account_id:user.id,actor_role:"ADMIN",action:"ADMIN_NOTICE_PUBLISHED",record_id:result.notice.id,details_json:{noticeId:result.notice.id,audience:result.notice.audience,bankName:result.notice.bankName,branchName:result.notice.branchName}});
        return json({success:true,...result});
      }catch(error){if(error instanceof NoticeError)return json({success:false,message:error.message},error.status);throw error;}
    }
    if(action==="staffAppHealth"||action==="staffConnectionCheck"){
      if(admin||user.role!=="STAFF")return json({success:false,message:"Staff access required."},403);
      const driveConfigured=["GOOGLE_DRIVE_CLIENT_ID","GOOGLE_DRIVE_CLIENT_SECRET","GOOGLE_DRIVE_REFRESH_TOKEN"].every(k=>Boolean(Deno.env.get(k)));
      const telegramConfigured=["TELEGRAM_BOT_TOKEN","TELEGRAM_CHAT_ID"].every(k=>Boolean(Deno.env.get(k)));
      const sheetsConfigured=Boolean(Deno.env.get("GOOGLE_SHEET_ID"))&&(driveConfigured||Boolean(Deno.env.get("GOOGLE_SERVICE_ACCOUNT_JSON"))||Boolean(Deno.env.get("GOOGLE_SERVICE_ACCOUNT_CLIENT_EMAIL")&&Deno.env.get("GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY")));
      const connections={driveConfigured,telegramConfigured,sheetsConfigured};
      if(action==="staffConnectionCheck"){
        // Only a Settings check triggers read-only external metadata requests.
        // No photo upload, Telegram message or Google Sheet export is performed.
        if(!staffConnectionCache||Date.now()-staffConnectionCache.at>=60000){
          const promise=verifyStaffConnections({...connections,
            driveCheck:async()=>{const drive=makeBglDrive({env:bglEnv,rootId:bglDriveRoot,checkTimeout:3500});await drive.token();return drive.checkRoot();},
            telegramCheck:()=>verifyTelegramChat({env:bglEnv}),
            sheetsCheck:async()=>{const access=await sheetAccess(3500);return Boolean((await access("?fields=spreadsheetId"))?.spreadsheetId);}
          });
          staffConnectionCache={at:Date.now(),promise};
        }
        return json({success:true,connections,liveConnections:await staffConnectionCache.promise});
      }
      const checks=await probeStaffDatabase(db,session.account_id);
      const databaseRead=Object.values(checks).every(state=>state==="READ OK");
      return json({success:true,databaseRead,metaRead:checks.meta==="READ OK",metaPermissionDenied:checks.meta==="DENIED",checks,connections});
    }
    if(action==="adminSystemHealth"){
      if(!admin)return requireAdmin();
      const saved=await healthRead(db,HEALTH_KEY);
      await scheduleHealthFallback(db);
      return json({success:true,data:healthView(saved?.meta_value?.snapshot)});
    }
    if(action==="staffPresence"){
      if(admin||session.role!=="STAFF")return json({success:false,message:"Staff access required."},403);
      await scheduleStaffPresence(db,String(session.account_id),user);
      return json({success:true});
    }
    if(action==="dataRevision"){
      if(!admin&&session.role==="STAFF")await scheduleStaffPresence(db,String(session.account_id),user);
      await scheduleHealthFallback(db);
      await scheduleBglTelegramDrain(db);
      await scheduleSheetEntryBackup(db);
      const {data,error}=await db.from("app_audit_log").select("id").order("id",{ascending:false}).limit(1).maybeSingle();
      if(error)return json({success:false,message:"Data revision check unavailable. Keeping saved data."},503);
      return json({success:true,revision:String(data?.id||0)});
    }
    if(action==="loadPagePlan")return json({success:true,ranges:[""]});
    if(action==="loadPage"){
      const name=String(body.data?.collection||"");
      if(!COLLECTIONS.includes(name))return json({success:false,message:"Invalid collection."},400);
      const after=String(body.data?.after||"");
      const includeAll=body.data?.all===true;
      // Admin pagination uses the database cursor directly. This avoids
      // client-side string-order mismatches that could skip imported records.
      if(admin){
        // Use the same stable key for ordering and cursoring. The old
        // updated_at ordering with a record_id cursor could skip records,
        // and its 100-row query / 50-row next check stopped pagination early.
        const pageSize=500;
        let query=db.from("app_records").select("record_id,payload_json").eq("collection",name).order("record_id",{ascending:false}).limit(pageSize);
        if(name==="entries"&&!includeAll)query=query.gte("payload_json->>dateKey",currentMonthStart).lte("payload_json->>dateKey",indiaToday);
        if(after)query=query.lt("record_id",after);
        const {data,error}=await query;
        if(error)throw error;
        const page=(data||[]).map((row:any)=>({id:String(row.record_id),value:name==="staff"?safeProfile(row.payload_json):row.payload_json}));
        return json({success:true,rows:page,next:page.length===pageSize?page[page.length-1].id:null});
      }
      // Stream scoped records by indexed record_id instead of loading the entire
      // current month again for each 500-row browser page (quadratic queries).
      if(ADMIN_ONLY.has(name))return json({success:true,rows:[],next:null});
      const pageSize=500,scanSize=500,page:any[]=[];
      const staffRows=name==="staff"?[]:await getStaffRows(db);
      const bank=String(user.bankName||user.bank||"").trim();
      const branch=String(user.branchName||user.branch||"").trim().replace(/\s+branch$/i,"");
      let cursor=after,endReached=false,filled=false;
      const visible=(row:any)=>{
        if(name==="staff"||name==="agents")return true;
        const value={...(row.payload_json||{})};
        if(!value.staffId&&row.staff_id)value.staffId=row.staff_id;
        if(!value.staffMobileNumber&&row.staff_id)value.staffMobileNumber=row.staff_id;
        if(!value.bankName&&row.bank_name)value.bankName=row.bank_name;
        if(!value.branchName&&row.branch_name)value.branchName=row.branch_name;
        if(name==="entries"){
          const date=String(value.dateKey||value.date||value.createdAt||"").slice(0,10);
          if(!/^\d{4}-\d{2}-\d{2}$/.test(date)||date<currentMonthStart||date>indiaToday)return false;
          return sameBranch(value,user,staffRows);
        }
        if(name==="payments"){
          const ownerIsStaff=staffRows.some(member=>
            (!!value.staffId&&String(member.id||"").toLowerCase()===String(value.staffId).toLowerCase()) ||
            (!!(value.staffMobileNumber||value.staffId)&&mobile(member.mobileNumber||member.id)===mobile(value.staffMobileNumber||value.staffId)) ||
            (!!value.staffName&&norm(member.name)===norm(value.staffName)));
          if(!ownerIsStaff)return (!value.bankName&&!value.branchName)||sameBranch(value,user,staffRows);
          return sameBranch(value,user,staffRows);
        }
        return belongs(value,user)||sameBranch(value,user,staffRows);
      };
      for(let scan=0;scan<200;scan++){
        let query=db.from("app_records")
          .select("record_id,payload_json,staff_id,bank_name,branch_name")
          .eq("collection",name).order("record_id").limit(scanSize);
        if(name==="entries"){
          query=query.gte("payload_json->>dateKey",currentMonthStart).lte("payload_json->>dateKey",indiaToday);
          if(bank&&branch&&!/[%_*]/.test(bank+branch))
            query=query.ilike("bank_name",bank).ilike("branch_name",branch+"%");
        }
        if(cursor)query=query.gt("record_id",cursor);
        const {data:chunk,error}=await query;
        if(error)throw error;
        for(const row of chunk||[]){
          cursor=String(row.record_id);
          if(!visible(row))continue;
          const value={...(row.payload_json||{})};
          if(!value.staffId&&row.staff_id)value.staffId=row.staff_id;
          if(!value.staffMobileNumber&&row.staff_id)value.staffMobileNumber=row.staff_id;
          if(!value.bankName&&row.bank_name)value.bankName=row.bank_name;
          if(!value.branchName&&row.branch_name)value.branchName=row.branch_name;
          page.push({id:cursor,value:name==="staff"?safeProfile(value):value});
          if(page.length===pageSize){filled=true;break;}
        }
        if(filled)break;
        if(!chunk||chunk.length<scanSize){endReached=true;break;}
      }
      if(!filled&&!endReached)throw new Error("Staff collection pagination incomplete.");
      return json({success:true,rows:page,next:filled?cursor:null});
    }
    // Admin-only, dry-run by default: exact-name Associate cleanup.
    // This endpoint never runs without an authenticated Admin session.
    if(action==="associateCleanup"){
      if(!admin)return requireAdmin();
      const requested=body.data||{};
      const exactPlan={mergeFrom:"aakibul",mergeInto:"hakibul",remove:["dulcis","rex"]};
      const mode=String(requested.mode||"preview");
      if(!["preview","execute"].includes(mode))return json({success:false,message:"Invalid mode."},400);
      // Exact plan ID protects this one-off maintenance operation from broad deletes.
      if(String(requested.planId||"")!=="ASSOCIATE_AAKIBUL_HAKIBUL_DULCIS_REX_2026_12_23")
        return json({success:false,message:"Unknown cleanup plan."},400);
      const target="HAKIBUL",targetKey=exactPlan.mergeInto,fromKey=exactPlan.mergeFrom;
      const retired=new Set(exactPlan.remove);
      const relevant=new Set([fromKey,targetKey,...retired]);
      const inspect=(collection:string,payload:any,id:string)=>{
        const value=payload&&typeof payload==="object"?payload:{};
        if(collection==="agents"){
          const keys=[norm(id),norm(value.name),norm(value.agentName)];
          return keys.find(k=>relevant.has(k))||"";
        }
        if(collection==="entries"&&norm(value.type)!=="agent")return "";
        // Only classify records explicitly associated with these names.
        const keys=[norm(value.agentKey),norm(value.agentName),norm(value.associateName)];
        return keys.find(k=>relevant.has(k))||"";
      };
      const allRows:any[]=[];
      for(const name of ["agents","entries","payments"]){
        // Supabase/PostgREST 1,000-row default is bypassed by explicit range pagination.
        for(let offset=0;offset<100000;offset+=500){
          const {data,error}=await db.from("app_records").select("record_id,payload_json").eq("collection",name).order("record_id").range(offset,offset+499);
          if(error)throw error;
          for(const row of data||[]){
            const id=String(row.record_id||"");
            const match=inspect(name,row.payload_json,id);
            if(match)allRows.push({collection:name,id,match,value:row.payload_json});
          }
          if((data||[]).length<500)break;
          if(offset>=99500)throw Error("Cleanup aborted: collection scan limit reached.");
        }
      }
      const counts:any={};
      for(const name of ["agents","entries","payments"])counts[name]={};
      for(const k of relevant)for(const name of Object.keys(counts))counts[name][k]=0;
      for(const row of allRows)counts[row.collection][row.match]++;
      const blocked=allRows.filter(row=>retired.has(row.match)&&(row.collection==="payments"||row.collection==="entries")).length;
      const preview={planId:"ASSOCIATE_AAKIBUL_HAKIBUL_DULCIS_REX_2026_12_23",merge:"AAKIBUL → HAKIBUL",remove:["DULCIS","REX"],counts,recordsMatched:allRows.length,recordsToDelete:allRows.filter(row=>retired.has(row.match)).length,recordsToRename:allRows.filter(row=>row.match===fromKey).length,requiresBackup:true,affectedFinancialRows:blocked};
      if(mode==="preview")return json({success:true,preview,executed:false});
      // Deliberately keep execution unavailable until a verified backup can
      // be produced and checked against this preview; GitHub deploy alone must
      // never silently erase financial history.
      return json({success:false,message:"Cleanup execution locked: create and verify a complete, restorable backup before deleting Associate entries and payments.",preview},409);
    }
    if(action==="updateAssociate"){
      if(!admin)return requireAdmin();
      const d=body.data||{};
      const oldKey=norm(d.oldKey||"");
      const name=String(d.name||"").trim();
      const newKey=norm(name);
      const rate=Number(d.rate);
      if(!oldKey||!name||!Number.isFinite(rate)||rate<0)return json({success:false,message:"Enter a valid Associate name and rate."},400);
      if(oldKey!==newKey){
        const {data:duplicate}=await db.from("app_records").select("record_id").eq("collection","agents").eq("record_id",newKey).maybeSingle();
        if(duplicate)return json({success:false,message:"This Associate name already exists."},409);
      }
      const {data:oldRow,error:oldError}=await db.from("app_records").select("payload_json").eq("collection","agents").eq("record_id",oldKey).maybeSingle();
      if(oldError)throw oldError;
      const oldValue=oldRow?.payload_json||{};
      const value={...oldValue,id:newKey,name,rate,ratePolicyVersion:"flat-250-2026-12-21",discountPercent:Math.max(0,(300-rate)/300*100),testOnly:false};
      const {error:agentError}=await db.from("app_records").upsert({
        collection:"agents",record_id:newKey,record_type:"agents",payload_json:value,updated_at:new Date().toISOString()
      },{onConflict:"collection,record_id"});
      if(agentError)throw agentError;
      if(oldKey!==newKey){
        const {error:deleteError}=await db.from("app_records").delete().eq("collection","agents").eq("record_id",oldKey);
        if(deleteError)throw deleteError;
      }
      const oldName=norm(oldValue.name||"");
      const updateCollection=async(collection:string)=>{
        const {data:rows,error}=await db.from("app_records").select("record_id,payload_json").eq("collection",collection).limit(10000);
        if(error)throw error;
        const changed:any[]=[];
        for(const row of rows||[]){
          const current=row.payload_json||{};
          const matches=collection==="entries"
            ? (String(current.type||"").toLowerCase()==="agent" &&
              (norm(current.agentKey||"")===oldKey||norm(current.agentName||"")===oldKey||(!current.agentKey&&oldName&&norm(current.agentName)===oldName)))
            : (norm(current.agentKey||"")===oldKey||norm(current.agentName||"")===oldKey||(!current.agentKey&&oldName&&norm(current.agentName)===oldName));
          if(!matches)continue;
          const next={...current,agentKey:newKey,agentName:name};
          changed.push({collection,record_id:String(row.record_id),record_type:String(next.type||collection),payload_json:next,updated_at:new Date().toISOString()});
        }
        for(let offset=0;offset<changed.length;offset+=500){
          const {error}=await db.from("app_records").upsert(changed.slice(offset,offset+500),{onConflict:"collection,record_id"});
          if(error)throw error;
        }
        return changed.length;
      };
      const [entriesUpdated,paymentsUpdated]=await Promise.all([updateCollection("entries"),updateCollection("payments")]);
      await db.from("app_audit_log").insert({actor_account_id:user.id,actor_role:user.role,action:"ASSOCIATE_UPDATED",collection:"agents",record_id:newKey,details_json:{oldKey,name,entriesUpdated,paymentsUpdated}});
      return json({success:true,associate:value,entriesUpdated,paymentsUpdated});
    }
    if(action==="deleteEntry"){
      if(!admin)return requireAdmin();
      const id=String(body.data?.id||"");
      const {error}=await db.from("app_records").delete().eq("collection","entries").eq("record_id",id);
      if(error)throw error;
      await db.from("app_audit_log").insert({actor_account_id:user.id,actor_role:user.role,action:"ENTRY_DELETED",collection:"entries",record_id:id});
      return json({success:true,sheetSync:{pending:true}});
    }
    if(action==="createStaff"){
      if(!admin)return requireAdmin();
      const d=body.data||{},name=String(d.name||"").trim(),phone=mobile(d.mobileNumber),pin=String(d.pin||"");
      const bankName=String(d.bankName||"").trim(),branchName=String(d.branchName||"").trim(),salary=Number(d.salaryDailyRate);
      if(!name||phone.length!==10||!/^\d{4}$/.test(pin)||!bankName||!branchName||!Number.isFinite(salary)||salary<0)return json({success:false,message:"Enter valid Staff details, Bank, Branch, salary and 4-digit PIN."},400);
      const {data:dupe}=await db.from("app_records").select("record_id,payload_json").eq("collection","staff");
      if((dupe||[]).some(r=>mobile(r.payload_json?.mobileNumber)===phone&&norm(r.payload_json?.status||"Active")==="active"))return json({success:false,message:"Mobile already assigned to an active staff."},409);
      const id=crypto.randomUUID(),staff={id,customId:id,name,mobileNumber:phone,salaryDailyRate:salary,role:"STAFF",status:"Active",bankName,branchName,createdAt:new Date().toISOString()};
      const {error:e1}=await db.from("app_records").insert({collection:"staff",record_id:id,staff_id:id,bank_name:bankName,branch_name:branchName,payload_json:staff});
      if(e1)throw e1;
      const salt=b64(crypto.getRandomValues(new Uint8Array(16))),iterations=100000;
      const verifier=await pinHash(pin,salt,iterations),digest=await hmac(authSecret(),"AS-DESK-PIN:"+pin);
      const {error:e2}=await db.from("app_profiles").upsert({account_id:id,role:"STAFF",mobile_number:phone,profile_json:staff},{onConflict:"account_id"});
      if(e2)throw e2;
      const {error:e3}=await db.from("app_auth_credentials").insert({account_id:id,role:"STAFF",lookup_digest:digest,pin_salt:salt,pin_verifier:verifier,kdf_iterations:iterations});
      if(e3)throw e3;
      return json({success:true,staff});
    }
    if(action==="changeOwnPin"){
      // The authenticated account, never a caller-supplied Staff ID, owns this operation.
      if(session.role!=="STAFF"||user.role!=="STAFF"||norm(user.status||"Active")!=="active"||user.archivedAt)
        return json({success:false,message:"Active Staff session required."},403);
      const oldPin=String(body.data?.oldPin??""),newPin=String(body.data?.newPin??"");
      if(!/^\d{4}$/.test(oldPin)||!/^\d{4}$/.test(newPin))
        return json({success:false,message:"Enter the current and new 4-digit PINs."},400);
      if(oldPin===newPin)return json({success:false,message:"Choose a different new PIN."},400);
      const id=String(session.account_id),limitKey=await sha("AS-DESK-CHANGE-PIN:"+id);
      // Claim an attempt before checking either PIN. Compare-and-swap prevents
      // concurrent requests from bypassing the per-account five-attempt limit.
      let reserved=false;
      for(let i=0;i<4;i++){
        const {data:attempt,error:attemptError}=await db.from("app_login_attempts").select("attempt_count,window_started_at").eq("attempt_key",limitKey).maybeSingle();
        if(attemptError)return json({success:false,message:"PIN change temporarily unavailable. Try later."},503);
        const now=new Date().toISOString();
        const recent=attempt&&Date.now()-new Date(attempt.window_started_at).getTime()<15*60*1000;
        if(recent&&Number(attempt.attempt_count)>=5)
          return json({success:false,message:"Too many PIN change attempts. Try again in 15 minutes."},429);
        if(!attempt){
          const {error}=await db.from("app_login_attempts").insert({attempt_key:limitKey,attempt_count:1,window_started_at:now,updated_at:now});
          if(!error){reserved=true;break;}
          if(error.code!=="23505")return json({success:false,message:"PIN change temporarily unavailable. Try later."},503);
        }else{
          const {data:claimed,error}=await db.from("app_login_attempts").update({attempt_count:recent?Number(attempt.attempt_count)+1:1,window_started_at:recent?attempt.window_started_at:now,updated_at:now})
            .eq("attempt_key",limitKey).eq("attempt_count",attempt.attempt_count).eq("window_started_at",attempt.window_started_at).select("attempt_key").maybeSingle();
          if(error)return json({success:false,message:"PIN change temporarily unavailable. Try later."},503);
          if(claimed){reserved=true;break;}
        }
      }
      if(!reserved)return json({success:false,message:"PIN change busy. Try again shortly."},429);
      const {data:cred,error:credError}=await db.from("app_auth_credentials").select("credential_id,lookup_digest,pin_salt,pin_verifier,kdf_iterations")
        .eq("account_id",id).eq("role","STAFF").eq("is_active",true).maybeSingle();
      if(credError)return json({success:false,message:"PIN change temporarily unavailable. Try later."},503);
      if(!cred)return json({success:false,message:"Staff credential unavailable. Contact Admin."},403);
      const secret=authSecret(),oldDigest=await hmac(secret,"AS-DESK-PIN:"+oldPin);
      const oldVerifier=await pinHash(oldPin,cred.pin_salt,Number(cred.kdf_iterations));
      if(oldDigest!==cred.lookup_digest||oldVerifier!==cred.pin_verifier)
        return json({success:false,message:"Current PIN is incorrect."},400);
      const digest=await hmac(secret,"AS-DESK-PIN:"+newPin);
      const {data:duplicate,error:duplicateError}=await db.from("app_auth_credentials").select("credential_id").eq("lookup_digest",digest).maybeSingle();
      if(duplicateError)return json({success:false,message:"PIN change temporarily unavailable. Try later."},503);
      if(duplicate)return json({success:false,message:"New PIN is unavailable. Choose another PIN."},409);
      const salt=b64(crypto.getRandomValues(new Uint8Array(16))),iterations=100000;
      const verifier=await pinHash(newPin,salt,iterations);
      const {data:updated,error:updateError}=await db.from("app_auth_credentials").update({lookup_digest:digest,pin_salt:salt,pin_verifier:verifier,kdf_iterations:iterations,updated_at:new Date().toISOString()})
        .eq("credential_id",cred.credential_id).eq("account_id",id).eq("role","STAFF").eq("is_active",true)
        .eq("lookup_digest",cred.lookup_digest).eq("pin_verifier",cred.pin_verifier).select("credential_id").maybeSingle();
      if(updateError?.code==="23505")return json({success:false,message:"New PIN is unavailable. Choose another PIN."},409);
      if(updateError)return json({success:false,message:"PIN change could not be confirmed. Contact Admin before retrying."},503);
      if(!updated)return json({success:false,message:"PIN was changed in another session. Sign in again or contact Admin."},409);
      // Keep this device's session so pending offline work is not interrupted.
      // Other sessions of this Staff account are revoked; no unrelated accounts are touched.
      let revoked=false;
      try{const {error}=await db.from("app_sessions").delete().eq("account_id",id).neq("token_hash",session.token_hash);revoked=!error;}catch{revoked=false;}
      try{const {error}=await db.from("app_audit_log").insert({actor_account_id:id,actor_role:"STAFF",action:"STAFF_PIN_CHANGED",collection:"staff",record_id:id,details_json:{staffName:user.name||"",otherSessionsRevoked:revoked}});if(error)console.warn("PIN change audit unavailable");}catch{console.warn("PIN change audit unavailable");}
      return json({success:true,otherSessionsRevoked:revoked,message:revoked?"PIN changed successfully. Other sessions signed out.":"PIN changed successfully. Other sessions could not be verified; contact Admin."});
    }
    if(action==="setStaffPin"){
      if(!admin)return requireAdmin();
      const id=String(body.data?.staffId||""),pin=String(body.data?.pin||"");
      if(!id||!/^\d{4}$/.test(pin))return json({success:false,message:"Invalid Staff ID or PIN."},400);
      const {data:staffRow}=await db.from("app_records").select("payload_json").eq("collection","staff").eq("record_id",id).maybeSingle();
      if(!staffRow)return json({success:false,message:"Staff profile not found."},404);
      const staffValue=staffRow.payload_json||{};
      if(norm(staffValue.status)!=="active"||staffValue.archivedAt)
        return json({success:false,message:"Activate this Staff record before assigning a PIN."},409);
      const {error:profileError}=await db.from("app_profiles").upsert({
        account_id:id,
        role:"STAFF",
        mobile_number:mobile(staffValue.mobileNumber||staffValue.id||id),
        profile_json:safeProfile(staffValue),
        is_active:true
      },{onConflict:"account_id"});
      if(profileError)throw profileError;
      const salt=b64(crypto.getRandomValues(new Uint8Array(16))),iterations=100000;
      const verifier=await pinHash(pin,salt,iterations),digest=await hmac(authSecret(),"AS-DESK-PIN:"+pin);
      const {error}=await db.from("app_auth_credentials").upsert({account_id:id,role:"STAFF",lookup_digest:digest,pin_salt:salt,pin_verifier:verifier,kdf_iterations:iterations},{onConflict:"role,account_id"});
      if(error)throw error;
      await db.from("app_sessions").delete().eq("account_id",id);
      return json({success:true});
    }
    if(action==="permanentDeleteStaff"){
      if(!admin)return requireAdmin();
      const id=String(body.data?.staffId||"").trim();
      if(!id)return json({success:false,message:"Staff ID is required."},400);
      const {data:staffRow,error:readError}=await db.from("app_records").select("payload_json").eq("collection","staff").eq("record_id",id).maybeSingle();
      if(readError)throw readError;
      const staffValue=staffRow?.payload_json||{};
      if(!staffRow)return json({success:false,message:"Staff profile not found."},404);
      const tables=[
        ["app_sessions","account_id"],
        ["app_auth_credentials","account_id"],
        ["app_profiles","account_id"]
      ] as const;
      for(const [table,column] of tables){ const {error}=await db.from(table).delete().eq(column,id); if(error)throw error; }
      const {error:recordError}=await db.from("app_records").delete().eq("collection","staff").eq("record_id",id);
      if(recordError)throw recordError;
      await db.from("app_audit_log").insert({actor_account_id:user.id,actor_role:user.role,action:"STAFF_PERMANENTLY_DELETED",collection:"staff",record_id:id,details_json:{name:staffValue.name||"",mobileNumber:staffValue.mobileNumber||"",historyPreserved:true}});
      return json({success:true,message:"Staff profile permanently deleted. Historical records were preserved."});
    }
    if(["adminActiveSessions","adminForceStaffLogout","adminStaffEntryLocks","adminSetStaffEntryLock"].includes(action)){
      if(!admin)return requireAdmin();
      try{
        if(action==="adminActiveSessions")return json({success:true,...await listValidSessions(db,user)});
        if(action==="adminStaffEntryLocks")return json({success:true,rows:await listStaffEntryLocks(db)});
        if(action==="adminForceStaffLogout")return json({success:true,...await forceStaffLogout(db,user,body.data?.staffId)});
        return json({success:true,...await setStaffEntryLock(db,user,body.data||{})});
      }catch(e){
        if(e instanceof SecurityActionError)return json({success:false,message:e.message},e.status);
        throw e;
      }
    }
    if(action==="staffBglDriveUpload"){
      const jsonBgl=!multipart&&!rawBgl&&/^application\/json\b/i.test(req.headers.get("content-type")||"");
      if((!multipart&&!rawBgl&&!jsonBgl)||req.method!=="POST")return json({success:false,message:"BGL upload requires authenticated POST."},400);
      if(admin||user.role!=="STAFF")return json({success:false,message:"Staff BGL upload access required."},403);
      let stage=rawBgl?"BINARY_READ":jsonBgl?"JSON_FALLBACK_READ":"FORM_PARSE",authorizedUpload=false,uploadId="";
      const saveUploadState=async(status:string,phase:string,code:string,httpStatus:number)=>{
        if(!authorizedUpload||!uploadId)return;
        try{const key="bgl.upload.state."+await sha(uploadId);
          const {error}=await db.from("app_meta").upsert({meta_key:key,meta_value:{recordId:uploadId,status,phase,code,httpStatus},updated_at:new Date().toISOString()},{onConflict:"meta_key"});if(error)console.warn("BGL upload state unavailable");
        }catch{console.warn("BGL upload state unavailable");}
      };
      try{
        const length=Number(req.headers.get("content-length")||0);
        if(length>(jsonBgl?8:6)*1024*1024)return json({success:false,message:"BGL file exceeds 5 MB."},413);
        // Parse the small authenticated multipart body in memory, avoiding
        // runtime FormData temporary-file handling. Never persist raw bytes.
        const form=rawBgl?await readStaffBglRaw(req):multipart?await readBglMultipart(req):readStaffBglJson(body.data);
        if(form.action!=="staffBglDriveUpload")return json({success:false,message:"Invalid BGL upload request."},400);
        const id=form.entryId;uploadId=id;
        const file=form.file;
        const readRow=async (id:string)=>{
          stage="DATABASE_READ";
          const {data,error}=await db.from("app_records").select("record_id,staff_id,bank_name,branch_name,record_type,payload_json,created_at,updated_at").eq("collection","entries").eq("record_id",id).maybeSingle();
          if(error)throw error;return data;
        };
        // Stable private Drive IDs are reserved using an existing unique server-
        // only metadata key. Concurrent requests converge before any file creation.
        const reserve=async(key:string,expected:any,generate:()=>Promise<string>)=>{
          const read=async()=>{stage="RESERVATION_READ";const {data,error}=await db.from("app_meta").select("meta_value").eq("meta_key",key).maybeSingle();if(error)throw error;return data?.meta_value;};
          const verify=(v:any)=>{if(!v||!v.id||!Object.entries(expected).every(([k,x])=>v[k]===x))throw new BglUploadError("BGL reservation differs from the saved slip. Contact Admin.",409);return v;};
          const existing=await read();if(existing)return verify(existing);
          stage="RESERVATION_ID";
          const value={...expected,id:await generate()};
          stage="RESERVATION_SAVE";
          const result=await db.from("app_meta").insert({meta_key:key,meta_value:value});
          if(result.error){if(result.error.code!=="23505")throw result.error;return verify(await read());}
          return value;
        };
        const commitMetadata=async(row:any,next:any)=>{
          stage="METADATA_COMMIT";
          const {data,error}=await db.from("app_records").update({payload_json:next,updated_at:new Date().toISOString()}).eq("collection","entries").eq("record_id",row.record_id).eq("updated_at",row.updated_at).select("record_id").maybeSingle();
          if(error)throw error;return Boolean(data?.record_id);
        };
        const drive=makeBglDrive({env:(name:string)=>Deno.env.get(name)||"",rootId:"1oJZgxbY3buDXelbA2FlMMQHzcN50uFgI"});
        let receipt:any=null;
        const result=await uploadStaffBgl({id,file,user,readRow,reserve,commitMetadata,drive,onStage:async(phase:string)=>{stage=phase;if(phase==="READ_PHOTO"){authorizedUpload=true;await saveUploadState("upload_started","ENTRY_AUTHORIZED","OK",200);}},onVerifiedReceipt:(confirmed:any)=>{receipt=confirmed;}});
        // Drive and DB are committed. Persist a unique delivery intent and
        // attempt Telegram while the originating server request is alive.
        // Do NOT re-read or re-authorize the slip based on a different staff
        // identifier; use the already validated private receipt for all staff.
        // The same promise is also registered for background survival if the
        // phone closes. Telegram status never rolls back Entry or Drive.
        await saveUploadState("drive_confirmed","METADATA_COMMITTED","OK",200);
        let telegramStatus="pending";
        try{
          const job=await ensureBglTelegramJob(db,id,result.fileId,receipt);
          telegramStatus=await confirmNewBglDelivery(()=>runBglTelegramJob(db,job,receipt));
        }catch{console.warn("BGL Telegram enqueue/delivery paused; recent receipt reconciliation will retry");}
        return json({success:true,...result,telegramStatus});
      }catch(error){
        if(error instanceof BglUploadError){
          await saveUploadState("pending",stage,"BGL_UPLOAD_ERROR",error.status);
          console.warn("BGL upload rejected",{phase:stage,status:error.status});
          return json({success:false,message:error.message,pendingRetained:true},error.status);
        }
        const code=String((error as any)?.code||"");
        const safeCode=/^[A-Z0-9]{5,12}$/.test(code)?code:"UNEXPECTED";
        // A stable phase (never an ID, filename, access token or photo) helps locate unexpected failures.
        await saveUploadState("pending",stage,safeCode,502);
        console.warn("BGL upload request failed", {phase:stage,code:safeCode,kind:error instanceof Error?error.name:"DatabaseOrServiceError"});
        return json({success:false,message:"BGL upload stopped at "+stage+" ("+safeCode+"). Photo stays on this device.",pendingRetained:true},502);
      }
    }
    if(action==="sync"||action==="adminSync"){
      const incoming=body.data||{};
      if(!admin){
        try{
          const groups=await prepareStaffSync(db,incoming,user,indiaToday,MAX_BATCH);
          // Staff frontend remains unchanged. Server enforcement rejects
          // actual new/edited entry writes while retaining its pending queue.
          if(groups.some(g=>g.name==="entries"&&g.plans.some(p=>p.kind==="insert"||p.kind==="edit"))){
            const locks=await readStaffEntryLock(db,session.account_id);
            enforceEntryLocks(groups,locks);
          }
          const totals=await commitStaffSync(db,groups,user,async rows=>{
            await backgroundNotification(async()=>{
              for(const row of rows){
                const value=row.payload_json||{};
                // New Staff slips have a separate authenticated upload; send
                // one combined caption + photo after that upload succeeds.
                if(!waitForBglSlip(value,BGL_UPLOAD_START)){const sent=await sendEntryNotification(value,user);await healthSignal(db,user,"telegram",sent,sent?"Telegram accepted the notification.":"Telegram delivery unconfirmed; earlier notification was not replayed.");}
              }
            });
          });
          const {error:auditError}=await db.from("app_audit_log").insert({actor_account_id:user.id,actor_role:"STAFF",action:"STAFF_DATA_SYNC",details_json:totals});
          if(auditError)throw auditError;
          if(Object.values(totals).some((x:any)=>Number(x.upserted)+Number(x.skipped)>0))await backgroundNotification(()=>healthSignal(db,user,"sync",true,"Non-empty sync confirmed."));
          await scheduleHealthFallback(db);
          await scheduleBglTelegramDrain(db);
          await scheduleSheetEntryBackup(db);
          return json({success:true,totals});
        }catch(error){
          if(!(error instanceof SecurityActionError)&&(!(error instanceof StaffSyncError)||error.status>=500||error.status===409))await backgroundNotification(()=>healthSignal(db,user,"sync",false,"Server could not confirm Staff sync. Pending work retained on device."));
          if(error instanceof StaffSyncError||error instanceof SecurityActionError)return json({success:false,message:error.message,pendingRetained:true},error.status);
          throw error;
        }
      }
      // Admin imports continue through the original bulk sync path.
      const names=admin?COLLECTIONS:["entries","payments"];
      const totals:any={};
      for(const name of names){
        const rows=rowsFor(incoming,name);
        if(!Array.isArray(rows)||rows.length>MAX_BATCH)throw new Error("Invalid or oversized collection: "+name);
        const uniqueRows=new Map<string,any>();
        let skipped=0,duplicates=0;
        for(const item of rows){
          if(!item||typeof item!=="object")continue;
          const id=recordId(item);if(!id||id.length>200){skipped++;continue;}
          let value={...item};
          if(!admin){
            if(!["entries","payments"].includes(name)){skipped++;continue;}
            if(!user.bankName||!user.branchName)throw new Error("Staff Bank and Branch are not assigned. Contact Admin.");
            value={...value,staffId:user.id,staffMobileNumber:user.mobileNumber,bankName:user.bankName,branchName:user.branchName,bank:user.bankName,branch:user.branchName};
          }
          if(name==="staff")value=safeProfile(value);
          const row={
            collection:name,
            record_id:id,
            staff_id:String(value.staffId||value.staffMobileNumber||"")||null,
            bank_name:String(value.bankName||value.bank||"")||null,
            branch_name:String(value.branchName||value.branch||"")||null,
            record_type:String(value.type||value.kind||name),
            payload_json:value,
            updated_at:new Date().toISOString()
          };
          const key=name+"\\0"+id;
          if(uniqueRows.has(key))duplicates++;
          uniqueRows.set(key,row);
        }
        const toUpsert=[...uniqueRows.values()];
        const editEvents:any[]=[];
        if(name==="entries"){
          for(let offset=0;offset<toUpsert.length;offset+=100){
            const batch=toUpsert.slice(offset,offset+100);
            const {data:previous,error}=await db.from("app_records").select("record_id,payload_json").eq("collection","entries").in("record_id",batch.map(row=>row.record_id));
            if(error)throw error;
            const old=new Map((previous||[]).map((row:any)=>[row.record_id,row.payload_json]));
            for(const row of batch){
              const before:any=old.get(row.record_id),after=row.payload_json;
              if(!before)continue;
              const fields=["customerName","agentName","associateName","workDetail","workDetails","status","amount","bglAmount","bglDeposit","category","expenseCategory","dateKey","remarks"];
              const changes=fields.filter(k=>JSON.stringify(before[k]??null)!==JSON.stringify(after[k]??null)).map(k=>({field:k,before:before[k]??null,after:after[k]??null}));
              if(changes.length)editEvents.push({actor_account_id:user.id,actor_role:user.role,action:"ENTRY_UPDATED",collection:"entries",record_id:row.record_id,details_json:{staffName:user.name||"",bankName:row.bank_name,branchName:row.branch_name,customerName:after.customerName||before.customerName||"",changes}});
            }
          }
        }
        const newEntries:any[]=[];
        if(name==="entries"){
          for(let offset=0;offset<toUpsert.length;offset+=500){
            const {data,error}=await db.from("app_records").upsert(toUpsert.slice(offset,offset+500),{onConflict:"collection,record_id",ignoreDuplicates:true}).select("record_id");
            if(error)throw error;
            const inserted=new Set((data||[]).map((row:any)=>row.record_id));
            newEntries.push(...toUpsert.slice(offset,offset+500).filter(row=>inserted.has(row.record_id)));
          }
        }
        // Bulk upsert keeps large admin imports within the Edge Function timeout.
        for(let offset=0;offset<toUpsert.length;offset+=500){
          const {error}=await db.from("app_records").upsert(toUpsert.slice(offset,offset+500),{onConflict:"collection,record_id"});
          if(error)throw error;
        }
        if(editEvents.length){const {error}=await db.from("app_audit_log").insert(editEvents);if(error)throw error;}
        for(const row of newEntries)await sendEntryNotification(row.payload_json||{},user);
        // Imported Staff rows also need an app profile so Admin can set/reset
        // their PIN without violating app_auth_credentials' foreign key.
        if(name==="staff"){
          for(const row of toUpsert){
            const value=row.payload_json||{};
            const accountId=String(value.id||row.record_id);
            const {error}=await db.from("app_profiles").upsert({
              account_id:accountId,
              role:"STAFF",
              mobile_number:mobile(value.mobileNumber||value.id),
              profile_json:safeProfile(value)
            },{onConflict:"account_id"});
            if(error)throw error;
          }
        }
        totals[name]={upserted:toUpsert.length,skipped,duplicates};
      }
      await db.from("app_audit_log").insert({actor_account_id:user.id,actor_role:user.role,action:admin?"ADMIN_DATA_SYNC":"STAFF_DATA_SYNC",details_json:totals});
      // Routine data sync success is intentionally silent on Telegram.
      return json({success:true,totals});
    }
    if(action==="adminEntryEditHistory"){
      if(!admin)return requireAdmin();
      const {data,error}=await db.from("app_audit_log").select("*").eq("action","ENTRY_UPDATED").eq("collection","entries").order("id",{ascending:false}).limit(100);
      if(error)throw error;
      return json({success:true,rows:(data||[]).map((row:any)=>({timestamp:row.created_at,staffId:row.actor_account_id,role:row.actor_role,recordId:row.record_id,...row.details_json}))});
    }
    if(action==="adminReportsLoad"){
      if(!admin)return requireAdmin();
      const {data:audit}=await db.from("app_audit_log").select("*").order("id",{ascending:false}).limit(500);
      const loginActivity:any[]=[],auditHistory:any[]=[];
      for(const row of audit||[]){
        const details=row.details_json||{};
        if(String(row.action).startsWith("LOGIN_"))loginActivity.push({timestamp:row.created_at,status:row.action==="LOGIN_SUCCESS"?"SUCCESS":"FAILED",staffId:details.staffId||row.actor_account_id||"",staffName:details.staffName||"",mobileNumber:details.mobileNumber||"",role:row.actor_role||"",device:details.userAgent||"",mobileModel:String(details.mobileModel||""),browser:String(details.browser||""),ipAddress:String(details.ipAddress||""),reason:details.reason||""});
        else auditHistory.push({timestamp:row.created_at,action:row.action,recordType:row.collection||"",recordId:row.record_id||"",staffName:row.actor_account_id||"",role:row.actor_role||"",summary:details.summary||""});
      }
      const daily=await loadCollection("dailyClosings"),fund=await loadCollection("weeklyFundEvents");
      return json({success:true,data:{loginActivity,auditHistory,dailyClosings:daily.map(x=>x.value),weeklyFundEvents:fund.map(x=>x.value)}});
    }
    if(action==="weeklyFundAddEvent"){
      if(!admin)return requireAdmin();
      const d=body.data||{},kind=String(d.kind||"").toUpperCase(),amount=Number(d.amount),dateKey=String(d.dateKey||"");
      if(!["OPENING","WITHDRAWAL"].includes(kind)||!/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(dateKey)||!Number.isFinite(amount)||amount<=0)return json({success:false,message:"Enter a valid fund transaction type, date and amount."},400);
      const id=crypto.randomUUID(),item={id,dateKey,kind,amount,createdBy:user.name||"Admin",role:user.role,timestamp:new Date().toISOString()};
      const {error}=await db.from("app_records").insert({collection:"weeklyFundEvents",record_id:id,payload_json:item});
      if(error)throw error;
      return json({success:true,data:item});
    }
    if(action==="saveDailyClosing"){
      if(!admin)return requireAdmin();
      const item=body.data||{};const id=String(item.id||crypto.randomUUID());const value={...item,id};
      const {error}=await db.from("app_records").upsert({collection:"dailyClosings",record_id:id,payload_json:value},{onConflict:"collection,record_id"});
      if(error)throw error;return json({success:true,data:value});
    }
    if(action==="adminD1PrimaryReadiness")return admin?json({success:true,data:{readyForCutoverReview:false,note:"Supabase is the new primary store. Legacy D1 cutover checks do not apply.",collectionChecks:{},safetyChecks:{}}}):requireAdmin();
    // Admin-only restore from the legacy JSON backup. Insert-only, idempotent, no PIN/credential import.
    if(action==="adminFullBackupRestore"){
      if(!admin)return requireAdmin();
      const d=body.data||{},mode=String(d.mode||""),collection=String(d.collection||""),items=d.records;
      if(!["preview","execute"].includes(mode)||!COLLECTIONS.includes(collection)||
         !Array.isArray(items)||items.length<1||items.length>100)
        return json({success:false,message:"Invalid restore batch (1–100 records)."},400);
      const seen=new Set<string>(),prepared:any[]=[];
      const upper=(v:unknown)=>String(v??"").trim().replace(/\s+/g," ").toUpperCase();
      const textFields=["customerName","agentName","associateName","staffName","name","bankName","branchName","bank","branch","remarks","note","category","workDetail"];
      for(const item of items){
        if(!item||typeof item!=="object"||Array.isArray(item))return json({success:false,message:"Invalid backup row."},400);
        const id=String(item.id||"").trim();
        if(!id||id.length>200||seen.has(id))return json({success:false,message:"Invalid or duplicate backup ID."},400);
        seen.add(id);
        const value={...item,id};
        for(const field of textFields)if(typeof value[field]==="string")value[field]=upper(value[field]);
        if(Array.isArray(value.workDetails))value.workDetails=value.workDetails.map((x:any)=>typeof x==="string"?x.toUpperCase():x);
        for(const field of ["slipData","slipImage","slipBase64","bglSlipData","bglSlipImage"])delete value[field];
        if(collection==="entries"){
          const date=String(value.dateKey||"");
          if(!/^\d{4}-\d{2}-\d{2}$/.test(date)||!["agent","bank","bgl","expenses"].includes(String(value.type||"")))
            return json({success:false,message:"Invalid entry submission date/type: "+id},400);
          if(!value.bankName||!value.branchName)
            return json({success:false,message:"Missing Bank/Branch in entry: "+id},400);
        }
        if(collection==="staff" && String(value.role||"STAFF").toUpperCase()!=="STAFF")
          return json({success:false,message:"Only Staff data may be restored as staff."},400);
        if(JSON.stringify(value).length>45000)return json({success:false,message:"Oversized row "+id+"; review BGL image separately."},400);
        prepared.push({collection,record_id:id,staff_id:String(value.staffId||value.staffMobileNumber||"")||null,
          bank_name:String(value.bankName||value.bank||"")||null,
          branch_name:String(value.branchName||value.branch||"")||null,
          record_type:String(value.type||value.kind||collection),payload_json:collection==="staff"?safeProfile(value):value});
      }
      const {data:existing,error:checkError}=await db.from("app_records")
        .select("record_id").eq("collection",collection).in("record_id",[...seen]);
      if(checkError)throw checkError;
      const found=new Set((existing||[]).map((x:any)=>String(x.record_id)));
      const missing=prepared.filter(row=>!found.has(row.record_id));
      let inserted=0;
      if(mode==="execute"&&missing.length){
        // Never overwrite a record with the same ID. Safe to retry interrupted batches.
        const {data:written,error:writeError}=await db.from("app_records")
          .upsert(missing,{onConflict:"collection,record_id",ignoreDuplicates:true}).select("record_id");
        if(writeError)throw writeError;
        inserted=(written||[]).length;
        // Old Staff PINs and credentials are deliberately never restored.
        if(collection==="staff"){
          for(const row of missing){
            const p=row.payload_json;
            if(norm(p.status)!=="active"||p.archivedAt)continue;
            const {data:old,error:e}=await db.from("app_profiles").select("account_id").eq("account_id",row.record_id).maybeSingle();
            if(e)throw e;
            if(old)continue;
            const {error:createError}=await db.from("app_profiles").insert({
              account_id:row.record_id,role:"STAFF",mobile_number:mobile(p.mobileNumber),
              profile_json:safeProfile(p),is_active:false
            });
            if(createError)throw createError;
          }
        }
        await db.from("app_audit_log").insert({actor_account_id:user.id,actor_role:"ADMIN",
          action:"ADMIN_FULL_BACKUP_RESTORE",
          details_json:{collection,requested:prepared.length,inserted,skippedExisting:found.size}});
      }
      return json({success:true,collection,total:prepared.length,existing:found.size,pending:missing.length,inserted});
    }
    if(action==="adminRecoveryImport"){
      if(!admin)return requireAdmin();
      const d=body.data||{},items=d.entries,mode=d.mode;
      if(!["preview","execute"].includes(mode)||!Array.isArray(items)||items.length<1||items.length>100||d.date!=="2026-12-23")return json({success:false,message:"Invalid recovery batch."},400);
      const staff=await getStaffRows(db);
      const matches=staff.filter((v:any)=>norm(v.name)==="ripon"&&norm(v.bankName||v.bank)==="union bank of india"&&norm(v.branchName||v.branch)==="suri"&&norm(v.status)==="active");
      if(matches.length!==1||!matches[0].id)return json({success:false,message:"Exactly one active RIPON staff profile in SURI is required."},409);
      const owner=matches[0],ids=new Set<string>(),rows:any[]=[];
      for(const v of items){
        if(!v||typeof v.id!=="string"||!v.id||v.id.length>200||ids.has(v.id)||v.dateKey!==d.date||!["agent","bank","bgl"].includes(v.type)||norm(v.bankName)!=="union bank of india"||norm(v.branchName)!=="suri"||v.staffId!=="46a7f54f-cf9e-428f-b170-d903816a8f29")return json({success:false,message:"Invalid or duplicate source entry."},400);
        ids.add(v.id);
        const value={...v,staffId:owner.id,staffName:owner.name};
        for(const k of ["slipData","slipImage","slipBase64","bglSlipData","bglSlipImage"])delete value[k];
        if(JSON.stringify(value).length>50000)return json({success:false,message:"Oversized entry; review image separately."},400);
        rows.push({collection:"entries",record_id:v.id,staff_id:owner.id,bank_name:v.bankName,branch_name:v.branchName,record_type:v.type,payload_json:value});
      }
      const {data:existing,error:readError}=await db.from("app_records").select("record_id").eq("collection","entries").in("record_id",[...ids]);
      if(readError)throw readError;
      const seen=new Set((existing||[]).map((v:any)=>v.record_id)),pending=rows.filter(v=>!seen.has(v.record_id));
      let inserted=0;
      if(mode==="execute"&&pending.length){
        const {data:written,error}=await db.from("app_records").upsert(pending,{onConflict:"collection,record_id",ignoreDuplicates:true}).select("record_id");
        if(error)throw error;inserted=(written||[]).length;
        await db.from("app_audit_log").insert({actor_account_id:user.id,actor_role:user.role,action:"ADMIN_RECOVERY_IMPORT",details_json:{date:d.date,inserted}});
      }
      return json({success:true,total:rows.length,existing:seen.size,pending:pending.length,inserted,staffName:owner.name});
    }
    if(action==="adminDriveAccessTest"){
      if(!admin)return requireAdmin();
      const client_id=Deno.env.get("GOOGLE_DRIVE_CLIENT_ID")||"",client_secret=Deno.env.get("GOOGLE_DRIVE_CLIENT_SECRET")||"",refresh_token=Deno.env.get("GOOGLE_DRIVE_REFRESH_TOKEN")||"";
      if(!client_id||!client_secret||!refresh_token)return json({success:false,message:"Drive OAuth secrets missing."},503);
      const t=await fetch("https://oauth2.googleapis.com/token",{method:"POST",body:new URLSearchParams({client_id,client_secret,refresh_token,grant_type:"refresh_token"}),signal:AbortSignal.timeout(12000)});
      if(!t.ok)return json({success:false,message:"Drive OAuth refresh failed (HTTP "+t.status+")."},502);
      const access=(await t.json()).access_token;
      if(!access)return json({success:false,message:"Drive access token missing."},502);
      const f=await fetch("https://www.googleapis.com/drive/v3/files/1oJZgxbY3buDXelbA2FlMMQHzcN50uFgI?fields=id,name,mimeType,trashed,capabilities(canAddChildren)",{headers:{Authorization:"Bearer "+access},signal:AbortSignal.timeout(12000)});
      if(!f.ok)return json({success:false,message:"Drive folder access failed (HTTP "+f.status+"). Check OAuth scope and folder ownership."},502);
      const folder=await f.json();
      return json({success:true,data:{folderName:folder.name,canAddChildren:folder.mimeType==="application/vnd.google-apps.folder"&&!folder.trashed&&folder.capabilities?.canAddChildren===true,uploadTested:false}});
    }
    if(action==="adminSheetExportCollection"){if(!admin)return requireAdmin();return json({success:true,data:await exportSheetCollection(db,String(body.data?.collection||""))});}
    if(action==="adminSheetSyncAll"){if(!admin)return requireAdmin();const result:any={};for(const name of Object.keys(SHEET_TABS)){result[name]=await exportSheetCollection(db,name);}await telegramNotify("📊 GOOGLE SHEET SYNC\n"+(user.name||"Admin")+" • "+Object.keys(result).length+" collections exported");
      return json({success:true,data:{collections:result,completedAt:new Date().toISOString()}});}
    if(action==="adminSheetSyncStatus"){if(!admin)return requireAdmin();try{await sheetAccess();return json({success:true,data:{connected:true,pending:0,lastError:"",message:"Google Sheet connection is active."}});}catch(e){return json({success:true,data:{connected:false,pending:0,lastError:String((e as any)?.message||e),message:"Google Sheet connection needs configuration."}});}}
    if(action==="adminSheetSyncAudit")return admin?json({success:true,data:{d1Count:0,sheetCount:0,missingCount:0,queued:0,reviewsCreated:0,delivery:{sent:0},outbox:{},note:"Google Sheets adapter not configured yet."}}):requireAdmin();
    if(action==="telegramTest"){if(!admin)return requireAdmin();const sent=await telegramNotify("✅ A.S. Infotech Telegram test successful.");return sent?json({success:true,message:"Telegram notification sent."}):json({success:false,message:"Telegram credentials are missing or invalid."},503);}
    return json({success:false,message:"Unsupported action: "+action},501);
  }catch(e){return fail(e);}
}
async function getStaffRows(db:any){
  const {data}=await db.from("app_records").select("payload_json").eq("collection","staff").limit(5000);
  return (data||[]).map((r:any)=>r.payload_json||{});
}
Deno.serve(main);
