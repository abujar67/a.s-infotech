// System monitor: no business-data mutations, no photo replay, no credentials in output.
export const HEALTH_KEY="system.health.v1";
export const HEALTH_START="2027-01-01T04:37:00.000Z";
export const HEALTH_INTERVAL=15*60000;
export const HEALTH_AUDIENCE="as-infotech-health-monitor";
const issuer="https://token.actions.githubusercontent.com";
const workflow="abujar67/a.s-infotech/.github/workflows/system-health.yml@refs/heads/main";
const decode=s=>Uint8Array.from(atob(s.replace(/-/g,"+").replace(/_/g,"/").padEnd(Math.ceil(s.length/4)*4,"=")),c=>c.charCodeAt(0));
const parse=s=>JSON.parse(new TextDecoder().decode(decode(s)));
export function validMonitorClaims(p,now=Date.now()){
 const t=Math.floor(now/1000);
 return p?.iss===issuer&&p.aud===HEALTH_AUDIENCE&&String(p.repository_id)==="1507272846"&&String(p.repository_owner_id)==="219467838"&&p.repository==="abujar67/a.s-infotech"&&p.ref==="refs/heads/main"&&p.workflow_ref===workflow&&["schedule","workflow_dispatch","workflow_run"].includes(p.event_name)&&Number.isFinite(p.exp)&&Number.isFinite(p.nbf)&&Number.isFinite(p.iat)&&p.exp>t&&p.nbf<=t+30&&p.iat<=t+30&&p.iat>=t-600&&p.exp-p.iat<=600;
}
let cachedKeys=null;
export async function verifyMonitorToken(token,fetcher=fetch,now=Date.now()){
 try{
  if(typeof token!=="string"||token.length>16000)return false;
  const parts=token.split(".");if(parts.length!==3)return false;
  const h=parse(parts[0]),p=parse(parts[1]);
  if(h.alg!=="RS256"||typeof h.kid!=="string"||!validMonitorClaims(p,now))return false;
  if(!cachedKeys||cachedKeys.at<now-3600000||!cachedKeys.keys.some(k=>k.kid===h.kid)){
   const response=await fetcher(issuer+"/.well-known/jwks",{signal:AbortSignal.timeout(5000)});
   if(!response.ok)return false;const j=await response.json();
   if(!Array.isArray(j.keys))return false;cachedKeys={at:now,keys:j.keys};
  }
  const jwk=cachedKeys.keys.find(k=>k.kid===h.kid&&k.kty==="RSA"&&(!k.alg||k.alg==="RS256")&&(!k.use||k.use==="sig"));
  if(!jwk)return false;
  const key=await crypto.subtle.importKey("jwk",jwk,{name:"RSASSA-PKCS1-v1_5",hash:"SHA-256"},false,["verify"]);
  return await crypto.subtle.verify("RSASSA-PKCS1-v1_5",key,decode(parts[2]),new TextEncoder().encode(parts[0]+"."+parts[1]));
 }catch{return false;}
}
export function cleanHealthLabel(v){return String(v||"—").replace(/[<>\r\n\u0000-\u001f]/g," ").slice(0,80);}
const stamp=n=>new Date(n).toISOString();
export function healthObservation(key,title,detail,ok,extra={}){
 return {key,title:cleanHealthLabel(title),detail:String(detail||"").replace(/[<>\u0000-\u0008\u000b-\u001f]/g," ").slice(0,450),ok:ok===true,...extra};
}
// Each date has its own verified receipt. A later export cannot falsely
// resolve an earlier missing receipt. Retain every unresolved day.
export function sheetHealthDays(prior,now=Date.now()){
 const start=HEALTH_START.slice(0,10),istDay=ms=>new Date(ms+330*60000).toISOString().slice(0,10);
 const latest=istDay(now-86400000); // 23:00 IST plus the one-hour grace
 const checked=Date.parse(prior?.checkedAt||HEALTH_START);
 const from=[start,istDay(Number.isFinite(checked)?checked-86400000:now-86400000)].sort().pop();
 const days=new Set();
 for(let time=Date.parse(from+"T00:00:00Z"),end=Date.parse(latest+"T00:00:00Z");time<=end;time+=86400000)days.add(new Date(time).toISOString().slice(0,10));
 for(const key of Object.keys(prior?.active||{})){
  const day=key.match(/^sheet:daily:(\d{4}-\d{2}-\d{2})$/)?.[1];
  if(day&&day>=start&&day<=latest)days.add(day);
 }
 const old=String(prior?.active?.["sheet:daily"]?.detail||"").match(/\d{4}-\d{2}-\d{2}/)?.[0];
 if(old&&old>=start&&old<=latest)days.add(old);
 return [...days].sort();
}
export function sheetHealthObservation(day,verified){
 return healthObservation("sheet:daily:"+day,"DAILY GOOGLE SHEET BACKUP · "+day,verified?"Entry IDs verified for "+day+".":"Backup not verified for "+day+".",verified);
}

