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
  const [c, d] = await Promise.all([db.ref('juris/config/recolector').once('value'), db.ref('juris/diagUltimo').once('value')]);
  return { tieneClave: !!(c.val() && c.val().hash), creada: c.val() ? c.val().creada : null, ultimo: d.val() || null };
});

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
    return res.status(400).json({ error: 'Tipo desconocido' });
  } catch (e) {
    console.error(e);
    return res.status(500).json({ error: 'Error del servidor' });
  }
});
