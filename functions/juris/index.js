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
        caracteres: textoS.length, recibida: Date.now(), dispositiva: dispositiva(textoS), articulos: listaArticulos(articulosDe(textoS)), dispositivaV: 2
      });
      if (!previa) {
        await db.ref('juris/conteo/' + sala).transaction(n => (n || 0) + 1);
        try { await revisarAlertas((await ref.once('value')).val(), textoS); } catch (e) { console.error('alertas', e); }
      }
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
  if (texto && f.dispositivaV !== 2) {
    f.dispositiva = dispositiva(texto); f.articulos = listaArticulos(articulosDe(texto)); f.dispositivaV = 2;
    await db.ref('juris/sentencias/' + id).update({ dispositiva: f.dispositiva, articulos: f.articulos, dispositivaV: 2 });
  }
  f.leyes = LEY_NOMBRE;
  return { ficha: Object.assign({ salaNombre: NOMBRE_SALA[f.sala] || f.sala }, f), texto: (data || {}).conTexto ? texto : null };
});

// ---------- Buscador por caso (palabras clave + sinónimos, sin IA) ----------
const VACIAS = new Set('a al ante bajo cabe con contra de del desde durante en entre hacia hasta mediante para por segun sin so sobre tras y e ni o u que el la lo los las un una unos unas se su sus le les mi me te es son fue fueron ser ha han haber como mas pero porque cuando donde cual cuales quien este esta estos estas ese esa eso aquel muy ya no si tambien sido estan caso cliente hubo habia tiene tienen hay solo luego despues antes ademas otro otra mismo misma art arts articulo articulos'.split(' '));
const norm = s => String(s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
// Raíz sencilla: "cautelares" -> "cautela", "detenidos" -> "deteni"
const raiz = w => w.length > 6 ? w.slice(0, Math.max(5, w.length - 2)) : w;

// Sinónimos jurídicos: si el abogado escribe cualquiera, se buscan todos los del grupo.
// Una palabra sola se busca por su raíz; varias palabras, como frase.
const SINONIMOS = [
  ['detencion', 'detenido', 'aprehension', 'aprehendido', 'arresto', 'captura', 'capturado'],
  ['flagrancia', 'flagrante'],
  ['privativa de libertad', 'privacion de libertad', 'privacion judicial preventiva', 'prision preventiva', 'encarcelamiento'],
  ['medida cautelar', 'cautelar sustitutiva', 'medidas cautelares', 'medida sustitutiva', 'arresto domiciliario', 'presentaciones periodicas'],
  ['amparo', 'accion de amparo', 'tutela constitucional'],
  ['habeas corpus', 'amparo a la libertad', 'amparo libertad'],
  ['nulidad', 'nulo', 'anular', 'anulacion', 'anula'],
  ['homicidio', 'asesinato', 'dar muerte'],
  ['droga', 'drogas', 'estupefacientes', 'psicotropicas', 'trafico de sustancias', 'narcotrafico', 'ley organica de drogas'],
  ['violencia de genero', 'violencia contra la mujer', 'vida libre de violencia', 'femicidio', 'violencia fisica', 'violencia psicologica'],
  ['prescripcion', 'prescrita', 'prescrito', 'extincion de la accion penal'],
  ['sobreseimiento', 'sobreseer', 'sobreseido'],
  ['apelacion', 'apelar', 'apelo', 'recurso de apelacion'],
  ['casacion', 'recurso de casacion'],
  ['avocamiento', 'avocarse', 'avoca'],
  ['extradicion', 'extraditado', 'extraditar'],
  ['revision constitucional', 'solicitud de revision'],
  ['debido proceso', 'derecho a la defensa', 'indefension', 'tutela judicial efectiva'],
  ['imputado', 'acusado', 'procesado', 'encausado', 'investigado', 'penado'],
  ['victima', 'agraviado', 'agraviada', 'ofendido'],
  ['fiscal', 'fiscalia', 'ministerio publico', 'representacion fiscal'],
  ['defensor', 'defensa tecnica', 'defensora', 'defensa privada', 'defensa publica'],
  ['pena', 'condena', 'condenado', 'sancion'],
  ['adolescente', 'menor de edad', 'nino', 'nina'],
  ['allanamiento', 'registro domiciliario', 'visita domiciliaria', 'inspeccion domiciliaria'],
  ['vehiculo', 'carro', 'automovil', 'camioneta', 'moto', 'motocicleta'],
  ['arma de fuego', 'pistola', 'revolver', 'escopeta', 'porte ilicito'],
  ['lapso', 'plazo', 'termino procesal'],
  ['retardo procesal', 'dilacion', 'retardo judicial', 'dilaciones indebidas'],
  ['robo', 'robo agravado', 'despojo'],
  ['hurto', 'hurto calificado', 'sustraccion'],
  ['estafa', 'fraude', 'enganar'],
  ['corrupcion', 'peculado', 'concusion', 'enriquecimiento ilicito'],
  ['secuestro', 'privacion ilegitima de libertad', 'plagio'],
  ['abuso sexual', 'violacion', 'acto carnal', 'actos lascivos'],
  ['juicio oral', 'audiencia de juicio', 'debate oral'],
  ['audiencia preliminar', 'admision de la acusacion', 'acusacion fiscal'],
  ['admision de los hechos', 'admitio los hechos', 'admitir los hechos'],
  ['excarcelacion', 'libertad plena', 'libertad inmediata', 'boleta de excarcelacion'],
  ['juez de control', 'tribunal de control', 'funciones de control'],
  ['ejecucion', 'juez de ejecucion', 'tribunal de ejecucion', 'redencion', 'formula alternativa'],
  ['inadmisible', 'inadmisibilidad', 'inadmite'],
  ['desestima', 'desestimacion', 'manifiestamente infundado', 'sin lugar']
].map(g => g.map(norm));

// Leyes que se reconocen al citar artículos
const LEYES = [
  ['COPP', /codigo organico procesal penal|\bc\.?o\.?p\.?p\b|texto adjetivo penal|ley adjetiva penal|norma adjetiva penal/],
  ['CRBV', /constitucion de la republica|\bconstitucion\b|texto constitucional|carta magna|\bc\.?r\.?b\.?v\b/],
  ['CP', /codigo penal(?! militar)|\bc\.p\b|texto sustantivo penal|ley sustantiva penal|norma sustantiva penal/],
  ['LOTSJ', /ley organica del tribunal supremo de justicia|\blotsj\b/],
  ['LOADGC', /ley organica de amparo|\bloadgc\b/],
  ['LOD', /ley organica de drogas|\blod\b/],
  ['LODMVLV', /derecho de las mujeres a una vida libre de violencia|\blodmvlv\b/],
  ['LOPNNA', /proteccion de ninos, ninas y adolescentes|\blopnna\b/],
  ['LOCDOFT', /delincuencia organizada y financiamiento al terrorismo|\blocdoft\b/],
  ['LCC', /ley contra la corrupcion/],
  ['CPC', /codigo de procedimiento civil|\bc\.?p\.?c\b/],
  ['CC', /codigo civil\b/],
  ['COJM', /codigo organico de justicia militar/],
  ['LOSJPE', /servicio de justicia penal|ley de reforma parcial/]
];
const LEY_NOMBRE = { COPP: 'Código Orgánico Procesal Penal', CRBV: 'Constitución', CP: 'Código Penal', LOTSJ: 'Ley Orgánica del TSJ', LOADGC: 'Ley Orgánica de Amparo', LOD: 'Ley Orgánica de Drogas', LODMVLV: 'Ley Orgánica sobre el Derecho de las Mujeres a una Vida Libre de Violencia', LOPNNA: 'LOPNNA', LOCDOFT: 'Ley contra la Delincuencia Organizada', LCC: 'Ley contra la Corrupción', CPC: 'Código de Procedimiento Civil', CC: 'Código Civil', COJM: 'Código Orgánico de Justicia Militar' };
function leyEn(t) {
  let mejor = null, pos = 1e9;
  for (const [k, re] of LEYES) { const m = t.match(re); if (m && m.index < pos) { pos = m.index; mejor = k; } }
  const e = t.search(/\b(eiusdem|ejusdem|ibidem|del mismo (codigo|texto|instrumento)|de dicho codigo|del citado)\b/);
  return { ley: mejor, pos, mismo: e >= 0 && e < pos };
}
// Artículos citados en el texto: { 'COPP 234': veces, ... }
function articulosDe(texto) {
  // Los numerales, ordinales y literales no son artículos: se quitan antes de leer los números
  const t = norm(texto).replace(/\s+/g, ' ').replace(/\b(numerales?|ordinales?|literales?|incisos?|apartes?|paragrafos?)\s*(?:(?:\d{1,3}|[a-z]\b)\s*[°º)]?\s*(?:,|y|e|al)?\s*)+/g, ' ');
  const re = /\bart(?:iculos?|s?\.)\s*((?:\d{1,4}\s*(?:[°ºo]\b)?(?:\s*(?:,|y|e|al)\s*)?)+)/g;
  const cuenta = {}; let ultima = null, m;
  while ((m = re.exec(t))) {
    const nums = (m[1].match(/\d{1,4}/g) || []).map(Number).filter(n => n > 0 && n < 1200).slice(0, 8);
    if (!nums.length) continue;
    const resto = t.slice(re.lastIndex, re.lastIndex + 140);
    const l = leyEn(resto);
    let ley = (l.mismo || !l.ley || l.pos > 110) ? (l.mismo ? ultima : null) : l.ley;
    if (!ley) continue;
    ultima = ley;
    for (const n of nums) if (n <= (ley === 'CRBV' ? 350 : 700)) cuenta[ley + ' ' + n] = (cuenta[ley + ' ' + n] || 0) + 1;
  }
  return cuenta;
}
const listaArticulos = c => Object.entries(c).sort((a, b) => b[1] - a[1]).slice(0, 30).map(([k]) => k);

