// Plan de estudios de la Escuela de Altos Estudios Iuris.
// Cada lección: [id, título, objetivo, 'ARTÍCULOS separados por coma', 'palabras para buscar en la jurisprudencia']
// Los artículos muestran el texto vigente en la lección (deben existir en la base de leyes) y dan prioridad
// a las sentencias que los citan. La búsqueda recorre TODAS las sentencias de la base.
// ⚠️ La numeración de los artículos debe validarla la administradora antes de publicar.
const L = (id, titulo, objetivo, arts, consulta) => ({ id, titulo, objetivo, arts: arts ? arts.split(',').map(s => s.trim()).filter(Boolean) : [], consulta });

const PROGRAMAS = [
  {
    id: 'procesal', titulo: 'Derecho Procesal Penal', icono: '⚖️',
    descripcion: 'El proceso penal venezolano en el orden en que avanza un caso real, desde las garantías hasta la ejecución de la pena.',
    modulos: [
      { id: 'principios', titulo: 'Principios y garantías del proceso', descripcion: 'Las reglas que gobiernan todo el proceso penal y su protección constitucional.', lecciones: [
        L('debido', 'Debido proceso y derecho a la defensa', 'Identificar las garantías del debido proceso y su vulneración.', 'CRBV 49, COPP 1, COPP 12', 'debido proceso derecho a la defensa'),
        L('inocencia', 'Presunción de inocencia', 'Comprender el alcance de la presunción de inocencia y la carga de la prueba.', 'CRBV 49, COPP 8', 'presuncion de inocencia'),
        L('libertad', 'Afirmación de libertad y estado de libertad', 'Aplicar la regla de juzgamiento en libertad y sus excepciones.', 'CRBV 44, COPP 9, COPP 229', 'afirmacion de libertad juzgado en libertad'),
        L('juez', 'Juez natural, imparcialidad y tutela judicial', 'Reconocer cuándo se vulnera el juez natural y la tutela judicial efectiva.', 'CRBV 26, CRBV 49, COPP 7', 'juez natural tutela judicial efectiva'),
        L('oralidad', 'Oralidad, inmediación, concentración y contradicción', 'Entender los principios del juicio y las consecuencias de su violación.', 'COPP 14, COPP 16, COPP 18', 'inmediacion oralidad concentracion')
      ] },
      { id: 'flagrancia', titulo: 'Flagrancia y audiencia de presentación', descripcion: 'Desde la aprehensión hasta la decisión del juez de control: supuestos de flagrancia, lapsos, audiencia de presentación, medidas de coerción y control de la aprehensión.', lecciones: [
        L('concepto', 'La flagrancia: concepto y supuestos', 'Distinguir los supuestos de flagrancia y su relación con la libertad personal.', 'CRBV 44, COPP 234', 'flagrancia delito flagrante'),
        L('aprehension', 'La aprehensión en flagrancia', 'Conocer quién puede aprehender, cómo debe hacerlo y qué derechos tiene el aprehendido.', 'COPP 234, COPP 119, COPP 127, CRBV 44', 'flagrancia aprehension'),
        L('lapsos', 'Los lapsos: 12, 36 y 48 horas', 'Dominar los plazos para presentar al aprehendido ante el Ministerio Público y ante el juez, y las consecuencias de su incumplimiento.', 'CRBV 44, COPP 373', 'flagrancia lapso horas presentacion'),
        L('audiencia', 'La audiencia de presentación', 'Conocer el desarrollo de la audiencia, el papel de cada parte y la precalificación jurídica.', 'COPP 373, CRBV 49', 'audiencia de presentacion flagrancia'),
        L('decisiones', 'Lo que decide el juez: procedimiento y medidas', 'Entender cuándo procede el procedimiento abreviado o el ordinario y cómo se decide la medida de coerción.', 'COPP 373, COPP 236, COPP 237, COPP 238, COPP 242', 'flagrancia procedimiento abreviado privacion judicial preventiva'),
        L('control', 'Control de la aprehensión: nulidad y amparo', 'Identificar los vicios de la aprehensión y los remedios: nulidad, amparo y efectos sobre el proceso.', 'CRBV 44, CRBV 49, COPP 174, COPP 175, COPP 180', 'flagrancia nulidad aprehension')
      ] },
      { id: 'coercion', titulo: 'Medidas de coerción personal', descripcion: 'Privación judicial preventiva de libertad, medidas cautelares sustitutivas, revisión y decaimiento.', lecciones: [
        L('proporcionalidad', 'Estado de libertad y proporcionalidad', 'Aplicar los límites de las medidas de coerción y el principio de proporcionalidad.', 'COPP 229, COPP 230', 'proporcionalidad medida de coercion'),
        L('privativa', 'La privación judicial preventiva de libertad', 'Conocer los requisitos concurrentes para privar preventivamente de libertad.', 'COPP 236', 'privacion judicial preventiva de libertad requisitos'),
        L('peligros', 'Peligro de fuga y de obstaculización', 'Analizar cómo se acreditan y motivan los peligros procesales.', 'COPP 237, COPP 238', 'peligro de fuga obstaculizacion'),
        L('cautelares', 'Medidas cautelares sustitutivas', 'Distinguir las modalidades cautelares y su procedencia.', 'COPP 242', 'medida cautelar sustitutiva'),
        L('revision', 'Revisión y decaimiento de la medida', 'Saber cuándo y cómo pedir la revisión o el decaimiento de la medida.', 'COPP 230, COPP 250', 'decaimiento revision de la medida')
      ] },
      { id: 'preparatoria', titulo: 'Fase preparatoria', descripcion: 'La investigación, la imputación, los derechos del imputado y el control judicial.', lecciones: [
        L('objeto', 'Objeto y dirección de la investigación', 'Comprender el papel del Ministerio Público en la investigación.', 'COPP 262, COPP 265', 'fase preparatoria investigacion ministerio publico'),
        L('imputacion', 'La imputación formal', 'Reconocer la imputación como acto de garantía y las consecuencias de su omisión.', 'COPP 126, COPP 127', 'imputacion formal'),
        L('derechos', 'Derechos del imputado', 'Conocer los derechos del imputado desde el primer acto de investigación.', 'CRBV 49, COPP 127', 'derechos del imputado'),
        L('control', 'Control judicial y diligencias de la defensa', 'Usar el control judicial y la proposición de diligencias.', 'COPP 264, COPP 287', 'control judicial diligencias defensa'),
        L('lapsos', 'Duración de la investigación', 'Dominar los lapsos de la fase preparatoria y sus consecuencias.', 'COPP 295', 'lapso investigacion prorroga acto conclusivo')
      ] },
      { id: 'conclusivos', titulo: 'Actos conclusivos', descripcion: 'Archivo fiscal, sobreseimiento y acusación.', lecciones: [
        L('archivo', 'El archivo fiscal', 'Conocer cuándo procede el archivo y cómo se reabre la investigación.', 'COPP 297, COPP 298', 'archivo fiscal'),
        L('sobreseimiento', 'El sobreseimiento', 'Identificar las causales de sobreseimiento y sus efectos.', 'COPP 300, COPP 301', 'sobreseimiento causales'),
        L('acusacion', 'La acusación: requisitos', 'Revisar los requisitos de la acusación y su control.', 'COPP 308', 'acusacion requisitos')
      ] },
      { id: 'preliminar', titulo: 'Audiencia preliminar', descripcion: 'El control formal y material de la acusación, las excepciones y la admisión de pruebas.', lecciones: [
        L('desarrollo', 'Desarrollo de la audiencia preliminar', 'Conocer las facultades de las partes y del juez en la audiencia preliminar.', 'COPP 309, COPP 311', 'audiencia preliminar'),
        L('control', 'Control de la acusación', 'Aplicar el control formal y material de la acusación.', 'COPP 313', 'control material de la acusacion'),
        L('excepciones', 'Las excepciones', 'Saber cuándo y cómo oponer excepciones.', 'COPP 28', 'excepciones oposicion'),
        L('pruebas', 'Admisión de pruebas y auto de apertura a juicio', 'Entender la admisión de pruebas y la impugnabilidad del auto de apertura.', 'COPP 313, COPP 314', 'auto de apertura a juicio admision de pruebas')
      ] },
      { id: 'prueba', titulo: 'La prueba y su licitud', descripcion: 'Licitud, cadena de custodia, allanamiento, experticias y testigos.', lecciones: [
        L('licitud', 'Licitud de la prueba', 'Reconocer la prueba ilícita y sus efectos.', 'CRBV 49, COPP 181', 'prueba ilicita licitud'),
        L('custodia', 'Cadena de custodia', 'Conocer la cadena de custodia y las consecuencias de su ruptura.', 'COPP 187', 'cadena de custodia'),
        L('allanamiento', 'Allanamiento e inviolabilidad del domicilio', 'Aplicar los requisitos del allanamiento y sus excepciones.', 'CRBV 47, COPP 196', 'allanamiento domicilio orden judicial'),
        L('experticia', 'Experticias', 'Valorar la prueba pericial y su incorporación.', 'COPP 223', 'experticia peritos'),
        L('testigos', 'Prueba testimonial', 'Valorar los testimonios y la regla del testigo único o referencial.', 'COPP 208, COPP 22', 'testigo testimonio referencial')
      ] },
      { id: 'alternativas', titulo: 'Fórmulas alternativas a la prosecución', descripcion: 'Principio de oportunidad, acuerdo reparatorio, suspensión condicional y admisión de los hechos.', lecciones: [
        L('oportunidad', 'Principio de oportunidad', 'Conocer los supuestos del principio de oportunidad.', 'COPP 38', 'principio de oportunidad'),
        L('acuerdo', 'Acuerdo reparatorio', 'Aplicar el acuerdo reparatorio y sus límites.', 'COPP 41', 'acuerdo reparatorio'),
        L('suspension', 'Suspensión condicional del proceso', 'Conocer requisitos, condiciones y revocatoria de la suspensión condicional.', 'COPP 43', 'suspension condicional del proceso'),
        L('admision', 'Admisión de los hechos', 'Aplicar el procedimiento por admisión de los hechos y la rebaja de pena.', 'COPP 375', 'admision de los hechos')
      ] },
      { id: 'juicio', titulo: 'El juicio oral', descripcion: 'Desarrollo del debate, incidencias y la sentencia.', lecciones: [
        L('debate', 'Desarrollo del debate', 'Conocer el orden del juicio oral y sus incidencias.', 'COPP 315, COPP 327', 'juicio oral debate'),
        L('interrupcion', 'Concentración e interrupción del juicio', 'Saber cuándo la interrupción del juicio obliga a repetirlo.', 'COPP 318', 'interrupcion del juicio concentracion'),
        L('motivacion', 'La sentencia: motivación', 'Reconocer la falta de motivación y sus efectos.', 'COPP 346', 'inmotivacion motivacion sentencia'),
        L('congruencia', 'Congruencia entre acusación y sentencia', 'Aplicar el principio de congruencia y el cambio de calificación.', 'COPP 345, COPP 333', 'congruencia cambio de calificacion')
      ] },
      { id: 'especiales', titulo: 'Procedimientos especiales', descripcion: 'Abreviado, delitos menos graves, adolescentes y violencia de género.', lecciones: [
        L('abreviado', 'Procedimiento abreviado', 'Conocer la procedencia y el trámite del procedimiento abreviado.', 'COPP 372, COPP 373', 'procedimiento abreviado'),
        L('menosgraves', 'Delitos menos graves', 'Aplicar el procedimiento para delitos menos graves.', 'COPP 354', 'delitos menos graves'),
        L('adolescentes', 'Responsabilidad penal del adolescente', 'Conocer el sistema penal de responsabilidad del adolescente.', 'LOPNNA 528, LOPNNA 628', 'adolescente responsabilidad penal'),
        L('genero', 'Procedimiento en violencia de género', 'Conocer el procedimiento especial y las medidas de protección.', 'LODMVLV 87', 'violencia de genero medidas de proteccion')
      ] },
      { id: 'nulidades', titulo: 'Las nulidades', descripcion: 'Nulidades absolutas y relativas, saneamiento, convalidación y efectos.', lecciones: [
        L('principio', 'Principio y clases de nulidad', 'Distinguir nulidades absolutas y relativas.', 'COPP 174, COPP 175', 'nulidad absoluta'),
        L('saneamiento', 'Saneamiento y convalidación', 'Saber cuándo un vicio puede sanearse o convalidarse.', 'COPP 176, COPP 177', 'saneamiento convalidacion'),
        L('efectos', 'Efectos de la nulidad', 'Conocer los efectos de la nulidad y la prohibición de retrotraer en perjuicio.', 'COPP 179, COPP 180', 'efectos de la nulidad reposicion')
      ] },
      { id: 'recursos', titulo: 'Los recursos', descripcion: 'Apelación de autos y de sentencia, casación y revisión.', lecciones: [
        L('reglas', 'Reglas generales de los recursos', 'Conocer impugnabilidad, legitimación y prohibición de reforma en perjuicio.', 'COPP 423, COPP 427, COPP 434', 'impugnabilidad objetiva reformatio in peius'),
        L('autos', 'Apelación de autos', 'Identificar las decisiones apelables y el trámite.', 'COPP 439, COPP 440', 'apelacion de autos'),
        L('sentencia', 'Apelación de sentencia definitiva', 'Conocer los motivos y el trámite de la apelación de sentencia.', 'COPP 443, COPP 444', 'apelacion de sentencia definitiva motivos'),
        L('casacion', 'Recurso de casación', 'Conocer los requisitos de admisibilidad y los motivos de casación.', 'COPP 451, COPP 452, COPP 454', 'recurso de casacion admisibilidad desestimacion'),
        L('revision', 'Recurso de revisión', 'Conocer los supuestos de revisión de la sentencia firme.', 'COPP 462', 'recurso de revision')
      ] },
      { id: 'amparo', titulo: 'Amparo y revisión constitucional en materia penal', descripcion: 'Habeas corpus, amparo contra decisiones judiciales y revisión constitucional.', lecciones: [
        L('habeas', 'Habeas corpus', 'Conocer el amparo a la libertad personal.', 'CRBV 27', 'habeas corpus amparo libertad'),
        L('contra', 'Amparo contra decisiones judiciales', 'Conocer los requisitos de procedencia y admisibilidad.', 'LOADGC 4, LOADGC 6', 'amparo contra decision judicial inadmisible'),
        L('revision', 'Revisión constitucional', 'Conocer el alcance de la revisión ante la Sala Constitucional.', 'CRBV 336', 'revision constitucional')
      ] },
      { id: 'ejecucion', titulo: 'Ejecución de la pena', descripcion: 'Cómputo, redención, fórmulas alternativas de cumplimiento y libertad condicional.', lecciones: [
        L('computo', 'El cómputo de la pena', 'Conocer las reglas del cómputo (con la Calculadora Penal para las cuentas).', 'COPP 471, COPP 482', 'computo de pena ejecucion'),
        L('redencion', 'Redención por trabajo y estudio', 'Conocer los requisitos de la redención de la pena.', 'COPP 471', 'redencion de la pena trabajo estudio'),
        L('formulas', 'Fórmulas alternativas de cumplimiento', 'Conocer los requisitos de las fórmulas alternativas.', 'COPP 488', 'formulas alternativas cumplimiento de pena destacamento'),
        L('condicional', 'Libertad condicional y otros beneficios', 'Saber cuándo procede la libertad condicional y su revocatoria.', 'COPP 488', 'libertad condicional')
      ] }
    ]
  },
  {
    id: 'general', titulo: 'Derecho Penal: parte general', icono: '📕',
    descripcion: 'La teoría del delito y de la pena aplicada por el Tribunal Supremo de Justicia.',
    modulos: [
      { id: 'legalidad', titulo: 'Legalidad y aplicación de la ley penal', descripcion: 'Principio de legalidad, irretroactividad y ley más favorable.', lecciones: [
        L('legalidad', 'Principio de legalidad', 'Aplicar el principio de legalidad penal.', 'CRBV 49, CP 1', 'principio de legalidad'),
        L('favorable', 'Retroactividad de la ley más favorable', 'Aplicar la ley más favorable ante reformas.', 'CRBV 24, CP 2', 'retroactividad ley mas favorable'),
        L('tiempo', 'Ley penal en el tiempo y reformas', 'Resolver casos de sucesión de leyes penales.', 'CRBV 24', 'ley vigente reforma ultractividad')
      ] },
      { id: 'delito', titulo: 'El delito', descripcion: 'Acción, tipicidad, antijuridicidad y culpabilidad.', lecciones: [
        L('dolo', 'Dolo e intención', 'Distinguir dolo, culpa y preterintención.', 'CP 61', 'dolo intencion'),
        L('culpa', 'Delitos culposos', 'Conocer la estructura del delito culposo.', 'CP 61, CP 409', 'imprudencia negligencia culposo'),
        L('tipicidad', 'Tipicidad y calificación jurídica', 'Calificar correctamente los hechos.', '', 'tipicidad calificacion juridica')
      ] },
      { id: 'justificacion', titulo: 'Justificación e inimputabilidad', descripcion: 'Legítima defensa, estado de necesidad, cumplimiento del deber e inimputabilidad.', lecciones: [
        L('defensa', 'Legítima defensa', 'Conocer los requisitos de la legítima defensa.', 'CP 65', 'legitima defensa'),
        L('necesidad', 'Estado de necesidad y cumplimiento del deber', 'Aplicar otras causas de justificación.', 'CP 65', 'estado de necesidad cumplimiento de un deber'),
        L('inimputabilidad', 'Inimputabilidad', 'Conocer los supuestos de inimputabilidad.', 'CP 62', 'inimputable enfermedad mental')
      ] },
      { id: 'tentativa', titulo: 'Tentativa y frustración', descripcion: 'El iter criminis y el desistimiento.', lecciones: [
        L('tentativa', 'La tentativa', 'Distinguir actos preparatorios y de ejecución.', 'CP 80, CP 82', 'tentativa'),
        L('frustracion', 'El delito frustrado', 'Distinguir frustración y consumación.', 'CP 80, CP 82', 'frustrado frustracion')
      ] },
      { id: 'participacion', titulo: 'Autoría y participación', descripcion: 'Autores, coautores, cooperadores y cómplices.', lecciones: [
        L('autoria', 'Autoría y coautoría', 'Distinguir autor y coautor.', 'CP 83', 'coautor autoria'),
        L('complicidad', 'Complicidad y cooperación', 'Distinguir cooperador inmediato y cómplice.', 'CP 83, CP 84', 'complice complicidad cooperador inmediato')
      ] },
      { id: 'concurso', titulo: 'Concurso de delitos', descripcion: 'Concurso real, ideal y delito continuado.', lecciones: [
        L('real', 'Concurso real', 'Aplicar las reglas del concurso real de delitos.', 'CP 86, CP 87, CP 88', 'concurso real'),
        L('ideal', 'Concurso ideal', 'Distinguir concurso ideal y aparente de normas.', 'CP 98', 'concurso ideal'),
        L('continuado', 'Delito continuado', 'Conocer los requisitos del delito continuado.', 'CP 99', 'delito continuado')
      ] },
      { id: 'circunstancias', titulo: 'Circunstancias del delito', descripcion: 'Atenuantes, agravantes y reincidencia.', lecciones: [
        L('atenuantes', 'Atenuantes', 'Aplicar las circunstancias atenuantes.', 'CP 74', 'atenuante'),
        L('agravantes', 'Agravantes', 'Aplicar las circunstancias agravantes.', 'CP 77', 'agravante'),
        L('reincidencia', 'Reincidencia', 'Conocer los efectos de la reincidencia.', 'CP 100, CP 101', 'reincidencia')
      ] },
      { id: 'penas', titulo: 'Las penas y su aplicación', descripcion: 'Clases de pena, término medio y dosimetría (cálculos con la Calculadora Penal).', lecciones: [
        L('clases', 'Clases de penas', 'Conocer las penas principales y accesorias.', 'CP 9, CP 10, CP 16', 'pena accesoria prision presidio'),
        L('dosimetria', 'Dosimetría penal y término medio', 'Aplicar las reglas para fijar la pena.', 'CP 37', 'termino medio dosimetria'),
        L('motivacion', 'Motivación de la pena', 'Reconocer la falta de motivación en la imposición de la pena.', 'CP 37', 'motivacion de la pena')
      ] },
      { id: 'extincion', titulo: 'Extinción de la acción y de la pena', descripcion: 'Prescripción ordinaria y judicial, indulto y amnistía.', lecciones: [
        L('ordinaria', 'Prescripción ordinaria', 'Conocer los lapsos de prescripción de la acción.', 'CP 108, CP 109', 'prescripcion de la accion penal'),
        L('judicial', 'Prescripción judicial (extraordinaria)', 'Conocer la prescripción judicial y su interrupción.', 'CP 110', 'prescripcion judicial extraordinaria interrupcion'),
        L('imprescriptibles', 'Delitos imprescriptibles', 'Identificar los delitos que no prescriben.', 'CRBV 29, CRBV 271', 'imprescriptible'),
        L('indulto', 'Indulto y amnistía', 'Distinguir indulto y amnistía.', 'CP 104, CP 105', 'amnistia indulto')
      ] }
    ]
  },
  {
    id: 'especial', titulo: 'Delitos en particular', icono: '🔎',
    descripcion: 'Los delitos más frecuentes en tribunales y los criterios del TSJ sobre cada uno.',
    modulos: [
      { id: 'homicidio', titulo: 'Homicidio', descripcion: 'Homicidio intencional, calificado y culposo.', lecciones: [
        L('intencional', 'Homicidio intencional', 'Conocer el tipo básico de homicidio.', 'CP 405', 'homicidio intencional'),
        L('calificado', 'Homicidio calificado', 'Conocer las calificantes del homicidio.', 'CP 406', 'homicidio calificado alevosia motivos futiles'),
        L('culposo', 'Homicidio culposo y preterintencional', 'Distinguir culposo, preterintencional e intencional.', 'CP 409, CP 410', 'homicidio culposo preterintencional')
      ] },
      { id: 'patrimonio', titulo: 'Robo y hurto', descripcion: 'Robo, hurto y delitos contra vehículos.', lecciones: [
        L('hurto', 'Hurto', 'Conocer el hurto simple y calificado.', 'CP 451, CP 453', 'hurto'),
        L('robo', 'Robo genérico y agravado', 'Distinguir robo genérico, propio e impropio y agravado.', 'CP 455, CP 458', 'robo agravado'),
        L('vehiculos', 'Robo y hurto de vehículos', 'Conocer la ley especial sobre vehículos.', 'LHRV 5, LHRV 6', 'robo de vehiculo automotor')
      ] },
      { id: 'drogas', titulo: 'Delitos de drogas', descripcion: 'Tráfico, distribución, ocultamiento y posesión.', lecciones: [
        L('trafico', 'Tráfico y distribución', 'Conocer las modalidades de tráfico.', 'LOD 149', 'trafico de drogas distribucion ocultamiento'),
        L('posesion', 'Posesión y consumo', 'Distinguir posesión ilícita y consumo.', 'LOD 153', 'posesion ilicita droga consumo'),
        L('prueba', 'Prueba en delitos de drogas', 'Valorar experticia química, pesaje y cadena de custodia.', 'COPP 187', 'droga experticia quimica cadena de custodia')
      ] },
      { id: 'genero', titulo: 'Violencia de género', descripcion: 'Delitos de la Ley Orgánica sobre el Derecho de las Mujeres a una Vida Libre de Violencia.', lecciones: [
        L('tipos', 'Delitos de violencia contra la mujer', 'Conocer los principales tipos penales.', '', 'violencia fisica psicologica mujer'),
        L('medidas', 'Medidas de protección y seguridad', 'Conocer las medidas de protección y su revisión.', '', 'medidas de proteccion y seguridad'),
        L('prueba', 'Valoración de la prueba en violencia de género', 'Valorar el testimonio de la víctima.', '', 'violencia de genero testimonio victima')
      ] },
      { id: 'nna', titulo: 'Delitos contra niños, niñas y adolescentes', descripcion: 'Abuso sexual y otros delitos de la LOPNNA.', lecciones: [
        L('abuso', 'Abuso sexual', 'Conocer el abuso sexual a niños, niñas y adolescentes.', 'LOPNNA 259, LOPNNA 260', 'abuso sexual nino adolescente'),
        L('prueba', 'Prueba y declaración de la víctima menor', 'Valorar la declaración anticipada y las experticias.', '', 'prueba anticipada victima nina adolescente')
      ] },
      { id: 'extorsion', titulo: 'Extorsión y secuestro', descripcion: 'Ley contra el Secuestro y la Extorsión.', lecciones: [
        L('extorsion', 'Extorsión', 'Conocer el tipo de extorsión.', 'LCSE 16', 'extorsion'),
        L('secuestro', 'Secuestro', 'Conocer el tipo de secuestro.', 'LCSE 3', 'secuestro')
      ] },
      { id: 'organizada', titulo: 'Corrupción y delincuencia organizada', descripcion: 'Asociación, legitimación de capitales y corrupción.', lecciones: [
        L('asociacion', 'Asociación para delinquir', 'Conocer los requisitos de la asociación.', 'LOCDOFT 37', 'asociacion para delinquir'),
        L('legitimacion', 'Legitimación de capitales', 'Conocer el tipo de legitimación de capitales.', 'LOCDOFT 35', 'legitimacion de capitales'),
        L('corrupcion', 'Delitos contra el patrimonio público', 'Conocer peculado y otros delitos de corrupción.', '', 'peculado corrupcion patrimonio publico')
      ] },
      { id: 'estafa', titulo: 'Estafa y delitos informáticos', descripcion: 'Estafa, fraude y delitos informáticos.', lecciones: [
        L('estafa', 'Estafa', 'Conocer los elementos de la estafa.', 'CP 462', 'estafa'),
        L('informaticos', 'Delitos informáticos', 'Conocer los principales delitos informáticos.', '', 'delitos informaticos fraude')
      ] }
    ]
  }
];

const MODULOS = {};
PROGRAMAS.forEach((p, ip) => p.modulos.forEach((m, im) => { MODULOS[m.id] = Object.assign({ programa: p.id, programaTitulo: p.titulo, orden: im + 1 }, m); }));
module.exports = { PROGRAMAS, MODULOS };
