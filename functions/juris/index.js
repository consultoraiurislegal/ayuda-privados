// ===== Jurisprudencia Iuris: funciones del servidor (codebase "juris") =====
// El TSJ solo responde a conexiones venezolanas, así que la descarga la hace un
// "recolector" (teléfono con datos venezolanos, Termux). Aquí solo se RECIBE lo
// que el recolector envía, protegido con una clave que genera el administrador.
const functions = require('firebase-functions');
const admin = require('firebase-admin');
const crypto = require('crypto');
const A = require('./analisis');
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
  await cargarExtras();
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
      await ref.update(camposAnalisis(textoS, { sala, numero: L(m.numero, 40), fecha }));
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

// Análisis sin IA: estructura (qué dice la Sala), carácter vinculante y criterio reiterado/nuevo
const ANAL = 3;
const CALCULADORA = 'https://consultoraiuris.web.app/calculadora/';
function camposAnalisis(texto, f) {
  const disp = dispositiva(texto);
  const an = A.analizar(texto, { sala: f.sala, numero: f.numero, fecha: f.fecha, dispositiva: disp });
  return {
    dispositiva: disp, articulos: listaArticulos(articulosDe(texto)), dispositivaV: ARTV,
    vinculante: an.vinculante, vinculanteFrase: an.vinculanteFrase, criterio: an.criterio, criterioTextual: an.criterioTextual.length ? an.criterioTextual : null, estructura: an.estructura, analisisV: ANAL
  };
}
const analisisViejo = f => f.dispositivaV !== ARTV || f.analisisV !== ANAL;
// ¿La consulta pide un cálculo (cómputo, redención, fechas de beneficios)? La IA no debe hacer cuentas.
const pideCalculo = q => /\b(calcul\w*|computo|computar|computame|cuando (le|me|se|nos)? ?(corresponde|toca|cumple|vence|sale)|fecha (de|del|para) (cumplimiento|vencimiento|libertad|egreso|optar)|cuanto (tiempo )?(le |me )?(falta|queda|lleva|faltaria)|redenci\w*|redimi\w*|cuanta pena|pena (que le )?(falta|resta|restante)|dosimetri\w*|cuanto (le|me) (dan|darian|corresponde)|tiempo (de|para) (optar|acceder|cumplir)|(1|un|una) ?(\/|tercio|cuarto|mitad)[^.]{0,30}(pena|condena)|termino medio|rebaja de (la )?pena)\b/.test(norm(q));

// Índice liviano (cache en memoria de la instancia)
let cacheIndice = null, cacheIndiceT = 0;
async function indice() {
  if (cacheIndice && Date.now() - cacheIndiceT < 5 * 60000) return cacheIndice;
  const todo = (await db.ref('juris/sentencias').once('value')).val() || {};
  cacheIndice = Object.values(todo).filter(x => x && x.id).map(x => ({
    id: x.id, s: x.sala, f: x.fecha, n: x.numero || '', e: x.expediente || '', p: x.procedimiento || '',
    d: String(x.decision || '').slice(0, 420), po: x.ponente || '', pa: String(x.partes || '').slice(0, 160), r: x.recibida || 0,
    v: x.vinculante ? 1 : 0, c: x.criterio ? (x.criterio.estado === 'cambio' ? 'c' : x.criterio.estado === 'reiterado' ? 'r' : '') : '',
    pr: x.criterio ? (x.criterio.precedentes || []).map(p => A.claveSent(p.sala, p.numero, p.fecha)) : [],
    ct: x.criterioTextual || null
  })).sort((a, b) => (b.f || '').localeCompare(a.f || '') || (+b.n || 0) - (+a.n || 0));
  cacheIndiceT = Date.now();
  return cacheIndice;
}

exports.jurisIndice = F.runWith({ memory: '1GB', timeoutSeconds: 120 }).https.onCall(async (data, context) => {
  await lector(context);
  const lista = (await indice()).map(({ pr, ct, ...x }) => x);
  return { lista, salas: NOMBRE_SALA, actualizado: ((await db.ref('juris/ultimaRecoleccion').once('value')).val() || {}).t || null };
});

async function leerTexto(sala, id) {
  try { const [b] = await admin.storage().bucket(BUCKET).file('juris/textos/' + sala + '/' + id + '.txt').download(); return b.toString('utf8'); }
  catch (e) { return ''; }
}

exports.jurisFicha = F.runWith({ memory: '1GB' }).https.onCall(async (data, context) => {
  await cargarExtras();
  await lector(context);
  const id = String((data || {}).id || '').replace(/[^\w-]/g, '').slice(0, 140);
  const f = id && (await db.ref('juris/sentencias/' + id).once('value')).val();
  if (!f) throw err('not-found', 'No encontré esa sentencia.');
  const texto = await leerTexto(f.sala, id);
  if (texto && analisisViejo(f)) {
    const c = camposAnalisis(texto, f); Object.assign(f, c);
    await db.ref('juris/sentencias/' + id).update(c);
    cacheIndice = null;
  }
  // Precedentes que están en la base y sentencias posteriores que reiteran esta
  const lista = await indice(), porClave = new Map(lista.map(x => [A.claveSent(x.s, x.n, x.f), x]));
  if (f.criterio) f.criterio.precedentes = (f.criterio.precedentes || []).map(p => { const x = porClave.get(A.claveSent(p.sala, p.numero, p.fecha)); return x ? Object.assign({}, p, { id: x.id }) : p; });
  const propia = A.claveSent(f.sala, f.numero, f.fecha);
  f.reiteradaPor = lista.filter(x => x.id !== f.id && (x.pr || []).includes(propia)).slice(0, 20).map(x => ({ id: x.id, s: x.s, n: x.n, f: x.f }));
  const conTexto = (data || {}).conTexto;
  if (conTexto && texto) {
    const e = A.estructura(texto);
    f.etiquetas = A.ROL;
    f.roles = e.reconocida ? e.parrafos.map(o => o.rol) : null;
    f.detalles = e.reconocida ? e.parrafos.map(o => o.det || '') : null;
  }
  f.leyes = LEY_NOMBRE;
  try { f.vigencia = (await alertasVigencia(f)).map(a => ({ ley: a.ley, num: a.num, reforma: a.reforma, anterior: { gaceta: a.anterior.gaceta, fecha: a.anterior.fecha }, equivalente: a.equivalente ? a.equivalente.num : null })); } catch (e) { console.error('vigencia', e); }
  return { ficha: Object.assign({ salaNombre: NOMBRE_SALA[f.sala] || f.sala }, f), texto: conTexto ? texto : null };
});

// ---------- Buscador por caso (palabras clave + sinónimos, sin IA) ----------
const VACIAS = new Set('a al ante bajo cabe con contra de del desde durante en entre hacia hasta mediante para por segun sin so sobre tras y e ni o u que el la lo los las un una unos unas se su sus le les mi me te es son fue fueron ser ha han haber como mas pero porque cuando donde cual cuales quien este esta estos estas ese esa eso aquel muy ya no si tambien sido estan caso cliente hubo habia tiene tienen hay solo luego despues antes ademas otro otra mismo misma art arts articulo articulos quiero necesito paso pasa hicieron hizo dijeron dijo puedo hacer hace tengo tenia estaba estaban mio mia mis nos nuestro nuestra usted ustedes ellos ella yo senor senora favor ayuda'.split(' '));
const norm = s => String(s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
// Raíz sencilla: "cautelares" -> "cautela*", "detenidos" -> "deteni*" (el * admite hasta 4 letras más).
// Las palabras cortas se buscan completas (con su plural): "casa" no encuentra "casación", "orden" no encuentra "ordena".
const raiz = w => w.length > 6 ? w.slice(0, Math.max(5, w.length - 2)) + '*' : w;
const reCache = new Map();
function reAlt(a) {
  let r = reCache.get(a);
  if (!r) {
    const esRaiz = a.endsWith('*'), b = esRaiz ? a.slice(0, -1) : a;
    r = { b, re: new RegExp('(?:^|[^a-z0-9ñ])' + b.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + (esRaiz ? '[a-zñ]{0,4}' : '(?:s|es)?') + '(?![a-z0-9ñ])') };
    reCache.set(a, r);
  }
  return r;
}
// ¿La palabra suelta w corresponde a x (palabra del diccionario)?
const esPalabra = (w, x) => w.length >= 3 && (raiz(w) === raiz(x) || contiene(w, raiz(x)));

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
  ['allanamiento', 'allanar', 'allanaron', 'registro domiciliario', 'visita domiciliaria', 'inspeccion domiciliaria', 'irrupcion'],
  ['sin orden judicial', 'sin orden de allanamiento', 'sin orden', 'orden de allanamiento', 'orden judicial', 'autorizacion judicial'],
  ['domicilio', 'hogar', 'vivienda', 'morada', 'residencia', 'casa', 'inviolabilidad del hogar', 'inviolabilidad del domicilio'],
  ['policia', 'policias', 'funcionarios policiales', 'cuerpo policial', 'cicpc', 'guardia nacional', 'funcionarios actuantes'],
  ['prueba ilicita', 'prueba ilegal', 'pruebas ilicitas', 'licitud de la prueba', 'ilicitud de la prueba', 'prueba obtenida ilegalmente'],
  ['cadena de custodia'],
  ['experticia', 'peritaje', 'perito', 'experto'],
  ['testigo', 'testigos', 'testimonio', 'testimonial'],
  ['tortura', 'tratos crueles', 'trato cruel', 'tratos inhumanos'],
  ['lesiones', 'lesiones personales', 'lesiones graves', 'lesiones leves'],
  ['extorsion', 'extorsionar', 'vacuna'],
  ['legitimacion de capitales', 'lavado de dinero', 'blanqueo de capitales'],
  ['asociacion para delinquir', 'asociacion ilicita', 'agavillamiento', 'delincuencia organizada'],
  ['audiencia de presentacion', 'presentacion del imputado', 'audiencia de calificacion'],
  ['motivacion', 'inmotivacion', 'falta de motivacion', 'inmotivada', 'motivar'],
  ['libertad condicional', 'destacamento de trabajo', 'regimen abierto', 'suspension condicional de la ejecucion', 'confinamiento'],
  ['acuerdo reparatorio', 'suspension condicional del proceso', 'principio de oportunidad'],
  ['recusacion', 'recusar', 'inhibicion', 'inhibirse'],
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
// Grupos "de apoyo": palabras que aparecen en casi cualquier sentencia penal o que solo describen el caso.
// Ayudan a ordenar, pero por sí solas no hacen pertinente una sentencia.
const APOYO = new Set(['imputado', 'victima', 'fiscal', 'defensor', 'pena', 'casacion', 'apelacion', 'lapso', 'inadmisible', 'desestima', 'juez de control', 'vehiculo', 'domicilio', 'sin orden judicial', 'policia']);
// Artículos clave de cada tema: si la sentencia los cita, sube en la lista (no la hace pertinente por sí solo).
const ARTS_TEMA = {
  allanamiento: ['CRBV 47', 'COPP 196'], 'sin orden judicial': ['CRBV 47', 'COPP 196'], domicilio: ['CRBV 47'],
  detencion: ['CRBV 44'], flagrancia: ['CRBV 44', 'COPP 234'], 'privativa de libertad': ['COPP 236', 'COPP 237', 'COPP 238'],
  'medida cautelar': ['COPP 242'], amparo: ['CRBV 27'], 'habeas corpus': ['CRBV 27'], 'debido proceso': ['CRBV 49'],
  prescripcion: ['CP 108', 'CP 110'], sobreseimiento: ['COPP 300'], 'admision de los hechos': ['COPP 375'],
  homicidio: ['CP 405', 'CP 406'], robo: ['CP 455', 'CP 458'], hurto: ['CP 451', 'CP 453'], estafa: ['CP 462'],
  droga: ['LOD 149'], 'revision constitucional': ['CRBV 336']
};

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
  ['COPEN', /codigo organico penitenciario/],
  ['LECDI', /delitos informaticos/],
  ['LCSE', /secuestro y (?:la )?extorsion/],
  ['LHRV', /hurto y robo de vehiculos/],
  ['LDCAM', /control de armas y municiones/],
  ['LCOD', /ley constitucional contra el odio/],
  ['LPA', /ley penal del ambiente/],
  ['LPVT', /proteccion de victimas, testigos/],
  ['LOTP', /contra la trata de personas/],
  ['LOSJPE', /servicio de justicia penal|ley de reforma parcial/]
];
const LEY_NOMBRE = { COPP: 'Código Orgánico Procesal Penal', CRBV: 'Constitución', CP: 'Código Penal', LOTSJ: 'Ley Orgánica del TSJ', LOADGC: 'Ley Orgánica de Amparo', LOD: 'Ley Orgánica de Drogas', LODMVLV: 'Ley Orgánica sobre el Derecho de las Mujeres a una Vida Libre de Violencia', LOPNNA: 'LOPNNA', LOCDOFT: 'Ley contra la Delincuencia Organizada', LCC: 'Ley contra la Corrupción', CPC: 'Código de Procedimiento Civil', CC: 'Código Civil', COJM: 'Código Orgánico de Justicia Militar', COPEN: 'Código Orgánico Penitenciario', LECDI: 'Ley Especial contra los Delitos Informáticos', LCSE: 'Ley contra el Secuestro y la Extorsión', LHRV: 'Ley sobre el Hurto y Robo de Vehículos Automotores', LDCAM: 'Ley para el Desarme y Control de Armas y Municiones', LCOD: 'Ley Constitucional contra el Odio', LPA: 'Ley Penal del Ambiente', LPVT: 'Ley de Protección de Víctimas, Testigos y demás Sujetos Procesales', LOTP: 'Ley Orgánica contra la Trata de Personas' };
// Leyes agregadas por el administrador (p. ej., importadas de la Calculadora Penal): juris/config/leyesExtra/{COD} { nombre, patron }
let extrasT = 0, ARTV = 3;
async function cargarExtras(forzar) {
  if (!forzar && Date.now() - extrasT < 5 * 60000) return;
  extrasT = Date.now();
  const ex = (await db.ref('juris/config/leyesExtra').once('value')).val() || {};
  for (const [k, v] of Object.entries(ex)) {
    if (!v || !v.patron) continue;
    LEY_NOMBRE[k] = v.nombre || k;
    let re; try { re = new RegExp(v.patron); } catch (e) { continue; }
    const i = LEYES.findIndex(x => x[0] === k);
    if (i >= 0) LEYES[i][1] = re; else LEYES.splice(LEYES.length - 1, 0, [k, re]);
  }
  ARTV = Number((await db.ref('juris/config/artV').once('value')).val()) || 3;
}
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
  txt = txt.replace(/["“”«»]([^"“”«»]{3,80})["“”«»]/g, (m0, f) => { conceptos.push({ k: f.trim(), alts: [f.trim()], exacta: true, principal: true }); return ' '; });
  txt = ' ' + txt.replace(/[^a-z0-9ñ]+/g, ' ') + ' ';
  // Grupos de sinónimos (las frases largas primero)
  for (const g of SINONIMOS) {
    const hit = g.slice().sort((a, b) => b.length - a.length).find(x => x.includes(' ') ? txt.includes(' ' + x + ' ') : txt.split(' ').some(w => esPalabra(w, x)));
    if (!hit) continue;
    conceptos.push({ k: hit, alts: [...new Set(g.map(x => x.includes(' ') ? x : raiz(x)))], principal: !APOYO.has(g[0]), tema: g[0] });
    for (const x of g) {
      if (x.includes(' ')) txt = txt.split(' ' + x + ' ').join(' ');
      else txt = txt.split(' ').filter(w => !esPalabra(w, x)).join(' ');
    }
    txt = ' ' + txt.trim() + ' ';
  }
  const palabras = [...new Set(txt.split(' ').filter(w => w.length >= 3 && !VACIAS.has(w) && !/^\d+$/.test(w)))].slice(0, 25);
  for (const w of palabras) if (!conceptos.some(c => c.alts.includes(raiz(w)))) conceptos.push({ k: w, alts: [raiz(w)] });
  return { conceptos: conceptos.slice(0, 30), articulos: articulos.slice(0, 5) };
}
function contiene(pn, a) { const r = reAlt(a); return pn.includes(r.b) && r.re.test(pn); }
const tieneConcepto = (pn, c) => c.exacta ? pn.includes(c.alts[0]) : c.alts.some(a => contiene(pn, a));
const citaArticulo = (arts, a) => Object.keys(arts).some(k => { const [l, n] = k.split(' '); return +n === a.n && (!a.ley || a.ley === l); });

