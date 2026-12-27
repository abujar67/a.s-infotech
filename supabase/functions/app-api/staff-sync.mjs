// Staff-only sync policy. No database or Telegram access happens while validating a plan.
const clean=v=>String(v??"").trim();
const norm=v=>clean(v).replace(/\s+/g," ").toLowerCase();
const bankKey=v=>norm(v).replace(/[^a-z0-9]+/g,"").replace(/^the/,"");
const branchKey=v=>norm(v).replace(/[._-]+/g," ").replace(/\s+branch$/i,"").replace(/\s+/g," ").trim();
const phone=v=>/^\+?(?:91)?\d{10}$/.test(clean(v).replace(/[\s()-]/g,""))?clean(v).replace(/\D/g,"").slice(-10):"";
const validDay=v=>/^\d{4}-\d{2}-\d{2}$/.test(v)&&!Number.isNaN(Date.parse(v+"T12:00:00Z"))&&new Date(v+"T12:00:00Z").toISOString().slice(0,10)===v;
const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
const types=new Set(["agent","bank","bgl","expense","expenses"]);
const fields={agent:["customerName","agentName","workDetails","status"],bank:["customerName","workDetails","amount"],bgl:["bglAmount","bglDeposit"],expense:["welfare","fuel","stationery","total"],expenses:["welfare","fuel","stationery","total"]};
const numeric=new Set(["amount","bglAmount","bglDeposit","welfare","fuel","stationery","total"]);
export class StaffSyncError extends Error{
 constructor(message,status=409){super(message);this.status=status;}
}
const conflict=message=>{throw new StaffSyncError(message,409)};
const forbidden=message=>{throw new StaffSyncError(message,403)};
const invalid=message=>{throw new StaffSyncError(message,400)};
function owned(row,user){
 const value=row.payload_json||{},owner=clean(row.staff_id||value.staffId||value.staffMobileNumber);
 if(!owner)return false;
 return owner===clean(user.id)||Boolean(phone(owner)&&phone(user.mobileNumber)&&phone(owner)===phone(user.mobileNumber));
}
function scoped(row,user){
 const value=row.payload_json||{},bank=bankKey(row.bank_name||value.bankName||value.bank),branch=branchKey(row.branch_name||value.branchName||value.branch);
 return Boolean(bank&&branch&&bank===bankKey(user.bankName)&&branch===branchKey(user.branchName));
}
function claimedScope(item,user){
 const banks=[item.bankName,item.bank].filter(v=>clean(v));
 const branches=[item.branchName,item.branch].filter(v=>clean(v));
 if(banks.some(v=>bankKey(v)!==bankKey(user.bankName))||branches.some(v=>branchKey(v)!==branchKey(user.branchName)))forbidden("Staff record belongs to a different bank or branch. Pending work was retained.");
}
function fieldValue(k,v){
 if(numeric.has(k))return Number(v)||0;
 if(k==="workDetails")return Array.isArray(v)?v.map(x=>String(x)): [];
 return String(v??"");
}
function snapshot(value,type){
 const result={dateKey:String(value.dateKey||"")};
 for(const k of fields[type]||[])result[k]=fieldValue(k,value[k]);
 return result;
}
function valueChanges(before,after,type){
 const a=snapshot(before,type),b=snapshot(after,type);
 return (fields[type]||[]).filter(k=>!same(a[k],b[k])).map(k=>({field:k,before:a[k],after:b[k]}));
}
function editEvidence(item,before,next,type){
 // Older offline edits may form a chain. Start at the current server
 // snapshot, and require every subsequent local edit to reach the proposal.
 const history=Array.isArray(item.editHistory)?item.editHistory:[];
 const start=snapshot(before,type),target=snapshot(next,type);
 let cursor=null;
 for(const entry of history){
   if(!entry||!entry.previousData||!entry.newData)continue;
   const previous=snapshot(entry.previousData,type),updated=snapshot(entry.newData,type);
   if(same(previous,start))cursor=updated;
   else if(cursor&&same(previous,cursor))cursor=updated;
   else cursor=null;
 }
 return Boolean(cursor&&same(cursor,target));
}
function validateEditable(next,type){
 for(const k of fields[type]||[]){
   if(numeric.has(k)&&(!Number.isFinite(Number(next[k]))||Number(next[k])<0))invalid("Invalid entry amount. Pending work was retained.");
 }
 if(type==="agent"||type==="bank"){
   if(!clean(next.customerName)||!Array.isArray(next.workDetails)||!next.workDetails.length||next.workDetails.some(v=>typeof v!=="string"||!clean(v)))invalid("Customer and work details are required.");
 }
 if(type==="agent"&&(!clean(next.agentName)||!["executed","rejected"].includes(norm(next.status))))invalid("Invalid Associate or status.");
 if(type==="expense"||type==="expenses"){
   for(const k of ["welfare","fuel","stationery"])if(!Number.isInteger(Number(next[k]))||Number(next[k])>9999)invalid("Invalid expense amount.");
   if(Number(next.total)!==Number(next.welfare)+Number(next.fuel)+Number(next.stationery)||Number(next.total)<=0)invalid("Invalid expense total.");
 }
}
function staffIdentity(item,user){
 return {...item,staffId:clean(user.id),staffMobileNumber:clean(user.mobileNumber||user.id),staffName:String(user.name||""),bankName:user.bankName,branchName:user.branchName,bank:user.bankName,branch:user.branchName};
}
function newRow(item,user,name,id,today,now){
 claimedScope(item,user);
 const date=clean(item.dateKey);
 if(!validDay(date)||date>today)invalid("Record date must be valid and not in the future. Pending work was retained.");
 if(item.isLegacy===true)forbidden("Imported history is read-only.");
 const value=staffIdentity({...item,id,dateKey:date},user);
 if(name==="entries"){
   const type=norm(item.type);
   if(!types.has(type))invalid("Unsupported Staff entry type.");
   value.type=type;
 }else{
   if(norm(item.type)==="waiver"||Number(item.waivedAmount)>0)forbidden("Only Admin can waive or edit payments.");
   if(!Number.isFinite(Number(item.amount))||Number(item.amount)<0||!clean(item.agentName||item.agentKey))invalid("Invalid Associate payment.");
 }
 return {collection:name,record_id:id,staff_id:user.id,bank_name:user.bankName,branch_name:user.branchName,record_type:String(value.type||value.kind||name),payload_json:value,updated_at:now};
}
// Input plans are immutable until the current, server-side latest date has
// been read. Existing rows cannot be inserted/upserted by a Staff session.
export function planStaffRecord({name,item,existing,user,today,now}){
 const id=clean(item?.id);
 if(!id||id.length>200)invalid("Invalid record ID. Pending work was retained.");
 if(!existing)return {kind:"insert",row:newRow(item,user,name,id,today,now)};
 if(!owned(existing,user))forbidden("Staff cannot change another account's record. Pending work was retained.");
 if(name==="payments"){
   // Staff has no payment-edit permission. All its cached existing payment
   // IDs are safe idempotent no-ops, including Admin corrections to a payment.
   return {kind:"noop"};
 }
 if(!scoped(existing,user))forbidden("Staff cannot edit records from another branch. Pending work was retained.");
 claimedScope(item,user);
 const before=existing.payload_json||{},type=norm(before.type||existing.record_type);
 if(!types.has(type)||norm(item.type)!==type||clean(item.dateKey)!==clean(before.dateKey))forbidden("Entry owner, type and original date cannot be changed.");
 const next={...before};
 for(const k of fields[type])if(Object.hasOwn(item,k))next[k]=item[k];
 const changes=valueChanges(before,next,type);
 if(!changes.length)return {kind:"noop"};
 if(before.isLegacy===true||clean(before.staffId)==="LEGACY")forbidden("Imported history is read-only.");
 if(!validDay(clean(before.dateKey))||clean(before.dateKey)>today)forbidden("Entry date is invalid.");
 if(!existing.updated_at)conflict("Entry version unavailable. Refresh or contact Admin; pending work was retained.");
 validateEditable(next,type);
 if(!editEvidence(item,before,next,type))conflict("Entry changed since your last copy. Contact Admin before retrying; pending work was retained.");
 // Use server-authored edit history and only allow the UI's editable fields.
 // Slip links/binaries, metadata, owner, type, date and every other field stay intact.
 next.editHistory=[...(Array.isArray(before.editHistory)?before.editHistory:[]),{
   editedAt:now,editedById:user.id,editedByName:user.name||"",editedByRole:"STAFF",
   previousData:snapshot(before,type),newData:snapshot(next,type)
 }];
 return {kind:"edit",id,latestDateRequired:type!=="bgl",date:clean(before.dateKey),expected:existing.updated_at,payload:next,changes};
}
export function enforceStaffEditDate(plan,latest){
 if(plan.kind==="edit"&&plan.latestDateRequired&&plan.date!==latest)forbidden("Only your latest working day's entries can be edited. Pending work was retained; contact Admin.");
}
async function readExisting(db,name,ids){
 const map=new Map();
 for(let i=0;i<ids.length;i+=100){
   const {data,error}=await db.from("app_records").select("record_id,payload_json,staff_id,bank_name,branch_name,record_type,updated_at").eq("collection",name).in("record_id",ids.slice(i,i+100));
   if(error)throw error;
   for(const row of data||[])map.set(String(row.record_id),row);
 }
 return map;
}
export async function prepareStaffSync(db,incoming,user,today,maxBatch=2500){
 if(!clean(user.id)||!clean(user.bankName)||!clean(user.branchName))forbidden("Staff Bank and Branch are not assigned. Contact Admin.");
 const now=new Date().toISOString(),groups=[];
 for(const name of ["entries","payments"]){
   const items=incoming?.[name]??[];
   if(!Array.isArray(items)||items.length>maxBatch)invalid("Invalid or oversized collection: "+name);
   const unique=new Map();
   for(const item of items){
     const id=clean(item?.id);if(!item||typeof item!=="object"||!id||id.length>200)invalid("Invalid record ID. Pending work was retained.");
     unique.set(id,item);
   }
   const known=await readExisting(db,name,[...unique.keys()]);
   const plans=[...unique].map(([id,item])=>planStaffRecord({name,item,existing:known.get(id),user,today,now}));
   if(name==="entries"){
     // Do not allow a pending stale edit to resurrect an entry deleted by Admin.
     const newIds=plans.filter(p=>p.kind==="insert").map(p=>p.row.record_id);
     for(let i=0;i<newIds.length;i+=100){
       const {data,error}=await db.from("app_audit_log").select("record_id").eq("action","ENTRY_DELETED").eq("collection","entries").in("record_id",newIds.slice(i,i+100)).limit(1);
       if(error)throw error;if(data?.length)conflict("An entry was deleted by Admin. Contact Admin; pending work was retained.");
     }
     if(plans.some(p=>p.kind==="edit"&&p.latestDateRequired)){
       const ids=[...new Set([clean(user.id),clean(user.mobileNumber)].filter(Boolean))];
       const {data,error}=await db.from("app_records").select("payload_json").eq("collection","entries").in("staff_id",ids)
         .gte("payload_json->>dateKey","2000-01-01").lte("payload_json->>dateKey",today).order("payload_json->>dateKey",{ascending:false}).limit(1);
       if(error)throw error;
       const latest=clean(data?.[0]?.payload_json?.dateKey);
       if(!validDay(latest))conflict("Latest working date could not be verified. Pending work was retained.");
       for(const plan of plans)enforceStaffEditDate(plan,latest);
     }
   }
   groups.push({name,plans,duplicates:items.length-unique.size});
 }
 return groups;
}
export async function commitStaffSync(db,groups,user,onInsertedEntries){
 const totals={};
 // Both collections were checked before any record writes. Existing entries
 // use compare-and-set, never an unrestricted upsert. Concurrent edits fail
 // safely and the client keeps the local queue for Admin/retry.
 for(const {name,plans,duplicates} of groups){
   let upserted=0,skipped=0;
   for(const p of plans.filter(x=>x.kind==="edit")){
     const {data,error}=await db.from("app_records").update({payload_json:p.payload,updated_at:new Date().toISOString()})
       .eq("collection","entries").eq("record_id",p.id).eq("updated_at",p.expected).select("record_id");
     if(error)throw error;
     if(!data||data.length!==1)conflict("Entry changed during sync. Pending work was retained.");
     upserted++;
     const {error:auditError}=await db.from("app_audit_log").insert({actor_account_id:user.id,actor_role:"STAFF",action:"ENTRY_UPDATED",collection:"entries",record_id:p.id,details_json:{staffName:user.name||"",bankName:user.bankName,branchName:user.branchName,customerName:p.payload.customerName||"",changes:p.changes}});
     if(auditError)throw auditError;
   }
   skipped+=plans.filter(p=>p.kind==="noop").length;
   const rows=plans.filter(p=>p.kind==="insert").map(p=>p.row);
   for(let i=0;i<rows.length;i+=100){
     const batch=rows.slice(i,i+100);
     const {data,error}=await db.from("app_records").upsert(batch,{onConflict:"collection,record_id",ignoreDuplicates:true}).select("record_id");
     if(error)throw error;
     const inserted=new Set((data||[]).map(r=>String(r.record_id)));
     upserted+=inserted.size;
     if(name==="entries"&&inserted.size)await onInsertedEntries(batch.filter(r=>inserted.has(r.record_id)));
     if(inserted.size!==batch.length)conflict("A record changed during sync. Retry to confirm it; pending work was retained.");
   }
   totals[name]={upserted,skipped,duplicates};
 }
 return totals;
}
// Supabase EdgeRuntime keeps these promises alive after the HTTP response.
// For runtimes without waitUntil, preserve the previous synchronous delivery.
export async function backgroundNotification(work,runtime=globalThis.EdgeRuntime,log=console){
 const task=Promise.resolve().then(work).catch(()=>log.warn("Telegram background notification failed."));
 if(runtime&&typeof runtime.waitUntil==="function"){
   try{runtime.waitUntil(task);return;}catch{log.warn("Background notification unavailable; using synchronous fallback.");}
 }
 await task;
}
