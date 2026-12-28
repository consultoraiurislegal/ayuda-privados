// ===== Recolector del TSJ para una PC con Windows 7 (Node 13.14, 32 o 64 bits) =====
//   node tsj-pc.js instalar   (como administrador) deja todo listo y arrancando solo
//   node tsj-pc.js probar     baja 3 sentencias para comprobar
//   node tsj-pc.js estado     muestra cómo va
//   node tsj-pc.js max 200    cambia el máximo diario (tope 300)
//   node tsj-pc.js quitar     (como administrador) quita el arranque automático
// Windows lo llama al encender y cada hora; aquí se decide si toca descargar:
// respeta el máximo del día aunque se vaya la luz y, si el TSJ bloquea, espera 24 horas.
'use strict';
const fs = require('fs'), path = require('path'), https = require('https'), net = require('net'), cp = require('child_process');
const DIR = process.env.TSJ_DIR || __dirname, WIN = process.platform === 'win32';
const F = n => path.join(DIR, n), RECO = F('recolector.js'), ESTADO = F('estado.json'), LOG = F('registro.txt');
const URL_RECO = 'https://raw.githubusercontent.com/consultoraiurislegal/ayuda-privados/a420f8fed73580129944ebf5025e207d0dabdfe8/herramientas/recolector-tsj.js';
const PAUSA = process.env.TSJ_PAUSA || '45000', HORA = 3600e3;
const ENV = Object.assign({}, process.env, { USERPROFILE: DIR, HOME: DIR, TSJ_PAUSA: PAUSA });   // la clave queda en esta carpeta
const hoy = () => { const d = new Date(); return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); };

function leer() {
  let e = {};
  try { e = JSON.parse(fs.readFileSync(ESTADO, 'utf8')); } catch (x) { try { e = JSON.parse(fs.readFileSync(ESTADO + '.bak', 'utf8')); } catch (y) { } }
  e = Object.assign({ max: 100, ano: 2025, anoListo: false, fecha: '', bajadas: 0, fallos: 0, total: 0, esperar: 0, motivo: '' }, e);
  if (e.fecha !== hoy()) { e.fecha = hoy(); e.bajadas = 0; e.fallos = 0; e.diaListo = false; }
  return e;
}
function guardar(e) {   // con copia: un corte de luz a mitad de escritura no pierde la cuenta
  const t = JSON.stringify(e, null, 1);
  fs.writeFileSync(ESTADO + '.tmp', t); fs.renameSync(ESTADO + '.tmp', ESTADO); fs.writeFileSync(ESTADO + '.bak', t);
}
function log(t) {
  const l = new Date().toLocaleString() + '  ' + t;
  console.log(l);
  try { if (fs.existsSync(LOG) && fs.statSync(LOG).size > 2e6) fs.renameSync(LOG, F('registro-anterior.txt')); fs.appendFileSync(LOG, l + '\r\n'); } catch (e) { }
}
function bajarReco() {
  return new Promise((ok, mal) => https.get(URL_RECO, r => {
    if (r.statusCode !== 200) return mal(new Error('GitHub respondió ' + r.statusCode));
    const p = []; r.on('data', d => p.push(d)); r.on('end', () => { const b = Buffer.concat(p); if (!/recolectarSalas/.test(b)) return mal(new Error('descarga incompleta')); fs.writeFileSync(RECO, b); ok(); }); r.on('error', mal);
  }).on('error', mal));
}
// Solo una copia a la vez (la tarea de cada hora no se monta sobre la que ya trabaja)
const unica = () => new Promise(ok => { const s = net.createServer(); s.on('error', () => ok(false)); s.listen(+process.env.TSJ_PUERTO || 47613, '127.0.0.1', () => { s.unref(); ok(true); }); });