const cacheTextos = new Map();   // id -> { parrafos, normal, arts }
const prepararTexto = t => {
  const e = A.estructura(t);
  const ps = e.parrafos.filter(o => o.rol !== 'titulo' && o.t.length > 40);
  return { parrafos: ps.map(o => o.t), roles: ps.map(o => o.rol), dets: ps.map(o => o.det || ''), reconocida: e.reconocida, normal: ps.map(o => norm(o.t)), arts: articulosDe(t) };
};
const pesoRol = (tx, i) => tx.reconocida ? (A.PESO[tx.roles[i]] || 0.5) : 1;
async function textosDe(lista) {
  const faltan = lista.filter(x => !cacheTextos.has(x.id));
  for (let i = 0; i < faltan.length; i += 24)
    await Promise.all(faltan.slice(i, i + 24).map(async x => cacheTextos.set(x.id, prepararTexto(await leerTexto(x.s, x.id)))));
}

// Ordena las sentencias por pertinencia y les asigna un nivel: alta, media o baja ("relacionada de lejos").
function rankear(lista, q) {
  const N = lista.length || 1, df = new Map();
  for (const x of lista) { const tx = cacheTextos.get(x.id); for (const c of q.conceptos) if (tx.normal.some(p => tieneConcepto(p, c))) df.set(c, (df.get(c) || 0) + 1); }
  q.conceptos.forEach(c => { c.frac = (df.get(c) || 0) / N; });
  const idf = c => Math.log(1 + N / (1 + (df.get(c) || 0)));
  const res = [];
  for (const x of lista) {
    const r = puntuar(cacheTextos.get(x.id), norm([x.p, x.d, x.pa].join(' ')), q, idf);
    if (r) res.push(Object.assign({ x }, r));
  }
  const top = res.reduce((m, o) => Math.max(m, o.puntos), 0) || 1;
  const ORDEN = { alta: 0, media: 1, baja: 2 };
  for (const o of res) {
    const rel = o.puntos / top;
    o.nivel = o.completo && o.enSala && rel >= 0.35 ? 'alta' : rel >= 0.2 && (o.completo || o.cobertura >= 0.5) ? 'media' : 'baja';
  }
  return res.sort((a, b) => ORDEN[a.nivel] - ORDEN[b.nivel] || b.puntos - a.puntos);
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
  // Concepto principal obligatorio: si la consulta trae temas jurídicos (allanamiento, flagrancia…),
  // la sentencia debe tratar al menos la mitad de ellos. Si no trae, debe tener alguna palabra
  // poco común: las palabras que están en casi todas las sentencias (frac >= 0.5) no bastan.
  const principales = conceptos.filter(c => c.principal);
  const distintivos = conceptos.filter(c => !c.principal && !(c.frac >= 0.5));
  const hayP = principales.filter(c => enDoc.has(c)).length;
  if (principales.length) { if (hayP < Math.ceil(principales.length / 2)) return null; }
  else if (distintivos.length) { if (!distintivos.some(c => enDoc.has(c)) && !articulos.length) return null; }
  else if (!articulos.length && conceptos.length > 1 && enDoc.size < conceptos.length) return null;
  const completo = principales.length ? hayP === principales.length : (distintivos.length ? distintivos.every(c => enDoc.has(c)) : true);
  // ¿El tema aparece en lo que razona la Sala (no solo en alegatos o antecedentes)?
  const claves = principales.length ? principales : (distintivos.length ? distintivos : conceptos);
  const enSala = !tx.reconocida || marcas.some((m, i) => A.DE_LA_SALA.has(tx.roles[i]) && m.some(c => claves.includes(c))) || claves.some(c => tieneConcepto(meta, c));
  // Mejor "ventana" de dos párrafos seguidos: ahí suele estar el criterio que sirve al caso
  // (lo que razona la Sala pesa más que los alegatos de las partes o la decisión recurrida)
  let mejor = 0, mejorI = -1;
  for (let i = 0; i < marcas.length; i++) {
    const v = new Set([...marcas[i], ...(marcas[i + 1] || [])]);
    let s = 0; v.forEach(c => s += peso(c));
    s *= Math.max(pesoRol(tx, i), i + 1 < marcas.length ? pesoRol(tx, i + 1) : 0);
    if (s > mejor) { mejor = s; mejorI = i; }
  }
  let total = 0; enDoc.forEach(c => total += peso(c));
  const posibles = conceptos.reduce((a, c) => a + peso(c), 0) || 1;
  const cobertura = conceptos.length ? Math.min(1, total / posibles) : 1;
  let puntos = Math.pow(mejor, 1.5) + total * 0.6;
  conceptos.forEach(c => { if (tieneConcepto(meta, c)) puntos += peso(c); });
  for (const a of articulos) puntos += 3 + Math.min(5, Object.entries(tx.arts).filter(([k]) => k.endsWith(' ' + a.n)).reduce((x, [, v]) => x + v, 0));
  // Artículos clave del tema citados en la sentencia (p. ej., allanamiento -> art. 47 CRBV, art. 196 COPP)
  const artsTema = new Set(); conceptos.forEach(c => (ARTS_TEMA[c.tema] || []).forEach(k => artsTema.add(k)));
  let bonoArt = 0; artsTema.forEach(k => { if (tx.arts[k]) bonoArt += 1; });
  puntos += Math.min(3, bonoArt) * 1.2;
  // Fragmentos: los dos párrafos con más coincidencias (prefiriendo la mejor ventana);
  // si solo se buscó un artículo, el párrafo donde se cita
  let orden = marcas.map((m, i) => ({ i, s: m.reduce((a, c) => a + peso(c), 0) * pesoRol(tx, i) + (i === mejorI || i === mejorI + 1 ? 0.5 : 0) }))
    .filter(o => o.s > 0.5);
  if (!orden.length && articulos.length) orden = tx.normal.map((pn, i) => ({ i, s: articulos.some(a => new RegExp('\\bart(iculos?|s?\\.)\\s*' + a.n + '\\b').test(pn)) ? 1 : 0 })).filter(o => o.s);
  // Con estructura reconocida, los extractos principales son de la Sala; lo demás va a "Ver contexto"
  const deSala = i => !tx.reconocida || A.DE_LA_SALA.has(tx.roles[i]);
  if (tx.reconocida && orden.some(o => deSala(o.i))) orden = orden.filter(o => deSala(o.i));
  orden = orden.sort((a, b) => b.s - a.s).slice(0, 2).sort((a, b) => a.i - b.i);
  const usados = new Set(orden.map(o => o.i));
  const ctx = !tx.reconocida ? [] : marcas.map((m, i) => ({ i, s: m.reduce((a, c) => a + peso(c), 0) }))
    .filter(o => o.s > 0.5 && !usados.has(o.i) && A.CONTEXTO.has(tx.roles[o.i]))
    .sort((a, b) => b.s - a.s).slice(0, 3).sort((a, b) => a.i - b.i)
    .map(o => ({ t: tx.parrafos[o.i].slice(0, 900), et: tx.dets[o.i] || A.ROL[tx.roles[o.i]] }));
  return { puntos, cobertura, completo, enSala, frag: orden.map(o => tx.parrafos[o.i].slice(0, 900)), fragRol: orden.map(o => tx.reconocida ? tx.roles[o.i] : 'desconocido'), fragEt: orden.map(o => tx.reconocida ? (tx.dets[o.i] || A.ROL[tx.roles[o.i]]) : ''), ctx };
}

exports.jurisBuscar = F.runWith({ memory: '2GB', timeoutSeconds: 120 }).https.onCall(async (data, context) => {
  await cargarExtras();
  await lector(context);
  data = data || {};
  const q = terminos(data.q);
  if (!q.conceptos.length && !q.articulos.length) throw err('invalid-argument', 'Escriba al menos una palabra clave (de 3 letras o más) o un artículo, por ejemplo: art. 236 COPP.');
  let lista = await indice();
  if (data.sala && NOMBRE_SALA[data.sala]) lista = lista.filter(x => x.s === data.sala);
  if (/^\d{4}-\d{2}-\d{2}$/.test(data.desde || '')) lista = lista.filter(x => x.f >= data.desde);
  if (data.soloVinculantes) lista = lista.filter(x => x.v);
  await textosDe(lista);
  const res = rankear(lista, q);
  const buenas = res.filter(o => o.nivel !== 'baja'), lejanas = res.filter(o => o.nivel === 'baja');
  const resaltar = [].concat(...q.conceptos.map(c => c.alts)).concat(q.articulos.map(a => 'art' + '|' + a.n));
  const salida = o => { const { pr, ct, ...x } = o.x; return Object.assign(x, { criterioTextual: ct, nivel: o.nivel, cobertura: Math.round(o.cobertura * 100), fragmentos: o.frag, fragRoles: o.fragRol, fragEt: o.fragEt, contexto: o.ctx }); };
  return {
    total: buenas.length, totalLejanas: lejanas.length, revisadas: lista.length, terminos: resaltar,
    entendido: q.conceptos.map(c => c.alts.length > 1 ? c.k + ' (y sinónimos)' : c.k).concat(q.articulos.map(a => 'art. ' + a.n + (a.ley ? ' ' + a.ley : ''))),
    principal: q.conceptos.map(c => !!c.principal).concat(q.articulos.map(() => true)),
    resultados: buenas.slice(0, 25).map(salida), lejanas: lejanas.slice(0, 15).map(salida),
    etiquetas: A.ROL, calculo: pideCalculo(data.q) ? CALCULADORA : null
  };
});

