// FUERO · derecho penal venezolano en lecciones cortas (consultoraiuris.web.app/fuero/)
// Un curso por nivel (cero, estudiante, abogado). El contenido sale de la misma base que la Escuela:
//   1) fuentes: artículos vigentes (juris/leyes) + sentencias (juris/sentencias), sin IA
//   2) borrador: la IA redacta ejercicios SOLO con esas fuentes; el programa descarta los que no
//      citen una fuente existente o completen una frase que no esté literal en la fuente
//   3) la administradora corrige y publica. Los alumnos solo ven lo publicado.
// Datos (solo accesibles por estas funciones):
//   fuero/fuentes/{m}/{l}              fuero/lecciones/{nivel}/{m}/{l}/{borrador, publicada}
//   fuero/estado|publicadas/{nivel}/{m}/{l} = t
//   fuero/usuarios/{uid}/{ perfil, progreso/{nivel}/{m}/{l}, fallos/{nivel}/{m~l~k} }
const { NIVELES } = require('./fuero-plan');
const META = 40;                     // puntos por día sugeridos
const VIEJA = 30 * 86400000;         // las fuentes se renuevan al mes
const T = (v, n) => String(v == null ? '' : v).replace(/[\u0000-\u0008\u000b-\u001f]/g, ' ').trim().slice(0, n);
const lista = a => Array.isArray(a) ? a : a && typeof a === 'object' ? Object.values(a) : [];
const plano = s => String(s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9ñ]+/g, ' ').trim();
const diaVE = (t = Date.now()) => new Date(t - 4 * 3600000).toISOString().slice(0, 10);
const refsDe = s => [...new Set((String(s || '').match(/\[[LS]\d{1,2}\]/g) || []).map(x => x.slice(1, -1)))];

function limpiarEjercicio(e) {
  e = e || {};
  const r = { t: T(e.t, 8), p: T(e.p, 700), por: T(e.por, 900) };
  if (r.t === 'vf') r.ok = e.ok === true;
  else if (r.t === 'par') r.pares = lista(e.pares).slice(0, 4).map(x => [T(lista(x)[0], 90), T(lista(x)[1], 160)]);
  else { r.op = lista(e.op).slice(0, 4).map(x => T(x, 260)); r.ok = Number.isInteger(e.ok) ? e.ok : -1; }
  if (r.t === 'caso') r.hechos = T(e.hechos, 1200);
  return r;
}
// Motivo por el que un ejercicio no sirve ('' = está bien)
function problema(e, f, crudo) {
  if (!['op', 'vf', 'par', 'hueco', 'caso'].includes(e.t)) return 'tipo desconocido';
  if (!e.p) return 'falta el enunciado';
  if (!e.por) return 'falta la explicación';
  if (e.t === 'vf') { if (crudo && typeof crudo.ok !== 'boolean') return 'falta indicar si es verdadero o falso'; }
  else if (e.t === 'par') {
    if (e.pares.length < 3 || e.pares.some(x => !x[0] || !x[1])) return 'se necesitan 3 o 4 parejas completas';
    if ([0, 1].some(i => new Set(e.pares.map(x => plano(x[i]))).size < e.pares.length)) return 'hay parejas repetidas';
  } else {
    if (e.op.length < 2 || e.op.some(x => !x)) return 'faltan opciones';
    if (new Set(e.op.map(plano)).size < e.op.length) return 'hay opciones repetidas';
    if (!(e.ok >= 0 && e.ok < e.op.length)) return 'falta marcar la opción correcta';
    if (e.t === 'caso' && !e.hechos) return 'faltan los hechos del caso';
  }
  const refs = refsDe(e.por), arts = lista(f.arts), sents = lista(f.sents);
  if (!refs.length) return 'la explicación no cita ninguna fuente';
  for (const r of refsDe([e.p, e.hechos, e.por].join(' '))) {
    if (r[0] === 'L' ? !arts.some(a => a.ref === r && a.texto) : !sents.some(s => s.ref === r)) return 'cita ' + r + ', que no está en las fuentes';
  }
  if (e.t === 'hueco') {
    if (e.p.split('___').length !== 2) return 'la frase debe tener un solo espacio ___';
    const frase = plano(e.p.replace('___', ' ' + e.op[e.ok] + ' ').replace(/\[[LS]\d{1,2}\]/g, ' '));
    const textos = refs.map(r => { const a = arts.find(x => x.ref === r), s = sents.find(x => x.ref === r); return plano(a ? a.texto : s ? lista(s.criterio).join(' ') : ''); });
    if (!textos.some(x => (' ' + x + ' ').includes(' ' + frase + ' '))) return 'la frase no coincide literalmente con la fuente citada';
  }
  return '';
}
function revisar(c, f) {
  c = c || {};
  const buenos = [], malos = [];
  lista(c.ejercicios).slice(0, 14).forEach((x, i) => {
    const e = limpiarEjercicio(x), m = problema(e, f, x);
    if (m) malos.push({ n: i + 1, motivo: m, p: e.p.slice(0, 120) }); else buenos.push(e);
  });
  return { contenido: { idea: T(c.idea, 700), ejercicios: buenos }, malos };
}

