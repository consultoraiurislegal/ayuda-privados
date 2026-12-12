// ===== Pegar al final de functions/index.js (usa los mismos require que ya tiene) =====
const functions = require('firebase-functions');
const admin = require('firebase-admin');
const crypto = require('crypto');
if (!admin.apps.length) admin.initializeApp();

const REGION = 'us-central1';
const ZONA = 'America/Caracas';

const arr = v => (v && typeof v === 'object') ? (Array.isArray(v) ? v : Object.values(v)) : [];
function emailDeUsuario(u) {
  const limpio = String(u).trim().toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9._-]/g, '_');
  return limpio + '@iuris.portal';
}
// Comprueba que quien llama es realmente la cuenta "usuario"
async function esLaCuenta(context, usuario) {
  if (!context.auth || !usuario) return false;
  if (context.auth.token.email === emailDeUsuario(usuario)) return true;
  const uid = (await admin.database().ref('portal_independiente/' + usuario + '/uid').once('value')).val();
  return !!uid && uid === context.auth.uid;
}
// Si ya tiene una comprobación de administrador en crearUsuario/enviarTelegram, úsela aquí en su lugar
async function esAdminCtx(context, desde) {
  if (!(await esLaCuenta(context, desde))) return false;
  if (desde === 'admin') return true;
  return (await admin.database().ref('portal_independiente/' + desde + '/rol').once('value')).val() === 'admin';
}
function fechaCaracas(sumarDias) {
  return new Date(Date.now() + sumarDias * 86400000 - 4 * 3600000).toISOString().slice(0, 10);
}

async function enviarA(id, tokensObj, aviso) {
  const ent = Object.entries(tokensObj || {}).filter(([, v]) => v && v.token);
  if (!ent.length) return { enviados: 0, fallidos: 0 };
  const res = await admin.messaging().sendEachForMulticast({
    tokens: ent.map(([, v]) => v.token),
    data: { title: String(aviso.title), body: String(aviso.body), url: aviso.url || './portal-cliente.html', tag: aviso.tag || '' },
    webpush: { headers: { Urgency: 'high', TTL: '86400' } }
  });
  const borrar = {};
  res.responses.forEach((r, i) => {
    const c = r.error && r.error.code;
    if (!r.success && (c === 'messaging/registration-token-not-registered' || c === 'messaging/invalid-registration-token'))
      borrar['portal_independiente/' + id + '/pushTokens/' + ent[i][0]] = null;
  });
  if (Object.keys(borrar).length) await admin.database().ref().update(borrar);
  return { enviados: res.successCount, fallidos: res.failureCount };
}

// El cliente registra su teléfono
exports.registrarPush = functions.region(REGION).https.onCall(async (data, context) => {
  const usuario = String(data.usuario || ''), token = String(data.token || '');
  if (!token || !(await esLaCuenta(context, usuario)))
    throw new functions.https.HttpsError('permission-denied', 'No autorizado.');
  const k = crypto.createHash('sha1').update(token).digest('hex');
  await admin.database().ref('portal_independiente/' + usuario + '/pushTokens/' + k)
    .set({ token, ua: String(data.ua || '').slice(0, 120), creado: Date.now() });
  return { ok: true };
});

// El administrador envía un aviso manual (cobro, seguimiento o mensaje libre)
exports.enviarRecordatorio = functions.region(REGION).https.onCall(async (data, context) => {
  if (!(await esAdminCtx(context, String(data.desde || ''))))
    throw new functions.https.HttpsError('permission-denied', 'Solo el administrador puede enviar avisos.');
  const usuario = String(data.usuario || '');
  const tokens = (await admin.database().ref('portal_independiente/' + usuario + '/pushTokens').once('value')).val();
  const r = await enviarA(usuario, tokens, { title: String(data.titulo || 'Consultora Iuris').slice(0, 60), body: String(data.texto || '').slice(0, 180), tag: 'manual' });
  await admin.database().ref('push_log/' + usuario).push({ cuando: Date.now(), titulo: data.titulo || '', texto: data.texto || '', enviados: r.enviados });
  return r;
});

// Todos los días a las 8:00 a. m. (Caracas): avisa lo que ocurre MAÑANA
exports.recordatoriosDiarios = functions.region(REGION).pubsub.schedule('0 8 * * *').timeZone(ZONA).onRun(async () => {
  const manana = fechaCaracas(1);
  const cuentas = (await admin.database().ref('portal_independiente').once('value')).val() || {};
  for (const [id, c] of Object.entries(cuentas)) {
    if (!c || id === 'admin' || c.rol === 'admin' || c.rol === 'abogado') continue;
    if ((c.condicion || 'activo') !== 'activo' || !c.pushTokens) continue;
    const ex = c.extras || {}, avisos = [];
    const auds = arr(ex.audiencias).filter(a => a && a.fecha === manana && (a.estado || 'Pendiente') === 'Pendiente' && a.visible !== false);
    auds.forEach(a => avisos.push({
      title: '📅 Audiencia mañana',
      body: (a.tipo || 'Audiencia') + (a.hora ? ' a las ' + a.hora : '') + (a.lugar ? ' · ' + a.lugar : '') + '. Ingrese al portal para ver los detalles.'
    }));
    arr(ex.lapsos).filter(l => l && l.vence === manana && l.estado !== 'Cumplido' && l.visible !== false)
      .forEach(l => avisos.push({ title: '⏳ Vence mañana', body: (l.titulo || 'Lapso procesal') + (l.detalle ? ' — ' + l.detalle : '') + '.' }));
    if (!auds.length) {   // fechas del expediente penal (presentación, preliminar, juicio)
      arr(c.expedientes).forEach(e => {
        if (!e) return;
        [['fPresentacion', 'Audiencia de presentación'], ['fPreliminar', 'Audiencia preliminar'], ['fJuicio', 'Audiencia de apertura a juicio']]
          .forEach(([k, t]) => { if (e[k] === manana) avisos.push({ title: '📅 Audiencia mañana', body: t + '. Ingrese al portal para ver los detalles.' }); });
      });
    }
    for (const [i, av] of avisos.entries()) {
      try { await enviarA(id, c.pushTokens, { ...av, tag: 'rec-' + manana + '-' + i }); } catch (e) { console.error(id, e); }
    }
  }
  return null;
});
