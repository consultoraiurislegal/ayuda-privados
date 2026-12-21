// ===== Código de funciones "avisos" (en Cloud Shell: carpeta avisos/index.js) =====
const functions = require('firebase-functions');
const admin = require('firebase-admin');
const crypto = require('crypto');
if (!admin.apps.length) admin.initializeApp();
const db = admin.database();

const REGION = 'us-central1';
const ZONA = 'America/Caracas';
const F = functions.region(REGION);

const arr = v => (v && typeof v === 'object') ? (Array.isArray(v) ? v : Object.values(v)) : [];
const claims = context => (context.auth && context.auth.token) || {};
const fmtFecha = iso => /^\d{4}-\d{2}-\d{2}$/.test(iso || '') ? iso.split('-').reverse().join('/') : '';
const fechaCaracas = d => new Date(Date.now() + d * 86400000 - 4 * 3600000).toISOString().slice(0, 10);
const err = (c, m) => new functions.https.HttpsError(c, m);

function emailDeUsuario(u) {
  const limpio = String(u).trim().toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9._-]/g, '_');
  return limpio + '@iuris.portal';
}
// El portal entrega a cada sesión "usuario" y "rol" dentro del token de Firebase Auth
async function esLaCuenta(context, usuario) {
  if (!context.auth || !usuario) return false;
  const t = claims(context);
  if (t.usuario) return t.usuario === usuario;
  if (t.email === emailDeUsuario(usuario)) return true;
  const uid = (await db.ref('portal_independiente/' + usuario + '/uid').once('value')).val();
  return !!uid && uid === context.auth.uid;
}
const esAdminCtx = async context => claims(context).rol === 'admin';
const soloAdmin = async context => { if (!(await esAdminCtx(context))) throw err('permission-denied', 'Solo el administrador puede hacer esto.'); };

// ---------- Envío de avisos push ----------
// Los teléfonos del administrador se guardan aparte; los de clientes y abogados, en su cuenta
const rutaTokens = id => id === 'admin' ? 'config_iuris/pushAdmin' : 'portal_independiente/' + id + '/pushTokens';
const tokensDe = async id => (await db.ref(rutaTokens(id)).once('value')).val() || {};

async function enviarA(id, tokensObj, aviso) {
  if (aviso && aviso.bandeja && id && id !== 'admin') {
    try {
      const rb = db.ref('portal_independiente/' + id + '/bandeja').push();
      const t = String(aviso.title || '').toLowerCase() + ' ' + String(aviso.body || '').toLowerCase();
      const tipo = /pago|cobro|honorario/.test(t) ? 'cobro' : /audiencia/.test(t) ? 'audiencia' : /present/.test(t) ? 'presentacion' : /venc|lapso/.test(t) ? 'vencimiento' : /nota|seguimiento/.test(t) ? 'seguimiento' : 'libre';
      await rb.set({ titulo: String(aviso.title || 'Aviso').slice(0, 80), texto: String(aviso.body || '').slice(0, 240), tipo: tipo, ts: Date.now(), leida: false });
      aviso = Object.assign({}, aviso, { url: './portal-cliente.html?bandeja=1&aviso=' + rb.key, avisoId: rb.key });
    } catch (e) { console.error('bandeja', e); }
  }
  const ent = Object.entries(tokensObj || {}).filter(([, v]) => v && v.token);
  if (!ent.length) return { enviados: 0, fallidos: 0 };
  const res = await admin.messaging().sendEachForMulticast({
    tokens: ent.map(([, v]) => v.token),
    data: { title: String(aviso.title).slice(0, 80), body: String(aviso.body).slice(0, 240), url: aviso.url || './portal-cliente.html', tag: aviso.tag || '' },
    webpush: { headers: { Urgency: 'high', TTL: '86400' } }
  });
  const borrar = {};
  res.responses.forEach((r, i) => {
    const c = r.error && r.error.code;
    if (!r.success && (c === 'messaging/registration-token-not-registered' || c === 'messaging/invalid-registration-token'))
      borrar[rutaTokens(id) + '/' + ent[i][0]] = null;
  });
  if (Object.keys(borrar).length) await db.ref().update(borrar);
  return { enviados: res.successCount, fallidos: res.failureCount };
}
const avisarA = async (id, aviso) => enviarA(id, await tokensDe(id), aviso);
const nombreDe = async id => (await db.ref('portal_independiente/' + id + '/nombreCliente').once('value')).val() || id;

