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
  gratis:      { nombre: 'Gratis',      precio: 0,  casos: 3,    mb: 100,   abogados: 1, portalClientes: false, push: false, logoPdf: false },
  prueba:      { nombre: 'Prueba gratis (30 días)', precio: 0, casos: null, mb: 5120, abogados: 20, portalClientes: true, push: true, logoPdf: true },
  esencial:    { nombre: 'Esencial',    precio: 5,  casos: 25,   mb: 2048,  abogados: 3, portalClientes: false, push: true, logoPdf: true },
  profesional: { nombre: 'Profesional', precio: 10, casos: null, mb: 5120,  abogados: 6, portalClientes: true,  push: true, logoPdf: true },
  despacho:    { nombre: 'Despacho',    precio: 20, casos: null, mb: 15360, abogados: 20, portalClientes: true,  push: true, logoPdf: true }
};
const DIAS_PRUEBA = 30;

// Plan que rige HOY según la hora del servidor (el reloj del teléfono no cuenta)
function planVigente(plan, ahora) {
  plan = plan || {};
  // Activación provisional vencida sin confirmar: vale lo que tenía confirmado antes
  if (plan.provisional && (plan.vence || 0) <= ahora) return planVigente({ tipo: plan.tipoConfirmado, vence: plan.venceConfirmado, pruebaVence: plan.pruebaVence }, ahora);
  if (plan.tipo && plan.tipo !== 'gratis' && plan.tipo !== 'prueba' && PLANES[plan.tipo] && (plan.vence || 0) > ahora) return plan.tipo;
  if (plan.pruebaVence && plan.pruebaVence > ahora) return 'prueba';
  return 'gratis';
}
function resumenPlan(plan, ahora) {
  const tipo = planVigente(plan, ahora), p = PLANES[tipo];
  const vence = tipo === 'prueba' ? plan.pruebaVence : (tipo === 'gratis' ? null : (plan.provisional && (plan.vence || 0) <= ahora ? plan.venceConfirmado : plan.vence));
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

// Casos activos: los del portal del despacho (despacho-app.html); si nunca lo abrió, el contador antiguo
const casosDe = d => { const u = (d && d.uso) || {}; return u.casosPortal != null ? (u.casosPortal || 0) : (u.casos || 0); };
// Datos que ve el propio abogado (nada interno de control)
function vistaDespacho(d, ahora) {
  return {
    registrado: true,
    titular: d.titular, despacho: d.despacho || {},
    plan: resumenPlan(d.plan, ahora),
    uso: { casos: casosDe(d), mb: Math.round(((d.uso && d.uso.bytes) || 0) / 1048576 * 10) / 10 },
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
    nombre + ' · INPRE ' + inpre + ' · ' + ciudad + ', ' + estado + (repetido ? ' ⚠️ mismo teléfono que otra cuenta' : ''), './despacho-admin.html', 'di-registro-' + g.uid);
  return Object.assign(vistaDespacho(d, ahora), { planes: PLANES, nuevo: true });
});

