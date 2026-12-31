// Authenticated BGL slip uploads. Bytes go only to private Google Drive,
// never to app_records, Sheets, logs or app_meta. Drive IDs are reserved
// before creation so a lost response or parallel retry cannot duplicate files.
export const BGL_UPLOAD_START="2026-12-28T10:04:48.000Z";
const LIMIT=5*1024*1024, FOLDER="application/vnd.google-apps.folder";
const clean=v=>String(v??"").trim(), norm=v=>clean(v).replace(/\s+/g," ").toLowerCase();
const bank=v=>{const n=norm(v).replace(/[^a-z0-9]+/g,"").replace(/^the/,"");return n==="ubi"?"unionbankofindia":n;};
const branch=v=>norm(v).replace(/[._-]+/g," ").replace(/\s+branch$/i,"").trim();
const phone=v=>/^\+?(?:91)?\d{10}$/.test(clean(v).replace(/[\s()-]/g,""))?clean(v).replace(/\D/g,"").slice(-10):"";
const digest=async bytes=>[...new Uint8Array(await crypto.subtle.digest("SHA-256",bytes))].map(n=>n.toString(16).padStart(2,"0")).join("");
const hashText=s=>digest(new TextEncoder().encode(s));
export class BglUploadError extends Error{constructor(message,status=400){super(message);this.status=status;}}
const reject=(message,status=400)=>{throw new BglUploadError(message,status)};
export function validateBglRow(row,user,id){
 if(!row||row.record_id!==id)reject("BGL entry has not reached Supabase. Retry Entry Sync first.",409);
 const v=row.payload_json||{},owner=clean(row.staff_id||v.staffId||v.staffMobileNumber);
 if(user?.role!=="STAFF"||!owner||!(owner===clean(user.id)||(phone(owner)&&phone(user.mobileNumber)&&phone(owner)===phone(user.mobileNumber))))reject("BGL upload is not permitted for this Staff account.",403);
 const rb=bank(row.bank_name||v.bankName||v.bank),rbr=branch(row.branch_name||v.branchName||v.branch);
 if(!rb||!rbr||rb!==bank(user.bankName||user.bank)||rbr!==branch(user.branchName||user.branch))reject("BGL upload is not permitted for this bank or branch.",403);
 if(norm(v.type||row.record_type)!=="bgl"||v.isLegacy===true||!row.updated_at)reject("Only a confirmed current BGL entry can receive a slip.",409);
 if(!Number.isFinite(Date.parse(row.created_at))||Date.parse(row.created_at)<Date.parse(BGL_UPLOAD_START))reject("Earlier BGL photographs are retained on the device and are not uploaded.",409);
 return v;
}
export function identifyBglMime(bytes){
 const a=bytes,b=(...x)=>x.every((v,i)=>a[i]===v),str=(i,n)=>String.fromCharCode(...a.slice(i,i+n));
 if(b(0xff,0xd8,0xff))return ["image/jpeg","jpg"];
 if(b(0x89,0x50,0x4e,0x47,0x0d,0x0a,0x1a,0x0a))return ["image/png","png"];
 if(str(0,4)==="%PDF")return ["application/pdf","pdf"];
 if(str(0,4)==="RIFF"&&str(8,4)==="WEBP")return ["image/webp","webp"];
 if(str(0,6)==="GIF87a"||str(0,6)==="GIF89a")return ["image/gif","gif"];
 if(str(4,4)==="ftyp"&&["heic","heix","hevc","hevx","mif1","msf1"].includes(str(8,4)))return ["image/heic","heic"];
 reject("Unsupported slip file. Use a photograph or PDF.",415);
}
const safeName=s=>clean(s).replace(/[\u0000-\u001f\u007f/\\]/g,"_").slice(0,160);
const quote=s=>"'"+String(s).replaceAll("\\","\\\\").replaceAll("'","\\'")+"'";
const api="https://www.googleapis.com/drive/v3/files",up="https://www.googleapis.com/upload/drive/v3/files";
const fields="id,name,mimeType,size,parents,trashed,webViewLink,appProperties";
export function makeBglDrive({fetcher=fetch,env,rootId,checkTimeout=null}){
 let access="";
 async function token(){
  const client_id=env("GOOGLE_DRIVE_CLIENT_ID"),client_secret=env("GOOGLE_DRIVE_CLIENT_SECRET"),refresh_token=env("GOOGLE_DRIVE_REFRESH_TOKEN");
  if(!client_id||!client_secret||!refresh_token)reject("Google Drive connection is not configured. Contact Admin.",503);
  let r;try{r=await fetcher("https://oauth2.googleapis.com/token",{method:"POST",body:new URLSearchParams({client_id,client_secret,refresh_token,grant_type:"refresh_token"}),signal:AbortSignal.timeout(checkTimeout||12000)});}catch{reject("Google Drive authorization is temporarily unavailable.",502)}
  let result;try{result=await r.json()}catch{}
  if(!r.ok||!result?.access_token)reject("Google Drive authorization failed (HTTP "+r.status+"). Contact Admin.",502);
  access=String(result.access_token);
 }
 async function request(url,opts={},allowed=[]){
  let r;try{r=await fetcher(url,{...opts,headers:{Authorization:"Bearer "+access,...(opts.headers||{})},signal:AbortSignal.timeout(checkTimeout||25000)})}catch{reject("Google Drive request timed out. Saved slip remains pending.",502)}
  let v=null;try{v=await r.json()}catch{}
  if(allowed.includes(r.status))return {status:r.status,value:v};
  if(!r.ok||!v)reject("Google Drive request failed (HTTP "+r.status+"). Saved slip remains pending.",502);
  return {status:r.status,value:v};
 }
 const get=async id=>{const r=await request(api+"/"+encodeURIComponent(id)+"?"+new URLSearchParams({fields,supportsAllDrives:"true"}),{},[404]);return r.status===404?null:r.value};
 async function generateId(){
  const r=await request(api+"/generateIds?count=1&space=drive&type=files");
  const id=r.value?.ids?.[0];if(!/^[A-Za-z0-9_-]+$/.test(id||""))reject("Drive could not reserve a file ID.",502);return id;
 }
 async function lookupFolder(parent,name){
  let pageToken="",matches=[];
  for(let i=0;i<20;i++){
   const q=quote(parent)+" in parents and trashed = false and mimeType = "+quote(FOLDER);
   const params={q,fields:"nextPageToken,files(id,name,mimeType,parents,trashed)",pageSize:"100",supportsAllDrives:"true",includeItemsFromAllDrives:"true",...(pageToken?{pageToken}:{})};
   const {value}=await request(api+"?"+new URLSearchParams(params));
   matches.push(...(value.files||[]).filter(f=>norm(f.name)===norm(name)));
   pageToken=value.nextPageToken||"";if(!pageToken)break;if(i===19)reject("Drive folder search needs Admin review.",409);
  }
  if(matches.length>1)reject("More than one matching Drive folder exists. Contact Admin.",409);
  return matches[0]?.id||"";
 }
 const validFolder=(f,parent,name)=>f&&f.mimeType===FOLDER&&!f.trashed&&Array.isArray(f.parents)&&f.parents.includes(parent)&&norm(f.name)===norm(name);
 async function folder(parent,name,reserve){
  const found=await lookupFolder(parent,name);if(found)return found;
  const key="bgl.drive.folder."+await hashText(parent+"\0"+norm(name));
  const meta=await reserve(key,{parent,name:norm(name),kind:"folder"},generateId);
  let f=await get(meta.id);
  if(!f){
   const result=await request(api+"?"+new URLSearchParams({fields,supportsAllDrives:"true"}),{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({id:meta.id,name,mimeType:FOLDER,parents:[parent]})},[409]);
   f=result.status===409?await get(meta.id):result.value;
  }
  if(!validFolder(f,parent,name))reject("Drive folder could not be verified.",502);return meta.id;
 }
 async function upload({fileId,folderId,name,mime,bytes,hash}){
  const valid=v=>v&&v.id===fileId&&!v.trashed&&v.mimeType===mime&&Number(v.size)===bytes.length&&Array.isArray(v.parents)&&v.parents.includes(folderId)&&v.appProperties?.bglSha256===hash;
  let f=await get(fileId);
  if(!f){
   const boundary="asbgl_"+crypto.randomUUID().replaceAll("-","");
   const metadata={id:fileId,name,mimeType:mime,parents:[folderId],appProperties:{bglSha256:hash}};
   const body=new Blob(["--"+boundary+"\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n"+JSON.stringify(metadata)+"\r\n--"+boundary+"\r\nContent-Type: "+mime+"\r\n\r\n",bytes,"\r\n--"+boundary+"--\r\n"]);
   const result=await request(up+"?"+new URLSearchParams({uploadType:"multipart",fields,supportsAllDrives:"true"}),{method:"POST",headers:{"Content-Type":"multipart/related; boundary="+boundary},body},[409]);
   f=result.status===409?await get(fileId):result.value;if(!valid(f))f=await get(fileId);
  }
  if(!valid(f))reject("Drive did not confirm the complete photo. Saved slip remains pending.",502);
  return {fileId,url:"https://drive.google.com/file/d/"+encodeURIComponent(fileId)+"/view",name};
 }
 // Retrieve only a known verified private file, with the original hash
 // and reserved folder. Never use an arbitrary URL or public sharing.
 async function download({fileId,folderId,hash}){
  const meta=await get(fileId);
  const size=Number(meta?.size);
  if(!meta||meta.id!==fileId||meta.trashed||!meta.parents?.includes(folderId)||meta.appProperties?.bglSha256!==hash||!Number.isFinite(size)||size<1||size>LIMIT)reject("Private BGL file verification failed.",409);
  const response=await fetcher(api+"/"+encodeURIComponent(fileId)+"?alt=media&supportsAllDrives=true",{headers:{Authorization:"Bearer "+access},signal:AbortSignal.timeout(25000)});
  if(!response.ok||!response.body)reject("Private BGL file could not be read.",502);
  const reader=response.body.getReader(),chunks=[];let total=0;
  try{while(true){const {done,value}=await reader.read();if(done)break;total+=value.length;if(total>LIMIT){await reader.cancel();reject("BGL file exceeds limit.",413);}chunks.push(value);}}finally{reader.releaseLock();}
  const bytes=new Uint8Array(total);let offset=0;for(const c of chunks){bytes.set(c,offset);offset+=c.length;}
  if(total!==size||await digest(bytes)!==hash)reject("Private BGL file content does not match the saved slip.",409);
  return {bytes,name:meta.name,mime:identifyBglMime(bytes)[0]};
 }
 async function checkRoot(){
  const {value}=await request(api+"/"+encodeURIComponent(rootId)+"?"+new URLSearchParams({fields:"id,mimeType,trashed,capabilities(canAddChildren)",supportsAllDrives:"true"}));
  if(value?.id!==rootId||value.trashed||value.mimeType!==FOLDER)return "CHECK FAILED";
  return value.capabilities?.canAddChildren===true?"FOLDER ACCESS OK":value.capabilities?.canAddChildren===false?"FOLDER READ ONLY":"REACHABLE";
 }
 return {token,generateId,folder,upload,download,checkRoot,rootId};
}
// Transfer authenticated BGL binary bytes directly to bypass multipart
// boundary handling. Never persist raw images in the database or logs.
export async function readStaffBglRaw(req){
 const rejectRaw=(message,status=400)=>{throw new BglUploadError(message+". Saved photo remains pending.",status)};
 if(String(req.headers.get("content-type")||"").split(";")[0].trim().toLowerCase()!=="application/octet-stream")rejectRaw("Invalid BGL binary request");
 const encodedId=String(req.headers.get("x-bgl-entry-id")||""),encodedName=String(req.headers.get("x-bgl-file-name")||"BGL-slip");
 if(!encodedId||encodedId.length>512||encodedName.length>800)rejectRaw("Invalid BGL upload headers");
 let id,name;
 try{id=decodeURIComponent(encodedId);name=decodeURIComponent(encodedName)}catch{rejectRaw("Invalid BGL upload headers")}
 if(!id||id.length>200)rejectRaw("Invalid BGL entry reference");
 const declared=Number(req.headers.get("content-length")||0);
 if(Number.isFinite(declared)&&declared>LIMIT)rejectRaw("BGL photo exceeds 5 MB",413);
 if(!req.body)rejectRaw("BGL photo body missing");
 const reader=req.body.getReader(),chunks=[];
 let total=0;
 try{
  while(true){
   const {done,value}=await reader.read();
   if(done)break;
   total+=value.length;
   if(total>LIMIT){await reader.cancel();rejectRaw("BGL photo exceeds 5 MB",413)}
   chunks.push(value);
  }
 }finally{reader.releaseLock()}
 if(total<1)rejectRaw("BGL photo body missing");
 const bytes=new Uint8Array(total);let offset=0;
 for(const chunk of chunks){bytes.set(chunk,offset);offset+=chunk.length}
 return {action:"staffBglDriveUpload",entryId:id,file:{name:safeName(name)||"BGL-slip",size:total,
  arrayBuffer:async()=>bytes.buffer.slice(bytes.byteOffset,bytes.byteOffset+bytes.byteLength)}};
}

