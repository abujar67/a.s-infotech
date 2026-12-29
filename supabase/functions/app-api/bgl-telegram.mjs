// Telegram delivery for a verified, current private BGL slip.
// The caller supplies only the server-validated bytes and configured chat.
// A unique durable claim prevents duplicate sends on foreground/worker retry.
export function waitForBglSlip(value,cutoff){
 const v=value||{},kind=String(v.type||"").toLowerCase();
 if(kind!=="bgl"||v.slipData||v.slipImage||v.slipBase64)return false;
 const name=String(v.slipName||"").trim();
 const at=Date.parse(String(v.timestamp||""));
 return Boolean(name&&!/^no slip attached$/i.test(name)&&Number.isFinite(at)&&at>=Date.parse(cutoff));
}

export async function deliverVerifiedBglSlip({env,fetcher=fetch,claim,finish,bytes,mime,name,caption,pause=ms=>new Promise(r=>setTimeout(r,ms))}){
 const bot=String(env("TELEGRAM_BOT_TOKEN")||"").trim(),chat=String(env("TELEGRAM_CHAT_ID")||"").trim();
 if(!bot||!chat)return {status:"not_configured"};
 if(!(bytes instanceof Uint8Array)||!bytes.length||bytes.length>5*1024*1024)return {status:"invalid_file"};
 if(!await claim())return {status:"already_claimed"};
 const label=String(caption||"").slice(0,1024);
 const filename=String(name||"BGL-slip").replace(/[\u0000-\u001f\u007f/\\]/g,"_").slice(0,160)||"BGL-slip";
 async function attempt(method){
  const field=method==="sendPhoto"?"photo":"document";
  const form=new FormData();form.append("chat_id",chat);form.append("caption",label);
  form.append(field,new Blob([bytes],{type:mime}),filename);
  let response,data;
  try{
   response=await fetcher("https://api.telegram.org/bot"+bot+"/"+method,{method:"POST",body:form,signal:AbortSignal.timeout(30000)});
   data=await response.json();
  }catch{return {status:"unknown",method};}
  if(response.ok&&data?.ok===true&&Number.isSafeInteger(data.result?.message_id))return {status:"sent",method,messageId:data.result.message_id};
  // Only an explicit rejection confirms no message was sent. A timeout or
  // ambiguous server response is not retried, to avoid duplicate notices.
  if(data?.ok===false&&response.status>=400&&response.status<500)
   return {status:"rejected",method,code:response.status,retryAfter:Number(data.parameters?.retry_after)||0};
  return {status:"unknown",method};
 }
 let method=["image/jpeg","image/png"].includes(mime)?"sendPhoto":"sendDocument";
 let delivery=await attempt(method);
 if(delivery.status==="rejected"&&delivery.code===429&&delivery.retryAfter>0&&delivery.retryAfter<=5){
  await pause(delivery.retryAfter*1000);delivery=await attempt(method);
 }
 // Telegram may reject a very wide/narrow image. An explicit 400 means
 // no photo was delivered, so attaching the original document is safe.
 if(delivery.status==="rejected"&&delivery.code===400&&method==="sendPhoto")delivery=await attempt("sendDocument");
 await finish(delivery);
 return delivery;
}