// ---------- Alertas por tema ----------
//   juris/alertas/{uid}/temas/{k} = { q, creado }
//   juris/alertas/{uid}/nuevas/{idSentencia} = { tema, t }
//   juris/tokens/{uid}/{hash} = { token, creado }   (teléfonos con avisos de jurisprudencia)
const MAX_TEMAS = 10;
exports.jurisAlertas = F.https.onCall(async (data, context) => {
  await cargarExtras();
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

// =====================================================================
// LEYES VIGENTES Y SUS VERSIONES (para avisar cuando un criterio se basó en una norma reformada)
//   juris/leyes/{ley}            { nombre, versiones: { vid: { gaceta, fecha, n, faltan, cargada } } }
//   Storage juris/leyes/{ley}/{vid}.json   { articulos: { "234": "texto…" } }
// La revisión de vigencia la hace el programa (no la IA): compara la versión que regía
// en la fecha de la sentencia con la vigente.
// =====================================================================
const val = async p => (await db.ref(p).once('value')).val();
const cacheLeyes = new Map();   // ley -> { t, versiones: [{ vid, gaceta, fecha, articulos }] } (de la más vieja a la vigente)

// Divide el texto de una ley en artículos ("Artículo 1.", "ARTÍCULO 2°", …) respetando el orden
function partirArticulos(texto) {
  const t = String(texto || '').replace(/\r/g, '').replace(/[ \t\u00a0]+/g, ' ');
  const re = /(^|\n)\s*art[íiÍI]culo\s+(\d{1,4})\s*([°º]?\s*[.\-–—:]?)/gi;
  const cands = []; let m;
  // Un encabezado real lleva punto, guion o dos puntos ("Artículo 49."); una mención ("Artículo 49 de la…") vale menos
  while ((m = re.exec(t))) cands.push({ n: +m[2], ini: m.index + m[1].length, fin: re.lastIndex, w: /[.\-–—:]/.test(m[3]) ? 1 : 0.6 });
  // La secuencia creciente más larga: descarta menciones sueltas ("Artículo 49 de la Constitución…" al inicio de una línea)
  // y tolera tramos que el PDF no dejó leer
  const L = cands.length, largo = cands.map(c => c.w), prev = new Array(L).fill(-1);
  let mejor = -1;
  for (let i = 0; i < L; i++) {
    for (let j = Math.max(0, i - 400); j < i; j++) if (cands[j].n < cands[i].n && largo[j] + cands[i].w > largo[i]) { largo[i] = largo[j] + cands[i].w; prev[i] = j; }
    if (mejor < 0 || largo[i] > largo[mejor]) mejor = i;
  }
  const ok = [];
  for (let i = mejor; i >= 0; i = prev[i]) ok.unshift(cands[i]);
  const ultimo = ok.length ? ok[ok.length - 1].n : 0;
  const articulos = {}, faltan = [];
  ok.forEach((c, i) => {
    let tx = t.slice(c.fin, i + 1 < ok.length ? ok[i + 1].ini : t.length).replace(/\n{2,}/g, '\n').trim();
    if (i + 1 === ok.length) tx = tx.split(/\n\s*(DISPOSICI[OÓ]N(ES)? (FINAL|DEROGATORIA|TRANSITORIA)|Dada,? firmada)/i)[0].slice(0, 6000);
    articulos[c.n] = tx.slice(0, 20000);
    if (i && c.n > ok[i - 1].n + 1) for (let k = ok[i - 1].n + 1; k < c.n; k++) faltan.push(k);
  });
  return { articulos, n: ok.length, faltan: faltan.slice(0, 100), ultimo };
}

async function versionesLey(ley) {
  const c = cacheLeyes.get(ley);
  if (c && Date.now() - c.t < 10 * 60000) return c.versiones;
  const meta = (await val('juris/leyes/' + ley + '/versiones')) || {};
  const versiones = [];
  for (const [vid, v] of Object.entries(meta)) {
    try { const [b] = await admin.storage().bucket(BUCKET).file('juris/leyes/' + ley + '/' + vid + '.json').download(); versiones.push(Object.assign({ vid }, v, JSON.parse(b.toString('utf8')))); }
    catch (e) { console.error('ley', ley, vid, e.message); }
  }
  versiones.sort((a, b) => a.fecha.localeCompare(b.fecha));
  cacheLeyes.set(ley, { t: Date.now(), versiones });
  return versiones;
}
const palabras = s => new Set(norm(s).split(/[^a-z0-9ñ]+/).filter(w => w.length > 3));
function parecido(a, b) {
  const A = palabras(a), B = palabras(b); if (!A.size || !B.size) return 0;
  let c = 0; A.forEach(w => { if (B.has(w)) c++; });
  return c / Math.max(A.size, B.size);
}
// Texto vigente de un artículo y, si cambió, la versión anterior y el equivalente vigente (por si lo renumeraron)
async function infoArticulo(ley, num, fechaRef) {
  const vs = await versionesLey(ley);
  if (!vs.length) return { ley, num, cargada: false };
  const vig = vs[vs.length - 1];
  const r = { ley, num, cargada: true, vigente: vig.articulos[num] || null, reforma: { gaceta: vig.gaceta, fecha: vig.fecha } };
  // Versión que regía en la fecha de la sentencia (o la anterior a la vigente, para el historial)
  let apl = null;
  if (fechaRef) { for (const v of vs) if (v.fecha <= fechaRef) apl = v; }
  const anterior = apl && apl !== vig ? apl : (vs.length > 1 ? vs[vs.length - 2] : null);
  if (!anterior || !anterior.articulos[num]) return r;
  const txAnt = anterior.articulos[num];
  if (r.vigente && parecido(txAnt, r.vigente) > 0.92) return r;   // no cambió de fondo
  // ¿Lo renumeraron? Se busca en la versión vigente el artículo más parecido
  let mejor = null, ps = 0;
  for (const [k, tx] of Object.entries(vig.articulos)) { const p = parecido(txAnt, tx); if (p > ps) { ps = p; mejor = k; } }
  Object.assign(r, { cambio: true, aplicoAnterior: !!(apl && apl !== vig), anterior: { gaceta: anterior.gaceta, fecha: anterior.fecha, texto: txAnt } });
  if (mejor && mejor !== String(num) && ps > 0.6) r.equivalente = { num: +mejor, texto: vig.articulos[mejor], parecido: Math.round(ps * 100) };
  return r;
}
// Alertas de vigencia de una sentencia: artículos que aplicó y que hoy dicen otra cosa
async function alertasVigencia(f) {
  const out = [];
  for (const a of (f.articulos || []).slice(0, 30)) {
    const [ley, n] = a.split(' ');
    const i = await infoArticulo(ley, +n, f.fecha);
    if (i.cambio && i.aplicoAnterior) out.push(i);
  }
  return out;
}

exports.jurisArticulo = F.https.onCall(async (data, context) => {
  await cargarExtras();
  await lector(context);
  const ley = String((data || {}).ley || ''), num = parseInt((data || {}).num, 10);
  if (!LEY_NOMBRE[ley] && /^[A-Z0-9]{2,10}$/.test(ley)) await cargarExtras(true);   // ley recién importada
  if (!LEY_NOMBRE[ley] || !(num > 0)) throw err('invalid-argument', 'Artículo no válido.');
  const fecha = /^\d{4}-\d{2}-\d{2}$/.test(data.fecha || '') ? data.fecha : null;
  return Object.assign({ nombre: LEY_NOMBRE[ley] }, await infoArticulo(ley, num, fecha));
});

// Si el texto es una "Ley de Reforma" publicada con el texto íntegro, se toma solo el texto íntegro
function textoIntegro(t) {
  t = String(t || '');
  const m = /impr[ií]mase (?:esta|la presente) ley con (?:las|la) reformas?/i.exec(t);
  if (!m) return t;
  const d = /\bdecreta\b/i.exec(t.slice(m.index));
  return d ? t.slice(m.index + d.index + d[0].length) : t;
}
async function guardarVersion(ley, gaceta, fecha, texto, vid) {
  const p = partirArticulos(textoIntegro(texto));
  if (p.n < 5) throw err('invalid-argument', 'No encontré los artículos en el texto (solo ' + p.n + '). Revise que el archivo tenga texto y no sea una foto escaneada.');
  vid = vid || fecha + '_' + crypto.createHash('sha1').update(gaceta).digest('hex').slice(0, 6);
  await admin.storage().bucket(BUCKET).file('juris/leyes/' + ley + '/' + vid + '.json').save(JSON.stringify({ articulos: p.articulos }), { resumable: false, contentType: 'application/json' });
  await db.ref('juris/leyes/' + ley + '/versiones/' + vid).set({ gaceta, fecha, n: p.n, ultimo: p.ultimo, faltan: p.faltan.length ? p.faltan : null, cargada: Date.now() });
  cacheLeyes.delete(ley);
  return Object.assign(p, { vid });
}

exports.jurisAdminLey = F.runWith({ memory: '1GB', timeoutSeconds: 120 }).https.onCall(async (data, context) => {
  await cargarExtras(true);
  if (!esAdmin(context)) throw err('permission-denied', 'Solo el administrador.');
  data = data || {};
  if (data.accion === 'cargar') {
    const ley = String(data.ley || '');
    if (!LEY_NOMBRE[ley]) throw err('invalid-argument', 'Elija la ley.');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(data.fecha || '')) throw err('invalid-argument', 'Escriba la fecha de la Gaceta (desde cuándo rige).');
    const gaceta = String(data.gaceta || '').replace(/\s+/g, ' ').trim().slice(0, 80);
    if (gaceta.length < 3) throw err('invalid-argument', 'Escriba el número de la Gaceta Oficial.');
    const p = await guardarVersion(ley, gaceta, data.fecha, data.texto);
    return { ok: true, n: p.n, ultimo: p.ultimo, faltan: p.faltan, muestra: [1, 2].map(k => ({ num: k, texto: String(p.articulos[k] || '').slice(0, 300) })) };
  }
  if (data.accion === 'borrar') {
    const ley = String(data.ley || ''), vid = String(data.vid || '').replace(/[^\w-]/g, '');
    if (!LEY_NOMBRE[ley] || !vid) throw err('invalid-argument', 'Datos no válidos.');
    await db.ref('juris/leyes/' + ley + '/versiones/' + vid).set(null);
    try { await admin.storage().bucket(BUCKET).file('juris/leyes/' + ley + '/' + vid + '.json').delete(); } catch (e) { }
    cacheLeyes.delete(ley);
  }
  const todas = (await val('juris/leyes')) || {};
  return { leyes: Object.keys(LEY_NOMBRE).map(k => ({ ley: k, nombre: LEY_NOMBRE[k], versiones: Object.entries((todas[k] || {}).versiones || {}).map(([vid, v]) => Object.assign({ vid }, v)).sort((a, b) => b.fecha.localeCompare(a.fecha)) })) };
});

// =====================================================================
// CRÉDITOS PARA EL ASISTENTE DE IA (sin mensualidad: paquetes que no vencen)
//   juris/creditos/{uid}         { saldo, regalo }
//   juris/movimientos/{uid}/{k}  { t, delta, motivo }
//   juris/pagos/{id}             reporte de pago de un paquete (lo confirma el administrador)
//   juris/config/paquetes        [{ id, usd, creditos }]
// Los datos de cobro y la tasa son los mismos de Despacho Iuris (di/config/pago).
// =====================================================================
const REGALO = 3;
const PAQUETES_DEF = [{ id: 'p2', usd: 2, creditos: 20 }, { id: 'p3', usd: 3, creditos: 35 }];
const BANCOS_VE = ['Banco de Venezuela', 'Banesco', 'Mercantil', 'Provincial (BBVA)', 'Bancaribe', 'Banco del Tesoro', 'Bicentenario', 'BNC (Nacional de Crédito)', 'Banco Exterior', 'Banco Plaza', 'Banco Caroní', 'Bancamiga', 'Banplus', 'Banco Activo', 'Venezolano de Crédito', 'Sofitasa', 'Banfanb', 'Banco Agrícola', 'Mi Banco', '100% Banco', 'Del Sur', 'Bancrecer', 'R4', 'Otro'];
const paquetes = async () => { const p = await val('juris/config/paquetes'); return Array.isArray(p) && p.length ? p : PAQUETES_DEF; };
const fechaVE = d => new Date(Date.now() - 4 * 3600000 + (d || 0) * 86400000).toISOString().slice(0, 10);
function telVE(s) {
  let d = String(s || '').replace(/\D/g, '');
  if (d.startsWith('58')) d = '0' + d.slice(2);
  if (d.length === 10 && d.startsWith('4')) d = '0' + d;
  return /^04(12|14|16|24|26|22)\d{7}$/.test(d) ? d : '';
}
const limpio = (v, n) => String(v == null ? '' : v).replace(/[\u0000-\u001f<>]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, n);
async function moverCreditos(uid, delta, motivo) {
  const r = await db.ref('juris/creditos/' + uid).transaction(c => { c = c || { saldo: REGALO, regalo: Date.now() }; c.saldo = (c.saldo || 0) + delta; return c; });
  await db.ref('juris/movimientos/' + uid).push({ t: Date.now(), delta, motivo: String(motivo).slice(0, 120) });
  return r.snapshot.val().saldo;
}
async function saldoDe(uid) {
  const r = await db.ref('juris/creditos/' + uid).transaction(c => c || { saldo: REGALO, regalo: Date.now() });
  return r.snapshot.val().saldo;
}

exports.jurisCreditos = F.https.onCall(async (data, context) => {
  const uid = await lector(context);
  const [saldo, cfg, pq] = await Promise.all([saldoDe(uid), val('di/config/pago'), paquetes()]);
  const c = cfg || {};
  const ids = Object.keys((await val('juris/pagosPorUsuario/' + uid)) || {}).slice(-8);
  const pagos = (await Promise.all(ids.map(id => val('juris/pagos/' + id).then(x => x && { id, paquete: x.paquete, creditos: x.creditos, usd: x.usd, estado: x.estado, creado: x.creado, motivo: x.motivo || '', referencia: x.referencia })))).filter(Boolean).sort((a, b) => b.creado - a.creado);
  return {
    saldo, paquetes: pq, pagos,
    pago: { pagoMovil: c.pagoMovil || null, transferencia: c.transferencia || null, zelle: c.zelle || null, binance: c.binance || null, breb: c.breb || null,
      tasa: c.tasa && c.tasa.valor ? c.tasa : null, tasaCop: c.tasaCop && c.tasaCop.valor ? c.tasaCop : null, bancos: BANCOS_VE }
  };
});

exports.jurisReportarPago = F.https.onCall(async (data, context) => {
  const uid = await lector(context);
  data = data || {};
  const pq = (await paquetes()).find(p => p.id === data.paquete);
  if (!pq) throw err('invalid-argument', 'Elija un paquete.');
  const metodo = ['transferencia', 'binance', 'zelle', 'breb'].includes(data.metodo) ? data.metodo : 'pagomovil';
  const enDolares = metodo === 'binance' || metodo === 'zelle', enPesos = metodo === 'breb';
  const referencia = (metodo === 'zelle' || enPesos) ? String(data.referencia || '').toUpperCase().replace(/[^A-Z0-9]/g, '') : String(data.referencia || '').replace(/\D/g, '');
  if (referencia.length < 4 || referencia.length > 32) throw err('invalid-argument', 'Escriba el número de referencia del pago.');
  const remitente = (metodo === 'zelle' || enPesos) ? limpio(data.remitente, 80) : '';
  if ((metodo === 'zelle' || enPesos) && remitente.length < 3) throw err('invalid-argument', 'Escriba el nombre de quien envió el pago.');
  const bancoOrigen = metodo === 'binance' ? 'Binance' : metodo === 'zelle' ? 'Zelle' : enPesos ? 'Bre-B' : (BANCOS_VE.includes(data.bancoOrigen) ? data.bancoOrigen : '');
  if (!bancoOrigen) throw err('invalid-argument', 'Elija el banco desde donde pagó.');
  const telefonoOrigen = telVE(data.telefonoOrigen);
  if (metodo === 'pagomovil' && !telefonoOrigen) throw err('invalid-argument', 'Escriba el teléfono desde donde hizo el pago móvil. Ejemplo: 0414-1234567.');
  const fechaPago = /^\d{4}-\d{2}-\d{2}$/.test(data.fechaPago || '') ? data.fechaPago : '';
  if (!fechaPago || fechaPago > fechaVE(0) || fechaPago < fechaVE(-10)) throw err('invalid-argument', 'La fecha del pago debe ser de los últimos 10 días.');
  const monto = Math.round((parseFloat(String(data.monto || '').replace(/\.(?=\d{3}(\D|$))/g, '').replace(',', '.')) || 0) * 100) / 100;
  if (!(monto > 0)) throw err('invalid-argument', 'Escriba el monto pagado.');
  // Pagos anteriores: uno en revisión a la vez; con 2 rechazos recientes no se acreditan por adelantado
  let rechazados = 0;
  for (const id of Object.keys((await val('juris/pagosPorUsuario/' + uid)) || {})) {
    const x = await val('juris/pagos/' + id); if (!x) continue;
    if (x.estado === 'pendiente') throw err('failed-precondition', 'Ya tiene un pago en revisión. Espere la confirmación.');
    if (x.estado === 'rechazado' && x.creado > Date.now() - 60 * 86400000) rechazados++;
  }
  // La misma referencia no se puede usar dos veces (ni aquí ni en Despacho Iuris)
  const claveRef = bancoOrigen.replace(/[^A-Za-z0-9]/g, '') + '_' + referencia;
  const ref = await db.ref('di/unicos/referencia/' + claveRef).transaction(v => v == null ? 'juris:' + uid : undefined);
  if (!ref.committed) throw err('already-exists', 'Esa referencia de pago ya fue reportada.');
  const cfg = (await val('di/config/pago')) || {};
  const u = await admin.auth().getUser(uid).catch(() => ({}));
  const id = db.ref('juris/pagos').push().key, adelantado = rechazados < 2;
  const pago = {
    uid, email: u.email || '', nombre: u.displayName || '', paquete: pq.id, creditos: pq.creditos, usd: pq.usd,
    metodo, monto, bs: (!enDolares && !enPesos) ? monto : 0, usdt: enDolares ? monto : 0, cop: enPesos ? monto : 0,
    tasa: (cfg.tasa && cfg.tasa.valor) || null, tasaCop: (cfg.tasaCop && cfg.tasaCop.valor) || null,
    referencia, bancoOrigen, telefonoOrigen, remitente, fechaPago, estado: 'pendiente', creado: Date.now(), adelantado
  };
  await db.ref().update({ ['juris/pagos/' + id]: pago, ['juris/pagosPorUsuario/' + uid + '/' + id]: true });
  let saldo = await saldoDe(uid);
  if (adelantado) saldo = await moverCreditos(uid, pq.creditos, 'Paquete ' + pq.creditos + ' créditos (por confirmar) · pago ' + id);
  // Aviso al administrador (mismos teléfonos que reciben los pagos de Despacho Iuris)
  try {
    const tok = (await val('config_iuris/pushAdmin')) || {};
    const tokens = Object.values(tok).map(v => v && v.token).filter(Boolean);
    if (tokens.length) await admin.messaging().sendEachForMulticast({ tokens, data: { title: '🤖 Pago de créditos IA', body: (pago.nombre || pago.email) + ' · $' + pq.usd + ' · Ref ' + referencia, url: './despacho-admin.html', tag: 'juris-pago-' + id } });
  } catch (e) { console.error('avisar admin', e.message); }
  return { ok: true, id, adelantado, saldo };
});

exports.jurisAdminPagos = F.https.onCall(async (data, context) => {
  if (!esAdmin(context)) throw err('permission-denied', 'Solo el administrador.');
  const estado = ['pendiente', 'confirmado', 'rechazado'].includes((data || {}).estado) ? data.estado : 'pendiente';
  const todos = (await db.ref('juris/pagos').orderByChild('estado').equalTo(estado).limitToLast(100).once('value')).val() || {};
  const uso = (await val('juris/uso')) || {};
  return { pagos: Object.entries(todos).map(([id, x]) => Object.assign({ id }, x)).sort((a, b) => b.creado - a.creado), uso, paquetes: await paquetes(), modelo: (await val('juris/config/ia/modelo')) || MODELO_DEF };
});

exports.jurisAdminResolverPago = F.https.onCall(async (data, context) => {
  if (!esAdmin(context)) throw err('permission-denied', 'Solo el administrador.');
  data = data || {};
  const id = String(data.id || '').replace(/[^\w-]/g, ''), accion = data.accion;
  const p = id && await val('juris/pagos/' + id);
  if (!p) throw err('not-found', 'El pago no existe.');
  if (p.estado !== 'pendiente') throw err('failed-precondition', 'Este pago ya fue ' + p.estado + '.');
  if (accion === 'confirmar') {
    if (!p.adelantado) await moverCreditos(p.uid, p.creditos, 'Paquete ' + p.creditos + ' créditos · pago ' + id);
    await db.ref('juris/pagos/' + id).update({ estado: 'confirmado', resuelto: Date.now() });
    await pushJuris(p.uid, '✅ Pago confirmado', 'Sus ' + p.creditos + ' créditos para el Asistente de IA están listos.', './jurisprudencia.html?ver=ia');
    return { ok: true };
  }
  if (accion === 'rechazar') {
    const motivo = limpio(data.motivo, 200);
    if (p.adelantado) await moverCreditos(p.uid, -p.creditos, 'Pago rechazado · ' + id);
    await db.ref('juris/pagos/' + id).update({ estado: 'rechazado', resuelto: Date.now(), motivo });
    await pushJuris(p.uid, '❌ Pago no confirmado', 'No pudimos confirmar su pago (ref. ' + p.referencia + ')' + (motivo ? ': ' + motivo : '.'), './jurisprudencia.html?ver=ia');
    return { ok: true };
  }
  throw err('invalid-argument', 'Acción no válida.');
});

// Créditos de cortesía o corrección manual (por correo) y configuración del asistente
exports.jurisAdminIA = F.https.onCall(async (data, context) => {
  if (!esAdmin(context)) throw err('permission-denied', 'Solo el administrador.');
  data = data || {};
  if (data.creditos) {
    const n = parseInt(data.creditos.cantidad, 10);
    if (!n || Math.abs(n) > 1000) throw err('invalid-argument', 'Cantidad no válida.');
    let u; try { u = await admin.auth().getUserByEmail(String(data.creditos.email || '').trim().toLowerCase()); } catch (e) { throw err('not-found', 'No hay ningún usuario con ese correo.'); }
    const saldo = await moverCreditos(u.uid, n, 'Ajuste del administrador: ' + limpio(data.creditos.motivo, 80));
    return { ok: true, saldo, nombre: u.displayName || u.email };
  }
  if (data.modelo != null) {
    const m = String(data.modelo).trim();
    if (!/^[\w.\-]{3,60}$/.test(m)) throw err('invalid-argument', 'Nombre de modelo no válido.');
    await db.ref('juris/config/ia/modelo').set(m);
  }
  if (Array.isArray(data.paquetes)) {
    const pq = data.paquetes.slice(0, 4).map((p, i) => ({ id: 'p' + (i + 1), usd: Math.round((+p.usd || 0) * 100) / 100, creditos: parseInt(p.creditos, 10) || 0 })).filter(p => p.usd > 0 && p.creditos > 0);
    if (!pq.length) throw err('invalid-argument', 'Revise los paquetes.');
    await db.ref('juris/config/paquetes').set(pq);
  }
  return { ok: true, paquetes: await paquetes(), modelo: (await val('juris/config/ia/modelo')) || MODELO_DEF };
});

// =====================================================================
// ASISTENTE DE IA (Gemini). Responde SOLO con las sentencias de la base y las leyes cargadas.
// La clave va en el secreto GEMINI_API_KEY (firebase functions:secrets:set GEMINI_API_KEY).
// No se guarda el texto de las preguntas: solo el conteo de uso.
// =====================================================================
const MODELO_DEF = 'gemini-flash-latest';
const INSTRUCCIONES = `Usted es el Asistente de Jurisprudencia Iuris, especializado en la jurisprudencia del Tribunal Supremo de Justicia de Venezuela (Sala de Casación Penal y Sala Constitucional) y en la legislación venezolana vigente. Atiende a abogados venezolanos.

REGLAS OBLIGATORIAS
1. Responda SOLO con base en las FUENTES que se le entregan: sentencias [S1], [S2]… y artículos de ley [L1], [L2]…. No use conocimiento externo para afirmar el contenido de sentencias o de leyes. Si las fuentes no alcanzan, dígalo con claridad ("En la base no hay sentencias sobre…") y sugiera qué buscar.
2. Cite cada afirmación con su referencia entre corchetes, por ejemplo [S2] o [L1]. Nunca invente números de sentencia, fechas, expedientes, ponentes ni artículos.
3. VIGENCIA: si un criterio jurisprudencial (incluso uno que una sentencia copie de otra más antigua) se apoya en un texto legal distinto del texto VIGENTE que se le entrega, adviértalo con "⚠️ Norma reformada:", explique qué dice el texto vigente citando [L#] y cómo eso cambia o deja sin efecto el criterio. Revise con especial cuidado fracciones de pena, tiempos, lapsos, requisitos y penas. Las "ALERTAS DE VIGENCIA DEL SISTEMA" son hechos verificados por el programa: inclúyalas siempre que sean pertinentes.
4. Si no se le entregó el texto vigente de una ley, no afirme lo que dice; indique que esa ley aún no está cargada en la base.
5. Estructura: (a) respuesta directa en 2-4 líneas; (b) "Criterio de la Sala" con citas; (c) "Vigencia de las normas"; (d) si el abogado describió un caso, "Aplicación a su caso" con argumentos a favor y en contra. Omita las secciones que no apliquen.
6. Español jurídico venezolano, claro y sin relleno. Máximo unas 600 palabras, salvo que se le pida más.
7. No garantice resultados. Si algo es crítico, recomiende verificar en el texto completo de la sentencia.
8. CRITERIO DE LA SALA: solo es criterio de la Sala lo que la Sala razona (los extractos marcados "de la Sala" y, en el texto completo, las secciones marcadas [RAZONAMIENTO DE LA SALA]). Los alegatos de las partes, la decisión del tribunal de instancia y los antecedentes NO son criterio de la Sala: nunca los presente como tal; si los menciona, diga de quién son.
9. CARÁCTER VINCULANTE: solo la Sala Constitucional fija interpretaciones vinculantes (art. 335 CRBV). Indique "vinculante" únicamente cuando la fuente diga "Carácter: VINCULANTE". La doctrina de la Sala de Casación Penal no es vinculante. Si la fuente dice que el criterio es reiterado o que hubo un cambio de criterio, dígalo y nombre las sentencias citadas.
10. CÁLCULOS: NO haga cuentas de penas, fechas, cómputos, redenciones ni plazos para beneficios: los modelos de IA se equivocan con días y meses. Explique la regla y los requisitos con sus fuentes y remita al abogado a la Calculadora Penal de Consultora Iuris para el cálculo exacto.
11. PERTINENCIA: mencione solo las sentencias que tengan relación con la pregunta. No haga listas de sentencias de otros temas. Si ninguna es pertinente, dígalo en una frase.`;

const claveGemini = () => String(process.env.GEMINI_API_KEY || '').trim();
const GEMINI_BASE = () => process.env.GEMINI_URL || 'https://generativelanguage.googleapis.com/v1beta';
async function llamarGemini(modelo, sistema, contents, maxTok) {
  let r = null, j = {};
  try {
    r = await fetch(GEMINI_BASE() + '/models/' + encodeURIComponent(modelo) + ':generateContent', {
      method: 'POST', headers: { 'content-type': 'application/json', 'x-goog-api-key': claveGemini() },
      body: JSON.stringify({ systemInstruction: { parts: [{ text: sistema }] }, contents, generationConfig: { temperature: 0.2, maxOutputTokens: maxTok || 8192 } })
    });
    j = await r.json().catch(() => ({}));
  } catch (e) { return { ok: false, status: 0, mensaje: 'Sin conexión con Google: ' + e.message }; }
  if (!r.ok) return { ok: false, status: r.status, mensaje: String((j.error && (j.error.status + ': ' + j.error.message)) || JSON.stringify(j)).slice(0, 500) };
  const c = (j.candidates || [])[0] || {};
  const texto = ((c.content || {}).parts || []).filter(p => !p.thought).map(p => p.text || '').join('').trim();
  if (!texto) return { ok: false, status: 200, mensaje: 'Respuesta vacía (' + (c.finishReason || (j.promptFeedback && j.promptFeedback.blockReason) || 'sin motivo') + ')' };
  return { ok: true, texto, uso: j.usageMetadata || {} };
}
// Modelos "flash" que esta clave puede usar (por si Google retira el nombre configurado)
async function modelosDisponibles() {
  try {
    const r = await fetch(GEMINI_BASE() + '/models?pageSize=200', { headers: { 'x-goog-api-key': claveGemini() } });
    const j = await r.json().catch(() => ({}));
    return (j.models || []).filter(m => (m.supportedGenerationMethods || []).includes('generateContent')).map(m => String(m.name).replace(/^models\//, ''));
  } catch (e) { return []; }
}
const elegirFlash = lista => lista.find(m => m === 'gemini-flash-latest') || lista.filter(m => /^gemini-[\d.]+-flash$/.test(m)).sort().reverse()[0] || lista.find(m => /flash/.test(m) && !/lite|image|tts|audio|live|thinking|exp|preview/.test(m)) || null;

const RESPALDOS = ['gemini-2.5-flash', 'gemini-3.5-flash', 'gemini-flash-lite-latest', 'gemini-2.5-flash-lite', 'gemini-pro-latest'];
async function respaldos(modelo) {
  const disp = await modelosDisponibles();
  return RESPALDOS.filter(m => m !== modelo && (!disp.length || disp.includes(m))).slice(0, 3);
}

async function gemini(sistema, contents) {
  if (!claveGemini()) throw err('failed-precondition', 'El asistente de IA aún no está configurado.');
  let modelo = (await val('juris/config/ia/modelo')) || MODELO_DEF;
  let r = await llamarGemini(modelo, sistema, contents);
  if (!r.ok && r.status === 404) {   // el modelo ya no existe: se elige otro y se recuerda
    const otro = elegirFlash(await modelosDisponibles());
    if (otro && otro !== modelo) { modelo = otro; await db.ref('juris/config/ia/modelo').set(otro); r = await llamarGemini(modelo, sistema, contents); }
  }
  if (!r.ok && (r.status === 429 || r.status >= 500)) { await new Promise(ok => setTimeout(ok, 3000)); r = await llamarGemini(modelo, sistema, contents); }
  if (!r.ok && (r.status === 429 || r.status >= 500)) {   // modelo saturado: se prueban otros sin cambiar la configuración
    for (const otro of await respaldos(modelo)) {
      const r2 = await llamarGemini(otro, sistema, contents);
      if (r2.ok) { r = r2; modelo = otro; break; }
    }
  }
  if (!r.ok) {
    console.error('gemini', modelo, r.status, r.mensaje);
    await db.ref('juris/config/ia/ultimoError').set({ t: Date.now(), modelo, status: r.status, mensaje: r.mensaje });
    throw err('unavailable', r.status === 429 ? 'El asistente está ocupado (límite de uso). No se le descontó el crédito; intente en un minuto.' : 'El asistente no respondió. No se le descontó el crédito; intente de nuevo en un momento.');
  }
  return { texto: r.texto, uso: r.uso, modelo };
}

// ===== Importar leyes de la Calculadora Penal (otro proyecto de Firebase) =====
// La cuenta de servicio de este proyecto necesita permiso de lectura en el de la Calculadora:
//   gcloud projects add-iam-policy-binding calculadora-penal-dffb3 --member=serviceAccount:privadosayuda-f01f1@appspot.gserviceaccount.com --role=roles/datastore.viewer
const CALC_PROYECTO = 'calculadora-penal-dffb3';
let calcApp = null;
const calcDb = () => (calcApp = calcApp || admin.initializeApp({ projectId: CALC_PROYECTO }, 'calc')).firestore();
const MESES = { enero: 1, febrero: 2, marzo: 3, abril: 4, mayo: 5, junio: 6, julio: 7, agosto: 8, septiembre: 9, setiembre: 9, octubre: 10, noviembre: 11, diciembre: 12 };
function datosGaceta(texto) {
  const t = String(texto || '').slice(0, 6000).replace(/\s+/g, ' ');
  const g = /gaceta oficial[^\d]{0,60}?(\d{1,2}\.?\d{3})(\s*extraordinari[oa])?/i.exec(t) || /n\s*[°º.o]\s*(\d{1,2}\.\d{3})(\s*extraordinari[oa])?/i.exec(t);
  const desde = g ? Math.max(0, g.index - 200) : 0;
  const zona = t.slice(desde, desde + 1500);
  let fecha = '';
  const MES = '(enero|febrero|marzo|abril|mayo|junio|julio|agosto|sept?iembre|octubre|noviembre|diciembre)';
  const f0 = new RegExp('caracas,?\\s+(?:lunes|martes|mi[eé]rcoles|jueves|viernes|s[aá]bado|domingo)\\s+(\\d{1,2})\\s+de\\s+' + MES + '\\s+de(?:l(?: año)?)?\\s+(\\d\\.?\\d{3})', 'i').exec(t);
  const f1 = f0 || /(\d{1,2})\s+de\s+(enero|febrero|marzo|abril|mayo|junio|julio|agosto|sept?iembre|octubre|noviembre|diciembre)\s+de(?:l(?: año)?)?\s+(\d\.?\d{3})/i.exec(zona) || /(\d{1,2})\s+de\s+(enero|febrero|marzo|abril|mayo|junio|julio|agosto|sept?iembre|octubre|noviembre|diciembre)\s+de(?:l(?: año)?)?\s+(\d\.?\d{3})/i.exec(t);
  if (f1) { const a = f1[3].replace('.', ''); if (a > 1800 && a <= new Date().getFullYear()) fecha = a + '-' + String(MESES[f1[2].toLowerCase()]).padStart(2, '0') + '-' + String(f1[1]).padStart(2, '0'); }
  return { gaceta: g ? g[1].replace(/^(\d)(\d{3})$/, '$1.$2') + (g[2] ? ' Extraordinario' : '') : '', fecha };
}
function leyDeTitulo(titulo) {
  const t = norm(titulo);
  for (const [k, re] of LEYES) if (LEY_NOMBRE[k] && re.test(t)) return k;
  return '';
}
function patronDeTitulo(titulo) {
  let t = norm(titulo).replace(/\([^)]*\)/g, ' ').replace(/\b(decreto con rango,? valor y fuerza de|de reforma( parcial)?( de la| del)?|reforma( parcial)?( de la| del)?)\b/g, ' ')
    .replace(/[^a-zñ ,]/g, ' ').replace(/\s+/g, ' ').trim();
  t = t.replace(/^(ley|codigo|decreto)\s+(?=(ley|codigo)\b)/, '').replace(/^(ley|codigo) organic[oa] /, '$1 ');
  if (t.length < 10) return '';
  const p = t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/^(ley|codigo) /, '$1 (?:organic[oa] )?').replace(/ /g, '\\s+');
  return p;
}
function codigoDeTitulo(titulo, usados) {
  const pal = norm(titulo).replace(/\([^)]*\)/g, ' ').replace(/[^a-zñ ]/g, ' ').split(/\s+/).filter(w => w && !/^(de|del|la|el|los|las|y|e|en|para|sobre|con|por|a|al|su|sus|reforma|parcial|decreto|rango|valor|fuerza)$/.test(w));
  let c = pal.map(w => w[0].toUpperCase()).join('').replace(/Ñ/g, 'N').slice(0, 7) || 'LEY';
  let k = c, i = 2;
  while (usados[k]) k = c + (i++);
  return k;
}
async function reanalizarSentencias(limiteMs) {
  const t0 = Date.now(), todas = (await val('juris/sentencias')) || {};
  let hechas = 0, faltan = 0;
  const pend = Object.entries(todas).filter(([, f]) => f && analisisViejo(f));
  // De a 6 en paralelo, hasta agotar el tiempo de esta vuelta (el panel vuelve a llamar hasta terminar)
  for (let i = 0; i < pend.length; i += 6) {
    if (Date.now() - t0 > limiteMs) { faltan = pend.length - i; break; }
    await Promise.all(pend.slice(i, i + 6).map(async ([id, f]) => {
      const texto = await leerTexto(f.sala, id);
      if (!texto) return;
      await db.ref('juris/sentencias/' + id).update(camposAnalisis(texto, f));
      hechas++;
    }));
  }
  cacheIndice = null;
  return { hechas, faltan };
}
exports.jurisAdminReanalizar = F.runWith({ memory: '1GB', timeoutSeconds: 540 }).https.onCall(async (data, context) => {
  if (!esAdmin(context)) throw err('permission-denied', 'Solo el administrador.');
  await cargarExtras(true);
  // Vueltas cortas: el teléfono espera como máximo ~70 s por respuesta
  return reanalizarSentencias(45000);
});
function errorCalc(e) {
  if (e && (e.code === 7 || /PERMISSION_DENIED|permission/i.test(e.message || ''))) throw err('failed-precondition', 'Falta dar permiso para leer la Calculadora Penal. En Cloud Shell, copie y pegue: gcloud projects add-iam-policy-binding ' + CALC_PROYECTO + ' --member=serviceAccount:privadosayuda-f01f1@appspot.gserviceaccount.com --role=roles/datastore.viewer');
  throw err('unavailable', 'No pude leer la Calculadora Penal: ' + String((e && e.message) || e).slice(0, 200));
}
exports.jurisAdminCalc = F.runWith({ memory: '2GB', timeoutSeconds: 540 }).https.onCall(async (data, context) => {
  if (!esAdmin(context)) throw err('permission-denied', 'Solo el administrador.');
  await cargarExtras(true);
  data = data || {};
  const importadas = (await val('juris/config/calcImportadas')) || {};
  if (data.accion === 'listar') {
    let snap;
    try { snap = await calcDb().collection('biblioteca_leyes_individual').get(); } catch (e) { errorCalc(e); }
    const leyes = [];
    snap.forEach(d => {
      const x = d.data() || {}, texto = String(x.contenido || '');
      const p = partirArticulos(textoIntegro(texto)), g = datosGaceta(texto);
      leyes.push({ id: d.id, titulo: String(x.titulo || '(sin título)').slice(0, 200), categoria: String(x.categoria || '').slice(0, 60), ano: String(x.fecha || '').slice(0, 10), caracteres: texto.length, articulos: p.n, ultimo: p.ultimo, sugerida: leyDeTitulo(x.titulo), gaceta: g.gaceta, fecha: g.fecha, importada: importadas[d.id] || null });
    });
    leyes.sort((a, b) => a.titulo.localeCompare(b.titulo, 'es'));
    return { leyes, nombres: LEY_NOMBRE };
  }
  if (data.accion === 'importar') {
    const id = String(data.id || '').replace(/[^\w-]/g, '').slice(0, 100);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(data.fecha || '')) throw err('invalid-argument', 'Escriba la fecha de la Gaceta (desde cuándo rige).');
    const gaceta = String(data.gaceta || '').replace(/\s+/g, ' ').trim().slice(0, 80);
    if (gaceta.length < 3) throw err('invalid-argument', 'Escriba el número de la Gaceta Oficial.');
    let d;
    try { d = await calcDb().collection('biblioteca_leyes_individual').doc(id).get(); } catch (e) { errorCalc(e); }
    if (!d.exists) throw err('not-found', 'Esa ley ya no está en la Calculadora.');
    const x = d.data();
    let ley = String(data.ley || ''), nueva = false;
    if (ley === 'NUEVA') {
      const patron = patronDeTitulo(x.titulo);
      if (!patron) throw err('invalid-argument', 'El título de esta ley es muy corto para reconocerla en las sentencias. Elija una de la lista.');
      ley = codigoDeTitulo(x.titulo, LEY_NOMBRE);
      await db.ref('juris/config/leyesExtra/' + ley).set({ nombre: String(x.titulo).replace(/\s+/g, ' ').trim().slice(0, 150), patron, desde: 'calculadora:' + id });
      nueva = true;
    }
    if (!LEY_NOMBRE[ley] && !nueva) throw err('invalid-argument', 'Elija la ley.');
    const p = await guardarVersion(ley, gaceta, data.fecha, x.contenido);
    await db.ref('juris/config/calcImportadas/' + id).set({ ley, vid: p.vid, gaceta, fecha: data.fecha, n: p.n, t: Date.now() });
    let reanalisis = null;
    if (nueva) {
      await db.ref('juris/config/artV').transaction(v => (Number(v) || 3) + 1);
      await cargarExtras(true);
      reanalisis = await reanalizarSentencias(20000);   // el resto, con el botón Reanalizar
    }
    return { ok: true, ley, nombre: LEY_NOMBRE[ley], n: p.n, ultimo: p.ultimo, faltan: p.faltan.length, nueva, reanalisis };
  }
  throw err('invalid-argument', 'Acción no válida.');
});

