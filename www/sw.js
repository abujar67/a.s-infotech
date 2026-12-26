const CACHE_NAME = "as-aadhaar-desk-staff-only-v2.0.0-performance";
const VERSIONED = ["./style.css?v=2.0.0","./ui-refresh.css?v=2.0.0","./crystal.css?v=2.0.0","./deep-crystal.css?v=2.0.0","./mobile-login-nav.css?v=2.0.0","./script.js?v=2.0.0","./entry-scroll-fit.js?v=2.0.0"];
const ASSETS = [
  ...VERSIONED,
  './',
  './index.html',
  './style.css',
  './ui-refresh.css',
  './crystal.css',
  './deep-crystal.css',
  './mobile-login-nav.css',
  './script.js',
  './entry-scroll-fit.js',
  './manifest.json',
  './shortcut-48.png',
  './shortcut-192.png',
  './shortcut-512.png',
  './file_00000000a2b8920a8ca8a83ac3413106.png',
  './vendor/html2canvas.js',
  './vendor/jspdf.umd.min.js'
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll(ASSETS.map(path => new Request(path, {cache:'reload'}))))
  );
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(
        keys.filter((key) => key.startsWith("as-aadhaar-desk-") && key !== CACHE_NAME).map((key) => caches.delete(key))
      )
    )
  );
  self.clients.claim();
});

self.addEventListener('fetch', (event) => {
  if (event.request.method !== 'GET') return;
  const url = new URL(event.request.url);
  if (url.pathname.includes('/api/')) { event.respondWith(fetch(event.request)); return; }
  if (
    url.hostname === 'script.google.com' ||
    url.hostname.endsWith('.script.google.com') ||
    url.hostname === 'script.googleusercontent.com' ||
    url.hostname.endsWith('.script.googleusercontent.com')
  ) {
    event.respondWith(fetch(event.request));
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
    url.pathname.endsWith('/A.S.jpg') ||
    url.pathname.endsWith('/file_00000000a2b8920a8ca8a83ac3413106.png') ||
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
        const cached = await caches.match(event.request, { ignoreSearch: true });
        if (cached) return cached;
        if (event.request.mode === 'navigate') {
          const shell = await caches.match('./index.html');
          if (shell) return shell;
        }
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
