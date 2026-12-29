#!/usr/bin/env node
// ===== Recolector de jurisprudencia del TSJ (para Termux en Android) =====
// El TSJ solo abre con conexión venezolana (datos móviles Movistar, Digitel, Movilnet).
// Este programa descarga páginas PÚBLICAS del TSJ y las envía a Firebase
// (Jurisprudencia Iuris). No lee nada más del teléfono.
//
// Uso:   node tsj.js          -> descarga las sentencias nuevas (máx. 150 por vez)
//        node tsj.js 400      -> igual, con otro máximo
//        node tsj.js año 2025 300 -> solo las sentencias de 2025 (máx. 300 por vez)
//        Va despacio (unos 5 s por sentencia) y se detiene solo si el cortafuegos del TSJ bloquea la conexión.
//        node tsj.js diag     -> diagnóstico (para estudiar cómo publica el TSJ)
//        node tsj.js diag2    -> diagnóstico del servicio del calendario
//        node tsj.js clave    -> cambiar la clave guardada
'use strict';
const https = require('https'), http = require('http'), zlib = require('zlib'), dns = require('dns'), crypto = require('crypto'), fs = require('fs'), path = require('path'), os = require('os'), readline = require('readline');

const URL_FN = process.env.RECOLECTOR_FN || 'https://us-central1-privadosayuda-f01f1.cloudfunctions.net/jurisRecibir';
const ARCH_CLAVE = path.join(os.homedir(), '.tsj-clave');
const AGENTE = 'Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Mobile Safari/537.36';
const esTSJ = h => /(^|\.)tsj\.gob\.ve$/i.test(h);

function preguntar(txt) {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  return new Promise(r => rl.question(txt, a => { rl.close(); r(a.trim()); }));
}
async function obtenerClave(forzar) {
  if (!forzar && fs.existsSync(ARCH_CLAVE)) return fs.readFileSync(ARCH_CLAVE, 'utf8').trim();
  console.log('\nNecesito la clave del recolector.');
  console.log('La obtiene en el Panel de administración → ⚙️ Datos de cobro y tasa → 📚 Recolector TSJ.');
  const c = await preguntar('Pegue aquí la clave y presione Enter: ');
  if (!/^tsj-[\w-]{8,}$/.test(c)) { console.log('❌ Esa clave no parece correcta (empieza por "tsj-").'); process.exit(1); }
  fs.writeFileSync(ARCH_CLAVE, c, { mode: 0o600 });
  return c;
}

// Cómo llegar a cada servidor del TSJ (se descubre en el diagnóstico):
// { ip: dirección fija, legado: TLS antiguo, http: sin cifrado }
const RUTA = process.env.TSJ_RUTA_PRUEBA ? JSON.parse(process.env.TSJ_RUTA_PRUEBA) : {};