// Prueba de la IA desde el panel: muestra el error exacto de Google (nunca la clave)
exports.jurisAdminProbarIA = F.runWith({ secrets: ['GEMINI_API_KEY'], timeoutSeconds: 120 }).https.onCall(async (data, context) => {
  if (!esAdmin(context)) throw err('permission-denied', 'Solo el administrador.');
  if (!process.env.GEMINI_API_KEY) return { ok: false, mensaje: 'La clave GEMINI_API_KEY no está guardada en Firebase.' };
  const k = process.env.GEMINI_API_KEY;
  const clave = { largo: k.length, inicio: k.slice(0, 4), espacios: k !== k.trim() };
  const modelo = (await val('juris/config/ia/modelo')) || MODELO_DEF;
  const t0 = Date.now();
  const preg = [{ role: 'user', parts: [{ text: 'Diga: "La IA de Jurisprudencia Iuris funciona".' }] }];
  let r = await llamarGemini(modelo, 'Responda en español, en una sola línea.', preg, 2048), usado = modelo, falloPrincipal = '';
  if (!r.ok && (r.status === 429 || r.status >= 500)) {
    falloPrincipal = modelo + ' saturado (' + r.status + ')';
    for (const otro of await respaldos(modelo)) { const r2 = await llamarGemini(otro, 'Responda en español, en una sola línea.', preg, 2048); if (r2.ok) { r = r2; usado = otro; break; } }
  }
  const disponibles = (await modelosDisponibles()).filter(m => /gemini/.test(m));
  return { ok: r.ok, modelo: usado, falloPrincipal, segundos: Math.round((Date.now() - t0) / 100) / 10, respuesta: r.texto || '', status: r.status || 200, mensaje: r.mensaje || '', clave, disponibles: disponibles.slice(0, 40), sugerido: elegirFlash(disponibles), ultimoError: await val('juris/config/ia/ultimoError') };
});

