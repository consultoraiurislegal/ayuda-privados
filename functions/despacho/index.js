// ===== Despacho Iuris: funciones del servidor (codebase "despacho") =====
// Registro con Gmail + INPREABOGADO, prueba de 30 días y planes.
// Todo límite se decide AQUÍ (en el servidor), nunca en el teléfono.
const functions = require('firebase-functions');
const admin = require('firebase-admin');
if (!admin.apps.length) admin.initializeApp();
const db = admin.database();
const F = functions.region('us-central1');
const err = (c, m) => new functions.https.HttpsError(c, m);
const DIA = 86400000;

// ---------- Planes (precios en USD; se pagan en Bs. a tasa BCV) ----------
const PLANES = {
  gratis:      { nombre: 'Gratis',      precio: 0,  casos: 3,    mb: 100,   abogados: 1, portalClientes: false, push: false, logoPdf: false, calculadora: 'basica' },
  prueba:      { nombre: 'Prueba gratis (30 días)', precio: 0, casos: null, mb: 5120, abogados: 5, portalClientes: true, push: true, logoPdf: true, calculadora: 'completa' },
  esencial:    { nombre: 'Esencial',    precio: 5,  casos: 25,   mb: 2048,  abogados: 1, portalClientes: false, push: true, logoPdf: true, calculadora: 'completa' },
  profesional: { nombre: 'Profesional', precio: 10, casos: null, mb: 5120,  abogados: 1, portalClientes: true,  push: true, logoPdf: true, calculadora: 'completa' },
  despacho:    { nombre: 'Despacho',    precio: 20, casos: null, mb: 15360, abogados: 5, portalClientes: true,  push: true, logoPdf: true, calculadora: 'completa' }
};
const DIAS_PRUEBA = 30;

// Plan que rige HOY según la hora del servidor (el reloj del teléfono no cuenta)
function planVigente(plan, ahora) {
  plan = plan || {};
  if (plan.tipo && plan.tipo !== 'gratis' && plan.tipo !== 'prueba' && PLANES[plan.tipo] && (plan.vence || 0) > ahora) return plan.tipo;
  if (plan.pruebaVence && plan.pruebaVence > ahora) return 'prueba';
  return 'gratis';
}
function resumenPlan(plan, ahora) {
  const tipo = planVigente(plan, ahora), p = PLANES[tipo];
  const vence = tipo === 'prueba' ? plan.pruebaVence : (tipo === 'gratis' ? null : plan.vence);
  return Object.assign({ tipo, vence: vence || null, diasRestantes: vence ? Math.max(0, Math.ceil((vence - ahora) / DIA)) : null }, p);
}

// ---------- Normalización y validación de datos venezolanos ----------
const limpiar = (s, n) => String(s == null ? '' : s).replace(/[\u0000-\u001f<>]/g, '').replace(/\s+/g, ' ').trim().slice(0, n || 120);
function normCedula(tipo, num) {
  const t = String(tipo || 'V').toUpperCase() === 'E' ? 'E' : 'V';
  const d = String(num || '').replace(/\D/g, '').replace(/^0+/, '');
  return d.length >= 5 && d.length <= 9 ? t + d : '';
}
const normInpre = s => { const d = String(s || '').replace(/\D/g, '').replace(/^0+/, ''); return d.length >= 2 && d.length <= 7 ? d : ''; };
function normTelefono(s) {
  let d = String(s || '').replace(/\D/g, '');
  if (d.startsWith('58')) d = '0' + d.slice(2);
  if (d.length === 10 && d.startsWith('4')) d = '0' + d;
  return /^04(12|14|16|24|26|22)\d{7}$/.test(d) ? d : '';
}
const ESTADOS = ['Amazonas', 'Anzoátegui', 'Apure', 'Aragua', 'Barinas', 'Bolívar', 'Carabobo', 'Cojedes', 'Delta Amacuro', 'Distrito Capital', 'Falcón', 'Guárico', 'La Guaira', 'Lara', 'Mérida', 'Miranda', 'Monagas', 'Nueva Esparta', 'Portuguesa', 'Sucre', 'Táchira', 'Trujillo', 'Yaracuy', 'Zulia'];

function cuentaGoogle(context) {
  if (!context.auth) throw err('unauthenticated', 'Inicie sesión con su cuenta de Gmail.');
  const t = context.auth.token || {};
  if (!t.firebase || t.firebase.sign_in_provider !== 'google.com') throw err('permission-denied', 'Debe entrar con una cuenta de Google (Gmail).');
  if (!t.email || t.email_verified === false) throw err('permission-denied', 'Su correo de Google no está verificado.');
  return { uid: context.auth.uid, email: String(t.email).toLowerCase(), nombreGoogle: t.name || '', foto: t.picture || '' };
}

// Datos que ve el propio abogado (nada interno de control)
function vistaDespacho(d, ahora) {
  return {
    registrado: true,
    titular: d.titular, despacho: d.despacho || {},
    plan: resumenPlan(d.plan, ahora),
    uso: { casos: (d.uso && d.uso.casos) || 0, mb: Math.round(((d.uso && d.uso.bytes) || 0) / 1048576 * 10) / 10 },
    creado: d.creado
  };
}

// ---------- Registro (una sola prueba por cédula, INPREABOGADO y teléfono) ----------
async function reservar(tipo, valor, uid) {
  const r = await db.ref('di/unicos/' + tipo + '/' + valor).transaction(v => (v == null || v === uid) ? uid : undefined);
  return !!(r && r.committed);
}
const liberar = (tipo, valor, uid) => db.ref('di/unicos/' + tipo + '/' + valor).transaction(v => v === uid ? null : undefined);

