// ===== Jurisprudencia Iuris: funciones del servidor (codebase "juris") =====
// El TSJ solo responde a conexiones venezolanas, así que la descarga la hace un
// "recolector" (teléfono con datos venezolanos, Termux). Aquí solo se RECIBE lo
// que el recolector envía, protegido con una clave que genera el administrador.
const functions = require('firebase-functions');
const admin = require('firebase-admin');
const crypto = require('crypto');
if (!admin.apps.length) admin.initializeApp();
const db = admin.database();
const F = functions.region('us-central1');
const err = (c, m) => new functions.https.HttpsError(c, m);
const sha = s => crypto.createHash('sha256').update(String(s)).digest('hex');
const esAdmin = ctx => !!(ctx.auth && ctx.auth.token && ctx.auth.token.rol === 'admin');
// Las páginas de diagnóstico son públicas del TSJ: se pueden leer con este token fijo.
const TOKEN_DIAG = 'tsj-diag-publico';
const MAX_BYTES = 6 * 1024 * 1024;
const BUCKET = 'privadosayuda-f01f1.firebasestorage.app';

// Genera (o reemplaza) la clave del recolector. Solo el administrador.
exports.jurisClaveRecolector = F.https.onCall(async (data, context) => {
  if (!esAdmin(context)) throw err('permission-denied', 'Solo el administrador.');
  const clave = 'tsj-' + crypto.randomBytes(9).toString('base64url');
  await db.ref('juris/config/recolector').set({ hash: sha(clave), creada: Date.now() });
  return { clave };
});

// Estado del recolector para el panel (última vez que envió algo).
exports.jurisEstadoRecolector = F.https.onCall(async (data, context) => {
  if (!esAdmin(context)) throw err('permission-denied', 'Solo el administrador.');
  const [c, d, r, n] = await Promise.all(['juris/config/recolector', 'juris/diagUltimo', 'juris/ultimaRecoleccion', 'juris/conteo'].map(x => db.ref(x).once('value')));
  return { tieneClave: !!(c.val() && c.val().hash), creada: c.val() ? c.val().creada : null, ultimo: d.val() || null, recoleccion: r.val() || null, conteo: n.val() || {} };
});

const SALAS = ['scp', 'scon'];
const salaValida = s => SALAS.includes(String(s)) ? String(s) : null;
// '14/12/2026' -> '2026-12-14' (o null si no es una fecha válida)
function fechaISO(f) {
  const m = String(f || '').trim().match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})/);
  if (!m) return null;
  const d = +m[1], me = +m[2], a = +m[3];
  if (a < 2000 || a > 2100 || me < 1 || me > 12 || d < 1 || d > 31) return null;
  return a + '-' + String(me).padStart(2, '0') + '-' + String(d).padStart(2, '0');
}

async function claveValida(req) {
  const clave = String(req.get('x-clave') || '').slice(0, 100);
  if (!clave) return false;
  const conf = (await db.ref('juris/config/recolector').once('value')).val();
  if (!conf || !conf.hash) return false;
  const a = Buffer.from(sha(clave)), b = Buffer.from(String(conf.hash));
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

// Punto de entrega del recolector (POST JSON con cabecera x-clave).
exports.jurisRecibir = F.runWith({ memory: '512MB', timeoutSeconds: 120 }).https.onRequest(async (req, res) => {
  if (req.method !== 'POST') return res.status(405).json({ error: 'Use POST' });
  try {
    if (!(await claveValida(req))) return res.status(403).json({ error: 'Clave incorrecta. Genere una nueva en el panel de administración.' });
    const b = req.body || {};
    if (b.tipo === 'ping') return res.json({ ok: true });
    if (b.tipo === 'diag') {
      const nombre = String(b.nombre || '').replace(/[^\w.-]/g, '_').slice(0, 80);
      const contenido = String(b.contenido == null ? '' : b.contenido);
      if (!nombre) return res.status(400).json({ error: 'Falta el nombre' });
      if (Buffer.byteLength(contenido) > MAX_BYTES) return res.status(413).json({ error: 'Archivo muy grande' });
      const url = String(b.url || '').slice(0, 500);
      await admin.storage().bucket(BUCKET).file('juris/diag/' + nombre).save(contenido, {
        resumable: false,
        contentType: 'text/plain; charset=utf-8',
        metadata: { metadata: { firebaseStorageDownloadTokens: TOKEN_DIAG, origen: url } }
      });
      await db.ref('juris/diagUltimo').set({ nombre, url, bytes: Buffer.byteLength(contenido), t: Date.now() });
      return res.json({ ok: true });
    }
    if (b.tipo === 'pendientes') {
      const sala = salaValida(b.sala);
      const fechas = Array.isArray(b.fechas) ? b.fechas.map(String).filter(f => fechaISO(f)).slice(0, 500) : [];
      if (!sala) return res.status(400).json({ error: 'Sala inválida' });
      const hechos = (await db.ref('juris/dias/' + sala).once('value')).val() || {};
      return res.json({ ok: true, pendientes: fechas.filter(f => !(hechos[fechaISO(f)] && hechos[fechaISO(f)].listo)) });
    }
    if (b.tipo === 'sentencia') {
      const sala = salaValida(b.sala), m = b.meta || {};
      const doc = String(m.doc || '').replace(/\.html?$/i, '').replace(/[^\w-]/g, '').slice(0, 120);
      const fecha = fechaISO(m.fecha);
      const textoS = String(b.texto == null ? '' : b.texto);
      if (!sala || !doc || !fecha) return res.status(400).json({ error: 'Datos de la sentencia incompletos' });
      if (Buffer.byteLength(textoS) > MAX_BYTES) return res.status(413).json({ error: 'Texto muy grande' });
      const id = sala + '_' + doc;
      await admin.storage().bucket(BUCKET).file('juris/textos/' + sala + '/' + id + '.txt').save(textoS, { resumable: false, contentType: 'text/plain; charset=utf-8' });
      const ref = db.ref('juris/sentencias/' + id);
      const previa = (await ref.child('id').once('value')).val();
      const L = (v, n) => String(v == null ? '' : v).replace(/[\u0000-\u001f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, n);
      await ref.update({
        id, sala, fecha, doc,
        numero: L(m.numero, 40), expediente: L(m.expediente, 80), procedimiento: L(m.procedimiento, 200),
        partes: L(m.partes, 1500), decision: L(m.decision, 3000), ponente: L(m.ponente, 150),
        url: 'https://historico.tsj.gob.ve/decisiones/' + L(m.dir, 20).replace(/[^\w]/g, '') + '/' + L(m.mes, 20).replace(/[^\wñ]/gi, '') + '/' + doc + '.HTML',
        caracteres: textoS.length, recibida: Date.now()
      });
      if (!previa) await db.ref('juris/conteo/' + sala).transaction(n => (n || 0) + 1);
      return res.json({ ok: true, nueva: !previa });
    }
    if (b.tipo === 'diaListo') {
      const sala = salaValida(b.sala), f = fechaISO(b.fecha);
      if (!sala || !f) return res.status(400).json({ error: 'Datos inválidos' });
      await db.ref('juris/dias/' + sala + '/' + f).set({ listo: true, total: Math.max(0, Math.min(500, +b.total || 0)), t: Date.now() });
      await db.ref('juris/ultimaRecoleccion').set({ t: Date.now(), sala, fecha: f });
      return res.json({ ok: true });
    }
    return res.status(400).json({ error: 'Tipo desconocido' });
  } catch (e) {
    console.error(e);
    return res.status(500).json({ error: 'Error del servidor' });
  }
});