// JSON fallback uses the same authenticated upload and private receipt path;
// base64 is never persisted or logged. Enforce size before and after decoding.
export function readStaffBglJson(data){
 const id=clean(data?.entryId),name=safeName(data?.fileName)||"BGL-slip",encoded=String(data?.base64||"");
 if(!id||id.length>200)reject("Invalid BGL entry reference");
 if(!encoded||encoded.length>4*Math.ceil(LIMIT/3)||encoded.length%4!==0||!/^([A-Za-z0-9+/]+={0,2})$/.test(encoded))reject("Invalid BGL fallback data. Saved photo remains pending.",400);
 let bytes;try{bytes=Uint8Array.from(atob(encoded),c=>c.charCodeAt(0));}catch{reject("Invalid BGL fallback encoding. Saved photo remains pending.");}
 if(!bytes.length||bytes.length>LIMIT)reject("BGL photo exceeds 5 MB. Saved photo remains pending.",413);
 return {action:"staffBglDriveUpload",entryId:id,file:{name,size:bytes.length,arrayBuffer:async()=>bytes.buffer.slice(bytes.byteOffset,bytes.byteOffset+bytes.byteLength)}};
}

export async function uploadStaffBgl({id,file,user,readRow,reserve,commitMetadata,drive,onStage=()=>{},onVerifiedReceipt=()=>{}}){
 onStage("VALIDATE_FILE");
 id=clean(id);if(!id||id.length>200||!file||typeof file.arrayBuffer!=="function"||!Number.isFinite(file.size)||file.size<1||file.size>LIMIT)reject("Select a BGL photo or PDF up to 5 MB.");
 onStage("READ_ENTRY");
 let row=await readRow(id);let value=validateBglRow(row,user,id);
 await onStage("READ_PHOTO");
 const bytes=new Uint8Array(await file.arrayBuffer());if(bytes.length!==file.size)reject("Incomplete slip data.");
 onStage("CHECK_PHOTO");
 const [mime,extension]=identifyBglMime(bytes),hash=await digest(bytes);
 const existing=()=>{if(!value.bglPhotoFileId)return null;if(value.bglPhotoHash!==hash)reject("This BGL entry already has a different or unverified slip. Contact Admin; local photo retained.",409);
 return {fileId:value.bglPhotoFileId,url:"https://drive.google.com/file/d/"+encodeURIComponent(value.bglPhotoFileId)+"/view",name:value.slipName||safeName(file.name)||"BGL."+extension};};
 const prior=existing();
 onStage("DRIVE_AUTH");
 await drive.token();
 // Do not accept a client-selected destination: use the authenticated staff's
 // verified bank/branch, inside the already assigned private Drive root.
 onStage("DRIVE_BANK_FOLDER");
 const bankFolder=await drive.folder(drive.rootId,clean(user.bankName||user.bank),reserve);
 onStage("DRIVE_BRANCH_FOLDER");
 const branchFolder=await drive.folder(bankFolder,clean(user.branchName||user.branch),reserve);
 const name=safeName(value.slipName||file.name)||"BGL."+extension;
 const key="bgl.drive.file."+await hashText(id);
 onStage("RESERVE_PHOTO");
 const meta=await reserve(key,{kind:"slip",recordId:id,hash,folder:branchFolder,owner:clean(user.id)},drive.generateId);
 if(prior&&prior.fileId!==meta.id)reject("Existing BGL link is not a verified upload reservation. Contact Admin; local photo retained.",409);
 onStage("DRIVE_UPLOAD");
 const uploaded=await drive.upload({fileId:meta.id,folderId:branchFolder,name,mime,bytes,hash});
 onStage("CONFIRM_DATABASE");
 for(let i=0;i<3;i++){
  row=await readRow(id);value=validateBglRow(row,user,id);
  // The receipt is published in memory only, after verified Drive upload
  // and persisted record metadata. The upload-time authorization was already
  // checked against this exact row, including the supported mobile-ID alias.
  const publish=(confirmed,result)=>{
   onVerifiedReceipt({recordId:id,fileId:result.fileId,bytes,mime,name:result.name||name,value:confirmed,
    owner:clean(user.id),recordOwner:clean(row.staff_id||confirmed.staffId||confirmed.staffMobileNumber),staffName:clean(user.name||confirmed.staffName),bankName:clean(user.bankName||user.bank),branchName:clean(user.branchName||user.branch)});
   return result;
  };
  const already=existing();if(already){if(already.fileId!==uploaded.fileId)reject("BGL link changed during upload. Contact Admin.",409);return publish(value,already);}
  const next={...value,bglPhotoFileId:uploaded.fileId,bglPhotoLink:uploaded.url,bglSlipUrl:uploaded.url,bglPhotoHash:hash,slipName:name};
  if(await commitMetadata(row,next))return publish(next,{...uploaded,name});
 }
 reject("BGL record changed during upload. Retry; saved photo remains on this device.",409);
}