// ---------- Aviso push al administrador (sus teléfonos ya registrados en el portal) ----------
async function avisarAdmin(title, body, url, tag) {
  try {
    const tok = (await db.ref('config_iuris/pushAdmin').once('value')).val() || {};
    const tokens = Object.values(tok).map(v => v && v.token).filter(Boolean);
    if (!tokens.length) return;
    await admin.messaging().sendEachForMulticast({
      tokens, data: { title: String(title).slice(0, 80), body: String(body).slice(0, 240), url: url || './portal-cliente.html', tag: tag || 'di-registro' },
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

// ---------- Uso de la app (para el panel de administración: solo fechas y si la instaló, nada del contenido) ----------
function marcarUso(did, quien, instalada) {
  if (!idSeguro(did)) return;
  const ahora = Date.now(), dia = new Date(ahora - 4 * 3600000).toISOString().slice(0, 10);
  const up = { ['di/actividad/' + did + '/ultimo']: ahora, ['di/actividad/' + did + '/dias/' + dia]: true, ['di/actividad/' + did + '/ultimoPor']: quien };
  if (instalada === true) up['di/actividad/' + did + '/instalada'] = true;
  db.ref().update(up).catch(() => { });
}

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
  else { db.ref('di/despachos/' + g.uid + '/ultimoIngreso').set(ahora).catch(() => { }); marcarUso(g.uid, 'director', (data || {}).instalada); }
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
    throw err('resource-exhausted', 'Su plan (' + ctx.plan.nombre + ') permite ' + ctx.plan.abogados + (ctx.plan.abogados === 1 ? ' abogado' : ' abogados') + ' en total, contándolo a usted.' + ({ gratis: ' Con el plan Esencial puede tener hasta 3, con el Profesional hasta 6 y con el Despacho hasta 20.', esencial: ' Con el plan Profesional puede tener hasta 6 y con el Despacho hasta 20.', profesional: ' Con el plan Despacho puede tener hasta 20.' }[ctx.plan.tipo] || ''));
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
    ['di/invPorCaso/' + iv.did + '/' + (iv.caso || '_') + '/' + codigo]: null,
    ['di/invPortal/' + iv.did + '/' + (iv.caso || '_') + '/' + codigo]: null });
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
  else if (iv.tipo === 'portal') { const c = await val('di/t/' + iv.did + '/portal_independiente/' + iv.caso); r.caso = (c && c.nombreCliente) || ''; }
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

  if (iv.tipo === 'portal') return aceptarPortal(g, iv, codigo, data);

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
const casoCuenta = (id, v) => !!v && id !== 'admin' && !v.ejemplo && v.rol !== 'abogado' && v.rol !== 'admin' && v.condicion !== 'archivado';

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
// ---------- Caso de ejemplo (datos ficticios) para que el despacho nuevo vea la app llena ----------
const ID_EJEMPLO = 'EJEMPLO', CLAVE_EJEMPLO = 'EJEMPLO';
async function crearEjemplo(did, d, crear) {
  const up = { ['di/despachos/' + did + '/ejemploCreado']: Date.now() };
  if (crear && !(await val(T(did, 'portal_independiente/' + ID_EJEMPLO)))) {
    const f = n => fechaCaracasL(n), resp = (d.titular && d.titular.nombre) || 'Director';
    up[T(did, 'portal_independiente/' + ID_EJEMPLO)] = {
      ejemplo: true, usuario: ID_EJEMPLO, rol: 'cliente', condicion: 'activo',
      nombreCliente: 'Carlos Mendoza (caso de ejemplo)', cedulaCliente: 'EJEMPLO', telCliente: '0414-0000000', dirCliente: 'Dirección ficticia',
      famNombre: 'María Mendoza (madre)', famTel: '0424-0000000', fechaRecepcion: f(-60), abogadoAsignado: resp,
      expedientes: [
        { materia: 'Penal', numExpediente: 'EJ-2026-0001', tipoTribunal: 'Tribunal 3° de Juicio', circuito: 'Circuito Judicial Penal (ejemplo)', delito: 'Robo agravado',
          fase: 'Juicio', enLibertad: 'no', centroReclusion: 'Centro de reclusión (ejemplo)', fechasDetencion: [{ inicio: f(-700), fin: '' }], fJuicio: f(7),
          pruebasJuicio: [
            { organo: 'Acta de aprehensión', tipo: 'Documental', estatus: 'Incorporada', fecha: f(-20), cuadro: '', pdfUrl: '' },
            { organo: 'Testigo José Ramírez', tipo: 'Testimonial', estatus: 'Evacuada', fecha: f(-10), cuadro: 'Declaró que no vio al acusado en el lugar.', pdfUrl: '' },
            { organo: 'Experticia de reconocimiento', tipo: 'Experticia', estatus: 'Por incorporar', fecha: '', cuadro: '', pdfUrl: '' }] },
        { materia: 'Civil', numExpediente: 'EJ-2026-0002', tipoJuicio: 'Ordinario', tipoTribunal: 'Juzgado 2° de Primera Instancia Civil (ejemplo)', rolCliente: 'Demandante',
          demandante: 'Carlos Mendoza', demandado: 'Inversiones Ejemplo C.A.', objeto: 'Cobro de bolívares', cuantia: 5000, cuantiaMoneda: 'USD', faseCivil: 'Lapso probatorio', fDemanda: f(-120), fAdmision: f(-110) }],
      extras: {
        audiencias: [{ id: 'ej-a1', tipo: 'Juicio oral', fecha: f(7), hora: '09:00', avisar: 'Sin aviso', lugar: 'Tribunal 3° de Juicio', responsable: resp, respUsuario: 'admin', modalidad: 'Presencial', estado: 'Pendiente' }],
        actividades: [{ id: 'ej-t1', titulo: 'Retirar copias certificadas', lugar: 'Archivo del circuito', responsable: resp, respUsuario: 'admin', fecha: f(2), hora: '', avisar: 'Sin aviso', prioridad: 'Alta', estado: 'Pendiente', creada: f(0) }]
      }
    };
    up[T(did, 'seguimiento_casos/' + CLAVE_EJEMPLO + '/notas_historial')] = {
      ej1: { texto: 'Se consignó escrito de promoción de pruebas. (Nota de ejemplo: así ve el cliente el avance de su caso.)', fecha: f(-15).split('-').reverse().join('/') + ', 10:00 a. m.', abogado: resp },
      ej2: { texto: 'El testigo José Ramírez fue evacuado. Próxima audiencia de juicio en una semana.', fecha: f(-10).split('-').reverse().join('/') + ', 03:30 p. m.', abogado: resp } };
  }
  await db.ref().update(up);
}

// Primeros pasos del director: qué ya hizo (solo sí/no)
exports.diPasos = F.https.onCall(async (data, context) => {
  const ctx = await ctxEquipo(context, String((data || {}).did || ''), true), did = ctx.did;
  const [casos, notas, accesos, tokens, mbr] = await Promise.all([val(T(did, 'portal_independiente')), val(T(did, 'seguimiento_casos')),
    val('di/accesos/' + did), val('di/tokens/' + did), val(T(did, 'config_iuris/membrete'))]);
  let caso = false, agenda = false;
  Object.entries(casos || {}).forEach(([id, c]) => {
    if (!c || typeof c !== 'object' || c.ejemplo) return;
    const ex = c.extras || {};
    if (casoCuenta(id, c)) caso = true;
    if (arrL(ex.audiencias).some(Boolean) || arrL(ex.actividades).some(Boolean)) agenda = true;
  });
  return {
    ejemplo: !!(casos && casos[ID_EJEMPLO]), caso, agenda,
    nota: Object.entries(notas || {}).some(([k, n]) => k !== CLAVE_EJEMPLO && n && n.notas_historial),
    acceso: !!accesos && Object.keys(accesos).length > 0,
    avisos: !!tokens && Object.keys(tokens).length > 0,
    membrete: !!(mbr && (mbr.logo || (mbr.nombre && mbr.nombre !== 'Consultora Iuris'))),
    portalClientes: !!ctx.plan.portalClientes, push: !!ctx.plan.push
  };
});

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
    if (!ctx.d.ejemploCreado) await crearEjemplo(did, ctx.d, !uso);
    if ((await val('di/despachos/' + did + '/uso/bytes')) == null) await recontarBytes(did);
    await db.ref('di/despachos/' + did + '/limites').set({ casos: limite == null ? null : limite });
    await reflejarEquipo(did);
  }
  const claimsCambiados = await ponerCredenciales(g.uid, context.auth.token);
  const t = ctx.d.titular || {};
  if (ctx.rol === 'director') db.ref('di/despachos/' + did + '/ultimoIngreso').set(Date.now()).catch(() => { });
  marcarUso(did, ctx.rol, data.instalada);
  return {
    did, rol: ctx.rol, miNombre: ctx.m.nombre,
    nombre: (ctx.d.despacho && ctx.d.despacho.nombre) || t.nombre,
    titular: { nombre: t.nombre, telefono: t.telefono || '', inpre: t.inpre || '' },
    plan: { tipo: ctx.plan.tipo, nombre: ctx.plan.nombre, casos: limite, mb: ctx.plan.mb, abogados: ctx.plan.abogados, push: !!ctx.plan.push,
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
  if (!(await val('di/despachos/' + did + '/creado'))) return null;   // despacho borrado o inexistente: no se crea nada
  const ref = db.ref('di/despachos/' + did + '/uso/casosPortal');
  if ((await ref.once('value')).val() == null) return recontarPortal(did);
  return ref.transaction(n => Math.max(0, (n || 0) + (despues ? 1 : -1)));
});

// =====================================================================
// ETAPA 2: ABOGADOS DEL EQUIPO DENTRO DEL PORTAL DEL DESPACHO
// Copia de casosAbogado, guardarCasoAbogado, avisoAbogado, agendaEquipo y actualizarAgenda
// del portal original, pero dentro de di/t/{did}/. El abogado se identifica con su uid
// (así lo copia reflejarEquipo en el portal del despacho). El director es "admin".
// =====================================================================
const T = (did, p) => 'di/t/' + did + '/' + p;
const arrL = v => (v && typeof v === 'object') ? (Array.isArray(v) ? v : Object.values(v)) : [];
const normTxtL = s => String(s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').trim();
const kfbL = s => String(s == null ? '' : s).replace(/[.#$\[\]\/]/g, '_');
const txtL = (v, n) => String(v == null ? '' : v).slice(0, n || 500);
const fmtFechaL = iso => /^\d{4}-\d{2}-\d{2}$/.test(iso || '') ? iso.split('-').reverse().join('/') : '';
const fechaCaracasL = d => new Date(Date.now() + d * DIA - 4 * 3600000).toISOString().slice(0, 10);
const claveNotasL = c => kfbL(String(c.cedulaCliente || '').trim() || String(c.nombreCliente || '').trim());
const casoValido = id => !!id && !/[.#$\[\]\/]/.test(id) && id.length <= 120;

function esAbogadoDelCasoL(c, usuario, nombre) {
  if (!c || !usuario) return false;
  if (c.abogados && c.abogados[usuario]) return true;
  if (c.abogadoUsuario && c.abogadoUsuario === usuario) return true;
  return !!nombre && normTxtL(c.abogadoAsignado) === normTxtL(nombre);
}

// Equipo con permiso: el plan debe incluir abogados (el plan Gratis es de un solo abogado)
async function equipoDI(context, did, soloAbogado) {
  const ctx = await ctxEquipo(context, String(did || ''));
  if (soloAbogado && ctx.rol !== 'abogado') throw err('permission-denied', 'Esta sección es para los abogados del equipo.');
  if (ctx.rol === 'abogado' && (ctx.plan.abogados || 1) <= 1)
    throw err('failed-precondition', 'El plan ' + ctx.plan.nombre + ' del despacho no incluye equipo de abogados. El director puede mejorar el plan para que usted siga trabajando aquí.');
  ctx.usuario = ctx.rol === 'director' ? 'admin' : ctx.uid;
  ctx.nombre = ctx.m.nombre || (ctx.rol === 'director' ? 'Director' : 'Abogado');
  return ctx;
}
// Con más casos activos que los del plan, el despacho queda solo para consulta (igual que en las reglas)
async function exigirCupo(ctx) {
  const lim = await val('di/despachos/' + ctx.did + '/limites/casos');
  const uso = await val('di/despachos/' + ctx.did + '/uso/casosPortal');
  if (lim != null && uso != null && uso > lim)
    throw err('failed-precondition', 'El despacho tiene ' + uso + ' casos activos y su plan permite ' + lim + '. Por ahora los casos quedan solo para consulta.');
}
async function casoDelAbogadoL(ctx, cliente) {
  if (!casoValido(cliente)) throw err('invalid-argument', 'Caso no válido.');
  const c = await val(T(ctx.did, 'portal_independiente/' + cliente));
  if (!c || cliente === 'admin' || c.rol === 'abogado' || c.rol === 'admin' || !esAbogadoDelCasoL(c, ctx.usuario, ctx.nombre))
    throw err('permission-denied', 'Ese caso no está asignado a usted.');
  return c;
}
// Lo que el abogado puede ver: sin honorarios del cliente ni pagos de los demás abogados
async function vistaCasoL(ctx, id, c) {
  const ex = c.extras || {};
  const notasObj = (await val(T(ctx.did, 'seguimiento_casos/' + claveNotasL(c) + '/notas_historial'))) || {};
  const notas = Object.keys(notasObj).map(k => Object.assign({ id: k }, notasObj[k])).slice(-60).reverse();
  const pago = await val(T(ctx.did, 'pagos_abogados/' + kfbL(id) + '/' + ctx.usuario));
  const equipo = Object.keys(c.abogados || {}).map(u => c.abogados[u]).filter(Boolean);
  return {
    nombreCliente: c.nombreCliente || id, cedulaCliente: c.cedulaCliente || '', telCliente: c.telCliente || '',
    famNombre: c.famNombre || '', famTel: c.famTel || '', condicion: c.condicion || 'activo',
    abogadoAsignado: c.abogadoAsignado || '', equipo,
    expedientes: arrL(c.expedientes),
    extras: { audiencias: arrL(ex.audiencias), actividades: arrL(ex.actividades), documentos: arrL(ex.documentos) },
    notas,
    pago: pago ? { acordado: +pago.acordado || 0, pagado: +pago.pagado || 0, moneda: pago.moneda || 'USD', nota: pago.nota || '' } : null
  };
}
async function equipoDespachoL(ctx) {
  const v = (await val(T(ctx.did, 'portal_independiente'))) || {};
  return [{ usuario: 'admin', nombre: 'Director (' + ((ctx.d.titular && ctx.d.titular.nombre) || 'despacho') + ')' }].concat(
    Object.keys(v).filter(k => v[k] && v[k].rol === 'abogado' && v[k].condicion !== 'archivado').map(k => ({ usuario: k, nombre: v[k].nombreCliente || k })));
}
const avisarDirector = (ctx, texto) => ctx.rol === 'director' ? null : Promise.all([
  avisar(ctx.did, '🧑‍⚖️ ' + ctx.nombre + ' ' + texto),
  pushDirector(ctx.did, '🧑‍⚖️ ' + ctx.nombre, texto, 'equipo-' + ctx.uid)
]).catch(e => console.error(e));

exports.diCasosAbogado = F.https.onCall(async (data, context) => {
  const ctx = await equipoDI(context, (data || {}).did, true);
  const cuentas = (await val(T(ctx.did, 'portal_independiente'))) || {};
  const casos = {};
  for (const [id, c] of Object.entries(cuentas)) {
    if (!c || typeof c !== 'object' || id === 'admin' || c.rol === 'abogado' || c.rol === 'admin') continue;
    if (c.condicion === 'prospecto' || c.condicion === 'archivado') continue;
    if (esAbogadoDelCasoL(c, ctx.usuario, ctx.nombre)) casos[id] = await vistaCasoL(ctx, id, c);
  }
  return { casos, equipo: await equipoDespachoL(ctx), yo: { usuario: ctx.usuario, nombre: ctx.nombre } };
});

const CAMPOS_EXP_L = ['fase', 'faseCivil', 'numExpediente', 'tipoTribunal', 'circuito', 'juez', 'numFiscalia', 'nombreFiscal', 'delito',
  'centroReclusion', 'numCarcelario', 'fPresentacion', 'fPreliminar', 'fJuicio', 'resultado', 'tipoJuicio', 'demandante', 'demandado',
  'abogadoContrario', 'domicilioContrario', 'cuantia', 'objeto', 'fDemanda', 'fAdmision', 'fCitacion', 'fContestacion', 'fSentencia', 'fUltimaActuacion'];
const CAMPOS_ITEM_L = {
  audiencias: ['id', 'tipo', 'fecha', 'hora', 'avisar', 'lugar', 'responsable', 'respUsuario', 'modalidad', 'espera', 'estado'],
  actividades: ['id', 'titulo', 'lugar', 'responsable', 'respUsuario', 'fecha', 'hora', 'avisar', 'prioridad', 'nota', 'estado', 'creada', 'cumplidaEl']
};
const TIPOS_PRUEBA_L = ['Testimonial', 'Testimonial experto', 'Documental', 'Experticia', 'Inspección judicial', 'Posiciones juradas', 'Informes de terceros'];
const ESTATUS_PRUEBA_L = ['Por evacuar', 'Por incorporar', 'Por promover', 'Promovida', 'Admitida', 'Evacuada', 'Incorporada', 'Desistida'];
// Solo se aceptan enlaces a archivos de la carpeta de ESTE despacho
function urlDelDespacho(url, did) {
  const carpeta = '/o/di%2F' + did + '%2F';
  if (/^https:\/\/firebasestorage\.googleapis\.com\/v0\/b\/[^/]+\/o\//.test(url) && url.includes(carpeta)) return true;
  return !!process.env.FUNCTIONS_EMULATOR && /^http:\/\/(localhost|127\.0\.0\.1):9199\/v0\/b\/[^/]+\/o\//.test(url) && url.includes(carpeta);
}

exports.diGuardarCasoAbogado = F.https.onCall(async (data, context) => {
  data = data || {};
  const ctx = await equipoDI(context, data.did, true);
  await exigirCupo(ctx);
  const cliente = String(data.cliente || ''), op = String(data.op || '');
  const c = await casoDelAbogadoL(ctx, cliente);
  const base = T(ctx.did, 'portal_independiente/' + cliente);
  let aviso = '';

  if (op === 'expediente') {
    const i = +data.idx, exps = c.expedientes, lista = arrL(exps);
    if (!(i >= 0) || !lista[i]) throw err('not-found', 'No se encontró el expediente.');
    const ruta = base + '/expedientes/' + (Array.isArray(exps) ? i : Object.keys(exps)[i]);
    const up = {};
    CAMPOS_EXP_L.forEach(k => { if (data.campos && data.campos[k] !== undefined) up[k] = k === 'cuantia' ? (parseFloat(data.campos[k]) || 0) : txtL(data.campos[k], 2000); });
    await db.ref(ruta).update(up);
    aviso = 'actualizó el expediente ' + (lista[i].numExpediente || (i + 1));
  } else if (op === 'item') {
    const sec = String(data.seccion || '');
    if (!CAMPOS_ITEM_L[sec]) throw err('invalid-argument', 'Sección no válida.');
    const it = {}; CAMPOS_ITEM_L[sec].forEach(k => { if (data.item && data.item[k] != null) it[k] = txtL(data.item[k], 1000); });
    if (!it.id) it.id = 'i' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
    if (!it.respUsuario) it.respUsuario = ctx.usuario;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(it.fecha || '')) { if (sec === 'audiencias') throw err('invalid-argument', 'Falta la fecha de la audiencia.'); it.fecha = ''; }
    let nueva = false;
    await db.ref(base + '/extras/' + sec).transaction(cur => {
      const l = arrL(cur).slice(), j = l.findIndex(x => x && x.id === it.id);
      nueva = j < 0;
      if (j >= 0) l[j] = Object.assign({}, l[j], it, { ultimoCambio: { por: ctx.usuario, cuando: Date.now() } });
      else l.push(Object.assign(it, { creadaPor: ctx.usuario }));
      return l;
    });
    aviso = (nueva ? 'agregó ' : 'actualizó ') + (sec === 'audiencias' ? 'la audiencia ' + (it.tipo || '') + ' del ' + fmtFechaL(it.fecha) : 'la actividad ' + (it.titulo || ''));
  } else if (op === 'prueba') {
    // Pruebas del expediente (testimoniales, documentales…): agregar, editar, cambiar estatus o quitar
    const i = +data.idx, exps = c.expedientes, lista = arrL(exps);
    if (!(i >= 0) || !lista[i]) throw err('not-found', 'No se encontró el expediente.');
    const ruta = base + '/expedientes/' + (Array.isArray(exps) ? i : Object.keys(exps)[i]) + '/pruebasJuicio';
    const pi = Number.isInteger(data.pi) ? data.pi : -1, borrar = data.borrar === true;
    let p = null;
    if (!borrar) {
      const d = data.prueba || {};
      p = {
        organo: txtL(d.organo, 160).trim(),
        tipo: TIPOS_PRUEBA_L.includes(d.tipo) ? d.tipo : 'Documental',
        estatus: ESTATUS_PRUEBA_L.includes(d.estatus) ? d.estatus : 'Por evacuar',
        fecha: /^\d{4}-\d{2}-\d{2}$/.test(d.fecha || '') ? d.fecha : '',
        cuadro: txtL(d.cuadro, 3000).trim()
      };
      if (!p.organo) throw err('invalid-argument', 'Escriba el nombre o la descripción de la prueba.');
      if (d.pdfUrl) { if (!urlDelDespacho(String(d.pdfUrl), ctx.did)) throw err('invalid-argument', 'Archivo no válido.'); p.pdfUrl = String(d.pdfUrl); }
    } else if (!(pi >= 0)) throw err('invalid-argument', 'Prueba no válida.');
    let nombre = p ? p.organo : '';
    await db.ref(ruta).transaction(cur => {
      const l = arrL(cur).slice();
      if (borrar) { if (l[pi]) { nombre = l[pi].organo || ''; l.splice(pi, 1); } }
      else if (pi >= 0 && l[pi]) l[pi] = Object.assign({}, l[pi], p, { ultimoCambio: { por: ctx.usuario, cuando: Date.now() } });
      else l.push(Object.assign({ pdfUrl: '' }, p, { creadaPor: ctx.usuario }));
      return l.length ? l : null;
    });
    aviso = borrar ? 'quitó la prueba “' + nombre + '”' : (pi >= 0 ? 'actualizó la prueba “' + nombre + '” (' + p.estatus + ')' : 'registró la prueba “' + nombre + '”');
  } else if (op === 'nota') {
    const texto = txtL(data.texto, 4000).trim();
    if (!texto) throw err('invalid-argument', 'Escriba la nota.');
    const ahora = new Date(Date.now() - 4 * 3600000);
    const fecha = ahora.toISOString().slice(0, 10).split('-').reverse().join('/') + ', ' + ahora.toISOString().slice(11, 16);
    await db.ref(T(ctx.did, 'seguimiento_casos/' + claveNotasL(c) + '/notas_historial')).push({ texto, fecha, abogado: ctx.nombre, porUsuario: ctx.usuario, ts: Date.now() });
    aviso = 'agregó una nota de seguimiento';
  } else if (op === 'documento') {
    const d = data.doc || {}, url = String(d.url || '');
    if (!urlDelDespacho(url, ctx.did)) throw err('invalid-argument', 'Archivo no válido.');
    const doc = { titulo: txtL(d.titulo, 150) || 'Documento', tipo: txtL(d.tipo, 30) || 'Otro', fecha: /^\d{4}-\d{2}-\d{2}$/.test(d.fecha || '') ? d.fecha : fechaCaracasL(0), url, subidoPor: ctx.nombre, visible: d.visible !== false };
    await db.ref(base + '/extras/documentos').transaction(cur => arrL(cur).concat([doc]));
    aviso = 'subió el documento “' + doc.titulo + '”';
  } else throw err('invalid-argument', 'Operación no válida.');

  await avisarDirector(ctx, aviso + ' · ' + (c.nombreCliente || cliente));
  const fresco = (await val(base)) || {};
  return { caso: await vistaCasoL(ctx, cliente, fresco) };
});

// Aviso del abogado al cliente: queda en la bandeja del caso (el cliente lo verá al entrar con su Gmail)
exports.diAvisoAbogado = F.https.onCall(async (data, context) => {
  data = data || {};
  const ctx = await equipoDI(context, data.did, true);
  const cliente = String(data.cliente || '');
  const c = await casoDelAbogadoL(ctx, cliente);
  const titulo = txtL(data.titulo, 60).trim() || 'Aviso de su abogado', texto = txtL(data.texto, 180).trim();
  if (!texto) throw err('invalid-argument', 'Escriba el mensaje.');
  const r = await avisarCaso(ctx.did, cliente, { title: titulo, body: texto, tag: 'abog-' + Date.now() }, ctx.plan);
  await db.ref(T(ctx.did, 'push_log/' + cliente)).push({ cuando: Date.now(), titulo, texto, enviados: r.enviados, por: ctx.usuario });
  await avisarDirector(ctx, 'envió un aviso a ' + (c.nombreCliente || cliente) + ': ' + titulo + ' — ' + texto);
  return { enviados: r.enviados, bandeja: true };
});

exports.diAgendaEquipo = F.https.onCall(async (data, context) => {
  const ctx = await equipoDI(context, (data || {}).did);
  const cuentas = (await val(T(ctx.did, 'portal_independiente'))) || {};
  const esAb = ctx.rol === 'abogado', yo = ctx.usuario;
  const deMi = x => x && x.respUsuario === yo;
  const out = {};
  for (const [id, c] of Object.entries(cuentas)) {
    if (!c || typeof c !== 'object') continue;
    const general = id === 'admin';
    if (!general && (c.rol === 'abogado' || c.rol === 'admin' || c.condicion === 'prospecto' || c.condicion === 'archivado')) continue;
    const ex = c.extras || {};
    if (esAb) {
      if (general) {
        const mias = arrL(ex.actividades).filter(deMi);
        if (mias.length) out[id] = { nombreCliente: 'admin', condicion: 'activo', expedientes: [], extras: { audiencias: [], actividades: mias } };
        continue;
      }
      if (!esAbogadoDelCasoL(c, yo, ctx.nombre) && !arrL(ex.audiencias).some(deMi) && !arrL(ex.actividades).some(deMi)) continue;
    }
    out[id] = {
      nombreCliente: c.nombreCliente || id, condicion: c.condicion || 'activo',
      expedientes: general ? [] : arrL(c.expedientes).map(e => e ? { numExpediente: e.numExpediente || '', tipoTribunal: e.tipoTribunal || '', materia: e.materia || '' } : null),
      extras: { audiencias: general ? [] : arrL(ex.audiencias), actividades: arrL(ex.actividades) }
    };
  }
  return { cuentas: out };
});

const ACCIONES_L = { audiencias: ['realizada', 'diferida', 'mover'], actividades: ['cumplida', 'reabrir', 'mover'] };
exports.diActualizarAgenda = F.https.onCall(async (data, context) => {
  data = data || {};
  const ctx = await equipoDI(context, data.did), esDir = ctx.rol === 'director';
  await exigirCupo(ctx);
  const cliente = String(data.cliente || ''), tipo = String(data.tipo || ''), itemId = String(data.itemId || ''), accion = String(data.accion || '');
  const fecha = String(data.fecha || ''), nota = txtL(data.nota, 200);
  if (!casoValido(cliente) || !itemId || !ACCIONES_L[tipo] || !ACCIONES_L[tipo].includes(accion)) throw err('invalid-argument', 'Solicitud no válida.');
  if (accion === 'mover' && !/^\d{4}-\d{2}-\d{2}$/.test(fecha)) throw err('invalid-argument', 'Fecha no válida.');
  let negado = false, hallada = null;
  const res = await db.ref(T(ctx.did, 'portal_independiente/' + cliente + '/extras/' + tipo)).transaction(cur => {
    negado = false; hallada = null;
    if (cur == null) return cur;   // primer intento sin datos en memoria: Firebase lo repite con el valor real
    const lista = arrL(cur).slice();
    const i = lista.findIndex(x => x && x.id === itemId);
    if (i < 0) return;
    const it = lista[i];
    if (!esDir && it.respUsuario !== ctx.usuario) { negado = true; return; }
    const cambios = { ultimoCambio: { por: ctx.usuario, cuando: Date.now(), accion, nota } };
    if (accion === 'realizada') cambios.estado = 'Realizada';
    if (accion === 'diferida') cambios.estado = 'Diferida';
    if (accion === 'cumplida') { cambios.estado = 'Cumplida'; cambios.cumplidaEl = fechaCaracasL(0); }
    if (accion === 'reabrir') { cambios.estado = 'Pendiente'; cambios.cumplidaEl = ''; }
    if (accion === 'mover') { cambios.fecha = fecha; if (tipo === 'audiencias') cambios.estado = 'Pendiente'; }
    lista[i] = Object.assign({}, it, cambios);
    hallada = it;
    return lista;
  });
  if (negado) throw err('permission-denied', 'Esta asignación es de otro abogado.');
  if (!res.committed || !hallada) throw err('not-found', 'No se encontró ese elemento; actualice la agenda.');
  if (!esDir) {
    const verbo = { realizada: 'marcó como REALIZADA', diferida: 'marcó como DIFERIDA', cumplida: 'marcó como CUMPLIDA', reabrir: 'reabrió', mover: 'reprogramó para el ' + fmtFechaL(fecha) }[accion];
    const titulo = tipo === 'audiencias' ? (hallada.tipo || 'Audiencia') : (hallada.titulo || 'Actividad');
    const cli = cliente === 'admin' ? 'General del despacho' : ((await val(T(ctx.did, 'portal_independiente/' + cliente + '/nombreCliente'))) || cliente);
    await avisarDirector(ctx, verbo + ': ' + titulo + ' · ' + cli + (nota ? ' — “' + nota + '”' : ''));
  }
  return { ok: true };
});

// =====================================================================
// ETAPA 3: CLIENTES Y FAMILIARES CON GMAIL EN EL PORTAL DEL DESPACHO
//   di/accesos/{did}/{caso}/{uid}         quién ve ese caso (cliente o familiar)
//   di/usuarios/{uid}/accesos/{did}/{caso} { relacion, portal: true }
//   di/accesoNotas/{did}/{clave}/{uid}    permiso para leer las notas del caso (clave = cédula o nombre)
//   di/invPortal/{did}/{caso}/{codigo}    invitaciones pendientes del caso
// =====================================================================
async function casoPortal(did, caso) {
  if (!casoValido(caso) || caso === 'admin') throw err('invalid-argument', 'Caso no válido.');
  const c = await val(T(did, 'portal_independiente/' + caso));
  if (!c || c.rol === 'abogado' || c.rol === 'admin') throw err('not-found', 'Ese caso no existe en su despacho.');
  return c;
}
async function vistaAccesos(ctx, caso) {
  const acc = (await val('di/accesos/' + ctx.did + '/' + caso)) || {};
  const pend = (await val('di/invPortal/' + ctx.did + '/' + caso)) || {};
  const invitaciones = [];
  for (const codigo of Object.keys(pend)) {
    const iv = await val('di/invitaciones/' + codigo);
    if (!iv || iv.usado || iv.vence < Date.now()) { await db.ref('di/invPortal/' + ctx.did + '/' + caso + '/' + codigo).set(null); continue; }
    invitaciones.push({ codigo, nombre: iv.nombre, relacion: iv.relacion, parentesco: iv.parentesco || '', vence: iv.vence });
  }
  return {
    accesos: Object.entries(acc).map(([uid, a]) => ({ uid, nombre: a.nombre, email: a.email, relacion: a.relacion, parentesco: a.parentesco || '', desde: a.desde })),
    invitaciones, max: MAX_ACCESOS, portalClientes: !!ctx.plan.portalClientes, planNombre: ctx.plan.nombre
  };
}
exports.diAccesosPortal = F.https.onCall(async (data, context) => {
  data = data || {};
  const ctx = await ctxEquipo(context, String(data.did || ''), true);
  await casoPortal(ctx.did, String(data.caso || ''));
  return vistaAccesos(ctx, String(data.caso));
});
exports.diInvitarPortal = F.https.onCall(async (data, context) => {
  data = data || {};
  const ctx = await ctxEquipo(context, String(data.did || ''), true);
  const caso = String(data.caso || '');
  const c = await casoPortal(ctx.did, caso);
  if (!ctx.plan.portalClientes) throw err('failed-precondition', 'El acceso en línea para clientes está en los planes Profesional y Despacho.');
  const nombre = limpiar(data.nombre, 80);
  if (nombre.length < 3) throw err('invalid-argument', 'Escriba el nombre de la persona.');
  const relacion = data.relacion === 'familiar' ? 'familiar' : 'cliente';
  const v = await vistaAccesos(ctx, caso);
  if (v.accesos.length + v.invitaciones.length >= MAX_ACCESOS) throw err('resource-exhausted', 'Máximo ' + MAX_ACCESOS + ' personas con acceso por caso.');
  const codigo = await crearInvitacion({ tipo: 'portal', did: ctx.did, caso, nombre, relacion, parentesco: limpiar(data.parentesco, 40), creadoPor: ctx.uid });
  await db.ref('di/invPortal/' + ctx.did + '/' + caso + '/' + codigo).set(true);
  return Object.assign(await vistaAccesos(ctx, caso), { codigo, nombre, relacion, cliente: c.nombreCliente || caso });
});
async function quitarAccesoPortal(did, caso, uid) {
  const a = await val('di/accesos/' + did + '/' + caso + '/' + uid);
  const up = { ['di/accesos/' + did + '/' + caso + '/' + uid]: null, ['di/usuarios/' + uid + '/accesos/' + did + '/' + caso]: null };
  if (a && a.clave) up['di/accesoNotas/' + did + '/' + a.clave + '/' + uid] = null;
  await db.ref().update(up);
}
exports.diQuitarAccesoPortal = F.https.onCall(async (data, context) => {
  data = data || {};
  const ctx = await ctxEquipo(context, String(data.did || ''), true);
  const caso = String(data.caso || ''), uid = String(data.uid || '');
  if (!casoValido(caso) || !idSeguro(uid)) throw err('invalid-argument', 'Datos no válidos.');
  if (!(await val('di/accesos/' + ctx.did + '/' + caso + '/' + uid))) throw err('not-found', 'Esa persona no tiene acceso a este caso.');
  await quitarAccesoPortal(ctx.did, caso, uid);
  return vistaAccesos(ctx, caso);
});

// Al aceptar la invitación: la persona queda vinculada a ESE caso del portal de ESE despacho
async function aceptarPortal(g, iv, codigo, data) {
  const c = await casoPortal(iv.did, iv.caso);
  const acc = (await val('di/accesos/' + iv.did + '/' + iv.caso)) || {};
  if (acc[g.uid]) throw err('already-exists', 'Usted ya tiene acceso a este caso.');
  if (Object.keys(acc).length >= MAX_ACCESOS) throw err('resource-exhausted', 'Este caso ya tiene el máximo de personas con acceso.');
  const nombre = limpiar(data.nombre || iv.nombre, 80);
  if (nombre.length < 3) throw err('invalid-argument', 'Escriba su nombre.');
  const ahora = Date.now(), clave = claveNotasL(c);
  await db.ref().update({
    ['di/accesos/' + iv.did + '/' + iv.caso + '/' + g.uid]: { nombre, email: g.email, relacion: iv.relacion, parentesco: iv.parentesco || '', telefono: limpiar(data.telefono, 20), desde: ahora, clave },
    ['di/usuarios/' + g.uid + '/accesos/' + iv.did + '/' + iv.caso]: { relacion: iv.relacion, portal: true },
    ['di/accesoNotas/' + iv.did + '/' + clave + '/' + g.uid]: true,
    ['di/invitaciones/' + codigo + '/usado']: true, ['di/invitaciones/' + codigo + '/usadoPor']: g.uid, ['di/invitaciones/' + codigo + '/usadoTs']: ahora,
    ['di/invPortal/' + iv.did + '/' + iv.caso + '/' + codigo]: null
  });
  await avisar(iv.did, nombre + ' (' + g.email + ') se vinculó al caso de ' + (c.nombreCliente || iv.caso) + ' como ' + (iv.relacion === 'familiar' ? 'familiar o apoyo' : 'cliente') + '. Si no lo reconoce, quítele el acceso.');
  await pushDirector(iv.did, '🔑 Acceso al expediente', nombre + ' se vinculó al caso de ' + (c.nombreCliente || iv.caso) + '.', 'acceso-' + iv.caso);
  return { ok: true, tipo: 'portal', did: iv.did, caso: iv.caso };
}

// Sesión del cliente o familiar dentro del portal del despacho
async function sesionCliente(g, did, caso) {
  if (!idSeguro(did) || !casoValido(caso)) throw err('invalid-argument', 'Enlace no válido.');
  const a = await val('di/accesos/' + did + '/' + caso + '/' + g.uid);
  if (!a) throw err('permission-denied', 'Su cuenta de Google no tiene acceso a este caso. Pídale a su abogado un enlace de invitación.');
  const d = await val('di/despachos/' + did);
  const c = d && await val(T(did, 'portal_independiente/' + caso));
  if (!c) { await quitarAccesoPortal(did, caso, g.uid); throw err('not-found', 'Este caso ya no está disponible en el despacho.'); }
  // Si cambió la cédula o el nombre del cliente, se mueve el permiso de las notas
  const clave = claveNotasL(c);
  if (a.clave !== clave) {
    const up = { ['di/accesos/' + did + '/' + caso + '/' + g.uid + '/clave']: clave, ['di/accesoNotas/' + did + '/' + clave + '/' + g.uid]: true };
    if (a.clave) up['di/accesoNotas/' + did + '/' + a.clave + '/' + g.uid] = null;
    await db.ref().update(up);
  }
  const plan = resumenPlan(d.plan, Date.now()), t = d.titular || {};
  return {
    did, rol: 'cliente', caso, relacion: a.relacion, miNombre: a.nombre,
    nombre: (d.despacho && d.despacho.nombre) || t.nombre,
    titular: { nombre: t.nombre, telefono: t.telefono || '', inpre: t.inpre || '' },
    plan: { tipo: plan.tipo, nombre: plan.nombre, portalClientes: plan.portalClientes, push: !!plan.push },
    suspendido: !plan.portalClientes, claimsCambiados: false
  };
}
exports.diSesionCliente = F.https.onCall(async (data, context) => {
  data = data || {};
  return sesionCliente(cuentaGoogle(context), String(data.did || ''), String(data.caso || ''));
});

// Casos del portal que la persona ve como cliente o familiar (para la pantalla de Despacho Iuris)
exports.diMisExpedientes = F.https.onCall(async (data, context) => {
  const g = cuentaGoogle(context);
  const acc = (await val('di/usuarios/' + g.uid + '/accesos')) || {};
  const out = [];
  for (const did of Object.keys(acc)) {
    const d = await val('di/despachos/' + did);
    for (const caso of Object.keys(acc[did] || {})) {
      if (!acc[did][caso] || !acc[did][caso].portal) continue;
      const a = await val('di/accesos/' + did + '/' + caso + '/' + g.uid);
      const c = d && a && await val(T(did, 'portal_independiente/' + caso));
      if (!c) { await db.ref('di/usuarios/' + g.uid + '/accesos/' + did + '/' + caso).set(null); continue; }
      const plan = resumenPlan(d.plan, Date.now());
      out.push({ did, caso, despacho: (d.despacho && d.despacho.nombre) || '', telefono: (d.titular && d.titular.telefono) || '',
        relacion: a.relacion, titulo: c.nombreCliente || caso, suspendido: !plan.portalClientes, archivado: c.condicion === 'archivado' });
    }
  }
  return { casos: out };
});

// =====================================================================
// ETAPA 4: ESPACIO DE DOCUMENTOS POR PLAN · AVISOS AL TELÉFONO · RECORDATORIOS DE AGENDA
//   di/despachos/{did}/uso/bytes      espacio usado en Storage (di/{did}/...)
//   di/tokens/{uid}/{hash}            teléfonos con avisos activados (de cualquier persona)
//   di/t/{did}/portal_independiente/{caso}/pushTokens/{hash}  marca para que el director vea cuántos
//                                     dispositivos del cliente tienen avisos (sin el token)
// Los avisos al teléfono son del plan (Gratis no los incluye); la bandeja siempre se llena.
// =====================================================================
const ZONA_DI = 'America/Caracas';
const MB = 1048576;
const urlDespacho = (did, caso) => './despacho-app.html?d=' + encodeURIComponent(did) + (caso ? '&c=' + encodeURIComponent(caso) : '');
const tipoBandeja = t => { t = String(t || '').toLowerCase(); return /pago|cobro|honorario/.test(t) ? 'cobro' : /audiencia/.test(t) ? 'audiencia' : /present/.test(t) ? 'presentacion' : /venc|lapso/.test(t) ? 'vencimiento' : /nota|seguimiento/.test(t) ? 'seguimiento' : 'libre'; };
const planDe = async did => resumenPlan((await val('di/despachos/' + did + '/plan')) || {}, Date.now());

// Envía un aviso a los teléfonos de esas personas (uids). Devuelve cuántos llegaron.
async function pushUids(did, uids, aviso, plan) {
  plan = plan || await planDe(did);
  if (!plan.push) return { enviados: 0, sinPlan: true };
  const lista = [];
  for (const uid of [...new Set(uids.filter(Boolean))]) {
    const t = (await val('di/tokens/' + uid)) || {};
    Object.entries(t).forEach(([k, v]) => { if (v && v.token) lista.push({ uid, k, token: v.token }); });
  }
  if (!lista.length) return { enviados: 0 };
  let res;
  try {
    res = await admin.messaging().sendEachForMulticast({
    tokens: lista.map(x => x.token),
    data: { title: String(aviso.title || 'Despacho Iuris').slice(0, 80), body: String(aviso.body || '').slice(0, 240),
      url: aviso.url || urlDespacho(did), tag: aviso.tag || '', avisoId: aviso.avisoId || '' },
    webpush: { headers: { Urgency: 'high', TTL: '86400' } }
    });
  } catch (e) { console.error('push', e.message); return { enviados: 0, error: true }; }   // el aviso no detiene lo demás
  const borrar = {};
  res.responses.forEach((r, i) => {
    const c = r.error && r.error.code;
    if (!r.success && (c === 'messaging/registration-token-not-registered' || c === 'messaging/invalid-registration-token'))
      borrar['di/tokens/' + lista[i].uid + '/' + lista[i].k] = null;
  });
  if (Object.keys(borrar).length) await db.ref().update(borrar);
  return { enviados: res.successCount };
}
const pushDirector = (did, title, body, tag) => pushUids(did, [did], { title, body, tag, url: urlDespacho(did) }).catch(e => console.error('pushDirector', e));
// 'admin' en el portal del despacho es el director
const uidDe = (did, usuario) => (!usuario || usuario === 'admin') ? did : usuario;

// Aviso al cliente y su familia: queda en la bandeja del caso y suena en sus teléfonos
async function avisarCaso(did, caso, aviso, plan) {
  const rb = db.ref(T(did, 'portal_independiente/' + caso + '/bandeja')).push();
  await rb.set({ titulo: String(aviso.title || 'Aviso').slice(0, 80), texto: String(aviso.body || '').slice(0, 240), tipo: tipoBandeja(aviso.title + ' ' + aviso.body), ts: Date.now(), leida: false });
  const acc = (await val('di/accesos/' + did + '/' + caso)) || {};
  const r = await pushUids(did, Object.keys(acc), Object.assign({}, aviso, { url: urlDespacho(did, caso), avisoId: rb.key }), plan);
  return Object.assign(r, { personas: Object.keys(acc).length });
}

// ---------- Registrar el teléfono de quien está en el portal del despacho ----------
exports.diRegistrarPush = F.https.onCall(async (data, context) => {
  data = data || {};
  const g = cuentaGoogle(context), did = String(data.did || ''), token = String(data.token || '');
  if (!token || token.length > 4096) throw err('invalid-argument', 'Falta la clave del dispositivo.');
  const caso = String(data.caso || '');
  let esCliente = false;
  if (caso) {
    if (!casoValido(caso) || !(await val('di/accesos/' + did + '/' + caso + '/' + g.uid))) throw err('permission-denied', 'No autorizado.');
    esCliente = true;
  } else await ctxEquipo(context, did);
  const k = crypto.createHash('sha1').update(token).digest('hex');
  const up = { ['di/tokens/' + g.uid + '/' + k]: { token, ua: String(data.ua || '').slice(0, 120), creado: Date.now() } };
  if (esCliente) up[T(did, 'portal_independiente/' + caso + '/pushTokens/' + k)] = { uid: g.uid, creado: Date.now() };
  await db.ref().update(up);
  const plan = await planDe(did);
  return { ok: true, planIncluyeAvisos: !!plan.push };
});

// Aviso manual del director al cliente (panel "Enviar aviso al teléfono")
exports.diEnviarRecordatorio = F.https.onCall(async (data, context) => {
  data = data || {};
  const ctx = await ctxEquipo(context, String(data.did || ''), true);
  const caso = String(data.usuario || '');
  const c = await casoPortal(ctx.did, caso);
  const titulo = txtL(data.titulo, 60).trim() || ((ctx.d.despacho && ctx.d.despacho.nombre) || 'Su abogado'), texto = txtL(data.texto, 180).trim();
  if (!texto) throw err('invalid-argument', 'Escriba el mensaje.');
  const r = await avisarCaso(ctx.did, caso, { title: titulo, body: texto, tag: 'manual-' + Date.now() }, ctx.plan);
  await db.ref(T(ctx.did, 'push_log/' + caso)).push({ cuando: Date.now(), titulo, texto, enviados: r.enviados, por: 'admin' });
  return r;
});
exports.diProbarPush = F.https.onCall(async (data, context) => {
  data = data || {};
  const g = cuentaGoogle(context), did = String(data.did || '');
  if (data.caso) { if (!(await val('di/accesos/' + did + '/' + String(data.caso) + '/' + g.uid))) throw err('permission-denied', 'No autorizado.'); }
  else await ctxEquipo(context, did);
  return pushUids(did, [g.uid], { title: '🔔 Prueba de aviso', body: 'Si ve esto, los avisos de este despacho llegarán a este teléfono.', tag: 'prueba', url: urlDespacho(did, data.caso) });
});

// Cuando el director asigna una audiencia o actividad a un abogado, le llega el aviso
exports.diAgendaAsignaciones = F.database.ref('/di/t/{did}/portal_independiente/{cliente}/extras/{tipo}').onWrite(async (change, ctx) => {
  const { did, tipo } = ctx.params;
  if (tipo !== 'actividades' && tipo !== 'audiencias') return null;
  const antes = {};
  arrL(change.before.val()).forEach(x => { if (x && x.id) antes[x.id] = x; });
  const nuevas = arrL(change.after.val()).filter(it => it && it.id && it.respUsuario && it.respUsuario !== 'admin' &&
    !(antes[it.id] && antes[it.id].respUsuario === it.respUsuario) && it.creadaPor !== it.respUsuario);
  if (!nuevas.length) return null;
  const plan = await planDe(did);
  if (!plan.push) return null;
  const cli = ctx.params.cliente === 'admin' ? 'General del despacho' : ((await val(T(did, 'portal_independiente/' + ctx.params.cliente + '/nombreCliente'))) || ctx.params.cliente);
  const aud = tipo === 'audiencias';
  for (const it of nuevas) {
    if (!(await val('di/miembros/' + did + '/' + it.respUsuario))) continue;
    const f = fmtFechaL(it.fecha);
    await pushUids(did, [it.respUsuario], {
      title: aud ? '⚖️ Audiencia asignada a usted' : '🛠️ Actividad asignada a usted',
      body: [aud ? (it.tipo || 'Audiencia') : (it.titulo || 'Actividad'), cli, f ? f + (it.hora ? ' ' + it.hora : '') : 'sin fecha', it.lugar].filter(Boolean).join(' · '),
      tag: 'agenda-' + it.id, url: urlDespacho(did)
    }, plan);
  }
  return null;
});

// ---------- Recordatorios de la Agenda con anticipación (cada 15 minutos, todos los despachos) ----------
const HORA_ACT_L = '08:00';
const LEADS_L = { '1 día y 1 hora antes': [1440, 60], '1 hora antes': [60], '2 horas antes': [120], '30 minutos antes': [30], '15 minutos antes': [15], '1 día antes': [1440], 'Sin aviso': [] };
function momentoCaracasL(fecha, hora) {
  const f = /^(\d{4})-(\d{2})-(\d{2})$/.exec(fecha || ''); if (!f) return null;
  const h = /^(\d{1,2}):(\d{2})$/.exec(hora || '') || /^(\d{1,2}):(\d{2})$/.exec(HORA_ACT_L);
  return Date.UTC(+f[1], +f[2] - 1, +f[3], +h[1] + 4, +h[2]);
}

async function recordatoriosDespacho(did, ahora) {
  const plan = await planDe(did);
  if (!plan.push) return 0;
  const todos = (await val(T(did, 'portal_independiente'))) || {};
  const marcas = (await val(T(did, 'config_iuris/avisosAgenda'))) || {};
  const upd = {};
  let n = 0;
  for (const id of Object.keys(todos)) {
    const c = todos[id];
    if (!c || typeof c !== 'object') continue;
    if (id !== 'admin' && (c.ejemplo || c.rol === 'abogado' || c.rol === 'admin' || c.condicion === 'archivado' || c.condicion === 'prospecto')) continue;
    const ex = c.extras || {}, nombre = id === 'admin' ? 'General del despacho' : (c.nombreCliente || id);
    for (const [k, t] of [['audiencias', 'aud'], ['actividades', 'act']]) {
      for (const [i, a] of arrL(ex[k]).entries()) {
        if (!a || !a.fecha || (a.estado || 'Pendiente') !== 'Pendiente') continue;
        const due = momentoCaracasL(a.fecha, a.hora); if (!due || due < ahora) continue;
        const leads = LEADS_L[a.avisar] !== undefined ? LEADS_L[a.avisar] : (t === 'aud' ? [1440, 60] : [60]);
        const listos = leads.filter(m => ahora >= due - m * 60000).sort((x, y) => x - y);
        if (!listos.length) continue;
        const base = [id, k, a.id || i, a.fecha, a.hora || '-'].join('|');
        const claves = listos.map(m => kfbL(base + '|' + m));
        if (claves.every(x => marcas[x])) continue;
        const destino = uidDe(did, a.respUsuario);
        const falta = Math.max(1, Math.round((due - ahora) / 60000));   // minutos que faltan de verdad
        const cuando = a.fecha !== fechaCaracasL(0) ? 'mañana' : falta >= 60 ? 'en ' + (Math.round(falta / 60) === 1 ? '1 hora' : Math.round(falta / 60) + ' horas') : 'en ' + falta + ' minutos';
        const titulo = (t === 'aud' ? '⚖️ Audiencia ' : '🛠️ Actividad ') + cuando;
        const texto = (t === 'aud' ? (a.tipo || 'Audiencia') : (a.titulo || 'Actividad')) + ' — ' + nombre + (a.hora ? ' a las ' + a.hora : '') + (a.lugar ? ' · ' + a.lugar : '');
        try {
          const rb = db.ref(T(did, 'portal_independiente/' + (destino === did ? 'admin' : destino) + '/bandeja')).push();
          await rb.set({ titulo, texto, tipo: t === 'aud' ? 'audiencia' : 'libre', ts: ahora, leida: false });
          await pushUids(did, [destino], { title: titulo, body: texto, tag: 'rec-' + (a.id || i) + '-' + listos[0], url: urlDespacho(did), avisoId: rb.key }, plan);
          n++;
        } catch (e) { console.error('recordatorios', did, e); }
        claves.forEach(x => { upd[x] = ahora; });
      }
    }
  }
  Object.keys(marcas).forEach(x => { if (ahora - marcas[x] > 7 * DIA) upd[x] = null; });
  if (Object.keys(upd).length) await db.ref(T(did, 'config_iuris/avisosAgenda')).update(upd);
  return n;
}
exports.diRecordatoriosAgenda = F.pubsub.schedule('every 15 minutes').timeZone(ZONA_DI).onRun(async () => {
  const ahora = Date.now();
  const despachos = Object.keys((await db.ref('di/despachos').once('value')).val() || {});
  for (const did of despachos) { try { await recordatoriosDespacho(did, ahora); } catch (e) { console.error(did, e); } }
  return null;
});

// ---------- Cada mañana (8:00) los clientes reciben lo que ocurre MAÑANA en su caso ----------
async function diarioDespacho(did, manana) {
  const plan = await planDe(did);
  const casos = (await val('di/accesos/' + did)) || {};
  let n = 0;
  for (const caso of Object.keys(casos)) {
    const c = await val(T(did, 'portal_independiente/' + caso));
    if (!c || c.ejemplo || (c.condicion || 'activo') !== 'activo') continue;
    const ex = c.extras || {}, avisos = [];
    const auds = arrL(ex.audiencias).filter(a => a && a.fecha === manana && (a.estado || 'Pendiente') === 'Pendiente' && a.visible !== false);
    auds.forEach(a => avisos.push({ title: '📅 Audiencia mañana', body: (a.tipo || 'Audiencia') + (a.hora ? ' a las ' + a.hora : '') + (a.lugar ? ' · ' + a.lugar : '') + '. Ingrese al portal para ver los detalles.' }));
    arrL(ex.lapsos).filter(l => l && l.vence === manana && l.estado !== 'Cumplido' && l.visible !== false)
      .forEach(l => avisos.push({ title: '⏳ Vence mañana', body: (l.titulo || 'Lapso procesal') + (l.detalle ? ' — ' + l.detalle : '') + '.' }));
    if (!auds.length) arrL(c.expedientes).forEach(e => {
      if (!e) return;
      [['fPresentacion', 'Audiencia de presentación'], ['fPreliminar', 'Audiencia preliminar'], ['fJuicio', 'Audiencia de apertura a juicio']]
        .forEach(([k, tx]) => { if (e[k] === manana) avisos.push({ title: '📅 Audiencia mañana', body: tx + '. Ingrese al portal para ver los detalles.' }); });
    });
    for (const [i, av] of avisos.entries()) {
      try { await avisarCaso(did, caso, Object.assign(av, { tag: 'rec-' + manana + '-' + i }), plan); n++; } catch (e) { console.error(did, caso, e); }
    }
  }
  return n;
}
exports.diRecordatoriosDiarios = F.pubsub.schedule('0 8 * * *').timeZone(ZONA_DI).onRun(async () => {
  const manana = fechaCaracasL(1);
  const despachos = Object.keys((await db.ref('di/accesos').once('value')).val() || {});
  for (const did of despachos) { try { await diarioDespacho(did, manana); } catch (e) { console.error(did, e); } }
  // Recuento del espacio de documentos de cada despacho (corrige archivos borrados o no avisados)
  for (const did of Object.keys((await db.ref('di/despachos').once('value')).val() || {})) { try { await recontarBytes(did); } catch (e) { console.error(did, e); } }
  // La bandeja guarda 30 días
  const lim = Date.now() - 30 * DIA, up = {};
  const todos = (await db.ref('di/t').once('value')).val() || {};
  Object.entries(todos).forEach(([did, t]) => Object.entries((t && t.portal_independiente) || {}).forEach(([u, c]) =>
    Object.entries((c && c.bandeja) || {}).forEach(([k, a]) => { if ((a && a.ts || 0) < lim) up[T(did, 'portal_independiente/' + u + '/bandeja/' + k)] = null; })));
  if (Object.keys(up).length) await db.ref().update(up);
  return null;
});

// ---------- Espacio de documentos por plan ----------
async function sumarBytes(did, delta) {
  if (!idSeguro(did) || !delta) return null;
  const r = await db.ref('di/despachos/' + did + '/uso/bytes').transaction(n => Math.max(0, (n || 0) + delta));
  return r.snapshot.val();
}
// La página avisa al servidor de cada archivo subido: se cuenta una sola vez y, si se pasó
// del espacio del plan, se borra. (Los disparadores automáticos de Storage no funcionan con el
// tipo de almacenamiento del proyecto; además, cada noche se recuenta todo.)
const BUCKETS_DI = ['privadosayuda-f01f1.firebasestorage.app', 'privadosayuda-f01f1.appspot.com'];
exports.diArchivoListo = F.https.onCall(async (data, context) => {
  data = data || {};
  const ctx = await ctxEquipo(context, String(data.did || ''));
  const ruta = String(data.ruta || ''), bucket = BUCKETS_DI.includes(data.bucket) ? data.bucket : BUCKETS_DI[0];
  if (!ruta.startsWith('di/' + ctx.did + '/') || ruta.includes('..') || ruta.length > 400) throw err('invalid-argument', 'Archivo no válido.');
  const archivo = admin.storage().bucket(bucket).file(ruta);
  let size;
  try { size = +(await archivo.getMetadata())[0].size || 0; } catch (e) { throw err('not-found', 'No se encontró el archivo subido.'); }
  let nuevo = false;
  await db.ref('di/archivos/' + ctx.did + '/' + kfbL(ruta)).transaction(v => { nuevo = v == null; return v == null ? size : undefined; });
  if (!nuevo) return { ok: true };
  const total = await sumarBytes(ctx.did, size);
  if (ctx.plan.mb != null && total > ctx.plan.mb * MB) {
    try { await archivo.delete(); } catch (e) { console.error('borrar', e); }
    await sumarBytes(ctx.did, -size);
    await db.ref('di/archivos/' + ctx.did + '/' + kfbL(ruta)).set(null);
    await db.ref('di/alertas').push({ tipo: 'espacio-lleno', did: ctx.did, archivo: ruta, bytes: size, ts: Date.now() });
    return { ok: false, mensaje: 'No se guardó el archivo: se llenó el espacio de su plan ' + ctx.plan.nombre + ' (' + (ctx.plan.mb >= 1024 ? ctx.plan.mb / 1024 + ' GB' : ctx.plan.mb + ' MB') + ').' };
  }
  return { ok: true };
});
// Suma lo que ya hay en Storage (archivos subidos antes de llevar la cuenta)
async function recontarBytes(did) {
  let total = 0;
  const mapa = {};
  for (const b of BUCKETS_DI) {
    try {
      const [files] = await admin.storage().bucket(b).getFiles({ prefix: 'di/' + did + '/' });
      files.forEach(f => { const n = +((f.metadata && f.metadata.size) || 0); total += n; mapa[kfbL(f.name)] = n; });
    } catch (e) { if (b === BUCKETS_DI[0]) { console.error('recontarBytes', e); return null; } }   // el segundo puede no existir
  }
  await db.ref().update({ ['di/despachos/' + did + '/uso/bytes']: total, ['di/archivos/' + did]: Object.keys(mapa).length ? mapa : null });
  return total;
}
exports.diEspacio = F.https.onCall(async (data, context) => {
  const ctx = await ctxEquipo(context, String((data || {}).did || ''));
  const bytes = (await val('di/despachos/' + ctx.did + '/uso/bytes')) || 0;
  return { bytes, limite: ctx.plan.mb == null ? null : ctx.plan.mb * MB, planNombre: ctx.plan.nombre, mb: ctx.plan.mb };
});

// =====================================================================
// ETAPA 5: PAGOS (pago móvil en bolívares a la tasa BCV)
//   di/config/pago        { pagoMovil: {banco, titular, cedula, telefono}, tasa: {valor, fecha} }  (lo edita el administrador)
//   di/pagos/{id}         reporte de pago del director
//   di/pagosPorDespacho/{did}/{id}
//   di/fundadores/{did}   los primeros 30 despachos con plan Profesional pagan $6 al mes de por vida
// Al reportar, el plan se activa 24 horas (provisional). El administrador confirma o rechaza.
// Si no se confirma en 24 horas, el despacho vuelve solo a su plan anterior (o al Gratis).
// =====================================================================
const HORAS_PROVISIONAL = 24;
const MAX_FUNDADORES = 30;
const PRECIO_FUNDADOR = 6, PRECIO_JOVEN = 3;
const BANCOS_VE = ['Banco de Venezuela', 'Banesco', 'Mercantil', 'Provincial (BBVA)', 'Bancaribe', 'Banco del Tesoro', 'Bicentenario', 'BNC (Nacional de Crédito)', 'Banco Exterior', 'Banco Plaza', 'Banco Caroní', 'Bancamiga', 'Banplus', 'Banco Activo', 'Venezolano de Crédito', 'Sofitasa', 'Banfanb', 'Banco Agrícola', 'Mi Banco', '100% Banco', 'Del Sur', 'Bancrecer', 'R4', 'Otro'];
const esAdminDI = context => !!(context.auth && context.auth.token && context.auth.token.rol === 'admin');
function soloAdminDI(context) { if (!esAdminDI(context)) throw err('permission-denied', 'Solo el administrador de Despacho Iuris.'); }
const redondear = n => Math.round(n * 100) / 100;
const fechaHoyVE = () => fechaCaracasL(0);

async function cuposFundador() { return Object.keys((await val('di/fundadores')) || {}).length; }
// Precio que le toca a ESTE despacho (en dólares)
async function precioPara(did, tipo, periodo, joven) {
  const p = PLANES[tipo];
  if (!p || !p.precio) throw err('invalid-argument', 'Plan no válido.');
  const meses = periodo === 'anio' ? 10 : 1;   // el anual cobra 10 meses y da 12
  if (tipo === 'profesional') {
    const yaFundador = !!(await val('di/fundadores/' + did));
    if (yaFundador || (await cuposFundador()) < MAX_FUNDADORES) return { usd: PRECIO_FUNDADOR * meses, promo: 'fundador' };
  }
  if (tipo === 'esencial' && joven && periodo !== 'anio') return { usd: PRECIO_JOVEN, promo: 'joven' };
  return { usd: p.precio * meses, promo: periodo === 'anio' ? 'anual' : '' };
}

exports.diDatosPago = F.https.onCall(async (data, context) => {
  const ctx = await ctxEquipo(context, String((data || {}).did || ''), true);
  const cfg = (await val('di/config/pago')) || {};
  const precios = {};
  for (const t of ['esencial', 'profesional', 'despacho']) {
    precios[t] = { mes: await precioPara(ctx.did, t, 'mes', false), anio: await precioPara(ctx.did, t, 'anio', false) };
  }
  const ids = Object.keys((await val('di/pagosPorDespacho/' + ctx.did)) || {});
  const pagos = [];
  for (const id of ids.slice(-10)) { const x = await val('di/pagos/' + id); if (x) pagos.push(Object.assign({ id }, x)); }
  pagos.sort((a, b) => b.creado - a.creado);
  const tasa = cfg.tasa && cfg.tasa.valor ? cfg.tasa : null;
  return {
    pagoMovil: cfg.pagoMovil || null, transferencia: cfg.transferencia || null, binance: cfg.binance || null, zelle: cfg.zelle || null, breb: cfg.breb || null, tasaCop: (cfg.tasaCop && cfg.tasaCop.valor) ? cfg.tasaCop : null, tasa, tasaDeHoy: !!(tasa && tasa.fecha === fechaHoyVE()), bancos: BANCOS_VE,
    precios, fundadoresLibres: Math.max(0, MAX_FUNDADORES - await cuposFundador()), esFundador: !!(await val('di/fundadores/' + ctx.did)),
    plan: resumenPlan(ctx.d.plan, Date.now()), provisional: !!(ctx.d.plan && ctx.d.plan.provisional && ctx.d.plan.vence > Date.now()),
    pagos: pagos.map(x => ({ id: x.id, plan: x.plan, periodo: x.periodo, usd: x.usd, bs: x.bs, usdt: x.usdt || 0, cop: x.cop || 0, metodo: x.metodo, referencia: x.referencia, estado: x.estado, creado: x.creado, motivo: x.motivo || '' }))
  };
});

exports.diReportarPago = F.https.onCall(async (data, context) => {
  data = data || {};
  const ctx = await ctxEquipo(context, String(data.did || ''), true);
  const tipo = String(data.plan || ''), periodo = data.periodo === 'anio' ? 'anio' : 'mes';
  if (!['esencial', 'profesional', 'despacho'].includes(tipo)) throw err('invalid-argument', 'Elija un plan.');
  const metodo = ['transferencia', 'binance', 'zelle', 'breb'].includes(data.metodo) ? data.metodo : 'pagomovil';
  const enDolares = metodo === 'binance' || metodo === 'zelle';
  const enPesos = metodo === 'breb';
  const referencia = (metodo === 'zelle' || enPesos) ? String(data.referencia || '').toUpperCase().replace(/[^A-Z0-9]/g, '') : String(data.referencia || '').replace(/\D/g, '');
  if (referencia.length < 4 || referencia.length > (enDolares || enPesos ? 32 : 20)) throw err('invalid-argument', enPesos ? 'Escriba el código o número de la transacción Bre-B.' : metodo === 'binance' ? 'Escriba el ID de la orden de Binance Pay (solo números).' : metodo === 'zelle' ? 'Escriba el número de confirmación de Zelle.' : 'Escriba el número de referencia del pago (solo números).');
  const remitente = (metodo === 'zelle' || enPesos) ? limpiar(data.remitente, 80) : '';
  if ((metodo === 'zelle' || enPesos) && remitente.length < 3) throw err('invalid-argument', 'Escriba el nombre de la persona que envió el ' + (enPesos ? 'pago Bre-B.' : 'Zelle.'));
  const bancoOrigen = metodo === 'binance' ? 'Binance' : metodo === 'zelle' ? 'Zelle' : enPesos ? 'Bre-B' : (BANCOS_VE.includes(data.bancoOrigen) ? data.bancoOrigen : '');
  if (!bancoOrigen) throw err('invalid-argument', 'Elija el banco desde donde pagó.');
  const telefonoOrigen = normTelefono(data.telefonoOrigen);
  if (metodo === 'pagomovil' && !telefonoOrigen) throw err('invalid-argument', 'Escriba el teléfono desde donde hizo el pago móvil. Ejemplo: 0414-1234567.');
  const fechaPago = /^\d{4}-\d{2}-\d{2}$/.test(data.fechaPago || '') ? data.fechaPago : '';
  if (!fechaPago || fechaPago > fechaCaracasL(0) || fechaPago < fechaCaracasL(-10)) throw err('invalid-argument', 'La fecha del pago debe ser de los últimos 10 días.');
  const leerMonto = v => redondear(parseFloat(String(v || '').replace(/\./g, '').replace(',', '.')) || 0);
  const bs = (enDolares || enPesos) ? 0 : leerMonto(data.montoBs);
  const cop = enPesos ? Math.round(leerMonto(data.montoCop)) : 0;
  const usdt = enDolares ? redondear(parseFloat(String(data.montoUsd || '').replace(',', '.')) || 0) : 0;   // USDT o dólares (Zelle)
  if (enPesos && !(cop > 0)) throw err('invalid-argument', 'Escriba el monto enviado en pesos colombianos.');
  if (!enDolares && !enPesos && !(bs > 0)) throw err('invalid-argument', 'Escriba el monto pagado en bolívares.');
  if (enDolares && !(usdt > 0)) throw err('invalid-argument', metodo === 'zelle' ? 'Escriba el monto enviado en dólares.' : 'Escriba el monto pagado en USDT.');
  const joven = !!data.joven && tipo === 'esencial' && periodo === 'mes';
  const precio = await precioPara(ctx.did, tipo, periodo, joven);

  const previos = Object.keys((await val('di/pagosPorDespacho/' + ctx.did)) || {});
  let rechazados = 0;
  for (const id of previos) {
    const x = await val('di/pagos/' + id);
    if (!x) continue;
    if (x.estado === 'pendiente') throw err('failed-precondition', 'Ya tiene un pago en revisión. Espere la confirmación antes de reportar otro.');
    if (x.estado === 'rechazado' && x.creado > Date.now() - 60 * DIA) rechazados++;
  }
  // La misma referencia no se puede usar dos veces
  const claveRef = bancoOrigen.replace(/[^A-Za-z0-9]/g, '') + '_' + referencia;
  const ref = await db.ref('di/unicos/referencia/' + claveRef).transaction(v => v == null ? ctx.did : undefined);
  if (!ref.committed) throw err('already-exists', 'Esa referencia de pago ya fue reportada.');

  const ahora = Date.now(), plan = ctx.d.plan || {};
  const cfg = (await val('di/config/pago')) || {};
  const id = db.ref('di/pagos').push().key;
  // Activación provisional 24 h, salvo que tenga pagos rechazados recientes
  const provisional = rechazados < 2;
  const pago = {
    did: ctx.did, despacho: (ctx.d.despacho && ctx.d.despacho.nombre) || '', titular: ctx.d.titular.nombre, inpre: ctx.d.titular.inpre,
    email: ctx.g.email, telefonoTitular: ctx.d.titular.telefono || '',
    plan: tipo, periodo, usd: precio.usd, promo: precio.promo, joven, bs, usdt, cop, tasaCop: enPesos ? ((cfg.tasaCop && cfg.tasaCop.valor) || null) : null, tasa: (cfg.tasa && cfg.tasa.valor) || null, tasaFecha: (cfg.tasa && cfg.tasa.fecha) || '',
    metodo, referencia, bancoOrigen, telefonoOrigen: telefonoOrigen || '', remitente, fechaPago,
    estado: 'pendiente', creado: ahora, provisional, planAnterior: { tipo: plan.tipo || null, vence: plan.vence || null, provisional: !!plan.provisional }
  };
  const up = { ['di/pagos/' + id]: pago, ['di/pagosPorDespacho/' + ctx.did + '/' + id]: true };
  if (provisional) {
    const confirmado = plan.provisional ? (plan.venceConfirmado || 0) : (plan.vence || 0);
    const tipoConf = plan.provisional ? (plan.tipoConfirmado || null) : (plan.tipo || null);
    const hasta = ahora + HORAS_PROVISIONAL * 3600000;
    up['di/despachos/' + ctx.did + '/plan/tipo'] = tipo;
    // Solo 24 h para el plan nuevo; si renueva el mismo plan, no se le acorta lo ya pagado
    up['di/despachos/' + ctx.did + '/plan/vence'] = tipoConf === tipo ? Math.max(confirmado, hasta) : hasta;
    up['di/despachos/' + ctx.did + '/plan/provisional'] = true;
    up['di/despachos/' + ctx.did + '/plan/pagoId'] = id;
    up['di/despachos/' + ctx.did + '/plan/venceConfirmado'] = confirmado || null;
    up['di/despachos/' + ctx.did + '/plan/tipoConfirmado'] = tipoConf;
  }
  await db.ref().update(up);
  const n = PLANES[tipo].nombre + (periodo === 'anio' ? ' anual' : ' mensual');
  await avisarAdmin('💳 Pago reportado · ' + n, pago.titular + ' (' + pago.despacho + ') · ' + (cop ? 'COP ' + cop.toLocaleString('es-CO') : usdt ? (metodo === 'binance' ? usdt + ' USDT' : '$' + usdt) : 'Bs ' + bs.toLocaleString('es-VE')) + ' · Ref ' + referencia + ' · ' + bancoOrigen, './despacho-admin.html', 'di-pago-' + id);
  return { ok: true, id, provisional, horas: HORAS_PROVISIONAL };
});

// ---------- Administrador de Despacho Iuris (cuenta admin del portal) ----------
exports.diAdminPagos = F.https.onCall(async (data, context) => {
  soloAdminDI(context);
  const estado = ['pendiente', 'confirmado', 'rechazado'].includes((data || {}).estado) ? data.estado : 'pendiente';
  const todos = (await db.ref('di/pagos').orderByChild('estado').equalTo(estado).limitToLast(100).once('value')).val() || {};
  const lista = Object.entries(todos).map(([id, x]) => Object.assign({ id }, x)).sort((a, b) => b.creado - a.creado);
  const cfg = (await val('di/config/pago')) || {};
  return { pagos: lista, config: cfg, hoy: fechaHoyVE(), fundadores: await cuposFundador(), maxFundadores: MAX_FUNDADORES };
});

exports.diAdminResolverPago = F.https.onCall(async (data, context) => {
  soloAdminDI(context);
  data = data || {};
  const id = String(data.id || ''), accion = data.accion === 'confirmar' ? 'confirmar' : data.accion === 'rechazar' ? 'rechazar' : '';
  if (!idSeguro(id) || !accion) throw err('invalid-argument', 'Solicitud no válida.');
  const pago = await val('di/pagos/' + id);
  if (!pago) throw err('not-found', 'El pago no existe.');
  if (pago.estado !== 'pendiente') throw err('failed-precondition', 'Este pago ya fue ' + pago.estado + '.');
  const d = await val('di/despachos/' + pago.did);
  if (!d) throw err('not-found', 'El despacho ya no existe.');
  const plan = d.plan || {}, ahora = Date.now(), up = {}, base = 'di/despachos/' + pago.did + '/plan/';
  const motivo = limpiar(data.motivo, 200);
  const esteProvisional = plan.provisional && plan.pagoId === id;
  if (accion === 'confirmar') {
    // Si ya tenía ese mismo plan pagado, el tiempo se suma; si no, cuenta desde hoy
    const previo = esteProvisional ? (plan.venceConfirmado || 0) : (plan.provisional ? (plan.venceConfirmado || 0) : (plan.vence || 0));
    const mismoPlan = (esteProvisional ? plan.tipoConfirmado : plan.tipo) === pago.plan;
    const desde = mismoPlan && previo > ahora ? previo : ahora;
    const vence = desde + (pago.periodo === 'anio' ? 365 : 30) * DIA;
    Object.assign(up, { [base + 'tipo']: pago.plan, [base + 'vence']: vence, [base + 'provisional']: null, [base + 'pagoId']: null,
      [base + 'venceConfirmado']: null, [base + 'tipoConfirmado']: null, [base + 'periodo']: pago.periodo, [base + 'ultimoPago']: id });
    up['di/pagos/' + id + '/estado'] = 'confirmado';
    up['di/pagos/' + id + '/resuelto'] = ahora;
    up['di/pagos/' + id + '/venceNuevo'] = vence;
    if (pago.promo === 'fundador' && !(await val('di/fundadores/' + pago.did))) up['di/fundadores/' + pago.did] = { desde: ahora, pago: id };
    await db.ref().update(up);
    const txt = '✅ Pago confirmado: su plan ' + PLANES[pago.plan].nombre + ' está activo hasta el ' + new Date(vence - 4 * 3600000).toISOString().slice(0, 10).split('-').reverse().join('/') + '. ¡Gracias!';
    await avisar(pago.did, txt);
    await pushDirector(pago.did, '✅ Pago confirmado', txt, 'pago-' + id);
    return { ok: true, vence };
  }
  // Rechazar: vuelve a lo que tenía confirmado (o al Gratis)
  if (esteProvisional) {
    Object.assign(up, { [base + 'tipo']: plan.tipoConfirmado || null, [base + 'vence']: plan.venceConfirmado || null, [base + 'provisional']: null,
      [base + 'pagoId']: null, [base + 'venceConfirmado']: null, [base + 'tipoConfirmado']: null });
  }
  up['di/pagos/' + id + '/estado'] = 'rechazado';
  up['di/pagos/' + id + '/resuelto'] = ahora;
  up['di/pagos/' + id + '/motivo'] = motivo;
  await db.ref().update(up);
  const txt = '❌ No pudimos confirmar su pago (ref. ' + pago.referencia + ')' + (motivo ? ': ' + motivo : '.') + ' Si cree que es un error, escríbanos por WhatsApp.';
  await avisar(pago.did, txt);
  await pushDirector(pago.did, '❌ Pago no confirmado', txt, 'pago-' + id);
  return { ok: true };
});

exports.diAdminConfig = F.https.onCall(async (data, context) => {
  soloAdminDI(context);
  data = data || {};
  const up = {};
  if (data.pagoMovil) {
    const pm = data.pagoMovil;
    const telefono = normTelefono(pm.telefono), cedula = String(pm.cedula || '').replace(/[^0-9VEJGvejg-]/g, '').toUpperCase().slice(0, 15);
    if (!BANCOS_VE.includes(pm.banco) || !telefono || cedula.length < 6 || limpiar(pm.titular, 80).length < 3) throw err('invalid-argument', 'Revise los datos del pago móvil.');
    up['di/config/pago/pagoMovil'] = { banco: pm.banco, titular: limpiar(pm.titular, 80), cedula, telefono };
  }
  if (data.transferencia) {
    const t = data.transferencia;
    const numero = String(t.numero || '').replace(/\D/g, ''), cedula = String(t.cedula || '').replace(/[^0-9VEJGvejg-]/g, '').toUpperCase().slice(0, 15);
    if (!BANCOS_VE.includes(t.banco) || numero.length !== 20 || cedula.length < 6 || limpiar(t.titular, 80).length < 3) throw err('invalid-argument', 'Revise los datos de la cuenta: el número debe tener 20 dígitos.');
    up['di/config/pago/transferencia'] = { banco: t.banco, tipo: t.tipo === 'ahorro' ? 'ahorro' : 'corriente', numero, titular: limpiar(t.titular, 80), cedula };
  }
  if (data.zelle) {
    const cuenta = limpiar(data.zelle.cuenta, 80), titular = limpiar(data.zelle.titular, 80);
    if (cuenta.length < 7 || titular.length < 3) throw err('invalid-argument', 'Escriba el correo o teléfono de Zelle y el nombre del titular.');
    up['di/config/pago/zelle'] = { cuenta, titular };
  }
  if (data.binance) {
    const uid = String(data.binance.uid || '').replace(/\D/g, '');
    if (uid.length < 6 || uid.length > 12) throw err('invalid-argument', 'Escriba el Binance ID (UID), solo números.');
    up['di/config/pago/binance'] = { uid, nombre: limpiar(data.binance.nombre, 60) };
  }
  if (data.breb) {
    const llave = limpiar(data.breb.llave, 60), titular = limpiar(data.breb.titular, 80);
    if (llave.length < 4 || titular.length < 3) throw err('invalid-argument', 'Escriba la llave Bre-B y el nombre del titular.');
    up['di/config/pago/breb'] = { llave, titular };
  }
  if (data.tasaCop != null) {
    const v = redondear(parseFloat(String(data.tasaCop).replace(/\./g, '').replace(',', '.')) || 0);
    if (!(v >= 100 && v < 1e6)) throw err('invalid-argument', 'Escriba cuántos pesos colombianos vale un dólar. Ejemplo: 4100');
    up['di/config/pago/tasaCop'] = { valor: v, fecha: fechaHoyVE(), ts: Date.now(), fuente: 'Manual' };
  }
  if (data.tasa != null) {
    const v = redondear(parseFloat(String(data.tasa).replace(',', '.')) || 0);
    if (!(v > 0 && v < 1e7)) throw err('invalid-argument', 'Escriba la tasa BCV del día. Ejemplo: 254,35');
    up['di/config/pago/tasa'] = { valor: v, fecha: fechaHoyVE(), ts: Date.now(), fuente: 'Manual' };
  }
  if (!Object.keys(up).length) throw err('invalid-argument', 'Nada que guardar.');
  await db.ref().update(up);
  return { ok: true, config: (await val('di/config/pago')) || {} };
});

// =====================================================================
// TASAS AUTOMÁTICAS: BCV (Bs por dólar) y TRM de Colombia (pesos por dólar)
// Se buscan solas cada día; el administrador puede corregirlas a mano en su panel.
// Si una fuente da un número muy distinto del anterior (más de 25 %), no se guarda y se avisa al administrador.
// =====================================================================
const https = require('https');
function traer(url, inseguro) {
  return new Promise((ok, mal) => {
    const req = https.get(url, { timeout: 20000, rejectUnauthorized: !inseguro, headers: { 'User-Agent': 'Mozilla/5.0 (DespachoIuris)', Accept: '*/*' } }, r => {
      if (r.statusCode !== 200) { r.resume(); return mal(new Error('HTTP ' + r.statusCode)); }
      let s = ''; r.setEncoding('utf8'); r.on('data', c => { s += c; if (s.length > 3e6) req.destroy(); }); r.on('end', () => ok(s));
    });
    req.on('timeout', () => req.destroy(new Error('tiempo agotado'))); req.on('error', mal);
  });
}
const numeroVE = s => parseFloat(String(s).trim().replace(/\./g, '').replace(',', '.'));
// Lee el dólar de la página principal del BCV: <div id="dolar"> … <strong> 254,35120000 </strong>
function leerBCV(html) {
  const m = /id=["']dolar["'][\s\S]{0,1500}?<strong>\s*([\d.,]+)\s*<\/strong>/i.exec(html || '');
  return m ? numeroVE(m[1]) : NaN;
}
async function tasaBCV() {
  // El BCV a veces publica su certificado incompleto: solo se lee un número público, que luego se valida.
  try { const v = leerBCV(await traer('https://www.bcv.org.ve/', true)); if (v > 0) return { valor: redondear(v), fuente: 'BCV' }; } catch (e) { console.warn('BCV', e.message); }
  try { const j = JSON.parse(await traer('https://ve.dolarapi.com/v1/dolares/oficial')); const v = +j.promedio; if (v > 0) return { valor: redondear(v), fuente: 'DolarApi (oficial BCV)' }; } catch (e) { console.warn('dolarapi', e.message); }
  return null;
}
async function tasaTRM() {
  // Datos abiertos de Colombia (Superintendencia Financiera)
  try {
    const l = JSON.parse(await traer('https://www.datos.gov.co/resource/32sa-8pi3.json?$limit=1&$order=vigenciadesde%20DESC'));
    const v = l && l[0] && parseFloat(l[0].valor);
    if (v > 0) return { valor: redondear(v), fuente: 'Superfinanciera (datos.gov.co)' };
  } catch (e) { console.warn('TRM', e.message); }
  return null;
}
async function actualizarTasas(forzar) {
  const cfg = (await val('di/config/pago')) || {}, up = {}, res = {}, ahora = Date.now(), hoy = fechaHoyVE();
  for (const [clave, buscar, nombre] of [['tasa', tasaBCV, 'BCV'], ['tasaCop', tasaTRM, 'TRM']]) {
    if (!forzar && cfg[clave] && cfg[clave].fecha === hoy) { res[clave] = 'ya era de hoy'; continue; }   // no pisa lo que el administrador puso hoy
    const t = await buscar();
    if (!t) { res[clave] = 'sin respuesta'; continue; }
    const ant = cfg[clave] && cfg[clave].valor;
    if (ant && Math.abs(t.valor - ant) / ant > 0.25) {
      res[clave] = 'descartada ' + t.valor;
      await avisarAdmin('⚠️ Revise la tasa ' + nombre, 'La tasa automática dio ' + t.valor + ' y la anterior era ' + ant + '. No se cambió: revísela en el panel.', './despacho-admin.html', 'di-tasa-' + clave);
      continue;
    }
    up['di/config/pago/' + clave] = { valor: t.valor, fecha: hoy, ts: ahora, fuente: t.fuente, auto: true };
    res[clave] = t.valor;
  }
  if (Object.keys(up).length) await db.ref().update(up);
  return res;
}
// 6:05 a. m. (y 12:05 m. por si en la mañana no respondió), hora de Venezuela
exports.diTasasAutomaticas = F.pubsub.schedule('5 6,12 * * *').timeZone(ZONA_DI).onRun(async () => {
  console.log('tasas', await actualizarTasas());
  return null;
});
exports.diAdminActualizarTasas = F.https.onCall(async (data, context) => {
  soloAdminDI(context);
  const res = await actualizarTasas(true);
  return { res, config: (await val('di/config/pago')) || {} };
});

// ---------- Administrador: despachos registrados ----------
// Cuántas cosas hay en el despacho (solo números: nunca nombres ni textos de los casos)
async function usoDespacho(did, d, ahora) {
  const [casos, notas, miembros, accesos, tokens, act] = await Promise.all([val(T(did, 'portal_independiente')), val(T(did, 'seguimiento_casos')),
    val('di/miembros/' + did), val('di/accesos/' + did), val('di/tokens/' + did), val('di/actividad/' + did)]);
  const u = { audiencias: 0, actividades: 0, pruebas: 0, documentos: 0, notas: 0 };
  Object.entries(casos || {}).forEach(([id, c]) => {
    if (!c || typeof c !== 'object' || c.ejemplo || c.rol === 'abogado' || c.rol === 'admin') return;
    const ex = c.extras || {};
    u.audiencias += arrL(ex.audiencias).filter(Boolean).length;
    u.actividades += arrL(ex.actividades).filter(Boolean).length;
    u.documentos += arrL(ex.documentos).filter(Boolean).length;
    arrL(c.expedientes).forEach(e => { if (e) u.pruebas += arrL(e.pruebasJuicio).filter(Boolean).length; });
  });
  Object.entries(notas || {}).forEach(([k, n]) => { if (k !== CLAVE_EJEMPLO) u.notas += Object.keys((n && n.notas_historial) || {}).length; });
  const personas = new Set();
  Object.values(accesos || {}).forEach(c => Object.keys(c || {}).forEach(k => personas.add(k)));
  const a = act || {}, desde = new Date(ahora - 30 * DIA - 4 * 3600000).toISOString().slice(0, 10);
  const ultimo = Math.max(a.ultimo || 0, d.ultimoIngreso || 0);
  const nCasos = casosDe(d), dias30 = Object.keys(a.dias || {}).filter(x => x >= desde).length;
  const senal = ahora - ultimo > 14 * DIA ? 'rojo' : (nCasos > 0 && ahora - ultimo <= 7 * DIA ? 'verde' : 'amarillo');
  return Object.assign(u, {
    abogados: Object.entries(miembros || {}).filter(([k, m]) => m && m.activo !== false && k !== did).length,
    clientesAcceso: personas.size, avisos: !!tokens && Object.keys(tokens).length > 0, instalada: !!a.instalada,
    mb: Math.round(((d.uso && d.uso.bytes) || 0) / 1048576 * 10) / 10, dias30, ultimo, senal
  });
}

exports.diAdminDespachos = F.https.onCall(async (data, context) => {
  soloAdminDI(context);
  const todos = (await val('di/despachos')) || {}, fund = (await val('di/fundadores')) || {}, ahora = Date.now();
  Object.keys(todos).forEach(k => { if (!todos[k] || !todos[k].titular) delete todos[k]; });   // registros incompletos
  const usos = {};
  await Promise.all(Object.entries(todos).map(async ([did, d]) => { try { usos[did] = await usoDespacho(did, d || {}, ahora); } catch (e) { console.error('uso', did, e); } }));
  const lista = Object.entries(todos).map(([did, d]) => {
    const t = d.titular || {}, pl = resumenPlan(d.plan, ahora);
    return {
      uso: usos[did] || null,
      did, despacho: (d.despacho && d.despacho.nombre) || '', nombre: t.nombre || '', email: t.email || '', inpre: t.inpre || '',
      telefono: t.telefono || '', estado: t.estado || '', ciudad: t.ciudad || '', creado: d.creado || 0, ultimoIngreso: d.ultimoIngreso || 0,
      plan: pl.tipo, planNombre: pl.nombre, vence: pl.vence, dias: pl.diasRestantes, provisional: !!(d.plan && d.plan.provisional && d.plan.vence > ahora),
      casos: casosDe(d), fundador: !!fund[did]
    };
  }).sort((a, b) => b.creado - a.creado);
  const cuenta = t => lista.filter(x => x.plan === t).length;
  const senal = c => lista.filter(x => x.uso && x.uso.senal === c).length;
  return { verde: senal('verde'), amarillo: senal('amarillo'), rojo: senal('rojo'), total: lista.length, prueba: cuenta('prueba'), gratis: cuenta('gratis'), pago: lista.filter(x => !['prueba', 'gratis'].includes(x.plan)).length, lista };
});
