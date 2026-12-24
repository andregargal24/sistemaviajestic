// Núcleo del panel: sesión, API, rutas, formularios en ventana y utilidades.
const Panel = (() => {
  const S = { token: localStorage.getItem('vj_token'), user: null, vistas: {} };
  const $ = (s, r = document) => r.querySelector(s);
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const dinero = (n, m = 'MXN') => new Intl.NumberFormat('es-MX', { style: 'currency', currency: m }).format(Number(n) || 0) + (m === 'USD' ? ' USD' : '');
  const MESES = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic'];
  const fecha = (f) => { if (!f) return '—'; const [y, m, d] = String(f).slice(0, 10).split('-').map(Number); return `${d} ${MESES[m - 1]} ${y}`; };
  const fechaHora = (f) => f ? new Date(f).toLocaleString('es-MX', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'America/Mexico_City' }) : '—';
  const hoyISO = () => new Date().toLocaleDateString('sv-SE', { timeZone: 'America/Mexico_City' });

  async function api(metodo, ruta, cuerpo) {
    const r = await fetch(ruta, { method: metodo, headers: { 'Content-Type': 'application/json', ...(S.token ? { Authorization: 'Bearer ' + S.token } : {}) }, body: cuerpo ? JSON.stringify(cuerpo) : undefined });
    let j = null; try { j = await r.json(); } catch { /* sin cuerpo */ }
    if (r.status === 401 && S.token) { salir(); throw new Error('Tu sesión expiró'); }
    if (!r.ok) throw new Error((j && j.error) || 'Error ' + r.status);
    return j;
  }
  function toast(msg, error) {
    const t = document.createElement('div'); t.className = 'toast' + (error ? ' err' : ''); t.textContent = msg;
    $('#toasts').appendChild(t); setTimeout(() => t.remove(), error ? 6000 : 3500);
  }
  const falla = (e) => toast(e.message || String(e), true);

  // PDF con sesión: se baja con el encabezado Authorization y se DESCARGA solo (sin abrir pestañas en blanco)
  async function traerArchivo(ruta) {
    const r = await fetch(ruta, { headers: { Authorization: 'Bearer ' + S.token } });
    if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || 'No se pudo abrir el archivo');
    const nombre = ((r.headers.get('Content-Disposition') || '').match(/filename="([^"]+)"/) || [])[1] || 'documento.pdf';
    return { nombre, blob: await r.blob() };
  }
  async function abrirPdf(ruta) {
    try {
      const { nombre, blob } = await traerArchivo(ruta);
      const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = nombre;
      document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 60000);
      toast('Descargando ' + nombre);
    } catch (e) { falla(e); }
  }
  // Para revisar comprobantes del cliente (imagen o PDF) sin salir de la pantalla: se muestran en una ventana
  async function verArchivo(ruta) {
    try {
      const { nombre, blob } = await traerArchivo(ruta), url = URL.createObjectURL(blob);
      const m = modal(`<h2>${esc(nombre)}</h2>${blob.type.startsWith('image/') ? `<img src="${url}" alt="" style="max-width:100%;max-height:70vh;display:block;margin:0 auto">` : `<iframe src="${url}" style="width:100%;height:70vh;border:0"></iframe>`}
        <div class="pie"><a class="btn" href="${url}" download="${esc(nombre)}">Descargar</a><button class="btn primary" id="vCerrar">Cerrar</button></div>`, { ancho: true });
      $('#vCerrar', m).onclick = cerrarModal;
    } catch (e) { falla(e); }
  }

  // Adjuntar la foto o el PDF de un comprobante. La foto del celular se reduce antes de subirla.
  const campoArchivo = (etiqueta = 'Comprobante (foto o PDF, opcional)') => `<label>${esc(etiqueta)}<input type="file" name="archivo" accept="image/*,application/pdf"></label>`;
  async function leerAdjuntoForm(f) {
    const el = f.elements.archivo, file = el && el.files && el.files[0];
    if (!file) return null;
    let blob = file;
    if (file.type.startsWith('image/') && file.size > 700 * 1024) {
      try {
        const bmp = await createImageBitmap(file), k = Math.min(1, 1800 / Math.max(bmp.width, bmp.height));
        const c = document.createElement('canvas'); c.width = Math.round(bmp.width * k); c.height = Math.round(bmp.height * k);
        c.getContext('2d').drawImage(bmp, 0, 0, c.width, c.height);
        blob = await new Promise((ok) => c.toBlob(ok, 'image/jpeg', 0.85));
      } catch { throw new Error('No se pudo leer la imagen. Usa una foto JPG o PNG, o un PDF'); }
    } else if (!file.type.startsWith('image/') && file.type !== 'application/pdf') throw new Error('Solo se aceptan imágenes o PDF');
    if (blob.size > 5 * 1024 * 1024) throw new Error('El archivo pesa más de 5 MB');
    const datos = await new Promise((ok, no) => { const r = new FileReader(); r.onload = () => ok(String(r.result).split(',')[1]); r.onerror = no; r.readAsDataURL(blob); });
    return { datos };
  }

  // En celular las tablas se muestran como tarjetas: cada celda lleva el nombre de su columna
  function etiquetarTablas(raiz) {
    raiz.querySelectorAll('table:not(.resp)').forEach((t) => {
      const filas = [...t.querySelectorAll('tr')], cab = filas.find(r => r.querySelector('th'));
      if (!cab) { t.classList.add('resp', 'sin-cab'); return; } // sin encabezados: cada fila es una tarjeta simple
      const cols = [...cab.children].map(h => h.textContent.trim());
      filas.forEach((tr) => { if (tr !== cab) [...tr.children].forEach((td, i) => { if (td.tagName === 'TD' && cols[i]) td.dataset.l = cols[i]; }); });
      t.classList.add('resp');
    });
  }
  let _etq = false;
  new MutationObserver(() => { if (_etq) return; _etq = true; queueMicrotask(() => { _etq = false; etiquetarTablas(document.body); }); })
    .observe(document.body, { childList: true, subtree: true });

  // ---------- Ventanas y formularios ----------
  function cerrarModal() { $('#modalRoot').innerHTML = ''; }
  function modal(html, { ancho = false } = {}) {
    $('#modalRoot').innerHTML = `<div class="modal-bg"><div class="modal ${ancho ? 'ancho' : ''}">${html}</div></div>`;
    $('.modal-bg').addEventListener('mousedown', (e) => { if (e.target.classList.contains('modal-bg')) cerrarModal(); });
    return $('.modal');
  }
  function campoHtml(c, v) {
    const val = v ?? c.v ?? '';
    const req = c.req ? 'required' : '';
    if (c.t === 'select') return `<label>${esc(c.l)}<select name="${c.n}" ${req}>${(c.opts || []).map(([k, t]) => `<option value="${esc(k)}" ${String(k) === String(val) ? 'selected' : ''}>${esc(t)}</option>`).join('')}</select></label>`;
    if (c.t === 'textarea') return `<label>${esc(c.l)}<textarea name="${c.n}" rows="3" ${req}>${esc(val)}</textarea></label>`;
    if (c.t === 'checkbox') return `<label class="chk"><input type="checkbox" name="${c.n}" ${val ? 'checked' : ''}> ${esc(c.l)}</label>`;
    return `<label>${esc(c.l)}<input name="${c.n}" type="${c.t || 'text'}" value="${esc(val)}" ${c.step ? `step="${c.step}"` : ''} ${c.ph ? `placeholder="${esc(c.ph)}"` : ''} ${c.list ? `list="${c.list}" autocomplete="off"` : ''} ${req}></label>`;
  }
  // formulario en ventana. campos: [{n,l,t,v,opts,req}] ; los pares de campos con `dos:true` van en la misma fila
  function formulario({ titulo, campos, valores = {}, ok = 'Guardar', onSubmit, extra = '', extraFin = '', ancho, alEnviar }) {
    let html = '';
    for (let i = 0; i < campos.length; i++) {
      const c = campos[i];
      if (c.dos && campos[i + 1]) { html += `<div class="dos">${campoHtml(c, valores[c.n])}${campoHtml(campos[i + 1], valores[campos[i + 1].n])}</div>`; i++; }
      else html += campoHtml(c, valores[c.n]);
    }
    const m = modal(`<h2>${esc(titulo)}</h2><form class="form">${extra}${html}${extraFin}<p class="error" id="mError"></p><div class="pie"><button type="button" class="btn" id="mCancel">Cancelar</button><button class="btn primary">${esc(ok)}</button></div></form>`, { ancho });
    $('#mCancel', m).onclick = cerrarModal;
    const f = $('form', m); const first = f.querySelector('input,select,textarea'); if (first) first.focus();
    f.onsubmit = async (ev) => {
      ev.preventDefault();
      const d = {};
      for (const c of campos) { const el = f.elements[c.n]; d[c.n] = c.t === 'checkbox' ? el.checked : el.value; }
      if (alEnviar) alEnviar(d, f);
      const b = f.querySelector('button.primary'); b.disabled = true;
      try { await onSubmit(d); cerrarModal(); } catch (e) { const er = $('#mError', m); if (er && document.contains(er)) er.textContent = e.message; else toast(e.message, true); b.disabled = false; }
    };
    return m;
  }
  function confirmar(mensaje, ok = 'Aceptar') {
    return new Promise((res) => {
      const m = modal(`<h2>Confirmar</h2><p>${esc(mensaje)}</p><div class="pie"><button class="btn" id="cN">Cancelar</button><button class="btn primary" id="cS">${esc(ok)}</button></div>`);
      $('#cN', m).onclick = () => { cerrarModal(); res(false); };
      $('#cS', m).onclick = () => { cerrarModal(); res(true); };
    });
  }
  async function copiar(texto) {
    try { await navigator.clipboard.writeText(texto); toast('Copiado'); } catch { toast('No se pudo copiar; selecciónalo manualmente', true); }
  }

  const badge = (estado, texto) => `<span class="badge ${esc(estado)}">${esc(texto || estado)}</span>`;
  const ESTADOS = { cotizacion: 'Cotización', confirmado: 'Confirmado', parcial: 'Pago parcial', liquidado: 'Liquidado', cancelado: 'Cancelado' };
  const badgeEstado = (e) => badge(e, ESTADOS[e] || e);
  function badgeUrgencia(u) {
    if (!u) return '';
    const t = u.dias < 0 ? `Vencido hace ${-u.dias} d` : u.dias === 0 ? 'Vence hoy' : u.dias === 1 ? 'Mañana' : `En ${u.dias} d`;
    return badge(u.nivel, t);
  }

  // ---------- Rutas ----------
  const NAV = [
    ['dashboard', 'Inicio'], ['expedientes', 'Expedientes'], ['clientes', 'Clientes'], ['recordatorios', 'Recordatorios', 'rec'],
    ['limites', 'Time limits'], ['pagos', 'Pagos'], ['pagosprov', 'Pagos a proveedor', 'admin'], ['saldosprov', 'Saldos a favor', 'admin'], ['proveedores', 'Proveedores'],
    ['---', 'Administración', 'admin'], ['cupones', 'Cupones', 'admin'], ['usuarios', 'Usuarios', 'admin'], ['auditoria', 'Bitácora', 'admin'], ['config', 'Configuración', 'admin'],
  ];
  function pintarNav(ruta) {
    const admin = S.user.rol === 'admin';
    $('#nav').innerHTML = NAV.filter(n => n[2] !== 'admin' || admin).map(([k, t, x]) =>
      k === '---' ? `<div class="sep">${t}</div>` : `<a href="#/${k}" class="${k === ruta ? 'on' : ''}">${t}${x === 'rec' || x === 'comp' ? `<span class="pill hidden" data-pill="${x}"></span>` : ''}</a>`).join('') +
      `<a href="#" id="cambiarPass" class="bottom">Cambiar contraseña</a><a href="#" id="salir">Cerrar sesión</a>`;
    $('#cambiarPass').onclick = (e) => { e.preventDefault(); cambiarPassword(); };
    $('#salir').onclick = (e) => { e.preventDefault(); salir(); };
    $('#nav').classList.remove('open');
  }
  async function pintarPills() {
    try {
      const d = await api('GET', '/api/dashboard');
      const set = (k, n) => { const el = $(`[data-pill="${k}"]`); if (el) { el.textContent = n; el.classList.toggle('hidden', !n); } };
      set('comp', d.comprobantes_pendientes);
      const r = await api('GET', '/api/recordatorios');
      set('rec', r.recordatorios.filter(x => !x.recordado_hoy).length);
    } catch { /* las alertas del menú no son críticas */ }
  }
  async function ruta() {
    if (!S.user) return;
    const [, nombre = 'dashboard', arg] = (location.hash || '#/dashboard').split('/');
    const v = S.vistas[nombre] || S.vistas.dashboard;
    pintarNav(S.vistas[nombre] ? nombre : 'dashboard');
    const main = $('#main'); main.innerHTML = '<p class="muted">Cargando…</p>';
    try { await v(main, arg); } catch (e) { main.innerHTML = `<div class="card"><p class="error">${esc(e.message)}</p></div>`; }
    pintarPills();
  }
  function cambiarPassword() {
    formulario({ titulo: 'Cambiar contraseña', campos: [{ n: 'actual', l: 'Contraseña actual', t: 'password', req: 1 }, { n: 'nueva', l: 'Nueva contraseña (mínimo 8)', t: 'password', req: 1 }],
      onSubmit: async (d) => { await api('POST', '/api/me/password', d); toast('Contraseña actualizada'); } });
  }
  function salir() { localStorage.removeItem('vj_token'); S.token = null; S.user = null; $('#app').classList.add('hidden'); $('#login').classList.remove('hidden'); }

  async function entrar() {
    try { S.user = await api('GET', '/api/me'); } catch { return salir(); }
    $('#login').classList.add('hidden'); $('#app').classList.remove('hidden');
    $('#topUser').textContent = S.user.rol === 'admin' ? `${S.user.nombre} (administrador)` : `${S.user.nombre} (agente)`;
    ruta();
  }

  function iniciar() {
    $('#menuBtn').onclick = () => $('#nav').classList.toggle('open');
    window.addEventListener('hashchange', ruta);
    $('#loginForm').onsubmit = async (e) => {
      e.preventDefault(); const f = e.target; $('#loginError').textContent = '';
      try {
        const r = await api('POST', '/api/login', { usuario: f.usuario.value, password: f.password.value });
        S.token = r.token; localStorage.setItem('vj_token', r.token); f.password.value = ''; entrar();
      } catch (er) { $('#loginError').textContent = er.message; }
    };
    if (S.token) entrar(); else $('#login').classList.remove('hidden');
  }

  return { S, $, esc, dinero, fecha, fechaHora, hoyISO, api, toast, falla, abrirPdf, verArchivo, campoArchivo, leerAdjuntoForm, modal, cerrarModal, formulario, confirmar, copiar, badge, badgeEstado, badgeUrgencia, ESTADOS,
    vista: (n, f) => { S.vistas[n] = f; }, ruta, iniciar, esAdmin: () => S.user && S.user.rol === 'admin' };
})();
