// Service worker del portal: permite instalar la app y recibir avisos push.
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
    badge: 'badge-96.png',   // silueta blanca sobre fondo transparente (Android la tiñe)
    tag: d.tag || d.avisoId || undefined,
    data: { url: d.url || './portal-cliente.html', avisoId: d.avisoId || '' }
  }));
});

self.addEventListener('notificationclick', e => {
  e.notification.close();
  const dd = e.notification.data || {};
  const u = new URL(dd.url || './portal-cliente.html', self.registration.scope);
  if (dd.avisoId) { u.searchParams.set('bandeja', '1'); u.searchParams.set('aviso', dd.avisoId); }   // abre la bandeja al ingresar
  // Despacho Iuris: cada despacho (d) y cada caso (c) es una pantalla distinta
  const mismo = w => { try { const x = new URL(w.url); return x.pathname === u.pathname && x.searchParams.get('d') === u.searchParams.get('d') && x.searchParams.get('c') === u.searchParams.get('c'); } catch (_) { return false; } };
  e.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(ws => {
    for (const w of ws) {
      if ('focus' in w && mismo(w)) {
        if (dd.avisoId) w.postMessage({ tipo: 'abrir-bandeja', aviso: dd.avisoId });
        return w.focus();
      }
    }
    return self.clients.openWindow(u.href);
  }));
});