const instrucciones = nivel => `Usted diseña lecciones de una aplicación para aprender derecho penal venezolano con ejercicios breves, en el teléfono.
ALUMNO: ${NIVELES[nivel].alumno}

REGLAS OBLIGATORIAS
1. Use SOLO las FUENTES: artículos [L1], [L2]… y sentencias [S1], [S2]… No afirme de memoria lo que dice una ley o sentencia. Nunca invente artículos, números de sentencia, fechas ni citas.
2. Toda explicación ("por") termina citando al menos una fuente entre corchetes, por ejemplo [L1]. No cite un artículo que figure como NO CARGADO.
3. Una sola respuesta debe ser correcta sin discusión, y las incorrectas deben serlo claramente según las fuentes. Si las sentencias se contradicen, no pregunte sobre ese punto.
4. Solo la Sala Constitucional fija criterios vinculantes, y solo cuando la fuente dice VINCULANTE.
5. No pida cálculos de penas ni de fechas. No pregunte por números de artículo sueltos.
6. En los casos use solo iniciales o nombres ficticios y ningún detalle gráfico. No revele la respuesta en el enunciado ni mencione letras de opción.
7. Español de Venezuela, trato de "tú", cercano y preciso. Enunciados de menos de 200 caracteres (los hechos de un caso, menos de 500).

Responda ÚNICAMENTE con un objeto JSON válido:
{ "idea": "lo esencial de la lección en 2 o 3 frases, con su cita",
  "ejercicios": [
   {"t":"op","p":"pregunta","op":["…","…","…","…"],"ok":0,"por":"por qué, con cita [L1]"},
   {"t":"vf","p":"afirmación","ok":true,"por":"… [L1]"},
   {"t":"par","p":"Une cada concepto con su significado","pares":[["concepto","significado"],["…","…"],["…","…"]],"por":"… [L1]"},
   {"t":"hueco","p":"frase copiada LITERALMENTE de la fuente con ___ en lugar de una o pocas palabras","op":["…","…","…"],"ok":1,"por":"… [L1]"},
   {"t":"caso","hechos":"situación breve","p":"¿…?","op":["…","…","…"],"ok":2,"por":"… [S1]"} ] }
Escriba exactamente 10 ejercicios: 3 "op", 2 "vf", 1 "par", 2 "hueco" y 2 "caso", de menor a mayor dificultad. Varíe la posición de la correcta y mezcle afirmaciones verdaderas y falsas.`;

