const SHELL_VERSION = "2.2.88";
const CACHE_NAME = "as-aadhaar-desk-staff-only-v2.2.88-auto-update";
importScripts("./background-sync.js?v=2.2.88");
const VERSIONED = ["./background-sync.js?v=2.2.88","./update-gate.js?v=2.2.88","./style.css?v=2.2.88","./ui-refresh.css?v=2.2.88","./crystal.css?v=2.2.88","./deep-crystal.css?v=2.2.88","./mobile-login-nav.css?v=2.2.88","./script.js?v=2.2.88","./entry-scroll-fit.js?v=2.2.88","./bright-ui.css?v=2.2.88","./staff-legacy-layout.css?v=2.2.88","./staff-report-ui.js?v=2.2.88","./staff-settings-ui.js?v=2.2.88"];
const ASSETS = [
  ...VERSIONED,
  './',
  './index.html',
  './staff.html',
  './manifest.json?v=2.2.8',
  './shortcut-48.png?v=2.2.8',
  './shortcut-192.png?v=2.2.8',
  './shortcut-512.png?v=2.2.8',
  './staff-logo.webp',
  './vendor/html2canvas.js',
  './vendor/jspdf.umd.min.js'
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then(async cache => {
      await cache.addAll(ASSETS.map(path => new Request(path, {cache:'reload'})));
      // Never activate a mixed release or an old mandatory-popup shell.
      for (const path of ['./','./index.html','./staff.html']) {
        const shell = await cache.match(path);
        if (!shell || !(await shell.text()).includes('update-gate.js?v='+SHELL_VERSION+'"')) throw Error('Staff shell version mismatch');
      }
      const gate = await cache.match('./update-gate.js?v='+SHELL_VERSION);
      if (!gate || !(await gate.text()).includes('const CURRENT="'+SHELL_VERSION+'"')) throw Error('Staff updater version mismatch');
      await self.skipWaiting();
    })
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async()=>{
    const keys=await caches.keys();
    await Promise.all(keys.filter(key=>key.startsWith("as-aadhaar-desk-")&&key!==CACHE_NAME).map(key=>caches.delete(key)));
    await self.clients.claim();
    for(const client of await self.clients.matchAll({type:"window",includeUncontrolled:false}))client.postMessage({type:"as-staff-shell-ready",version:SHELL_VERSION});
  })());
});