exports.diRegistrar = F.https.onCall(async (data, context) => {
  const g = cuentaGoogle(context);
  data = data || {};
  const ref = db.ref('di/despachos/' + g.uid);
  const ya = (await ref.once('value')).val();
  if (ya) return Object.assign(vistaDespacho(ya, Date.now()), { planes: PLANES });

  const nombre = limpiar(data.nombre, 80);
  const cedula = normCedula(data.cedulaTipo, data.cedula);
  const inpre = normInpre(data.inpre);
  const telefono = normTelefono(data.telefono);
  const estado = ESTADOS.includes(data.estado) ? data.estado : '';
  const ciudad = limpiar(data.ciudad, 60);
  const nombreDespacho = limpiar(data.despacho, 80);
  const dispositivo = String(data.dispositivo || '').replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 40);
  if (nombre.length < 5 || !/\s/.test(nombre)) throw err('invalid-argument', 'Escriba su nombre y apellido completos.');
  if (!cedula) throw err('invalid-argument', 'La cédula no es válida.');
  if (!inpre) throw err('invalid-argument', 'El número de INPREABOGADO no es válido (solo números).');
  if (!telefono) throw err('invalid-argument', 'El teléfono no es válido. Ejemplo: 0414-1234567.');
  if (!estado) throw err('invalid-argument', 'Seleccione el estado donde ejerce.');
  if (ciudad.length < 2) throw err('invalid-argument', 'Escriba la ciudad.');
  if (data.acepta !== true) throw err('invalid-argument', 'Debe aceptar las condiciones de uso.');

  // Reserva única: si alguno ya existe en otra cuenta, se deshace todo
  const tomados = [];
  for (const [tipo, valor, msg] of [
    ['inpre', inpre, 'Este número de INPREABOGADO ya tiene una cuenta en Despacho Iuris.'],
    ['cedula', cedula, 'Esta cédula ya tiene una cuenta en Despacho Iuris.'],
    ['telefono', telefono, 'Este teléfono ya está registrado en otra cuenta de Despacho Iuris.']
  ]) {
    if (await reservar(tipo, valor, g.uid)) { tomados.push([tipo, valor]); continue; }
    await Promise.all(tomados.map(([t, v]) => liberar(t, v, g.uid)));
    await db.ref('di/alertas').push({ tipo: 'duplicado-' + tipo, valor, email: g.email, uid: g.uid, ts: Date.now() });
    throw err('already-exists', msg + ' Si es suyo o cree que es un error, escríbanos por WhatsApp.');
  }

  const ahora = Date.now();
  const d = {
    titular: { nombre, cedula, inpre, telefono, estado, ciudad, email: g.email },
    despacho: { nombre: nombreDespacho || nombre },
    plan: { tipo: 'prueba', pruebaInicio: ahora, pruebaVence: ahora + DIAS_PRUEBA * DIA },
    uso: { casos: 0, bytes: 0 },
    creado: ahora, ultimoIngreso: ahora,
    verificado: false
  };
  await ref.set(d);
  await db.ref().update({
    ['di/miembros/' + g.uid + '/' + g.uid]: { rol: 'director', nombre, email: g.email, inpre, cedula, telefono, desde: ahora, activo: true },
    ['di/usuarios/' + g.uid + '/despachos/' + g.uid]: { rol: 'director' }
  });

  // Mismo teléfono (aparato) con varias cuentas: se avisa al administrador
  let repetido = false;
  if (dispositivo) {
    const dr = db.ref('di/dispositivos/' + dispositivo);
    const otros = Object.keys((await dr.once('value')).val() || {}).filter(u => u !== g.uid);
    await db.ref('di/dispositivos/' + dispositivo + '/' + g.uid).set(ahora);
    if (otros.length) { repetido = true; await db.ref('di/alertas').push({ tipo: 'mismo-dispositivo', uid: g.uid, otros, email: g.email, ts: ahora }); }
  }
  await avisarAdmin('🆕 Nuevo registro en Despacho Iuris',
    nombre + ' · INPRE ' + inpre + ' · ' + ciudad + ', ' + estado + (repetido ? ' ⚠️ mismo teléfono que otra cuenta' : ''));
  return Object.assign(vistaDespacho(d, ahora), { planes: PLANES, nuevo: true });
});

// ---------- Aviso push al administrador (sus teléfonos ya registrados en el portal) ----------
async function avisarAdmin(title, body) {
  try {
    const tok = (await db.ref('config_iuris/pushAdmin').once('value')).val() || {};
    const tokens = Object.values(tok).map(v => v && v.token).filter(Boolean);
    if (!tokens.length) return;
    await admin.messaging().sendEachForMulticast({
      tokens, data: { title: String(title).slice(0, 80), body: String(body).slice(0, 240), url: './portal-cliente.html', tag: 'di-registro' },
      webpush: { headers: { Urgency: 'high', TTL: '86400' } }
    });
  } catch (e) { console.error('avisarAdmin', e); }
}


// =====================================================================
// MIS CASOS · EQUIPO · INVITACIONES · PORTAL DE CLIENTES
// Estructura:
//   di/despachos/{did}            datos y plan (did = uid del director)
//   di/miembros/{did}/{uid}       { rol: director|abogado, nombre, email, ... }
//   di/usuarios/{uid}/despachos/{did}      despachos donde trabaja
//   di/usuarios/{uid}/accesos/{did}/{caso} casos que ve como cliente o familiar
//   di/casos/{did}/{caso}         el caso (clientes, abogados, accesos, notas)
//   di/invitaciones/{codigo}      enlaces de un solo uso, 7 días
// =====================================================================
const crypto = require('crypto');
const val = async p => (await db.ref(p).once('value')).val();
const MATERIAS = ['Penal', 'Civil', 'Familia, niños y adolescentes', 'Laboral', 'Mercantil', 'Registros y notarías', 'Administrativo', 'Tributario', 'Agrario', 'Otra'];
const MAX_CLIENTES = 10, MAX_ACCESOS = 6, DIAS_INV = 7;
const idSeguro = s => /^[A-Za-z0-9_-]{1,64}$/.test(String(s || ''));
const nuevoCodigo = () => crypto.randomBytes(15).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const emailOk = e => /^[^\s@]+@[^\s@]+\.[a-z]{2,}$/i.test(e);
const ocultarEmail = e => String(e || '').replace(/^(.{2})[^@]*(@.*)$/, '$1•••$2');
const objLista = o => Object.entries(o || {}).map(([k, v]) => Object.assign({ id: k }, v));

