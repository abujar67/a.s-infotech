import assert from "node:assert/strict";
import {planStaffRecord,enforceStaffEditDate,prepareStaffSync,commitStaffSync,backgroundNotification} from "../supabase/functions/app-api/staff-sync.mjs";

const user={id:"staff-a",mobileNumber:"9000000001",name:"Fixture",bankName:"Fixture Bank",branchName:"SURI"};
const today="2026-12-28",now="2026-12-28T10:00:00Z";
const owner={staffId:user.id,staffMobileNumber:user.mobileNumber,staffName:user.name,bankName:user.bankName,branchName:user.branchName};
const base={id:"e1",type:"agent",dateKey:"2026-12-27",customerName:"OLD",agentName:"ASSOC",workDetails:["BIO"],status:"Executed",...owner};
const row=(v,collection="entries",scope=owner)=>({collection,record_id:v.id,staff_id:scope.staffId,bank_name:scope.bankName,branch_name:scope.branchName,record_type:v.type||collection,payload_json:v,updated_at:"2026-12-27T10:00:00Z"});
const snapshot=e=>({dateKey:e.dateKey,customerName:e.customerName,agentName:e.agentName,workDetails:e.workDetails,status:e.status});
const edited={...base,customerName:"NEW",editHistory:[{previousData:snapshot(base),newData:snapshot({...base,customerName:"NEW"})}]};
const p=(item,existing,name="entries")=>planStaffRecord({name,item,existing,user,today,now});
const throwsStatus=(fn,status)=>assert.throws(fn,e=>e.status===status);
const rejectsStatus=(fn,status)=>assert.rejects(fn,e=>e.status===status);

const valid=p(edited,row(base));assert.equal(valid.kind,"edit");assert.equal(valid.payload.customerName,"NEW");assert.equal(valid.payload.staffId,user.id);
assert.equal(valid.payload.editHistory.at(-1).editedByRole,"STAFF");
assert.doesNotThrow(()=>enforceStaffEditDate(valid,"2026-12-27"));
throwsStatus(()=>enforceStaffEditDate(valid,"2026-12-28"),403);
throwsStatus(()=>p(edited,row({...base,staffId:"staff-b"},"entries",{...owner,staffId:"staff-b"})),403);
throwsStatus(()=>p(edited,row({...base,branchName:"BAZAR"},"entries",{...owner,branchName:"BAZAR"})),403);
throwsStatus(()=>p({...edited,branchName:"BAZAR"},row(base)),403);
throwsStatus(()=>p({...edited,dateKey:today},row(base)),403);
throwsStatus(()=>p({...edited,type:"bank"},row(base)),403);
throwsStatus(()=>p(edited,row({...base,isLegacy:true})),403);
throwsStatus(()=>p(edited,row({...base,customerName:"ADMIN FIX"})),409);
throwsStatus(()=>p({...edited,editHistory:[]},row(base)),409);
assert.equal(p(edited,row(valid.payload)).kind,"noop");
const multi={...edited,customerName:"NEWER",editHistory:[...edited.editHistory,{previousData:snapshot(edited),newData:snapshot({...edited,customerName:"NEWER"})}]};
assert.equal(p(multi,row(base)).payload.customerName,"NEWER");
const bgl={...owner,id:"bgl",type:"bgl",dateKey:"2026-12-21",bglAmount:500,bglDeposit:100,slipData:"fixture-original-image",bglPhotoLink:"fixture-drive-link"};
const bglSnap=e=>({dateKey:e.dateKey,bglAmount:e.bglAmount,bglDeposit:e.bglDeposit});
const bglEdited={...bgl,bglDeposit:200,slipData:"",bglPhotoLink:"",editHistory:[{previousData:bglSnap(bgl),newData:bglSnap({...bgl,bglDeposit:200})}]};
const bglPlan=p(bglEdited,row(bgl));assert.equal(bglPlan.payload.slipData,"fixture-original-image");assert.equal(bglPlan.payload.bglPhotoLink,"fixture-drive-link");assert.doesNotThrow(()=>enforceStaffEditDate(bglPlan,today));
const payment={...owner,id:"pay",agentKey:"assoc",agentName:"ASSOC",dateKey:today,amount:50};
assert.equal(p({...payment,amount:5000},row(payment,"payments"),"payments").kind,"noop");
throwsStatus(()=>p({...payment,id:"waive",type:"waiver",waivedAmount:100},undefined,"payments"),403);
throwsStatus(()=>p({...payment,branchName:"BAZAR"},undefined,"payments"),403);
assert.equal(p({...base,id:"offline",dateKey:"2026-12-20"},undefined).kind,"insert");
throwsStatus(()=>p({...base,id:"future",dateKey:"2026-12-29"},undefined),400);

