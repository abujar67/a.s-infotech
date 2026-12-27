// Admin-only Security actions for the shared API. This module never exposes
// session token hashes, PINs, verifiers or other credential fields.
const prefix="staff_entry_lock:";
const text=v=>String(v??"").trim();
const role=v=>text(v).toUpperCase();
export class SecurityActionError extends Error{
 constructor(message,status=400){super(message);this.status=status;}
}
function bad(message,status=400){throw new SecurityActionError(message,status);}
function lockKey(id){return prefix+id;}
function publicStaff(row){
 const v=row.payload_json||{};
 return {staffId:String(row.record_id),name:text(v.name)||"Staff",bankName:text(v.bankName||v.bank),branchName:text(v.branchName||v.branch),status:text(v.status)||"Active"};
}
async function staffDirectory(db){
 const found=[];let after="";
 for(let i=0;i<100;i++){
   let q=db.from("app_records").select("record_id,payload_json").eq("collection","staff").order("record_id").limit(500);
   if(after)q=q.gt("record_id",after);
   const {data,error}=await q;if(error)throw error;
   for(const row of data||[])if(["STAFF","OPERATOR","SUPERVISOR",""].includes(role(row.payload_json?.role)))found.push(publicStaff(row));
   if(!data||data.length<500)return found;
   const next=String(data.at(-1).record_id);if(next===after)bad("Staff directory pagination stalled.",503);after=next;
 }
 bad("Staff directory could not be read completely.",503);
}
async function requireStaff(db,staffId){
 const id=text(staffId);if(!id||id.length>200)bad("Choose a Staff account.");
 const {data:profile,error}=await db.from("app_profiles").select("account_id,role,is_active").eq("account_id",id).maybeSingle();
 if(error)throw error;
 if(!profile||role(profile.role)!=="STAFF")bad("Only registered Staff accounts can be managed.",403);
 const {data:row,error:rowError}=await db.from("app_records").select("record_id,payload_json").eq("collection","staff").eq("record_id",id).maybeSingle();
 if(rowError)throw rowError;
 if(!row)bad("Staff profile no longer exists.",404);
 return publicStaff(row);
}
function decodeLock(row){
 if(!row)return {entryLocked:false,editLocked:false,updatedAt:""};
 const v=row.meta_value;
 if(!v||typeof v.entryLocked!=="boolean"||typeof v.editLocked!=="boolean")bad("Staff lock configuration needs Admin attention.",503);
 return {entryLocked:v.entryLocked,editLocked:v.editLocked,updatedAt:text(row.updated_at||v.updatedAt)};
}
export async function readStaffEntryLock(db,staffId){
 const {data,error}=await db.from("app_meta").select("meta_value,updated_at").eq("meta_key",lockKey(text(staffId))).maybeSingle();
 if(error)throw error;
 return decodeLock(data);
}
export function enforceEntryLocks(groups,lock){
 const entries=groups.find(g=>g.name==="entries")?.plans||[];
 if(lock.entryLocked&&entries.some(p=>p.kind==="insert"))bad("New Entry is locked by Admin. Your pending work stays saved on this device.",423);
 if(lock.editLocked&&entries.some(p=>p.kind==="edit"))bad("Entry Edit is locked by Admin. Your pending work stays saved on this device.",423);
}
export async function listStaffEntryLocks(db){
 const staff=await staffDirectory(db),states=new Map();
 // Read only keys for the currently registered Staff profiles.
 for(let i=0;i<staff.length;i+=100){
   const keys=staff.slice(i,i+100).map(s=>lockKey(s.staffId));
   const {data,error}=await db.from("app_meta").select("meta_key,meta_value,updated_at").in("meta_key",keys);
   if(error)throw error;
   for(const row of data||[])states.set(String(row.meta_key),decodeLock(row));
 }
 return staff.map(s=>({...s,...(states.get(lockKey(s.staffId))||decodeLock(null))})).sort((a,b)=>a.name.localeCompare(b.name));
}
export async function listValidSessions(db,adminUser,now=new Date().toISOString()){
 const [{data:rows,error},staff]=await Promise.all([
   db.from("app_sessions").select("account_id,role,created_at,expires_at,last_seen_at").gt("expires_at",now).order("created_at",{ascending:false}).limit(1000),
   staffDirectory(db)
 ]);
 if(error)throw error;
 const people=new Map(staff.map(s=>[s.staffId,s]));
 const sessions=(rows||[]).filter(row=>["STAFF","ADMIN"].includes(role(row.role))).map(row=>{
   const id=String(row.account_id),r=role(row.role),p=people.get(id);
   return {accountId:id,role:r,name:r==="ADMIN"?(id===String(adminUser.id)?text(adminUser.name)||"Admin":"Admin"):p?.name||"Unknown Staff",bankName:p?.bankName||"",branchName:p?.branchName||"",createdAt:row.created_at||"",expiresAt:row.expires_at||"",lastSeenAt:row.last_seen_at||""};
 });
 return {rows:sessions,limited:(rows||[]).length===1000};
}
async function recordAudit(db,adminUser,action,staff,details){
 const {error}=await db.from("app_audit_log").insert({actor_account_id:adminUser.id,actor_role:"ADMIN",action,collection:"staff",record_id:staff.staffId,details_json:{staffId:staff.staffId,staffName:staff.name,...details}});
 return !error;
}
export async function forceStaffLogout(db,adminUser,staffId){
 const staff=await requireStaff(db,staffId);
 // Scope the revocation to the selected Staff account and STAFF sessions.
 // No account, credential, record or local queue is removed.
 const {data,error}=await db.from("app_sessions").delete().eq("account_id",staff.staffId).eq("role","STAFF").select("account_id");
 if(error)throw error;
 const revoked=(data||[]).length;
 const auditRecorded=await recordAudit(db,adminUser,"ADMIN_FORCE_STAFF_LOGOUT",staff,{revoked});
 return {staffId:staff.staffId,name:staff.name,revoked,auditRecorded};
}
export async function setStaffEntryLock(db,adminUser,input){
 const staff=await requireStaff(db,input?.staffId);
 if(typeof input?.entryLocked!=="boolean"||typeof input?.editLocked!=="boolean")bad("Both lock options must be true or false.");
 const now=new Date().toISOString(),value={entryLocked:input.entryLocked,editLocked:input.editLocked,updatedAt:now,updatedBy:adminUser.id};
 const {error}=await db.from("app_meta").upsert({meta_key:lockKey(staff.staffId),meta_value:value,updated_at:now},{onConflict:"meta_key"});
 if(error)throw error;
 const auditRecorded=await recordAudit(db,adminUser,"ADMIN_STAFF_ENTRY_LOCK_UPDATED",staff,{entryLocked:value.entryLocked,editLocked:value.editLocked});
 return {...staff,entryLocked:value.entryLocked,editLocked:value.editLocked,updatedAt:now,auditRecorded};
}
