// ===== Despacho Iuris: abrir la sesión del despacho =====
function diPantalla(html) {
    let c = document.getElementById('di-cargando');
    if (!c) { c = document.createElement('div'); c.id = 'di-cargando'; document.body.appendChild(c); }
    c.innerHTML = html;
}
diPantalla('<div class="g"></div><div>Abriendo su despacho…</div>');
const diEsc = t => String(t == null ? '' : t).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

async function diEntrar(user) {
    let pedido = '', casoCli = '';
    try {
        const q = new URLSearchParams(location.search);
        pedido = q.get('d') || ''; casoCli = q.get('c') || '';
        if (!pedido) {
            pedido = localStorage.getItem('di_ctx') || '';
            const cli = JSON.parse(localStorage.getItem('di_cli') || 'null');
            if ((!pedido || pedido === 'cliente') && cli && cli.d && cli.c) { pedido = cli.d; casoCli = cli.c; }
        }
    } catch (e) { }
    if (casoCli) return diEntrarCliente(user, pedido, casoCli);
    let s;
    try { s = await llamar('diSesion', { did: pedido === 'cliente' ? '' : pedido, instalada: diInstalada() }); }
    catch (e) {
        diPantalla('<div style="font-size:40px">🔒</div><div>' + diEsc((e && e.message) || 'No se pudo abrir el despacho.') + '</div><a href="despacho.html">Volver a Despacho Iuris</a>');
        return;
    }
    if (s.claimsCambiados) { try { await user.getIdToken(true); } catch (e) { } }
    DI = s; RAIZ = 'di/t/' + s.did + '/';
    NOMBRE_DESP = s.nombre || 'Despacho'; NOMBRE_TITULAR = s.titular.nombre || ''; TEL_TITULAR = String(s.titular.telefono || '').replace(/\D/g, '').replace(/^0/, '58');
    try { localStorage.setItem('di_nombre', NOMBRE_DESP); localStorage.setItem('di_titular', NOMBRE_TITULAR); localStorage.setItem('di_tel', TEL_TITULAR); localStorage.setItem('di_ctx', s.did); } catch (e) { }
    if (s.rol !== 'director') {
        if ((s.plan.abogados || 1) <= 1) {
            diPantalla('<div style="font-size:40px">👥</div><div style="max-width:380px">El plan <b>' + diEsc(s.plan.nombre) + '</b> de <b>' + diEsc(s.nombre) + '</b> no incluye equipo de abogados. Cuando el director mejore el plan podrá volver a trabajar aquí. Sus casos y notas siguen guardados.</div><a href="despacho.html">Volver</a>');
            return;
        }
        // Abogado del equipo: el mismo panel de abogado del portal, solo con los casos que el director le asignó
        _sesionIniciada = true;
        localStorage.setItem('portal_sesion_usuario', user.uid);
        try { configurarAccesoUI(user.uid, { rol: 'abogado', nombreCliente: s.miNombre || 'Abogado' }); }
        catch (e) { console.error(e); diPantalla('<div>No se pudo abrir el portal: ' + diEsc(e.message) + '</div><a href="despacho.html">Volver</a>'); return; }
        try { _mbrIniciado = true; mbrCargar(); } catch (e) { }
        diBarra();
        const c = document.getElementById('di-cargando'); if (c) c.remove();
        diDespuesDeEntrar();
        return;
    }
    _sesionIniciada = true;
    const opt = document.getElementById('di-opt-titular');
    if (opt) { opt.value = NOMBRE_TITULAR; opt.textContent = NOMBRE_TITULAR; }
    localStorage.setItem('portal_sesion_usuario', ADMIN_TEMPORAL_USER);
    try { configurarAccesoUI(ADMIN_TEMPORAL_USER, { rol: 'admin' }); }
    catch (e) { console.error(e); diPantalla('<div>No se pudo abrir el portal: ' + diEsc(e.message) + '</div><a href="despacho.html">Volver</a>'); return; }
    try { diAccesosMontar(); } catch (e) { console.warn('accesos', e); }
    try { _mbrIniciado = true; mbrCargar(); } catch (e) { }
    diBarra();
    const c = document.getElementById('di-cargando'); if (c) c.remove();
    diDespuesDeEntrar();
}

// ===== Cliente o familiar: ve SU expediente con la vista de cliente del portal =====
async function diEntrarCliente(user, did, caso) {
    let s;
    try { s = await llamar('diSesionCliente', { did, caso }); }
    catch (e) {
        diPantalla('<div style="font-size:40px">🔒</div><div style="max-width:380px">' + diEsc((e && e.message) || 'No se pudo abrir su expediente.') + '</div><a href="despacho.html">Volver a Despacho Iuris</a>');
        return;
    }
    const wa = String(s.titular.telefono || '').replace(/\D/g, '').replace(/^0/, '58');
    if (s.suspendido) {
        diPantalla('<div style="font-size:40px">⏸️</div><div style="max-width:380px">El acceso en línea a su caso está pausado por <b>' + diEsc(s.nombre) + '</b>. Consulte con su abogado.</div>' +
            (wa ? '<a href="https://wa.me/' + wa + '" target="_blank" rel="noopener">💬 Escribir al despacho</a>' : '') + '<a href="despacho.html">Volver</a>');
        return;
    }
    DI = s; RAIZ = 'di/t/' + s.did + '/';
    NOMBRE_DESP = s.nombre || 'Despacho'; NOMBRE_TITULAR = s.titular.nombre || ''; TEL_TITULAR = wa;
    try { localStorage.setItem('di_cli', JSON.stringify({ d: did, c: caso })); } catch (e) { }
    let datos = null;
    try { datos = (await db.ref('portal_independiente/' + caso).once('value')).val(); }
    catch (e) { diPantalla('<div>No se pudo leer su expediente: ' + diEsc(e.message) + '</div><a href="despacho.html">Volver</a>'); return; }
    if (!datos) { diPantalla('<div>Este caso ya no está disponible.</div><a href="despacho.html">Volver</a>'); return; }
    _sesionIniciada = true;
    localStorage.setItem('portal_sesion_usuario', caso);
    try { configurarAccesoUI(caso, Object.assign({}, datos, { rol: 'cliente' })); }
    catch (e) { console.error(e); diPantalla('<div>No se pudo abrir su expediente: ' + diEsc(e.message) + '</div><a href="despacho.html">Volver</a>'); return; }
    try { _mbrIniciado = true; mbrCargar(); } catch (e) { }
    diBarra();
    document.getElementById('subtitulo-rol').innerText = (s.relacion === 'familiar' ? 'Expediente de ' + (datos.nombreCliente || caso) + ' · usted lo ve como familiar' : (datos.nombreCliente || s.miNombre || ''));
    const c = document.getElementById('di-cargando'); if (c) c.remove();
    diDespuesDeEntrar();
}

