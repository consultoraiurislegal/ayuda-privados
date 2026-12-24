#!/usr/bin/env python3
"""Genera despacho-app.html (portal de cada despacho de Despacho Iuris) a partir de portal-cliente.html.

Uso:  python3 herramientas/generar_despacho.py
El portal de Consultora Iuris no se modifica. Cada cambio se verifica: si el portal
cambió y un punto ya no coincide, el generador se detiene con un mensaje claro.
"""
import os, re, sys

RAIZ = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
ORIGEN = os.path.join(RAIZ, 'portal-cliente.html')
DESTINO = os.path.join(RAIZ, 'despacho-app.html')
s = open(ORIGEN, encoding='utf-8').read()

def cambiar(viejo, nuevo, veces=1):
    global s
    n = s.count(viejo)
    if n != veces:
        sys.exit('ERROR: se esperaba encontrar %d vez/veces y se encontró %d:\n%s' % (veces, n, viejo[:200]))
    s = s.replace(viejo, nuevo)

# ---------- 1. Cabecera y título ----------
cambiar('<title>Portal Jurídico - Consultora Iuris</title>', '<title>Despacho Iuris</title>')
cambiar('<meta name="apple-mobile-web-app-title" content="Portal Iuris">', '<meta name="apple-mobile-web-app-title" content="Despacho Iuris">')
cambiar("document.title = (n ? '(' + n + ') ' : '') + 'Portal Jurídico - Consultora Iuris';",
        "document.title = (n ? '(' + n + ') ' : '') + 'Despacho Iuris';")

CABECERA_DI = open(os.path.join(RAIZ, 'herramientas', 'despacho-cabecera.js'), encoding='utf-8').read()
PIE_DI = open(os.path.join(RAIZ, 'herramientas', 'despacho-pie.js'), encoding='utf-8').read()
cambiar('<script src="https://www.gstatic.com/firebasejs/8.10.0/firebase-messaging.js"></script>',
        '<script src="https://www.gstatic.com/firebasejs/8.10.0/firebase-messaging.js"></script>\n<script>\n' + CABECERA_DI + '\n</script>')

cambiar('<header>\n    <h1>CONSULTORA IURIS</h1>\n    <p>Portal de Gestión y Expedientes Judiciales</p>',
        '<header>\n    <h1 id="di-h1">DESPACHO IURIS</h1>\n    <p>Portal de Gestión y Expedientes Judiciales</p>')

cambiar("        if (sec.id) det.id = sec.id;   // conserva el id para poder mostrar/ocultar según el rol",
        "        if (sec.id) det.id = sec.id;   // conserva el id para poder mostrar/ocultar según el rol\n        if (sec.hasAttribute('data-di-oculto')) det.setAttribute('data-di-oculto', '');")

cambiar("        iniciarPanelConsultas(usuario, datos, false);\n        return;",
        "        if (!MODO_DI) iniciarPanelConsultas(usuario, datos, false);   // el chat de la página web es solo del portal original\n        return;")
cambiar("function registrarVisitaUsuario(usuarioId, nombreCliente, rolUsuario) {\n    if (visitaKey) return;",
        "function registrarVisitaUsuario(usuarioId, nombreCliente, rolUsuario) {\n    if (MODO_DI || visitaKey) return;   // Despacho Iuris no lleva registro de visitas")

cambiar("Todavía no hay abogados con cuenta. Créelos en <b>Credenciales de Acceso → Rol: Abogado</b>.",
        "Todavía no tiene abogados en su equipo. Invítelos desde <b>Despacho Iuris → Equipo</b> (plan Despacho o prueba gratis).")

cambiar("    if (file.size > 25 * 1024 * 1024) throw new Error('El archivo supera 25 MB. Comprímalo e intente de nuevo.');",
        "    if (file.size > 25 * 1024 * 1024) throw new Error('El archivo supera 25 MB. Comprímalo e intente de nuevo.');\n    if (MODO_DI) await diRevisarEspacio(file.size);   // espacio del plan del despacho")

cambiar("            const url = await snap.ref.getDownloadURL();",
        "            const url = await snap.ref.getDownloadURL();\n            if (MODO_DI) await diArchivoListo(ruta, bucket);   // el servidor lo cuenta en el espacio del plan")