// La consulta del abogado -> conceptos a buscar (cada uno con sus alternativas) y artículos pedidos
function terminos(q) {
  let txt = norm(String(q || '').slice(0, 600));
  const conceptos = [], articulos = [];
  // Artículos: "art. 234 COPP", "artículo 49 de la Constitución"
  txt = txt.replace(/\bart(?:iculos?|s?\.?)\s*(\d{1,4})\b([^"\d]{0,70})/g, (m0, n, cola) => {
    const l = leyEn(cola); const ley = l.ley && l.pos < 50 ? l.ley : '';
    articulos.push({ n: +n, ley });
    if (!ley) return ' ' + cola;
    const fin = cola.slice(l.pos).match(LEYES.find(x => x[0] === ley)[1]);
    return ' ' + cola.slice(0, l.pos) + cola.slice(l.pos + (fin ? fin[0].length : 0));
  });
  // Frases exactas entre comillas
  txt = txt.replace(/["“”«»]([^"“”«»]{3,80})["“”«»]/g, (m0, f) => { conceptos.push({ k: f.trim(), alts: [f.trim()], exacta: true }); return ' '; });
  txt = ' ' + txt.replace(/[^a-z0-9ñ]+/g, ' ') + ' ';
  // Grupos de sinónimos (las frases largas primero)
  for (const g of SINONIMOS) {
    const hit = g.slice().sort((a, b) => b.length - a.length).find(x => x.includes(' ') ? txt.includes(' ' + x + ' ') : txt.split(' ').some(w => w.length >= 3 && raiz(w) === raiz(x)));
    if (!hit) continue;
    conceptos.push({ k: hit, alts: [...new Set(g.map(x => x.includes(' ') ? x : raiz(x)))] });
    for (const x of g) {
      if (x.includes(' ')) txt = txt.split(' ' + x + ' ').join(' ');
      else txt = txt.split(' ').filter(w => !(w.length >= 3 && raiz(w) === raiz(x))).join(' ');
    }
    txt = ' ' + txt.trim() + ' ';
  }
  const palabras = [...new Set(txt.split(' ').filter(w => w.length >= 3 && !VACIAS.has(w) && !/^\d+$/.test(w)))].slice(0, 25);
  for (const w of palabras) if (!conceptos.some(c => c.alts.includes(raiz(w)))) conceptos.push({ k: w, alts: [raiz(w)] });
  return { conceptos: conceptos.slice(0, 30), articulos: articulos.slice(0, 5) };
}
function contiene(pn, r) {
  if (r.includes(' ')) return pn.includes(r);
  let i = pn.indexOf(r);
  while (i >= 0) { if (i === 0 || !/[a-z0-9ñ]/.test(pn[i - 1])) return true; i = pn.indexOf(r, i + 1); }
  return false;
}
const tieneConcepto = (pn, c) => c.exacta ? pn.includes(c.alts[0]) : c.alts.some(a => contiene(pn, a));
const citaArticulo = (arts, a) => Object.keys(arts).some(k => { const [l, n] = k.split(' '); return +n === a.n && (!a.ley || a.ley === l); });

const cacheTextos = new Map();   // id -> { parrafos, normal, arts }
const prepararTexto = t => {
  const parrafos = String(t || '').split(/\n+/).map(p => p.trim()).filter(p => p.length > 40);
  return { parrafos, normal: parrafos.map(norm), arts: articulosDe(t) };
};
async function textosDe(lista) {
  const faltan = lista.filter(x => !cacheTextos.has(x.id));
  for (let i = 0; i < faltan.length; i += 24)
    await Promise.all(faltan.slice(i, i + 24).map(async x => cacheTextos.set(x.id, prepararTexto(await leerTexto(x.s, x.id)))));
}

// Puntúa una sentencia para la consulta. null = no sirve.
function puntuar(tx, meta, q, idf) {
  const { conceptos, articulos } = q;
  for (const a of articulos) if (!citaArticulo(tx.arts, a)) return null;
  if (conceptos.some(c => c.exacta && !tx.normal.some(p => tieneConcepto(p, c)) && !tieneConcepto(meta, c))) return null;
  const peso = c => c.exacta ? 4 : idf(c);
  const marcas = tx.normal.map(pn => conceptos.filter(c => tieneConcepto(pn, c)));
  const enDoc = new Set(); marcas.forEach(m => m.forEach(c => enDoc.add(c)));
  conceptos.forEach(c => { if (tieneConcepto(meta, c)) enDoc.add(c); });
  if (!enDoc.size && !articulos.length) return null;
  // Mejor "ventana" de dos párrafos seguidos: ahí suele estar el criterio que sirve al caso
  let mejor = 0, mejorI = -1;
  for (let i = 0; i < marcas.length; i++) {
    const v = new Set([...marcas[i], ...(marcas[i + 1] || [])]);
    let s = 0; v.forEach(c => s += peso(c));
    if (s > mejor) { mejor = s; mejorI = i; }
  }
  let total = 0; enDoc.forEach(c => total += peso(c));
  const posibles = conceptos.reduce((a, c) => a + peso(c), 0) || 1;
  const cobertura = conceptos.length ? Math.min(1, total / posibles) : 1;
  let puntos = Math.pow(mejor, 1.5) + total * 0.6;
  conceptos.forEach(c => { if (tieneConcepto(meta, c)) puntos += peso(c); });
  for (const a of articulos) puntos += 3 + Math.min(5, Object.entries(tx.arts).filter(([k]) => k.endsWith(' ' + a.n)).reduce((x, [, v]) => x + v, 0));
  // Fragmentos: los dos párrafos con más coincidencias (prefiriendo la mejor ventana);
  // si solo se buscó un artículo, el párrafo donde se cita
  let orden = marcas.map((m, i) => ({ i, s: m.reduce((a, c) => a + peso(c), 0) + (i === mejorI || i === mejorI + 1 ? 0.5 : 0) }))
    .filter(o => o.s > 0.5);
  if (!orden.length && articulos.length) orden = tx.normal.map((pn, i) => ({ i, s: articulos.some(a => new RegExp('\\bart(iculos?|s?\\.)\\s*' + a.n + '\\b').test(pn)) ? 1 : 0 })).filter(o => o.s);
  orden = orden.sort((a, b) => b.s - a.s).slice(0, 2).sort((a, b) => a.i - b.i);
  return { puntos, cobertura, frag: orden.map(o => tx.parrafos[o.i].slice(0, 900)) };
}

exports.jurisBuscar = F.runWith({ memory: '2GB', timeoutSeconds: 120 }).https.onCall(async (data, context) => {
  await lector(context);
  data = data || {};
  const q = terminos(data.q);
  if (!q.conceptos.length && !q.articulos.length) throw err('invalid-argument', 'Escriba al menos una palabra clave (de 3 letras o más) o un artículo, por ejemplo: art. 236 COPP.');
  let lista = await indice();
  if (data.sala && NOMBRE_SALA[data.sala]) lista = lista.filter(x => x.s === data.sala);
  if (/^\d{4}-\d{2}-\d{2}$/.test(data.desde || '')) lista = lista.filter(x => x.f >= data.desde);
  await textosDe(lista);
  const N = lista.length || 1, df = new Map();
  for (const x of lista) { const tx = cacheTextos.get(x.id); for (const c of q.conceptos) if (tx.normal.some(p => tieneConcepto(p, c))) df.set(c, (df.get(c) || 0) + 1); }
  const idf = c => Math.log(1 + N / (1 + (df.get(c) || 0)));
  const res = [];
  for (const x of lista) {
    const r = puntuar(cacheTextos.get(x.id), norm([x.p, x.d, x.pa].join(' ')), q, idf);
    if (r) res.push(Object.assign({ x }, r));
  }
  res.sort((a, b) => b.puntos - a.puntos);
  const resaltar = [].concat(...q.conceptos.map(c => c.alts)).concat(q.articulos.map(a => 'art' + '|' + a.n));
  return {
    total: res.length, revisadas: lista.length, terminos: resaltar,
    entendido: q.conceptos.map(c => c.alts.length > 1 ? c.k + ' (y sinónimos)' : c.k).concat(q.articulos.map(a => 'art. ' + a.n + (a.ley ? ' ' + a.ley : ''))),
    resultados: res.slice(0, 25).map(o => Object.assign({}, o.x, { cobertura: Math.round(o.cobertura * 100), fragmentos: o.frag }))
  };
});

// ---------- Alertas por tema ----------
//   juris/alertas/{uid}/temas/{k} = { q, creado }
//   juris/alertas/{uid}/nuevas/{idSentencia} = { tema, t }
//   juris/tokens/{uid}/{hash} = { token, creado }   (teléfonos con avisos de jurisprudencia)
const MAX_TEMAS = 10;
exports.jurisAlertas = F.https.onCall(async (data, context) => {
  const uid = await lector(context);
  data = data || {};
  const ref = db.ref('juris/alertas/' + uid);
  if (data.accion === 'crear') {
    const q = String(data.q || '').replace(/\s+/g, ' ').trim().slice(0, 200);
    const t = terminos(q);
    if (!t.conceptos.length && !t.articulos.length) throw err('invalid-argument', 'Escriba el tema con al menos una palabra clave.');
    const temas = (await ref.child('temas').once('value')).val() || {};
    if (Object.keys(temas).length >= MAX_TEMAS) throw err('resource-exhausted', 'Puede tener hasta ' + MAX_TEMAS + ' alertas. Borre una para agregar otra.');
    if (Object.values(temas).some(x => norm(x.q) === norm(q))) throw err('already-exists', 'Ya tiene esa alerta.');
    await ref.child('temas').push({ q, creado: Date.now() });
  } else if (data.accion === 'borrar') {
    const k = String(data.k || '').replace(/[.#$\[\]\/]/g, '');
    if (k) await ref.child('temas/' + k).set(null);
  } else if (data.accion === 'vista') {
    const id = String(data.id || '').replace(/[^\w-]/g, '');
    if (id) await ref.child('nuevas/' + id).set(null);
  } else if (data.accion === 'vistasTodas') {
    await ref.child('nuevas').set(null);
  }
  const v = (await ref.once('value')).val() || {};
  const tk = (await db.ref('juris/tokens/' + uid).once('value')).val();
  return {
    temas: Object.entries(v.temas || {}).map(([k, x]) => ({ k, q: x.q, creado: x.creado })).sort((a, b) => b.creado - a.creado),
    nuevas: await Promise.all(Object.entries(v.nuevas || {}).sort((a, b) => b[1].t - a[1].t).slice(0, 50).map(async ([id, x]) => {
      const f = (await db.ref('juris/sentencias/' + id).once('value')).val() || {};
      return { id, tema: x.tema, t: x.t, s: f.sala, f: f.fecha, n: f.numero || '', e: f.expediente || '', p: f.procedimiento || '', d: String(f.decision || '').slice(0, 420), po: f.ponente || '' };
    })),
    avisos: !!tk
  };
});

exports.jurisRegistrarPush = F.https.onCall(async (data, context) => {
  const uid = await lector(context);
  const token = String((data || {}).token || '');
  if (!token || token.length > 4096) throw err('invalid-argument', 'Falta la clave del dispositivo.');
  await db.ref('juris/tokens/' + uid + '/' + crypto.createHash('sha1').update(token).digest('hex')).set({ token, creado: Date.now() });
  return { ok: true };
});

async function pushJuris(uid, title, body, url) {
  const [a, b] = await Promise.all([db.ref('juris/tokens/' + uid).once('value'), db.ref('di/tokens/' + uid).once('value')]);
  const lista = [];
  Object.entries(a.val() || {}).forEach(([k, v]) => v && v.token && lista.push({ ruta: 'juris/tokens/' + uid + '/' + k, token: v.token }));
  Object.entries(b.val() || {}).forEach(([k, v]) => v && v.token && !lista.some(x => x.token === v.token) && lista.push({ ruta: null, token: v.token }));
  if (!lista.length) return 0;
  try {
    const r = await admin.messaging().sendEachForMulticast({
      tokens: lista.map(x => x.token),
      data: { title: String(title).slice(0, 80), body: String(body).slice(0, 240), url, tag: 'juris-alerta' },
      webpush: { headers: { Urgency: 'normal', TTL: '172800' } }
    });
    const borrar = {};
    r.responses.forEach((x, i) => { const c = x.error && x.error.code; if (!x.success && lista[i].ruta && /not-registered|invalid-registration/.test(c || '')) borrar[lista[i].ruta] = null; });
    if (Object.keys(borrar).length) await db.ref().update(borrar);
    return r.successCount;
  } catch (e) { console.error('pushJuris', e.message); return 0; }
}

// Revisa las alertas de todos los abogados contra una sentencia que acaba de llegar
async function revisarAlertas(f, texto) {
  const todas = (await db.ref('juris/alertas').once('value')).val() || {};
  const tx = prepararTexto(texto), meta = norm([f.procedimiento, f.decision, f.partes].join(' '));
  const fechaMs = Date.parse(f.fecha + 'T12:00:00Z');
  for (const [uid, a] of Object.entries(todas)) {
    for (const t of Object.values((a && a.temas) || {})) {
      if (!t || !t.q || fechaMs < (t.creado || 0) - 15 * 86400000) continue;   // no avisar de sentencias viejas
      const q = terminos(t.q);
      const r = puntuar(tx, meta, q, () => 1);
      if (!r || r.cobertura < 0.75) continue;
      await db.ref('juris/alertas/' + uid + '/nuevas/' + f.id).set({ tema: t.q, t: Date.now() });
      await pushJuris(uid, '📚 Nueva sentencia: ' + t.q, (NOMBRE_SALA[f.sala] || f.sala) + ' · Sent. N° ' + f.numero + ' del ' + f.fecha.split('-').reverse().join('/') + (f.procedimiento ? ' · ' + f.procedimiento : ''),
        './jurisprudencia.html?s=' + encodeURIComponent(f.id));
      break;
    }
  }
}
