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
        caracteres: textoS.length, recibida: Date.now(), dispositiva: dispositiva(textoS), dispositivaV: 1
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

// =====================================================================
// App Jurisprudencia Iuris: lectura para abogados registrados (sin IA)
// =====================================================================
const NOMBRE_SALA = { scp: 'Sala de Casación Penal', scon: 'Sala Constitucional' };

// Abogados registrados en Despacho Iuris (director o miembro de algún despacho) y el administrador
async function lector(context) {
  if (!context.auth) throw err('unauthenticated', 'Inicie sesión con su cuenta de Google.');
  if (esAdmin(context)) return context.auth.uid;
  const uid = context.auth.uid;
  const [d, u] = await Promise.all([db.ref('di/despachos/' + uid + '/creado').once('value'), db.ref('di/usuarios/' + uid + '/despachos').once('value')]);
  if (!d.exists() && !u.exists()) throw err('permission-denied', 'Para consultar la jurisprudencia regístrese gratis en Despacho Iuris.');
  return uid;
}

// Parte resolutiva ("dispositiva"): desde el último "administrando justicia…" hasta "Publíquese"
function dispositiva(t) {
  const ps = String(t || '').split(/\n+/).map(x => x.trim()).filter(Boolean);
  let i = -1;
  for (let k = ps.length - 1; k >= 0; k--) if (/administrando\s+justicia/i.test(ps[k]) && !/^[“"«]/.test(ps[k])) { i = k; break; }
  if (i < 0) for (let k = ps.length - 1; k >= 0; k--) if (/^(DECISI[OÓ]N|DISPOSITIVA|DISPOSITIVO)\.?$/i.test(ps[k])) { i = k + 1; break; }
  if (i < 0) return '';
  const out = [];
  for (let k = i; k < ps.length; k++) {
    if (/^(Publ[ií]quese|Dada,? firmada|Notif[ií]quese,? publ)/i.test(ps[k])) break;
    out.push(ps[k]);
    if (out.join('\n\n').length > 3500) break;
  }
  return out.join('\n\n').slice(0, 4000);
}

// Índice liviano (cache en memoria de la instancia)
let cacheIndice = null, cacheIndiceT = 0;
async function indice() {
  if (cacheIndice && Date.now() - cacheIndiceT < 5 * 60000) return cacheIndice;
  const todo = (await db.ref('juris/sentencias').once('value')).val() || {};
  cacheIndice = Object.values(todo).filter(x => x && x.id).map(x => ({
    id: x.id, s: x.sala, f: x.fecha, n: x.numero || '', e: x.expediente || '', p: x.procedimiento || '',
    d: String(x.decision || '').slice(0, 420), po: x.ponente || '', pa: String(x.partes || '').slice(0, 160), r: x.recibida || 0
  })).sort((a, b) => (b.f || '').localeCompare(a.f || '') || (+b.n || 0) - (+a.n || 0));
  cacheIndiceT = Date.now();
  return cacheIndice;
}

exports.jurisIndice = F.https.onCall(async (data, context) => {
  await lector(context);
  const lista = await indice();
  return { lista, salas: NOMBRE_SALA, actualizado: ((await db.ref('juris/ultimaRecoleccion').once('value')).val() || {}).t || null };
});

async function leerTexto(sala, id) {
  try { const [b] = await admin.storage().bucket(BUCKET).file('juris/textos/' + sala + '/' + id + '.txt').download(); return b.toString('utf8'); }
  catch (e) { return ''; }
}

exports.jurisFicha = F.runWith({ memory: '512MB' }).https.onCall(async (data, context) => {
  await lector(context);
  const id = String((data || {}).id || '').replace(/[^\w-]/g, '').slice(0, 140);
  const f = id && (await db.ref('juris/sentencias/' + id).once('value')).val();
  if (!f) throw err('not-found', 'No encontré esa sentencia.');
  const texto = await leerTexto(f.sala, id);
  if (texto && f.dispositivaV !== 1) {
    f.dispositiva = dispositiva(texto); f.dispositivaV = 1;
    await db.ref('juris/sentencias/' + id).update({ dispositiva: f.dispositiva, dispositivaV: 1 });
  }
  return { ficha: Object.assign({ salaNombre: NOMBRE_SALA[f.sala] || f.sala }, f), texto: (data || {}).conTexto ? texto : null };
});

// ---------- Buscador por caso (palabras clave, sin IA) ----------
const VACIAS = new Set('a al ante bajo cabe con contra de del desde durante en entre hacia hasta mediante para por segun sin so sobre tras y e ni o u que el la lo los las un una unos unas se su sus le les mi me te es son fue fueron ser ha han haber como mas pero porque cuando donde cual cuales quien este esta estos estas ese esa eso aquel muy ya no si tambien sido esta estan caso mi cliente hubo habia tiene tienen fue hay solo luego despues antes ademas otro otra mismo misma'.split(' '));
const norm = s => String(s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
// Raíz sencilla: "cautelares" -> "cautelar", "detenidos" -> "detenid"
const raiz = w => w.length > 6 ? w.slice(0, Math.max(5, w.length - 2)) : w;
function terminos(q) {
  const frases = [], txt = String(q || '').slice(0, 600).replace(/"([^"]{3,80})"/g, (m, f) => { frases.push(norm(f).trim()); return ' '; });
  const palabras = [...new Set(norm(txt).split(/[^a-z0-9ñ]+/).filter(w => w.length >= 3 && !VACIAS.has(w)))].slice(0, 25);
  return { frases, raices: [...new Set(palabras.map(raiz))] };
}
const cacheTextos = new Map();   // id -> { parrafos: [texto], normal: [texto normalizado] }
async function textosDe(lista) {
  const faltan = lista.filter(x => !cacheTextos.has(x.id));
  for (let i = 0; i < faltan.length; i += 24) {
    await Promise.all(faltan.slice(i, i + 24).map(async x => {
      const t = await leerTexto(x.s, x.id);
      const parrafos = t.split(/\n+/).map(p => p.trim()).filter(p => p.length > 40);
      cacheTextos.set(x.id, { parrafos, normal: parrafos.map(norm) });
    }));
  }
}
function contiene(pn, r) {
  const i = pn.indexOf(r);
  return i >= 0 && (i === 0 || !/[a-z0-9ñ]/.test(pn[i - 1]));
}
exports.jurisBuscar = F.runWith({ memory: '2GB', timeoutSeconds: 120 }).https.onCall(async (data, context) => {
  await lector(context);
  data = data || {};
  const { frases, raices } = terminos(data.q);
  if (!frases.length && !raices.length) throw err('invalid-argument', 'Escriba al menos una palabra clave (de 3 letras o más).');
  let lista = await indice();
  if (data.sala && NOMBRE_SALA[data.sala]) lista = lista.filter(x => x.s === data.sala);
  if (/^\d{4}-\d{2}-\d{2}$/.test(data.desde || '')) lista = lista.filter(x => x.f >= data.desde);
  await textosDe(lista);
  const N = lista.length || 1;
  // Frecuencia de documentos para dar más peso a las palabras raras
  const df = {};
  for (const x of lista) { const tx = cacheTextos.get(x.id); const todo = tx.normal.join('\n'); for (const r of raices) if (contiene(todo, r)) df[r] = (df[r] || 0) + 1; }
  const idf = r => Math.log(1 + N / (1 + (df[r] || 0)));
  const res = [];
  for (const x of lista) {
    const tx = cacheTextos.get(x.id);
    const meta = norm([x.p, x.d, x.pa].join(' '));
    if (frases.length && !frases.every(f => tx.normal.some(p => p.includes(f)) || meta.includes(f))) continue;
    // Qué palabras clave aparecen en cada párrafo
    const marcas = tx.normal.map(pn => {
      const m = new Set();
      for (const r of raices) if (contiene(pn, r)) m.add(r);
      for (const f of frases) if (pn.includes(f)) m.add('"' + f);
      return m;
    });
    const peso = t => t[0] === '"' ? 4 : idf(t);
    const enDoc = new Set(); marcas.forEach(m => m.forEach(t => enDoc.add(t)));
    for (const r of raices) if (contiene(meta, r)) enDoc.add(r);
    if (!enDoc.size) continue;
    // Mejor "ventana" de dos párrafos seguidos: ahí suele estar el criterio que sirve al caso
    let mejor = 0, mejorI = -1;
    for (let i = 0; i < marcas.length; i++) {
      const v = new Set([...marcas[i], ...(marcas[i + 1] || [])]);
      let s = 0; v.forEach(t => s += peso(t));
      if (s > mejor) { mejor = s; mejorI = i; }
    }
    let total = 0; enDoc.forEach(t => total += peso(t));
    const posibles = raices.reduce((a, r) => a + idf(r), 0) + frases.length * 4 || 1;
    const cobertura = Math.min(1, total / posibles);
    let puntos = Math.pow(mejor, 1.5) + total * 0.6;
    for (const r of raices) if (contiene(meta, r)) puntos += idf(r);
    // Fragmentos: los dos párrafos con más palabras clave (prefiriendo la mejor ventana)
    const orden = marcas.map((m, i) => ({ i, s: [...m].reduce((a, t) => a + peso(t), 0) + (i === mejorI || i === mejorI + 1 ? 0.5 : 0) }))
      .filter(o => o.s > 0.5).sort((a, b) => b.s - a.s).slice(0, 2).sort((a, b) => a.i - b.i);
    res.push({ x, puntos, cobertura, frag: orden.map(o => tx.parrafos[o.i].slice(0, 900)) });
  }
  res.sort((a, b) => b.puntos - a.puntos);
  return {
    total: res.length, revisadas: lista.length, terminos: raices.concat(frases),
    resultados: res.slice(0, 25).map(o => Object.assign({}, o.x, { cobertura: Math.round(o.cobertura * 100), fragmentos: o.frag }))
  };
});
