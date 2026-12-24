/* ===== Estadísticas de visitas de Consultora Iuris (sin datos personales) =====
   Uso: <script src="/stats.js" data-pag="juris" defer></script>
   Guarda en visitas/!pag/{pagina}/{dia}/{sesion}: hora, visitante anónimo, celular o computador,
   de dónde llegó (index, otra página propia, Google, WhatsApp, enlace directo…), tiempo con la página
   visible y las acciones (eventos) que la página reporte con iuStat('evento', 'detalle').
   No guarda IP, nombres, correos ni el texto que escribe la persona. */
(function () {
  try {
    var esc = document.currentScript, PAG = (esc && esc.getAttribute('data-pag')) || 'otra';
    var DB = window.IU_STATS_DB || 'https://privadosayuda-f01f1-default-rtdb.firebaseio.com';
    var QS = window.IU_STATS_QS || '';
    var ahora = Date.now(), dia = new Date(ahora - 4 * 3600 * 1000).toISOString().slice(0, 10);
    var sid = ahora.toString(36) + Math.random().toString(36).slice(2, 6);
    var vid = '';
    try { vid = localStorage.getItem('vid_idx') || ''; if (!vid) { vid = 'v' + ahora.toString(36) + Math.random().toString(36).slice(2, 7); localStorage.setItem('vid_idx', vid); } } catch (e) { vid = 'v0'; }
    var rol = '';
    try { rol = localStorage.getItem('portal_rol') || (localStorage.getItem('portal_sesion_usuario') === 'admin' ? 'admin' : '') || localStorage.getItem('iu_rol') || ''; } catch (e) { }
    // ¿De dónde llegó?
    var de = 'directa', host = '', desde = '';
    try {
      if (document.referrer) {
        var r = new URL(document.referrer); host = r.hostname;
        if (r.hostname === location.hostname) {
          var p = r.pathname.replace(/\/+$/, '') || '/';
          desde = /(^\/$|\/index\.html$)/.test(p) ? 'index' : p.split('/').filter(Boolean).slice(-2).join('/').replace(/\.html$/, '').slice(0, 40);
          de = desde === 'index' ? 'index' : 'interna';
        } else if (/google\./.test(host)) de = 'google';
        else if (/whatsapp|wa\.me/.test(host)) de = 'whatsapp';
        else if (/facebook|fb\.|instagram|tiktok|t\.co|twitter|x\.com|linkedin/.test(host)) de = 'redes';
        else de = 'otro';
      }
    } catch (e) { }
    var utm = '';
    try { var u = new URLSearchParams(location.search); utm = (u.get('utm_source') || u.get('ref') || u.get('via') || '').slice(0, 30); if (utm && de === 'directa') de = 'campana'; } catch (e) { }
    var base = DB + '/visitas/!pag/' + encodeURIComponent(PAG) + '/' + dia + '/' + sid;
    function enviar(ruta, metodo, datos) {
      try { return fetch(base + ruta + '.json' + QS, { method: metodo, body: JSON.stringify(datos), keepalive: true, headers: { 'Content-Type': 'application/json' } }).catch(function () { }); } catch (e) { }
    }
    enviar('', 'PUT', {
      t: ahora, vid: vid, d: /Mobi|Android|iPhone/i.test(navigator.userAgent) ? 'm' : 'd', w: screen.width || 0,
      de: de, ref: host.slice(0, 60), desde: desde, utm: utm, ruta: (location.pathname + (/[?&]s=/.test(location.search) ? '?ficha' : '')).slice(0, 60),
      app: (window.matchMedia && matchMedia('(display-mode: standalone)').matches) ? 1 : 0, rol: rol, dur: 0, last: ahora
    });
    // Tiempo con la página visible (máx. 2 h)
    var seg = 0, ult = Date.now();
    function tick() { if (document.hidden) return; var n = Date.now(), d = Math.round((n - ult) / 1000); ult = n; if (d <= 0 || d > 30 || seg > 7200) return; seg += d; enviar('', 'PATCH', { dur: seg, last: n }); }
    setInterval(tick, 15000);
    document.addEventListener('visibilitychange', function () { if (document.hidden) tick(); else ult = Date.now(); });
    window.addEventListener('pagehide', tick);
    // Acciones: iuStat('buscar', 'allanamiento') — máximo 300 por visita
    var nEv = 0;
    window.iuStat = function (e, d) {
      try { if (!e || ++nEv > 300) return; enviar('/ev', 'POST', { t: Date.now(), e: String(e).slice(0, 30), d: String(d == null ? '' : d).slice(0, 80) }); } catch (x) { }
    };
    // Qué tocan: se registra el rótulo de los botones (los números se cambian por #).
    //   data-clics="todo" (por defecto): botones y enlaces con forma de botón
    //   data-clics="nav": solo menús y pestañas (páginas con datos de clientes)
    //   data-clics="no": no registra toques
    var CLICS = (esc && esc.getAttribute('data-clics')) || 'todo', ultTxt = '', ultT = 0;
    if (CLICS !== 'no') document.addEventListener('click', function (ev) {
      try {
        var el = ev.target.closest && ev.target.closest('button, a, [role=button], summary, .chip, .cq-chip');
        if (!el || el.hasAttribute('data-nostat')) return;
        if (CLICS === 'nav' && !el.closest('nav, header, .tabs, .tab-btns, .barra, [role=tablist]') && !el.classList.contains('tab-btn')) return;
        var txt = (el.getAttribute('aria-label') || el.textContent || el.title || '').replace(/\s+/g, ' ').trim();
        if (!txt) return;
        txt = txt.replace(/\d+/g, '#').slice(0, 40);
        var n = Date.now(); if (txt === ultTxt && n - ultT < 1500) return; ultTxt = txt; ultT = n;
        var h = el.getAttribute && el.getAttribute('href') || '';
        var tipo = /wa\.me|whatsapp/.test(h) ? 'whatsapp' : /instagram|facebook|tiktok/.test(h) ? 'redes' : /^tel:/.test(h) ? 'llamada' : 'toque';
        window.iuStat(tipo, txt);
      } catch (x) { }
    }, true);
    // Marca el rol (p. ej., admin) para poder excluir sus propias visitas
    window.iuStatRol = function (r) { try { localStorage.setItem('iu_rol', r || ''); if (r) enviar('', 'PATCH', { rol: r }); } catch (x) { } };
  } catch (e) { window.iuStat = window.iuStat || function () { }; }
})();
