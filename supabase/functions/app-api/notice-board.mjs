/* Staff Notice Board: server-authored, read-only staff audience filtering. */
const PREFIX="staff_notice_v1:";
const clean=v=>String(v??"").trim();
const norm=v=>clean(v).replace(/\s+/g," ").toLowerCase();
const bankKey=v=>norm(v).replace(/[^a-z0-9]+/g,"").replace(/^the/,"");
const branchKey=v=>norm(v).replace(/[._-]+/g," ").replace(/\s+branch$/i,"").replace(/\s+/g," ").trim();
const pair=(b,r)=>JSON.stringify([bankKey(b),branchKey(r)]);
const validId=v=>/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v);
export class NoticeError extends Error{constructor(message,status=400){super(message);this.status=status;}}
export function noticeScopes(staff){
 const scopes=new Map();
 for(const member of staff||[]){
  if(norm(member?.role)!=="staff"||norm(member?.status||"active")!=="active")continue;
  const bankName=clean(member.bankName||member.bank),branchName=clean(member.branchName||member.branch);
  if(!bankKey(bankName)||!branchKey(branchName))continue;
  const key=pair(bankName,branchName);if(!scopes.has(key))scopes.set(key,{bankName,branchName});
 }
 return [...scopes.values()].sort((a,b)=>a.bankName.localeCompare(b.bankName)||a.branchName.localeCompare(b.branchName));
}
export function normalizeNotice(input,scopes){
 const id=clean(input?.id),title=clean(input?.title),message=clean(input?.message),audience=clean(input?.audience).toUpperCase();
 if(!validId(id)||!title||title.length>80||!message||message.length>1000)throw new NoticeError("Use a title (80 characters) and notice (1000 characters).");
 if(audience==="ALL")return {id,title,message,audience,bankName:"",branchName:""};
 if(audience!=="BRANCH")throw new NoticeError("Choose all Staff or a registered bank / branch.");
 const scope=scopes.find(s=>pair(s.bankName,s.branchName)===pair(input.bankName,input.branchName));
 if(!scope)throw new NoticeError("Selected bank / branch is not registered for active Staff.");
 return {id,title,message,audience,...scope};
}
export function noticeVisible(n,profile,admin=false){
 if(!n||n.active!==true||!validId(clean(n.id)))return false;
 if(admin)return true;
 if(norm(profile?.role)!=="staff")return false;
 const bank=profile.bankName||profile.bank,branch=profile.branchName||profile.branch;
 if(n.audience==="ALL")return true;
 return n.audience==="BRANCH"&&Boolean(bankKey(bank)&&branchKey(branch))&&pair(n.bankName,n.branchName)===pair(bank,branch);
}
export function publicNotice(n){
 return {id:clean(n.id),title:clean(n.title).slice(0,80),message:clean(n.message).slice(0,1000),audience:clean(n.audience),bankName:clean(n.bankName),branchName:clean(n.branchName),createdAt:clean(n.createdAt)};
}
export async function readNotices(db,profile,admin=false){
 const result=[];let cursor="";
 for(let page=0;page<12;page++){
   let q=db.from("app_meta").select("meta_key,meta_value").like("meta_key",PREFIX+"%").eq("meta_value->>active","true").order("meta_key").limit(100);
   if(cursor)q=q.gt("meta_key",cursor);
   const {data,error}=await q;if(error)throw error;
   for(const row of data||[])if(row.meta_key===PREFIX+row.meta_value?.id&&noticeVisible(row.meta_value,profile,admin))result.push(publicNotice(row.meta_value));
   if(!data||data.length<100)return result.sort((a,b)=>b.createdAt.localeCompare(a.createdAt)||a.id.localeCompare(b.id));
   cursor=String(data.at(-1).meta_key);
 }
 throw new NoticeError("Notice list is too large; contact Admin.",503);
}
export async function publishNotice(db,input,scopes,user){
 const notice=normalizeNotice(input,scopes),now=new Date().toISOString(),key=PREFIX+notice.id;
 const value={...notice,active:true,createdAt:now,createdBy:clean(user.id)};
 const {error}=await db.from("app_meta").insert({meta_key:key,meta_value:value,updated_at:now});
 if(!error)return {notice:publicNotice(value),created:true};
 if(error.code!=="23505")throw error;
 const existing=await db.from("app_meta").select("meta_value").eq("meta_key",key).maybeSingle();
 if(existing.error)throw existing.error;
 const v=existing.data?.meta_value;
 if(!v||v.active!==true||!Object.entries(notice).every(([k,x])=>v[k]===x))throw new NoticeError("Notice changed or was archived. Create a new notice.",409);
 return {notice:publicNotice(v),created:false};
}
export async function archiveNotice(db,id,user){
 if(!validId(clean(id)))throw new NoticeError("Invalid notice ID.");
 const key=PREFIX+clean(id),read=await db.from("app_meta").select("meta_value,updated_at").eq("meta_key",key).maybeSingle();
 if(read.error)throw read.error;if(!read.data)throw new NoticeError("Notice not found.",404);
 const v=read.data.meta_value;if(v?.active===false)return {archived:false};
 if(v?.id!==clean(id)||v.active!==true)throw new NoticeError("Invalid notice record.",409);
 const now=new Date().toISOString(),r=await db.from("app_meta").update({meta_value:{...v,active:false,archivedAt:now,archivedBy:clean(user.id)},updated_at:now}).eq("meta_key",key).eq("updated_at",read.data.updated_at).select("meta_key").maybeSingle();
 if(r.error)throw r.error;if(!r.data)throw new NoticeError("Notice changed during archive. Reload and retry.",409);
 return {archived:true};
}
