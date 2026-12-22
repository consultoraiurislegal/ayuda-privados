#!/usr/bin/env node
// ===== Recolector de jurisprudencia del TSJ (para Termux en Android) =====
// El TSJ solo abre con conexión venezolana (datos móviles Movistar, Digitel, Movilnet).
// Este programa descarga páginas PÚBLICAS del TSJ y las envía a Firebase
// (Jurisprudencia Iuris). No lee nada más del teléfono.
//
// Uso:   node tsj.js diag     -> diagnóstico (para estudiar cómo publica el TSJ)
//        node tsj.js clave    -> cambiar la clave guardada
'use strict';
const https = require('https'), http = require('http'), fs = require('fs'), path = require('path'), os = require('os'), readline = require('readline');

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

// Descarga con redirecciones. Los certificados del TSJ a veces vienen incompletos:
// solo para *.tsj.gob.ve (páginas públicas) se acepta el certificado tal cual.
function bajar(url, saltos = 5) {
  return new Promise(resolve => {
    let u;
    try { u = new URL(url); } catch (e) { return resolve({ url, error: 'dirección inválida' }); }
    const mod = u.protocol === 'http:' ? http : https;
    const req = mod.get(u, {
      headers: { 'User-Agent': AGENTE, 'Accept': 'text/html,application/xhtml+xml,*/*', 'Accept-Language': 'es-VE,es;q=0.9' },
      rejectUnauthorized: !esTSJ(u.hostname),
      timeout: 60000
    }, res => {
      if ([301, 302, 303, 307, 308].includes(res.statusCode) && res.headers.location && saltos > 0) {
        res.resume();
        return resolve(bajar(new URL(res.headers.location, u).toString(), saltos - 1));
      }
      const partes = [];
      res.on('data', d => partes.push(d));
      res.on('end', () => resolve({ url, status: res.statusCode, headers: res.headers, buf: Buffer.concat(partes) }));
      res.on('error', e => resolve({ url, error: e.message }));
    });
    req.on('timeout', () => req.destroy(new Error('tardó demasiado (más de 60 s)')));
    req.on('error', e => resolve({ url, error: e.code || e.message }));
  });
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
  console.log('Descargando del TSJ (use datos móviles venezolanos)…');
  const rp = await bajar(PRINCIPAL);
  const htmlP = await subir('decisiones.html', rp);
  if (rp.error || rp.status >= 400) console.log('   💡 Si el TSJ no responde: apague el WiFi y use datos móviles venezolanos (Movistar, Digitel o Movilnet).');
  await subir('historico.html', await bajar('https://historico.tsj.gob.ve/'));
  await subir('scp-diciembre.html', await bajar('https://historico.tsj.gob.ve/decisiones/scp/diciembre/'));
  await subir('muestra-scp-746.html', await bajar('https://historico.tsj.gob.ve/decisiones/scp/diciembre/359082-746-141226-2026-E26-855.HTML'));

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
  await enviar(clave, { tipo: 'diag', nombre: 'resumen.txt', url: '', contenido: new Date().toISOString() + '\n' + resumen.join('\n') });
  console.log('\n✅ Diagnóstico enviado. Avísele a Claude que ya terminó.');
}

(async () => {
  const modo = (process.argv[2] || 'diag').toLowerCase();
  if (modo === 'clave') { await obtenerClave(true); console.log('✅ Clave guardada.'); return; }
  if (modo === 'diag') return diag();
  console.log('Modo desconocido. Use: node tsj.js diag');
})().catch(e => { console.log('❌ Error: ' + (e && e.message || e)); process.exit(1); });