// ===== Acceso de clientes y familiares con Gmail (en el formulario del director) =====
let diAccCaso = '';
function diAccesosMontar() {
    if (document.getElementById('di-accesos') || !document.getElementById('tab-admin')) return;
    const det = document.createElement('details');
    det.className = 'seccion-form acordeon'; det.id = 'di-accesos';
    det.innerHTML = '<summary>🔑 Acceso del cliente y su familia (con Gmail)</summary><div class="acordeon-body" id="di-acc-cuerpo"></div>';
    const secs = Array.from(document.querySelectorAll('#tab-admin > details.acordeon'));
    const ident = secs.find(d => /Identificaci/.test((d.querySelector('summary') || {}).textContent || ''));
    if (ident) ident.after(det); else document.getElementById('tab-admin').appendChild(det);
    det.addEventListener('toggle', () => { if (det.open) diAccesosCargar(); });
    if (typeof cargarClienteEnFormulario === 'function') {
        const orig = cargarClienteEnFormulario;
        window.cargarClienteEnFormulario = cargarClienteEnFormulario = function () { const r = orig.apply(this, arguments); setTimeout(diAccesosCargar, 300); return r; };
    }
}
async function diAccesosCargar() {
    const det = document.getElementById('di-accesos'); if (!det || !det.open) return;
    const cuerpo = document.getElementById('di-acc-cuerpo');
    const caso = (document.getElementById('select-cargar-cliente') || {}).value || '';
    diAccCaso = caso;
    if (!caso || caso === ADMIN_TEMPORAL_USER) { cuerpo.innerHTML = '<p class="di-acc-peq">Guarde primero el caso. Después podrá crear aquí el enlace para que el cliente y sus familiares vean el expediente desde su teléfono, entrando con su Gmail.</p>'; return; }
    cuerpo.innerHTML = '<p class="di-acc-peq">⏳ Cargando…</p>';
    let r; try { r = await llamar('diAccesosPortal', { did: DI.did, caso }); }
    catch (e) { if (diAccCaso === caso) cuerpo.innerHTML = '<p class="di-acc-peq">' + diEsc(e.message) + '</p>'; return; }
    if (diAccCaso === caso) diAccesosPintar(r, caso);
}
function diAccesosPintar(r, caso, extra) {
    const cuerpo = document.getElementById('di-acc-cuerpo'); if (!cuerpo) return;
    const rel = a => a.relacion === 'familiar' ? 'Familiar o apoyo' + (a.parentesco ? ' (' + a.parentesco + ')' : '') : 'Cliente';
    let h = '<p class="di-acc-peq">Las personas de esta lista ven el expediente (información, cómputos, seguimiento y avisos) entrando con su Gmail. No pueden modificar nada. Máximo ' + r.max + ' personas.</p>';
    if (!r.portalClientes) h += '<div class="di-limite">El acceso en línea para clientes está en los planes <b>Profesional</b> y <b>Despacho</b> (su plan actual: ' + diEsc(r.planNombre) + '). <a href="despacho.html">Ver planes</a></div>';
    h += r.accesos.length ? r.accesos.map(a => '<div class="di-acc-fila"><div><b>' + diEsc(a.nombre) + '</b><br><small>' + diEsc(rel(a)) + ' · ' + diEsc(a.email) + '</small></div><button type="button" onclick="diAccesoQuitar(\'' + diEsc(a.uid) + '\',\'' + diEsc(a.nombre).replace(/'/g, '') + '\')">Quitar</button></div>').join('') : '<p class="di-acc-peq"><i>Nadie tiene acceso todavía.</i></p>';
    if (r.invitaciones.length) h += '<p class="di-acc-peq" style="margin-top:10px"><b>Invitaciones sin usar:</b></p>' + r.invitaciones.map(v => '<div class="di-acc-fila"><div>' + diEsc(v.nombre) + '<br><small>' + diEsc(rel(v)) + ' · vence ' + new Date(v.vence).toLocaleDateString('es-VE') + '</small></div><button type="button" onclick="diAccesoCancelar(\'' + diEsc(v.codigo) + '\')">Cancelar</button></div>').join('');
    if (extra) h += extra;
    if (r.portalClientes && r.accesos.length + r.invitaciones.length < r.max) {
        const n = (document.getElementById('adm-nombre-cliente') || {}).value || '';
        h += '<div class="di-acc-form"><b>Invitar a una persona</b>' +
            '<label>Nombre</label><input id="di-acc-nombre" class="input-field" maxlength="80" value="' + diEsc(n) + '">' +
            '<label>Es</label><select id="di-acc-rel" class="input-field" onchange="document.getElementById(\'di-acc-par-c\').style.display=this.value===\'familiar\'?\'block\':\'none\'"><option value="cliente">El cliente</option><option value="familiar">Familiar o apoyo del cliente</option></select>' +
            '<div id="di-acc-par-c" style="display:none"><label>Parentesco (opcional)</label><input id="di-acc-par" class="input-field" maxlength="40" placeholder="Ej.: madre, esposa, hermano"></div>' +
            '<button type="button" class="di-acc-btn" onclick="diAccesoInvitar(this)">🔗 Crear enlace de invitación</button></div>';
    }
    cuerpo.innerHTML = h;
}
async function diAccesoInvitar(b) {
    const caso = diAccCaso, nombre = document.getElementById('di-acc-nombre').value.trim(), relacion = document.getElementById('di-acc-rel').value;
    if (nombre.length < 3) { alert('Escriba el nombre de la persona.'); return; }
    b.disabled = true; b.textContent = '⏳ Creando…';
    try {
        const r = await llamar('diInvitarPortal', { did: DI.did, caso, nombre, relacion, parentesco: (document.getElementById('di-acc-par') || {}).value || '' });
        const enlace = new URL('despacho.html?inv=' + r.codigo, location.href).href;
        const tel = String(((relacion === 'familiar' ? document.getElementById('adm-fam-tel') : document.getElementById('adm-tel-cliente')) || {}).value || '').replace(/\D/g, '').replace(/^0/, '58');
        const txt = 'Hola ' + nombre + ', desde ' + NOMBRE_DESP + ' le damos acceso en línea al expediente' + (relacion === 'familiar' ? ' de ' + r.cliente : '') + '. Abra este enlace y entre con su cuenta de Gmail: ' + enlace;
        const extra = '<div class="di-acc-listo"><b>✅ Enlace listo para ' + diEsc(nombre) + '</b><br><small>Sirve una sola vez y vence en 7 días.</small>' +
            '<input readonly class="input-field" value="' + diEsc(enlace) + '" onclick="this.select()">' +
            '<a class="di-acc-btn" target="_blank" rel="noopener" href="https://wa.me/' + tel + '?text=' + encodeURIComponent(txt) + '">💬 Enviar por WhatsApp</a></div>';
        diAccesosPintar(r, caso, extra);
    } catch (e) { alert(e.message || e); b.disabled = false; b.textContent = '🔗 Crear enlace de invitación'; }
}
async function diAccesoQuitar(uid, nombre) {
    if (!confirm('¿Quitarle el acceso a ' + nombre + '? Dejará de ver el expediente de inmediato.')) return;
    try { diAccesosPintar(await llamar('diQuitarAccesoPortal', { did: DI.did, caso: diAccCaso, uid }), diAccCaso); } catch (e) { alert(e.message || e); }
}
async function diAccesoCancelar(codigo) {
    if (!confirm('¿Cancelar esta invitación? El enlace dejará de funcionar.')) return;
    try { await llamar('diCancelarInvitacion', { codigo }); diAccesosCargar(); } catch (e) { alert(e.message || e); }
}

// Antes de subir un archivo: ¿cabe en el espacio del plan?
async function diRevisarEspacio(tam) {
    let r; try { r = await llamar('diEspacio', { did: DI.did }); } catch (e) { return; }   // si no se puede revisar, el servidor decide
    if (r.limite != null && r.bytes + tam > r.limite) {
        const libre = Math.max(0, r.limite - r.bytes) / 1048576;
        throw new Error('No hay espacio suficiente: el plan ' + r.planNombre + ' incluye ' + (r.mb >= 1024 ? r.mb / 1024 + ' GB' : r.mb + ' MB') +
            ' y quedan ' + libre.toFixed(1) + ' MB libres. ' + (DI.rol === 'director' ? 'Puede borrar documentos que ya no necesite o elegir un plan con más espacio.' : 'Avise al director del despacho.'));
    }
}
// Después de subir: el servidor cuenta el archivo (y lo borra si no cabía en el plan)
async function diArchivoListo(ruta, bucket) {
    let r; try { r = await llamar('diArchivoListo', { did: DI.did, ruta, bucket }); } catch (e) { console.warn('espacio', e); return; }
    if (r && r.ok === false) throw new Error(r.mensaje);
}
function diBarra() {
    document.body.classList.toggle('di-sin-push', !(DI.plan && DI.plan.push));
    document.getElementById('titulo-usuario').innerText = DI.nombre;
    document.getElementById('di-h1').innerText = DI.nombre;
    document.getElementById('subtitulo-rol').innerText = DI.rol === 'director' ? 'Director · ' + DI.titular.nombre : 'Abogado · ' + (DI.miNombre || '');
    let b = document.getElementById('di-barra');
    if (!b) { b = document.createElement('div'); b.id = 'di-barra'; document.body.insertBefore(b, document.body.firstChild); }
    const p = DI.plan;
    const dias = p.tipo === 'prueba' ? ' · quedan ' + p.diasRestantes + ' días' : '';
    const etiqueta = DI.rol === 'cliente' ? (DI.relacion === 'familiar' ? 'Acceso de familiar' : 'Mi expediente') : p.nombre + dias;
    b.innerHTML = '<a href="despacho.html">← Despacho Iuris</a><span style="flex:1"></span><b>' + diEsc(DI.nombre) + '</b><span class="pl">' + diEsc(etiqueta) + '</span>';
    const sp = document.getElementById('seccion-portal');
    let a = document.getElementById('di-aviso-limite');
    if (DI.sobreLimite) {
        if (!a) { a = document.createElement('div'); a.id = 'di-aviso-limite'; a.className = 'di-limite'; sp.insertBefore(a, sp.firstChild); }
        a.innerHTML = DI.rol !== 'director' ? 'El despacho tiene <b>' + DI.uso + ' casos activos</b> y su plan permite <b>' + p.casos + '</b>. Por ahora los casos quedan <b>solo para consulta</b> hasta que el director archive casos o elija un plan.' : 'Tiene <b>' + DI.uso + ' casos activos</b> y el plan ' + diEsc(p.nombre) + ' permite <b>' + p.casos + '</b>. Sus casos quedan <b>solo para consulta</b>: archive los terminados (Condición → Archivado) o <a href="despacho.html">elija un plan</a>.';
    } else if (a) a.remove();
    diAccionesBarra();
}

// Antes de crear un caso nuevo se revisa el cupo del plan (el servidor también lo impide)
async function diPuedeGuardar(usuario) {
    try {
        const existe = (await db.ref('portal_independiente/' + usuario).once('value')).exists();
        const s = await llamar('diSesion', { did: DI.did });
        Object.assign(DI, { plan: s.plan, uso: s.uso, sobreLimite: s.sobreLimite, puedeCrear: s.puedeCrear });
        diBarra();
        if (DI.sobreLimite && existe && document.getElementById('adm-condicion').value === 'archivado') {
            // Con más casos que los del plan solo se permite archivar: se guarda únicamente la condición
            await db.ref('portal_independiente/' + usuario + '/condicion').set('archivado');
            const s2 = await llamar('diSesion', { did: DI.did });
            Object.assign(DI, { plan: s2.plan, uso: s2.uso, sobreLimite: s2.sobreLimite, puedeCrear: s2.puedeCrear });
            diBarra();
            alert('Caso archivado. ' + (DI.sobreLimite ? 'Aún tiene ' + DI.uso + ' casos activos; su plan permite ' + DI.plan.casos + '.' : 'Ya puede volver a editar sus casos.'));
            return false;
        }
        if (DI.sobreLimite) { alert('Su despacho tiene ' + DI.uso + ' casos activos y el plan ' + DI.plan.nombre + ' permite ' + DI.plan.casos + '. Archive casos terminados o elija un plan para seguir editando.'); return false; }
        if (!existe && !DI.puedeCrear) { alert('Su plan ' + DI.plan.nombre + ' permite ' + DI.plan.casos + ' casos activos y ya los tiene. Archive un caso terminado o elija un plan para agregar más.'); return false; }
        return true;
    } catch (e) { alert('No se pudo verificar su plan: ' + ((e && e.message) || e)); return false; }
}

// =====================================================================
// Ajustes de pantalla para los despachos (solo Despacho Iuris)
// =====================================================================
document.head.insertAdjacentHTML('beforeend', '<style>' +
    '#di-barra .di-acc{display:flex;gap:6px;flex-wrap:wrap;width:100%}' +
    '#di-barra .di-acc a,#di-barra .di-acc button{flex:1 1 auto;background:rgba(255,255,255,.12);color:#fff;border:1px solid rgba(255,255,255,.25);border-radius:10px;padding:8px 10px;font-size:13px;font-weight:600;text-align:center;text-decoration:none;cursor:pointer;font-family:inherit}' +
    '#di-barra .di-acc .di-mejorar{background:#d9b877;color:#0f1b3d;border-color:#d9b877}' +
    '.expediente-card .di-exp-cab{display:flex;align-items:center;gap:8px;cursor:pointer;margin:-4px -4px 10px;padding:10px 12px;background:#eef1fb;border-radius:8px;font-weight:700;color:#1a237e;user-select:none}' +
    '.expediente-card .di-exp-cab span{flex:1}.expediente-card .di-exp-cab i{font-style:normal;transition:transform .2s}' +
    '.expediente-card.di-cerrada > :not(.di-exp-cab){display:none!important}.expediente-card.di-cerrada .di-exp-cab{margin-bottom:-4px}.expediente-card.di-cerrada .di-exp-cab i{transform:rotate(-90deg)}' +
    '.di-exp-mas{display:block;width:100%;margin-top:10px;padding:12px!important;font-weight:bold}' +
    '#di-nota-seg{margin:0 0 14px}#di-nota-seg h6{font-size:1.05em!important;margin-bottom:6px!important}#di-nota-seg .di-nota-para{font-size:.85em;color:#555;margin:-4px 0 8px}' +
    '#di-tour-hueco{position:fixed;z-index:100000;border-radius:10px;box-shadow:0 0 0 9999px rgba(10,15,35,.62);pointer-events:none;transition:all .25s}' +
    '#di-tour-globo{position:fixed;z-index:100001;left:12px;right:12px;max-width:420px;margin:0 auto;background:#fff;border-radius:16px;padding:14px 16px;box-shadow:0 10px 30px rgba(0,0,0,.3);font-family:system-ui,sans-serif;color:#1d2433}' +
    '#di-tour-globo .t{display:flex;gap:10px;align-items:flex-start}#di-tour-globo .m{font-size:34px;line-height:1}#di-tour-globo .tt{display:block;font-size:16px;margin-bottom:4px}#di-tour-globo p{margin:0;font-size:14.5px;line-height:1.45}' +
    '#di-tour-globo .b{display:flex;gap:8px;align-items:center;margin-top:12px}#di-tour-globo .b span{flex:1;font-size:12px;color:#888}' +
    '#di-tour-globo button{border:0;border-radius:10px;padding:10px 14px;font-weight:700;font-size:14px;cursor:pointer}#di-tour-globo .sig{background:#1a237e;color:#fff}#di-tour-globo .sal{background:#f1f1f1;color:#555}' +
    '#di-ayuda{position:fixed;inset:0;z-index:100002;background:rgba(10,15,35,.55);display:flex;align-items:flex-end;justify-content:center;font-family:system-ui,sans-serif}' +
    '#di-ayuda .c{background:#fff;width:100%;max-width:560px;max-height:86vh;overflow:auto;border-radius:18px 18px 0 0;padding:18px 18px 24px;color:#1d2433}' +
    '#di-ayuda h3{margin:0 0 4px;font-size:19px}#di-ayuda .sub{color:#666;font-size:14px;margin:0 0 12px}#di-ayuda ol,#di-ayuda ul{padding-left:20px;margin:6px 0 12px}#di-ayuda li{margin:6px 0;font-size:15px;line-height:1.45}' +
    '#di-ayuda .tabs{display:flex;gap:6px;overflow-x:auto;margin:0 0 12px}#di-ayuda .tabs button{flex:none;border:1px solid #ddd;background:#fff;border-radius:20px;padding:7px 12px;font-size:13px;font-weight:600}#di-ayuda .tabs button.on{background:#1a237e;color:#fff;border-color:#1a237e}' +
    '#di-pasos{background:#fff;border:2px solid #d9b877;border-radius:14px;padding:12px 14px;margin:0 0 12px;font-family:system-ui,sans-serif;box-shadow:0 2px 10px rgba(0,0,0,.06)}#di-pasos .dp-cab{display:flex;justify-content:space-between;align-items:center;cursor:pointer;font-size:16px;color:#1a237e}#di-pasos .dp-cab span{font-weight:700;color:#7a5a1c;font-size:14px}' +
    '#di-pasos .dp-pista{height:8px;background:#eef0f7;border-radius:9px;margin:8px 0 6px;overflow:hidden}#di-pasos .dp-pista div{height:100%;background:linear-gradient(90deg,#d9b877,#2e7d32);border-radius:9px;transition:width .4s}' +
    '#di-pasos .dp-paso{display:flex;align-items:center;gap:10px;padding:9px 0;border-top:1px solid #f0f1f6}#di-pasos .dp-paso.ok .dp-tx b{color:#888;text-decoration:line-through}#di-pasos .dp-paso.sig{background:#fffaf0;margin:0 -8px;padding:9px 8px;border-radius:10px}' +
    '#di-pasos .dp-ic{font-size:20px;flex:none;width:26px;text-align:center}#di-pasos .dp-tx{flex:1;min-width:0}#di-pasos .dp-tx b{display:block;font-size:14px;color:#1d2433}#di-pasos .dp-tx small{color:#667;font-size:12px;line-height:1.3}' +
    '#di-pasos .dp-paso button{flex:none;border:0;background:#1a237e;color:#fff;border-radius:9px;padding:8px 10px;font-weight:700;font-size:12px}#di-pasos .dp-paso.sig button{background:#2e7d32}' +
    '#di-pasos .dp-pie{display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin-top:8px}#di-pasos .dp-pie button{border:1px solid #ddd;background:#fff;border-radius:9px;padding:6px 10px;font-size:12px}#di-pasos .dp-pie small{color:#888;font-size:11px}#di-pasos .dp-sig{font-size:13px;color:#555;margin-top:2px}' +
    '#di-ej-aviso{background:#fff8e1;border:1px solid #f0d58c;border-left:5px solid #d9b877;border-radius:12px;padding:10px 12px;margin:0 0 12px;font:14px/1.4 system-ui,sans-serif;color:#5b4515}#di-ej-aviso button{display:block;margin-top:8px;border:1px solid #e0c46e;background:#fff;color:#8a5a00;border-radius:9px;padding:7px 10px;font-weight:700;font-size:13px}' +
    '#di-ayuda .modo{display:flex;background:#eef0f7;border-radius:12px;padding:4px;margin:0 0 14px}#di-ayuda .modo button{flex:1;border:0;background:none;border-radius:9px;padding:10px 6px;font-weight:700;font-size:14px;color:#445}#di-ayuda .modo button.on{background:#fff;color:#1a237e;box-shadow:0 1px 4px rgba(0,0,0,.12)}' +
    '#di-ayuda .gu{border:1px solid #e3e6ef;border-radius:12px;margin:0 0 8px;overflow:hidden}#di-ayuda .gu>summary{list-style:none;display:flex;align-items:center;gap:10px;padding:12px;cursor:pointer;font-weight:700;font-size:15px}#di-ayuda .gu>summary::-webkit-details-marker{display:none}' +
    '#di-ayuda .gu .ic{font-size:22px;flex:none}#di-ayuda .gu .tx{flex:1}#di-ayuda .gu .tx small{display:block;font-weight:400;color:#667;font-size:13px;margin-top:2px}#di-ayuda .gu .vb{flex:none;background:#e8f5e9;color:#2e7d32;font-size:11px;font-weight:700;border-radius:20px;padding:3px 8px}' +
    '#di-ayuda .gu[open]>summary{background:#f6f7fb;border-bottom:1px solid #e3e6ef}#di-ayuda .gu .cu{padding:4px 14px 14px}#di-ayuda .gu .ver{width:100%;border:0;border-radius:10px;padding:12px;margin:10px 0 4px;background:#2e7d32;color:#fff;font-weight:700;font-size:15px}' +
    '#di-ayuda .tip{background:#fff8e1;border-left:4px solid #d9b877;border-radius:8px;padding:9px 11px;font-size:14px;line-height:1.4;margin:8px 0 0}#di-ayuda .grp{font-size:12px;font-weight:800;letter-spacing:.5px;color:#8a8fa3;text-transform:uppercase;margin:14px 2px 8px}' +
    '#di-video{position:fixed;inset:0;z-index:100003;background:rgba(0,0,0,.92);display:flex;flex-direction:column;align-items:center;justify-content:center;padding:12px;font-family:system-ui,sans-serif}#di-video video{max-width:100%;max-height:calc(100vh - 110px);border-radius:12px;background:#000}' +
    '#di-video .t{color:#fff;font-weight:700;margin:0 0 10px;text-align:center;font-size:15px}#di-video .x{margin-top:12px;border:0;border-radius:10px;padding:12px 22px;font-weight:700;font-size:15px;background:#fff;color:#1a237e}' +
    '#di-ayuda .pie{display:flex;gap:8px;margin-top:8px}#di-ayuda .pie button{flex:1;border:0;border-radius:10px;padding:12px;font-weight:700;font-size:15px}#di-ayuda .ok{background:#1a237e;color:#fff}#di-ayuda .rec{background:#fff4d6;color:#7a5a1c}' +
    '</style>');

// Acciones rápidas arriba (plan, abogados, membrete, ayuda)
function diAccionesBarra() {
    const b = document.getElementById('di-barra'); if (!b || !DI) return;
    let a = b.querySelector('.di-acc');
    if (!a) { a = document.createElement('div'); a.className = 'di-acc'; b.appendChild(a); }
    const p = DI.plan || {};
    let h = '';
    if (DI.rol === 'director') {
        h += p.tipo === 'despacho' ? '<a href="despacho.html?ver=plan">⭐ Mi plan</a>' : '<a class="di-mejorar" href="despacho.html?ver=plan">⭐ Mejorar mi plan</a>';
        h += '<a href="despacho.html?ver=equipo">👥 Agregar abogados</a>';
        h += '<button type="button" onclick="diIrMembrete()">🏷️ Membrete y logo</button>';
    }
    h += '<a href="jurisprudencia.html">📚 Jurisprudencia TSJ</a>';
    h += '<button type="button" onclick="diAyudaAbrir()">❓ Ayuda</button>';
    a.innerHTML = h;
}
function diIrMembrete() {
    const bt = document.getElementById('btn-tab-admin'); if (bt) bt.click();
    const m = document.getElementById('bloque-membrete');
    if (m) { if (m.tagName === 'DETAILS') m.open = true; setTimeout(() => m.scrollIntoView({ behavior: 'smooth', block: 'start' }), 80); }
}

// Reacomoda la pestaña Admin del director
function diAjustarAdmin() {
    const adm = document.getElementById('tab-admin'); if (!adm) return;
    const ocultar = el => { if (el) { el.style.display = 'none'; el.setAttribute('data-di-oculto', ''); } };
    // Fuera: revisión técnica de Firebase y la lista de cuentas (no le sirven al abogado)
    const diag = document.getElementById('btn-diag-fb'); if (diag) ocultar(diag.closest('details, .seccion-form'));
    const lc = document.getElementById('lista-cuentas-admin'); if (lc) ocultar(lc.parentElement);
    // Membrete y logo: arriba de todo
    const mbr = document.getElementById('bloque-membrete');
    if (mbr) { mbr.style.marginTop = '0'; const intro = adm.querySelector(':scope > p'); (intro || adm.firstElementChild).after(mbr); }
    // La nota con foto o archivo pasa a la pestaña Seguimiento (es lo que el cliente ve ahí)
    const inp = document.getElementById('input-imagen-unica'), seg = document.getElementById('tab-monitoreo');
    if (inp && seg && !document.getElementById('di-nota-seg')) {
        const caja = inp.parentElement; caja.id = 'di-nota-seg'; caja.style.marginTop = '0';
        const t = caja.querySelector('h6'); if (t) t.textContent = '📝 Agregar nota o documento al seguimiento';
        const para = document.createElement('div'); para.className = 'di-nota-para'; para.id = 'di-nota-para';
        if (t) t.after(para); else caja.prepend(para);
        const bt = document.getElementById('btn-guardar-imagen-nota'); if (bt) bt.textContent = '💾 Guardar nota (la verá el cliente)';
        const ref = document.getElementById('ex-seg-bottom') || seg.querySelector('#ex-seg-top');
        if (ref) ref.after(caja); else seg.appendChild(caja);
        const bs = document.getElementById('btn-tab-monitoreo'); if (bs) bs.addEventListener('click', diNotaPara);
        diNotaPara();
    }
    // Expedientes: cada uno se abre y se cierra con un toque; "Agregar" también al final
    const cont = document.getElementById('contenedor-expedientes-dinamicos');
    if (cont && !document.getElementById('di-exp-mas')) {
        const mas = document.createElement('button'); mas.type = 'button'; mas.id = 'di-exp-mas'; mas.className = 'btn-secundario di-exp-mas';
        mas.textContent = '➕ Agregar otro expediente'; mas.onclick = () => agregarCampoExpediente();
        cont.after(mas);
        cont.querySelectorAll('.expediente-card').forEach(c => diExpPreparar(c, false));
        new MutationObserver(ms => ms.forEach(m => m.addedNodes.forEach(n => { if (n.nodeType === 1 && n.classList.contains('expediente-card')) diExpPreparar(n, diExpAbrirNuevo); }))).observe(cont, { childList: true });
    }
}
function diNotaPara() {
    const el = document.getElementById('di-nota-para'); if (!el) return;
    const n = ((document.getElementById('adm-nombre-cliente') || {}).value || '').trim();
    el.innerHTML = n ? 'Se guarda en el caso de <b>' + diEsc(n) + '</b>. El cliente la verá aquí, en su seguimiento.' : '⚠️ Primero busque y cargue un cliente arriba (🔎 Buscar o 📋 Todos).';
}
let diExpAbrirNuevo = false;
if (typeof agregarCampoExpediente === 'function') {
    const origExp = agregarCampoExpediente;
    window.agregarCampoExpediente = agregarCampoExpediente = function (datos) {
        diExpAbrirNuevo = !datos || !Object.keys(datos).length;   // uno nuevo se abre; los que se cargan quedan cerrados
        try { return origExp.apply(this, arguments); } finally { setTimeout(() => { diExpAbrirNuevo = false; }, 0); }
    };
}
function diExpTitulo(card) {
    const v = s => ((card.querySelector(s) || {}).value || '').trim();
    const mat = v('.exp-materia') || 'Expediente', num = v('.exp-num');
    const i = Array.from(card.parentElement ? card.parentElement.children : []).indexOf(card) + 1;
    return '#' + (i || 1) + ' · ' + mat + (num ? ' · Exp. ' + num : ' · sin número');
}
function diExpPreparar(card, abierto) {
    if (card.querySelector(':scope > .di-exp-cab')) return;
    const cab = document.createElement('div'); cab.className = 'di-exp-cab';
    cab.innerHTML = '<span></span><i>▾</i>';
    const pintar = () => { cab.querySelector('span').textContent = '⚖️ ' + diExpTitulo(card); };
    cab.onclick = () => { card.classList.toggle('di-cerrada'); pintar(); };
    card.prepend(cab); pintar();
    card.addEventListener('input', pintar); card.addEventListener('change', pintar);
    if (abierto) { card.classList.remove('di-cerrada'); setTimeout(() => cab.scrollIntoView({ behavior: 'smooth', block: 'start' }), 60); }
    else card.classList.add('di-cerrada');
}

// =====================================================================
// Ayuda: recorrido con globitos la primera vez + manual de cada pestaña
// =====================================================================
const DI_MANUAL = {
    'tab-admin': ['🛠️ Admin: crear y editar casos', 'Aquí carga todo lo del caso. Cada sección se abre tocando su título.', [
        'Para un caso nuevo toque <b>➕ Nuevo</b> arriba. Para editar uno, búsquelo con <b>🔎</b> o toque <b>📋 Todos</b>.',
        '<b>1. Identificación del caso</b>: un código único del caso, por ejemplo la cédula del cliente (no se puede repetir).',
        '<b>2. Datos del cliente</b>: condición (activo, prospecto o archivado), abogado responsable, nombre, cédula, teléfono.',
        '<b>3. Apoyo familiar</b>: el familiar de contacto.',
        '<b>4. Expedientes</b>: toque <b>➕ Agregar otro expediente</b>, elija la materia y llene los datos. Toque la barra azul de cada expediente para abrirlo o cerrarlo.',
        '<b>🔑 Acceso del cliente</b>: cree el enlace para que el cliente o su familia vean el caso con su Gmail.',
        'Al final toque <b>💾 GUARDAR</b>. Nada se guarda hasta que toque ese botón.',
        '<b>🏷️ Membrete</b> (arriba): su logo y datos salen en todos los PDF.']],
    'tab-info': ['📁 Información', 'Es el resumen del caso, tal como lo ve el cliente.', [
        'Muestra los datos del cliente, sus expedientes, la etapa del caso y la próxima audiencia.',
        'En <b>📅 Todas las audiencias</b> toque <b>➕ Agregar audiencia</b> para cargar una audiencia con fecha, hora y aviso.',
        'En <b>🛠️ Actividades pendientes</b> toque <b>➕ Agregar actividad pendiente</b> para tareas como retirar copias o visitar al cliente. Todo eso pasa solo a la Agenda.',
        'Toque <b>🖨️ Generar PDF</b> para descargar un informe con su membrete y elegir qué incluir.']],
    'tab-computos': ['⚖️ Cómputos', 'Cálculos penales automáticos.', [
        'Con las fechas de detención y la condena cargadas en Admin, calcula pena cumplida, redenciones y fechas de beneficios.',
        'Si un dato está vacío, cárguelo en Admin → Expedientes y guarde.']],
    'tab-monitoreo': ['📊 Seguimiento', 'Lo que avanza el caso: notas, documentos, plazos y honorarios.', [
        'En <b>📝 Agregar nota o documento</b> escriba lo que pasó en el caso; puede adjuntar una foto o PDF. El cliente la ve aquí.',
        'Primero cargue el cliente con 🔎 arriba: la nota se guarda en ese caso.',
        'Las notas aparecen en orden, con fecha y abogado.']],
    'tab-bandeja': ['🔔 Avisos', 'Los avisos que llegan al teléfono.', [
        'Aquí ve los avisos enviados y recibidos.',
        'Active las notificaciones para recibir recordatorios de audiencias y vencimientos.']],
    'tab-agenda': ['🗓️ Agenda', 'Audiencias, citas y vencimientos de todos sus casos.', [
        'Se llena sola con las audiencias, actividades y plazos que cargue en cada caso (pestaña Información).',
        'Use las flechas ◀ ▶ o el calendario para ver otro día; <b>Hoy</b> lo regresa al día actual.',
        'Cuando termine una actividad toque <b>✔ Cumplida</b>. Si no tiene fecha o se venció, sigue apareciendo como <b>arrastrada</b> hasta cumplirla.',
        'Puede asignar cada actividad a un abogado del equipo; le llega un recordatorio el día antes y una hora antes.']],
    'tab-miscasos': ['📂 Mis casos', 'Los casos que el director le asignó.', [
        'Toque un caso para ver sus datos, agregar notas o documentos y enviar avisos al cliente.']]
};
const DI_TOUR = {
    director: [
        ['#di-barra .di-acc', '¡Bienvenido a su despacho!', 'Arriba tiene a mano su <b>plan</b>, el botón para <b>agregar abogados</b>, su <b>membrete y logo</b> y esta <b>ayuda</b>.'],
        ['#barra-admin-cliente', 'Sus clientes', 'Busque un cliente escribiendo 3 letras, vea todos con <b>📋 Todos</b>, o cree un caso con <b>➕ Nuevo</b>.'],
        ['#btn-tab-admin', 'Admin', 'Aquí carga y edita cada caso: datos del cliente, familia y expedientes.'],
        ['#btn-tab-info', 'Información', 'El resumen del caso, tal como lo ve el cliente. Desde aquí saca el PDF.'],
        ['#btn-tab-monitoreo', 'Seguimiento', 'Aquí escribe las notas del avance del caso. El cliente las ve en su teléfono.'],
        ['#btn-tab-agenda', 'Agenda', 'Todas las audiencias y vencimientos en un solo lugar, con recordatorios.'],
        ['#di-barra .di-acc button:last-child', '¿Dudas?', 'Toque <b>❓ Ayuda</b> en cualquier momento: tiene guías paso a paso con <b>videos de ejemplo</b> (registrar un caso, agendar audiencias, etc.).']
    ],
    abogado: [
        ['#di-barra', '¡Bienvenido!', 'Está trabajando en el despacho que lo invitó.'],
        ['#btn-tab-miscasos', 'Mis casos', 'Los casos que le asignó el director. Toque uno para agregar notas y documentos.'],
        ['#btn-tab-agenda', 'Agenda', 'Sus audiencias y vencimientos, con recordatorios al teléfono.'],
        ['#di-barra .di-acc button:last-child', '¿Dudas?', 'Toque <b>❓ Ayuda</b> cuando quiera.']
    ],
    cliente: [
        ['#btn-tab-info', 'Su caso', 'Aquí ve los datos de su caso y la próxima audiencia.'],
        ['#btn-tab-monitoreo', 'Seguimiento', 'Las notas y documentos que su abogado va agregando.'],
        ['#btn-tab-bandeja', 'Avisos', 'Los mensajes de su abogado. Active las notificaciones para no perderse nada.'],
        ['#di-barra .di-acc button:last-child', '¿Dudas?', 'Toque <b>❓ Ayuda</b> cuando quiera.']
    ]
};
const diRolAyuda = () => !DI ? 'cliente' : (DI.rol === 'director' ? 'director' : DI.rol === 'abogado' ? 'abogado' : 'cliente');
function diInstalada() { try { return (window.matchMedia && matchMedia('(display-mode: standalone)').matches) || window.navigator.standalone === true; } catch (e) { return false; } }
const diVisible = el => !!(el && el.offsetParent !== null && el.getBoundingClientRect().width > 0);
let diTourPasos = [], diTourI = 0;
function diTourIniciar(forzar) {
    const clave = 'di_tour_' + diRolAyuda();
    try { if (!forzar && localStorage.getItem(clave)) return; localStorage.setItem(clave, '1'); } catch (e) { }
    diTourPasos = (DI_TOUR[diRolAyuda()] || []).filter(p => diVisible(document.querySelector(p[0])));
    diTourI = 0; if (diTourPasos.length) diTourPaso();
}
function diTourPaso() {
    const p = diTourPasos[diTourI]; if (!p) return diTourFin();
    const el = document.querySelector(p[0]); if (!diVisible(el)) { diTourI++; return diTourPaso(); }
    el.scrollIntoView({ block: 'center', inline: 'center' });
    setTimeout(() => {
        const r = el.getBoundingClientRect();
        let h = document.getElementById('di-tour-hueco'); if (!h) { h = document.createElement('div'); h.id = 'di-tour-hueco'; document.body.appendChild(h); }
        Object.assign(h.style, { top: (r.top - 6) + 'px', left: (r.left - 6) + 'px', width: (r.width + 12) + 'px', height: (r.height + 12) + 'px' });
        let g = document.getElementById('di-tour-globo'); if (!g) { g = document.createElement('div'); g.id = 'di-tour-globo'; document.body.appendChild(g); }
        const ult = diTourI === diTourPasos.length - 1;
        g.innerHTML = '<div class="t"><div class="m">🦉</div><div><b class="tt">' + p[1] + '</b><p>' + p[2] + '</p></div></div>' +
            '<div class="b"><span>' + (diTourI + 1) + ' de ' + diTourPasos.length + '</span>' + (ult ? '' : '<button class="sal" onclick="diTourFin()">Saltar</button>') +
            '<button class="sig" onclick="diTourI++;diTourPaso()">' + (ult ? '¡Listo!' : 'Siguiente ›') + '</button></div>';
        const abajo = r.bottom + 14 + 180 < window.innerHeight;
        g.style.top = abajo ? (r.bottom + 14) + 'px' : 'auto';
        g.style.bottom = abajo ? 'auto' : (window.innerHeight - r.top + 14) + 'px';
    }, 250);
}
function diTourFin() { ['di-tour-hueco', 'di-tour-globo'].forEach(id => { const e = document.getElementById(id); if (e) e.remove(); }); }
// Guías paso a paso (con video de ejemplo; los datos de los videos son ficticios)
const DI_GUIAS = [
    { r: 'director', g: 'Casos', ic: '📁', t: 'Registrar un caso nuevo', d: 'Crear la ficha de un cliente', v: 'caso-nuevo', p: [
        'Arriba, junto al buscador, toque <b>➕ Nuevo</b>. Se abre la pestaña <b>🛠️ Admin</b> vacía.',
        'En <b>1. Identificación del caso</b> escriba un código único. Recomendado: la cédula del cliente (ej. V-18765432).',
        'En <b>2. Datos del cliente</b> elija la condición (Activo), el abogado responsable y escriba nombre, cédula y teléfono.',
        'En <b>3. Apoyo familiar</b> (opcional) anote al familiar de contacto y su teléfono.',
        'Baje hasta el final y toque <b>💾 GUARDAR</b>. Sin ese paso no se guarda nada.'],
      tip: 'Para buscarlo después, escriba 3 letras de su nombre en 🔎 o toque 📋 Todos.' },
    { r: 'director', g: 'Casos', ic: '⚖️', t: 'Agregar un expediente', d: 'Penal, civil, laboral, familia, registral…', v: 'expediente', p: [
        'Busque al cliente con <b>🔎</b> (3 letras) y tóquelo.',
        'Vaya a <b>🛠️ Admin</b> y baje a <b>4. Información Judicial y Expedientes</b>.',
        'Toque <b>➕ Agregar otro expediente</b>. Aparece una tarjeta nueva abierta.',
        'Elija la <b>materia</b> y llene número de expediente, tribunal, circuito y los demás datos que pida.',
        'Toque la <b>barra azul</b> de cada expediente para cerrarlo o abrirlo.',
        'Toque <b>💾 GUARDAR</b> al final.'],
      tip: 'Un mismo cliente puede tener varios expedientes de distintas materias.' },
    { r: 'director', g: 'Casos', ic: '🔎', t: 'Cargar pruebas y ver su avance', d: 'Barras de pruebas evacuadas', v: 'pruebas', p: [
        'Busque al cliente y tóquelo.',
        'Vaya a <b>📊 Seguimiento</b>. Arriba están las <b>barras de progreso</b> de cada expediente: general, testimoniales y documentales.',
        'Toque <b>➕ Agregar prueba</b>: escriba el testigo o documento, el tipo y el estatus. Puede adjuntar un PDF.',
        'Cuando se evacúe, toque el botón <b>Evacuada</b> (o <b>Incorporada</b>) en la tarjeta: la barra sube sola.'],
      tip: 'Las pruebas desistidas no cuentan en el porcentaje. El cliente ve las mismas barras.' },
    { r: 'director', g: 'Agenda', ic: '📅', t: 'Agendar una audiencia', d: 'Con recordatorio al teléfono', v: 'audiencia', p: [
        'Busque al cliente y tóquelo.',
        'En <b>📁 Información</b> abra <b>📅 Todas las audiencias</b>.',
        'Toque <b>➕ Agregar audiencia</b>.',
        'Elija el <b>tipo</b>, la <b>fecha</b> y la <b>hora</b>.',
        'En <b>Avisar</b> elija cuándo quiere el recordatorio (ej. 1 día y 1 hora antes). Escriba el lugar y elija el abogado responsable.',
        'Toque <b>💾 Guardar</b>. La audiencia aparece en la <b>🗓️ Agenda</b> de ese día.'],
      tip: 'Para recibir los avisos, active las notificaciones cuando el teléfono lo pida.' },
    { r: 'director', g: 'Agenda', ic: '🛠️', t: 'Agregar una actividad a la agenda', d: 'Retirar copias, consignar, visitar…', v: 'actividad', p: [
        'Busque al cliente y tóquelo.',
        'En <b>📁 Información</b> abra <b>🛠️ Actividades pendientes</b>.',
        'Toque <b>➕ Agregar actividad pendiente</b>.',
        'Escriba <b>qué hay que hacer</b> y dónde.',
        'Elija el <b>abogado responsable</b>: a él le llega el recordatorio.',
        'Ponga la fecha y la prioridad, y toque <b>💾 Guardar</b>.',
        'En la <b>🗓️ Agenda</b>, cuando la termine, toque <b>✔ Cumplida</b>.'],
      tip: 'Si la deja sin fecha, aparece todos los días como “arrastrada” hasta marcarla cumplida.' },
    { r: 'director', g: 'Seguimiento', ic: '📝', t: 'Escribir una nota de seguimiento', d: 'El cliente la ve en su teléfono', v: 'nota', p: [
        'Busque al cliente y tóquelo.',
        'Vaya a <b>📊 Seguimiento</b>.',
        'En <b>📝 Agregar nota o documento</b> escriba lo que pasó. Si quiere, adjunte una foto o PDF.',
        'Toque <b>💾 Guardar nota</b>. Queda con la fecha y el nombre del abogado.'],
      tip: 'Escriba en palabras sencillas: el cliente y su familia leen estas notas.' },
    { r: 'director', g: 'Clientes y equipo', ic: '🔑', t: 'Darle acceso al cliente o su familia', d: 'Para que vean su caso con su Gmail', v: 'acceso-cliente', p: [
        'Busque al cliente y tóquelo.',
        'En <b>🛠️ Admin</b> abra <b>🔑 Acceso del cliente y su familia</b>.',
        'Revise el nombre y elija si es el <b>cliente</b> o un <b>familiar</b>.',
        'Toque <b>🔗 Crear enlace de invitación</b>.',
        'Toque <b>💬 WhatsApp</b> y envíeselo. La persona lo abre y entra con su Gmail.'],
      tip: 'Solo puede ver su propio caso, nunca modificarlo. Puede quitarle el acceso cuando quiera desde el mismo lugar.' },
    { r: 'director', g: 'Clientes y equipo', ic: '👥', t: 'Invitar a un abogado a su equipo', d: 'Esencial: 3 · Profesional: 6 · Despacho: 20', v: 'invitar-abogado', p: [
        'Arriba toque <b>👥 Agregar abogados</b> (o en la pantalla de Despacho Iuris, la pestaña <b>👥 Equipo</b>).',
        'Escriba el nombre y el <b>Gmail</b> del abogado.',
        'Toque <b>Crear invitación</b> y envíele el enlace por WhatsApp.',
        'El abogado entra con ese mismo Gmail. Luego, en cada caso, elíjalo como <b>abogado responsable</b> para que lo vea en “Mis casos”.'],
      tip: 'El abogado solo ve los casos que usted le asigne.' },
    { r: 'director', g: 'Documentos', ic: '🖨️', t: 'Sacar el PDF del caso', d: 'Con su logo y membrete', v: 'pdf', p: [
        'Busque al cliente y tóquelo.',
        'En <b>📁 Información</b> toque <b>🖨️ Generar PDF del caso</b>.',
        'Marque las partes que quiere incluir y toque el botón para descargarlo o compartirlo.'],
      tip: 'Configure su logo y los datos del despacho una sola vez en 🏷️ Membrete y logo, arriba.' },
    { r: 'director', g: 'Mi cuenta', ic: '⭐', t: 'Mejorar mi plan o pagar', d: 'Pago móvil, transferencia, Zelle, Binance, Bre-B', p: [
        'Arriba toque <b>⭐ Mejorar mi plan</b>.',
        'Elija el plan y si paga por mes o por año (el año le regala 2 meses).',
        'Elija cómo pagar: se muestran los datos y el monto exacto en bolívares, dólares o pesos.',
        'Haga el pago desde su banco y escriba la <b>referencia</b>. Toque <b>Reportar pago</b>.',
        'El plan se activa de inmediato por 24 horas mientras confirmamos el pago.'] },
    { r: 'director', g: 'Mi cuenta', ic: '🏷️', t: 'Poner mi logo y membrete', d: 'Sale en todos los PDF', p: [
        'Arriba toque <b>🏷️ Membrete y logo</b>.',
        'Suba su logo (foto o imagen) y escriba el nombre del despacho, dirección, teléfono y correo.',
        'Toque guardar. Desde ese momento todos los PDF salen con su membrete.'] },
    { r: 'abogado', g: 'Mi trabajo', ic: '📂', t: 'Ver mis casos', d: 'Los que le asignó el director', p: [
        'Toque la pestaña <b>📂 Mis casos</b>.',
        'Toque un caso para ver sus expedientes y datos.',
        'Si no ve un caso, pídale al director que lo elija a usted como abogado responsable.'] },
    { r: 'abogado', g: 'Mi trabajo', ic: '🔎', t: 'Cargar pruebas y ver su avance', d: 'Barras de pruebas evacuadas', v: 'pruebas-abogado', p: [
        'En <b>📂 Mis casos</b> toque <b>📂 Abrir caso</b>.',
        'Baje a <b>🔎 Pruebas</b>: ve las barras de progreso del expediente (general, testimoniales y documentales).',
        'Toque <b>➕ Agregar prueba</b>, llene los datos y toque <b>💾 Guardar prueba</b>.',
        'Cuando se evacúe, toque <b>Evacuada</b> en la tarjeta de la prueba: la barra se actualiza.'],
      tip: 'El director recibe un aviso de cada prueba que usted registre o actualice.' },
    { r: 'abogado', g: 'Mi trabajo', ic: '📅', t: 'Agendar audiencias y actividades', d: 'Con recordatorio al teléfono', v: 'audiencia', p: [
        'Busque el caso con <b>🔎</b> y tóquelo.',
        'En <b>📁 Información</b> abra <b>📅 Todas las audiencias</b> o <b>🛠️ Actividades pendientes</b>.',
        'Toque <b>➕ Agregar</b>, llene fecha, hora y aviso, y toque <b>💾 Guardar</b>.',
        'Todo aparece en su <b>🗓️ Agenda</b>.'] },
    { r: 'abogado', g: 'Mi trabajo', ic: '🗓️', t: 'Usar la agenda', d: 'Lo que le toca cada día', p: [
        'Toque <b>🗓️ Agenda</b>. Ve las audiencias, actividades y plazos del día.',
        'Use ◀ ▶ para cambiar de día o <b>Hoy</b> para volver.',
        'Al terminar una actividad toque <b>✔ Cumplida</b>.'] },
    { r: 'cliente', g: 'Mi caso', ic: '📁', t: 'Ver mi caso', d: 'Datos, expedientes y próxima audiencia', p: [
        'Toque <b>📁 Información</b>: ahí están los datos de su caso y la próxima audiencia.',
        'En <b>📊 Seguimiento</b> lee las notas y documentos que su abogado va agregando.'] },
    { r: 'cliente', g: 'Mi caso', ic: '🔔', t: 'Recibir avisos en el teléfono', d: 'Para no perderse nada', p: [
        'Cuando el teléfono pregunte si permite notificaciones, toque <b>Permitir</b>.',
        'En <b>🔔 Avisos</b> verá los mensajes de su abogado.',
        'Consejo: instale la app en su pantalla de inicio desde el menú del navegador (“Agregar a pantalla de inicio”).'] }
];
let diAyudaModo = 'guias';
function diGuiasHtml() {
    const rol = diRolAyuda(); let h = '', g0 = '';
    DI_GUIAS.forEach((x, i) => {
        if (x.r !== rol) return;
        if (x.g !== g0) { h += '<div class="grp">' + x.g + '</div>'; g0 = x.g; }
        h += '<details class="gu" data-i="' + i + '"><summary><span class="ic">' + x.ic + '</span><span class="tx">' + x.t + '<small>' + x.d + '</small></span>' + (x.v ? '<span class="vb">▶ video</span>' : '') + '</summary><div class="cu">' +
            (x.v ? '<button class="ver" onclick="diVerVideo(' + i + ')">▶ Ver video de ejemplo</button>' : '') +
            '<ol>' + x.p.map(y => '<li>' + y + '</li>').join('') + '</ol>' + (x.tip ? '<div class="tip">💡 ' + x.tip + '</div>' : '') + '</div></details>';
    });
    return h || '<p class="sub">No hay guías para este perfil.</p>';
}
function diVerVideo(i) {
    const x = DI_GUIAS[i]; if (!x || !x.v) return;
    let c = document.getElementById('di-video');
    if (!c) { c = document.createElement('div'); c.id = 'di-video'; document.body.appendChild(c); }
    c.innerHTML = '<div class="t">' + x.ic + ' ' + x.t + '</div><video src="ayuda/' + x.v + '.mp4" controls autoplay playsinline preload="auto"></video>' +
        '<div class="t" style="font-weight:400;font-size:12px;opacity:.75;margin:8px 0 0">Ejemplo con datos ficticios</div><button class="x" onclick="diCerrarVideo()">✕ Cerrar video</button>';
}
function diCerrarVideo() { const c = document.getElementById('di-video'); if (c) { const v = c.querySelector('video'); if (v) v.pause(); c.remove(); } }
function diAyudaAbrir(tabId, modo) {
    diTourFin();
    if (modo) diAyudaModo = modo; else if (tabId) diAyudaModo = 'tab';
    const act = document.querySelector('.tab-content.active');
    const disp = Object.keys(DI_MANUAL).filter(k => diVisible(document.getElementById('btn-' + k)));
    tabId = tabId || (act && DI_MANUAL[act.id] ? act.id : disp[0]);
    const m = DI_MANUAL[tabId] || ['Ayuda', '', []];
    let c = document.getElementById('di-ayuda');
    if (!c) { c = document.createElement('div'); c.id = 'di-ayuda'; c.onclick = e => { if (e.target === c) c.remove(); }; document.body.appendChild(c); }
    let h = '<div class="c"><h3>❓ Ayuda</h3><p class="sub">Elija qué quiere hacer y siga los pasos. Las guías con <b>▶ video</b> le muestran cómo se hace.</p>' +
        '<div class="modo"><button class="' + (diAyudaModo === 'guias' ? 'on' : '') + '" onclick="diAyudaAbrir(null,\'guias\')">📘 ¿Cómo hago…?</button><button class="' + (diAyudaModo === 'tab' ? 'on' : '') + '" onclick="diAyudaAbrir(null,\'tab\')">📑 Cada pestaña</button></div>';
    if (diAyudaModo === 'guias') h += diGuiasHtml();
    else h += '<div class="tabs">' + disp.map(k => '<button class="' + (k === tabId ? 'on' : '') + '" onclick="diAyudaAbrir(\'' + k + '\')">' + DI_MANUAL[k][0].split(':')[0] + '</button>').join('') + '</div>' +
        '<h3>' + m[0] + '</h3><p class="sub">' + m[1] + '</p><ol>' + m[2].map(x => '<li>' + x + '</li>').join('') + '</ol>';
    if (DI && DI.rol === 'director') h += '<button class="ver" style="background:#1a237e" onclick="diPasosMostrar()">🚀 Ver mis primeros pasos</button>';
    h += '<div class="pie"><button class="rec" onclick="document.getElementById(\'di-ayuda\').remove();diTourIniciar(true)">🦉 Ver recorrido</button><button class="ok" onclick="document.getElementById(\'di-ayuda\').remove()">Cerrar</button></div></div>';
    c.innerHTML = h;
}

// =====================================================================
// Primeros pasos (director) y caso de ejemplo
// =====================================================================
const DI_PASOS = [
    ['ejemplo', '🧪', 'Explore el caso de ejemplo', 'Carlos Mendoza: expedientes, pruebas, notas y agenda ya cargados con datos ficticios.', 'Abrir el ejemplo', () => diAbrirEjemplo()],
    ['caso', '📁', 'Registre su primer caso real', 'Con la cédula del cliente como código.', '▶ Ver cómo', () => diVideoDe('caso-nuevo')],
    ['agenda', '📅', 'Agende una audiencia o actividad', 'Le llega el recordatorio al teléfono.', '▶ Ver cómo', () => diVideoDe('audiencia')],
    ['nota', '📝', 'Escriba una nota de seguimiento', 'El cliente la ve en su teléfono.', '▶ Ver cómo', () => diVideoDe('nota')],
    ['acceso', '🔑', 'Déle acceso a un cliente', 'Para que vea su caso con su Gmail.', '▶ Ver cómo', () => diVideoDe('acceso-cliente'), 'portalClientes'],
    ['avisos', '🔔', 'Active los avisos en su teléfono', 'Para no perder audiencias ni plazos.', 'Activar', () => diActivarAvisos(), 'push'],
    ['membrete', '🏷️', 'Ponga su logo y membrete', 'Saldrán en todos los PDF.', 'Ir', () => diIrMembrete()]
];
let diPasosDatos = null, diPasosT = 0;
const diClave = k => 'di_' + k + '_' + (DI && DI.did);
function diVideoDe(v) { const i = DI_GUIAS.findIndex(g => g.v === v && g.r === 'director'); if (i >= 0) diVerVideo(i); }
function diActivarAvisos() {
    if (typeof pushActivarClick === 'function' && document.getElementById('push-box') && window.Notification && Notification.permission === 'default') { pushActivarClick().then(() => diPasosCargar()); return; }
    alert(window.Notification && Notification.permission === 'denied' ? 'Los avisos están bloqueados en este navegador. Actívelos en los permisos del sitio (candado junto a la dirección) y vuelva a entrar.' : 'Toque el botón “🔔 Activar avisos” que aparece arriba, debajo de su nombre, y luego “Permitir”.');
}
function diAbrirEjemplo() {
    try { localStorage.setItem(diClave('ej_visto'), '1'); } catch (e) { }
    const dp = document.getElementById('di-pasos'); if (dp) dp.dataset.abierto = '0';   // se pliega para ver el caso
    if (typeof seleccionarClienteBuscador === 'function') seleccionarClienteBuscador('EJEMPLO');
    setTimeout(() => { const b = document.getElementById('btn-tab-info'); if (b) b.click(); window.scrollTo({ top: 0, behavior: 'smooth' }); diPasosPintar(); }, 700);
}
async function diPasosCargar() {
    if (!DI || DI.rol !== 'director') return;
    try { diPasosDatos = await llamar('diPasos', { did: DI.did }); } catch (e) { console.warn('pasos', e); return; }
    diPasosPintar();
}
function diPasosPintar() {
    const p = diPasosDatos; if (!p) return;
    let visto = false, oculto = false; try { visto = !!localStorage.getItem(diClave('ej_visto')); oculto = !!localStorage.getItem(diClave('pasos_oculto')); } catch (e) { }
    const hecho = { ejemplo: visto || p.caso || !p.ejemplo, caso: p.caso, agenda: p.agenda, nota: p.nota, acceso: p.acceso, avisos: p.avisos || (window.Notification && Notification.permission === 'granted'), membrete: p.membrete };
    const pasos = DI_PASOS.filter(x => !x[6] || p[x[6]]);
    const n = pasos.filter(x => hecho[x[0]]).length, total = pasos.length;
    let c = document.getElementById('di-pasos');
    if (oculto || n === total) { if (c) c.remove(); if (n === total && !oculto) { try { localStorage.setItem(diClave('pasos_oculto'), '1'); } catch (e) { } avisoRapido && avisoRapido('🎉 ¡Completó los primeros pasos! Ya domina lo esencial de Despacho Iuris.'); } return; }
    if (!c) {
        c = document.createElement('div'); c.id = 'di-pasos';
        const ancla = document.getElementById('barra-admin-cliente');
        if (!ancla || !ancla.parentNode) return;
        ancla.parentNode.insertBefore(c, ancla);
    }
    const abierto = c.dataset.abierto !== '0';
    const sig = pasos.find(x => !hecho[x[0]]);
    c.innerHTML = '<div class="dp-cab" onclick="const c=document.getElementById(\'di-pasos\');c.dataset.abierto=c.dataset.abierto===\'0\'?\'1\':\'0\';diPasosPintar()">' +
        '<b>🚀 Primeros pasos</b><span>' + n + ' de ' + total + ' ' + (abierto ? '▴' : '▾') + '</span></div>' +
        '<div class="dp-pista"><div style="width:' + Math.round(n / total * 100) + '%"></div></div>' +
        (abierto ? pasos.map((x, i) => '<div class="dp-paso' + (hecho[x[0]] ? ' ok' : '') + (sig && sig[0] === x[0] ? ' sig' : '') + '"><span class="dp-ic">' + (hecho[x[0]] ? '✅' : x[1]) + '</span><div class="dp-tx"><b>' + x[2] + '</b><small>' + x[3] + '</small></div>' +
            (hecho[x[0]] ? '' : '<button type="button" onclick="DI_PASOS[' + DI_PASOS.indexOf(x) + '][5]()">' + x[4] + '</button>') + '</div>').join('') +
            '<div class="dp-pie"><button type="button" onclick="try{localStorage.setItem(diClave(\'pasos_oculto\'),\'1\')}catch(e){};diPasosPintar()">Ocultar esta lista</button><small>La puede volver a ver en ❓ Ayuda.</small></div>'
            : (sig ? '<div class="dp-sig">Siguiente: ' + sig[1] + ' ' + sig[2] + '</div>' : ''));
}
function diPasosMostrar() { try { localStorage.removeItem(diClave('pasos_oculto')); } catch (e) { } const c = document.getElementById('di-ayuda'); if (c) c.remove(); diPasosCargar().then(() => { const p = document.getElementById('di-pasos'); if (p) p.scrollIntoView({ behavior: 'smooth', block: 'center' }); }); }
// Se actualiza solo después de guardar algo
document.addEventListener('click', e => {
    const b = e.target.closest('button'); if (!b || !DI || DI.rol !== 'director') return;
    if (/guardar|crear enlace|activar/i.test(b.textContent || '')) { clearTimeout(diPasosT); diPasosT = setTimeout(diPasosCargar, 3500); }
}, true);
// Aviso dentro del caso de ejemplo
function diEjemploAviso() {
    const sel = document.getElementById('select-cargar-cliente');
    const es = !!(sel && sel.value === 'EJEMPLO');
    let a = document.getElementById('di-ej-aviso');
    if (!es) { if (a) a.remove(); return; }
    try { localStorage.setItem(diClave('ej_visto'), '1'); } catch (e) { }
    if (!a) {
        const ancla = document.getElementById('barra-admin-cliente'); if (!ancla) return;
        a = document.createElement('div'); a.id = 'di-ej-aviso';
        a.innerHTML = '<b>🧪 Este es un caso de ejemplo</b> con datos ficticios. Recorra las pestañas: Información, Cómputos, Seguimiento y Agenda. Puede modificarlo con libertad.' +
            '<button type="button" onclick="diBorrarEjemplo()">🗑 Borrar el ejemplo</button>';
        ancla.parentNode.insertBefore(a, ancla.nextSibling);
    }
    diPasosPintar();
}
async function diBorrarEjemplo() {
    if (!confirm('¿Borrar el caso de ejemplo? Sus casos reales no se tocan.')) return;
    try {
        await db.ref('portal_independiente/EJEMPLO').remove();
        await db.ref('seguimiento_casos/EJEMPLO').remove();
        location.reload();
    } catch (e) { alert('No se pudo borrar: ' + ((e && e.message) || e)); }
}
if (typeof cargarClienteEnFormulario === 'function') {
    const _cargarCli = cargarClienteEnFormulario;
    window.cargarClienteEnFormulario = cargarClienteEnFormulario = function () { const r = _cargarCli.apply(this, arguments); setTimeout(diEjemploAviso, 300); return r; };
}

// Se llama cuando el despacho ya está abierto
function diDespuesDeEntrar() {
    try { diAccionesBarra(); } catch (e) { console.warn(e); }
    if (DI && DI.rol === 'director') { try { diAjustarAdmin(); } catch (e) { console.warn('ajustes', e); } }
    setTimeout(() => diTourIniciar(false), 900);
    if (DI && DI.rol === 'director') setTimeout(diPasosCargar, 1200);
}