// ---------- Registro del teléfono (clientes, abogados y administrador) ----------
exports.registrarPush = F.https.onCall(async (data, context) => {
  if (!context.auth) throw err('unauthenticated', 'Inicie sesión.');
  const t = claims(context), token = String(data.token || '');
  let usuario = t.rol === 'admin' ? 'admin' : (t.usuario || String(data.usuario || ''));
  if (!token || !usuario || (!t.usuario && t.rol !== 'admin' && !(await esLaCuenta(context, usuario)))) throw err('permission-denied', 'No autorizado.');
  const k = crypto.createHash('sha1').update(token).digest('hex');
  await db.ref(rutaTokens(usuario) + '/' + k).set({ token, ua: String(data.ua || '').slice(0, 120), creado: Date.now() });
  return { ok: true };
});

// ---------- Avisos manuales del administrador ----------
exports.enviarRecordatorio = F.https.onCall(async (data, context) => {
  await soloAdmin(context);
  const usuario = String(data.usuario || '');
  const r = await avisarA(usuario, { title: String(data.titulo || 'Consultora Iuris').slice(0, 60), body: String(data.texto || '').slice(0, 180), tag: 'manual', bandeja: true });
  await db.ref('push_log/' + usuario).push({ cuando: Date.now(), titulo: data.titulo || '', texto: data.texto || '', enviados: r.enviados });
  return r;
});
exports.probarPush = F.https.onCall(async (data, context) => {
  await soloAdmin(context);
  return avisarA(String(data.usuario || ''), { title: '🔔 Prueba de aviso', body: 'Si ves esto, recibirás las consultas y la agenda de Consultora Iuris.', tag: 'prueba' });
});
exports.avisarConsultaAsignada = F.https.onCall(async (data, context) => {
  await soloAdmin(context);
  const b = [data.cliente, data.motivo, data.telefono ? 'Tel ' + data.telefono : ''].filter(Boolean).join(' · ');
  return avisarA(String(data.abogadoUsuario || ''), { title: '📌 Se te asignó una consulta', body: b + '. Entra al portal > Consultas para responder.', tag: 'asignada' });
});

// ---------- Alerta de ingreso al portal (para el administrador) ----------
exports.avisarIngresoPush = F.https.onCall(async (data, context) => {
  const t = claims(context);
  if (!context.auth || t.rol === 'admin' || !t.usuario) return { ok: true };
  await avisarA('admin', { title: '🔐 Ingreso al portal', body: (await nombreDe(t.usuario)) + ' (' + (t.rol === 'abogado' ? 'abogado' : 'cliente') + ')', tag: 'login-' + t.usuario });
  return { ok: true };
});

// ---------- Avisos que antes salían por Telegram (se disparan solos al crearse el dato) ----------
exports.avisoNuevaConsulta = F.database.ref('/consultas_resumen/{cid}').onCreate(async (snap, ctx) => {
  const r = snap.val() || {};
  await avisarA('admin', { title: '🆕 Nueva consulta en el chat', body: [r.cliente || 'Visitante', r.motivo, r.telefono ? 'Tel ' + r.telefono : ''].filter(Boolean).join(' · '), tag: 'consulta-' + ctx.params.cid });
  return null;
});
exports.avisoMensajeConsulta = F.database.ref('/consultas_privadas/{cid}/mensajes/{mid}').onCreate(async (snap, ctx) => {
  const m = snap.val() || {};
  if (m.emisor !== 'Familiar') return null;
  const c = (await db.ref('consultas_privadas/' + ctx.params.cid).once('value')).val() || {};
  const prev = m.tipo === 'audio' ? '🎤 Nota de voz' : m.tipo === 'imagen' ? '🖼 Imagen' : m.tipo === 'archivo' ? '📄 ' + (m.nombreArchivo || 'Archivo') : String(m.texto || '').slice(0, 120);
  await avisarA(c.abogadoUsuario || 'admin', { title: '💬 ' + (c.cliente || 'Cliente') + (c.abogadoNombre ? ' (caso de ' + c.abogadoNombre + ')' : ''), body: prev, tag: 'chat-' + ctx.params.cid });
  return null;
});
exports.avisoTestimonio = F.database.ref('/sitio/testimonios_pendientes/{id}').onCreate(async snap => {
  await avisarA('admin', { title: '⭐ Nuevo testimonio por moderar', body: 'De ' + ((snap.val() || {}).autor || 'un visitante'), tag: 'testimonio' });
  return null;
});
exports.avisoSolicitud = F.database.ref('/visitas/!solicitudes/{id}').onCreate(async snap => {
  const s = snap.val() || {};
  await avisarA('admin', { title: '💻 Nueva solicitud de app o página web', body: [s.correo, s.telefono, String(s.descripcion || '').slice(0, 120)].filter(Boolean).join(' · '), tag: 'solicitud' });
  return null;
});

