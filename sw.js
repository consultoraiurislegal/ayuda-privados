// Service worker del portal: permite instalar la app y recibir avisos push.
// Si su sw.js actual ya guarda archivos en caché, conserve esa parte y agregue solo los dos bloques "push" y "notificationclick".
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', e => e.waitUntil(self.clients.claim()));
self.addEventListener('fetch', () => { /* sin caché: siempre se carga la versión más reciente */ });

self.addEventListener('push', e => {
  let p = {};
  try { p = e.data ? e.data.json() : {}; } catch (_) { }
  const d = p.data || p;
  e.waitUntil(self.registration.showNotification(d.title || 'Consultora Iuris', {
    body: d.body || '',
    icon: 'android-chrome-192x192.png',
    badge: 'android-chrome-192x192.png',
    tag: d.tag || undefined,
    data: { url: d.url || './portal-cliente.html' }
  }));
});

self.addEventListener('notificationclick', e => {
  e.notification.close();
  const url = new URL((e.notification.data && e.notification.data.url) || './portal-cliente.html', self.registration.scope).href;
  e.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(ws => {
    for (const w of ws) { if ('focus' in w) return w.focus(); }
    return self.clients.openWindow(url);
  }));
});