// Abre el despacho con los permisos de quien llama (director o abogado activo)
async function ctxEquipo(context, did, soloDirector) {
  const g = cuentaGoogle(context);
  if (!idSeguro(did)) throw err('invalid-argument', 'Despacho no válido.');
  const d = await val('di/despachos/' + did);
  if (!d) throw err('not-found', 'El despacho no existe.');
  let m = await val('di/miembros/' + did + '/' + g.uid);
  if (!m && did === g.uid) {   // cuentas creadas antes de existir el equipo
    m = { rol: 'director', nombre: d.titular.nombre, email: g.email, inpre: d.titular.inpre, desde: d.creado, activo: true };
    await db.ref().update({ ['di/miembros/' + did + '/' + did]: m, ['di/usuarios/' + did + '/despachos/' + did]: { rol: 'director' } });
  }
  if (!m || m.activo === false) throw err('permission-denied', 'No pertenece a este despacho.');
  if (soloDirector && m.rol !== 'director') throw err('permission-denied', 'Solo el director del despacho puede hacer esto.');
  const ahora = Date.now();
  return { g, uid: g.uid, did, d, m, rol: m.rol, plan: resumenPlan(d.plan, ahora), ahora };
}
const veCaso = (ctx, c) => !!c && (ctx.rol === 'director' || !!(c.abogados && c.abogados[ctx.uid]));
async function cargarCaso(ctx, caso) {
  if (!idSeguro(caso)) throw err('invalid-argument', 'Caso no válido.');
  const c = await val('di/casos/' + ctx.did + '/' + caso);
  if (!veCaso(ctx, c)) throw err('permission-denied', 'No tiene acceso a este caso.');
  return c;
}
// Cuenta casos activos y guarda el número (lo usa el panel y el límite del plan)
async function contarActivos(did) {
  const casos = (await val('di/casos/' + did)) || {};
  const n = Object.values(casos).filter(c => c && c.estado !== 'archivado').length;
  await db.ref('di/despachos/' + did + '/uso/casos').set(n);
  return n;
}
const sobreLimite = (ctx, activos) => ctx.plan.casos != null && activos > ctx.plan.casos;
function exigirEscritura(ctx, activos) {
  if (sobreLimite(ctx, activos)) throw err('failed-precondition', 'Tiene ' + activos + ' casos activos y su plan permite ' + ctx.plan.casos + '. Archive algunos casos o elija un plan para seguir editando.');
}
const nombresDe = o => Object.values(o || {}).map(x => (x && (x.nombre || x)) || '').filter(Boolean);

// ---------- Estado de la cuenta (todos los despachos y casos de la persona) ----------
exports.diEstado = F.https.onCall(async (data, context) => {
  const g = cuentaGoogle(context);
  const ahora = Date.now();
  const [d, u] = await Promise.all([val('di/despachos/' + g.uid), val('di/usuarios/' + g.uid)]);
  const idx = Object.assign({}, (u && u.despachos) || {});
  if (d && !idx[g.uid]) {
    idx[g.uid] = { rol: 'director' };
    await db.ref().update({ ['di/usuarios/' + g.uid + '/despachos/' + g.uid]: { rol: 'director' },
      ['di/miembros/' + g.uid + '/' + g.uid]: { rol: 'director', nombre: d.titular.nombre, email: g.email, inpre: d.titular.inpre, desde: d.creado, activo: true } });
  }
  const contextos = [];
  for (const did of Object.keys(idx)) {
    const [dd, m] = await Promise.all([val('di/despachos/' + did), val('di/miembros/' + did + '/' + g.uid)]);
    if (!dd || !m || m.activo === false) { await db.ref('di/usuarios/' + g.uid + '/despachos/' + did).set(null); continue; }
    const pl = resumenPlan(dd.plan, ahora);
    contextos.push({ did, nombre: (dd.despacho && dd.despacho.nombre) || dd.titular.nombre, rol: m.rol, miNombre: m.nombre,
      plan: { tipo: pl.tipo, nombre: pl.nombre, casos: pl.casos, abogados: pl.abogados, portalClientes: pl.portalClientes } });
  }
  contextos.sort((a, b) => (a.did === g.uid ? -1 : b.did === g.uid ? 1 : a.nombre.localeCompare(b.nombre)));
  const nCliente = Object.values((u && u.accesos) || {}).reduce((n, o) => n + Object.keys(o || {}).length, 0);
  const avisos = objLista(u && u.avisos).sort((a, b) => b.ts - a.ts).slice(0, 10);
  const base = d ? vistaDespacho(d, ahora) : { registrado: contextos.length > 0 || nCliente > 0 };
  if (!d) db.ref('di/usuarios/' + g.uid + '/ultimoIngreso').set(ahora).catch(() => { });
  else db.ref('di/despachos/' + g.uid + '/ultimoIngreso').set(ahora).catch(() => { });
  return Object.assign(base, { propio: !!d, email: g.email, nombreGoogle: g.nombreGoogle, contextos, casosComoCliente: nCliente, avisos, planes: PLANES, ahora });
});

exports.diLeerAvisos = F.https.onCall(async (data, context) => {
  const g = cuentaGoogle(context);
  await db.ref('di/usuarios/' + g.uid + '/avisos').set(null);
  return { ok: true };
});
const avisar = (uid, texto) => db.ref('di/usuarios/' + uid + '/avisos').push({ texto: String(texto).slice(0, 240), ts: Date.now() });

