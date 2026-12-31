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
   response=await fetcher("https://api.telegram.org/bot"+bot+"/"+method,{method:"POST",body:form,signal:AbortSignal.timeout(45000)});
  }catch(error){return {status:"unknown",method,reason:["TimeoutError","AbortError"].includes(error?.name)?"telegram_timeout":"telegram_transport_error"};}
  try{data=await response.json();}catch{return {status:"unknown",method,code:Number(response.status)||0,reason:"telegram_non_json_response"};}
  if(response.ok&&data?.ok===true&&Number.isSafeInteger(data.result?.message_id))return {status:"sent",method,messageId:data.result.message_id};
  // Only an explicit rejection confirms no message was sent. A timeout or
  // ambiguous server response is not retried, to avoid duplicate notices.
  if(data?.ok===false&&response.status>=400&&response.status<500)
   return {status:"rejected",method,code:response.status,reason:"telegram_explicit_rejection",retryAfter:Number(data.parameters?.retry_after)||0};
  return {status:"unknown",method,code:Number(response.status)||0,reason:response.ok?"telegram_receipt_missing":"telegram_unconfirmed_http"};
 }
 // The same original image or PDF and caption are sent for every Staff.
 // Document transport preserves original bytes and skips Telegram photo processing.
 let method="sendDocument";
 let delivery=await attempt(method);
 if(delivery.status==="rejected"&&delivery.code===429&&delivery.retryAfter>0&&delivery.retryAfter<=5){
  await pause(delivery.retryAfter*1000);delivery=await attempt(method);
 }
 // If Telegram explicitly rejects a document, JPEG/PNG may use photo transport.
 // Never try a second media request after an ambiguous response.
 if(delivery.status==="rejected"&&delivery.code===400&&["image/jpeg","image/png"].includes(mime))delivery=await attempt("sendPhoto");
 await finish(delivery);
 return delivery;
}
