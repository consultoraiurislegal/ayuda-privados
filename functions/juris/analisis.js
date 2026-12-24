// Análisis de la estructura de una sentencia del TSJ, sin IA:
//  - qué párrafos son razonamiento de la Sala y cuáles son alegatos de las partes, antecedentes o la decisión del tribunal de instancia
//  - si la Sala Constitucional fijó un criterio vinculante (art. 335 CRBV)
//  - si el criterio es reiterado (cita sus precedentes) o si la Sala lo cambia
'use strict';

const norm = s => String(s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
const MESES = { enero: 1, febrero: 2, marzo: 3, abril: 4, mayo: 5, junio: 6, julio: 7, agosto: 8, septiembre: 9, setiembre: 9, octubre: 10, noviembre: 11, diciembre: 12 };

// Roles de cada párrafo
const ROL = {
  sala: 'Extracto de la Sala',
  citaSala: 'La Sala cita su propia jurisprudencia',
  citaNorma: 'Norma transcrita por la Sala',
  partes: 'Alegatos de las partes (no es criterio de la Sala)',
  citaPartes: 'Alegatos de las partes (no es criterio de la Sala)',
  recurrida: 'Decisión del tribunal de instancia (no es criterio de la Sala)',
  citaRecurrida: 'Decisión del tribunal de instancia (no es criterio de la Sala)',
  antecedentes: 'Antecedentes del caso',
  encabezado: 'Antecedentes del caso',
  dispositiva: 'Dispositiva',
  desconocido: ''
};
// Cuánto pesa cada parte al buscar: lo que razona la Sala es lo que importa
const PESO = { sala: 1, citaSala: 1, citaNorma: 0.55, dispositiva: 0.8, desconocido: 1, partes: 0.3, citaPartes: 0.3, recurrida: 0.3, citaRecurrida: 0.3, antecedentes: 0.25, encabezado: 0.2 };
const DE_LA_SALA = new Set(['sala', 'citaSala', 'citaNorma', 'dispositiva']);
const CONTEXTO = new Set(['partes', 'citaPartes', 'recurrida', 'citaRecurrida', 'antecedentes']);

// Títulos de las secciones
const T_DISP = /^(decision|dispositiva|dispositivo|decide|decisiones)$/;
const T_RECURRIDA = /(decision|sentencia|fallo|auto|pronunciamiento) (recurrid|impugnad|accionad|apelad|objeto|cuestionad|sometid|cuya revision|dictad)|^(de la |del )(decision|fallo|sentencia|auto) (del|de la) (tribunal|corte|juzgado|juez)|^del fallo|^de la recurrida/;
const T_SALA = /(consideraciones|motivacion|motivos|fundamentos?|razones)( juridicas)? (para|de la|de esta) (decidir|decision|sala)|^consideraciones( previas)?$|^punto previo|^(de la |sobre la )?competencia|competencia de (la|esta) sala|^(de la |sobre la )?(in)?admisibilidad|^de la (procedencia|improcedencia)|^analisis|^del (merito|fondo)|^(de la |sobre la )?(resolucion|revision de oficio)|^apreciaciones|^(unico|unica|capitulo unico)$|^(de la |del )?(inadmisibilidad|desistimiento|perencion|decaimiento|sobreseimiento)$|^motivacion$|consideraciones de (la|esta) sala|^garantias$|^de la medida cautelar$|^(de la )?(decision|resolucion) de (la|esta) sala/;
const T_PARTES = /^(de la |del |de los |de las |sobre la |sobre el )?(solicitud|recurso|recursos|denuncias?|escrito|alegatos?|pretension|accion|demanda|querella|apelacion|amparo|avocamiento|solicitud de revision|contestacion|informes?|opinion del ministerio publico|opinion fiscal|fundamentos del recurso|fundamentacion|planteamiento|peticion|acusacion|formalizacion|conflicto|alegaciones|argumentos)|^(primera|segunda|tercera|cuarta|quinta|sexta|septima|octava|novena|decima|unica|1ra|2da|3ra) denuncia|^denuncia/;
const T_ANTEC = /^(antecedentes|de los antecedentes|de los hechos|hechos|relacion (de los hechos|de la causa)|del caso|de la causa|del procedimiento|iter procesal|tramite|narrativa|de las actuaciones|sintesis|resena|del juicio)/;

const esNumeral = l => /^(capitulo|titulo|parte)?\s*[ivxlc]+\s*[.\-)–]?$/.test(l) || /^(capitulo|titulo)\s+[\divxlc]+[.\-)]?$/.test(l);
function tituloDe(linea) {
  const l = linea.trim();
  if (l.length > 150 || l.length < 4) return null;
  let n = norm(l).replace(/^(capitulo|titulo|parte)\s+/, '').replace(/^[ivxlc]+\s*[.\-)–]\s*/, '').replace(/^\d{1,2}\s*[.\-)]\s*/, '').replace(/[.:;]+$/, '').replace(/\s+/g, ' ').trim();
  const letras = l.replace(/[^A-Za-zÁÉÍÓÚÑáéíóúñ]/g, '');
  const mayus = letras.length >= 5 && letras.replace(/[^A-ZÁÉÍÓÚÑ]/g, '').length / letras.length > 0.75;
  const corto = n.length <= 80 && !/[.;]\s/.test(l) && !/\.$/.test(l);
  if (!mayus && !corto) return null;
  if (T_DISP.test(n)) return 'dispositiva';
  if (T_RECURRIDA.test(n)) return 'recurrida';
  if (T_SALA.test(n)) return 'sala';
  if (T_PARTES.test(n)) return 'partes';
  if (T_ANTEC.test(n)) return 'antecedentes';
  return null;
}