// ---------- Lista de casos ----------
exports.diCasos = F.https.onCall(async (data, context) => {
  const ctx = await ctxEquipo(context, (data || {}).did);
  const casos = (await val('di/casos/' + ctx.did)) || {};
  const activos = Object.values(casos).filter(c => c && c.estado !== 'archivado').length;
  const lista = Object.entries(casos).filter(([, c]) => veCaso(ctx, c)).map(([id, c]) => ({
    id, titulo: c.titulo, materia: c.materia || '', numero: c.numero || '', tribunal: c.tribunal || '', fase: c.fase || '',
    estado: c.estado || 'activo', clientes: nombresDe(c.clientes), abogados: nombresDe(c.abogados),
    accesos: Object.keys(c.accesos || {}).length, actualizado: c.actualizado || c.creado || 0
  })).sort((a, b) => b.actualizado - a.actualizado);
  return {
    rol: ctx.rol, plan: { tipo: ctx.plan.tipo, nombre: ctx.plan.nombre, casos: ctx.plan.casos, portalClientes: ctx.plan.portalClientes, abogados: ctx.plan.abogados },
    activos, sobreLimite: sobreLimite(ctx, activos),
    puedeCrear: ctx.plan.casos == null || activos < ctx.plan.casos,
    casos: lista
  };
});

// ---------- Detalle del caso (equipo) ----------
async function detalleCaso(ctx, id, c) {
  const miembros = (await val('di/miembros/' + ctx.did)) || {};
  const equipo = Object.entries(miembros).filter(([, m]) => m && m.activo !== false).map(([uid, m]) => ({ uid, nombre: m.nombre, rol: m.rol }));
  const invs = (await val('di/invPorCaso/' + ctx.did + '/' + id)) || {};
  const pendientes = [];
  for (const cod of Object.keys(invs)) {
    const iv = await val('di/invitaciones/' + cod);
    if (iv && !iv.usado && iv.vence > ctx.ahora) pendientes.push({ codigo: cod, nombre: iv.nombre, relacion: iv.relacion, vence: iv.vence });
  }
  return {
    id, titulo: c.titulo, materia: c.materia || '', numero: c.numero || '', tribunal: c.tribunal || '', fase: c.fase || '',
    contraparte: c.contraparte || '', descripcion: c.descripcion || '', estado: c.estado || 'activo',
    clientes: objLista(c.clientes), abogados: Object.keys(c.abogados || {}),
    accesos: Object.entries(c.accesos || {}).map(([uid, a]) => ({ uid, nombre: a.nombre, email: a.email, relacion: a.relacion, desde: a.desde })),
    invitaciones: pendientes,
    notas: objLista(c.notas).sort((a, b) => b.ts - a.ts),
    equipo, creado: c.creado, actualizado: c.actualizado
  };
}
exports.diCaso = F.https.onCall(async (data, context) => {
  data = data || {};
  const ctx = await ctxEquipo(context, data.did);
  const c = await cargarCaso(ctx, data.caso);
  const activos = await contarActivos(ctx.did);
  return Object.assign(await detalleCaso(ctx, data.caso, c), {
    rol: ctx.rol, puedeEditar: !sobreLimite(ctx, activos), portalClientes: ctx.plan.portalClientes, yo: ctx.uid
  });
});

// ---------- Crear o editar un caso ----------
exports.diGuardarCaso = F.https.onCall(async (data, context) => {
  data = data || {};
  const ctx = await ctxEquipo(context, data.did);
  const x = data.datos || {};
  const titulo = limpiar(x.titulo, 120);
  if (titulo.length < 3) throw err('invalid-argument', 'Escriba un título para el caso (ej.: "Juan Pérez – Robo").');
  const materia = MATERIAS.includes(x.materia) ? x.materia : 'Otra';
  const listaCli = Array.isArray(x.clientes) ? x.clientes : [];
  if (listaCli.length > MAX_CLIENTES) throw err('invalid-argument', 'Máximo ' + MAX_CLIENTES + ' clientes por caso.');
  const activos = await contarActivos(ctx.did);
  const esNuevo = !data.caso;
  let previo = null;
  if (esNuevo) {
    if (ctx.plan.casos != null && activos >= ctx.plan.casos) throw err('resource-exhausted', 'Su plan permite ' + ctx.plan.casos + ' casos activos. Archive un caso terminado o elija un plan para agregar más.');
  } else {
    previo = await cargarCaso(ctx, data.caso);
    exigirEscritura(ctx, activos);
  }
  const clientes = {};
  for (const cl of listaCli) {
    const nombre = limpiar(cl && cl.nombre, 80);
    if (!nombre) continue;
    const k = idSeguro(cl.id) && previo && previo.clientes && previo.clientes[cl.id] ? cl.id : 'c' + nuevoCodigo().slice(0, 8);
    clientes[k] = { nombre, cedula: limpiar(cl.cedula, 20), telefono: limpiar(cl.telefono, 20) };
  }
  if (!Object.keys(clientes).length) throw err('invalid-argument', 'Agregue al menos un cliente.');
  // Abogados asignados: el director los escoge; el abogado que crea un caso queda asignado
  const miembros = (await val('di/miembros/' + ctx.did)) || {};
  let abogados = previo ? Object.assign({}, previo.abogados || {}) : {};
  if (ctx.rol === 'director' && Array.isArray(x.abogados)) {
    abogados = {};
    x.abogados.filter(u => miembros[u] && miembros[u].activo !== false).forEach(u => { abogados[u] = miembros[u].nombre; });
  }
  if (ctx.rol === 'abogado') abogados[ctx.uid] = ctx.m.nombre;
  if (!Object.keys(abogados).length) abogados[ctx.uid] = ctx.m.nombre;
  const campos = {
    titulo, materia, numero: limpiar(x.numero, 60), tribunal: limpiar(x.tribunal, 120), fase: limpiar(x.fase, 80),
    contraparte: limpiar(x.contraparte, 120), descripcion: limpiar(x.descripcion, 1000), clientes, abogados, actualizado: Date.now()
  };
  let id = data.caso;
  if (esNuevo) {
    id = db.ref('di/casos/' + ctx.did).push().key;
    await db.ref('di/casos/' + ctx.did + '/' + id).set(Object.assign(campos, { estado: 'activo', creado: Date.now(), creadoPor: ctx.uid }));
  } else {
    const up = {};
    Object.keys(campos).forEach(k => { up['di/casos/' + ctx.did + '/' + id + '/' + k] = campos[k]; });
    await db.ref().update(up);
  }
  // Aviso a los abogados recién asignados
  Object.keys(abogados).filter(u => u !== ctx.uid && !(previo && previo.abogados && previo.abogados[u]))
    .forEach(u => avisar(u, ctx.m.nombre + ' le asignó el caso "' + titulo + '".'));
  await contarActivos(ctx.did);
  const c = await val('di/casos/' + ctx.did + '/' + id);
  return Object.assign(await detalleCaso(ctx, id, c), { rol: ctx.rol, puedeEditar: true, portalClientes: ctx.plan.portalClientes, yo: ctx.uid });
});