// A controlled legacy HTML can ask for an older updater. Serve the verified
// non-blocking gate from the active cache, but never downgrade a newer request.
function staffGateVersionAtMost(requested,current){
  if(!/^\d+\.\d+\.\d+$/.test(requested||""))return false;
  const a=requested.split(".").map(Number),b=current.split(".").map(Number);
  for(let i=0;i<3;i++){if(a[i]!==b[i])return a[i]<b[i];}return true;
}
self.addEventListener('fetch', (event) => {
  if (event.request.method !== 'GET') return;
  const url = new URL(event.request.url);
  // Public OAuth branding pages are independent of the authenticated Staff shell.
  if(url.origin===self.location.origin&&/^\/(about|privacy|terms)(?:\.html|\/)?$/.test(url.pathname))return;
  if (url.pathname.endsWith('/app-version.json')) { event.respondWith(fetch(event.request,{cache:'no-store'})); return; }
  if (url.pathname.includes('/api/')) { event.respondWith(fetch(event.request)); return; }
  if(url.origin===self.location.origin&&url.pathname.endsWith('/update-gate.js')){
    if(staffGateVersionAtMost(url.searchParams.get("v"),SHELL_VERSION)){
      event.respondWith(caches.open(CACHE_NAME).then(async cache=>await cache.match("./update-gate.js?v="+SHELL_VERSION)||fetch(event.request,{cache:"no-store"})));return;
    }
    event.respondWith(fetch(event.request,{cache:"no-store"}));return;
  }

  if (url.origin === self.location.origin && event.request.mode === 'navigate') {
    // Keep the precached offline shell tied to its worker. Never overwrite it
    // with a different release fetched during a rolling deployment.
    event.respondWith((async()=>{
      const cache=await caches.open(CACHE_NAME);
      try{
        const response=await fetch(event.request,{cache:'no-store'});
        // Navigation uses redirect:manual. Cloudflare sends /index.html -> /
        // and /staff.html -> /staff as opaque redirects; the browser must
        // receive that response to complete the redirect. Never substitute a
        // cached redirected response (Chromium rejects it with ERR_FAILED).
        if(response.type==='opaqueredirect')return response;
        if(response.ok){
          const html=await response.clone().text();
          const version=html.match(/update-gate\.js\?v=(\d+\.\d+\.\d+)["']/)?.[1];
          // Reject stale edge responses: current-or-newer HTML only.
          if(version&&staffGateVersionAtMost(SHELL_VERSION,version)&&html.includes('id="deskWorkRing"')&&html.includes('id="deskReportStatement"'))return response;
        }
      }catch{}
      // Prefer the canonical, non-redirected root shell. Older installations
      // may have a redirected index.html response stored under the alias.
      const cached=await cache.match('./')||await cache.match('./index.html');
      if(!cached)return Response.error();
      return cached.redirected?new Response(cached.body,{status:cached.status,statusText:cached.statusText,headers:cached.headers}):cached;
    })());
    return;
  }

  // Versioned immutable assets are safe to serve from the current cache.
  if (url.origin === self.location.origin && VERSIONED.some(path => new URL(path,self.registration.scope).href === url.href)) {
    event.respondWith(caches.open(CACHE_NAME).then(async cache => {
      const hit = await cache.match(event.request);
      if (hit) return hit;
      const response = await fetch(event.request);
      if (response.ok) await cache.put(event.request,response.clone());
      return response;
    }));
    return;
  }
  // Navigation remains network-first for updates; API requests are not cached.
  const isAppFile = /^\/shortcut-(48|192|512)\.png$/.test(url.pathname) || url.pathname.endsWith('/index.html') ||
    url.pathname.endsWith('/script.js') ||
    url.pathname.endsWith('.css') ||
    url.pathname.endsWith('/sw.js') ||
    url.pathname.endsWith('/staff-logo.webp') ||
    url.pathname.endsWith('/manifest.json') ||
    event.request.mode === 'navigate';

  if (isAppFile) {
    event.respondWith(
      fetch(event.request, { cache: 'no-store' }).then((response) => {
        if (response && response.ok) {
          const copy = response.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(event.request, copy));
        }
        return response;
      }).catch(async () => {
        const cache = await caches.open(CACHE_NAME);
        const cached = await cache.match(event.request);
        if (cached) return cached;
        return Response.error();
      })
    );
    return;
  }

  event.respondWith(
    caches.match(event.request).then((cached) =>
      cached || fetch(event.request).catch(() => Response.error())
    )
  );
});


/* One-shot browser-managed background retry; no direct DB access. */
const BG_API="https://fnscrxtgnwaclemzceyl.supabase.co/functions/v1/app-api";
const BG_KEY="sb_publishable_b9YLHw8mtMsks_2RMGtTZQ_dRTCZKuY";
async function bgRequest(token,body,jsonBody,timeout=25000,extraHeaders={}){
  const controller=new AbortController(),timer=setTimeout(()=>controller.abort(),timeout);
  try{
    const response=await fetch(BG_API,{method:"POST",headers:{Authorization:"Bearer "+token,apikey:BG_KEY,...(jsonBody?{"Content-Type":"application/json"}:{}),...extraHeaders},body:jsonBody?JSON.stringify(body):body,cache:"no-store",signal:controller.signal});
    let data;try{data=await response.json();}catch{}
    if(!response.ok||data?.success!==true){const error=Error(data?.message||"Background sync not confirmed");error.status=response.status;error.pendingRetained=data?.pendingRetained===true;throw error;}
    return data;
  }finally{clearTimeout(timer);}
}
async function readBackgroundSlip(id){
  const db=await new Promise((resolve,reject)=>{
    const req=indexedDB.open("as_aadhaar_bgl_uploads_v1",1);
    req.onupgradeneeded=()=>{if(!req.result.objectStoreNames.contains("pending"))req.result.createObjectStore("pending",{keyPath:"id"});};
    req.onsuccess=()=>resolve(req.result);req.onerror=()=>reject(req.error);
  });
  try{return await new Promise((resolve,reject)=>{const req=db.transaction("pending","readonly").objectStore("pending").get(String(id));req.onsuccess=()=>resolve(req.result||null);req.onerror=()=>reject(req.error);});}
  finally{db.close();}
}
async function flushStaffBackground(){
  const api=self.AsStaffBackgroundSync;
  return api.flush({
    send:(batch,token)=>bgRequest(token,{action:"sync",data:{version:3,syncedAt:new Date().toISOString(),...batch}},true,15000),
    getSlip:readBackgroundSlip,
    upload:async(id,slip,token)=>{
      // Same byte-safe raw/JSON fallback and receipt requirement as foreground.
      await api.uploadBglPhoto({url:BG_API,key:BG_KEY,token,id,name:slip.name,file:slip.file,relayUrl:self.location?.origin==="https://a-s-infotech.pages.dev"?self.location.origin+"/api/bgl-upload":"",preferJson:/load failed|binary connection failed/i.test(String(slip.lastError||""))});
      // Leave the original blob and local entry for the foreground's existing
      // verified receipt path. Server file reservations prevent duplicates.
    },
    notify:async()=>{const clients=await self.clients.matchAll({type:"window"});for(const client of clients)client.postMessage({type:"as-staff-background-confirmed"});}
  });
}
self.addEventListener("sync",event=>{
  if(event.tag!==self.AsStaffBackgroundSync.TAG)return;
  const run=()=>flushStaffBackground();
  event.waitUntil(self.navigator.locks?self.navigator.locks.request(self.AsStaffBackgroundSync.LOCK,run):run());
});
