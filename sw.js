const CACHE = 'nf3-shell-v17';
const SHELL = ['./', './index.html', './assets/app.css', './assets/app.js', './assets/config.js', './assets/core.js', './assets/pdf.min.js', './assets/pdf.worker.min.js', './manifest.webmanifest', './icon.svg', './icon-180.png', './icon-192.png', './icon-512.png'];
self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => Promise.allSettled(SHELL.map(u => c.add(u)))).then(() => self.skipWaiting()));
});
self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  // Nunca cachear API/Auth do Supabase nem qualquer requisição não-GET ou cross-origin.
  if (e.request.method !== 'GET' || url.origin !== self.location.origin ||
      url.pathname.includes('/rest/v1/') || url.pathname.includes('/auth/v1/')) return;
  e.respondWith(
    caches.match(e.request, { ignoreSearch: true }).then((hit) => {
      const net = fetch(e.request).then((res) => {
        if (res.ok) { const copy = res.clone(); caches.open(CACHE).then((c) => c.put(e.request, copy)); }
        return res;
      }).catch(() => hit);
      return hit || net;
    })
  );
});