// ---------- Archivar / reactivar ----------
exports.diEstadoCaso = F.https.onCall(async (data, context) => {
  data = data || {};
  const ctx = await ctxEquipo(context, data.did);
  const c = await cargarCaso(ctx, data.caso);
  const nuevo = data.estado === 'archivado' ? 'archivado' : 'activo';
  if (nuevo === 'activo' && c.estado === 'archivado') {
    const activos = await contarActivos(ctx.did);
    if (ctx.plan.casos != null && activos >= ctx.plan.casos) throw err('resource-exhausted', 'Su plan permite ' + ctx.plan.casos + ' casos activos. Archive otro caso o elija un plan.');
  }
  await db.ref().update({ ['di/casos/' + ctx.did + '/' + data.caso + '/estado']: nuevo, ['di/casos/' + ctx.did + '/' + data.caso + '/actualizado']: Date.now() });
  return { ok: true, activos: await contarActivos(ctx.did) };
});

// ---------- Notas / actuaciones ----------
exports.diNota = F.https.onCall(async (data, context) => {
  data = data || {};
  const ctx = await ctxEquipo(context, data.did);
  const c = await cargarCaso(ctx, data.caso);
  const base = 'di/casos/' + ctx.did + '/' + data.caso;
  if (data.borrar) {
    if (!idSeguro(data.borrar) || !c.notas || !c.notas[data.borrar]) throw err('not-found', 'La nota no existe.');
    if (ctx.rol !== 'director' && c.notas[data.borrar].autorUid !== ctx.uid) throw err('permission-denied', 'Solo puede borrar sus propias notas.');
    await db.ref(base + '/notas/' + data.borrar).set(null);
  } else {
    exigirEscritura(ctx, await contarActivos(ctx.did));
    const texto = String(data.texto || '').replace(/[\u0000-\u0008\u000b-\u001f]/g, '').trim().slice(0, 3000);
    if (!texto) throw err('invalid-argument', 'Escriba la nota.');
    const fechaN = /^\d{4}-\d{2}-\d{2}$/.test(data.fecha || '') ? data.fecha : new Date(Date.now() - 4 * 3600000).toISOString().slice(0, 10);
    await db.ref(base + '/notas').push({ texto, fecha: fechaN, visible: data.visible === true, autor: ctx.m.nombre, autorUid: ctx.uid, ts: Date.now() });
    // Los clientes con acceso se enteran de las notas visibles
    if (data.visible === true) Object.keys(c.accesos || {}).forEach(u => avisar(u, 'Nueva actualización en su caso "' + c.titulo + '".'));
  }
  await db.ref(base + '/actualizado').set(Date.now());
  const c2 = await val('di/casos/' + ctx.did + '/' + data.caso);
  return { notas: objLista(c2.notas).sort((a, b) => b.ts - a.ts) };
});

// ---------- Equipo del despacho ----------
async function vistaEquipo(ctx) {
  const miembros = (await val('di/miembros/' + ctx.did)) || {};
  const invs = (await val('di/invPorDespacho/' + ctx.did)) || {};
  const pendientes = [];
  for (const cod of Object.keys(invs)) {
    const iv = await val('di/invitaciones/' + cod);
    if (iv && !iv.usado && iv.vence > ctx.ahora) pendientes.push({ codigo: cod, nombre: iv.nombre, email: iv.email, vence: iv.vence });
    else await db.ref('di/invPorDespacho/' + ctx.did + '/' + cod).set(null);
  }
  const lista = Object.entries(miembros).filter(([, m]) => m && m.activo !== false)
    .map(([uid, m]) => ({ uid, nombre: m.nombre, email: m.email, rol: m.rol, inpre: m.inpre || '', desde: m.desde }))
    .sort((a, b) => (a.rol === 'director' ? -1 : b.rol === 'director' ? 1 : a.nombre.localeCompare(b.nombre)));
  return { miembros: lista, pendientes, cupo: ctx.plan.abogados, planNombre: ctx.plan.nombre };
}
exports.diEquipo = F.https.onCall(async (data, context) => vistaEquipo(await ctxEquipo(context, (data || {}).did, true)));

async function crearInvitacion(inv) {
  const codigo = nuevoCodigo();
  await db.ref('di/invitaciones/' + codigo).set(Object.assign(inv, { creado: Date.now(), vence: Date.now() + DIAS_INV * DIA, usado: false }));
  return codigo;
}
exports.diInvitarAbogado = F.https.onCall(async (data, context) => {
  data = data || {};
  const ctx = await ctxEquipo(context, data.did, true);
  const email = String(data.email || '').trim().toLowerCase();
  const nombre = limpiar(data.nombre, 80);
  if (!emailOk(email)) throw err('invalid-argument', 'Escriba el correo de Gmail del abogado.');
  if (nombre.length < 3) throw err('invalid-argument', 'Escriba el nombre del abogado.');
  const eq = await vistaEquipo(ctx);
  if (eq.miembros.some(m => (m.email || '').toLowerCase() === email)) throw err('already-exists', 'Ese abogado ya está en su equipo.');
  if (eq.pendientes.some(p => p.email === email)) throw err('already-exists', 'Ya hay una invitación pendiente para ese correo.');
  if (eq.miembros.length + eq.pendientes.length >= ctx.plan.abogados)
    throw err('resource-exhausted', 'Su plan (' + ctx.plan.nombre + ') permite ' + ctx.plan.abogados + (ctx.plan.abogados === 1 ? ' abogado' : ' abogados') + ' en total.' + (ctx.plan.tipo === 'despacho' || ctx.plan.tipo === 'prueba' ? '' : ' Con el plan Despacho puede tener hasta 5.'));
  const codigo = await crearInvitacion({ tipo: 'abogado', did: ctx.did, email, nombre, creadoPor: ctx.uid });
  await db.ref('di/invPorDespacho/' + ctx.did + '/' + codigo).set(true);
  return Object.assign(await vistaEquipo(ctx), { codigo });
});