# ---------- 2. Conexión: datos del despacho, sesión con Gmail y funciones ----------
cambiar("    if (!firebase.apps.length) { firebase.initializeApp(firebaseConfig); }\n    const db = firebase.database();",
        "    const db = diDb;   // Despacho Iuris: todo se guarda en di/t/<despacho>/")
cambiar("    const llamar = (nombre, datos) => firebase.app().functions('us-central1').httpsCallable(nombre)(datos || {}).then(r => r.data);",
        "    const llamar = (nombre, datos) => diLlamar(nombre, datos || {}, (n, d) => diApp.functions('us-central1').httpsCallable(n)(d).then(r => r.data));")
cambiar("    async function entrarConUsuarioAuth(user) {\n        if (_sesionIniciada) return;",
        "    async function entrarConUsuarioAuth(user) {\n        if (_sesionIniciada) return;\n        if (MODO_DI) return diEntrar(user);")
cambiar("firebase.auth().onAuthStateChanged(u => { if (u && !u.isAnonymous && !_mbrIniciado) { _mbrIniciado = true; mbrCargar(); } });",
        "// Despacho Iuris: el membrete se carga al abrir la sesión del despacho (diEntrar)")

# ---------- 3. Casos sin usuario/clave: el acceso de clientes será por invitación con Gmail ----------
cambiar("        let crearCred = true;", "        let crearCred = !MODO_DI;")
cambiar("        if (rol === 'cliente' && !existeCuenta) {", "        if (!MODO_DI && rol === 'cliente' && !existeCuenta) {")
cambiar("        if (rol === 'abogado') { await guardarAbogadoCompleto(usuario, clave); return; }",
        "        if (rol === 'abogado') { await guardarAbogadoCompleto(usuario, clave); return; }\n        if (MODO_DI && !(await diPuedeGuardar(usuario))) return;")

# ---------- 4. Archivos en la carpeta del despacho ----------
cambiar("    const ruta = 'documentos_clientes/' + (prefijo || 'archivo')",
        "    const ruta = 'di/' + DI.did + '/documentos/' + (prefijo || 'archivo')")
cambiar(".ref('documentos_clientes/_diag_' + Date.now() + '.txt')", ".ref('di/' + DI.did + '/documentos/_diag_' + Date.now() + '.txt')")

# ---------- 5. Lo exclusivo de Consultora Iuris no se usa ----------
cambiar("            cargarRegistroVisitasAdmin();\n            iniciarPanelConsultas(usuario, datos, true);\n            iniciarModeracion();",
        "            // Despacho Iuris: sin chat de la página web, moderación de testimonios ni estadísticas de visitas")
cambiar('<h5>1. Credenciales de Acceso</h5>', '<h5>1. Identificación del caso</h5>')
cambiar('<label style="font-size:0.85em; font-weight:bold;">Usuario o Cédula de Acceso:</label>',
        '<label style="font-size:0.85em; font-weight:bold;">Código del caso (cédula del cliente o un nombre corto, sin puntos):</label>')
cambiar('<label style="font-size:0.85em; font-weight:bold;">Contraseña:</label>', '<label data-di-oculto style="font-size:0.85em; font-weight:bold;">Contraseña:</label>')
cambiar('<input type="text" id="adm-clave" ', '<input type="text" data-di-oculto id="adm-clave" ')
cambiar('<small style="display:block;margin:-4px 0 8px;color:#555">Si es un cliente que no va a ingresar',
        '<small data-di-oculto style="display:block;margin:-4px 0 8px;color:#555">Si es un cliente que no va a ingresar')
