const CACHE_NAME = "as-aadhaar-desk-staff-only-v1.9.3-support";
const ASSETS = [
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

  // Always check latest app shell/code online first; use cache only offline.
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