exports.diInvitarCliente = F.https.onCall(async (data, context) => {
  data = data || {};
  const ctx = await ctxEquipo(context, data.did);
  const c = await cargarCaso(ctx, data.caso);
  if (!ctx.plan.portalClientes) throw err('failed-precondition', 'El acceso en línea para clientes está en los planes Profesional y Despacho.');
  exigirEscritura(ctx, await contarActivos(ctx.did));
  const nombre = limpiar(data.nombre, 80);
  if (nombre.length < 3) throw err('invalid-argument', 'Escriba el nombre de la persona.');
  const relacion = data.relacion === 'familiar' ? 'familiar' : 'cliente';
  const det = await detalleCaso(ctx, data.caso, c);
  if (det.accesos.length + det.invitaciones.length >= MAX_ACCESOS) throw err('resource-exhausted', 'Máximo ' + MAX_ACCESOS + ' personas con acceso por caso.');
  const codigo = await crearInvitacion({ tipo: 'cliente', did: ctx.did, caso: data.caso, nombre, relacion,
    parentesco: limpiar(data.parentesco, 40), creadoPor: ctx.uid });
  await db.ref('di/invPorCaso/' + ctx.did + '/' + data.caso + '/' + codigo).set(true);
  return { codigo, nombre, relacion };
});

exports.diCancelarInvitacion = F.https.onCall(async (data, context) => {
  const g = cuentaGoogle(context);
  const codigo = String((data || {}).codigo || '');
  if (!idSeguro(codigo)) throw err('invalid-argument', 'Código no válido.');
  const iv = await val('di/invitaciones/' + codigo);
  if (!iv) throw err('not-found', 'La invitación no existe.');
  const ctx = await ctxEquipo(context, iv.did);
  if (iv.creadoPor !== g.uid && ctx.rol !== 'director') throw err('permission-denied', 'No puede cancelar esta invitación.');
  await db.ref().update({ ['di/invitaciones/' + codigo]: null, ['di/invPorDespacho/' + iv.did + '/' + codigo]: null,
    ['di/invPorCaso/' + iv.did + '/' + (iv.caso || '_') + '/' + codigo]: null });
  return { ok: true };
});

// ---------- Abrir y aceptar una invitación ----------
async function invitacionValida(codigo) {
  if (!idSeguro(codigo)) throw err('invalid-argument', 'El enlace no es válido.');
  const iv = await val('di/invitaciones/' + codigo);
  if (!iv) throw err('not-found', 'Esta invitación no existe o fue cancelada. Pida un enlace nuevo.');
  if (iv.usado) throw err('failed-precondition', 'Esta invitación ya fue usada. Si no fue usted, avise a su abogado.');
  if (iv.vence < Date.now()) throw err('deadline-exceeded', 'Esta invitación venció. Pida un enlace nuevo.');
  return iv;
}
exports.diVerInvitacion = F.https.onCall(async (data, context) => {
  const g = cuentaGoogle(context);
  const iv = await invitacionValida(String((data || {}).codigo || ''));
  const d = await val('di/despachos/' + iv.did);
  const r = { tipo: iv.tipo, despacho: (d && d.despacho && d.despacho.nombre) || '', nombre: iv.nombre, relacion: iv.relacion || '', vence: iv.vence };
  if (iv.tipo === 'abogado') { r.emailInvitado = ocultarEmail(iv.email); r.emailCoincide = iv.email === g.email; }
  else { const c = await val('di/casos/' + iv.did + '/' + iv.caso); r.caso = (c && c.titulo) || ''; }
  return r;
});

