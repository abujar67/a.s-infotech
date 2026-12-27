import assert from "node:assert/strict";
import fs from "node:fs";
import {readStaffEntryLock,enforceEntryLocks,listStaffEntryLocks,listValidSessions,forceStaffLogout,setStaffEntryLock} from "../supabase/functions/app-api/admin-security.mjs";

const user={id:"admin-a",name:"Fixture Admin"};
const now="2026-12-27T08:00:00Z";
const staff=(id,name)=>({record_id:id,collection:"staff",payload_json:{id,name,role:"STAFF",bankName:"UBI",branchName:"SURI",status:"Active"}});
const session=(id,role,expiry)=>({account_id:id,role,created_at:"2026-12-26T00:00:00Z",expires_at:expiry,last_seen_at:null,token_hash:"never return this fixture secret"});
function fixtureDb(){
 const tables={
  app_records:[staff("staff-a","Fixture A"),staff("staff-b","Fixture B")],
  app_profiles:[{account_id:"admin-a",role:"ADMIN",is_active:true},{account_id:"staff-a",role:"STAFF",is_active:true},{account_id:"staff-b",role:"STAFF",is_active:true}],
  app_sessions:[session("staff-a","STAFF","2027-01-01T00:00:00Z"),session("staff-a","STAFF","2027-01-02T00:00:00Z"),session("staff-b","STAFF","2027-01-02T00:00:00Z"),session("admin-a","ADMIN","2027-01-02T00:00:00Z"),session("staff-b","STAFF","2026-12-20T00:00:00Z")],
  app_meta:[],app_audit_log:[]
 };
 const requests=[];
 const from=name=>{
   let op="select",fields="",filters=[],payload,limit=Infinity,order="",desc=false;
   const selectRows=rows=>!fields?[]:rows.map(r=>Object.fromEntries(fields.split(",").map(k=>[k,r[k]])));
   const execute=()=>{
     let rows=tables[name].filter(x=>filters.every(f=>f(x)));
     if(order)rows=[...rows].sort((a,b)=>String(a[order]).localeCompare(String(b[order]))*(desc?-1:1));
     rows=rows.slice(0,limit);requests.push({name,op,fields});
     if(op==="select")return {data:selectRows(rows),error:null};
     if(op==="delete"){tables[name]=tables[name].filter(r=>!rows.includes(r));return {data:selectRows(rows),error:null};}
     if(op==="insert"){tables[name].push(structuredClone(payload));return {data:null,error:null};}
     if(op==="upsert"){const index=tables[name].findIndex(x=>x.meta_key===payload.meta_key);if(index>=0)tables[name][index]=structuredClone(payload);else tables[name].push(structuredClone(payload));return {data:null,error:null};}
   };
   const q={
     select(f){fields=f;return q},eq(k,v){filters.push(x=>x[k]===v);return q},gt(k,v){filters.push(x=>x[k]>v);return q},in(k,a){filters.push(x=>a.includes(x[k]));return q},order(k,o={}){order=k;desc=o.ascending===false;return q},limit(n){limit=n;return q},delete(){op="delete";return q},insert(v){op="insert";payload=v;return q},upsert(v){op="upsert";payload=v;return q},
     maybeSingle(){const r=execute();return Promise.resolve({...r,data:r.data?.[0]||null})},then(resolve){return resolve(execute());}
   };return q;
 };
 return {tables,requests,from};
}
const db=fixtureDb();
const initial=await listValidSessions(db,user,now);
assert.equal(initial.rows.length,4);
assert.equal(initial.rows.filter(r=>r.role==="STAFF").length,3);
assert.equal(initial.rows.find(r=>r.accountId==="staff-a").name,"Fixture A");
assert.ok(!JSON.stringify(initial).includes("token_hash")&&!JSON.stringify(initial).includes("fixture secret"));
assert.ok(db.requests.filter(r=>r.name==="app_sessions"&&r.op==="select").every(r=>!r.fields.includes("token_hash")&&r.fields!=="*"));
await assert.rejects(()=>forceStaffLogout(db,user,"admin-a"),e=>e.status===403);
const revoked=await forceStaffLogout(db,user,"staff-a");
assert.equal(revoked.revoked,2);assert.equal(db.tables.app_sessions.filter(x=>x.account_id==="staff-a").length,0);
assert.equal(db.tables.app_sessions.filter(x=>x.account_id==="staff-b").length,2);assert.equal(db.tables.app_sessions.filter(x=>x.role==="ADMIN").length,1);
assert.equal(db.tables.app_records.length,2);assert.equal(db.tables.app_profiles.length,3);
assert.equal(db.tables.app_audit_log[0].actor_role,"ADMIN");assert.equal(db.tables.app_audit_log[0].action,"ADMIN_FORCE_STAFF_LOGOUT");
const initialLocks=await listStaffEntryLocks(db);assert.equal(initialLocks.length,2);assert.ok(initialLocks.every(x=>!x.entryLocked&&!x.editLocked));
await assert.rejects(()=>setStaffEntryLock(db,user,{staffId:"admin-a",entryLocked:true,editLocked:true}),e=>e.status===403);
await assert.rejects(()=>setStaffEntryLock(db,user,{staffId:"staff-a",entryLocked:"true",editLocked:false}),e=>e.status===400);
const lock=await setStaffEntryLock(db,user,{staffId:"staff-a",entryLocked:true,editLocked:false});assert.equal(lock.entryLocked,true);
const a=await readStaffEntryLock(db,"staff-a"),b=await readStaffEntryLock(db,"staff-b");assert.equal(a.entryLocked,true);assert.equal(a.editLocked,false);assert.equal(b.entryLocked,false);assert.equal(b.editLocked,false);
const group=(kind,name="entries")=>[{name,plans:[{kind}]}];
assert.throws(()=>enforceEntryLocks(group("insert"),a),e=>e.status===423);
assert.doesNotThrow(()=>enforceEntryLocks(group("edit"),a));
assert.doesNotThrow(()=>enforceEntryLocks(group("noop"),a));
assert.doesNotThrow(()=>enforceEntryLocks(group("insert","payments"),a));
await setStaffEntryLock(db,user,{staffId:"staff-a",entryLocked:false,editLocked:true});
const edit=await readStaffEntryLock(db,"staff-a");assert.doesNotThrow(()=>enforceEntryLocks(group("insert"),edit));assert.throws(()=>enforceEntryLocks(group("edit"),edit),e=>e.status===423);
assert.equal(db.tables.app_meta.length,1);
await setStaffEntryLock(db,user,{staffId:"staff-a",entryLocked:false,editLocked:false});
assert.doesNotThrow(()=>enforceEntryLocks(group("edit"),{entryLocked:false,editLocked:false}));
const corrupt=fixtureDb();corrupt.tables.app_meta.push({meta_key:"staff_entry_lock:staff-a",meta_value:{entryLocked:"true"}});
await assert.rejects(()=>readStaffEntryLock(corrupt,"staff-a"),e=>e.status===503);
const backend=fs.readFileSync("supabase/functions/app-api/index.ts","utf8");
const route=backend.slice(backend.indexOf('if(["adminActiveSessions"'),backend.indexOf('if(action==="sync"||action==="adminSync"){'));
assert.ok(route.includes("if(!admin)return requireAdmin()"),"Admin authorization missing");
const sync=backend.slice(backend.indexOf('const groups=await prepareStaffSync'),backend.indexOf('const totals=await commitStaffSync'));
assert.ok(sync.includes("readStaffEntryLock(db,session.account_id)")&&sync.includes("enforceEntryLocks(groups,locks)"),"Lock must be checked before any Staff write");
console.log("Admin Security server tests: no session secrets, only selected Staff logout, isolated Entry/Edit locks, payment/no-op allowed, strict role guard and fail-closed malformed lock.");