// Missing observations are NOT evidence of recovery. A failed check must
// never turn a previous alert green. Only explicit evidence closes an issue.
export function mergeHealth(prior,observations,now=Date.now()){
 const active={...(prior?.active||{})},notices={...(prior?.notices||{})};
 // Migrate an earlier generic incident without losing its original date.
 if(active["sheet:daily"]){
  const day=String(active["sheet:daily"].detail||"").match(/\d{4}-\d{2}-\d{2}/)?.[0];
  const key=day?"sheet:daily:"+day:"scan:sheet";
  active[key]={...active["sheet:daily"],key};
  if(notices["sheet:daily"])notices[key]=notices["sheet:daily"];
  delete active["sheet:daily"];delete notices["sheet:daily"];
 }
 for(const x of observations){
  const old=active[x.key];
  if(!x.ok){
   active[x.key]={...x,firstAt:old?.firstAt||stamp(now)};
   if(!old)notices[x.key]={kind:"alert",title:x.title,detail:x.detail,at:stamp(now),attemptAt:""};
  }else if(old){
   delete active[x.key];
   notices[x.key]={kind:"resolved",title:old.title,detail:x.detail,at:stamp(now),attemptAt:""};
  }
 }
 return {checkedAt:stamp(now),active,notices,hourlyReport:prior?.hourlyReport||null,checks:observations.filter(x=>x.key.startsWith("service:")).map(({title,detail,ok})=>({title,detail,ok}))};
}
export function healthView(snapshot,now=Date.now()){
 const checkedAt=snapshot?.checkedAt||"",fresh=Number.isFinite(Date.parse(checkedAt))&&now-Date.parse(checkedAt)<45*60000;
 const issues=Object.values(snapshot?.active||{}).map(({title,detail,firstAt})=>({title,detail,firstAt}));
 return {checkedAt,state:issues.length?"alert":fresh&&snapshot.checks?.length===4&&snapshot.checks.every(x=>x.ok)?"healthy":"unknown",issues,checks:snapshot?.checks||[],fresh};
}
export function pendingNotices(snapshot,now=Date.now()){
 return Object.entries(snapshot.notices||{}).filter(([,n])=>!n.attemptAt||now-Date.parse(n.attemptAt)>=30*60000).slice(0,10);
}
export function alertText(items,now=Date.now()){
 const lines=items.map(([,n])=>(n.kind==="resolved"?"✅ ISSUE RESOLVED":"🚨 SYSTEM ALERT")+"\n"+n.title+"\n"+n.detail);
 return "A.S. INFOTECH | HEALTH MONITOR\n━━━━━━━━━━━━━━\n"+lines.join("\n──────────────\n")+"\n"+new Intl.DateTimeFormat("en-IN",{timeZone:"Asia/Kolkata",dateStyle:"medium",timeStyle:"short"}).format(new Date(now))+" IST";
}