exports.diAceptarInvitacion = F.https.onCall(async (data, context) => {
  const g = cuentaGoogle(context);
  data = data || {};
  const codigo = String(data.codigo || '');
  const iv = await invitacionValida(codigo);
  const d = await val('di/despachos/' + iv.did);
  if (!d) throw err('not-found', 'El despacho ya no existe.');
  const plan = resumenPlan(d.plan, Date.now());
  const ahora = Date.now();
  const nombre = limpiar(data.nombre || iv.nombre, 80);
  const usado = { usado: true, usadoPor: g.uid, usadoEmail: g.email, usadoTs: ahora };

  if (iv.tipo === 'abogado') {
    if (iv.email !== g.email) throw err('permission-denied', 'Esta invitación es para ' + ocultarEmail(iv.email) + '. Entre con ese correo de Google.');
    const ya = await val('di/miembros/' + iv.did + '/' + g.uid);
    if (ya && ya.activo !== false) throw err('already-exists', 'Usted ya pertenece a este despacho.');
    const cedula = normCedula(data.cedulaTipo, data.cedula), inpre = normInpre(data.inpre), telefono = normTelefono(data.telefono);
    if (nombre.length < 5 || !/\s/.test(nombre)) throw err('invalid-argument', 'Escriba su nombre y apellido completos.');
    if (!cedula) throw err('invalid-argument', 'La cédula no es válida.');
    if (!inpre) throw err('invalid-argument', 'El número de INPREABOGADO no es válido.');
    if (!telefono) throw err('invalid-argument', 'El teléfono no es válido. Ejemplo: 0414-1234567.');
    const miembros = (await val('di/miembros/' + iv.did)) || {};
    if (Object.values(miembros).filter(m => m && m.activo !== false).length >= plan.abogados)
      throw err('resource-exhausted', 'El despacho no tiene cupo para más abogados. Avise al director.');
    const tomados = [];
    for (const [tipo, v, msg] of [['inpre', inpre, 'Ese número de INPREABOGADO ya está registrado con otra cuenta de Google.'], ['cedula', cedula, 'Esa cédula ya está registrada con otra cuenta de Google.']]) {
      if (await reservar(tipo, v, g.uid)) { tomados.push([tipo, v]); continue; }
      await Promise.all(tomados.map(([t, x]) => liberar(t, x, g.uid)));
      await db.ref('di/alertas').push({ tipo: 'duplicado-' + tipo + '-invitacion', valor: v, email: g.email, uid: g.uid, did: iv.did, ts: ahora });
      throw err('already-exists', msg);
    }
    await db.ref().update({
      ['di/miembros/' + iv.did + '/' + g.uid]: { rol: 'abogado', nombre, email: g.email, inpre, cedula, telefono, desde: ahora, activo: true },
      ['di/usuarios/' + g.uid + '/despachos/' + iv.did]: { rol: 'abogado' },
      ['di/invitaciones/' + codigo + '/usado']: true, ['di/invitaciones/' + codigo + '/usadoPor']: g.uid, ['di/invitaciones/' + codigo + '/usadoTs']: ahora,
      ['di/invPorDespacho/' + iv.did + '/' + codigo]: null
    });
    await reflejarEquipo(iv.did);
    await avisar(iv.did, nombre + ' aceptó la invitación y ya forma parte de su equipo.');
    return { ok: true, tipo: 'abogado', did: iv.did };
  }

  // Cliente o familiar: queda vinculado a ESE caso de ESE despacho
  const c = await val('di/casos/' + iv.did + '/' + iv.caso);
  if (!c) throw err('not-found', 'El caso ya no existe.');
  if (c.accesos && c.accesos[g.uid]) throw err('already-exists', 'Usted ya tiene acceso a este caso.');
  if (Object.keys(c.accesos || {}).length >= MAX_ACCESOS) throw err('resource-exhausted', 'Este caso ya tiene el máximo de personas con acceso.');
  if (nombre.length < 3) throw err('invalid-argument', 'Escriba su nombre.');
  await db.ref().update({
    ['di/casos/' + iv.did + '/' + iv.caso + '/accesos/' + g.uid]: { nombre, email: g.email, relacion: iv.relacion, parentesco: iv.parentesco || '', telefono: limpiar(data.telefono, 20), desde: ahora },
    ['di/usuarios/' + g.uid + '/accesos/' + iv.did + '/' + iv.caso]: { relacion: iv.relacion },
    ['di/invitaciones/' + codigo + '/usado']: true, ['di/invitaciones/' + codigo + '/usadoPor']: g.uid, ['di/invitaciones/' + codigo + '/usadoTs']: ahora,
    ['di/invPorCaso/' + iv.did + '/' + iv.caso + '/' + codigo]: null
  });
  const txt = nombre + ' (' + g.email + ') se vinculó al caso "' + c.titulo + '" como ' + (iv.relacion === 'familiar' ? 'familiar o apoyo' : 'cliente') + '. Si no lo reconoce, quítele el acceso.';
  await avisar(iv.creadoPor, txt);
  if (iv.creadoPor !== iv.did) await avisar(iv.did, txt);
  return { ok: true, tipo: 'cliente', did: iv.did, caso: iv.caso };
});

// ---------- Quitar personas ----------
exports.diQuitarMiembro = F.https.onCall(async (data, context) => {
  data = data || {};
  const ctx = await ctxEquipo(context, data.did, true);
  const uid = String(data.uid || '');
  if (!idSeguro(uid) || uid === ctx.uid) throw err('invalid-argument', 'No puede quitarse a sí mismo.');
  const m = await val('di/miembros/' + ctx.did + '/' + uid);
  if (!m) throw err('not-found', 'Esa persona no está en el equipo.');
  await db.ref().update({ ['di/miembros/' + ctx.did + '/' + uid + '/activo']: false, ['di/miembros/' + ctx.did + '/' + uid + '/hasta']: Date.now(),
    ['di/usuarios/' + uid + '/despachos/' + ctx.did]: null });
  await reflejarEquipo(ctx.did);
  await avisar(uid, 'Ya no forma parte del despacho ' + ((ctx.d.despacho && ctx.d.despacho.nombre) || '') + '.');
  return vistaEquipo(ctx);
});

exports.diQuitarAcceso = F.https.onCall(async (data, context) => {
  data = data || {};
  const ctx = await ctxEquipo(context, data.did);
  const c = await cargarCaso(ctx, data.caso);
  const uid = String(data.uid || '');
  if (!idSeguro(uid) || !c.accesos || !c.accesos[uid]) throw err('not-found', 'Esa persona no tiene acceso a este caso.');
  await db.ref().update({ ['di/casos/' + ctx.did + '/' + data.caso + '/accesos/' + uid]: null, ['di/usuarios/' + uid + '/accesos/' + ctx.did + '/' + data.caso]: null });
  return { ok: true };
});

