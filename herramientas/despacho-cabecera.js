// ===== Despacho Iuris: conexión (se ejecuta antes que el portal) =====
const MODO_DI = true;
const firebaseConfigDI = {
    apiKey: "AIzaSyB_mCIiDNydYbspCYOEiBiXlOF3og_Va70",
    authDomain: "privadosayuda-f01f1.firebaseapp.com",
    databaseURL: "https://privadosayuda-f01f1-default-rtdb.firebaseio.com/",
    projectId: "privadosayuda-f01f1",
    storageBucket: "privadosayuda-f01f1.firebasestorage.app",
    messagingSenderId: "137166482903",
    appId: "1:137166482903:web:1221fa92f4ed9fa5902f92"
};
if (!firebase.apps.length) firebase.initializeApp(firebaseConfigDI);
// Sesión propia "di": la misma de despacho.html, separada del portal de Consultora Iuris
const diApp = firebase.apps.find(a => a.name === 'di') || firebase.initializeApp(firebaseConfigDI, 'di');
(function () {
    const fa = firebase.auth, fapp = firebase.app, fst = firebase.storage, fdb = firebase.database;
    firebase.auth = Object.assign(function () { return diApp.auth(); }, fa);
    firebase.storage = Object.assign(function () { return diApp.storage(); }, fst);
    firebase.database = Object.assign(function () { return diApp.database(); }, fdb);
    firebase.app = Object.assign(function (n) { return n ? fapp(n) : diApp; }, fapp);
    if (location.hostname === 'localhost' || location.hostname === '127.0.0.1') {   // solo para pruebas locales
        diApp.auth().useEmulator('http://localhost:9099');
        diApp.database().useEmulator('localhost', 9000);
        const fn = diApp.functions.bind(diApp), st = diApp.storage.bind(diApp);
        diApp.functions = r => { const f = fn(r); try { f.useEmulator('localhost', 5001); } catch (e) { } return f; };
        diApp.storage = b => { const x = st(b); try { x.useEmulator('localhost', 9199); } catch (e) { } return x; };
    }
})();
let RAIZ = null, DI = null;
var NOMBRE_DESP = '', NOMBRE_TITULAR = '', TEL_TITULAR = '';
try { NOMBRE_DESP = localStorage.getItem('di_nombre') || ''; NOMBRE_TITULAR = localStorage.getItem('di_titular') || ''; TEL_TITULAR = localStorage.getItem('di_tel') || ''; } catch (e) { }
const _rdb = diApp.database();
// Todas las lecturas y escrituras del portal quedan dentro de la carpeta del despacho
const diDb = {
    ref(p) {
        if (!RAIZ) throw new Error('La sesión del despacho aún no está abierta.');
        return _rdb.ref(RAIZ + String(p == null ? '' : p).replace(/^\/+/, ''));
    }
};
const DI_PRONTO = 'Esta función llega muy pronto a Despacho Iuris.';
// Funciones del servidor: las de Despacho Iuris van al servidor; las del portal original se resuelven aquí
function diLlamar(nombre, d, real) {
    const clave = s => String(s || '').replace(/[.#$\[\]\/]/g, '_').slice(0, 120);
    switch (nombre) {
        case 'registrarPush':
            return real('diRegistrarPush', { did: DI && DI.did, caso: DI && DI.rol === 'cliente' ? DI.caso : '', token: d.token, ua: d.ua });
        case 'probarPush':
            return real('diProbarPush', { did: DI && DI.did, caso: DI && DI.rol === 'cliente' ? DI.caso : '' });
        case 'enviarRecordatorio':
            return real('diEnviarRecordatorio', { did: DI && DI.did, usuario: d.usuario, titulo: d.titulo, texto: d.texto });
        case 'crearUsuario': case 'eliminarUsuario': case 'avisarIngresoPush': case 'marcarAvisosLeidos':
            return Promise.resolve({ ok: true });   // los clientes no usan usuario y clave: entrarán con Gmail
        case 'pagosCaso':
            return diDb.ref('pagos_abogados/' + clave(d.cliente)).once('value').then(s => ({ pagos: s.val() || {} }));
        case 'guardarPagosCaso': {
            const pagos = {};
            Object.keys(d.pagos || {}).forEach(u => {
                const p = d.pagos[u] || {}, k = clave(u);
                const acordado = Math.max(0, parseFloat(p.acordado) || 0), pagado = Math.max(0, parseFloat(p.pagado) || 0);
                if (k && (acordado || pagado || p.nota)) pagos[k] = { acordado, pagado, moneda: ['USD', 'COP', 'Bs'].includes(p.moneda) ? p.moneda : 'USD', nota: String(p.nota || '').slice(0, 200), actualizado: Date.now() };
            });
            return diDb.ref('pagos_abogados/' + clave(d.cliente)).set(Object.keys(pagos).length ? pagos : null).then(() => ({ ok: true }));
        }
        case 'casosAbogado': case 'guardarCasoAbogado': case 'avisoAbogado': case 'agendaEquipo': case 'actualizarAgenda':
            // Panel de abogado: las mismas funciones del portal, dentro del despacho
            return real('di' + nombre[0].toUpperCase() + nombre.slice(1), Object.assign({}, d, { did: DI && DI.did }));
        default:
            if (/^di[A-Z]/.test(nombre)) return real(nombre, d);
            return Promise.reject(new Error(DI_PRONTO));
    }
}
// Sin sesión de Gmail se vuelve a la entrada de Despacho Iuris
diApp.auth().onAuthStateChanged(u => { if (!u) location.replace('despacho.html'); });
document.write('<style>#seccion-login,#btn-tab-consultas,#btn-tab-moderacion,#btn-tab-estadisticas,#btn-ir-despacho-admin,[data-di-oculto],.di-sin-push #push-box,.di-sin-push #push-admin{display:none!important}' +
    '#di-cargando{position:fixed;inset:0;z-index:99999;background:#f6f4ef;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:14px;font-family:system-ui,sans-serif;color:#1d2433;text-align:center;padding:24px}' +
    '#di-cargando .g{width:38px;height:38px;border:4px solid #e2dccd;border-top-color:#b8924a;border-radius:50%;animation:dig 1s linear infinite}@keyframes dig{to{transform:rotate(360deg)}}' +
    '#di-cargando a{background:#0f1b3d;color:#fff;padding:12px 18px;border-radius:10px;text-decoration:none;font-weight:600}' +
    '#di-barra{background:#0f1b3d;color:#fff;padding:10px 14px;display:flex;align-items:center;gap:10px;flex-wrap:wrap;font-family:system-ui,sans-serif;font-size:14px}' +
    '#di-barra a{color:#d9b877;text-decoration:none;font-weight:600}#di-barra b{font-size:15px}#di-barra .pl{background:rgba(255,255,255,.14);border-radius:999px;padding:2px 10px;font-size:12px}' +
    '.di-limite{background:#fdecea;border:1px solid #f3c2bd;color:#7a1f17;border-radius:10px;padding:12px 14px;margin:10px 0;font-size:14px}' +
    '.di-acc-peq{font-size:.88em;color:#555;margin:4px 0 8px}.di-acc-fila{display:flex;align-items:center;gap:10px;justify-content:space-between;border-bottom:1px solid #eceff1;padding:8px 0}' +
    '.di-acc-fila small{color:#666}.di-acc-fila button{background:#fff;border:1px solid #c62828;color:#c62828;border-radius:8px;padding:6px 10px;font-weight:bold}' +
    '.di-acc-form{background:#f5f7ff;border-radius:10px;padding:12px;margin-top:12px}.di-acc-form label{display:block;font-size:.85em;font-weight:bold;margin-top:8px}' +
    '.di-acc-btn{display:block;width:100%;margin-top:12px;padding:13px;border:0;border-radius:10px;background:#1a237e;color:#fff;font-weight:bold;font-size:1em;text-align:center;text-decoration:none}' +
    '.di-acc-listo{background:#e8f5e9;border-radius:10px;padding:12px;margin-top:12px}.di-acc-listo a.di-acc-btn{background:#25d366;color:#053}</style>');
