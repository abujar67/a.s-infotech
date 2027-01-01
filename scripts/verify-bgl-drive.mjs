import assert from "node:assert/strict";
import {newDeliveryJob,processBglDelivery,dueDelivery,confirmNewBglDelivery,matchVerifiedReceipt,verifiedJobOwnerMatches} from "../supabase/functions/app-api/bgl-telegram-outbox.mjs";
import {deliverVerifiedBglSlip,waitForBglSlip} from "../supabase/functions/app-api/bgl-telegram.mjs";
import {readFileSync} from "node:fs";
import vm from "node:vm";
import { BGL_UPLOAD_START, BglUploadError, validateBglRow, identifyBglMime, makeBglDrive, readStaffBglRaw, readStaffBglJson, uploadStaffBgl } from "../supabase/functions/app-api/bgl-drive.mjs";
const user={id:"staff-A",role:"STAFF",bankName:"Union Bank of India",branchName:"SURI",mobileNumber:"9000000000"};
const photo=new Blob([new Uint8Array([255,216,255,224,0,4,1,2,3,4,255,217])],{type:"image/jpeg"});
Object.defineProperty(photo,"name",{value:"fixture.jpg"});

const rawRequest=(entryId="bgl-test",blob=photo,extra={})=>new Request("https://test.invalid/upload",{
 method:"POST",
 headers:{"Content-Type":"application/octet-stream","X-BGL-Upload":"1",
  "X-BGL-Entry-ID":encodeURIComponent(entryId),
  "X-BGL-File-Name":encodeURIComponent("fixture.jpg"),...extra},
 body:blob
});
const rawUpload=await readStaffBglRaw(rawRequest());
// Exercise the exact route contract (the multipart and binary parsers must return identical fields).
assert.equal(rawUpload.action,"staffBglDriveUpload");
assert.equal(rawUpload.entryId,"bgl-test");
assert.equal(rawUpload.file.name,"fixture.jpg");
assert.equal(rawUpload.file.size,photo.size);
assert.deepEqual([...new Uint8Array(await rawUpload.file.arrayBuffer())],[...new Uint8Array(await photo.arrayBuffer())]);
await assert.rejects(()=>readStaffBglRaw(rawRequest("",photo,{"X-BGL-Entry-ID":""})),e=>e instanceof BglUploadError&&e.status===400);
await assert.rejects(()=>readStaffBglRaw(rawRequest("bgl-test",new Blob([]))),e=>e instanceof BglUploadError&&e.status===400);
await assert.rejects(()=>readStaffBglRaw(rawRequest("bgl-test",new Blob([new Uint8Array(5*1024*1024+1)]))),e=>e instanceof BglUploadError&&e.status===413);
await assert.rejects(()=>readStaffBglRaw(rawRequest("bgl-test",photo,{"Content-Type":"multipart/form-data"})),e=>e instanceof BglUploadError&&e.status===400);
const initial={record_id:"bgl-test",staff_id:user.id,bank_name:user.bankName,branch_name:user.branchName,record_type:"bgl",created_at:"2026-12-28T10:05:00Z",updated_at:"v1",payload_json:{id:"bgl-test",type:"bgl",staffId:user.id,bankName:user.bankName,branchName:user.branchName,bglAmount:100,bglDeposit:80,slipName:"fixture.jpg"}};
assert.equal(identifyBglMime(new Uint8Array(await photo.arrayBuffer()))[0],"image/jpeg");
assert.throws(()=>identifyBglMime(new Uint8Array([1,2,3,4])),BglUploadError);
assert.throws(()=>validateBglRow(initial,{...user,id:"other",mobileNumber:"9000000001"},"bgl-test"),e=>e.status===403);
assert.throws(()=>validateBglRow(initial,{...user,branchName:"BAZAR"},"bgl-test"),e=>e.status===403);
assert.equal(validateBglRow({...initial,bank_name:"UBI",branch_name:"SURI Branch"},user,"bgl-test").id,"bgl-test");
assert.throws(()=>validateBglRow({...initial,bank_name:"Union Bank"},user,"bgl-test"),e=>e.status===403);
assert.throws(()=>validateBglRow({...initial,created_at:"2026-12-27T23:59:59Z"},user,"bgl-test"),e=>e.status===409);
assert.throws(()=>validateBglRow(null,user,"bgl-test"),e=>e.status===409);
assert.throws(()=>validateBglRow({...initial,payload_json:{...initial.payload_json,type:"bank"}},user,"bgl-test"),e=>e.status===409);
let current=structuredClone(initial),uploads=0,commits=0,seq=0,conflictOnce=true,meta=new Map();
const actualDriveFiles=new Map();
const drive={rootId:"private-root",token:async()=>{},generateId:async()=>"fixture-id-"+(++seq),folder:async(parent,name)=>parent+"/"+name,upload:async(args)=>{assert.equal(args.bytes.length,photo.size);assert.equal(args.mime,"image/jpeg");if(!actualDriveFiles.has(args.fileId)){uploads++;actualDriveFiles.set(args.fileId,args.hash)}assert.equal(actualDriveFiles.get(args.fileId),args.hash);return {fileId:args.fileId,url:"https://drive.google.com/file/d/"+args.fileId+"/view",name:args.name}}};
const reserve=async(key,expected,generate)=>{if(meta.has(key)){const v=meta.get(key);for(const [k,x] of Object.entries(expected))assert.equal(v[k],x);return v;}const v={...expected,id:await generate()};meta.set(key,v);return v};
const readRow=async()=>structuredClone(current);
const commitMetadata=async(row,next)=>{commits++;if(conflictOnce){conflictOnce=false;current={...current,updated_at:"v2",payload_json:{...current.payload_json,bglAmount:120,adminNote:"concurrent edit"}};return false;}assert.equal(row.updated_at,current.updated_at);current={...current,payload_json:next,updated_at:"v3"};return true;};
const request={id:rawUpload.entryId,file:rawUpload.file,user,readRow,reserve,commitMetadata,drive};
const first=await uploadStaffBgl(request);
assert.equal(uploads,1);assert.equal(commits,2);assert.equal(current.payload_json.bglAmount,120);assert.equal(current.payload_json.bglDeposit,80);assert.equal(current.payload_json.adminNote,"concurrent edit");assert.equal(current.payload_json.bglPhotoFileId,first.fileId);assert.equal(current.payload_json.bglPhotoHash.length,64);assert.ok(!JSON.stringify(current).includes("base64"));
assert.deepEqual(await uploadStaffBgl(request),first);assert.equal(uploads,1);
const secondPhoto=new Blob([new Uint8Array([255,216,255,225,5,255,217])],{type:"image/jpeg"});
await assert.rejects(()=>uploadStaffBgl({...request,file:secondPhoto}),e=>e.status===409);
current=structuredClone(initial);meta.clear();actualDriveFiles.clear();uploads=0;
await assert.rejects(()=>uploadStaffBgl({...request,commitMetadata:async()=>false}),e=>e.status===409);
assert.equal(uploads,1);assert.equal(current.payload_json.bglPhotoFileId,undefined);
await uploadStaffBgl({...request,commitMetadata:async(row,next)=>{current={...row,payload_json:next,updated_at:"v2"};return true;}});
assert.equal(uploads,1,"Retry must reuse the reserved Drive file after failed database acknowledgement");
console.log("BGL Drive: raw binary request, owner/branch/cutoff, MIME, idempotent ID, concurrent edit CAS, no binary persistence and retry checks passed.");

 // Run the real background upload function with a fake authenticated API,
 // and pass its actual request through the backend parser. No live data.
 const swSource=readFileSync(new URL("../www/sw.js",import.meta.url),"utf8");
 const section=swSource.slice(swSource.indexOf("async function bgRequest("),swSource.indexOf('self.addEventListener("sync"'));
 let backgroundRequests=0;
 const transportContext={AbortController,setTimeout,clearTimeout,Response,Uint8Array,btoa};
 vm.runInNewContext(readFileSync(new URL("../www/background-sync.js",import.meta.url),"utf8"),transportContext);
 const transport=transportContext.AsStaffBackgroundSync;
 const backgroundContext={BG_API:"https://test.invalid/upload",BG_KEY:"fixture-key",AbortController,setTimeout,clearTimeout,
  self:{AsStaffBackgroundSync:{flush:async({upload})=>await upload("bgl-test",{file:photo,name:"fixture.jpg"},"fixture-session"),uploadBglPhoto:args=>transport.uploadBglPhoto({...args,fetcher:backgroundContext.fetch})}},
  fetch:async(url,opts)=>{
   backgroundRequests++;
   assert.equal(opts.headers.Authorization,"Bearer fixture-session");
   assert.equal(opts.headers["X-BGL-Upload"],"1");
   const parsed=await readStaffBglRaw(new Request(url,opts));
   assert.equal(parsed.action,"staffBglDriveUpload");
   assert.equal(parsed.entryId,"bgl-test");
   assert.deepEqual([...new Uint8Array(await parsed.file.arrayBuffer())],[...new Uint8Array(await photo.arrayBuffer())]);
   return new Response(JSON.stringify({success:true,fileId:"fixture-id",url:"https://test.invalid/file"}),{status:200});
  }
 };
 await vm.runInNewContext(section+"\nflushStaffBackground();",backgroundContext);
 assert.equal(backgroundRequests,1);
 console.log("BGL background binary request reached the backend parser with matching action and entry ID.");
 // WebKit's observed TypeError becomes a standard authenticated JSON upload,
 // with the exact original bytes and record ID, not a second new Entry.
 let calls=[];
 const input={url:"https://test.invalid/upload",key:"fixture-key",token:"fixture-session",id:"bgl-test",name:"fixture.jpg",file:photo};
 const result=await transport.uploadBglPhoto({...input,fetcher:async(_url,opts)=>{
  calls.push(opts.headers["Content-Type"]);
  if(calls.length===1)throw new TypeError("Load failed");
  assert.equal(opts.headers.Authorization,"Bearer fixture-session");assert.equal(opts.headers["X-BGL-Upload"],undefined);
  const b=JSON.parse(opts.body);assert.equal(b.action,"staffBglDriveUpload");assert.equal(b.sessionToken,"fixture-session");
  const decoded=readStaffBglJson(b.data);assert.equal(decoded.entryId,"bgl-test");assert.equal(decoded.file.name,"fixture.jpg");
  assert.deepEqual([...new Uint8Array(await decoded.file.arrayBuffer())],[...new Uint8Array(await photo.arrayBuffer())]);
  return new Response(JSON.stringify({success:true,fileId:"same-id",url:"https://test.invalid/file",telegramStatus:"sent"}),{status:200});
 }});
 assert.deepEqual(calls,["application/octet-stream","application/json"]);assert.equal(result.fileId,"same-id");
 assert.throws(()=>readStaffBglJson({entryId:"bgl-test",base64:"invalid!"}),e=>e.status===400);
 assert.throws(()=>readStaffBglJson({entryId:"bgl-test",base64:"AAAA".repeat(Math.ceil(5*1024*1024/3)+1)}),e=>e.status===400);
 calls=[];await assert.rejects(()=>transport.uploadBglPhoto({...input,fetcher:async(_url,opts)=>{calls.push(opts.headers["Content-Type"]);return new Response(JSON.stringify({success:false,message:"Scope denied"}),{status:403});}}),e=>e.status===403);
 assert.equal(calls.length,1); // no fallback for explicit authentication/scope rejection
 calls=[];await transport.uploadBglPhoto({...input,preferJson:true,fetcher:async(_url,opts)=>{calls.push(opts.headers["Content-Type"]);return new Response(JSON.stringify({success:true,fileId:"same-id",url:"https://test.invalid/file"}),{status:200});}});
 assert.deepEqual(calls,["application/json"]); // previously failed raw skips repeating the failed path

 console.log("WebKit LOAD FAILED: shared byte-buffer raw/JSON fallback reaches authenticated parser with identical bytes; no fallback on explicit rejection.");
 // Real Cloudflare handler, fixed upstream and exact authenticated raw body.
 const relayCode=readFileSync(new URL("../functions/api/bgl-upload.js",import.meta.url),"utf8").replaceAll("export ","");
 const relayCtx={Response,Uint8Array,AbortSignal,fetch:()=>{throw Error("Unexpected real fetch")}};
 const relay=vm.runInNewContext(relayCode+"\nrelayBgl;",relayCtx);
 const relayUrl="https://a-s-infotech.pages.dev/api/bgl-upload";
 calls=[];
 const viaRelay=await transport.uploadBglPhoto({...input,relayUrl,fetcher:async(url,opts)=>{
   calls.push(url);assert.equal(url,relayUrl);
   return relay(new Request(url,opts),async(upstream,forward)=>{
     assert.equal(upstream,"https://fnscrxtgnwaclemzceyl.supabase.co/functions/v1/app-api");
     assert.equal(forward.redirect,"manual");assert.equal(forward.headers.Authorization,"Bearer fixture-session");
     const parsed=await readStaffBglRaw(new Request(upstream,forward));assert.equal(parsed.entryId,"bgl-test");
     assert.deepEqual([...new Uint8Array(await parsed.file.arrayBuffer())],[...new Uint8Array(await photo.arrayBuffer())]);
     return new Response(JSON.stringify({success:true,fileId:"fixture-id",url:"https://test.invalid/file",telegramStatus:"sent"}),{status:200});
   });
 }});
 assert.equal(viaRelay.fileId,"fixture-id");assert.deepEqual(calls,[relayUrl]);
 const denied=await relay(new Request(relayUrl,{method:"POST",body:photo}),()=>{throw Error("Unauthenticated request forwarded");});assert.equal(denied.status,401);
 calls=[];await transport.uploadBglPhoto({...input,relayUrl,fetcher:async(url,opts)=>{calls.push(url);if(url===relayUrl)return new Response("unavailable",{status:404});return new Response(JSON.stringify({success:true,fileId:"same-id",url:"https://test.invalid/file"}),{status:200});}});
 assert.deepEqual(calls,[relayUrl,input.url]);
 calls=[];await assert.rejects(()=>transport.uploadBglPhoto({...input,relayUrl,fetcher:async(url)=>{calls.push(url);return new Response(JSON.stringify({success:false,message:"Scope denied"}),{status:403});}}),e=>e.status===403);assert.deepEqual(calls,[relayUrl]);
 const route=JSON.parse(readFileSync(new URL("../www/_routes.json",import.meta.url),"utf8"));assert.deepEqual(route.include,["/api/bgl-upload"]);
 console.log("Same-origin BGL relay: fixed upstream, exact original bytes and token, no unauthenticated forwarding, fallback only on transport failure.");

 // Telegram integration: only newly queued Staff slips defer entry text.
 const newSlip={type:"bgl",slipName:"fixture.jpg",timestamp:"2026-12-29T10:00:00Z"};
 assert.equal(waitForBglSlip(newSlip,BGL_UPLOAD_START),true);
 assert.equal(waitForBglSlip({...newSlip,slipData:"data:image/jpeg;base64,fixture"},BGL_UPLOAD_START),false);
 assert.equal(waitForBglSlip({...newSlip,timestamp:"2026-12-27T10:00:00Z"},BGL_UPLOAD_START),false);
 assert.equal(waitForBglSlip({...newSlip,type:"bank"},BGL_UPLOAD_START),false);
 const apiSource=readFileSync(new URL("../supabase/functions/app-api/index.ts",import.meta.url),"utf8");
 assert.ok(apiSource.indexOf("const result=await uploadStaffBgl")<apiSource.indexOf("const job=await ensureBglTelegramJob(db,id,result.fileId,receipt)"));
 assert.ok(apiSource.includes("await scheduleBglTelegramDrain(db)")&&apiSource.includes("confirmNewBglDelivery(()=>runBglTelegramJob(db,job,receipt))"));
 assert.ok(apiSource.includes("if(!waitForBglSlip(value,BGL_UPLOAD_START)){const sent=await sendEntryNotification"));
 const bytes=new Uint8Array(await photo.arrayBuffer()),saved=[],requests=[];
 let claimed=false;
 const base={env:key=>key==="TELEGRAM_BOT_TOKEN"?"fixture-bot":"fixture-chat",bytes,mime:"image/jpeg",name:"fixture.jpg",caption:"BGL amount: ₹100",
 claim:async()=>{if(claimed)return false;claimed=true;return true;},finish:async state=>saved.push(state),
 fetcher:async(url,opts)=>{
  requests.push(url.split("/").at(-1));assert.equal(opts.body.get("chat_id"),"fixture-chat");assert.equal(opts.body.get("caption"),"BGL amount: ₹100");
  const file=opts.body.get(url.endsWith("sendPhoto")?"photo":"document");
  assert.deepEqual([...new Uint8Array(await file.arrayBuffer())],[...bytes]);
  return new Response(JSON.stringify({ok:true,result:{message_id:123}}),{status:200});
 }};
 const deliveries=await Promise.all([deliverVerifiedBglSlip(base),deliverVerifiedBglSlip(base)]);
 assert.equal(requests.join(","),"sendDocument");
 assert.deepEqual(deliveries.map(x=>x.status).sort(),["already_claimed","sent"]);
 assert.equal(saved[0].messageId,123);
 claimed=false;requests.length=0;
 const fallback=await deliverVerifiedBglSlip({...base,fetcher:async(url,opts)=>{
 const method=url.split("/").at(-1);requests.push(method);
 if(method==="sendDocument")return new Response(JSON.stringify({ok:false,error_code:400}),{status:400});
 assert.ok(opts.body.get("photo"));return new Response(JSON.stringify({ok:true,result:{message_id:124}}),{status:200});
 }});
 assert.equal(fallback.status,"sent");assert.equal(requests.join(","),"sendDocument,sendPhoto");
 claimed=false;requests.length=0;
 const pdf=await deliverVerifiedBglSlip({...base,mime:"application/pdf",name:"fixture.pdf"});
 assert.equal(pdf.method,"sendDocument");
 claimed=false;let attempts=0;
 const unclear=await deliverVerifiedBglSlip({...base,fetcher:async()=>{attempts++;throw Error("timeout");}});
 assert.equal(unclear.status,"unknown");assert.equal(unclear.reason,"telegram_transport_error");assert.equal(attempts,1);
 assert.equal((await deliverVerifiedBglSlip(base)).status,"already_claimed");
 console.log("BGL Telegram: original multipart image/document caption, PDF attachment, explicit rejection photo fallback, concurrent claim and ambiguous-delivery deduplication verified; no real Telegram requests.");

 // Durable outbox retry and private Drive read, using synthetic fixture only.
 let outNow=Date.parse("2026-12-29T13:00:00Z"),seqOut=0,sendCalls=0,loadCalls=0;
 let outRow={meta_key:"fixture-outbox",meta_value:newDeliveryJob("bgl-test","fixture-id",outNow),updated_at:"0"};
 const cas=async(old,next)=>{if(old.updated_at!==outRow.updated_at||old.meta_value.status!==outRow.meta_value.status)return null;outRow={...outRow,meta_value:structuredClone(next),updated_at:String(++seqOut)};return structuredClone(outRow);};
 const validPhoto={bytes,mime:"image/jpeg",name:"fixture.jpg",caption:"BGL fixture"};
 const outDeps={cas,clock:()=>outNow,loadSlip:async()=>{loadCalls++;return validPhoto;},
  deliver:args=>deliverVerifiedBglSlip({...base,...args,fetcher:async()=>{sendCalls++;return new Response(JSON.stringify({ok:true,result:{message_id:125}}),{status:200});}})};
 // A crash or download error before the send retains the durable intent.
 assert.equal(await processBglDelivery({...outDeps,row:structuredClone(outRow),loadSlip:async()=>{throw Error("Drive temporarily offline");}}),"pre_send_retry");
 assert.equal(outRow.meta_value.status,"pending");assert.equal(sendCalls,0);assert.equal(dueDelivery(outRow.meta_value,outNow),false);
 outNow+=60000;
 const snapshotOut=structuredClone(outRow);
 await Promise.all([processBglDelivery({...outDeps,row:snapshotOut}),processBglDelivery({...outDeps,row:snapshotOut})]);
 assert.equal(sendCalls,1);assert.equal(outRow.meta_value.status,"sent");assert.equal(outRow.meta_value.messageId,125);
 // An explicit rejection can safely be retried. Unknown results cannot.
 outRow={...outRow,meta_value:newDeliveryJob("bgl-test2","fixture-id2",outNow),updated_at:String(++seqOut)};
 const rejected=await processBglDelivery({...outDeps,row:structuredClone(outRow),deliver:args=>deliverVerifiedBglSlip({...base,...args,fetcher:async()=>new Response(JSON.stringify({ok:false,error_code:403}),{status:403})})});
 assert.equal(rejected,"rejected");assert.equal(outRow.meta_value.status,"pending");assert.equal(outRow.meta_value.attempts,1);
 outNow+=60000;
 await processBglDelivery({...outDeps,row:structuredClone(outRow),deliver:args=>deliverVerifiedBglSlip({...base,...args,fetcher:async()=>{throw Error("ambiguous");}})});
 assert.equal(outRow.meta_value.status,"unknown");assert.equal(dueDelivery(outRow.meta_value,outNow+86400000),false);
 const fileHash=[...new Uint8Array(await crypto.subtle.digest("SHA-256",bytes))].map(x=>x.toString(16).padStart(2,"0")).join("");
 const mockDrive=makeBglDrive({env:()=> "fixture-secret",rootId:"root",fetcher:async url=>{
  if(String(url).includes("oauth2.googleapis.com"))return new Response(JSON.stringify({access_token:"fixture-access"}),{status:200});
  if(String(url).includes("alt=media"))return new Response(bytes,{status:200});
  return new Response(JSON.stringify({id:"fixture-id",parents:["fixture-folder"],size:String(bytes.length),appProperties:{bglSha256:fileHash},name:"fixture.jpg"}),{status:200});
 }});
 await mockDrive.token();
 const downloaded=await mockDrive.download({fileId:"fixture-id",folderId:"fixture-folder",hash:fileHash});
 assert.deepEqual([...downloaded.bytes],[...bytes]);assert.equal(downloaded.mime,"image/jpeg");
 await assert.rejects(()=>mockDrive.download({fileId:"fixture-id",folderId:"other-folder",hash:fileHash}),e=>e.status===409);
 console.log("BGL Telegram durable outbox: pre-send failure recovery, explicit rejection retry, unknown delivery hold, concurrent CAS and verified private Drive download passed.");

