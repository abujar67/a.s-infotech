import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import vm from "node:vm";
import { BGL_UPLOAD_START, BglUploadError, validateBglRow, identifyBglMime, makeBglDrive, readStaffBglRaw, uploadStaffBgl } from "../supabase/functions/app-api/bgl-drive.mjs";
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
 const backgroundContext={BG_API:"https://test.invalid/upload",BG_KEY:"fixture-key",AbortController,setTimeout,clearTimeout,
  self:{AsStaffBackgroundSync:{flush:async({upload})=>await upload("bgl-test",{file:photo,name:"fixture.jpg"},"fixture-session")}},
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
