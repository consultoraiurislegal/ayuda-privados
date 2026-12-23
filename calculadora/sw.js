// Permite instalar la Calculadora Penal. Siempre usa la versión más reciente;
// sin conexión muestra la pantalla guardada (los cálculos se hacen en el servidor).
const CACHE = 'calculadora-1';
const BASE = ['/calculadora/', '/calculadora/manifest.json', '/calculadora/icono-192.png'];
self.addEventListener('install', e => { self.skipWaiting(); e.waitUntil(caches.open(CACHE).then(c => c.addAll(BASE)).catch(() => { })); });
self.addEventListener('activate', e => e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k.startsWith('calculadora-') && k !== CACHE).map(k => caches.delete(k)))).then(() => self.clients.claim())));
self.addEventListener('fetch', e => {
  const u = new URL(e.request.url);
  if (e.request.method !== 'GET' || u.origin !== location.origin || !u.pathname.startsWith('/calculadora/')) return;
  e.respondWith(fetch(e.request).then(r => {
    if (r.ok) { const copia = r.clone(); e.waitUntil(caches.open(CACHE).then(c => c.put(u.pathname, copia))); }
    return r;
  }).catch(() => caches.match(u.pathname).then(r => r || caches.match('/calculadora/')).then(r => r || Response.error())));
});
