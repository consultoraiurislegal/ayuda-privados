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
  prueba:      { nombre: 'Prueba gratis (30 días)', precio: 0, casos: null, mb: 5120, abogados: 1, portalClientes: true, push: true, logoPdf: true, calculadora: 'completa' },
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

// ---------- Estado de la cuenta ----------
exports.diEstado = F.https.onCall(async (data, context) => {
  const g = cuentaGoogle(context);
  const d = (await db.ref('di/despachos/' + g.uid).once('value')).val();
  const ahora = Date.now();
  if (!d) return { registrado: false, email: g.email, nombreGoogle: g.nombreGoogle, planes: PLANES, ahora };
  db.ref('di/despachos/' + g.uid + '/ultimoIngreso').set(ahora).catch(() => { });
  return Object.assign(vistaDespacho(d, ahora), { planes: PLANES, ahora });
});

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