exports.jurisChat = F.runWith({ memory: '2GB', timeoutSeconds: 180, secrets: ['GEMINI_API_KEY'] }).https.onCall(async (data, context) => {
  await cargarExtras();
  const uid = await lector(context);
  data = data || {};
  const msgs = (Array.isArray(data.mensajes) ? data.mensajes : []).slice(-10)
    .map(m => ({ rol: m && m.rol === 'ia' ? 'ia' : 'user', texto: String((m && m.texto) || '').slice(0, m && m.rol === 'ia' ? 6000 : 3000).trim() })).filter(m => m.texto);
  if (!msgs.length || msgs[msgs.length - 1].rol !== 'user') throw err('invalid-argument', 'Escriba su pregunta.');
  const sid = String(data.sentencia || '').replace(/[^\w-]/g, '').slice(0, 140);
  const costo = 1;
  // Se cobra antes de preguntar; si la IA falla, se devuelve
  const cobro = await db.ref('juris/creditos/' + uid).transaction(c => {
    c = c || { saldo: REGALO, regalo: Date.now() };
    if ((c.saldo || 0) < costo) return;
    c.saldo -= costo; return c;
  });
  if (!cobro.committed) throw err('resource-exhausted', 'No le quedan créditos. Recargue para seguir consultando.');
  try {
    // ---- Fuentes: sentencias más pertinentes a lo que pregunta ----
    const preguntaBusqueda = msgs.filter(m => m.rol === 'user').slice(-3).map(m => m.texto).join(' ');
    const calculo = pideCalculo(msgs[msgs.length - 1].texto);
    const q = terminos(preguntaBusqueda);
    const lista = await indice();
    await textosDe(lista);
    let elegidas = [];
    if (q.conceptos.length || q.articulos.length)
      elegidas = rankear(lista, q).filter(o => o.nivel !== 'baja' && o.cobertura >= 0.3).slice(0, sid ? 4 : 7).map(o => ({ x: o.x, r: o }));
    const fuentes = [];
    let principal = null;
    if (sid) {
      principal = await val('juris/sentencias/' + sid);
      if (!principal) throw err('not-found', 'No encontré esa sentencia.');
      elegidas = elegidas.filter(e => e.x.id !== sid);
    }
    const fichas = await Promise.all(elegidas.map(e => val('juris/sentencias/' + e.x.id)));
    let bloque = '';
    const sNombre = s => NOMBRE_SALA[s] || s;
    const fechaT = d => String(d || '').split('-').reverse().join('/');
    const caracter = f => '\nCarácter: ' + (f.vinculante ? 'VINCULANTE (la Sala Constitucional lo declaró así: «' + String(f.vinculanteFrase || '').slice(0, 300) + '»)' : f.sala === 'scon' ? 'sin declaración de carácter vinculante' : 'doctrina de la Sala de Casación Penal (no vinculante)') +
      (f.criterio ? '\nCriterio: ' + ({ reiterado: 'REITERADO', cambio: 'POSIBLE CAMBIO O NUEVO CRITERIO', sinPrecedentes: 'no cita precedentes propios', citaPrecedentes: 'cita precedentes propios, sin declarar que reitera un criterio' }[f.criterio.estado] || '') +
        (f.criterio.frase ? ' («' + String(f.criterio.frase).slice(0, 300) + '»)' : '') +
        ((f.criterio.precedentes || []).length ? '. Sentencias que cita: ' + f.criterio.precedentes.slice(0, 10).map(p => (NOMBRE_SALA[p.sala] || p.sala) + ' N° ' + p.numero + ' del ' + fechaT(p.fecha) + (p.vinculante ? ' (vinculante)' : '')).join('; ') : '') : '');
    const cab = (ref, f) => '[' + ref + '] ' + sNombre(f.sala) + ', sentencia N° ' + f.numero + ' del ' + f.fecha.split('-').reverse().join('/') +
      (f.expediente ? ', expediente ' + f.expediente : '') + (f.ponente ? ', ponente ' + f.ponente : '') + (f.procedimiento ? '. Procedimiento: ' + f.procedimiento : '') + '.' + caracter(f);
    if (principal) {
      const crudo = await leerTexto(principal.sala, sid);
      if (crudo && analisisViejo(principal)) Object.assign(principal, camposAnalisis(crudo, principal));
      // Texto completo con marcas de sección, para que la IA distinga a la Sala de las partes
      const e = A.estructura(crudo);
      const MARCA = { sala: 'RAZONAMIENTO DE LA SALA', citaSala: 'RAZONAMIENTO DE LA SALA (cita su jurisprudencia)', citaNorma: 'RAZONAMIENTO DE LA SALA (transcribe normas)', partes: 'ALEGATOS DE LAS PARTES — no es criterio de la Sala', citaPartes: 'ALEGATOS DE LAS PARTES — no es criterio de la Sala', recurrida: 'DECISIÓN DEL TRIBUNAL DE INSTANCIA — no es criterio de la Sala', citaRecurrida: 'DECISIÓN DEL TRIBUNAL DE INSTANCIA — no es criterio de la Sala', antecedentes: 'ANTECEDENTES', encabezado: 'ANTECEDENTES', dispositiva: 'DISPOSITIVA' };
      let tx = '', previa = '';
      for (const o of e.parrafos) { const m = e.reconocida && o.rol !== 'titulo' ? (o.det ? o.det.replace(' (no es criterio de la Sala)', '').toUpperCase() + ' — no es criterio de la Sala' : MARCA[o.rol]) : ''; if (m && m !== previa) { tx += '\n[' + m + ']\n'; previa = m; } tx += o.t + '\n'; }
      tx = tx.slice(0, 230000);
      fuentes.push({ ref: 'S1', id: sid, sala: principal.sala, numero: principal.numero, fecha: principal.fecha });
      bloque += cab('S1', principal) + '\nSENTENCIA QUE EL ABOGADO PIDE ANALIZAR (texto completo):\n' + tx + '\n\n';
    }
    elegidas.forEach((e, i) => {
      const f = fichas[i] || {}, ref = 'S' + (fuentes.length + 1), tx = cacheTextos.get(e.x.id);
      fuentes.push({ ref, id: e.x.id, sala: e.x.s, numero: e.x.n, fecha: e.x.f });
      // Párrafos con más coincidencias y su contexto inmediato
      // Solo lo que razona la Sala (si la estructura se reconoció)
      const deSala = k => !tx.reconocida || A.DE_LA_SALA.has(tx.roles[k]);
      const marc = tx.normal.map((pn, k) => ({ k, s: q.conceptos.filter(c => tieneConcepto(pn, c)).length * pesoRol(tx, k) })).filter(o => o.s && deSala(o.k)).sort((a, b) => b.s - a.s).slice(0, 4).map(o => o.k);
      const idx = [...new Set([].concat(...marc.map(k => [k - 1, k, k + 1])))].filter(k => k >= 0 && k < tx.parrafos.length && deSala(k)).sort((a, b) => a - b);
      bloque += cab(ref, Object.assign({ sala: e.x.s, numero: e.x.n, fecha: e.x.f, expediente: e.x.e, ponente: e.x.po, procedimiento: e.x.p }, f)) + '\n' +
        (f.decision ? 'Resumen oficial del TSJ: ' + String(f.decision).slice(0, 1200) + '\n' : '') +
        (idx.length ? (tx.reconocida ? 'Extractos del razonamiento de la Sala:\n' : 'Extractos:\n') + idx.map(k => '«' + tx.parrafos[k].slice(0, 2200) + '»' + (tx.reconocida && tx.roles[k] === 'citaNorma' ? ' (norma transcrita)' : tx.reconocida && tx.roles[k] === 'citaSala' ? ' (la Sala cita su jurisprudencia)' : '')).join('\n') + '\n' : '') +
        (f.dispositiva ? 'Dispositiva: ' + String(f.dispositiva).slice(0, 1800) + '\n' : '') +
        (f.articulos && f.articulos.length ? 'Artículos que cita: ' + f.articulos.slice(0, 15).join(', ') + '\n' : '') + '\n';
    });
    // ---- Leyes: artículos preguntados + los más citados por las sentencias elegidas ----
    const arts = [];
    const agregar = (ley, num) => { if (ley && num && !arts.some(a => a.ley === ley && a.num === num) && arts.length < 24) arts.push({ ley, num }); };
    q.articulos.forEach(a => agregar(a.ley || 'COPP', a.n));
    [principal].concat(fichas).filter(Boolean).forEach(f => (f.articulos || []).slice(0, principal && f === principal ? 12 : 5).forEach(a => { const [l, n] = a.split(' '); agregar(l, +n); }));
    const alertas = [], leyesTxt = [], sinCargar = new Set(), fuentesLey = [];
    for (const a of arts) {
      const i = await infoArticulo(a.ley, a.num, null);
      if (!i.cargada) { sinCargar.add(LEY_NOMBRE[a.ley] || a.ley); continue; }
      const ref = 'L' + (fuentesLey.length + 1);
      fuentesLey.push({ ref, ley: a.ley, num: a.num, nombre: LEY_NOMBRE[a.ley] });
      let t = '[' + ref + '] Artículo ' + a.num + ' del ' + (LEY_NOMBRE[a.ley] || a.ley) + ' — TEXTO VIGENTE (Gaceta ' + i.reforma.gaceta + ', ' + i.reforma.fecha.split('-').reverse().join('/') + '): ' + (i.vigente ? i.vigente.slice(0, 3000) : '(en la versión vigente ya no existe un artículo con ese número)');
      if (i.cambio) t += '\n   Versión ANTERIOR (Gaceta ' + i.anterior.gaceta + ', ' + i.anterior.fecha.split('-').reverse().join('/') + '): ' + i.anterior.texto.slice(0, 3000) +
        (i.equivalente ? '\n   Ese contenido anterior ahora corresponde al artículo ' + i.equivalente.num + ' vigente: ' + i.equivalente.texto.slice(0, 2000) : '');
      leyesTxt.push(t);
    }
    for (const [k, f] of [principal].concat(fichas).entries()) {
      if (!f) continue;
      const ref = principal ? (k === 0 ? 'S1' : 'S' + (k + 1)) : 'S' + k;
      for (const al of await alertasVigencia(f)) alertas.push('La sentencia [' + ref + '] (' + f.fecha.split('-').reverse().join('/') + ') aplicó el artículo ' + al.num + ' del ' + (LEY_NOMBRE[al.ley] || al.ley) + ' en su versión de ' + al.anterior.fecha.split('-').reverse().join('/') + ' (Gaceta ' + al.anterior.gaceta + '), que fue reformado por la Gaceta ' + al.reforma.gaceta + ' del ' + al.reforma.fecha.split('-').reverse().join('/') + '.' + (al.equivalente ? ' Su contenido equivale hoy al artículo ' + al.equivalente.num + '.' : ''));
    }
    const fuentesTxt = 'FUENTES\n\n== SENTENCIAS ==\n' + (bloque || '(No se encontraron sentencias pertinentes en la base.)\n') +
      '\n== LEYES ==\n' + (leyesTxt.length ? leyesTxt.join('\n\n') : '(Para esta consulta no se adjuntaron artículos: ni la pregunta ni las sentencias encontradas citan un artículo concreto. Esto NO significa que la ley no esté cargada: no diga que no está cargada; puede mencionar los artículos que conozca indicando que el abogado debe verificar su texto vigente.)') +
      (sinCargar.size ? '\nLeyes citadas que AÚN NO están cargadas en la base: ' + [...sinCargar].join(', ') + '.' : '') +
      '\n\n== ALERTAS DE VIGENCIA DEL SISTEMA ==\n' + (alertas.length ? alertas.join('\n') : '(Ninguna detectada.)');
    const contents = msgs.slice(0, -1).map(m => ({ role: m.rol === 'ia' ? 'model' : 'user', parts: [{ text: m.texto }] }));
    contents.push({ role: 'user', parts: [{ text: fuentesTxt + (calculo ? '\n\n== AVISO DEL SISTEMA ==\nLa pregunta pide un cálculo. No haga cuentas: explique la regla y los requisitos y remita a la Calculadora Penal.' : '') + '\n\n== PREGUNTA DEL ABOGADO ==\n' + msgs[msgs.length - 1].texto }] });
    const g = await gemini(INSTRUCCIONES, contents);
    const mes = fechaVE(0).slice(0, 7);
    db.ref('juris/uso/' + mes).transaction(u => { u = u || {}; u.consultas = (u.consultas || 0) + 1; u.tokensEntrada = (u.tokensEntrada || 0) + (g.uso.promptTokenCount || 0); u.tokensSalida = (u.tokensSalida || 0) + (g.uso.candidatesTokenCount || 0) + (g.uso.thoughtsTokenCount || 0); return u; }).catch(() => { });
    db.ref('juris/movimientos/' + uid).push({ t: Date.now(), delta: -costo, motivo: sid ? 'Análisis de sentencia' : 'Consulta' }).catch(() => { });
    return { respuesta: g.texto, fuentes, leyes: fuentesLey, alertas: alertas.length, saldo: cobro.snapshot.val().saldo, calculo: calculo ? CALCULADORA : null };
  } catch (e) {
    await db.ref('juris/creditos/' + uid + '/saldo').transaction(s => (s || 0) + costo);
    if (e instanceof functions.https.HttpsError) throw e;
    console.error('jurisChat', e);
    throw err('internal', 'Ocurrió un error. No se le descontó el crédito.');
  }
});