// ---------- Agenda: aviso al abogado cuando se le asigna una audiencia o actividad ----------
exports.agendaAsignaciones = F.database.ref('/portal_independiente/{cliente}/extras/{tipo}').onWrite(async (change, ctx) => {
  const tipo = ctx.params.tipo;
  if (tipo !== 'actividades' && tipo !== 'audiencias') return null;
  const antes = {};
  arr(change.before.val()).forEach(x => { if (x && x.id) antes[x.id] = x; });
  const nuevas = arr(change.after.val()).filter(it => it && it.id && it.respUsuario && it.respUsuario !== 'admin' &&
    !(antes[it.id] && antes[it.id].respUsuario === it.respUsuario));
  if (!nuevas.length) return null;
  const cliente = await nombreDe(ctx.params.cliente);
  const aud = tipo === 'audiencias';
  for (const it of nuevas) {
    const f = fmtFecha(it.fecha);
    await avisarA(it.respUsuario, {
      title: aud ? '⚖️ Audiencia asignada a ti' : '🛠️ Actividad asignada a ti',
      body: [aud ? (it.tipo || 'Audiencia') : (it.titulo || 'Actividad'), cliente === 'admin' ? 'General del despacho' : cliente, f ? f + (it.hora ? ' ' + it.hora : '') : 'sin fecha', it.lugar].filter(Boolean).join(' · '),
      tag: 'agenda-' + it.id
    });
  }
  return null;
});

// ---------- Agenda para abogados (el servidor entrega los datos y aplica los cambios) ----------
exports.agendaEquipo = F.https.onCall(async (data, context) => {
  const t = claims(context);
  if (t.rol !== 'admin' && t.rol !== 'abogado') throw err('permission-denied', 'Solo el equipo del despacho.');
  const cuentas = (await db.ref('portal_independiente').once('value')).val() || {};
  const esAb = t.rol === 'abogado', yo = t.usuario || '';
  const miNombre = esAb ? ((cuentas[yo] || {}).nombreCliente || '') : '';
  const deMi = x => x && x.respUsuario === yo;
  const out = {};
  for (const [id, c] of Object.entries(cuentas)) {
    if (!c || typeof c !== 'object') continue;
    const general = id === 'admin';
    if (!general && (c.rol === 'abogado' || c.rol === 'admin' || c.condicion === 'prospecto' || c.condicion === 'archivado')) continue;
    const ex = c.extras || {};
    if (esAb) {   // el abogado solo recibe sus casos y lo que tenga asignado a su nombre
      if (general) {
        const mias = arr(ex.actividades).filter(deMi);
        if (mias.length) out[id] = { nombreCliente: 'admin', condicion: 'activo', expedientes: [], extras: { audiencias: [], actividades: mias } };
        continue;
      }
      if (!esAbogadoDelCaso(c, yo, miNombre) && !arr(ex.audiencias).some(deMi) && !arr(ex.actividades).some(deMi)) continue;
    }
    out[id] = {
      nombreCliente: c.nombreCliente || id,
      condicion: c.condicion || 'activo',
      expedientes: general ? [] : arr(c.expedientes).map(e => e ? { numExpediente: e.numExpediente || '', tipoTribunal: e.tipoTribunal || '', materia: e.materia || '' } : null),
      extras: { audiencias: general ? [] : arr(ex.audiencias), actividades: arr(ex.actividades) }
    };
  }
  return { cuentas: out };
});

