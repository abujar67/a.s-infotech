import assert from "node:assert/strict";
import {webcrypto} from "node:crypto";
import {validMonitorClaims,verifyMonitorToken,healthObservation,mergeHealth,healthView,pendingNotices,alertText,HEALTH_AUDIENCE,sheetHealthDays,sheetHealthObservation,healthHour,claimHourlyHealth,hourlyHealthText,staffPresenceAdvance,staffPresenceClassify,staffOnlineText,staffPresenceText} from "../supabase/functions/app-api/system-health.mjs";
if(!globalThis.crypto)globalThis.crypto=webcrypto;
const now=Date.now(),t=Math.floor(now/1000),claims={iss:"https://token.actions.githubusercontent.com",aud:HEALTH_AUDIENCE,repository_id:"1507272846",repository_owner_id:"219467838",repository:"abujar67/a.s-infotech",ref:"refs/heads/main",workflow_ref:"abujar67/a.s-infotech/.github/workflows/system-health.yml@refs/heads/main",event_name:"schedule",iat:t,nbf:t-1,exp:t+300};
assert.ok(validMonitorClaims(claims,now));
for(const [k,v] of Object.entries({aud:"other",repository_id:"0",repository_owner_id:"0",event_name:"pull_request",ref:"refs/heads/other",workflow_ref:"other",exp:t-1,nbf:t+500}))assert.equal(validMonitorClaims({...claims,[k]:v},now),false);
const key=await crypto.subtle.generateKey({name:"RSASSA-PKCS1-v1_5",modulusLength:2048,publicExponent:new Uint8Array([1,0,1]),hash:"SHA-256"},true,["sign","verify"]);
const jwk={...await crypto.subtle.exportKey("jwk",key.publicKey),kid:"test",alg:"RS256",use:"sig"};
const enc=x=>Buffer.from(JSON.stringify(x)).toString("base64url");
const input=enc({alg:"RS256",kid:"test"})+"."+enc(claims);
const sig=Buffer.from(await crypto.subtle.sign("RSASSA-PKCS1-v1_5",key.privateKey,Buffer.from(input))).toString("base64url");
const fetcher=async()=>({ok:true,json:async()=>({keys:[jwk]})});
assert.ok(await verifyMonitorToken(input+"."+sig,fetcher,now));
assert.equal(await verifyMonitorToken(input+"."+Buffer.alloc(256).toString("base64url"),fetcher,now),false);
assert.equal(await verifyMonitorToken("invalid",fetcher,now),false);
const services=["database","drive","sheets","telegram"].map(x=>healthObservation("service:"+x,x,"OK",true));
let s=mergeHealth(null,services,now);assert.equal(healthView(s,now).state,"healthy");assert.equal(pendingNotices(s,now).length,0);
let b=healthObservation("bgl:record","BGL photo · RIPON","Entry saved · Drive failed",false,{recordId:"private-record-id"});
s=mergeHealth(s,[...services,b],now+1);assert.equal(healthView(s,now+1).state,"alert");assert.equal(pendingNotices(s,now+1).length,1);
assert.ok(!JSON.stringify(healthView(s,now+1)).includes("private-record-id"));
assert.ok(alertText(pendingNotices(s,now+1),now+1).includes("SYSTEM ALERT"));
delete s.notices["bgl:record"];s=mergeHealth(s,[...services,b],now+2);assert.equal(pendingNotices(s,now+2).length,0);
s=mergeHealth(s,services,now+3);assert.equal(healthView(s,now+3).state,"alert"); // absent is never recovery
s=mergeHealth(s,[...services,{...b,ok:true,detail:"Drive confirmed; Telegram delivered"}],now+4);assert.equal(healthView(s,now+4).state,"healthy");assert.ok(alertText(pendingNotices(s,now+4),now+4).includes("ISSUE RESOLVED"));
s.notices["bgl:record"].attemptAt=new Date(now+4).toISOString();assert.equal(pendingNotices(s,now+5).length,0);assert.equal(pendingNotices(s,now+31*60000).length,1);
assert.equal(healthView(s,now+46*60000).state,"unknown");
console.log("Health monitor: signed workflow authorization, tampered token rejection, alert deduplication, verified recovery, missing records and stale health verified.");