// =====================================================================
// ESCUELA DE ALTOS ESTUDIOS IURIS (consultoraiuris.web.app/escuela/)
// Cada lección une la norma vigente con lo que dice el TSJ. Flujo del administrador:
//   1) "fuentes": artículos vigentes + sentencias pertinentes con su criterio (sin IA)
//   2) "borrador": la IA redacta explicación, caso y preguntas SOLO con esas fuentes
//   3) el administrador corrige y "publica" (sello "Revisado por Consultora Iuris")
// Los alumnos solo ven lo publicado.
//   escuela/lecciones/{m}/{l}/{ fuentes, borrador, publicada }
//   escuela/progreso/{uid}/{m}/{l} = { a, n, t }
// =====================================================================
const { PROGRAMAS: ESC_PROGRAMAS, MODULOS: ESCUELA } = require('./escuela-plan');   // plan de estudios completo
function escLeccion(m, l) {
  const mod = Object.hasOwn(ESCUELA, String(m || '')) && ESCUELA[String(m || '')]; if (!mod) throw err('not-found', 'Ese módulo no existe.');
  const lec = mod.lecciones.find(x => x.id === String(l || '')); if (!lec) throw err('not-found', 'Esa lección no existe.');
  return { mod, lec };
}
const conSesion = context => { if (!context.auth) throw err('unauthenticated', 'Inicie sesión con su cuenta de Google.'); return context.auth.uid; };