module.exports = ({ F, db, err, esAdmin, val, gemini, fuentesLeccion, textoFuentes }) => {
  const sesion = ctx => { if (!ctx.auth) throw err('unauthenticated', 'Inicia sesión con tu cuenta de Google.'); return ctx.auth.uid; };
  const nivelOk = n => { if (!Object.hasOwn(NIVELES, String(n || ''))) throw err('invalid-argument', 'Elige un nivel.'); return String(n); };
  const buscar = (nivel, m, l) => {
    const u = NIVELES[nivel].curso.find(x => x.m === m), lec = u && u.lecciones.find(x => x.id === l);
    if (!lec) throw err('not-found', 'Esa lección no existe en este nivel.');
    return lec;
  };
  // Racha vigente: se pierde si no practicó ni hoy ni ayer
  const perfilVisto = p => {
    p = p || {}; const hoy = diaVE(), ayer = diaVE(Date.now() - 86400000);
    return { nivel: p.nivel || null, xp: p.xp || 0, hoy: p.dia === hoy ? p.hoy || 0 : 0, racha: p.dia === hoy || p.dia === ayer ? p.racha || 0 : 0, mejorRacha: p.mejorRacha || 0, meta: META };
  };
  async function sumar(uid, xp) {
    const r = await db.ref('fuero/usuarios/' + uid + '/perfil').transaction(p => {
      p = p || {}; const hoy = diaVE(), ayer = diaVE(Date.now() - 86400000);
      if (p.dia !== hoy) { p.racha = p.dia === ayer ? (p.racha || 0) + 1 : 1; p.hoy = 0; p.dia = hoy; }
      p.xp = (p.xp || 0) + xp; p.hoy = (p.hoy || 0) + xp; p.mejorRacha = Math.max(p.mejorRacha || 0, p.racha);
      return p;
    });
    return perfilVisto(r.snapshot.val());
  }

  const x = {};
  // Curso del alumno. Con { nivel } cambia de nivel; el avance de cada nivel se conserva.
  x.fueroRuta = F.https.onCall(async (data, context) => {
    const uid = sesion(context), base = 'fuero/usuarios/' + uid;
    if ((data || {}).nivel) await db.ref(base + '/perfil/nivel').set(nivelOk(data.nivel));
    const perfil = perfilVisto(await val(base + '/perfil'));
    if (!perfil.nivel) return { perfil, unidades: [] };
    const [pubs, prog, fallos] = await Promise.all(['fuero/publicadas/' + perfil.nivel, base + '/progreso/' + perfil.nivel, base + '/fallos/' + perfil.nivel].map(val));
    return {
      perfil, fallos: Object.keys(fallos || {}).length,
      unidades: NIVELES[perfil.nivel].curso.map(u => ({
        m: u.m, titulo: u.titulo, descripcion: u.descripcion, total: u.lecciones.length,
        lecciones: u.lecciones.filter(l => ((pubs || {})[u.m] || {})[l.id]).map(l => ({ id: l.id, titulo: l.titulo, objetivo: l.objetivo, hecha: ((prog || {})[u.m] || {})[l.id] || null }))
      }))
    };
  });

  x.fueroLeccion = F.https.onCall(async (data, context) => {
    sesion(context); data = data || {};
    const nivel = nivelOk(data.nivel), lec = buscar(nivel, data.m, data.l);
    const p = await val('fuero/lecciones/' + nivel + '/' + data.m + '/' + data.l + '/publicada');
    if (!p) throw err('failed-precondition', 'Esta lección está en preparación.');
    return { m: data.m, l: lec.id, titulo: lec.titulo, objetivo: lec.objetivo, t: p.t, idea: p.contenido.idea || '', ejercicios: lista(p.contenido.ejercicios), fuentes: { arts: lista((p.fuentes || {}).arts), sents: lista((p.fuentes || {}).sents) } };
  });

  // Al terminar: { nivel, m, l, t, mal: [índices fallados al primer intento] }
  x.fueroTerminar = F.https.onCall(async (data, context) => {
    const uid = sesion(context); data = data || {};
    const nivel = nivelOk(data.nivel); buscar(nivel, data.m, data.l);
    const p = await val('fuero/lecciones/' + nivel + '/' + data.m + '/' + data.l + '/publicada');
    if (!p) throw err('failed-precondition', 'Esta lección ya no está publicada.');
    const n = lista(p.contenido.ejercicios).length, base = 'fuero/usuarios/' + uid;
    const mal = p.t === data.t ? [...new Set(lista(data.mal).filter(k => Number.isInteger(k) && k >= 0 && k < n))] : [];
    const bien = n - mal.length, ref = db.ref(base + '/progreso/' + nivel + '/' + data.m + '/' + data.l);
    let repetida = false;
    await ref.transaction(a => { repetida = !!a; return { t: Date.now(), n, bien, mejor: Math.max(bien, (a && a.mejor) || 0), veces: ((a && a.veces) || 0) + 1 }; });
    const xp = Math.round((bien * 2 + (mal.length ? 0 : 5)) / (repetida ? 2 : 1));
    const cambios = {};
    for (let k = 0; k < 14; k++) cambios[data.m + '~' + data.l + '~' + k] = mal.includes(k) ? p.t : null;
    await db.ref(base + '/fallos/' + nivel).update(cambios);
    return { xp, bien, n, perfil: await sumar(uid, xp) };
  });

  // Repaso: hasta 10 ejercicios fallados, de las lecciones que sigan publicadas
  x.fueroRepaso = F.https.onCall(async (data, context) => {
    const uid = sesion(context), nivel = nivelOk((data || {}).nivel), ref = 'fuero/usuarios/' + uid + '/fallos/' + nivel;
    if (data.bien) {   // termina el repaso: se quitan los que ya acertó
      const actuales = (await val(ref)) || {}, quitar = [...new Set(lista(data.bien).map(String))].filter(id => Object.hasOwn(actuales, id)).slice(0, 10);
      if (!quitar.length) return { xp: 0, perfil: perfilVisto(await val('fuero/usuarios/' + uid + '/perfil')) };
      await db.ref(ref).update(Object.fromEntries(quitar.map(id => [id, null])));
      return { xp: quitar.length * 2, perfil: await sumar(uid, quitar.length * 2) };
    }
    const fallos = Object.entries((await val(ref)) || {}), cache = {}, out = [], viejos = {}, arts = [], sents = [];
    for (const [id, t] of fallos) {
      if (out.length >= 10) break;
      const [m, l, k] = id.split('~'), ruta = m + '/' + l;
      if (!(ruta in cache)) cache[ruta] = await val('fuero/lecciones/' + nivel + '/' + ruta + '/publicada');
      const p = cache[ruta], e = p && p.t === t && lista(p.contenido.ejercicios)[+k];
      if (!e) { viejos[id] = null; continue; }   // la lección cambió o se retiró
      // Las referencias se repiten entre lecciones (L1, L2…): se les antepone la posición para no confundirlas
      const pre = 'q' + out.length + '-', f = p.fuentes || {};
      lista(f.arts).forEach(a => arts.push(Object.assign({}, a, { ref: pre + a.ref }))); lista(f.sents).forEach(s => sents.push(Object.assign({}, s, { ref: pre + s.ref })));
      out.push(Object.assign({ id, pre }, e));
    }
    if (Object.keys(viejos).length) await db.ref(ref).update(viejos);
    return { ejercicios: out, fuentes: { arts, sents } };
  });

  x.fueroAdmin = F.runWith({ memory: '2GB', timeoutSeconds: 300, secrets: ['GEMINI_API_KEY'] }).https.onCall(async (data, context) => {
    if (!esAdmin(context)) throw err('permission-denied', 'Solo el administrador.');
    data = data || {}; const nivel = nivelOk(data.nivel), accion = String(data.accion || '');
    if (accion === 'curso') {
      const [pubs, est] = await Promise.all([val('fuero/publicadas/' + nivel), val('fuero/estado/' + nivel)]);
      return { unidades: NIVELES[nivel].curso.map(u => ({ m: u.m, titulo: u.titulo, lecciones: u.lecciones.map(l => ({ id: l.id, titulo: l.titulo, arts: l.arts, publicada: !!((pubs || {})[u.m] || {})[l.id], borrador: !!((est || {})[u.m] || {})[l.id] })) })) };
    }
    const lec = buscar(nivel, data.m, data.l), rl = data.m + '/' + data.l, base = 'fuero/lecciones/' + nivel + '/' + rl;
    const fuentes = async nuevas => {
      let f = nuevas ? null : await val('fuero/fuentes/' + rl);
      if (!f || Date.now() - f.t > VIEJA) { f = await fuentesLeccion(lec); await db.ref('fuero/fuentes/' + rl).set(f); }
      f.arts = lista(f.arts); f.sents = lista(f.sents).map(s => Object.assign({}, s, { criterio: lista(s.criterio) }));
      return f;
    };
    // Cada borrador lleva SUS fuentes: si las compartidas se renuevan, [S1] no puede pasar a ser otra sentencia
    const guardar = async (contenido, malos, f, extra) => {
      const b = Object.assign({ t: Date.now(), contenido, malos, fuentes: f }, extra);
      await db.ref(base + '/borrador').set(b); await db.ref('fuero/estado/' + nivel + '/' + rl).set(b.t);
      return b;
    };
    if (accion === 'ver') return { titulo: lec.titulo, objetivo: lec.objetivo, borrador: await val(base + '/borrador'), publicada: await val(base + '/publicada/t') };
    if (accion === 'borrador') {
      const f = await fuentes(!!data.nuevas);
      if (!f.arts.some(a => a.texto) && !f.sents.length) throw err('failed-precondition', 'No hay artículos cargados ni sentencias sobre este tema. Cargue la ley primero.');
      const r = await gemini(instrucciones(nivel), [{ role: 'user', parts: [{ text: 'LECCIÓN: ' + lec.titulo + '\nOBJETIVO: ' + lec.objetivo + '\n\n' + textoFuentes(f) }] }]);
      let j; try { j = JSON.parse((String(r.texto).match(/\{[\s\S]*\}/) || [''])[0]); } catch (e) { throw err('internal', 'La IA no devolvió una lección válida. Intente de nuevo.'); }
      const v = revisar(j, f);
      if (!v.contenido.ejercicios.length) throw err('internal', 'La IA no produjo ejercicios con respaldo en las fuentes. Intente de nuevo.');
      return { borrador: await guardar(v.contenido, v.malos, f, { modelo: r.modelo }) };
    }
    if (accion === 'guardar' || accion === 'publicar') {
      const f = await val(base + '/borrador/fuentes');
      if (!f) throw err('failed-precondition', 'Primero genere el borrador.');
      f.arts = lista(f.arts); f.sents = lista(f.sents).map(s => Object.assign({}, s, { criterio: lista(s.criterio) }));
      const v = revisar(data.contenido, f);
      // Lo que corrige una persona no se descarta en silencio: se avisa qué arreglar
      if (v.malos.length) throw err('invalid-argument', 'Corrija o elimine: ' + v.malos.map(m => 'ejercicio ' + m.n + ' (' + m.motivo + ')').join('; ') + '.');
      const ej = v.contenido.ejercicios;
      if (accion === 'guardar') return { borrador: await guardar(v.contenido, [], f, { editado: true }) };
      if (ej.length < 4) throw err('invalid-argument', 'Para publicar se necesitan al menos 4 ejercicios.');
      const usadas = new Set(refsDe([v.contenido.idea].concat(ej.map(e => [e.p, e.hechos, e.por].join(' '))).join(' ')));
      const perdida = [...usadas].find(r => !f.arts.some(a => a.ref === r && a.texto) && !f.sents.some(s => s.ref === r));
      if (perdida) throw err('invalid-argument', 'La idea principal cita ' + perdida + ', que no está en las fuentes.');
      const pub = { t: Date.now(), contenido: v.contenido, fuentes: {
        arts: f.arts.filter(a => usadas.has(a.ref)),
        sents: f.sents.filter(s => usadas.has(s.ref)).map(s => ({ ref: s.ref, id: s.id, salaNombre: s.salaNombre, numero: s.numero, fecha: s.fecha, vinculante: !!s.vinculante, criterio: s.criterio.slice(0, 2), decision: String(s.decision || '').slice(0, 500) })) } };
      await guardar(v.contenido, [], f, { editado: true });
      await db.ref(base + '/publicada').set(pub); await db.ref('fuero/publicadas/' + nivel + '/' + rl).set(pub.t);
      return { publicada: pub.t };
    }
    if (accion === 'retirar') { await db.ref(base + '/publicada').remove(); await db.ref('fuero/publicadas/' + nivel + '/' + rl).remove(); return { ok: true }; }
    throw err('invalid-argument', 'Acción no válida.');
  });
  return x;
};
module.exports.revisar = revisar;
