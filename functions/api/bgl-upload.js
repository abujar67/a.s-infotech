// Private same-origin BGL relay: exact existing Supabase API, no persistence,
// no log of credentials/file names/bytes. Supabase remains the auth authority.
const UPSTREAM="https://fnscrxtgnwaclemzceyl.supabase.co/functions/v1/app-api";
const LIMIT=5*1024*1024;
const reply=(data,status=200)=>new Response(JSON.stringify(data),{status,headers:{"Content-Type":"application/json; charset=utf-8","Cache-Control":"no-store","X-Content-Type-Options":"nosniff"}});
export const onRequestGet=()=>reply({success:true,route:"bgl-relay-v1"});
export async function relayBgl(request,fetcher=fetch){
  const auth=request.headers.get("authorization")||"",apikey=request.headers.get("apikey")||"";
  const id=request.headers.get("x-bgl-entry-id")||"",name=request.headers.get("x-bgl-file-name")||"BGL-slip";
  if(!/^Bearer \S+$/.test(auth)||auth.length>4096||!apikey||apikey.length>4096)return reply({success:false,message:"BGL session required."},401);
  if(request.headers.get("x-bgl-upload")!=="1"||!/^application\/octet-stream\b/i.test(request.headers.get("content-type")||"")||!id||id.length>512||name.length>800)return reply({success:false,message:"Invalid BGL relay request."},400);
  if(Number(request.headers.get("content-length")||0)>LIMIT)return reply({success:false,message:"BGL file exceeds 5 MB."},413);
  if(!request.body)return reply({success:false,message:"BGL photo body missing."},400);
  const reader=request.body.getReader(),chunks=[];let size=0;
  try{while(true){const {done,value}=await reader.read();if(done)break;size+=value.byteLength;if(size>LIMIT){await reader.cancel();return reply({success:false,message:"BGL file exceeds 5 MB."},413);}chunks.push(value);}}
  catch{return reply({success:false,relayTransportFailed:true,message:"BGL relay could not read the request."},502);}
  finally{reader.releaseLock();}
  if(!size)return reply({success:false,message:"BGL photo body missing."},400);
  const bytes=new Uint8Array(size);let offset=0;for(const chunk of chunks){bytes.set(chunk,offset);offset+=chunk.length;}
  try{
    const upstream=await fetcher(UPSTREAM,{method:"POST",headers:{Authorization:auth,apikey,"Content-Type":"application/octet-stream","X-BGL-Upload":"1","X-BGL-Entry-ID":id,"X-BGL-File-Name":name},body:bytes.buffer,redirect:"manual",signal:AbortSignal.timeout(105000)});
    let data;try{data=await upstream.json();}catch{return reply({success:false,relayTransportFailed:true,message:"BGL relay upstream returned no JSON receipt (HTTP "+upstream.status+")."},502);}
    return reply(data,upstream.status);
  }catch{return reply({success:false,relayTransportFailed:true,message:"BGL relay upstream connection failed. Saved photo remains pending."},502);}
}
export const onRequestPost=({request})=>relayBgl(request);