function fakeDb(initial,deleted=[]){
 const tables={app_records:structuredClone(initial),app_audit_log:deleted.map(record_id=>({record_id,action:"ENTRY_DELETED",collection:"entries"}))};
 const metrics={writes:0,updates:0,inserts:0};
 const from=name=>{
  let filters=[],op="select",payload,limit=Infinity,orderBy="",descending=false;
  const field=(r,k)=>k==="payload_json->>dateKey"?r.payload_json?.dateKey:r[k];
  const q={
   select(){return q},eq(k,v){filters.push(r=>field(r,k)===v);return q},in(k,vs){filters.push(r=>vs.includes(field(r,k)));return q},
   gte(k,v){filters.push(r=>field(r,k)>=v);return q},lte(k,v){filters.push(r=>field(r,k)<=v);return q},order(k,opts){orderBy=k;descending=opts.ascending===false;return q},limit(n){limit=n;return q},
   update(v){op="update";payload=v;return q},upsert(v,opts){assert.equal(opts.ignoreDuplicates,true);op="upsert";payload=v;return q},insert(v){op="insert";payload=v;return q},
   then(resolve){const rows=tables[name].filter(r=>filters.every(f=>f(r)));if(orderBy)rows.sort((a,b)=>String(field(a,orderBy)).localeCompare(String(field(b,orderBy)))*(descending?-1:1));const selected=rows.slice(0,limit);
    if(op==="select")return resolve({data:structuredClone(selected),error:null});
    metrics.writes++;
    if(op==="update"){metrics.updates++;selected.forEach(r=>Object.assign(r,structuredClone(payload)));return resolve({data:structuredClone(selected),error:null});}
    if(op==="insert"){tables[name].push(...(Array.isArray(payload)?payload:[payload]));return resolve({data:null,error:null});}
    const inserted=[];for(const r of payload){if(tables[name].some(x=>x.collection===r.collection&&x.record_id===r.record_id))continue;tables[name].push(structuredClone(r));inserted.push({record_id:r.record_id});metrics.inserts++}return resolve({data:inserted,error:null});
   }
  };
  return q;
 };
 return {from,tables,metrics};
}
const db=fakeDb([row(base),row(payment,"payments"),row(bgl)]);
const offline={...base,id:"offline",dateKey:"2026-12-20"};
const newPayment={...payment,id:"pay-new"};
const data={entries:[edited,bglEdited,offline],payments:[{...payment,amount:777},newPayment]};
const groups=await prepareStaffSync(db,data,user,today);
assert.equal(db.metrics.writes,0,"Plan must not write");
const notices=[];const totals=await commitStaffSync(db,groups,user,async rows=>{notices.push(...rows.map(r=>r.record_id));});
assert.deepEqual(notices,["offline"]);assert.equal(totals.entries.upserted,3);assert.equal(totals.payments.upserted,1);assert.equal(totals.payments.skipped,1);
assert.equal(db.tables.app_records.find(r=>r.record_id==="pay").payload_json.amount,50,"Cached payment cannot overwrite Admin");
assert.equal(db.tables.app_records.find(r=>r.record_id==="bgl").payload_json.slipData,"fixture-original-image");
const retry=await prepareStaffSync(db,data,user,today);
await commitStaffSync(db,retry,user,async rows=>{notices.push(...rows.map(r=>r.record_id));});
assert.deepEqual(notices,["offline"],"Retry must not duplicate entry notice");
const wrong=fakeDb([row({...base,staffId:"staff-b"},"entries",{...owner,staffId:"staff-b"})]);
await rejectsStatus(()=>prepareStaffSync(wrong,{entries:[offline,edited],payments:[]},user,today),403);assert.equal(wrong.metrics.writes,0);
const deleted=fakeDb([],["offline"]);await rejectsStatus(()=>prepareStaffSync(deleted,{entries:[offline],payments:[]},user,today),409);assert.equal(deleted.metrics.writes,0);
const recent=fakeDb([row(base),row({...base,id:"recent",dateKey:today})]);await rejectsStatus(()=>prepareStaffSync(recent,{entries:[edited],payments:[]},user,today),403);
const race=fakeDb([row(base)]),racePlan=await prepareStaffSync(race,{entries:[edited],payments:[]},user,today);race.tables.app_records[0].updated_at="changed-after-read";
await rejectsStatus(()=>commitStaffSync(race,racePlan,user,async()=>{}),409);assert.equal(race.tables.app_records[0].payload_json.customerName,"OLD");
let task,finish,done=false;
const delayed=new Promise(r=>{finish=r});
await backgroundNotification(async()=>{await delayed;done=true;},{waitUntil:p=>{task=p}});
assert.equal(done,false,"Notification must not delay response");assert.ok(task instanceof Promise);finish();await task;assert.equal(done,true);
console.log("Staff security: owner/branch/date/type and legacy restrictions, offline edit chain, BGL metadata, immutable payments, deleted ID, CAS conflict, retry deduplication and background notification passed.");