// One summary per India-local clock hour. Claim before calling Telegram so
// concurrent callers or an uncertain network outcome cannot send duplicates.
export function healthHour(now=Date.now()){
 return new Date(now+330*60000).toISOString().slice(0,13);
}
export function claimHourlyHealth(snapshot,observations,now=Date.now()){
 if(!observations.some(x=>x.key==="service:telegram"&&x.ok))return false;
 const bucket=healthHour(now);
 if(snapshot.hourlyReport?.bucket>=bucket)return false;
 snapshot.hourlyReport={bucket,attemptAt:stamp(now),deliveredAt:""};
 return true;
}
export function hourlyHealthText(snapshot,observations,now=Date.now(),presence=null){
 const view=healthView(snapshot,now);
 const state=view.state==="healthy"?"🟢 SYSTEM HEALTHY":view.state==="alert"?"🔴 SYSTEM ALERT":"🟡 HEALTH UNVERIFIED";
 const checks=observations.filter(x=>x.key.startsWith("service:")).map(x=>(x.ok?"✅ ":"❌ ")+x.title+": "+(x.ok?"OK":"FAILED"));
 const labels=[["scan:bgl","BGL delivery check"],["scan:sync","Sync / delivery check"],["scan:sheet","Sheet backup receipt check"]];
 const scans=labels.map(([key,label])=>{const check=observations.find(x=>x.key===key);const incidents=Object.keys(snapshot.active||{}).some(k=>key==="scan:bgl"?k.startsWith("bgl:"):key==="scan:sync"?k.startsWith("signal:"):k.startsWith("sheet:daily:"));return (check?.ok&&!incidents?"✅ ":check||incidents?"⚠️ ":"⏳ ")+label+": "+(incidents?"ISSUE DETECTED":check?.ok?"CHECKED":check?"CHECK FAILED":"UNVERIFIED");});
 return "A.S. INFOTECH | HOURLY HEALTH REPORT\n━━━━━━━━━━━━━━\n"+state+"\n"+checks.concat(scans).join("\n")+"\nActive issues: "+view.issues.length+"\nChecked: "+new Intl.DateTimeFormat("en-IN",{timeZone:"Asia/Kolkata",dateStyle:"medium",timeStyle:"short"}).format(new Date(now))+" IST\nOffline-only phone entries are verified after reconnecting."+staffPresenceText(presence);
}

// Presence is App contact, not handset surveillance. No customer data,
// device identifiers, location, phone number or network IP are retained.
export const STAFF_PRESENCE_WINDOW=5*60000;
export const STAFF_PRESENCE_WRITE_GAP=75*1000;
export function staffPresenceAdvance(previous,now=Date.now()){
 const last=Date.parse(previous?.lastSeenAt||""),since=Date.parse(previous?.onlineSince||"");
 if(Number.isFinite(last)&&now<=last)return {write:false,newlyOnline:false,value:previous};
 const fresh=Number.isFinite(last)&&now-last<=STAFF_PRESENCE_WINDOW&&Number.isFinite(since)&&since<=last;
 if(fresh&&now-last<STAFF_PRESENCE_WRITE_GAP)return {write:false,newlyOnline:false,value:previous};
 return {write:true,newlyOnline:!fresh,value:{status:"observed",lastSeenAt:stamp(now),onlineSince:fresh?previous.onlineSince:stamp(now)}};
}
const when=v=>{const d=new Date(v);return Number.isFinite(+d)?new Intl.DateTimeFormat("en-IN",{timeZone:"Asia/Kolkata",dateStyle:"short",timeStyle:"short"}).format(d)+" IST":"Not yet observed";};
export function staffPresenceClassify(value,now=Date.now()){
 const last=Date.parse(value?.lastSeenAt||""),since=Date.parse(value?.onlineSince||"");
 if(!Number.isFinite(last)||last>now+30000)return {state:"unknown",time:""};
 if(now-last>STAFF_PRESENCE_WINDOW)return {state:"offline",time:value.lastSeenAt};
 if(!Number.isFinite(since)||since>last)return {state:"unknown",time:""};
 return {state:"online",time:value.onlineSince};
}
export function staffOnlineText(staff,since){
 return "🟢 A.S. INFOTECH | STAFF ONLINE\n━━━━━━━━━━━━━━\nName: "+cleanHealthLabel(staff.name)+"\nBranch: "+cleanHealthLabel(staff.branchName||staff.branch)+"\nOnline since: "+when(since)+"\nApp connection observed by server.";
}
export function staffPresenceText(presence){
 if(!presence?.verified)return "\n\nSTAFF APP STATUS: UNVERIFIED";
 const rows=presence.rows||[],groups=[["online","🟢 ONLINE"],["offline","⚪ OFFLINE / INACTIVE"],["unknown","⚪ NOT YET OBSERVED"]];
 let text="\n\nSTAFF APP STATUS · "+rows.length+" ACTIVE ACCOUNTS";
 let remaining=0;for(const [state,label] of groups){const members=rows.filter(x=>x.state===state);text+="\n"+label+": "+members.length;
  for(const row of members){const line="\n• "+cleanHealthLabel(row.name)+" · "+cleanHealthLabel(row.branch)+(state==="online"?" · Since "+when(row.time):state==="offline"?" · Last seen "+when(row.time):"");
   if(text.length+line.length<2200)text+=line;else remaining++;
  }
 }
 if(remaining)text+="\n+"+remaining+" more staff";
 return text+"\nOnline = App contact within 5 minutes; offline = no recent contact, not phone power status.";
}