// Dentro de los alegatos o de la recurrida, la Sala empieza a razonar con frases como "La Sala, para decidir, observa:"
const P_SALA = /^\W*((ahora bien|al respecto|en tal sentido|en este sentido|en ese sentido|para decidir|visto lo anterior|de lo anterior|precisado lo anterior|de lo expuesto|asi las cosas|en consecuencia|vista la denuncia|vistos los alegatos|planteada asi la denuncia|ello asi|sobre (el|este) particular)[,;]?\s+)?(la|esta) sala(\s+de casacion penal|\s+constitucional)?[^.]{0,120}?\b(observa|considera|estima|advierte|aprecia|constata|precisa|pasa a decidir|para decidir|debe (senalar|precisar|indicar|advertir)|evidencia|verifica|determina|concluye|declara|establece|procede|desestima)|^\W*para decidir,?\s+(la|esta) sala/;
const P_PARTES = /^\W*((en|como|con) (la |el )?(primera|segunda|tercera|cuarta|quinta|sexta|septima|octava|novena|decima|unica|siguiente|otra|ultima) (denuncia|delacion)|(el|la|los|las) (recurrente|recurrentes|defensa|defensor|defensora|defensores|formalizante|formalizantes|accionante|accionantes|solicitante|solicitantes|representacion fiscal|representante fiscal|representantes del ministerio publico|apoderad[oa]s?)\b[^.]{0,120}\b(denunci|aleg|sostien|senal|argument|solicit|plante|fundament|expres|esgrim))/;