// A Jan 2 receipt is not evidence that Jan 1 was delivered.
const jan2=Date.parse("2027-01-02T00:02:00+05:30"),jan3=Date.parse("2027-01-03T00:02:00+05:30");
const failed=sheetHealthObservation("2027-01-01",false);
const prior=mergeHealth(null,[...services,failed],jan2);
assert.deepEqual(sheetHealthDays(prior,jan3),["2027-01-01","2027-01-02"]);
const later=mergeHealth(prior,[...services,sheetHealthObservation("2027-01-02",true)],jan3);
assert.equal(healthView(later,jan3).state,"alert");
assert.ok(later.active["sheet:daily:2027-01-01"]);
assert.equal(later.notices["sheet:daily:2027-01-01"].kind,"alert");
const fixed=mergeHealth(later,[...services,sheetHealthObservation("2027-01-01",true)],jan3+1);
assert.equal(healthView(fixed,jan3+1).state,"healthy");
assert.equal(fixed.notices["sheet:daily:2027-01-01"].kind,"resolved");
const legacy=mergeHealth({active:{"sheet:daily":{key:"sheet:daily",title:"DAILY GOOGLE SHEET BACKUP",detail:"Backup not verified for 2027-01-01.",firstAt:new Date(jan2).toISOString()}},notices:{}},[...services,sheetHealthObservation("2027-01-02",true)],jan3);
assert.ok(legacy.active["sheet:daily:2027-01-01"]);
assert.ok(!legacy.active["sheet:daily"]);
assert.deepEqual(sheetHealthDays(null,Date.parse("2027-01-01T23:59:00+05:30")),[]);
console.log("Daily Sheet incidents are isolated by date; later receipt cannot close an earlier incident.");

// IST hourly report: exactly one claimed summary per local hour, even with
// repeated polls, while incidents remain separate and never falsely healthy.
{
 const eleven=Date.parse("2027-01-01T11:59:00+05:30"),noon=eleven+60000;
 assert.equal(healthHour(eleven),"2027-01-01T11");assert.equal(healthHour(noon),"2027-01-01T12");
 const midnight=Date.parse("2027-01-02T00:00:00+05:30");assert.equal(healthHour(midnight),"2027-01-02T00");
 const checks=[...services,...["bgl","sync","sheet"].map(x=>healthObservation("scan:"+x,x,"OK",true))];
 let h=mergeHealth(null,checks,eleven);assert.ok(claimHourlyHealth(h,checks,eleven));
 assert.equal(claimHourlyHealth(h,checks,eleven+500),false);
 assert.match(hourlyHealthText(h,checks,eleven),/SYSTEM HEALTHY/);
 h=mergeHealth(h,checks,eleven+1000);assert.equal(claimHourlyHealth(h,checks,eleven+1000),false);
 const broken=[...checks,b];h=mergeHealth(h,broken,noon);assert.ok(claimHourlyHealth(h,broken,noon));assert.match(hourlyHealthText(h,broken,noon),/SYSTEM ALERT/);assert.match(hourlyHealthText(h,broken,noon),/BGL delivery check: ISSUE DETECTED/);assert.equal(pendingNotices(h,noon).length,1);
 assert.ok(!hourlyHealthText(h,broken,noon).includes("private-record-id"));
 const offline=checks.map(x=>x.key==="service:telegram"?{...x,ok:false}:x);
 h=mergeHealth(h,offline,noon+3600000);assert.equal(claimHourlyHealth(h,offline,noon+3600000),false);
 h=mergeHealth(h,checks,noon+3600001);assert.ok(claimHourlyHealth(h,checks,noon+3600001));
}
console.log("Hourly report: IST day/hour rollover, durable duplicate suppression, alert coexistence, Telegram outage and recovery verified.");

{
 const at=Date.parse("2027-01-01T12:10:00+05:30");
 const first=staffPresenceAdvance(null,at);assert.ok(first.newlyOnline&&first.write);
 assert.equal(staffPresenceAdvance(first.value,at+30000).write,false);
 const next=staffPresenceAdvance(first.value,at+120000);assert.ok(next.write&&!next.newlyOnline);assert.equal(next.value.onlineSince,first.value.onlineSince);
 assert.equal(staffPresenceAdvance(next.value,at+110000).write,false);
 assert.equal(staffPresenceClassify(next.value,at+180000).state,"online");assert.equal(staffPresenceClassify(next.value,at+421000).state,"offline");
 const again=staffPresenceAdvance(next.value,at+421000);assert.ok(again.newlyOnline);assert.notEqual(again.value.onlineSince,first.value.onlineSince);
 assert.equal(staffPresenceClassify(null,at).state,"unknown");
 const p=staffPresenceText({verified:true,rows:[{name:"RIPON",branch:"SURI",...staffPresenceClassify(next.value,at+180000)},{name:"REZWAN",branch:"SURI",state:"offline",time:first.value.lastSeenAt},{name:"INTAJ",branch:"SURI",state:"unknown"}]});
 assert.match(p,/ONLINE: 1/);assert.match(p,/OFFLINE \/ INACTIVE: 1/);assert.match(p,/NOT YET OBSERVED: 1/);assert.match(p,/RIPON · SURI · Since/);assert.match(p,/REZWAN · SURI · Last seen/);assert.match(staffOnlineText({name:"RIPON",branchName:"SURI"},first.value.onlineSince),/STAFF ONLINE/);
 assert.match(staffPresenceText({verified:false,rows:[]}),/UNVERIFIED/);
}
console.log("Staff presence: continuing heartbeat, reconnect, stale state, first-contact unknown, IST times and notification text verified.");
