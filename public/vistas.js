// Vistas: inicio, clientes, proveedores, cupones, usuarios, bitácora y configuración.
(() => {
  const { $, esc, dinero, fecha, fechaHora, api, toast, falla, formulario, confirmar, badge, badgeEstado, vista, esAdmin } = Panel;
  const porMoneda = (arr) => (arr && arr.length ? arr.map(x => dinero(x.t, x.moneda)).join(' · ') : dinero(0));

  // ---------------- Inicio ----------------
  vista('dashboard', async (el) => {
    const d = await api('GET', '/api/dashboard');
    const e = d.por_estado, t = d.time_limits;
    el.innerHTML = `
      <div class="page-h"><h1>Inicio</h1><span class="sp"></span><a class="btn primary" href="#/expedientes/nuevo">+ Nuevo expediente</a></div>
      <div class="grid">
        <div class="stat"><b>${porMoneda(d.por_cobrar)}</b><span>Por cobrar (expedientes activos)</span></div>
        <div class="stat"><b>${porMoneda(d.cobrado_mes)}</b><span>Cobrado este mes</span></div>
        ${d.ganancia_mes ? `<div class="stat"><b>${porMoneda(d.ganancia_mes)}</b><span>Ganancia de salidas del mes</span></div>` : ''}
        <div class="stat"><b>${(e.confirmado || 0) + (e.parcial || 0) + (e.liquidado || 0)}</b><span>Expedientes activos · ${e.cotizacion || 0} cotizaciones</span></div>
      </div>
      <div class="grid">
        <a class="stat ${t.vencido ? 'alerta' : ''}" href="#/limites" style="text-decoration:none;color:inherit"><b>${t.vencido}</b><span>Time limits vencidos</span></a>
        <a class="stat ${t.hoy ? 'alerta' : ''}" href="#/limites" style="text-decoration:none;color:inherit"><b>${t.hoy}</b><span>Vencen hoy</span></a>
        <a class="stat" href="#/limites" style="text-decoration:none;color:inherit"><b>${t.urgente}</b><span>Vencen en 1–3 días</span></a>
        <a class="stat ${d.comprobantes_pendientes ? 'alerta' : ''}" href="#/comprobantes" style="text-decoration:none;color:inherit"><b>${d.comprobantes_pendientes}</b><span>Comprobantes por validar</span></a>
      </div>
      <div class="card"><h2>Salidas en los próximos 30 días</h2>
        ${d.salidas.length ? `<div class="tbl-wrap"><table><tr><th>Salida</th><th>Expediente</th><th>Cliente</th><th>Destino</th><th>Estado</th></tr>
          ${d.salidas.map(s => `<tr class="click" onclick="location.hash='#/expedientes/${s.id}'"><td>${fecha(s.fecha_salida)}</td><td>${esc(s.folio)}</td><td>${esc(s.cliente)}</td><td>${esc(s.destino)}</td><td>${badgeEstado(s.estado)}</td></tr>`).join('')}</table></div>` : '<p class="vacio">No hay salidas próximas.</p>'}</div>
      ${d.actividad ? `<div class="card"><h2>Actividad reciente</h2><table>${d.actividad.map(a => `<tr><td class="small muted" style="white-space:nowrap">${fechaHora(a.fecha)}</td><td>${esc(a.usuario_nombre || 'Sistema')}</td><td class="small">${esc(a.accion)} ${esc(a.entidad)}${a.detalle ? ' · ' + esc(a.detalle) : ''}</td></tr>`).join('')}</table></div>` : ''}`;
  });

  // ---------------- Clientes ----------------
  const camposCliente = [{ n: 'nombre', l: 'Nombre completo', req: 1 }, { n: 'telefono', l: 'Teléfono / WhatsApp', t: 'tel', dos: 1 }, { n: 'email', l: 'Correo', t: 'email' },
    { n: 'rfc', l: 'RFC', dos: 1 }, { n: 'fecha_nacimiento', l: 'Fecha de nacimiento', t: 'date' }, { n: 'notas', l: 'Notas', t: 'textarea' }];
  const formCliente = (c, despues) => formulario({ titulo: c ? 'Editar cliente' : 'Nuevo cliente', campos: camposCliente, valores: c || {},
    onSubmit: async (d) => { const r = c ? await api('PUT', '/api/clientes/' + c.id, d) : await api('POST', '/api/clientes', d); toast('Cliente guardado'); despues(r); } });
  window.formCliente = formCliente;

  vista('clientes', async (el, id) => {
    if (id) {
      const c = await api('GET', '/api/clientes/' + id);
      el.innerHTML = `<div class="page-h"><a href="#/clientes">← Clientes</a><h1>${esc(c.nombre)}</h1><span class="sp"></span>
        <button class="btn" id="ed">Editar</button><a class="btn primary" href="#/expedientes/nuevo?cliente=${c.id}">+ Expediente</a></div>
        <div class="card"><dl class="kv"><dt>Teléfono</dt><dd>${esc(c.telefono || '—')}</dd><dt>Correo</dt><dd>${esc(c.email || '—')}</dd><dt>RFC</dt><dd>${esc(c.rfc || '—')}</dd><dt>Nacimiento</dt><dd>${fecha(c.fecha_nacimiento)}</dd><dt>Notas</dt><dd>${esc(c.notas || '—')}</dd></dl></div>
        <div class="card"><h2>Expedientes</h2>${c.expedientes.length ? `<table>${c.expedientes.map(x => `<tr class="click" onclick="location.hash='#/expedientes/${x.id}'"><td>${esc(x.folio)}</td><td>${esc(x.destino)}</td><td>${fecha(x.fecha_salida)}</td><td>${badgeEstado(x.estado)}</td></tr>`).join('')}</table>` : '<p class="vacio">Aún no tiene expedientes.</p>'}</div>`;
      $('#ed', el).onclick = () => formCliente(c, () => Panel.ruta());
      return;
    }
    el.innerHTML = `<div class="page-h"><h1>Clientes</h1><span class="sp"></span><button class="btn primary" id="nuevo">+ Nuevo cliente</button></div>
      <div class="filtros"><input id="q" placeholder="Buscar por nombre, teléfono o correo" style="min-width:280px"></div><div class="card" id="lista"></div>`;
    const cargar = async () => {
      const filas = await api('GET', '/api/clientes?q=' + encodeURIComponent($('#q', el).value));
      $('#lista', el).innerHTML = filas.length ? `<div class="tbl-wrap"><table><tr><th>Nombre</th><th>Teléfono</th><th>Correo</th><th class="right">Expedientes</th></tr>${filas.map(c =>
        `<tr class="click" onclick="location.hash='#/clientes/${c.id}'"><td><b>${esc(c.nombre)}</b></td><td>${esc(c.telefono || '')}</td><td>${esc(c.email || '')}</td><td class="right">${c.expedientes}</td></tr>`).join('')}</table></div>` : '<p class="vacio">Sin resultados.</p>';
    };
    let tm; $('#q', el).oninput = () => { clearTimeout(tm); tm = setTimeout(() => cargar().catch(falla), 250); };
    $('#nuevo', el).onclick = () => formCliente(null, (r) => { location.hash = '#/clientes/' + r.id; });
    await cargar();
  });

  // ---------------- Proveedores ----------------
  const TIPOS = [['hotel', 'Hotel'], ['vuelo', 'Vuelo'], ['traslado', 'Traslado'], ['tour', 'Tour'], ['charter', 'Charter'], ['circuito', 'Circuito'], ['paquete', 'Paquete'], ['seguro', 'Seguro'], ['otro', 'Otro']];
  window.TIPOS_SERVICIO = TIPOS;
  const TIPOS_PROVEEDOR = [['operador', 'Operador (mayorista que nos vende)'], ...TIPOS];
  vista('proveedores', async (el) => {
    const filas = await api('GET', '/api/proveedores');
    const form = (p) => formulario({ titulo: p ? 'Editar proveedor' : 'Nuevo proveedor',
      campos: [{ n: 'nombre', l: 'Nombre', req: 1 }, { n: 'tipo', l: 'Tipo', t: 'select', opts: TIPOS_PROVEEDOR, dos: 1 }, { n: 'telefono', l: 'Teléfono' }, { n: 'email', l: 'Correo', t: 'email' }, { n: 'notas', l: 'Notas', t: 'textarea' }, ...(p ? [{ n: 'activo', l: 'Activo', t: 'checkbox' }] : [])],
      valores: p || {}, onSubmit: async (d) => { if (p) await api('PUT', '/api/proveedores/' + p.id, d); else await api('POST', '/api/proveedores', d); toast('Proveedor guardado'); Panel.ruta(); } });
    el.innerHTML = `<div class="page-h"><h1>Proveedores</h1><span class="sp"></span><button class="btn primary" id="nuevo">+ Nuevo proveedor</button></div>
      <div class="card">${filas.length ? `<table><tr><th>Nombre</th><th>Tipo</th><th>Contacto</th><th></th></tr>${filas.map((p, i) => `<tr><td><b>${esc(p.nombre)}</b> ${p.activo ? '' : badge('cancelado', 'Inactivo')}</td><td>${esc((TIPOS_PROVEEDOR.find(t => t[0] === p.tipo) || [0, p.tipo])[1].replace(/ \(.*/, ''))}</td><td class="small">${esc([p.telefono, p.email].filter(Boolean).join(' · '))}</td><td class="right"><button class="btn sm" data-i="${i}">Editar</button></td></tr>`).join('')}</table>` : '<p class="vacio">Aún no hay proveedores.</p>'}</div>`;
    $('#nuevo', el).onclick = () => form(null);
    el.querySelectorAll('[data-i]').forEach(b => b.onclick = () => form(filas[b.dataset.i]));
  });

  // ---------------- Cupones (admin) ----------------
  vista('cupones', async (el) => {
    if (!esAdmin()) throw new Error('Solo el administrador puede ver cupones');
    const filas = await api('GET', '/api/cupones');
    const form = (c) => formulario({ titulo: c ? 'Editar cupón' : 'Nuevo cupón',
      campos: [{ n: 'codigo', l: 'Código', req: 1, ph: 'VERANO10' }, { n: 'tipo', l: 'Tipo', t: 'select', opts: [['porcentaje', 'Porcentaje (%)'], ['monto', 'Monto fijo']], dos: 1 }, { n: 'valor', l: 'Valor', t: 'number', step: '0.01', req: 1 },
        { n: 'vigente_hasta', l: 'Vigente hasta (opcional)', t: 'date', dos: 1 }, { n: 'usos_max', l: 'Usos máximos (vacío = ilimitado)', t: 'number' }, { n: 'activo', l: 'Activo', t: 'checkbox', v: true }],
      valores: c || {}, onSubmit: async (d) => { if (c) await api('PUT', '/api/cupones/' + c.id, d); else await api('POST', '/api/cupones', d); toast('Cupón guardado'); Panel.ruta(); } });
    el.innerHTML = `<div class="page-h"><h1>Cupones de descuento</h1><span class="sp"></span><button class="btn primary" id="nuevo">+ Nuevo cupón</button></div>
      <div class="card">${filas.length ? `<table><tr><th>Código</th><th>Descuento</th><th>Vigencia</th><th>Usos</th><th></th></tr>${filas.map((c, i) => `<tr><td><b>${esc(c.codigo)}</b> ${c.activo ? '' : badge('cancelado', 'Inactivo')}</td><td>${c.tipo === 'porcentaje' ? c.valor + ' %' : dinero(c.valor)}</td><td>${c.vigente_hasta ? fecha(c.vigente_hasta) : 'Sin límite'}</td><td>${c.usos}${c.usos_max ? ' / ' + c.usos_max : ''}</td><td class="right"><button class="btn sm" data-i="${i}">Editar</button></td></tr>`).join('')}</table>` : '<p class="vacio">Aún no hay cupones.</p>'}</div>`;
    $('#nuevo', el).onclick = () => form(null);
    el.querySelectorAll('[data-i]').forEach(b => b.onclick = () => form(filas[b.dataset.i]));
  });

  // ---------------- Usuarios (admin) ----------------
  vista('usuarios', async (el) => {
    if (!esAdmin()) throw new Error('Solo el administrador puede ver usuarios');
    const filas = await api('GET', '/api/usuarios');
    const form = (u) => formulario({ titulo: u ? 'Editar usuario' : 'Nuevo usuario',
      campos: [...(u ? [] : [{ n: 'usuario', l: 'Usuario (para entrar)', req: 1 }]), { n: 'nombre', l: 'Nombre', req: 1 }, { n: 'rol', l: 'Rol', t: 'select', opts: [['agente', 'Agente'], ['admin', 'Administrador']], dos: 1 },
        { n: 'password', l: u ? 'Nueva contraseña (vacío = no cambiar)' : 'Contraseña (mínimo 8)', t: 'password', req: !u }, ...(u ? [{ n: 'activo', l: 'Activo', t: 'checkbox' }] : [])],
      valores: u || {}, onSubmit: async (d) => { if (u) await api('PUT', '/api/usuarios/' + u.id, d); else await api('POST', '/api/usuarios', d); toast('Usuario guardado'); Panel.ruta(); } });
    el.innerHTML = `<div class="page-h"><h1>Usuarios</h1><span class="sp"></span><button class="btn primary" id="nuevo">+ Nuevo usuario</button></div>
      <div class="card"><table><tr><th>Usuario</th><th>Nombre</th><th>Rol</th><th>Estado</th><th></th></tr>${filas.map((u, i) => `<tr><td>${esc(u.usuario)}</td><td>${esc(u.nombre)}</td><td>${u.rol === 'admin' ? 'Administrador' : 'Agente'}</td><td>${u.activo ? badge('ok', 'Activo') : badge('cancelado', 'Inactivo')}</td><td class="right"><button class="btn sm" data-i="${i}">Editar</button></td></tr>`).join('')}</table></div>
      <p class="muted small">Los agentes ven y operan expedientes, pagos y documentos, pero no ven costos ni ganancia, ni pueden anular pagos, administrar cupones o usuarios.</p>
      <div class="card"><div class="card-h"><h2>Respaldo</h2><button class="btn" id="resp">Descargar respaldo (JSON)</button></div><p class="muted small">Copia de todos los datos (sin contraseñas, tokens ni archivos). Railway también respalda la base de datos si activas los backups en el servicio de Postgres.</p></div>`;
    $('#nuevo', el).onclick = () => form(null);
    el.querySelectorAll('[data-i]').forEach(b => b.onclick = () => form(filas[b.dataset.i]));
    $('#resp', el).onclick = async () => {
      const r = await fetch('/api/respaldo', { headers: { Authorization: 'Bearer ' + Panel.S.token } });
      const a = document.createElement('a'); a.href = URL.createObjectURL(await r.blob()); a.download = 'viajestic-respaldo-' + Panel.hoyISO() + '.json'; a.click();
    };
  });

  // ---------------- Bitácora (admin) ----------------
  vista('auditoria', async (el) => {
    if (!esAdmin()) throw new Error('Solo el administrador puede ver la bitácora');
    el.innerHTML = `<div class="page-h"><h1>Bitácora</h1></div>
      <div class="filtros"><input id="q" placeholder="Buscar en el detalle (folio, cliente...)" style="min-width:260px"><select id="ent"><option value="">Todo</option><option>expediente</option><option>cliente</option><option>servicio</option><option>pasajero</option><option>limite</option><option>cupon</option><option>enlace</option><option>usuario</option><option>configuracion</option></select></div>
      <div class="card" id="lista"></div>`;
    const cargar = async () => {
      const filas = await api('GET', `/api/auditoria?limit=200&q=${encodeURIComponent($('#q', el).value)}&entidad=${$('#ent', el).value}`);
      $('#lista', el).innerHTML = filas.length ? `<div class="tbl-wrap"><table><tr><th>Fecha</th><th>Usuario</th><th>Acción</th><th>Detalle</th></tr>${filas.map(a => `<tr><td class="small" style="white-space:nowrap">${fechaHora(a.fecha)}</td><td>${esc(a.usuario_nombre || 'Sistema')}</td><td>${esc(a.accion)} ${esc(a.entidad)}</td><td class="small">${esc(a.detalle || '')}</td></tr>`).join('')}</table></div>` : '<p class="vacio">Sin movimientos.</p>';
    };
    let tm; $('#q', el).oninput = () => { clearTimeout(tm); tm = setTimeout(() => cargar().catch(falla), 300); };
    $('#ent', el).onchange = () => cargar().catch(falla);
    await cargar();
  });

  // ---------------- Configuración (admin) ----------------
  vista('config', async (el) => {
    if (!esAdmin()) throw new Error('Solo el administrador puede cambiar la configuración');
    const [c, cl] = await Promise.all([api('GET', '/api/configuracion'), api('GET', '/api/clausulas')]);
    const campo = (k, l, t = 'text') => `<label>${l}<input name="${k}" type="${t}" value="${esc(c[k])}"></label>`;
    el.innerHTML = `<div class="page-h"><h1>Configuración</h1></div>
      <form class="card form" id="cfg"><h2>Datos del negocio (salen en recibos, contratos y vouchers)</h2>
        <div class="dos">${campo('negocio_nombre', 'Nombre comercial')}${campo('negocio_razon_social', 'Razón social')}</div>
        <div class="dos">${campo('negocio_rfc', 'RFC')}${campo('negocio_ciudad', 'Ciudad (para el contrato)')}</div>
        ${campo('negocio_direccion', 'Domicilio')}
        <div class="dos">${campo('negocio_telefono', 'Teléfono')}${campo('negocio_whatsapp', 'WhatsApp')}</div>
        ${campo('negocio_email', 'Correo', 'email')}
        <h2 style="margin-top:.6rem">Parámetros</h2>
        <div class="dos">${campo('folio_prefijo', 'Prefijo de folio')}${campo('dias_aviso_cobro', 'Avisar cobros con N días de anticipación', 'number')}</div>
        ${campo('comision_default', 'Comisión por omisión (%) para calcular el costo de los servicios', 'number')}
        <div class="dos">${campo('dias_vigencia_enlace', 'El enlace del cliente vence N días después del regreso', 'number')}
          <label>Voucher y cupón en el enlace del cliente<select name="voucher_requiere_liquidacion"><option value="1" ${c.voucher_requiere_liquidacion === '1' ? 'selected' : ''}>Solo cuando el viaje esté liquidado</option><option value="0" ${c.voucher_requiere_liquidacion !== '1' ? 'selected' : ''}>Siempre disponibles</option></select></label></div>
        <div class="pie"><button class="btn primary">Guardar</button></div></form>
      <div class="card"><div class="card-h"><h2>Cláusulas del contrato</h2><button class="btn primary" id="nc">+ Cláusula</button></div>
        <p class="muted small">Texto base genérico: pide a tu abogado que lo revise antes de usarlo con clientes reales. "LA AGENCIA" es Viajestic y "EL CLIENTE" quien contrata.</p>
        <table>${cl.map((x, i) => `<tr><td style="width:40px">${x.orden}</td><td><b>${esc(x.titulo)}</b> ${x.activa ? '' : badge('cancelado', 'Oculta')}<div class="small muted">${esc(x.texto.slice(0, 140))}${x.texto.length > 140 ? '…' : ''}</div></td><td class="right"><button class="btn sm" data-i="${i}">Editar</button></td></tr>`).join('')}</table></div>`;
    $('#cfg', el).onsubmit = async (e) => {
      e.preventDefault(); const d = {}; new FormData(e.target).forEach((v, k) => { d[k] = v; });
      try { await api('PUT', '/api/configuracion', d); toast('Configuración guardada'); } catch (er) { falla(er); }
    };
    const form = (x) => formulario({ titulo: x ? 'Editar cláusula' : 'Nueva cláusula', ancho: true,
      campos: [{ n: 'titulo', l: 'Título', req: 1, dos: 1 }, { n: 'orden', l: 'Orden', t: 'number' }, { n: 'texto', l: 'Texto', t: 'textarea', req: 1 }, ...(x ? [{ n: 'activa', l: 'Visible en el contrato', t: 'checkbox' }] : [])],
      valores: x || { orden: (cl.length + 1) * 10 }, ok: 'Guardar',
      onSubmit: async (d) => { if (x) await api('PUT', '/api/clausulas/' + x.id, d); else await api('POST', '/api/clausulas', d); toast('Cláusula guardada'); Panel.ruta(); } });
    $('#nc', el).onclick = () => form(null);
    el.querySelectorAll('[data-i]').forEach(b => b.onclick = () => form(cl[b.dataset.i]));
  });
})();