// Clase de una transcripción según lo que la anuncia (lo más cercano a la cita gana)
const C_SALA = /sentencia (n|numero|nro)\b|sentencia de esta sala|fallo (n|numero|nro)\b|criterio (de esta sala|reiterad|pacific|vinculante|jurisprudencial)|doctrina de (esta|la) sala|jurisprudencia de (esta|la) sala|esta sala (ha |en |mediante |a traves )|(sala constitucional|sala de casacion penal|sala plena)[^.]{0,60}(sentencia|fallo|decision|n°|nº|nro)|(ha|han) dejado sentado|asentado/g;
const C_RECURRIDA = /recurrida|a quo|ad quo|alzada|corte de apelaciones|tribunal (de |del |en |segundo|primero|tercero|cuarto|quinto|sexto|septimo|octavo|noveno|decimo|accionado|presunto agraviante)|juzgado|primera instancia|juez(a)? (de|del|en)|decision (impugnada|recurrida|accionada|apelada)|sentencia (impugnada|recurrida|accionada|apelada)|fallo (impugnado|recurrido|accionado|apelado)|dictamino|el juzgador|la juzgadora|motivo lo siguiente/g;
const C_PARTES = /recurrente|defensa|defensor|formalizante|accionante|solicitante|fiscal|ministerio publico|apoderad|escrito|querellante|victima|parte actora|la parte|alego|denuncio|expreso lo siguiente|solicito/g;
const C_NORMA = /(articulo|articulos|art\.) ?\d|(ley|codigo|constitucion|convencion|tratado|pacto|norma|disposicion)[^.]{0,80}(establece|dispone|preve|preceptua|consagra|senala|expresa|reza|contempla)|(establece|dispone|preve|preceptua|consagra|reza)[^.]{0,40}(lo siguiente|textualmente)?\s*:?\s*$/g;
function ultimo(re, t) { re.lastIndex = 0; let m, p = -1; while ((m = re.exec(t))) p = m.index + m[0].length; return p; }
function claseCita(previo, inicio) {
  const t = norm(previo).slice(-400);
  const c = [['citaSala', ultimo(C_SALA, t)], ['citaRecurrida', ultimo(C_RECURRIDA, t)], ['citaPartes', ultimo(C_PARTES, t)], ['citaNorma', ultimo(C_NORMA, t)]]
    .filter(x => x[1] >= 0).sort((a, b) => b[1] - a[1]);
  if (c.length) {
    // La Sala citando un fallo propio suele nombrar también al tribunal o a las partes de ese caso: si "sentencia N°" está cerca, gana
    const sala = c.find(x => x[0] === 'citaSala');
    if (sala && c[0][1] - sala[1] < 120) return 'citaSala';
    return c[0][0];
  }
  if (/^\W*(\(…\)|\(\.\.\.\))?\s*\W*articulo \d/.test(norm(inicio))) return 'citaNorma';
  return null;
}
const abreCita = p => /^\s*[“"«‘'„]/.test(p) || /^\s*\((…|\.\.\.)\)/.test(p);
const cierraCita = p => /[”"»’'](\s*\((…|\.\.\.)\))?\s*[.;,]?\s*(\([^)]{0,120}\))?\s*[.;,]?\s*$/.test(p);
// Señales de que vuelve a hablar la Sala después de transcribir una norma
const VUELVE_SALA = /\b(esta sala|la sala|se observa|se evidencia|se constata|se desprende|se aprecia|de lo anterior|de alli|de lo expuesto|en consecuencia|ahora bien|al respecto|en tal sentido|en este sentido|sobre (este|estos|el|los) particular|en el presente (caso|asunto)|en el caso (de autos|bajo analisis|concreto)|por lo tanto|por consiguiente|asi las cosas|conforme a lo (anterior|expuesto|transcrito)|las (normas|disposiciones) (antes |precedentemente )?(citadas|transcritas))\b/;

// Divide la sentencia en párrafos con su rol
function estructura(texto) {
  const lineas = String(texto || '').split(/\n+/).map(x => x.replace(/\s+/g, ' ').trim()).filter(Boolean);
  // Dónde empieza la dispositiva: el último "administrando justicia" que no esté transcrito
  let iDisp = -1;
  for (let k = lineas.length - 1; k >= 0; k--) if (/administrando\s+justicia/i.test(lineas[k]) && !abreCita(lineas[k])) { iDisp = k; break; }
  const out = [];
  let base = 'encabezado', rol = 'encabezado', vioTitulo = false, vioSala = false, enCita = null, citaLargo = 0;
  for (let k = 0; k < lineas.length; k++) {
    const p = lineas[k];
    if (iDisp >= 0 && k >= iDisp) { out.push({ t: p, rol: 'dispositiva' }); continue; }
    if (enCita) {
      out.push({ t: p, rol: enCita });
      citaLargo++;
      if (cierraCita(p) || citaLargo > 40) enCita = null;
      continue;
    }
    if (esNumeral(norm(p))) { out.push({ t: p, rol: 'titulo' }); continue; }
    const tt = tituloDe(p);
    if (tt) {
      vioTitulo = true; base = rol = tt; if (tt === 'sala') vioSala = true;
      out.push({ t: p, rol: 'titulo', seccion: tt }); continue;
    }
    // Transcripciones (entre comillas o con "(…)")
    if (abreCita(p) && (rol === 'sala' || rol === 'partes' || rol === 'recurrida' || rol === 'desconocido' || rol === 'antecedentes')) {
      const previo = out.slice(-2).map(o => o.t).join(' ');
      let c = claseCita(previo, p);
      if (!c) c = rol === 'sala' ? 'citaNorma' : rol === 'partes' ? 'citaPartes' : rol === 'recurrida' ? 'citaRecurrida' : rol;
      if (rol !== 'sala' && rol !== 'desconocido' && c === 'citaSala') c = rol === 'recurrida' ? 'citaRecurrida' : rol === 'partes' ? 'citaPartes' : 'antecedentes';
      // En los alegatos o en la recurrida, lo transcrito es de la parte o del tribunal salvo que se anuncie claramente una norma
      if ((rol === 'partes' || rol === 'recurrida') && c === 'citaNorma' && !/(establece|dispone|preve|preceptua|consagra|reza|contempla|textualmente|siguiente tenor)[^.]{0,50}$/.test(norm(previo).slice(-140)) && !/^\W*(\(…\)|\(\.\.\.\))?\s*\W*articulo \d/.test(norm(p))) c = rol === 'partes' ? 'citaPartes' : 'citaRecurrida';
      out.push({ t: p, rol: c });
      if (!cierraCita(p)) { enCita = c; citaLargo = 0; }
      continue;
    }
    const pn = norm(p).slice(0, 300);
    // Artículos transcritos sin comillas: la norma sigue (numerales, subtítulos, apartes) hasta que la Sala retoma la palabra
    if (rol === 'sala' || rol === 'desconocido') {
      const ant = out.length ? out[out.length - 1] : null;
      const antNorma = ant && (ant.rol === 'citaNorma' || (ant.rol === 'titulo' && out.length > 1 && out[out.length - 2].rol === 'citaNorma'));
      if (/^\W*(articulo|art\.)\s*\d+\s*[°º]?\s*[.\-:–]/.test(pn) || (antNorma && !VUELVE_SALA.test(pn) && !/:\s*$/.test(p))) { out.push({ t: p, rol: 'citaNorma' }); continue; }
    }
    if (base !== 'sala' && rol !== 'sala' && (base === 'partes' || base === 'recurrida' || base === 'antecedentes' || base === 'encabezado') && P_SALA.test(pn)) { rol = 'sala'; vioSala = true; }
    else if (rol === 'sala' && base !== 'sala' && P_PARTES.test(pn)) rol = 'partes';
    out.push({ t: p, rol });
  }
  // Sin estructura reconocible: no se distingue (todo cuenta igual)
  const reconocida = vioTitulo && vioSala;
  if (!reconocida) { for (const o of out) if (o.rol !== 'dispositiva' && o.rol !== 'titulo') o.rol = 'desconocido'; }
  else detallar(out);
  return { parrafos: out, reconocida };
}

// Quién habla en lo que no es de la Sala: defensa, Fiscalía, víctima, imputado; Corte de Apelaciones o primera instancia
const VERBO = '[^.;:]{0,160}?\\b(denunci|aleg|sostien|sostuv|senal|argument|solicit|plante|fundament|expres|esgrim|interpus|ejerci|formaliz|recurr|apel|acus|pid|requir|estim|consider|manifest|indic|adujo|aduce|refiri|refier|insist|contest)';
const ACTOR = [
  ['defensa', 'Escrito o alegato de la defensa', /\b(la defensa|defensa (tecnica|publica|privada)|defensor(a|es|as)?( publico| privado| publica| privada)?|abogad[oa]s? defensor)/],
  ['fiscal', 'Escrito o alegato del Ministerio Público (Fiscalía)', /\b(ministerio publico|(la |el |los )?fiscal(es|ia)?\b|representacion fiscal|vindicta publica)/],
  ['victima', 'Escrito o alegato de la víctima o querellante', /\b(victimas?|querellantes?|acusador(a)? privad[oa]|apoderad[oa]s? (judicial(es)? )?de la victima)\b/],
  ['imputado', 'Alegato del imputado o penado', /\b(el |la |los )(imputad[oa]s?|acusad[oa]s?|penad[oa]s?|procesad[oa]s?|condenad[oa]s?)\b/],
  ['solicitante', 'Alegato del solicitante o accionante', /\b(solicitantes?|accionantes?|presuntos? agraviad[oa]s?|quejosos?)\b/]
];
const ACTOR_V = ACTOR.map(([k, et, re]) => [k, et, new RegExp('(' + re.source + ')' + VERBO)]);
const TRIB = [
  ['corte', 'Motivación de la Corte de Apelaciones (no es criterio de la Sala)', /corte de apelaciones|\bla corte\b|\balzada\b|sala (n|numero|nro)?\s*[°º]?\s*\d+ de la corte|tribunal de (segunda instancia|alzada)/],
  ['instancia', 'Motivación del tribunal de primera instancia (no es criterio de la Sala)', /primera instancia|en funciones? de (control|juicio|ejecucion)|juzgado [^.]{0,60}(control|juicio|ejecucion)|juez(a)? (de|en funciones de) (control|juicio|ejecucion)|tribunal (de|en funciones de) (control|juicio|ejecucion)|(tribunal|juzgado) (unipersonal|mixto)/]
];
const TRIB_ET = { otro: 'Decisión del tribunal de instancia (no es criterio de la Sala)' };
const ACTOR_ET = { otro: 'Alegato de las partes (no es criterio de la Sala)' };
function primero(lista, t) {
  let mejor = null, pos = 1e9;
  for (const [k, , re] of lista) { const m = re.exec(t); if (m && m.index < pos) { pos = m.index; mejor = k; } }
  return mejor;
}
function ultimoDe(lista, t) {
  let mejor = null, pos = -1;
  for (const [k, , re] of lista) { const g = new RegExp(re.source, 'g'); let m; while ((m = g.exec(t))) if (m.index > pos) { pos = m.index; mejor = k; } }
  return mejor;
}
function detallar(out) {
  const etA = k => (ACTOR.find(x => x[0] === k) || [0, ACTOR_ET.otro])[1] + (k && k !== 'otro' ? ' (no es criterio de la Sala)' : '');
  const etT = k => (TRIB.find(x => x[0] === k) || [0, TRIB_ET.otro])[1];
  let actor = null, trib = null, seccion = null;
  for (let k = 0; k < out.length; k++) {
    const o = out[k];
    if (o.rol === 'titulo') {
      if (o.seccion) { seccion = o.seccion; actor = null; trib = null; const n = norm(o.t);
        if (o.seccion === 'partes') actor = primero(ACTOR, n) || null;
        if (o.seccion === 'recurrida') trib = primero(TRIB, n) || null; }
      continue;
    }
    const n = norm(o.t).slice(0, 600);
    const esCita = o.rol === 'citaPartes' || o.rol === 'citaRecurrida';
    const previo = esCita && (k === 0 || out[k - 1].rol !== o.rol) ? norm(out.slice(Math.max(0, k - 2), k).map(x => x.t).join(' ')).slice(-500) : '';
    if (o.rol === 'partes' || o.rol === 'citaPartes') {
      const a = esCita ? (previo ? ultimoDe(ACTOR, previo) : null) : primero(ACTOR_V, n) || (/^\W*(en|como|con) (la |el )?\w+ (denuncia|delacion)/.test(n) ? null : primero(ACTOR, n.slice(0, 200)));
      if (a) actor = a;
      o.det = etA(actor || 'otro');
    } else if (o.rol === 'recurrida' || o.rol === 'citaRecurrida') {
      const t = esCita ? (previo ? ultimoDe(TRIB, previo) : null) : primero(TRIB, n.slice(0, 300));
      if (t) trib = t;
      o.det = etT(trib || 'otro');
    } else if (o.rol === 'sala') { actor = seccion === 'partes' ? actor : null; }
  }
}

// ¿La Sala Constitucional fijó un criterio vinculante?
function vinculante(sala, dispositivaTxt, parrafos) {
  if (sala !== 'scon') return { vinculante: false };
  const NEG = /\b(no|sin|carece de|ni)\s+(tiene\s+|posee\s+|reviste\s+)?(caracter|efectos?)?\s*vinculante/;
  const VINC = /(con|de|en|el|su)\s+(caracter|efecto|efectos|valor|fuerza)\s+vinculantes?|criterio\s+vinculante|interpretacion\s+vinculante|doctrina\s+vinculante|(establece|fija|asienta|declara|dicta)[^.]{0,80}vinculante|vinculante\s+para\s+(todos|las demas|los demas|los tribunales)/;
  const VINC_G = new RegExp(VINC.source, 'g');
  const frase = t => {
    const n = norm(t); let m;
    VINC_G.lastIndex = 0;
    while ((m = VINC_G.exec(n))) {
      if (NEG.test(n.slice(Math.max(0, m.index - 40), m.index + m[0].length))) continue;
      // No cuenta si solo menciona un criterio vinculante de otra sentencia
      const antes = n.slice(Math.max(0, m.index - 160), m.index + m[0].length + 40).split(/\.\s+(?=[a-z])/).slice(-2).join('. ');
      if (/(establecid[oa]|fijad[oa]|asentad[oa]|dictad[oa]|sentado)\s+(por esta sala\s+)?(en|mediante)\s+(la\s+)?(sentencia|fallo|decision)|(sentencias?|fallos?|decision) (n|numero|nro)\b.{0,140}?(caracter vinculante|criterio vinculante|efectos vinculantes)|(establecio|fijo|asento|dejo sentado|sento)\b/.test(antes) && !/(presente|este|esta) (fallo|decision|sentencia)|\b(establece|fija|asienta)\b/.test(antes.slice(-160))) continue;
      const i = Math.max(0, m.index - 140);
      return String(t).slice(i, m.index + m[0].length + 200).replace(/\s+/g, ' ').trim();
    }
    return '';
  };
  let f = frase(dispositivaTxt || '');
  if (!f) {
    // A veces solo se ordena publicar en Gaceta "como criterio vinculante" desde la motivación
    const sala = (parrafos || []).filter(o => o.rol === 'sala' || o.rol === 'dispositiva').slice(-20).map(o => o.t).join('\n');
    const pub = /publi(quese|cacion)[^.]{0,200}gaceta oficial/.test(norm(dispositivaTxt || '') + norm(sala));
    if (pub) { f = frase(sala); if (f && !/(presente|este|esta) (fallo|decision|sentencia)|a partir de (la publicacion|hoy)|establece|fija|asienta/.test(norm(f))) f = ''; }
  }
  return f ? { vinculante: true, frase: f.slice(0, 400) } : { vinculante: false };
}

// Precedentes que cita la Sala y señales de criterio reiterado o de cambio de criterio
const R_FECHA_LETRAS = '(\\d{1,2})\\s*(?:°|º)?\\s+de\\s+(enero|febrero|marzo|abril|mayo|junio|julio|agosto|sept?iembre|octubre|noviembre|diciembre)\\s+(?:de(?:l)?\\s+)?(?:ano\\s+)?(\\d\\.?\\d{3})';
const R_FECHA_NUM = '(\\d{1,2})[\\/\\-.](\\d{1,2})[\\/\\-.](\\d{4})';
const R_SENT = new RegExp('\\b(?:sentencias?|fallos?|decision(?:es)?|sent\\.)\\s+(?:(?:n|nro|num|numero|no)\\s*[°º.o]*\\s*)(\\d{1,2}\\.\\d{3}|\\d{1,4})(?:\\s*\\/\\s*\\d{2,4})?\\s*[,]?\\s*(?:de\\s+fecha|del?|dictada\\s+(?:el|en\\s+fecha)|publicada\\s+el|de)?\\s*(?:' + R_FECHA_LETRAS + '|' + R_FECHA_NUM + ')', 'g');
// Frases que DECLARAN que se reitera un criterio (bastan por sí solas)
const S_REITERA = /criterio (reiterado|pacifico|constante|sostenido)|reiterad[ao]s? (y pacifica )?(jurisprudencia|doctrina|criterio)|pacifica (y reiterada )?(jurisprudencia|doctrina)|jurisprudencia (pacifica|reiterada|constante|consolidada)|doctrina (pacifica|reiterada|constante)|ha sido (criterio )?reiterad|en (reiteradas|diversas|multiples|anteriores|varias) (oportunidades|decisiones|sentencias|ocasiones)|(ratifica|reitera|reiterar|ratificar|mantiene)(r)? (el|su|lo|este|tal|dicho|ese) (criterio|doctrina)|reitera lo (expuesto|establecido|sostenido)|criterio (que se reitera|que hoy se reitera|que se ratifica)|(esta|la) sala (ha reiterado|reitera)|de (manera|forma) (reiterada|pacifica|constante)|reiteradamente|pacificamente/;
// Frases débiles: "esta Sala ha señalado…" es muy común; solo cuentan si además cita varios precedentes propios
const S_REITERA_DEBIL = /(esta|la) sala ha (sostenido|establecido|senalado|dejado sentado|expresado|indicado|precisado|mantenido|asentado)/;
const S_CAMBIA = /abandon(a|ar|o|e)\w* (el|su|dicho|tal|este|ese|aquel) (criterio|doctrina)|se aparta (del|de su|de ese|de dicho) criterio|apartarse del criterio|modific(a|ar|o)\w* (su|el|dicho|ese|tal) criterio|cambio de criterio|revis(a|ar|o) (su|el|dicho) criterio|nuevo criterio|(establece|fija|asienta|sienta) (un |el siguiente |este |como )?(nuevo )?criterio|a partir de la publicacion (del presente fallo|de (la presente|esta) (sentencia|decision))|deja sin efecto (el|la|dicho) (criterio|doctrina)|criterio (que|el cual) (se )?(abandona|modifica)|con efectos ex nunc|efectos pro futuro/;
const NOMBRE_SALA_CITADA = [['scon', /sala constitucional/g], ['scp', /sala de casacion penal|casacion penal/g], ['splena', /sala plena/g], ['spa', /sala politico[\s-]*administrativa/g], ['scc', /sala de casacion civil|casacion civil/g], ['scs', /sala de casacion social|casacion social/g], ['se', /sala electoral/g], ['propia', /(esta|la misma|dicha|la) sala\b/g]];
function salaCercana(t, i, propia) {
  let mejor = null, dist = 1e9;
  for (const [k, re] of NOMBRE_SALA_CITADA) {
    re.lastIndex = 0; let m;
    while ((m = re.exec(t))) {
      const d = m.index < i ? i - (m.index + m[0].length) : m.index - i - 40;
      if (d >= -40 && d < dist && d < 220) { dist = d; mejor = k; }
    }
  }
  return !mejor || mejor === 'propia' ? propia : mejor;
}
const numN = n => String(n || '').replace(/\D/g, '').replace(/^0+/, '');
const claveSent = (sala, num, fecha) => sala + '|' + numN(num) + '|' + fecha;
function fraseEn(orig, n, re) {
  const m = re.exec(n); if (!m) return '';
  return String(orig).slice(Math.max(0, m.index - 120), m.index + m[0].length + 160).replace(/\s+/g, ' ').trim();
}
function criterio(sala, numeroPropio, fechaPropia, parrafos) {
  const deSala = parrafos.filter(o => o.rol === 'sala' || o.rol === 'citaSala' || o.rol === 'desconocido');
  const orig = deSala.map(o => o.t).join('\n'), n = norm(orig);
  const precedentes = [], vistos = new Set([claveSent(sala, numeroPropio, fechaPropia)]);
  R_SENT.lastIndex = 0; let m;
  while ((m = R_SENT.exec(n)) && precedentes.length < 25) {
    let fecha;
    if (m[2]) { const a = m[4].replace('.', ''); fecha = a + '-' + String(MESES[m[3]]).padStart(2, '0') + '-' + String(m[2]).padStart(2, '0'); }
    else { fecha = m[7] + '-' + String(m[6]).padStart(2, '0') + '-' + String(m[5]).padStart(2, '0'); }
    if (!/^(19[5-9]\d|20\d\d)-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/.test(fecha)) continue;
    const s = salaCercana(n, m.index, sala);
    const k = claveSent(s, m[1], fecha);
    if (vistos.has(k)) continue; vistos.add(k);
    // Vinculante solo si es de la Sala Constitucional y la mención está en la misma frase que la cita
    const fin = m.index + m[0].length;
    const despues = n.slice(fin, fin + 140).split(/\b(?:y|e) (?:establece|fija|asienta|abandona|modifica)|;|\.\s/)[0];
    const antes = n.slice(Math.max(0, m.index - 100), m.index).split(/;|\.\s/).pop();
    const vinc = s === 'scon' && /vinculante/.test(antes + ' ' + despues) && !/no (es|tiene|reviste) (caracter )?vinculante/.test(antes + ' ' + despues);
    precedentes.push({ sala: s, numero: m[1], fecha, vinculante: vinc });
  }
  const cambio = fraseEn(orig, n, S_CAMBIA), propios = precedentes.filter(p => p.sala === sala).length;
  // "Reitera criterio" solo si la Sala lo dice expresamente, o si cita varios precedentes propios.
  // Citar uno o dos precedentes (p. ej., para fundar la competencia) no es reiterar un criterio.
  let reitera = fraseEn(orig, n, S_REITERA);
  if (!reitera && propios >= 2) reitera = fraseEn(orig, n, S_REITERA_DEBIL);
  const estado = cambio ? 'cambio' : (reitera || propios >= 3) ? 'reiterado' : propios ? 'citaPrecedentes' : 'sinPrecedentes';
  return { estado, frase: (cambio || reitera).slice(0, 400), precedentes };
}

// ---------- Criterio de la Sala, sin IA: frases textuales con forma de regla general ----------
// Se puntúa cada oración del razonamiento de la Sala: suben las que hablan en general ("el juez está en el deber…",
// "no pueden…", "esta Sala considera que…") y bajan las que describen el caso concreto (nombres, fechas, folios).
const C_REGLA = [
  /\bno (puede|pueden|podra|podran|debe|deben|le esta dado|les esta dado|es posible|es dable|basta|resulta procedente)\b/,
  /\b(esta|estan|estara) en el deber\b|\b(es|sera) deber\b|\btiene(n)? el deber\b|\bobligacion de\b|\bdeber juridico\b/,
  /\bdebe(n|ra|ran)? (el|los|la|las) (juez|jueces|juzgador|tribunal|tribunales|ministerio publico|fiscal)/,
  /\b(debe|deben) (entenderse|interpretarse|considerarse|tenerse|observarse|garantizarse|ordenar|acordar|respetar)/,
  /\b(equivale|equivaldria) a\b|\bconstituye(n)? (una|un) (violacion|vulneracion|lesion|infraccion|garantia|requisito)/,
  /\b(resulta|es) (contrario|violatorio|lesivo|improcedente|procedente|ajustado|necesario|indispensable|imperativo)\b/,
  /\besta sala (considera|estima|aprecia|precisa|advierte|concluye|reitera|ratifica|establece|juzga|observa que)\b/,
  /\b(una vez (que|comprobad|verificad|acreditad)|siempre que|en todo caso|toda vez que|cuando (el|la|los|las) )/,
  /\b(de alli que|de modo que|de manera que|por lo tanto|por ende|en consecuencia|en tal sentido)\b/,
  /\b(presuncion de|principio de|derecho a|garantia de|tutela judicial|debido proceso)\b/,
  /\b(exige|exigen|requiere|requieren|presupone|comporta|impone|imponen) (que|la|el|los|las|al|a)\b/,
  /\b(por lo menos|como minimo|al menos)\b|\bprocede(n)? (cuando|si|solo|unicamente)\b|\bsolo (procede|puede|pueden)\b/
];
const C_GENERAL = /\b(el juez|los jueces|el juzgador|los tribunales|los organos jurisdiccionales|el ministerio publico|toda persona|todo ciudadano|el imputado|la victima|el estado)\b/;
const C_CASO = /\b(folios?|el ciudadano|la ciudadana|los ciudadanos|el accionante|la accionante|los accionantes|el recurrente|la recurrente|el solicitante|la solicitante|de autos|en el presente caso|en el caso de autos|en el caso bajo (examen|analisis)|cursante|expediente)\b/;
const C_FECHA = /\b\d{1,2} de (enero|febrero|marzo|abril|mayo|junio|julio|agosto|septiembre|setiembre|octubre|noviembre|diciembre)( de \d{4})?\b/g;
function oraciones(t) {
  return String(t).replace(/\s+/g, ' ').split(/(?<=[.;])\s+(?=[«"“(]?[A-ZÁÉÍÓÚÑ¿¡])/).map(x => x.trim()).filter(Boolean);
}
function criterioTextual(parrafos, reconocida) {
  const fuente = parrafos.map((o, i) => ({ o, i })).filter(({ o }) => (reconocida ? o.rol === 'sala' : o.rol === 'desconocido') && o.t.length >= 80);
  if (!fuente.length) return [];
  const total = parrafos.length || 1, cand = [];
  for (const { o, i } of fuente) {
    // Lo que va entre comillas es cita (norma, sentencia o alegato), no criterio propio: se quita antes de partir en oraciones
    const propio = o.t.replace(/[“«"][^”»"]{40,}[”»"]/g, ' (…) ').replace(/[“«][^”»]{40,}$/, ' (…)');
    for (const t of oraciones(propio)) {
      if (/\(…\)/.test(t) && t.replace(/\(…\)/g, '').trim().length < 120) continue;
      if (t.length < 90 || t.length > 900) continue;
      const n = norm(t);
      if (/^(asimismo|igualmente|ahora bien|ello asi|al respecto|visto|vistas|observa|aprecia)[,:]?$/.test(n)) continue;
      let s = 0;
      for (const re of C_REGLA) if (re.test(n)) s += 2;
      if (C_GENERAL.test(n)) s += 1.5;
      if (C_CASO.test(n)) s -= 2;
      s -= Math.min(3, (n.match(C_FECHA) || []).length * 1.5);
      s -= Math.min(3, (t.match(/\b[A-ZÁÉÍÓÚÑ]{3,}(?:\s+[A-ZÁÉÍÓÚÑ]{3,}){1,}/g) || []).length * 1.5);   // NOMBRES EN MAYÚSCULAS
      if (/^(la|el) (defensa|recurrente|accionante|solicitante|representacion fiscal)\b.*\b(denuncia|alega|senala|aduce|arguye|sostiene)\b/.test(n)) s -= 4;
      if (/\b(sentencia|decision) (n|nro|numero)\b/.test(n)) s -= 1;   // cita de precedentes: mejor el criterio propio
      s += 1.2 * (i / total);                                            // las conclusiones suelen ir al final
      if (t.length > 600) s -= 1;
      if (/\(…\)/.test(t)) s -= 2;                                        // remite a una cita quitada
      const citado = (t.match(/[“"«][^”"»]{40,}[”"»]/g) || []).reduce((a, x) => a + x.length, 0);
      if (citado > t.length * 0.4) s -= 3;                               // casi todo es una transcripción
      if (/\b(dispone|establece|preve|consagra|senala|expresa|preceptua|reza)\b[^.]{0,40}[“"«]/.test(n)) s -= 2.5;   // transcribe una norma
      if ((t.match(/[“«]/g) || []).length !== (t.match(/[”»]/g) || []).length) s -= 2.5;                // cita que sigue en la próxima oración
      if (s >= 3.5) cand.push({ t, s, i });
    }
  }
  const elegidas = [], usadosP = new Map();
  for (const c of cand.sort((a, b) => b.s - a.s)) {
    if (elegidas.length >= 3) break;
    if ((usadosP.get(c.i) || 0) >= 2) continue;
    const w = new Set(norm(c.t).split(/[^a-z0-9ñ]+/).filter(x => x.length > 3));
    if (elegidas.some(e => { let comun = 0; e.w.forEach(x => { if (w.has(x)) comun++; }); return comun / Math.max(1, Math.min(w.size, e.w.size)) > 0.6; })) continue;
    c.w = w;
    elegidas.push(c); usadosP.set(c.i, (usadosP.get(c.i) || 0) + 1);
  }
  return elegidas.sort((a, b) => a.i - b.i).map(c => c.t);
}

// Todo junto, para guardar en la ficha de la sentencia
function analizar(texto, ficha) {
  const e = estructura(texto);
  const v = vinculante(ficha.sala, ficha.dispositiva || '', e.parrafos);
  const c = criterio(ficha.sala, ficha.numero, ficha.fecha, e.parrafos);
  const roles = {}; e.parrafos.forEach(o => { roles[o.rol] = (roles[o.rol] || 0) + 1; });
  return { estructura: e.reconocida, vinculante: v.vinculante, vinculanteFrase: v.frase || null, criterio: c, criterioTextual: criterioTextual(e.parrafos, e.reconocida), roles };
}

module.exports = { CONTEXTO, norm, ROL, PESO, DE_LA_SALA, estructura, vinculante, criterio, criterioTextual, analizar, claveSent, numN };
