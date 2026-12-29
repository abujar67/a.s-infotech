// Read-only Staff diagnostics. Return booleans/statuses, never records or credentials.
export async function probeStaffDatabase(db,accountId){
 const probes=[
  ["entries",()=>db.from("app_records").select("record_id",{head:true}).eq("collection","entries").eq("staff_id",accountId).limit(1)],
  ["payments",()=>db.from("app_records").select("record_id",{head:true}).eq("collection","payments").eq("staff_id",accountId).limit(1)],
  ["profile",()=>db.from("app_profiles").select("account_id",{head:true}).eq("account_id",accountId).limit(1)],
  ["sessions",()=>db.from("app_sessions").select("account_id",{head:true}).eq("account_id",accountId).limit(1)],
  ["credentials",()=>db.from("app_auth_credentials").select("credential_id",{head:true}).eq("account_id",accountId).limit(1)],
  ["audit",()=>db.from("app_audit_log").select("id",{head:true}).eq("actor_account_id",accountId).limit(1)],
  ["meta",()=>db.from("app_meta").select("meta_key",{head:true}).eq("meta_key","staff_entry_lock:"+accountId).limit(1)],
  ["loginAttempts",()=>db.from("app_login_attempts").select("attempt_key",{head:true}).limit(1)]
 ];
 return Object.fromEntries(await Promise.all(probes.map(async ([name,probe])=>{
  try{const r=await probe();return [name,r?.error?.code==="42501"?"DENIED":r?.error?"FAILED":"READ OK"];}
  catch{return [name,"FAILED"];}
 })));
}
export async function verifyStaffConnections({driveConfigured,telegramConfigured,sheetsConfigured,driveCheck,telegramCheck,sheetsCheck}){
 const run=async(configured,fn)=>{
  if(!configured)return "NOT CONFIGURED";
  try{const value=await fn();return typeof value==="string"?value:value===true?"REACHABLE":"CHECK FAILED";}catch{return "CHECK FAILED";}
 };
 const [drive,telegram,sheets]=await Promise.all([run(driveConfigured,driveCheck),run(telegramConfigured,telegramCheck),run(sheetsConfigured,sheetsCheck)]);
 return {drive,telegram,sheets,checkedAt:new Date().toISOString()};
}
export async function verifyTelegramChat({env,fetcher=fetch}){
 const bot=String(env("TELEGRAM_BOT_TOKEN")||"").trim(),chat=String(env("TELEGRAM_CHAT_ID")||"").trim();
 if(!bot||!chat)return false;
 const r=await fetcher("https://api.telegram.org/bot"+bot+"/getChat?"+new URLSearchParams({chat_id:chat}),{signal:AbortSignal.timeout(4000)});
 if(!r.ok)return false;
 const data=await r.json();
 return data?.ok===true&&!!data.result?.id;
}
