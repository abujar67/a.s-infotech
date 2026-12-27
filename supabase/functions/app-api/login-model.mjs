// Only a browser-reported mobile model, never full User-Agent, IP,
// serial number, PIN, or fingerprints. Reduced/spoofed hints are not identity.
function cleanModel(raw){
 const v=String(raw??"").trim().replace(/^"(.*)"$/,"$1").trim().replace(/\s+Build\/.*$/i,"").trim();
 if(v.length<2||v.length>64||!/^[A-Za-z0-9][A-Za-z0-9 ._+()-]*$/.test(v))return "";
 if(/^(?:android|linux|mobile|tablet|unknown|generic|device|iphone|ipad|ipod|k|wv|build|not.?a.?brand)$/i.test(v))return "";
 if(/^[a-z]{2}(?:[-_][a-z]{2})?$/i.test(v))return "";
 return v;
}
export function reportedMobileModel(headers){
 const ua=String(headers?.get("user-agent")||"").slice(0,2048);
 const mobile=/\b(?:Android|iPhone|iPad|iPod)\b/i.test(ua)||headers?.get("sec-ch-ua-mobile")==="?1";
 if(!mobile)return "";
 const hint=cleanModel(headers?.get("sec-ch-ua-model"));
 if(hint)return hint;
 if(!/\bAndroid\b/i.test(ua))return "";
 const group=ua.match(/\(([^)]*\bAndroid\b[^)]*)\)/i);
 if(!group)return "";
 const parts=group[1].split(";").map(x=>x.trim()),index=parts.findIndex(x=>/^Android(?:\s|$)/i.test(x));
 if(index<0)return "";
 for(let i=parts.length-1;i>index;i--){
   const model=cleanModel(parts[i]);
   if(model)return model;
 }
 return "";
}
export function failedLoginDetails(headers,reason="Invalid PIN"){
 const model=reportedMobileModel(headers);
 return {reason,...(model?{mobileModel:model}:{})};
}