// Descarga con redirecciones. Los certificados del TSJ a veces vienen incompletos:
// solo para *.tsj.gob.ve (páginas públicas) se acepta el certificado tal cual.
function bajar(url, saltos = 5, o) {
  return new Promise(resolve => {
    let u;
    try { u = new URL(url); } catch (e) { return resolve({ url, error: 'dirección inválida' }); }
    o = Object.assign({}, RUTA[u.hostname] || {}, o || {});
    if (o.http && u.protocol === 'https:') u.protocol = 'http:';
    const mod = u.protocol === 'http:' ? http : https;
    const opts = {
      method: o.metodo || 'GET',
      headers: Object.assign({ 'User-Agent': AGENTE, 'Accept': 'text/html,application/xhtml+xml,*/*', 'Accept-Language': 'es-VE,es;q=0.9', 'Accept-Encoding': 'gzip, deflate' },
        GALLETAS[u.hostname] ? { Cookie: GALLETAS[u.hostname] } : {}, o.cabeceras || {}),
      rejectUnauthorized: !esTSJ(u.hostname),
      timeout: o.timeout || 60000
    };
    if (o.cuerpo) opts.headers['Content-Length'] = Buffer.byteLength(o.cuerpo);
    if (o.ip) opts.lookup = (h, op, cb) => {
      if (typeof op === 'function') { cb = op; op = {}; }
      // Siempre en el siguiente turno: si no, un fallo inmediato (sin Internet) ocurre antes de poder atraparlo
      process.nextTick(() => op && op.all ? cb(null, [{ address: o.ip, family: 4 }]) : cb(null, o.ip, 4));
    };
    if (o.legado && mod === https) {
      opts.secureOptions = crypto.constants.SSL_OP_LEGACY_SERVER_CONNECT;
      opts.ciphers = 'DEFAULT@SECLEVEL=0';
      opts.minVersion = 'TLSv1';
    }
    let req;
    try { req = mod.request(u, opts, res => {
      guardarGalletas(u.hostname, res.headers['set-cookie']);
      if (esTSJ(u.hostname) && res.socket && /^[\d.]+$/.test(res.socket.remoteAddress || '')) IPS[u.hostname] = res.socket.remoteAddress;
      if ([301, 302, 303, 307, 308].includes(res.statusCode) && res.headers.location && saltos > 0) {
        res.resume();
        const nueva = new URL(res.headers.location, u);
        // Si el servidor manda de http a https no se fuerza otra vez http (evita bucles)
        const sig = nueva.hostname === u.hostname ? Object.assign({}, o, nueva.protocol === 'https:' && u.protocol === 'http:' ? { http: false } : {}) : undefined;
        return resolve(bajar(nueva.toString(), saltos - 1, sig && Object.assign({}, sig, { metodo: 'GET', cuerpo: null })));
      }
      const partes = [];
      res.on('data', d => partes.push(d));
      res.on('end', () => {
        let buf = Buffer.concat(partes);
        const ce = String(res.headers['content-encoding'] || '').toLowerCase();
        try { if (ce.includes('gzip')) buf = zlib.gunzipSync(buf); else if (ce.includes('deflate')) buf = zlib.inflateSync(buf); } catch (e) { }
        resolve({ url: u.toString(), status: res.statusCode, headers: res.headers, buf });
      });
      res.on('error', e => resolve({ url: u.toString(), error: e.code || e.message }));
    }); } catch (e) { return resolve({ url: u.toString(), error: e.message || 'conexión cortada' }); }   // el TSJ corta a veces a mitad del saludo TLS
    req.on('timeout', () => req.destroy(new Error('tardó demasiado')));
    req.on('error', e => resolve({ url: u.toString(), error: (e.code ? e.code + ' ' : '') + (e.message || '') }));
    req.end(o.cuerpo || undefined);
  });
}
const IPS = {};   // última dirección que funcionó, por si falla el DNS
const GALLETAS = {};
function guardarGalletas(host, sc) {
  if (!sc) return;
  const m = {};
  String(GALLETAS[host] || '').split('; ').filter(Boolean).forEach(c => { const i = c.indexOf('='); m[c.slice(0, i)] = c.slice(i + 1); });
  [].concat(sc).forEach(c => { const par = c.split(';')[0]; const i = par.indexOf('='); if (i > 0) m[par.slice(0, i).trim()] = par.slice(i + 1).trim(); });
  GALLETAS[host] = Object.entries(m).map(([k, v]) => k + '=' + v).join('; ');
}