// ---------- Lo que ve el cliente o su familiar ----------
exports.diClienteCasos = F.https.onCall(async (data, context) => {
  const g = cuentaGoogle(context);
  const acc = (await val('di/usuarios/' + g.uid + '/accesos')) || {};
  const ahora = Date.now(), out = [];
  for (const did of Object.keys(acc)) {
    const d = await val('di/despachos/' + did);
    for (const caso of Object.keys(acc[did] || {})) {
      const c = d && await val('di/casos/' + did + '/' + caso);
      if (!c || !c.accesos || !c.accesos[g.uid]) { await db.ref('di/usuarios/' + g.uid + '/accesos/' + did + '/' + caso).set(null); continue; }
      const plan = resumenPlan(d.plan, ahora);
      const base = { did, caso, despacho: (d.despacho && d.despacho.nombre) || '', telefono: d.titular.telefono, relacion: c.accesos[g.uid].relacion, titulo: c.titulo };
      if (!plan.portalClientes) { out.push(Object.assign(base, { suspendido: true })); continue; }
      out.push(Object.assign(base, {
        materia: c.materia || '', numero: c.numero || '', tribunal: c.tribunal || '', fase: c.fase || '', estado: c.estado || 'activo',
        clientes: nombresDe(c.clientes), abogados: nombresDe(c.abogados),
        notas: objLista(c.notas).filter(n => n.visible).map(n => ({ fecha: n.fecha, texto: n.texto, autor: n.autor, ts: n.ts })).sort((a, b) => b.ts - a.ts),
        actualizado: c.actualizado || 0
      }));
    }
  }
  return { casos: out.sort((a, b) => (b.actualizado || 0) - (a.actualizado || 0)) };
});

// =====================================================================
// PORTAL COMPLETO POR DESPACHO (despacho-app.html)
// Cada despacho trabaja en su propia copia de datos: di/t/{did}/...
// (misma estructura del portal de Consultora Iuris: portal_independiente, config_iuris, ...)
// =====================================================================
const casoCuenta = (id, v) => !!v && id !== 'admin' && v.rol !== 'abogado' && v.rol !== 'admin' && v.condicion !== 'archivado';

// Cuenta los casos activos del portal de un despacho (se usa una vez; luego el contador se lleva solo)
async function recontarPortal(did) {
  const lista = (await val('di/t/' + did + '/portal_independiente')) || {};
  const n = Object.keys(lista).filter(k => casoCuenta(k, lista[k])).length;
  await db.ref('di/despachos/' + did + '/uso/casosPortal').set(n);
  return n;
}

// Credenciales para Storage: { di: { <did>: 'director' | 'abogado' } }
async function ponerCredenciales(uid, actuales) {
  const idx = (await val('di/usuarios/' + uid + '/despachos')) || {};
  const di = {};
  for (const did of Object.keys(idx)) {
    const m = await val('di/miembros/' + did + '/' + uid);
    if (m && m.activo !== false) di[did] = m.rol;
  }
  const antes = JSON.stringify((actuales && actuales.di) || {}), ahora = JSON.stringify(di);
  if (antes === ahora) return false;
  const u = await admin.auth().getUser(uid);
  await admin.auth().setCustomUserClaims(uid, Object.assign({}, u.customClaims || {}, { di }));
  return true;
}

// Copia el equipo del despacho dentro de su portal, para que el director pueda asignar casos
async function reflejarEquipo(did) {
  const miembros = (await val('di/miembros/' + did)) || {};
  const up = {};
  for (const [uid, m] of Object.entries(miembros)) {
    if (!m || m.rol === 'director') continue;
    const base = 'di/t/' + did + '/';
    if (m.activo === false) {
      up[base + 'config_iuris/abogados/' + uid] = null;
      up[base + 'portal_independiente/' + uid + '/condicion'] = 'archivado';
    } else {
      up[base + 'config_iuris/abogados/' + uid] = { nombre: m.nombre, telefono: m.telefono || '', usuarioPortal: uid };
      up[base + 'portal_independiente/' + uid + '/usuario'] = uid;
      up[base + 'portal_independiente/' + uid + '/rol'] = 'abogado';
      up[base + 'portal_independiente/' + uid + '/nombreCliente'] = m.nombre;
      up[base + 'portal_independiente/' + uid + '/telAbogado'] = m.telefono || '';
      up[base + 'portal_independiente/' + uid + '/condicion'] = 'activo';
    }
  }
  if (Object.keys(up).length) await db.ref().update(up);
}

// Abre la sesión del portal de un despacho: verifica la membresía y devuelve plan y límites
exports.diSesion = F.https.onCall(async (data, context) => {
  data = data || {};
  let did = String(data.did || '');
  const g = cuentaGoogle(context);
  if (!idSeguro(did)) did = g.uid;
  const ctx = await ctxEquipo(context, did);
  const limite = ctx.plan.casos;
  let uso = (await val('di/despachos/' + did + '/uso/casosPortal'));
  if (ctx.rol === 'director') {
    if (uso == null) uso = await recontarPortal(did);
    await db.ref('di/despachos/' + did + '/limites').set({ casos: limite == null ? null : limite });
    await reflejarEquipo(did);
  }
  const claimsCambiados = await ponerCredenciales(g.uid, context.auth.token);
  const t = ctx.d.titular || {};
  return {
    did, rol: ctx.rol, miNombre: ctx.m.nombre,
    nombre: (ctx.d.despacho && ctx.d.despacho.nombre) || t.nombre,
    titular: { nombre: t.nombre, telefono: t.telefono || '', inpre: t.inpre || '' },
    plan: { tipo: ctx.plan.tipo, nombre: ctx.plan.nombre, casos: limite, mb: ctx.plan.mb, abogados: ctx.plan.abogados,
      portalClientes: ctx.plan.portalClientes, diasRestantes: ctx.plan.diasRestantes, vence: ctx.plan.vence },
    uso: uso || 0, sobreLimite: limite != null && (uso || 0) > limite, puedeCrear: limite == null || (uso || 0) < limite,
    claimsCambiados
  };
});

// Lleva la cuenta de casos activos de cada despacho (crear, archivar, reactivar o borrar)
exports.diContarCasos = F.database.ref('/di/t/{did}/portal_independiente/{caso}').onWrite(async (cambio, ctx) => {
  const { did, caso } = ctx.params;
  const antes = casoCuenta(caso, cambio.before.val()), despues = casoCuenta(caso, cambio.after.val());
  if (antes === despues) return null;
  const ref = db.ref('di/despachos/' + did + '/uso/casosPortal');
  if ((await ref.once('value')).val() == null) return recontarPortal(did);
  return ref.transaction(n => Math.max(0, (n || 0) + (despues ? 1 : -1)));
});
