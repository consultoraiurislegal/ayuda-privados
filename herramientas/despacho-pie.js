// ===== Despacho Iuris: abrir la sesión del despacho =====
function diPantalla(html) {
    let c = document.getElementById('di-cargando');
    if (!c) { c = document.createElement('div'); c.id = 'di-cargando'; document.body.appendChild(c); }
    c.innerHTML = html;
}
diPantalla('<div class="g"></div><div>Abriendo su despacho…</div>');
const diEsc = t => String(t == null ? '' : t).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

async function diEntrar(user) {
    let pedido = '';
    try { pedido = new URLSearchParams(location.search).get('d') || localStorage.getItem('di_ctx') || ''; } catch (e) { }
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
    try { _mbrIniciado = true; mbrCargar(); } catch (e) { }
    diBarra();
    const c = document.getElementById('di-cargando'); if (c) c.remove();
}

function diBarra() {
    document.getElementById('titulo-usuario').innerText = DI.nombre;
    document.getElementById('di-h1').innerText = DI.nombre;
    document.getElementById('subtitulo-rol').innerText = DI.rol === 'director' ? 'Director · ' + DI.titular.nombre : 'Abogado · ' + (DI.miNombre || '');
    let b = document.getElementById('di-barra');
    if (!b) { b = document.createElement('div'); b.id = 'di-barra'; document.body.insertBefore(b, document.body.firstChild); }
    const p = DI.plan;
    const dias = p.tipo === 'prueba' ? ' · quedan ' + p.diasRestantes + ' días' : '';
    b.innerHTML = '<a href="despacho.html">← Despacho Iuris</a><span style="flex:1"></span><b>' + diEsc(DI.nombre) + '</b><span class="pl">' + diEsc(p.nombre) + diEsc(dias) + '</span>';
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
