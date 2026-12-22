// Funciona offline: busca na rede primeiro e usa o cache quando não houver internet.
const CACHE = 'painel-v6';
const FILES = ['./', 'index.html', 'style.css', 'app.js', 'obd.js', 'bm2.js', 'sim.js', 'manifest.webmanifest', 'icon.svg', 'vehicle.js', 'perf.js', 'survey.js', 'trips.js', 'maint.js', 'report.js'];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(FILES)));
  self.skipWaiting();
});
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));
self.addEventListener('fetch', (e) => {
  if (e.request.method !== 'GET') return;
  e.respondWith(
    fetch(e.request)
      .then((r) => {
        const copy = r.clone();
        caches.open(CACHE).then((c) => c.put(e.request, copy));
        return r;
      })
      .catch(() => caches.match(e.request))
  );
});