// Termux busca direcciones con DNS de Google; el TSJ a veces solo responde a DNS venezolanos.
function resolver4(host, servidores) {
  const r = new dns.promises.Resolver({ timeout: 8000, tries: 1 });
  r.setServers(servidores);
  return r.resolve4(host);
}
async function buscarIPs(host, log) {
  const ips = new Set();
  const intentar = async (nombre, fn) => {
    try { const a = await fn(); log('DNS ' + host + ' vía ' + nombre + ': ' + a.join(', ')); a.forEach(x => ips.add(x)); }
    catch (e) { log('DNS ' + host + ' vía ' + nombre + ': ERROR ' + (e.code || e.message)); }
  };
  await intentar('sistema', async () => (await dns.promises.lookup(host, { all: true, family: 4 })).map(x => x.address));
  await intentar('CANTV', () => resolver4(host, ['200.44.32.12', '200.11.248.12']));
  let ns = [];
  for (const srv of [['8.8.8.8'], ['1.1.1.1'], ['200.44.32.12']]) {
    try { const r = new dns.promises.Resolver({ timeout: 8000, tries: 1 }); r.setServers(srv); ns = await r.resolveNs('tsj.gob.ve'); if (ns.length) break; } catch (e) { }
  }
  log('NS de tsj.gob.ve: ' + (ns.join(', ') || 'ninguno'));
  const nsIps = [];
  for (const n of ns) {
    try { (await resolver4(n, ['8.8.8.8', '1.1.1.1'])).forEach(x => nsIps.push(x)); }
    catch (e) { try { (await dns.promises.lookup(n, { all: true, family: 4 })).forEach(x => nsIps.push(x.address)); } catch (e2) { } }
  }
  if (nsIps.length) await intentar('autoritativo ' + nsIps.join('/'), () => resolver4(host, nsIps));
  await intentar('Google', () => resolver4(host, ['8.8.8.8']));
  await intentar('Cloudflare', () => resolver4(host, ['1.1.1.1']));
  return [...ips].slice(0, 4);
}
// Prueba varias formas de conectarse hasta que una funcione y la recuerda para ese servidor.
async function descubrir(url, log) {
  const host = new URL(url).hostname;
  if (RUTA[host]) return bajar(url);
  console.log('   🔍 Buscando cómo llegar a ' + host + '…');
  const ips = await buscarIPs(host, log);
  const variantes = [{}];
  ips.forEach(ip => variantes.push({ ip }, { ip, legado: true }));
  variantes.push({ legado: true }, { http: true });
  ips.forEach(ip => variantes.push({ ip, http: true }));
  let ultimo = null;
  for (const v of variantes) {
    const r = await bajar(url, 5, Object.assign({ timeout: 25000 }, v));
    log('PRUEBA ' + url + ' ' + JSON.stringify(v) + ' -> ' + (r.error ? 'ERROR ' + r.error : 'HTTP ' + r.status + ' ' + (r.buf ? r.buf.length : 0) + ' bytes'));
    ultimo = r;
    if (!r.error && r.status < 500) { RUTA[host] = v; console.log('   ✔ Conectado a ' + host + ' (' + (v.ip ? 'IP ' + v.ip : 'normal') + (v.legado ? ', modo antiguo' : '') + (v.http ? ', sin cifrado' : '') + ')'); return r; }
  }
  console.log('   ✖ No se pudo conectar a ' + host);
  return ultimo || { url, error: 'sin conexión' };
}
function texto(r) {
  if (!r.buf) return '';
  const ct = String((r.headers && r.headers['content-type']) || '');
  let cs = (ct.match(/charset=([\w-]+)/i) || [])[1];
  if (!cs) cs = (r.buf.slice(0, 3000).toString('latin1').match(/charset=["']?([\w-]+)/i) || [])[1];
  cs = String(cs || 'utf-8').toLowerCase();
  try { return new TextDecoder(cs === 'iso-8859-1' ? 'windows-1252' : cs).decode(r.buf); } catch (e) { return r.buf.toString('latin1'); }
}

function enviar(clave, cuerpo) {
  const datos = Buffer.from(JSON.stringify(cuerpo));
  const u = new URL(URL_FN);
  const mod = u.protocol === 'http:' ? http : https;
  return new Promise(resolve => {
    const req = mod.request(u, { method: 'POST', headers: { 'Content-Type': 'application/json', 'Content-Length': datos.length, 'x-clave': clave }, timeout: 90000 }, res => {
      const p = []; res.on('data', d => p.push(d));
      res.on('end', () => { let j = {}; try { j = JSON.parse(Buffer.concat(p).toString()); } catch (e) { } resolve({ status: res.statusCode, ...j }); });
    });
    req.on('timeout', () => req.destroy(new Error('timeout')));
    req.on('error', e => resolve({ status: 0, error: e.code || e.message }));
    req.end(datos);
  });
}

function enlaces(html, base) {
  const out = new Set();
  const re = /(?:href|src|action|data-url|data-href)\s*=\s*["']([^"'#][^"']*)["']/gi;
  let m;
  while ((m = re.exec(html))) {
    try { out.add(new URL(m[1].replace(/&amp;/g, '&'), base).toString()); } catch (e) { }
  }
  // URLs sueltas dentro de JavaScript
  const re2 = /["'](https?:\/\/[^"'\s]+|\/[\w\-\/]*(?:decisi|sentenc|resource|p_p_id)[^"'\s]*)["']/gi;
  while ((m = re2.exec(html))) { try { out.add(new URL(m[1].replace(/&amp;/g, '&'), base).toString()); } catch (e) { } }
  return [...out];
}

async function diag() {
  const clave = await obtenerClave();
  console.log('\n🔎 Probando la conexión con Firebase…');
  const p = await enviar(clave, { tipo: 'ping' });
  if (p.status !== 200) {
    console.log('❌ Firebase no aceptó la conexión: ' + (p.error || p.status));
    if (p.status === 403) { try { fs.unlinkSync(ARCH_CLAVE); } catch (e) { } console.log('   Vuelva a ejecutar y pegue la clave nueva del panel.'); }
    process.exit(1);
  }
  console.log('✅ Firebase OK.\n');

  const resumen = [];
  const subir = async (nombre, r, extra) => {
    const t = texto(r);
    const linea = nombre + ' | ' + r.url + ' | ' + (r.error ? 'ERROR ' + r.error : 'HTTP ' + r.status + ' | ' + (r.buf ? r.buf.length : 0) + ' bytes | ' + ((r.headers || {})['content-type'] || ''));
    resumen.push(linea);
    console.log((r.error || r.status >= 400 ? '⚠️  ' : '📄 ') + nombre + ' → ' + (r.error ? r.error : 'HTTP ' + r.status));
    if (t) {
      const e = await enviar(clave, { tipo: 'diag', nombre, url: r.url, contenido: (extra || '') + t });
      if (e.status !== 200) console.log('   (no se pudo enviar: ' + (e.error || e.status) + ')');
    }
    return t;
  };

  const PRINCIPAL = 'https://www.tsj.gob.ve/es/web/tsj/decisiones';
  const MUESTRA = 'https://historico.tsj.gob.ve/decisiones/scp/diciembre/359082-746-141226-2026-E26-855.HTML';
  const log = l => resumen.push(l);
  console.log('Descargando del TSJ (use datos móviles venezolanos)…');
  const rp = await descubrir(PRINCIPAL, log);
  const htmlP = await subir('decisiones.html', rp);
  await subir('muestra-scp-746.html', await descubrir(MUESTRA, log));
  if (!RUTA['www.tsj.gob.ve'] && !RUTA['historico.tsj.gob.ve']) console.log('   💡 Si el TSJ no responde: apague el WiFi y use datos móviles venezolanos (Movistar, Digitel o Movilnet).');
  await subir('historico.html', await bajar('https://historico.tsj.gob.ve/'));
  await subir('scp-diciembre.html', await bajar('https://historico.tsj.gob.ve/decisiones/scp/diciembre/'));

  if (htmlP) {
    const todos = enlaces(htmlP, rp.url);
    resumen.push('\n--- ENLACES DE LA PÁGINA DE DECISIONES (' + todos.length + ') ---', ...todos);
    const interesantes = todos.filter(u => {
      try { const h = new URL(u).hostname; if (!esTSJ(h)) return false; } catch (e) { return false; }
      return /decisi|sentenc|resource|p_p_id|fecha|sala|\.js(\?|$)/i.test(u) && !/\/o\/frontend-|\/combo\?|jquery|bootstrap|clay|liferay-amd|\.css/i.test(u);
    }).slice(0, 20);
    let i = 0;
    for (const u of interesantes) {
      i++;
      await subir('extra-' + String(i).padStart(2, '0') + '.txt', await bajar(u), 'URL: ' + u + '\n\n');
    }
  }
  resumen.push('\nNode ' + process.version + ' · ' + os.platform() + ' ' + os.arch());
  const fin = await enviar(clave, { tipo: 'diag', nombre: 'resumen.txt', url: '', contenido: new Date().toISOString() + '\n' + resumen.join('\n') });
  if (fin.status !== 200) { console.log('\n❌ No se pudo enviar el resumen a Firebase: ' + (fin.error || fin.status)); process.exit(1); }
  console.log('\n✅ Diagnóstico enviado. Avísele a Claude que ya terminó.');
}

// ---------- Diagnóstico 2: el servicio WSDecision del calendario ----------
const RECURSO = pid => 'https://www.tsj.gob.ve/es/decisiones?p_p_id=' + pid + '_WAR_NoticiasTsjPorlet612&p_p_lifecycle=2&p_p_state=normal&p_p_mode=view&p_p_cacheability=cacheLevelPage&p_p_col_id=_118_INSTANCE_C808K7b2myu1__column-2&p_p_col_count=2';
const EP = '/services/WSDecision.HTTPEndpoint';
// Distintas formas de pedirle datos al servicio; se queda con la primera que responda JSON.
function formas(metodo, params) {
  const enc = encodeURIComponent, q = o => Object.entries(o).map(([k, v]) => enc(k) + '=' + enc(typeof v === 'string' ? v : JSON.stringify(v))).join('&');
  const form = { 'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8', 'X-Requested-With': 'XMLHttpRequest', 'Accept': 'application/json, text/javascript, */*' };
  const json = { 'Content-Type': 'application/json; charset=UTF-8', 'X-Requested-With': 'XMLHttpRequest', 'Accept': 'application/json, text/javascript, */*' };
  const pid = 'senderSentencias';
  return [
    ['A form server+params JSON', RECURSO(pid), { metodo: 'POST', cabeceras: form, cuerpo: q({ server: { endpoint: EP, method: metodo }, params }) }],
    ['B form plano', RECURSO(pid), { metodo: 'POST', cabeceras: form, cuerpo: q(Object.assign({ endpoint: EP, method: metodo }, params)) }],
    ['C json', RECURSO(pid), { metodo: 'POST', cabeceras: json, cuerpo: JSON.stringify({ server: { endpoint: EP, method: metodo }, params }) }],
    ['D form data=JSON', RECURSO(pid), { metodo: 'POST', cabeceras: form, cuerpo: q({ data: { server: { endpoint: EP, method: metodo }, params } }) }],
    ['E GET plano', RECURSO(pid) + '&' + q(Object.assign({ endpoint: EP, method: metodo }, params)), { cabeceras: form }],
    ['F directo GET', 'https://www.tsj.gob.ve' + EP + metodo + (Object.keys(params).length ? '?' + q(params) : ''), { cabeceras: json }],
    ['G directo POST json', 'https://www.tsj.gob.ve' + EP + metodo, { metodo: 'POST', cabeceras: json, cuerpo: JSON.stringify(params) }],
    ['H directo POST form', 'https://www.tsj.gob.ve' + EP + metodo, { metodo: 'POST', cabeceras: form, cuerpo: q(params) }]
  ];
}
function comoJSON(t) { try { const j = JSON.parse(t.trim()); return j && typeof j === 'object' ? j : null; } catch (e) { return null; } }
async function diag2() {
  const clave = await obtenerClave();
  const p = await enviar(clave, { tipo: 'ping' });
  if (p.status !== 200) { console.log('❌ Firebase no aceptó la conexión: ' + (p.error || p.status)); process.exit(1); }
  const res = [];
  const log = l => { res.push(l); };
  const subirT = async (nombre, url, t) => { const e = await enviar(clave, { tipo: 'diag', nombre, url, contenido: t }); if (e.status !== 200) console.log('   (no se pudo enviar ' + nombre + ': ' + (e.error || e.status) + ')'); };
  console.log('Descargando del TSJ (use datos móviles venezolanos)…');
  const pag = await descubrir('https://www.tsj.gob.ve/es/web/tsj/decisiones', log);
  if (pag.error || pag.status >= 400) { console.log('❌ El TSJ no respondió. ¿Tiene el WiFi apagado?'); }
  const html = texto(pag);
  // Archivos de JavaScript propios del portal (ahí está getDataFromServer)
  const js = enlaces(html, pag.url).filter(u => /NoticiasTsj|TemaPortalTSJ-1\.0\.0\/js\/(main|scripts)|barebone/i.test(u) && /\.js|\.jsp/i.test(u)).slice(0, 6);
  let i = 0;
  for (const u of js) {
    i++; const r = await bajar(u); log('JS ' + u + ' -> ' + (r.error || r.status));
    console.log('📄 js-' + i + ' → ' + (r.error || 'HTTP ' + r.status));
    if (r.buf) await subirT('js-' + i + '.txt', u, 'URL: ' + u + '\n\n' + texto(r));
  }
  const rh = await bajar('https://historico.tsj.gob.ve/decisiones/');
  log('historico/decisiones -> ' + (rh.error || rh.status));
  if (rh.buf) await subirT('historico-decisiones.html', rh.url, texto(rh));

  // Probar el servicio
  console.log('🔌 Probando el servicio de decisiones del TSJ…');
  let forma = null, salas = null;
  for (const [nombre, url, o] of formas('/listSala', {})) {
    const r = await bajar(url, 2, Object.assign({ timeout: 30000 }, o));
    const t = texto(r), j = comoJSON(t);
    log('FORMA ' + nombre + ' -> ' + (r.error || r.status) + ' ' + (t || '').slice(0, 300).replace(/\s+/g, ' '));
    if (j && j.coleccion) { forma = nombre; salas = j; console.log('   ✔ Respondió con la forma ' + nombre); break; }
  }
  if (!forma) console.log('   ✖ Ninguna forma respondió (lo estudiaré con el JavaScript descargado).');
  if (salas) {
    await subirT('ws-listSala.json', '', JSON.stringify(salas, null, 1));
    const lista = [].concat(salas.coleccion.SALA || []);
    const buscar = re => lista.find(x => re.test(String(x.SSALADESCRIPCIONCORTO || '') + ' ' + String(x.SSALADESCRIPCION || '')));
    const usar = async (metodo, params) => {
      const f = formas(metodo, params).find(x => x[0] === forma);
      const r = await bajar(f[1], 2, Object.assign({ timeout: 30000 }, f[2]));
      const j = comoJSON(texto(r)); log(metodo + ' ' + JSON.stringify(params) + ' -> ' + (r.error || r.status) + (j ? ' JSON' : ' ' + texto(r).slice(0, 200)));
      return j;
    };
    for (const [corto, re] of [['scp', /casaci[oó]n penal/i], ['scon', /constitucional/i]]) {
      const sala = buscar(re);
      if (!sala) { log('No encontré la sala ' + corto); continue; }
      const anos = await usar('/listAnoBySala', { SSALAID: sala.SSALAID });
      if (anos) await subirT('ws-' + corto + '-anos.json', '', JSON.stringify(anos, null, 1));
      const dias = await usar('/listDayByAnoSala', { SALA: sala.SSALAID, ANO: '2026' });
      if (dias) {
        await subirT('ws-' + corto + '-dias2026.json', '', JSON.stringify(dias, null, 1));
        const d = [].concat((dias.coleccion || {}).DIA || []);
        const ultimo = d[d.length - 1];
        if (ultimo) {
          const dec = await usar('/listDecisionByFechaSala', { FECHA: ultimo.FECHA, SALA: sala.SSALAID });
          if (dec) await subirT('ws-' + corto + '-decisiones.json', '', JSON.stringify(dec, null, 1));
        }
      }
      console.log('   📚 ' + corto + ': listo');
    }
  }
  res.push('\nNode ' + process.version + ' · galletas: ' + Object.keys(GALLETAS).join(','));
  const fin = await enviar(clave, { tipo: 'diag', nombre: 'resumen2.txt', url: '', contenido: new Date().toISOString() + '\n' + res.join('\n') });
  if (fin.status !== 200) { console.log('\n❌ No se pudo enviar el resumen: ' + (fin.error || fin.status)); process.exit(1); }
  console.log('\n✅ Diagnóstico 2 enviado. Avísele a Claude que ya terminó.');
}

// ---------- Recolección diaria: Casación Penal y Sala Constitucional desde 2026 ----------
const P = 'https://www.tsj.gob.ve/es/decisiones?p_p_id=';
const PORTLET = {
  '/listSala': P + 'senderSentencias_WAR_NoticiasTsjPorlet612&p_p_lifecycle=2&p_p_state=normal&p_p_mode=view&p_p_cacheability=cacheLevelPage&p_p_col_id=_118_INSTANCE_C808K7b2myu1__column-1&p_p_col_count=1',
  '/listAnoBySala': P + 'receiverSentencia_WAR_NoticiasTsjPorlet612&p_p_lifecycle=2&p_p_state=normal&p_p_mode=view&p_p_cacheability=cacheLevelPage&p_p_col_id=_118_INSTANCE_C808K7b2myu1__column-2&p_p_col_count=2',
  '/listDayByAnoSala': P + 'displaySentencias_WAR_NoticiasTsjPorlet612&p_p_lifecycle=2&p_p_state=normal&p_p_mode=view&p_p_cacheability=cacheLevelPage&p_p_col_id=_118_INSTANCE_C808K7b2myu1__column-2&p_p_col_pos=1&p_p_col_count=2',
  '/listDecisionByFechaSala': P + 'displayListaDecision_WAR_NoticiasTsjPorlet612&p_p_lifecycle=2&p_p_state=normal&p_p_mode=view&p_p_cacheability=cacheLevelPage&p_p_col_id=column-1&p_p_col_pos=1&p_p_col_count=2'
};
const SALAS_TSJ = [['scp', /casaci[oó]n\s+penal/i, 'Sala de Casación Penal'], ['scon', /constitucional/i, 'Sala Constitucional']];
const ANO_INICIO = 2026;
const espera = ms => new Promise(r => setTimeout(r, ms));
// Ritmo respetuoso con el servidor del TSJ (para que su cortafuegos no bloquee la conexión)
const PAUSA_SENTENCIA = Math.max(5000, +process.env.TSJ_PAUSA || 0), PAUSA_DIA = 8000, PAUSA_CONSULTA = 3000;
// ¿El cortafuegos del TSJ bloqueó la conexión? (página de Fortinet, 403 o 429)
const esBloqueo = r => r && !r.error && (r.status === 403 || r.status === 429 || /fortinet|fortiguard|blocked because|web page blocked|access denied/i.test(texto(r).slice(0, 6000)));
class Bloqueo extends Error { }
class Corte extends Error { }   // el TSJ dejó de responder varias veces seguidas
// Conexión inestable: hasta 3 intentos con espera creciente antes de dejar una sentencia para después
async function bajarConPaciencia(url) {
  let r;
  for (let i = 1; i <= 3; i++) {
    const ip = r && /ENOTFOUND|EAI_AGAIN/.test(r.error || '') && IPS[new URL(url).hostname];
    r = await bajar(url, 3, ip ? { timeout: 60000, ip } : { timeout: 60000 });
    if (!r.error && r.status < 500) return r;
    if (i < 3) await espera(15000 * i);
  }
  return r;
}
// Sentencias ya guardadas desde este equipo: si un día quedó a medias, no se vuelven a pedir al TSJ
const ARCH_HECHAS = path.join(os.homedir(), '.tsj-hechas');
const HECHAS = new Set((() => { try { return fs.readFileSync(ARCH_HECHAS, 'utf8').split('\n').filter(Boolean); } catch (e) { return []; } })());
function marcarHecha(k) { HECHAS.add(k); try { fs.appendFileSync(ARCH_HECHAS, k + '\n'); } catch (e) { } }
function avisoBloqueo() {
  console.log('\n⛔ El cortafuegos del TSJ bloqueó la conexión por un tiempo (demasiadas descargas seguidas).');
  console.log('   Lo que ya se descargó quedó guardado. Me detuve para no empeorar el bloqueo.');
  console.log('   Espere unas horas (o hasta mañana), verifique en Chrome que www.tsj.gob.ve abra normal,');
  console.log('   y vuelva a pegar el mismo comando: seguirá donde quedó.');
}
const lista = x => x == null ? [] : [].concat(x);

// Igual que la página del TSJ (jQuery): GET con server[endpoint], server[method] y los parámetros
async function ws(metodo, params) {
  const enc = encodeURIComponent;
  const q = ['server%5Bendpoint%5D=' + enc(EP), 'server%5Bmethod%5D=' + enc(metodo)]
    .concat(Object.entries(params || {}).map(([k, v]) => enc(k) + '=' + enc(v)), ['_=' + Date.now()]).join('&');
  for (let intento = 1; intento <= 3; intento++) {
    const r = await bajar(PORTLET[metodo] + '&' + q, 3, { cabeceras: { 'X-Requested-With': 'XMLHttpRequest', 'Accept': 'application/json, text/javascript, */*; q=0.01', 'Referer': 'https://www.tsj.gob.ve/es/web/tsj/decisiones' }, timeout: 45000 });
    if (esBloqueo(r)) throw new Bloqueo('bloqueo');
    const j = !r.error && r.status === 200 ? comoJSON(texto(r)) : null;
    if (j && j.coleccion) return j.coleccion;
    if (j && Object.keys(j).length === 0) return {};
    if (intento === 3) throw new Error(metodo + ': ' + (r.error || 'HTTP ' + r.status + ' ' + texto(r).slice(0, 120).replace(/\s+/g, ' ')));
    await espera(5000 * intento);
  }
}

// HTML de Word -> texto plano con párrafos
const ENT = { nbsp: ' ', amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", aacute: 'á', eacute: 'é', iacute: 'í', oacute: 'ó', uacute: 'ú', Aacute: 'Á', Eacute: 'É', Iacute: 'Í', Oacute: 'Ó', Uacute: 'Ú', ntilde: 'ñ', Ntilde: 'Ñ', uuml: 'ü', Uuml: 'Ü', ordm: 'º', ordf: 'ª', laquo: '«', raquo: '»', ldquo: '“', rdquo: '”', lsquo: '‘', rsquo: '’', ndash: '–', mdash: '—', hellip: '…', deg: '°', sect: '§', iquest: '¿', iexcl: '¡', middot: '·', bull: '•', copy: '©', reg: '®', shy: '' };
function aTexto(html) {
  return String(html)
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<(head|script|style|xml)[\s\S]*?<\/\1>/gi, ' ')
    .replace(/[\r\n]+/g, ' ')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|tr|h\d|li|table|blockquote)>/gi, '\n')
    .replace(/<\/t[dh]>/gi, '\t')
    .replace(/<[^>]+>/g, '')
    .replace(/&#x([0-9a-f]+);/gi, (m, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (m, d) => String.fromCodePoint(+d))
    .replace(/&([a-z]+);/gi, (m, n) => ENT[n] != null ? ENT[n] : m)
    .replace(/\u00a0/g, ' ')
    .split('\n').map(l => l.replace(/[ \t]+/g, ' ').trim()).join('\n')
    .replace(/\n{3,}/g, '\n\n').trim();
}

async function recolectar(maximo, soloAno) {
  const clave = await obtenerClave();
  const p = await enviar(clave, { tipo: 'ping' });
  if (p.status !== 200) {
    console.log('❌ Firebase no aceptó la conexión: ' + (p.error || p.status));
    if (!p.status) console.log('   📵 Este equipo no tiene Internet en este momento. Revise la conexión y pruebe otra vez.');
    if (p.status === 403) { try { fs.unlinkSync(ARCH_CLAVE); } catch (e) { } console.log('   Vuelva a ejecutar y pegue la clave nueva del panel.'); }
    process.exit(1);
  }
  console.log('✅ Firebase OK. Conectando con el TSJ…');
  const pag = await descubrir('https://www.tsj.gob.ve/es/web/tsj/decisiones', () => { });
  if (esBloqueo(pag)) { avisoBloqueo(); process.exit(1); }
  if (pag.error || pag.status >= 400) { console.log('❌ El TSJ no respondió. Apague el WiFi y use datos móviles venezolanos.'); process.exit(1); }
  console.log('🐢 Modo pausado: unos ' + Math.round(PAUSA_SENTENCIA / 1000) + ' segundos entre sentencias, para no saturar al TSJ.');
  try { return await recolectarSalas(clave, maximo, soloAno); }
  catch (e) {
    if (e instanceof Bloqueo) { avisoBloqueo(); process.exit(1); }
    if (e instanceof Corte) { console.log('\n📡 La conexión con el TSJ está muy inestable. Me detuve: lo descargado quedó guardado y lo demás se reintenta la próxima vez.'); process.exit(1); }
    throw e;
  }
}
async function recolectarSalas(clave, maximo, soloAno) {

  const salas = lista((await ws('/listSala', {})).SALA);
  const anoActual = new Date().getFullYear();
  let enviadas = 0, nuevas = 0, errores = 0, quedan = 0, seguidas = 0;
  for (const [corto, re, nombre] of SALAS_TSJ) {
    const sala = salas.find(x => re.test(String(x.SSALADESCRIPCIONCORTO || '') + ' ' + String(x.SSALADESCRIPCION || '')));
    if (!sala) { console.log('⚠️  No encontré la ' + nombre + ' en el TSJ.'); errores++; continue; }
    console.log('\n📚 ' + nombre);
    let fechas = [];
    const desde = soloAno || ANO_INICIO, hasta = soloAno || anoActual;
    for (let a = desde; a <= hasta; a++) {
      const dias = lista((await ws('/listDayByAnoSala', { SALA: sala.SSALAID, ANO: String(a) })).DIA);
      await espera(PAUSA_CONSULTA);
      fechas = fechas.concat(dias.map(d => String(d.FECHA || '').trim()).filter(Boolean));
    }
    // Las más recientes primero
    const clave2 = f => f.split('/').reverse().join('');
    fechas = [...new Set(fechas)].sort((x, y) => clave2(y).localeCompare(clave2(x)));
    const pend = await enviar(clave, { tipo: 'pendientes', sala: corto, fechas });
    const pendientes = pend.pendientes || [];
    console.log('   ' + fechas.length + ' días con sentencias en ' + desde + (hasta > desde ? '-' + hasta : '') + '; faltan ' + pendientes.length + '.');
    for (const fecha of pendientes) {
      if (enviadas >= maximo) { quedan++; continue; }
      let sents;
      try { sents = lista((await ws('/listDecisionByFechaSala', { FECHA: fecha, SALA: sala.SSALAID })).SENTENCIA); }
      catch (e) { if (e instanceof Bloqueo) throw e; console.log('   ⚠️  ' + fecha + ': ' + e.message); errores++; continue; }
      let okDia = true;
      for (const s of sents) {
        const doc = String(s.SSENTNOMBREDOC || '').trim();
        if (!doc || doc === 'null') continue;
        const url = 'https://historico.tsj.gob.ve/decisiones/' + String(s.SSALADIR || corto).trim() + '/' + String(s.NOMBREMES || '').trim() + '/' + doc;
        const k = corto + '/' + doc;
        if (HECHAS.has(k)) continue;
        const r = await bajarConPaciencia(url);
        if (esBloqueo(r)) throw new Bloqueo('bloqueo');
        if (r.error || r.status !== 200) { console.log('   ⚠️  Sentencia ' + s.SSENTNUMERO + ': ' + (r.error || 'HTTP ' + r.status)); okDia = false; errores++; if (r.error || r.status >= 500) { if (++seguidas >= 4) throw new Corte('corte'); } await espera(PAUSA_SENTENCIA); continue; }
        seguidas = 0;
        const t = aTexto(texto(r));
        const e = await enviar(clave, {
          tipo: 'sentencia', sala: corto, texto: t,
          meta: { doc, fecha: s.DSENTFECHA || fecha, numero: s.SSENTNUMERO, expediente: s.SSENTEXPEDIENTE, procedimiento: s.SPROCDESCRIPCION, partes: typeof s.SSENTPARTES === 'string' ? s.SSENTPARTES : '', decision: s.SSENTDECISION, ponente: s.SPONENOMBRE, dir: s.SSALADIR, mes: String(s.NOMBREMES || '').trim() }
        });
        if (e.status !== 200) { console.log('   ⚠️  No se pudo guardar la sentencia ' + s.SSENTNUMERO + ': ' + (e.error || e.status)); okDia = false; errores++; continue; }
        marcarHecha(k);
        enviadas++; if (e.nueva) nuevas++;
        console.log('   ✔ ' + fecha + ' · Sent. ' + s.SSENTNUMERO + ' · ' + String(s.SPROCDESCRIPCION || '').slice(0, 40));
        await espera(PAUSA_SENTENCIA);
      }
      if (okDia) await enviar(clave, { tipo: 'diaListo', sala: corto, fecha, total: sents.length });
      await espera(PAUSA_DIA);
    }
  }
  console.log('\n✅ Listo: ' + nuevas + ' sentencias nuevas (' + enviadas + ' enviadas).' + (errores ? ' ⚠️ ' + errores + ' con problemas (se reintentan la próxima vez).' : ''));
  if (quedan) console.log('ℹ️  Quedan ' + quedan + ' días por descargar. Ejecute otra vez: node ~/tsj.js' + (soloAno ? ' año ' + soloAno + ' ' + maximo : ''));
}

(async () => {
  const modo = (process.argv[2] || 'recolectar').toLowerCase();
  if (modo === 'recolectar' || /^\d+$/.test(modo)) return recolectar(/^\d+$/.test(modo) ? +modo : 150);
  if (/^a(ñ|n|ni)o$/.test(modo)) {   // node tsj.js año 2025 [máximo]
    const ano = parseInt(process.argv[3], 10), max = parseInt(process.argv[4], 10) || 150;
    if (!(ano >= 2000 && ano <= new Date().getFullYear())) { console.log('Indique el año, por ejemplo: node ~/tsj.js año 2025 2000'); return; }
    console.log('📅 Descargando solo el año ' + ano + ' (máx. ' + max + ' sentencias).');
    return recolectar(max, ano);
  }
  if (modo === 'clave') { await obtenerClave(true); console.log('✅ Clave guardada.'); return; }
  if (modo === 'diag') return diag();
  if (modo === 'diag2') return diag2();
  console.log('Modo desconocido. Use: node tsj.js   (o: diag, diag2, clave)');
})().catch(e => { console.log('❌ Error: ' + (e && e.message || e)); process.exit(1); });