const ACCIONES = { audiencias: ['realizada', 'diferida', 'mover'], actividades: ['cumplida', 'reabrir', 'mover'] };
exports.actualizarAgenda = F.https.onCall(async (data, context) => {
  const t = claims(context), esAdm = t.rol === 'admin';
  if (!esAdm && t.rol !== 'abogado') throw err('permission-denied', 'Solo el equipo del despacho.');
  const cliente = String(data.cliente || ''), tipo = String(data.tipo || ''), itemId = String(data.itemId || ''), accion = String(data.accion || '');
  const fecha = String(data.fecha || ''), nota = String(data.nota || '').slice(0, 200);
  if (!cliente || !itemId || !ACCIONES[tipo] || !ACCIONES[tipo].includes(accion)) throw err('invalid-argument', 'Solicitud no válida.');
  if (accion === 'mover' && !/^\d{4}-\d{2}-\d{2}$/.test(fecha)) throw err('invalid-argument', 'Fecha no válida.');

  let negado = false, hallada = null;
  const res = await db.ref('portal_independiente/' + cliente + '/extras/' + tipo).transaction(cur => {
    negado = false; hallada = null;
    if (cur == null) return;
    const lista = arr(cur).slice();
    const i = lista.findIndex(x => x && x.id === itemId);
    if (i < 0) return;
    const it = lista[i];
    if (!esAdm && it.respUsuario !== t.usuario) { negado = true; return; }
    const cambios = { ultimoCambio: { por: t.usuario || 'admin', cuando: Date.now(), accion, nota } };
    if (accion === 'realizada') cambios.estado = 'Realizada';
    if (accion === 'diferida') cambios.estado = 'Diferida';
    if (accion === 'cumplida') { cambios.estado = 'Cumplida'; cambios.cumplidaEl = fechaCaracas(0); }
    if (accion === 'reabrir') { cambios.estado = 'Pendiente'; cambios.cumplidaEl = ''; }
    if (accion === 'mover') { cambios.fecha = fecha; if (tipo === 'audiencias') cambios.estado = 'Pendiente'; }
    lista[i] = Object.assign({}, it, cambios);
    hallada = it;
    return lista;
  });
  if (negado) throw err('permission-denied', 'Esta asignación es de otro abogado.');
  if (!res.committed || !hallada) throw err('not-found', 'No se encontró ese elemento; actualice la agenda.');

  if (!esAdm) {
    const verbo = { realizada: 'marcó como REALIZADA', diferida: 'marcó como DIFERIDA', cumplida: 'marcó como CUMPLIDA', reabrir: 'reabrió', mover: 'reprogramó para el ' + fmtFecha(fecha) }[accion];
    const titulo = tipo === 'audiencias' ? (hallada.tipo || 'Audiencia') : (hallada.titulo || 'Actividad');
    const cli = cliente === 'admin' ? 'General del despacho' : await nombreDe(cliente);
    await avisarA('admin', {
      title: '🗓️ Agenda actualizada',
      body: (await nombreDe(t.usuario)) + ' ' + verbo + ': ' + titulo + ' · ' + cli + (nota ? ' — “' + nota + '”' : ''),
      tag: 'agenda-' + itemId
    });
  }
  return { ok: true };
});

// ---------- Recordatorio diario a clientes: lo que ocurre MAÑANA (8:00 a. m., Caracas) ----------
exports.recordatoriosDiarios = F.pubsub.schedule('0 8 * * *').timeZone(ZONA).onRun(async () => {
  const manana = fechaCaracas(1);
  const cuentas = (await db.ref('portal_independiente').once('value')).val() || {};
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
    if (!auds.length) {
      arr(c.expedientes).forEach(e => {
        if (!e) return;
        [['fPresentacion', 'Audiencia de presentación'], ['fPreliminar', 'Audiencia preliminar'], ['fJuicio', 'Audiencia de apertura a juicio']]
          .forEach(([k, tx]) => { if (e[k] === manana) avisos.push({ title: '📅 Audiencia mañana', body: tx + '. Ingrese al portal para ver los detalles.' }); });
      });
    }
    for (const [i, av] of avisos.entries()) {
      try { await enviarA(id, c.pushTokens, { ...av, bandeja: true, tag: 'rec-' + manana + '-' + i }); } catch (e) { console.error(id, e); }
    }
  }
  return null;
});


// ---------- Bandeja de avisos ----------
exports.marcarAvisosLeidos = F.https.onCall(async (data, context) => {
  if (!context.auth) throw new F.https.HttpsError('unauthenticated', 'Ingrese al portal.');
  const t = context.auth.token || {};
  const u = String((data && data.usuario) || '');
  if (!u || !Array.isArray(data.ids)) throw new F.https.HttpsError('invalid-argument', 'Faltan datos.');
  if (t.usuario && t.usuario !== u && t.rol !== 'admin') throw new F.https.HttpsError('permission-denied', 'No autorizado.');
  const ahora = Date.now(), up = {};
  data.ids.slice(0, 100).forEach(id => { up['portal_independiente/' + u + '/bandeja/' + id + '/leida'] = true; up['portal_independiente/' + u + '/bandeja/' + id + '/leidaTs'] = ahora; });
  await db.ref().update(up);
  return { ok: true };
});

exports.limpiarBandeja = F.pubsub.schedule('0 3 * * *').timeZone(ZONA).onRun(async () => {
  const lim = Date.now() - 30 * 86400000;
  const snap = await db.ref('portal_independiente').once('value');
  const up = {};
  snap.forEach(u => { u.child('bandeja').forEach(a => { if ((a.child('ts').val() || 0) < lim) up['portal_independiente/' + u.key + '/bandeja/' + a.key] = null; }); });
  if (Object.keys(up).length) await db.ref().update(up);
  return null;
});