function descargar(args, e) {
  return new Promise(ok => {
    const h = cp.spawn(process.execPath, [RECO].concat(args), { env: ENV, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    let resto = '', seguidos = 0, r = { bloqueo: false, sinTSJ: false, clave: false, red: false, listo: false, quedan: false, cortado: false };
    const linea = l => {
      if (!l.trim()) return;
      log('   ' + l.trim());
      if (/✔ \d+\/\d+\/\d+ · Sent/.test(l)) { e.bajadas++; e.total++; seguidos = 0; guardar(e); }
      else if (/⚠️/.test(l) && ++seguidos >= 4) { r.cortado = true; h.kill(); }   // no insistir si el TSJ deja de responder
      if (/bloqueó/.test(l)) r.bloqueo = true;
      if (/El TSJ no respondió/.test(l)) r.sinTSJ = true;
      if (/clave del recolector|clave nueva del panel/.test(l)) r.clave = true;
      if (/Firebase no aceptó/.test(l)) r.red = true;
      if (/✅ Listo:/.test(l)) r.listo = !/con problemas/.test(l);
      if (/Quedan \d+ días/.test(l)) r.quedan = true;
    };
    const dec = new (require('string_decoder').StringDecoder)('utf8');
    h.stdout.on('data', d => { resto += dec.write(d); const p = resto.split('\n'); resto = p.pop(); p.forEach(linea); });
    h.stderr.on('data', d => log('   ' + String(d).trim()));
    h.on('close', c => { linea(resto); r.codigo = c; ok(r); });
  });
}

async function trabajar(max) {
  if (!(await unica())) return console.log('Ya hay una descarga en marcha.');
  if (new Date().getFullYear() < 2026) return log('La fecha de Windows está mal. Corríjala (quizá hay que cambiar la pila de la placa).');
  if (!fs.existsSync(F('.tsj-clave'))) return log('Falta la clave. Ejecute: node tsj-pc.js instalar');
  const e = leer();
  if (e.esperar - Date.now() > 48 * HORA) e.esperar = 0;   // el reloj estuvo mal
  if (Date.now() < e.esperar) return console.log('En espera hasta ' + new Date(e.esperar).toLocaleString() + ' (' + e.motivo + ').');
  if (e.diaListo && !max) return console.log('Por hoy ya está todo.');
  const faltan = Math.min(e.max - e.bajadas, max || 1e9);
  if (faltan <= 0) return console.log('Por hoy ya está: ' + e.bajadas + ' de ' + e.max + '.');
  if (!fs.existsSync(RECO)) await bajarReco();
  log('Comienzo: hasta ' + faltan + ' sentencias (' + (e.anoListo ? 'las nuevas' : 'año ' + e.ano) + ').');
  const r = await descargar(e.anoListo ? [String(faltan)] : ['ano', String(e.ano), String(faltan)], e);
  const espera = (h, m) => { e.esperar = Date.now() + h * HORA; e.motivo = m; log(m + '. Espero ' + h + ' horas.'); };
  if (r.bloqueo || r.cortado) espera(24, r.bloqueo ? 'El TSJ bloqueó la conexión' : 'El TSJ dejó de responder a mitad de la descarga');
  else if (r.clave) espera(1, 'La clave no sirve: ejecute otra vez "node tsj-pc.js instalar"');
  else if (r.red) log('Sin Internet o Firebase no responde. Se reintenta en la próxima hora.');
  else if (r.sinTSJ) { e.fallos++; espera(e.fallos >= 2 ? 24 : 4, 'El TSJ no abre'); }
  else if (r.codigo) { e.fallos++; espera(e.fallos >= 2 ? 24 : 4, 'La descarga terminó con un error'); }
  else if (r.listo && !r.quedan && !max) { if (e.anoListo) e.diaListo = true; else { e.anoListo = true; log('¡Año ' + e.ano + ' completo! Desde ahora solo bajo las nuevas.'); } }
  guardar(e);
  log('Hoy: ' + e.bajadas + ' de ' + e.max + '. Total desde esta PC: ' + e.total + '.');
}

function cmd(c, opcional) {
  if (!WIN) return console.log('  [Windows] ' + c);
  const r = cp.spawnSync(c, { shell: true, stdio: 'ignore' });
  console.log((r.status === 0 ? '  OK    ' : opcional ? '  aviso ' : '  FALLO ') + c);
  return r.status === 0;
}
async function instalar() {
  if (WIN && cp.spawnSync('net session', { shell: true, stdio: 'ignore' }).status !== 0) return console.log('Abra "cmd" con clic derecho > Ejecutar como administrador, y repita.');
  if (/\s/.test(DIR)) return console.log('Ponga este archivo en C:\\TSJ (sin espacios en la ruta) y repita.');
  console.log('1) Descargando el recolector...'); await bajarReco();
  console.log('2) Clave del recolector (la misma del telefono):');
  cp.spawnSync(process.execPath, [RECO, 'clave'], { env: ENV, stdio: 'inherit' });
  if (!fs.existsSync(F('.tsj-clave'))) return console.log('No se guardo la clave. Repita la instalacion.');
  const e = leer(); if (/clave/.test(e.motivo)) { e.esperar = 0; e.motivo = ''; } guardar(e);   // clave corregida: sin espera
  console.log('3) Arranque automatico (sin iniciar sesion):');
  fs.writeFileSync(F('tsj.cmd'), '@echo off\r\n"' + process.execPath + '" "' + path.join(DIR, 'tsj-pc.js') + '" diario\r\n');
  const a = cmd('schtasks /create /f /tn TSJ-encender /tr "' + F('tsj.cmd') + '" /sc onstart /delay 0005:00 /ru SYSTEM');
  const b = cmd('schtasks /create /f /tn TSJ-cada-hora /tr "' + F('tsj.cmd') + '" /sc hourly /ru SYSTEM');
  console.log('4) Que no se duerma ni se quede en la reparacion tras un corte de luz:');
  cmd('powercfg -change -standby-timeout-ac 0', 1); cmd('powercfg -change -hibernate-timeout-ac 0', 1); cmd('powercfg -h off', 1);
  cmd('bcdedit /set {default} bootstatuspolicy ignoreallfailures', 1);
  console.log(a !== false && b !== false ? '\nINSTALADO. Ahora: node tsj-pc.js probar' : '\nHUBO UN FALLO en el arranque automatico: copie esta pantalla.');
}
function estado() {
  const e = leer();
  console.log('Hoy: ' + e.bajadas + ' de ' + e.max + '\nTotal desde esta PC: ' + e.total + '\nBajando: ' + (e.anoListo ? 'solo las nuevas' : 'año ' + e.ano) + (Date.now() < e.esperar ? '\nEn espera hasta ' + new Date(e.esperar).toLocaleString() + ': ' + e.motivo : ''));
  try { console.log('\nUltimas lineas:\n' + fs.readFileSync(LOG, 'utf8').trim().split(/\r?\n/).slice(-12).join('\n')); } catch (x) { console.log('\nTodavia no hay registro.'); }
}
(async () => {
  const m = process.argv[2] || 'estado';
  if (m === 'instalar') return instalar();
  if (m === 'probar') return trabajar(3);
  if (m === 'diario') return trabajar();
  if (m === 'max') { const e = leer(), n = parseInt(process.argv[3], 10); if (!(n >= 1 && n <= 300)) return console.log('Indique un numero de 1 a 300.'); e.max = n; guardar(e); return console.log('Maximo diario: ' + n); }
  if (m === 'quitar') { cmd('schtasks /delete /f /tn TSJ-encender'); cmd('schtasks /delete /f /tn TSJ-cada-hora'); return; }
  estado();
})().catch(e => { log('Error: ' + (e && e.message || e)); process.exitCode = 1; });