cambiar('<label style="font-size:0.85em; font-weight:bold;">Rol en el Sistema:</label>', '<label data-di-oculto style="font-size:0.85em; font-weight:bold;">Rol en el Sistema:</label>')
cambiar('<select id="adm-rol" class="input-field" onchange="alternarRolAdmin()">', '<select id="adm-rol" data-di-oculto class="input-field" onchange="alternarRolAdmin()">')
cambiar('<option value="Dr. Charles Reyes">Dr. Charles Reyes</option>', '<option value="" id="di-opt-titular"></option>')
cambiar('<option value="Dra. Asociada Iuris">Dra. Asociada Iuris</option>', '')
cambiar('placeholder="Ej: Consultora Iuris"', 'placeholder="Ej: Pérez &amp; Asociados"')
cambiar('placeholder="Ej: San Cristóbal, Táchira · 0424-7640846 · correo@ejemplo.com"', 'placeholder="Ej: Ciudad, Estado · 0414-0000000 · correo@ejemplo.com"')
# ---------- Instalar la app: se instala Despacho Iuris (no el Portal de la Consultora) ----------
cambiar('<link rel="manifest" href="manifest-portal.json">', '<link rel="manifest" href="manifest-despacho.json">')
cambiar('📲 Instalar el portal en mi teléfono', '📲 Instalar Despacho Iuris en mi teléfono', 2)
cambiar('primero instale el portal (Compartir', 'primero instale la app (Compartir')
cambiar('</body>', '<script>\n' + PIE_DI + '\n</script>\n</body>')
cambiar('data-pag="portal"', 'data-pag="despacho"')   # estadísticas: se cuenta como Despacho Iuris

# ---------- 6. Nombre del despacho en lugar de "Consultora Iuris" dentro del código ----------
NOMBRES = [('Consultora Iuris', 'NOMBRE_DESP'), ('Dr. Charles Reyes', 'NOMBRE_TITULAR'), ('584247640846', 'TEL_TITULAR')]

def reemplazar_en_js(js):
    """Cambia los textos fijos por variables solo dentro de cadenas de JavaScript."""
    out, i, n, q = [], 0, len(js), None
    while i < n:
        c = js[i]
        if q is None:
            if js.startswith('//', i):
                j = js.find('\n', i); j = n if j < 0 else j
                out.append(js[i:j]); i = j; continue
            if js.startswith('/*', i):
                j = js.find('*/', i + 2); j = n if j < 0 else j + 2
                out.append(js[i:j]); i = j; continue
            if c == '/':   # expresión regular literal: se copia tal cual
                k = len(''.join(out)) - 1
                prev = ''.join(out).rstrip()[-1:] if out else ''
                if prev == '' or prev in '(,=:[!&|?{};+-*%<>~^' or ''.join(out).rstrip().endswith(('return', 'typeof')):
                    j, clase = i + 1, False
                    while j < n and js[j] != '\n':
                        if js[j] == '\\': j += 2; continue
                        if js[j] == '[': clase = True
                        elif js[j] == ']': clase = False
                        elif js[j] == '/' and not clase: break
                        j += 1
                    if j < n and js[j] == '/':
                        out.append(js[i:j + 1]); i = j + 1; continue
            if c in '\'"`':
                q = c
            out.append(c); i += 1; continue
        if c == '\\':
            out.append(js[i:i + 2]); i += 2; continue
        if c == q:
            q = None; out.append(c); i += 1; continue
        hecho = False
        for txt, var in NOMBRES:
            if js.startswith(txt, i):
                out.append(('${' + var + '}') if q == '`' else (q + ' + ' + var + ' + ' + q))
                i += len(txt); hecho = True; break
        if not hecho:
            out.append(c); i += 1
    return ''.join(out)

partes = re.split(r'(<script(?![^>]*\bsrc=)[^>]*>.*?</script>)', s, flags=re.S)
s = ''.join(reemplazar_en_js(p) if p.startswith('<script') else p for p in partes)
for txt, _ in NOMBRES:
    resto = [m.start() for m in re.finditer(re.escape(txt), s)]
    for pos in resto:
        linea = s.count('\n', 0, pos) + 1
        print('Aviso: queda "%s" en la línea %d (texto fuera del código)' % (txt, linea))

aviso = '<!-- ARCHIVO GENERADO por herramientas/generar_despacho.py desde portal-cliente.html. No lo edite a mano: edite el portal y vuelva a generar. -->\n'
s = s.replace('<!DOCTYPE html>', '<!DOCTYPE html>\n' + aviso.strip(), 1)
open(DESTINO, 'w', encoding='utf-8').write(s)
print('Listo: despacho-app.html generado (%d KB)' % (len(s) // 1024))
