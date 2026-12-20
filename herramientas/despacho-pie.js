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
    try { s = await llamar('diSesion', { did: pedido === 'cliente' ? '' : pedido }); }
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
            diPantalla('<div style="font-size:40px">👥</div><div style="max-width:380px">El plan <b>' + diEsc(s.plan.nombre) + '</b> de <b>' + diEsc(s.nombre) + '</b> no incluye equipo de abogados. Cuando el director active el plan Despacho podrá volver a trabajar aquí. Sus casos y notas siguen guardados.</div><a href="despacho.html">Volver</a>');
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
