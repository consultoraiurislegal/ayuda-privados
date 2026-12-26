// Cachi, el cachicamo: la mascota de Fuero. Su caparazón se va armando con cada lección.
// cachi({ hechas, total, animo: 'normal' | 'feliz' | 'triste' }) devuelve el SVG.
let cachiN = 0;
function cachi(o) {
  o = o || {};
  const id = 'cc' + (++cachiN), n = Math.max(3, Math.min(9, o.total || 7)), h = o.total ? Math.round(n * (o.hechas || 0) / o.total) : n, a = o.animo || 'normal';
  let placas = '', juntas = '';
  for (let i = 0; i < n; i++) {
    const w = 168 / n, x = 24 + i * w;
    placas += '<rect x="' + x + '" y="20" width="' + (w + 1) + '" height="140" fill="' + (i < h ? (i % 2 ? '#0d5fd6' : '#1f78f2') : '#e9c9b2') + '"/>';
    if (i) juntas += '<path d="M' + x + ' 24Q' + (x + 9) + ' 90 ' + x + ' 150" fill="none" stroke="#2b1240" stroke-width="3" opacity=".55"/>';
  }
  const ojo = a === 'feliz' ? '<path d="M201 94q6-8 12 0" fill="none" stroke="#2b1240" stroke-width="4" stroke-linecap="round"/>'
    : '<circle cx="207" cy="93" r="6" fill="#2b1240"/><circle cx="209" cy="91" r="2" fill="#fff"/>' + (a === 'triste' ? '<path d="M199 82l12 4" stroke="#2b1240" stroke-width="3" stroke-linecap="round"/>' : '');
  const boca = a === 'triste' ? 'M214 121q8-7 16-3' : 'M210 115q8 9 20 3';
  return '<svg class="cachi" viewBox="0 0 260 190" role="img" aria-label="Cachi, el cachicamo"><defs><clipPath id="' + id + '"><path d="M24 146Q18 32 110 30Q194 32 192 146Z"/></clipPath></defs>' +
    '<ellipse cx="122" cy="178" rx="108" ry="8" fill="#2b1240" opacity=".16"/>' +
    '<path d="M34 136Q4 142 10 104" fill="none" stroke="#d9805e" stroke-width="13" stroke-linecap="round"/><path d="M12 122l12 5M9 108l11 1" stroke="#2b1240" stroke-width="2.5" opacity=".5"/>' +
    '<g fill="#d9805e"><rect x="44" y="134" width="30" height="42" rx="12"/><rect x="142" y="134" width="30" height="42" rx="12"/></g><g fill="#f2a27e"><rect x="68" y="138" width="30" height="40" rx="12"/><rect x="164" y="138" width="30" height="40" rx="12"/></g>' +
    '<ellipse cx="186" cy="58" rx="9" ry="21" fill="#d9805e" transform="rotate(-16 186 58)"/><ellipse cx="205" cy="55" rx="9" ry="21" fill="#f2a27e" transform="rotate(8 205 55)"/><ellipse cx="205" cy="58" rx="4" ry="13" fill="#d9805e" transform="rotate(8 205 58)"/>' +
    '<path d="M170 92Q184 66 212 74Q232 84 246 112Q250 124 238 126Q206 136 176 128Z" fill="#f2a27e"/><ellipse cx="244" cy="116" rx="7" ry="6" fill="#2b1240"/><ellipse cx="203" cy="110" rx="8" ry="5" fill="#e8663f" opacity=".45"/>' +
    ojo + '<path d="' + boca + '" fill="none" stroke="#2b1240" stroke-width="3.5" stroke-linecap="round"/>' +
    '<g clip-path="url(#' + id + ')">' + placas + juntas + '<path d="M24 146Q18 32 110 30Q60 60 54 160Z" fill="#fff" opacity=".13"/><rect x="20" y="132" width="180" height="20" fill="#2b1240" opacity=".2"/></g>' +
    '<path d="M24 146Q18 32 110 30Q194 32 192 146Z" fill="none" stroke="#2b1240" stroke-width="5" stroke-linejoin="round"/>' +
    '<path d="M176 126l16-4 4 36-16 3z" fill="#fff" stroke="#2b1240" stroke-width="3" stroke-linejoin="round"/><path d="M192 122l15 0 5 33-15 3z" fill="#fff" stroke="#2b1240" stroke-width="3" stroke-linejoin="round"/></svg>';
}