// A genuine uploaded receipt is common to account-ID and mobile-ID rows.
// The notification uses exactly the bytes and metadata after DB confirmation.
const receiptRows=[];
for(const fixtureUser of [user,{...user,id:"staff-B",mobileNumber:"9000000001",name:"B"}]){
 current={...structuredClone(initial),staff_id:fixtureUser===user?fixtureUser.id:fixtureUser.mobileNumber,
  payload_json:{...initial.payload_json,staffId:fixtureUser.id,staffName:fixtureUser.name||"A"}};
 meta.clear();actualDriveFiles.clear();
 const verified=[];
 const result=await uploadStaffBgl({...request,user:fixtureUser,onVerifiedReceipt:r=>verified.push(r)});
 assert.equal(verified.length,1);
 const r=verified[0];assert.equal(r.owner,fixtureUser.id);assert.equal(r.value.bglPhotoFileId,result.fileId);
 assert.equal(r.fileId,result.fileId);assert.deepEqual([...r.bytes],[...bytes]);
 assert.equal(matchVerifiedReceipt(newDeliveryJob(r.recordId,r.fileId,outNow),r),r);
 assert.throws(()=>matchVerifiedReceipt(newDeliveryJob("different",r.fileId,outNow),r));
 receiptRows.push(r);
}
current=structuredClone(initial);meta.clear();actualDriveFiles.clear();
let confirmedAfterFailure=false;
await assert.rejects(()=>uploadStaffBgl({...request,commitMetadata:async()=>false,onVerifiedReceipt:()=>{confirmedAfterFailure=true;}}));
assert.equal(confirmedAfterFailure,false);
let releaseDelivery,registered;
const hold=new Promise(resolve=>{releaseDelivery=resolve;});
let finished=false;
const run=confirmNewBglDelivery(async()=>{await hold;return "sent";},{waitUntil:promise=>{registered=promise;}}).then(result=>{finished=true;return result;});
await Promise.resolve();assert.ok(registered);assert.equal(finished,false);
releaseDelivery();assert.equal(await run,"sent");await registered;
assert.equal(await confirmNewBglDelivery(async()=>"sent",{waitUntil(){throw Error("runtime unavailable");}}),"sent");
console.log("Common server BGL receipt path: both staff identity formats, exact photo bytes, no unconfirmed delivery, and awaited runtime delivery verified.");

assert.equal(verifiedJobOwnerMatches({},user.id,user.id),true);
assert.equal(verifiedJobOwnerMatches({},receiptRows[1].recordOwner,receiptRows[1].owner),false);
const aliasProof={verifiedOwner:receiptRows[1].owner,verifiedRecordOwner:receiptRows[1].recordOwner};
assert.equal(verifiedJobOwnerMatches(aliasProof,receiptRows[1].recordOwner,receiptRows[1].owner),true);
assert.equal(verifiedJobOwnerMatches(aliasProof,"wrong-user",receiptRows[1].owner),false);
assert.equal(verifiedJobOwnerMatches(aliasProof,receiptRows[1].recordOwner,"wrong-reservation"),false);
