// Fuero: qué ve cada nivel y en qué orden. Las lecciones salen de escuela-plan.js (mismos artículos y búsquedas).
// Cada unidad: [módulo, '*'] o [módulo, 'leccion1,leccion2'].
const { MODULOS } = require('./escuela-plan');

const NIVELES = {
  cero: {
    titulo: 'Empiezo de cero',
    alumno: 'una persona sin formación jurídica. Lenguaje cotidiano, frases cortas, sin latinismos; explique cada término jurídico la primera vez. Situaciones de la vida diaria en Venezuela. Dificultad baja. Priorice la norma sobre la jurisprudencia.',
    unidades: [['legalidad', 'legalidad,favorable'], ['delito', 'dolo,culpa'], ['justificacion', '*'], ['tentativa', '*'], ['participacion', '*'], ['penas', 'clases'],
      ['homicidio', '*'], ['patrimonio', 'hurto,robo'], ['principios', 'debido,inocencia,libertad'], ['flagrancia', 'concepto,aprehension,lapsos'], ['genero', '*']]
  },
  estudiante: {
    titulo: 'Estudio Derecho',
    alumno: 'un estudiante de Derecho. Terminología técnica explicada, distinción entre figuras parecidas, casos tipo examen y elementos de cada tipo o institución. Dificultad media. Combine la norma con los criterios del TSJ.',
    unidades: ['legalidad', 'delito', 'justificacion', 'tentativa', 'participacion', 'concurso', 'circunstancias', 'penas', 'extincion',
      'homicidio', 'patrimonio', 'drogas', 'genero', 'nna', 'extorsion', 'organizada', 'estafa',
      'principios', 'flagrancia', 'coercion', 'preparatoria', 'conclusivos', 'preliminar', 'prueba', 'alternativas', 'juicio', 'especiales', 'nulidades', 'recursos', 'amparo', 'ejecucion'].map(m => [m, '*'])
  },
  abogado: {
    titulo: 'Soy abogado y repaso',
    alumno: 'un abogado en ejercicio que repasa. Vaya directo: excepciones, requisitos concurrentes, estrategia y criterios jurisprudenciales, distinguiendo vinculante, reiterado o aislado. Casos con complicación procesal y opciones incorrectas plausibles. Dificultad alta. Priorice las sentencias.',
    unidades: ['flagrancia', 'coercion', 'preparatoria', 'conclusivos', 'preliminar', 'prueba', 'alternativas', 'juicio', 'nulidades', 'recursos', 'amparo', 'especiales', 'ejecucion', 'principios',
      'homicidio', 'patrimonio', 'drogas', 'genero', 'nna', 'extorsion', 'organizada', 'estafa',
      'legalidad', 'delito', 'justificacion', 'tentativa', 'participacion', 'concurso', 'circunstancias', 'penas', 'extincion'].map(m => [m, '*'])
  }
};
for (const n of Object.values(NIVELES)) n.curso = n.unidades.map(([m, ls]) => {
  const mod = MODULOS[m]; if (!mod) throw new Error('Fuero: no existe el módulo ' + m);
  const lecciones = ls === '*' ? mod.lecciones : ls.split(',').map(id => { const l = mod.lecciones.find(x => x.id === id); if (!l) throw new Error('Fuero: no existe ' + m + '/' + id); return l; });
  return { m, titulo: mod.titulo, descripcion: mod.descripcion, lecciones };
});
module.exports = { NIVELES };
