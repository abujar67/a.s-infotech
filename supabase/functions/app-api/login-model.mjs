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

function validIP(value){
 const s=String(value??"").trim();
 if(/^\d{1,3}(?:\.\d{1,3}){3}$/.test(s)){
   if(s.split(".").every(x=>Number(x)<=255))return s.split(".").map(x=>String(Number(x))).join(".");
   return "";
 }
 if(s.includes(":")&&/^[0-9a-f:.]{2,45}$/i.test(s)){
   try{return new URL("http://["+s+"]/").hostname.replace(/^\[|\]$/g,"");}catch{return "";}
 }
 return "";
}
export function reportedLoginIP(headers){
 // Report a request-header address, not a verified identity. Do not keep
 // the full forwarding chain, geolocate it, or add a device fingerprint.
 return validIP(headers?.get("cf-connecting-ip"))||validIP(String(headers?.get("x-forwarded-for")||"").split(",")[0]);
}
export function reportedBrowser(headers){
 const ua=String(headers?.get("user-agent")||"").slice(0,2048);
 const candidates=[["Samsung Internet",/SamsungBrowser\/([\d.]+)/i],["Edge",/(?:EdgA|EdgiOS|Edg|Edge)\/([\d.]+)/i],["Opera",/(?:OPR|Opera)\/([\d.]+)/i],["Firefox",/(?:FxiOS|Firefox)\/([\d.]+)/i],["Chrome",/(?:CriOS|Chrome)\/([\d.]+)/i],["Safari",/Version\/([\d.]+).*Safari\//i]];
 for(const [name,re] of candidates){
   const m=ua.match(re);
   if(m){const label=name==="Chrome"&&/;\s*wv[;)]/i.test(ua)?"Android WebView":name;return label+" "+m[1].slice(0,24).replace(/\.+$/,"");}
 }
 return "";
}
export function loginDeviceDetails(headers){
 const model=reportedMobileModel(headers),browser=model?"":reportedBrowser(headers),ip=reportedLoginIP(headers);
 return {...(model?{mobileModel:model}:browser?{browser}:{}),...(ip?{ipAddress:ip}:{})};
}
export function failedLoginDetails(headers,reason="Invalid PIN"){
 return {reason,...loginDeviceDetails(headers)};
}