exports.escuelaModulo = F.https.onCall(async (data, context) => {
  const uid = conSesion(context), m = String((data || {}).m || 'flagrancia');
  const mod = Object.hasOwn(ESCUELA, m) && ESCUELA[m]; if (!mod) throw err('not-found', 'Ese módulo no existe.');
  const [pubs, prog] = await Promise.all([val('escuela/publicadas/' + m), val('escuela/progreso/' + uid + '/' + m)]);
  const admin_ = esAdmin(context), prep = admin_ ? (await val('escuela/estado/' + m)) || {} : {};
  return {
    m, titulo: mod.titulo, descripcion: mod.descripcion, admin: admin_, programa: mod.programaTitulo, orden: mod.orden,
    lecciones: mod.lecciones.map(l => ({ id: l.id, titulo: l.titulo, objetivo: l.objetivo, publicada: !!(pubs && pubs[l.id]), borrador: admin_ ? !!prep[l.id] : undefined, progreso: (prog || {})[l.id] || null }))
  };
});

// Catálogo: programas y módulos con lecciones publicadas y avance del alumno
exports.escuelaCatalogo = F.https.onCall(async (data, context) => {
  const uid = conSesion(context);
  const [pubs, prog] = await Promise.all([val('escuela/publicadas'), val('escuela/progreso/' + uid)]);
  const admin_ = esAdmin(context);
  let prep = null;
  if (admin_) {   // para el administrador: cuántas lecciones tienen fuentes y borrador
    const ls = await val('escuela/estado') || {};
    prep = ls;
  }
  return { admin: admin_, programas: ESC_PROGRAMAS.map(p => ({ id: p.id, titulo: p.titulo, icono: p.icono, descripcion: p.descripcion,
    modulos: p.modulos.map(m => ({ id: m.id, titulo: m.titulo, descripcion: m.descripcion, total: m.lecciones.length,
      publicadas: Object.keys((pubs || {})[m.id] || {}).length, hechas: Object.keys((prog || {})[m.id] || {}).length,
      preparadas: prep ? Object.keys(prep[m.id] || {}).length : undefined })) })) };
});

exports.escuelaLeccion = F.https.onCall(async (data, context) => {
  conSesion(context); data = data || {};
  const { lec } = escLeccion(data.m, data.l), base = 'escuela/lecciones/' + data.m + '/' + data.l;
  const r = { id: lec.id, titulo: lec.titulo, objetivo: lec.objetivo, arts: lec.arts, publicada: await val(base + '/publicada') };
  if (esAdmin(context)) { r.fuentes = await val(base + '/fuentes'); r.borrador = await val(base + '/borrador'); }
  else if (!r.publicada) throw err('failed-precondition', 'Esta lección está en preparación.');
  return r;
});

exports.escuelaProgreso = F.https.onCall(async (data, context) => {
  const uid = conSesion(context); data = data || {}; escLeccion(data.m, data.l);
  const n = Math.min(50, Math.max(1, parseInt(data.n, 10) || 0)), a = Math.min(n, Math.max(0, parseInt(data.a, 10) || 0));
  const ref = db.ref('escuela/progreso/' + uid + '/' + data.m + '/' + data.l);
  await ref.transaction(p => ({ a, n, t: Date.now(), mejor: Math.max(a, (p && p.mejor) || 0), intentos: ((p && p.intentos) || 0) + 1 }));
  return { ok: true };
});

