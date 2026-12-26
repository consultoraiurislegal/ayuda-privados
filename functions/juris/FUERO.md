# Fuero: cómo se redactan las lecciones

No se usa ninguna IA de pago. El panel `/fuero/admin.html` descarga `fuero-fuentes.json`, se redacta el curso con esas fuentes y se carga el resultado:

```json
{ "fuero": "lecciones", "lecciones": [ { "nivel": "cero|estudiante|abogado", "m": "legalidad", "l": "legalidad", "usa": { "L1": "CRBV 49#…" }, "contenido": {
  "idea": "2 o 3 frases con su cita [L1]",
  "ejercicios": [
    {"t":"op","p":"pregunta","op":["…","…","…","…"],"ok":0,"por":"por qué [L1]"},
    {"t":"vf","p":"afirmación","ok":true,"por":"… [L1]"},
    {"t":"par","p":"Une cada concepto con su significado","pares":[["…","…"],["…","…"],["…","…"]],"por":"… [L1]"},
    {"t":"hueco","p":"frase LITERAL de la fuente con ___","op":["…","…","…"],"ok":1,"por":"… [L1]"},
    {"t":"caso","hechos":"situación breve","p":"¿…?","op":["…","…","…"],"ok":2,"por":"… [S1]"} ] } } ] }
```

`usa` lleva la `huella` de cada fuente citada: si la ley cambió, la lección no se carga. Niveles y orden: `fuero-plan.js`.

Reglas: usar solo las fuentes; toda explicación cita [L#] o [S#]; no citar artículos sin texto; una sola respuesta correcta; solo la Sala Constitucional fija criterio vinculante y solo si la fuente lo indica; sin cálculos de penas ni fechas; casos con iniciales o nombres ficticios y sin detalles gráficos; trato de "tú"; 10 ejercicios por lección (3 op, 2 vf, 1 par, 2 hueco, 2 caso).
