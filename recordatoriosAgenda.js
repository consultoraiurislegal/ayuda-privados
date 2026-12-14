/* Recordatorios de la Agenda (audiencias y actividades) con anticipación.
   Se ejecuta cada 5 minutos y avisa al abogado responsable (o al administrador si no hay).
   Pegar al final de functions/index.js, o dejarlo como archivo y agregar en index.js:
   exports.recordatoriosAgenda = require('./recordatoriosAgenda').recordatoriosAgenda; */
const functions = require('firebase-functions');
const admin = require('firebase-admin');
if (!admin.apps.length) admin.initializeApp();

const REGION = 'us-central1', ZONA = 'America/Caracas';
const ZONA_UTC = -4;              // Venezuela (UTC-4, sin horario de verano)
const HORA_ACTIVIDAD = '08:00';   // si una actividad no tiene hora
const LEADS = {                   // texto del formulario -> minutos antes
  '1 día y 1 hora antes': [1440, 60], '1 hora antes': [60], '2 horas antes': [120],
  '30 minutos antes': [30], '15 minutos antes': [15], '1 día antes': [1440], 'Sin aviso': []
};
const arr = v => (v && typeof v === 'object') ? (Array.isArray(v) ? v : Object.values(v)) : [];
const limpio = s => String(s).replace(/[.#$\/\[\]]/g, '_');

function momento(fecha, hora) {
  const f = /^(\d{4})-(\d{2})-(\d{2})$/.exec(fecha || ''); if (!f) return null;
  const h = /^(\d{1,2}):(\d{2})$/.exec(hora || '') || /^(\d{1,2}):(\d{2})$/.exec(HORA_ACTIVIDAD);
  return Date.UTC(+f[1], +f[2] - 1, +f[3], +h[1] - ZONA_UTC, +h[2]);
}
function textoCuando(min) {
  if (min >= 1440) return 'mañana'; if (min >= 120) return 'en ' + Math.round(min / 60) + ' horas';
  if (min >= 60) return 'en 1 hora'; return 'en ' + min + ' minutos';
}
// Teléfonos registrados (portal_independiente/<usuario>/pushTokens/<hash> = { token }).
// El responsable "admin" es el administrador: se avisa a toda cuenta con rol admin.
function tokensDe(todos, destino) {
  const ids = [destino];
  if (destino === 'admin') Object.keys(todos).forEach(k => { if (todos[k] && todos[k].rol === 'admin' && ids.indexOf(k) < 0) ids.push(k); });
  const vistos = {}, out = [];
  ids.forEach(id => {
    const pt = (todos[id] || {}).pushTokens || {};
    Object.keys(pt).forEach(k => { const t = pt[k] && pt[k].token; if (t && !vistos[t]) { vistos[t] = 1; out.push({ token: t, ruta: 'portal_independiente/' + id + '/pushTokens/' + k }); } });
  });
  return out;
}

exports.recordatoriosAgenda = functions.region(REGION).pubsub.schedule('every 5 minutes').timeZone(ZONA).onRun(async () => {
  const db = admin.database(), ahora = Date.now();
  const todos = (await db.ref('portal_independiente').once('value')).val() || {};
  const marcas = (await db.ref('config_iuris/avisosAgenda').once('value')).val() || {};
  const pend = [];

  Object.keys(todos).forEach(id => {
    const c = todos[id] || {}, ex = c.extras || {}, nombre = id === 'admin' ? 'Actividad general' : (c.nombreCliente || id);
    [['audiencias', 'aud'], ['actividades', 'act']].forEach(([k, t]) => arr(ex[k]).forEach((a, i) => {
      if (!a || !a.fecha) return;
      if ((a.estado || 'Pendiente') !== 'Pendiente') return;     // Realizada, Diferida, Cumplida: no se avisa
      const due = momento(a.fecha, a.hora); if (!due || due < ahora) return;
      const leads = LEADS[a.avisar] !== undefined ? LEADS[a.avisar] : (t === 'aud' ? [1440, 60] : [60]);
      const listos = leads.filter(m => ahora >= due - m * 60000).sort((x, y) => x - y);
      if (!listos.length) return;
      const base = [id, k, a.id || i, a.fecha, a.hora || '-'].join('|');
      if (!listos.some(m => !marcas[limpio(base + '|' + m)])) return;
      pend.push({ t, a, nombre, base, listos, minimo: listos[0] });
    }));
  });

  for (const p of pend) {
    const destino = p.a.respUsuario || 'admin';
    const hora = p.a.hora ? ' a las ' + p.a.hora : '';
    const titulo = (p.t === 'aud' ? '⚖️ Audiencia ' : '🛠️ Actividad ') + textoCuando(p.minimo);
    const texto = (p.t === 'aud' ? (p.a.tipo || 'Audiencia') : (p.a.titulo || 'Actividad')) + ' — ' + p.nombre + hora + (p.a.lugar ? ' · ' + p.a.lugar : '');
    const avisoId = 'ag' + Date.now().toString(36) + Math.random().toString(36).slice(2, 5);
    let enviados = 0;
    try {
      const tk = tokensDe(todos, destino);
      if (tk.length) {
        const r = await admin.messaging().sendEachForMulticast({
          tokens: tk.map(x => x.token),
          data: { title: titulo, body: texto, avisoId: avisoId, tag: avisoId, url: './portal-cliente.html' },
          webpush: { headers: { Urgency: 'high', TTL: '7200' } }
        });
        enviados = r.successCount;
        const borrar = {};
        r.responses.forEach((x, j) => { const c = x.error && x.error.code; if (!x.success && (c === 'messaging/registration-token-not-registered' || c === 'messaging/invalid-registration-token')) borrar[tk[j].ruta] = null; });
        if (Object.keys(borrar).length) await db.ref().update(borrar);
      } else console.warn('recordatoriosAgenda: sin teléfonos registrados para', destino);
    } catch (e) { console.error('push agenda', destino, e); }
    if (destino !== 'admin') {   // la bandeja propia la ven los abogados
      try { await db.ref('portal_independiente/' + destino + '/bandeja/' + avisoId).set({ titulo: titulo, texto: texto, tipo: p.t === 'aud' ? 'audiencia' : 'libre', ts: Date.now(), leida: false, enviados: enviados }); } catch (e) { }
    }
    const upd = {}; p.listos.forEach(m => { upd[limpio(p.base + '|' + m)] = ahora; });
    await db.ref('config_iuris/avisosAgenda').update(upd);
  }

  const viejas = {}; Object.keys(marcas).forEach(k => { if (ahora - marcas[k] > 7 * 86400000) viejas[k] = null; });
  if (Object.keys(viejas).length) await db.ref('config_iuris/avisosAgenda').update(viejas);
  return null;
});