// =====================================================================
// ---------- Casos asignados a abogados ----------
// Un caso puede tener uno o varios abogados: portal_independiente/<cliente>/abogados/<usuarioAbogado> = nombre.
// (También cuenta el "Abogado principal" del formulario, por nombre o por usuario, como antes.)
// Lo que se le paga al abogado se guarda aparte, en pagos_abogados/<cliente>/<abogado>: solo lo leen
// estas funciones, así que ni el cliente ni los otros abogados pueden verlo.
// =====================================================================
const normTxt = s => String(s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').trim();
const kfb = s => String(s == null ? '' : s).replace(/[.#$\[\]\/]/g, '_');
const limpiarClave = s => String(s || '').replace(/[.#$\[\]\/]/g, '_');
function esAbogadoDelCaso(c, usuario, nombre) {
  if (!c || !usuario) return false;
  if (c.abogados && c.abogados[usuario]) return true;
  if (c.abogadoUsuario && c.abogadoUsuario === usuario) return true;
  return !!nombre && normTxt(c.abogadoAsignado) === normTxt(nombre);
}
async function abogadoCtx(context) {
  const t = claims(context);
  if (t.rol !== 'abogado' || !t.usuario) throw err('permission-denied', 'Solo para abogados del despacho.');
  const yo = (await db.ref('portal_independiente/' + t.usuario).once('value')).val() || {};
  if (yo.rol !== 'abogado' || yo.condicion === 'archivado') throw err('permission-denied', 'Su cuenta de abogado no está activa.');
  return { usuario: t.usuario, nombre: yo.nombreCliente || t.usuario };
}
async function casoDelAbogado(ab, cliente) {
  if (!cliente || /[.#$\[\]\/]/.test(cliente)) throw err('invalid-argument', 'Caso no válido.');
  const c = (await db.ref('portal_independiente/' + cliente).once('value')).val();
  if (!c || c.rol === 'abogado' || c.rol === 'admin' || !esAbogadoDelCaso(c, ab.usuario, ab.nombre)) throw err('permission-denied', 'Ese caso no está asignado a usted.');
  return c;
}
const claveNotas = c => kfb(String(c.cedulaCliente || '').trim() || String(c.nombreCliente || '').trim());

// Lo que el abogado puede ver de un caso: sin honorarios del cliente, sin claves ni teléfonos registrados
async function vistaCaso(id, c, ab) {
  const ex = c.extras || {};
  const notasObj = (await db.ref('seguimiento_casos/' + claveNotas(c) + '/notas_historial').once('value')).val() || {};
  const notas = Object.keys(notasObj).map(k => Object.assign({ id: k }, notasObj[k])).slice(-60).reverse();
  const pago = (await db.ref('pagos_abogados/' + id + '/' + ab.usuario).once('value')).val() || null;
  const equipo = Object.keys(c.abogados || {}).map(u => c.abogados[u]).filter(Boolean);
  return {
    nombreCliente: c.nombreCliente || id, cedulaCliente: c.cedulaCliente || '', telCliente: c.telCliente || '',
    famNombre: c.famNombre || '', famTel: c.famTel || '', condicion: c.condicion || 'activo',
    abogadoAsignado: c.abogadoAsignado || '', equipo: equipo,
    expedientes: arr(c.expedientes),
    extras: { audiencias: arr(ex.audiencias), actividades: arr(ex.actividades), documentos: arr(ex.documentos) },
    notas: notas,
    pago: pago ? { acordado: +pago.acordado || 0, pagado: +pago.pagado || 0, moneda: pago.moneda || 'USD', nota: pago.nota || '' } : null
  };
}
async function equipoDespacho() {
  const v = (await db.ref('portal_independiente').orderByChild('rol').equalTo('abogado').once('value')).val() || {};
  return [{ usuario: 'admin', nombre: 'Despacho (administrador)' }].concat(
    Object.keys(v).filter(k => v[k] && v[k].condicion !== 'archivado').map(k => ({ usuario: k, nombre: v[k].nombreCliente || k })));
}

exports.casosAbogado = F.https.onCall(async (data, context) => {
  const ab = await abogadoCtx(context);
  const cuentas = (await db.ref('portal_independiente').once('value')).val() || {};
  const casos = {};
  for (const [id, c] of Object.entries(cuentas)) {
    if (!c || typeof c !== 'object' || id === 'admin' || c.rol === 'abogado' || c.rol === 'admin') continue;
    if (c.condicion === 'prospecto' || c.condicion === 'archivado') continue;
    if (esAbogadoDelCaso(c, ab.usuario, ab.nombre)) casos[id] = await vistaCaso(id, c, ab);
  }
  return { casos: casos, equipo: await equipoDespacho(), yo: ab };
});

// Campos del expediente que el abogado puede cambiar
const CAMPOS_EXP = ['fase', 'faseCivil', 'numExpediente', 'tipoTribunal', 'circuito', 'juez', 'numFiscalia', 'nombreFiscal', 'delito',
  'centroReclusion', 'numCarcelario', 'fPresentacion', 'fPreliminar', 'fJuicio', 'resultado', 'tipoJuicio', 'demandante', 'demandado',
  'abogadoContrario', 'domicilioContrario', 'cuantia', 'objeto', 'fDemanda', 'fAdmision', 'fCitacion', 'fContestacion', 'fSentencia', 'fUltimaActuacion'];
const CAMPOS_ITEM = {
  audiencias: ['id', 'tipo', 'fecha', 'hora', 'avisar', 'lugar', 'responsable', 'respUsuario', 'modalidad', 'espera', 'estado'],
  actividades: ['id', 'titulo', 'lugar', 'responsable', 'respUsuario', 'fecha', 'hora', 'avisar', 'prioridad', 'nota', 'estado', 'creada', 'cumplidaEl']
};
const txt = (v, n) => String(v == null ? '' : v).slice(0, n || 500);
const TIPOS_PRUEBA = ['Testimonial', 'Testimonial experto', 'Documental', 'Experticia', 'Inspección judicial', 'Posiciones juradas', 'Informes de terceros'];
const ESTATUS_PRUEBA = ['Por evacuar', 'Por incorporar', 'Por promover', 'Promovida', 'Admitida', 'Evacuada', 'Incorporada', 'Desistida'];

exports.guardarCasoAbogado = F.https.onCall(async (data, context) => {
  const ab = await abogadoCtx(context);
  const cliente = String(data.cliente || ''), op = String(data.op || '');
  const c = await casoDelAbogado(ab, cliente);
  const base = 'portal_independiente/' + cliente;
  let aviso = '';

  if (op === 'expediente') {
    const i = +data.idx, exps = c.expedientes;
    const lista = arr(exps);
    if (!(i >= 0) || !lista[i]) throw err('not-found', 'No se encontró el expediente.');
    const ruta = base + '/expedientes/' + (Array.isArray(exps) ? i : Object.keys(exps)[i]);
    const up = {};
    CAMPOS_EXP.forEach(k => { if (data.campos && data.campos[k] !== undefined) up[k] = k === 'cuantia' ? (parseFloat(data.campos[k]) || 0) : txt(data.campos[k], 2000); });
    await db.ref(ruta).update(up);
    aviso = 'actualizó el expediente ' + (lista[i].numExpediente || (i + 1));
  } else if (op === 'item') {
    const sec = String(data.seccion || '');
    if (!CAMPOS_ITEM[sec]) throw err('invalid-argument', 'Sección no válida.');
    const it = {}; CAMPOS_ITEM[sec].forEach(k => { if (data.item && data.item[k] != null) it[k] = txt(data.item[k], 1000); });
    if (!it.id) it.id = 'i' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
    if (!it.respUsuario) it.respUsuario = ab.usuario;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(it.fecha || '')) { if (sec === 'audiencias') throw err('invalid-argument', 'Falta la fecha de la audiencia.'); it.fecha = ''; }
    let nueva = false;
    await db.ref(base + '/extras/' + sec).transaction(cur => {
      const l = arr(cur).slice(), j = l.findIndex(x => x && x.id === it.id);
      nueva = j < 0;
      if (j >= 0) l[j] = Object.assign({}, l[j], it, { ultimoCambio: { por: ab.usuario, cuando: Date.now() } });
      else l.push(Object.assign(it, { creadaPor: ab.usuario }));
      return l;
    });
    aviso = (nueva ? 'agregó ' : 'actualizó ') + (sec === 'audiencias' ? 'la audiencia ' + (it.tipo || '') + ' del ' + fmtFecha(it.fecha) : 'la actividad ' + (it.titulo || ''));
  } else if (op === 'prueba') {
    // Pruebas del expediente: agregar, editar, cambiar estatus (Evacuada, Incorporada…) o quitar
    const i = +data.idx, exps = c.expedientes, lista = arr(exps);
    if (!(i >= 0) || !lista[i]) throw err('not-found', 'No se encontró el expediente.');
    const ruta = base + '/expedientes/' + (Array.isArray(exps) ? i : Object.keys(exps)[i]) + '/pruebasJuicio';
    const pi = Number.isInteger(data.pi) ? data.pi : -1, borrar = data.borrar === true;
    let p = null;
    if (!borrar) {
      const d = data.prueba || {};
      p = {
        organo: txt(d.organo, 160).trim(),
        tipo: TIPOS_PRUEBA.includes(d.tipo) ? d.tipo : 'Documental',
        estatus: ESTATUS_PRUEBA.includes(d.estatus) ? d.estatus : 'Por evacuar',
        fecha: /^\d{4}-\d{2}-\d{2}$/.test(d.fecha || '') ? d.fecha : '',
        cuadro: txt(d.cuadro, 3000).trim()
      };
      if (!p.organo) throw err('invalid-argument', 'Escriba el nombre o la descripción de la prueba.');
      if (d.pdfUrl) { if (!/^https:\/\/firebasestorage\.googleapis\.com\//.test(String(d.pdfUrl))) throw err('invalid-argument', 'Archivo no válido.'); p.pdfUrl = String(d.pdfUrl); }
    } else if (!(pi >= 0)) throw err('invalid-argument', 'Prueba no válida.');
    let nombre = p ? p.organo : '';
    await db.ref(ruta).transaction(cur => {
      const l = arr(cur).slice();
      if (borrar) { if (l[pi]) { nombre = l[pi].organo || ''; l.splice(pi, 1); } }
      else if (pi >= 0 && l[pi]) l[pi] = Object.assign({}, l[pi], p, { ultimoCambio: { por: ab.usuario, cuando: Date.now() } });
      else l.push(Object.assign({ pdfUrl: '' }, p, { creadaPor: ab.usuario }));
      return l.length ? l : null;
    });
    aviso = borrar ? 'quitó la prueba “' + nombre + '”' : (pi >= 0 ? 'actualizó la prueba “' + nombre + '” (' + p.estatus + ')' : 'registró la prueba “' + nombre + '”');
  } else if (op === 'nota') {
    const texto = txt(data.texto, 4000).trim();
    if (!texto) throw err('invalid-argument', 'Escriba la nota.');
    const ahora = new Date(Date.now() - 4 * 3600000);
    const fecha = ahora.toISOString().slice(0, 10).split('-').reverse().join('/') + ', ' + ahora.toISOString().slice(11, 16);
    await db.ref('seguimiento_casos/' + claveNotas(c) + '/notas_historial').push({ texto: texto, fecha: fecha, abogado: ab.nombre, porUsuario: ab.usuario, ts: Date.now() });
    aviso = 'agregó una nota de seguimiento';
  } else if (op === 'documento') {
    const d = data.doc || {}, url = String(d.url || '');
    if (!/^https:\/\/firebasestorage\.googleapis\.com\//.test(url)) throw err('invalid-argument', 'Archivo no válido.');
    const doc = { titulo: txt(d.titulo, 150) || 'Documento', tipo: txt(d.tipo, 30) || 'Otro', fecha: /^\d{4}-\d{2}-\d{2}$/.test(d.fecha || '') ? d.fecha : fechaCaracas(0), url: url, subidoPor: ab.nombre, visible: d.visible !== false };
    await db.ref(base + '/extras/documentos').transaction(cur => arr(cur).concat([doc]));
    aviso = 'subió el documento “' + doc.titulo + '”';
  } else throw err('invalid-argument', 'Operación no válida.');

  try { await avisarA('admin', { title: '🧑‍⚖️ ' + ab.nombre, body: aviso + ' · ' + (c.nombreCliente || cliente), tag: 'abog-' + cliente }); } catch (e) { console.error(e); }
  const fresco = (await db.ref(base).once('value')).val() || {};
  return { caso: await vistaCaso(cliente, fresco, ab) };
});

// El abogado envía un aviso libre al cliente de uno de sus casos (le llega al teléfono y queda en su bandeja)
exports.avisoAbogado = F.https.onCall(async (data, context) => {
  const ab = await abogadoCtx(context);
  const cliente = String(data.cliente || '');
  const c = await casoDelAbogado(ab, cliente);
  const titulo = txt(data.titulo, 60).trim() || 'Aviso de su abogado', texto = txt(data.texto, 180).trim();
  if (!texto) throw err('invalid-argument', 'Escriba el mensaje.');
  const r = await enviarA(cliente, c.pushTokens || {}, { title: titulo, body: texto, tag: 'abog-' + Date.now(), bandeja: true });
  await db.ref('push_log/' + cliente).push({ cuando: Date.now(), titulo: titulo, texto: texto, enviados: r.enviados, por: ab.usuario });
  try { await avisarA('admin', { title: '📣 Aviso enviado por ' + ab.nombre, body: (c.nombreCliente || cliente) + ': ' + titulo + ' — ' + texto, tag: 'abog-aviso-' + cliente }); } catch (e) { }
  return r;
});

// ---------- Pago a los abogados por cada caso (solo el administrador lo define) ----------
exports.pagosCaso = F.https.onCall(async (data, context) => {
  await soloAdmin(context);
  const cliente = limpiarClave(data.cliente);
  if (!cliente) return { pagos: {} };
  return { pagos: (await db.ref('pagos_abogados/' + cliente).once('value')).val() || {} };
});
exports.guardarPagosCaso = F.https.onCall(async (data, context) => {
  await soloAdmin(context);
  const cliente = limpiarClave(data.cliente);
  if (!cliente) throw err('invalid-argument', 'Falta el cliente.');
  const pagos = {};
  Object.keys(data.pagos || {}).forEach(u => {
    const p = data.pagos[u] || {}, k = limpiarClave(u);
    const acordado = Math.max(0, parseFloat(p.acordado) || 0), pagado = Math.max(0, parseFloat(p.pagado) || 0);
    if (k && (acordado || pagado || p.nota)) pagos[k] = { acordado, pagado, moneda: ['USD', 'COP', 'Bs'].includes(p.moneda) ? p.moneda : 'USD', nota: txt(p.nota, 200), actualizado: Date.now() };
  });
  await db.ref('pagos_abogados/' + cliente).set(Object.keys(pagos).length ? pagos : null);
  return { ok: true };
});

// =====================================================================
// ---------- Recordatorios de la Agenda con anticipación ----------
// Cada 15 minutos revisa audiencias y actividades pendientes y avisa según lo elegido en
// "🔔 Avisarme con anticipación" al abogado responsable (o al administrador si no tiene).
// Lo ya avisado se marca en config_iuris/avisosAgenda para no repetirlo.
// =====================================================================
const HORA_ACTIVIDAD = '08:00';   // si una actividad no tiene hora
const LEADS = {                   // texto del formulario -> minutos antes
  '1 día y 1 hora antes': [1440, 60], '1 hora antes': [60], '2 horas antes': [120],
  '30 minutos antes': [30], '15 minutos antes': [15], '1 día antes': [1440], 'Sin aviso': []
};
function momentoCaracas(fecha, hora) {
  const f = /^(\d{4})-(\d{2})-(\d{2})$/.exec(fecha || ''); if (!f) return null;
  const h = /^(\d{1,2}):(\d{2})$/.exec(hora || '') || /^(\d{1,2}):(\d{2})$/.exec(HORA_ACTIVIDAD);
  return Date.UTC(+f[1], +f[2] - 1, +f[3], +h[1] + 4, +h[2]);   // Venezuela es UTC-4
}
function textoCuando(min) {
  if (min >= 1440) return 'mañana'; if (min >= 120) return 'en ' + Math.round(min / 60) + ' horas';
  if (min >= 60) return 'en 1 hora'; return 'en ' + min + ' minutos';
}

exports.recordatoriosAgenda = F.pubsub.schedule('every 15 minutes').timeZone(ZONA).onRun(async () => {
  const ahora = Date.now();
  const todos = (await db.ref('portal_independiente').once('value')).val() || {};
  const marcas = (await db.ref('config_iuris/avisosAgenda').once('value')).val() || {};
  const upd = {};

  for (const id of Object.keys(todos)) {
    const c = todos[id];
    if (!c || typeof c !== 'object') continue;
    if (id !== 'admin' && (c.rol === 'abogado' || c.rol === 'admin' || c.condicion === 'archivado')) continue;   // "admin" guarda la agenda general
    const ex = c.extras || {}, nombre = id === 'admin' ? 'General del despacho' : (c.nombreCliente || id);
    for (const [k, t] of [['audiencias', 'aud'], ['actividades', 'act']]) {
      for (const [i, a] of arr(ex[k]).entries()) {
        if (!a || !a.fecha || (a.estado || 'Pendiente') !== 'Pendiente') continue;
        const due = momentoCaracas(a.fecha, a.hora); if (!due || due < ahora) continue;
        const leads = LEADS[a.avisar] !== undefined ? LEADS[a.avisar] : (t === 'aud' ? [1440, 60] : [60]);
        const listos = leads.filter(m => ahora >= due - m * 60000).sort((x, y) => x - y);
        if (!listos.length) continue;
        const base = [id, k, a.id || i, a.fecha, a.hora || '-'].join('|');
        const claves = listos.map(m => limpiarClave(base + '|' + m));
        if (claves.every(x => marcas[x])) continue;
        const destino = a.respUsuario || 'admin';
        const titulo = (t === 'aud' ? '⚖️ Audiencia ' : '🛠️ Actividad ') + textoCuando(listos[0]);
        const texto = (t === 'aud' ? (a.tipo || 'Audiencia') : (a.titulo || 'Actividad')) + ' — ' + nombre +
          (a.hora ? ' a las ' + a.hora : '') + (a.lugar ? ' · ' + a.lugar : '');
        try { await avisarA(destino, { title: titulo, body: texto, tag: 'rec-' + (a.id || i) + '-' + listos[0], bandeja: true }); }
        catch (e) { console.error('recordatoriosAgenda', destino, e); }
        claves.forEach(x => { upd[x] = ahora; });
      }
    }
  }
  Object.keys(marcas).forEach(x => { if (ahora - marcas[x] > 7 * 86400000) upd[x] = null; });   // limpia marcas viejas
  if (Object.keys(upd).length) await db.ref('config_iuris/avisosAgenda').update(upd);
  return null;
});