// Fuentes de una lección: artículos vigentes y sentencias pertinentes con su criterio textual
async function fuentesLeccion(lec) {
  await cargarExtras();
  const arts = [];
  for (const a of lec.arts) {
    const [ley, n] = a.split(' '), i = await infoArticulo(ley, +n, null);
    arts.push({ ref: 'L' + (arts.length + 1), ley, num: +n, nombre: LEY_NOMBRE[ley] || ley, cargada: !!i.cargada, texto: i.vigente ? String(i.vigente).slice(0, 6000) : null, reforma: i.reforma || null });
  }
  const lista = await indice();
  await textosDe(lista);
  const q = terminos(lec.consulta);
  const citaArts = (tx) => lec.arts.filter(a => { const [l, n] = a.split(' '); return citaArticulo(tx.arts, { ley: l, n: +n }); }).length;
  // Se prefieren las que tienen criterio textual; las demás aportan su resumen oficial
  const cands = rankear(lista, q).filter(o => o.nivel !== 'baja').map(o => {
    const x = o.x, tx = cacheTextos.get(x.id);
    const p = o.puntos + 2 * citaArts(tx) + (x.v ? 3 : 0) + (x.c === 'r' ? 1.5 : 0) + (x.c === 'c' ? 1 : 0) + (o.nivel === 'alta' ? 2 : 0) + (x.ct && x.ct.length ? 4 : 0);
    return { x, p };
  }).sort((a, b) => b.p - a.p);
  // Panorama: cuántas sentencias de TODA la base tratan el tema, por Sala y por año
  const panorama = { revisadas: lista.length, pertinentes: cands.length, porSala: {}, desde: '', hasta: '', vinculantes: 0 };
  for (const c of cands) {
    const x = c.x; panorama.porSala[x.s] = (panorama.porSala[x.s] || 0) + 1; if (x.v) panorama.vinculantes++;
    if (x.f && (!panorama.desde || x.f < panorama.desde)) panorama.desde = x.f;
    if (x.f && x.f > panorama.hasta) panorama.hasta = x.f;
  }
  // Se toman las 10 más pertinentes, cuidando que entren las vinculantes y que haya de ambas Salas
  const elegidas = [...new Set([...cands.filter(c => c.x.v).slice(0, 3), ...cands])].slice(0, 10);
  cands.length = 0; cands.push(...elegidas.sort((a, b) => b.p - a.p));
  const fichas = await Promise.all(cands.map(c => val('juris/sentencias/' + c.x.id)));
  const sents = cands.map((c, i) => {
    const f = fichas[i] || {}, x = c.x;
    return { ref: 'S' + (i + 1), id: x.id, sala: x.s, salaNombre: NOMBRE_SALA[x.s] || x.s, numero: x.n, fecha: x.f, expediente: x.e, ponente: x.po, vinculante: !!x.v,
      estado: (f.criterio || {}).estado || '', criterio: (x.ct || []).slice(0, 4), decision: String(f.decision || '').slice(0, 1000), dispositiva: String(f.dispositiva || '').slice(0, 700) };
  });
  return { t: Date.now(), arts, sents, panorama };
}

const INSTR_ESCUELA = `Usted es profesor de Derecho Penal y Procesal Penal venezolano en la Escuela de Altos Estudios Iuris (Consultora Iuris). Redacta lecciones para abogados en ejercicio y estudiantes avanzados.

REGLAS OBLIGATORIAS
1. Use SOLO las FUENTES entregadas: artículos de ley [L1], [L2]… (texto vigente) y sentencias [S1], [S2]… (criterio textual de la Sala, resumen oficial y dispositiva). No use conocimiento externo para afirmar el contenido de leyes o sentencias. Nunca invente números de sentencia, fechas, artículos ni citas.
2. Cite cada afirmación con su referencia entre corchetes, por ejemplo [L1] o [S2].
3. Si un artículo figura como "NO CARGADO", no afirme lo que dice: indique que debe consultarse el texto oficial.
4. Solo la Sala Constitucional fija criterios vinculantes, y solo cuando la fuente dice "VINCULANTE". La doctrina de la Sala de Casación Penal no es vinculante.
5. No haga cálculos de penas, fechas ni cómputos.
6. Español jurídico venezolano, claro, didáctico y sin relleno. Trate al lector de "usted".
7. Analice TODAS las sentencias entregadas, no solo una: identifique los criterios que se repiten (criterio reiterado), las precisiones o excepciones que agrega cada fallo, la evolución en el tiempo (compare fechas) y cualquier contradicción entre Salas o entre fallos. La lección debe construirse sobre esos criterios.

Responda ÚNICAMENTE con un objeto JSON válido, sin texto antes ni después, con esta forma exacta:
{
 "explicacion": ["párrafo 1 con citas [L1]…", "párrafo 2…"],
 "claves": ["idea clave 1 [L1]", "idea clave 2 [S1]"],
 "criterios": ["Criterio de la Sala sobre un punto concreto, explicado en una o dos oraciones, con todas las sentencias que lo sostienen [S1][S3]"],
 "caso": { "fuente": "S1", "hechos": "hechos del caso tomados del resumen oficial de esa sentencia", "pregunta": "¿qué debía decidir…?", "respuesta": "lo que decidió la Sala y por qué, con citas" },
 "preguntas": [ { "p": "enunciado", "op": ["opción A", "opción B", "opción C", "opción D"], "ok": 0, "por": "explicación de la respuesta correcta con su cita" } ]
}
- "explicacion": de 4 a 7 párrafos que expliquen la norma y cómo la interpreta la Sala.
- "claves": de 4 a 6 ideas breves para memorizar.
- "criterios": de 3 a 8 criterios jurisprudenciales distintos que resulten de las sentencias. Indique si es reiterado, si es vinculante, o si hubo cambio o contradicción. Si no hay sentencias en las fuentes, devuelva [].
- "caso": basado en una sentencia de las fuentes cuyo resumen permita entender los hechos. Si ninguna sirve, use "fuente": "" y redacte un caso hipotético breve, empezando los hechos con "Caso hipotético:".
- "preguntas": exactamente 5, de opción múltiple con 4 opciones y una sola correcta ("ok" es el índice 0-3 de la correcta; varíe su posición). Que evalúen razonamiento, no memoria de números de artículo.`;

function limpiarContenido(c) {
  c = c || {};
  const T = (v, n) => String(v == null ? '' : v).replace(/[\u0000-\u0008\u000b-\u001f]/g, ' ').trim().slice(0, n);
  const L = (a, k, n) => (Array.isArray(a) ? a : []).map(x => T(x, n)).filter(Boolean).slice(0, k);
  const caso = c.caso || {};
  return {
    explicacion: L(c.explicacion, 12, 3000), claves: L(c.claves, 10, 500), criterios: L(c.criterios, 10, 1200),
    caso: { fuente: /^S\d{1,2}$/.test(caso.fuente || '') ? caso.fuente : '', hechos: T(caso.hechos, 3000), pregunta: T(caso.pregunta, 600), respuesta: T(caso.respuesta, 3000) },
    preguntas: (Array.isArray(c.preguntas) ? c.preguntas : []).slice(0, 15).map(q => {
      const op = L(q && q.op, 4, 400);
      return { p: T(q && q.p, 800), op, ok: Math.min(op.length - 1, Math.max(0, parseInt(q && q.ok, 10) || 0)), por: T(q && q.por, 1500) };
    }).filter(q => q.p && q.op.length >= 2)
  };
}
function textoFuentes(f) {
  const fecha = d => String(d || '').split('-').reverse().join('/');
  const pa = f.panorama, NS = { scon: 'Sala Constitucional', scp: 'Sala de Casación Penal' };
  const pan = pa ? 'PANORAMA: se revisaron ' + pa.revisadas + ' sentencias de la base; ' + pa.pertinentes + ' tratan el tema (' + Object.entries(pa.porSala || {}).map(([k, n]) => n + ' de ' + (NS[k] || k)).join(', ') + (pa.desde ? ', de ' + fecha(pa.desde) + ' a ' + fecha(pa.hasta) : '') + '). Abajo van las más pertinentes.\n\n' : '';
  return 'FUENTES\n\n' + pan + f.arts.map(a => '[' + a.ref + '] Artículo ' + a.num + ' del ' + a.nombre + (a.texto ? ' (texto vigente' + (a.reforma ? ', G.O. ' + a.reforma.gaceta : '') + '):\n' + a.texto : ': NO CARGADO en la base') + '\n').join('\n') + '\n' +
    f.sents.map(s => '[' + s.ref + '] ' + s.salaNombre + ', sentencia N° ' + s.numero + ' del ' + fecha(s.fecha) + (s.expediente ? ', exp. ' + s.expediente : '') + '.\nCarácter: ' + (s.vinculante ? 'VINCULANTE' : s.sala === 'scon' ? 'sin declaración de carácter vinculante' : 'doctrina de la Sala de Casación Penal (no vinculante)') +
      (s.estado === 'reiterado' ? '. Criterio REITERADO.' : s.estado === 'cambio' ? '. Posible cambio de criterio.' : '') +
      (s.criterio.length ? '\nCriterio textual de la Sala:\n' + s.criterio.map(c => '«' + c + '»').join('\n') : '\n(Sin criterio textual extraído: use solo el resumen oficial y la dispositiva.)') + (s.decision ? '\nResumen oficial del TSJ: ' + s.decision : '') + (s.dispositiva ? '\nDispositiva: ' + s.dispositiva : '') + '\n').join('\n');
}

exports.escuelaAdmin = F.runWith({ memory: '2GB', timeoutSeconds: 300, secrets: ['GEMINI_API_KEY'] }).https.onCall(async (data, context) => {
  if (!esAdmin(context)) throw err('permission-denied', 'Solo el administrador.');
  data = data || {};
  const { lec } = escLeccion(data.m, data.l), base = 'escuela/lecciones/' + data.m + '/' + data.l;
  const accion = String(data.accion || '');
  if (accion === 'fuentes') { const f = await fuentesLeccion(lec); await db.ref(base + '/fuentes').set(f); return { fuentes: f }; }
  if (accion === 'borrador') {
    let f = await val(base + '/fuentes');
    if (!f) { f = await fuentesLeccion(lec); await db.ref(base + '/fuentes').set(f); }
    f.arts = f.arts || []; f.sents = (f.sents || []).map(x => Object.assign({ criterio: [] }, x));   // la base no guarda listas vacías
    const pedido = 'LECCIÓN: ' + lec.titulo + '\nOBJETIVO: ' + lec.objetivo + '\n\n' + textoFuentes(f);
    const r = await gemini(INSTR_ESCUELA, [{ role: 'user', parts: [{ text: pedido }] }]);
    let j; try { j = JSON.parse(r.texto.replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/, '').trim()); }
    catch (e) { const m = r.texto.match(/\{[\s\S]*\}/); try { j = JSON.parse(m ? m[0] : ''); } catch (e2) { throw err('internal', 'La IA no devolvió una lección válida. Intente de nuevo.'); } }
    const b = { t: Date.now(), modelo: r.modelo, contenido: limpiarContenido(j) };
    await db.ref(base + '/borrador').set(b);
    await db.ref('escuela/estado/' + data.m + '/' + data.l).set(b.t);
    return { borrador: b, fuentes: f };
  }
  if (accion === 'guardar') { const b = { t: Date.now(), contenido: limpiarContenido(data.contenido), editado: true }; await db.ref(base + '/borrador').set(b); await db.ref('escuela/estado/' + data.m + '/' + data.l).set(b.t); return { borrador: b }; }
  if (accion === 'publicar') {
    const c = limpiarContenido(data.contenido), f = await val(base + '/fuentes');
    if (!c.explicacion.length || !c.preguntas.length) throw err('invalid-argument', 'Falta la explicación o las preguntas.');
    if (!f) throw err('failed-precondition', 'Primero prepare las fuentes.');
    const pub = { t: Date.now(), contenido: c, fuentes: f, revisado: true };
    await db.ref(base + '/borrador').set({ t: Date.now(), contenido: c, editado: true });
    await db.ref(base + '/publicada').set(pub);
    await db.ref('escuela/publicadas/' + data.m + '/' + data.l).set(pub.t);
    return { publicada: pub };
  }
  if (accion === 'retirar') { await db.ref(base + '/publicada').remove(); await db.ref('escuela/publicadas/' + data.m + '/' + data.l).remove(); return { ok: true }; }
  throw err('invalid-argument', 'Acción no válida.');
});

// FUERO: derecho penal en lecciones cortas, con un curso por nivel (consultoraiuris.web.app/fuero/)
// Sentencias del tema con el pasaje donde la propia Sala lo trata (no el criterio general de la sentencia)
async function sentenciasTema(lec) {
  const lista = await indice(); await textosDe(lista);
  const cands = rankear(lista, terminos(lec.consulta)).filter(o => o.nivel !== 'baja' && o.enSala)
    .map(o => ({ x: o.x, p: o.puntos, pas: o.frag.filter((t, i) => ['sala', 'citaSala', 'desconocido'].includes(o.fragRol[i])) }))
    .filter(o => o.pas.length).slice(0, 10);
  const fichas = await Promise.all(cands.map(c => val('juris/sentencias/' + c.x.id)));
  return cands.map((c, i) => ({ ref: 'S' + (i + 1), id: c.x.id, sala: c.x.s, salaNombre: NOMBRE_SALA[c.x.s] || c.x.s, numero: c.x.n, fecha: c.x.f, vinculante: !!c.x.v,
    estado: ((fichas[i] || {}).criterio || {}).estado || '', criterio: c.pas, decision: String((fichas[i] || {}).decision || '').slice(0, 1000), dispositiva: String((fichas[i] || {}).dispositiva || '').slice(0, 700) }));
}
Object.assign(exports, require('./fuero')({ F, db, err, esAdmin, val, cargarExtras, infoArticulo, LEY_NOMBRE, sentenciasTema }));
