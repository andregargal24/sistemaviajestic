// Expedientes: lista, alta y detalle (servicios, pasajeros, pagos, time limits, documentos y enlace del cliente).
(() => {
  const { $, esc, dinero, fecha, fechaHora, hoyISO, api, toast, falla, formulario, confirmar, copiar, abrirPdf, verArchivo, campoArchivo, leerAdjuntoForm, badge, badgeEstado, badgeUrgencia, vista, esAdmin, modal, cerrarModal } = Panel;
  const METODOS = [['transferencia', 'Transferencia'], ['efectivo', 'Efectivo'], ['tarjeta', 'Tarjeta'], ['deposito', 'Depósito'], ['cheque', 'Cheque']];
  const TIPO_LIMITE = [['cobro_cliente', 'Cobro al cliente'], ['anticipo_proveedor', 'Anticipo a proveedor'], ['liquidacion_proveedor', 'Liquidación a proveedor']];
  const tipoTxt = (t, lista) => (lista.find(x => x[0] === t) || [, t])[1];
  const TIPO_PAGO = { anticipo: 'Anticipo', abono: 'Abono', liquidacion: 'Liquidación' };
  const DOC = { contrato: 'Contrato', voucher: 'Voucher', cupon: 'Cupón de servicio' };

  // ---------------- Lista ----------------
  vista('expedientes', async (el, arg) => {
    if (arg && arg.startsWith('nuevo')) return nuevo(el, new URLSearchParams(arg.split('?')[1] || '').get('cliente'));
    if (arg) return detalle(el, arg);
    el.innerHTML = `<div class="page-h"><h1>Expedientes</h1><span class="sp"></span><a class="btn primary" href="#/expedientes/nuevo">+ Nuevo expediente</a></div>
      <div class="filtros"><input id="q" placeholder="Folio, cliente o destino" style="min-width:240px"><select id="est"><option value="">Todos los estados</option>${Object.entries(Panel.ESTADOS).map(([k, v]) => `<option value="${k}">${v}</option>`).join('')}</select>
      <input id="desde" type="date" title="Salida desde"><input id="hasta" type="date" title="Salida hasta"></div><div class="card" id="lista"></div>`;
    const cargar = async () => {
      const p = new URLSearchParams({ q: $('#q', el).value, estado: $('#est', el).value, desde: $('#desde', el).value, hasta: $('#hasta', el).value });
      const filas = await api('GET', '/api/expedientes?' + p);
      $('#lista', el).innerHTML = filas.length ? `<div class="tbl-wrap"><table><tr><th>Folio</th><th>Cliente</th><th>Destino</th><th>Salida</th><th>Estado</th><th class="right">Total</th><th class="right">Saldo</th></tr>${filas.map(x => {
        const saldo = Math.max(0, x.neto - x.pagado);
        return `<tr class="click" onclick="location.hash='#/expedientes/${x.id}'"><td><b>${esc(x.folio)}</b></td><td>${esc(x.cliente)}</td><td>${esc(x.destino)}</td><td>${fecha(x.fecha_salida)}</td><td>${badgeEstado(x.estado)}</td><td class="right">${dinero(x.neto, x.moneda)}</td><td class="right ${saldo > 0.005 && x.estado !== 'cancelado' ? 'neg' : ''}">${x.estado === 'cancelado' ? '—' : dinero(saldo, x.moneda)}</td></tr>`; }).join('')}</table></div>` : '<p class="vacio">No hay expedientes con esos filtros.</p>';
    };
    let tm; el.querySelectorAll('input,select').forEach(i => { i.oninput = i.onchange = () => { clearTimeout(tm); tm = setTimeout(() => cargar().catch(falla), 250); }; });
    await cargar();
  });

  // ---------------- Edades de los menores ----------------
  const OPC_EDAD = Array.from({ length: 18 }, (_, i) => [i, i === 0 ? 'Menos de 1 año' : i === 1 ? '1 año' : i + ' años']);
  const textoEdades = (e) => (e.edades_menores || []).length ? ' (' + e.edades_menores.map(x => x === 0 ? '<1' : x).join(', ') + ' años)' : '';
  // Al cambiar el número de menores aparece una caja desplegable por cada uno para elegir su edad.
  function edadesUI(form, inicial = []) {
    const inp = form.querySelector('[name=menores]');
    const cont = document.createElement('div');
    inp.closest('.dos').after(cont);
    const pintar = () => {
      const n = Math.max(0, Math.min(12, parseInt(inp.value, 10) || 0));
      const actual = [...cont.querySelectorAll('select')].map(s => s.value);
      cont.innerHTML = n ? `<div class="muted small" style="margin:.2rem 0">Edad de cada menor</div><div class="edades-g">${Array.from({ length: n }, (_, i) => {
        const v = String(actual[i] ?? inicial[i] ?? '');
        return `<label>Menor ${i + 1}<select name="edad" required><option value="">Elige…</option>${OPC_EDAD.map(([k, t]) => `<option value="${k}" ${String(k) === v ? 'selected' : ''}>${t}</option>`).join('')}</select></label>`;
      }).join('')}</div>` : '';
    };
    inp.addEventListener('input', pintar); pintar();
    return () => [...cont.querySelectorAll('select[name=edad]')].map(s => Number(s.value));
  }

  // ---------------- Alta ----------------
  async function nuevo(el, clienteId) {
    const clientes = await api('GET', '/api/clientes');
    el.innerHTML = `<div class="page-h"><a href="#/expedientes">← Expedientes</a><h1>Nuevo expediente</h1></div>
      <form class="card form" id="f" style="max-width:640px">
        <label>Cliente<div style="display:flex;gap:.4rem"><select name="cliente_id" required><option value="">Elige un cliente…</option>${clientes.map(c => `<option value="${c.id}" ${String(c.id) === String(clienteId) ? 'selected' : ''}>${esc(c.nombre)}${c.telefono ? ' · ' + esc(c.telefono) : ''}</option>`).join('')}</select><button type="button" class="btn" id="nc">+ Nuevo</button></div></label>
        <label>Destino<input name="destino" required placeholder="Puerto Vallarta"></label>
        <div class="dos"><label>Salida<input name="fecha_salida" type="date" required></label><label>Regreso<input name="fecha_regreso" type="date" required></label></div>
        <div class="dos"><label>Adultos<input name="adultos" type="number" min="1" value="2"></label><label>Menores<input name="menores" type="number" min="0" value="0"></label></div>
        <label>Moneda<select name="moneda"><option>MXN</option><option>USD</option></select></label>
        <label>Notas<textarea name="notas" rows="2"></textarea></label>
        <p class="error" id="err"></p><div class="pie"><button class="btn primary">Crear expediente</button></div></form>`;
    $('#nc', el).onclick = () => window.formCliente(null, (r) => { location.hash = '#/expedientes/nuevo?cliente=' + r.id; Panel.ruta(); });
    const leerEdades = edadesUI($('#f', el));
    $('#f', el).onsubmit = async (e) => {
      e.preventDefault(); const d = Object.fromEntries(new FormData(e.target)); delete d.edad; d.edades_menores = leerEdades();
      try { const r = await api('POST', '/api/expedientes', d); toast('Expediente ' + r.folio + ' creado'); location.hash = '#/expedientes/' + r.id; } catch (er) { $('#err', el).textContent = er.message; }
    };
  }

  // ---------------- Detalle ----------------
  async function detalle(el, id) {
    const e = await api('GET', '/api/expedientes/' + id);
    const admin = esAdmin(), r = e.resumen, cancelado = e.estado === 'cancelado';
    const recargar = () => Panel.ruta();
    const opProv = async () => {
      const todos = (await api('GET', '/api/proveedores')).filter(p => p.activo);
      return { operadores: [['', '— Sin operador —'], ...todos.filter(p => p.tipo === 'operador').map(p => [p.id, p.nombre])],
        todos,
        nombres: await api('GET', '/api/servicios/nombres').catch(() => []) };
    };

    el.innerHTML = `
      <div class="page-h"><a href="#/expedientes">← Expedientes</a><h1>${esc(e.folio)}</h1>${badgeEstado(e.estado)}<span class="sp"></span>
        <button class="btn" id="edit">Editar datos</button>
        ${!cancelado ? `<button class="btn danger" id="cancel">Cancelar</button>` : `<button class="btn" id="react">Reactivar</button>`}
        ${e.estado === 'cotizacion' ? `<button class="btn primary" id="conf">Confirmar</button>` : ''}</div>
      <div class="card"><div class="grid" style="margin:0">
        <div><div class="muted small">Cliente</div><b><a href="#/clientes/${e.cliente.id}">${esc(e.cliente.nombre)}</a></b><div class="small">${esc(e.cliente.telefono || '')} ${esc(e.cliente.email || '')}</div></div>
        <div><div class="muted small">Destino</div><b>${esc(e.destino)}</b><div class="small">${fecha(e.fecha_salida)} → ${fecha(e.fecha_regreso)}</div></div>
        <div><div class="muted small">Viajeros</div><b>${e.adultos} adulto(s)${e.menores ? ', ' + e.menores + ' menor(es)' + textoEdades(e) : ''}</b></div>
        <div><div class="muted small">Moneda</div><b>${esc(e.moneda)}</b></div></div>
        ${e.notas ? `<p class="small muted" style="margin:.6rem 0 0">${esc(e.notas)}</p>` : ''}</div>
      <div class="grid">
        <div class="stat"><b>${dinero(r.neto, e.moneda)}</b><span>Total ${r.descuento > 0 ? '(con descuento de ' + dinero(r.descuento, e.moneda) + ')' : ''}</span></div>
        <div class="stat"><b class="pos">${dinero(r.pagado, e.moneda)}</b><span>Pagado (${r.pct}%)</span><div class="barra" style="margin-top:.4rem"><i style="width:${r.pct}%"></i></div></div>
        <div class="stat ${r.saldo > 0.005 && !cancelado ? 'alerta' : ''}"><b class="${r.saldo > 0.005 ? 'neg' : 'pos'}">${dinero(Math.max(0, r.saldo), e.moneda)}</b><span>Saldo pendiente</span></div>
        ${admin ? `<div class="stat"><b>${dinero(e.ganancia, e.moneda)}</b><span>Ganancia estimada</span></div>` : ''}</div>

      <div class="card"><div class="card-h"><h2>Servicios</h2><div>
        ${e.cupon ? `<span class="badge ok">Cupón ${esc(e.cupon.codigo)}</span> <button class="btn sm" id="qcup">Quitar cupón</button>` : (!cancelado ? `<button class="btn sm" id="acup">Aplicar cupón</button>` : '')}
        ${!cancelado ? `<button class="btn primary sm" id="aserv">+ Servicio</button>` : ''}</div></div>
        ${e.servicios.length ? `<div class="tbl-wrap"><table><tr><th>Tipo</th><th>Descripción</th><th>Operador</th><th>Proveedor / hotel</th><th>Fechas</th><th>Confirmación</th><th class="right">Precio</th>${admin ? '<th class="right">Costo</th>' : ''}<th></th></tr>
        ${e.servicios.map((s, i) => `<tr><td>${esc(s.tipo === 'cargo_tarjeta' ? 'cargo tarjeta' : s.tipo)}</td><td>${esc(s.descripcion)}${s.pax ? `<div class="small muted">${s.pax} pax × ${dinero(s.precio_unitario, e.moneda)}${s.bebes ? ' · ' + s.bebes + ' bebé(s) en piernas' : ''}</div>` : ''}</td><td>${esc(s.operador || '—')}</td><td>${esc(s.proveedor || '—')}</td><td class="small">${s.fecha_inicio ? fecha(s.fecha_inicio) + (s.fecha_fin ? ' – ' + fecha(s.fecha_fin) : '') : '—'}</td><td>${esc(s.confirmacion_proveedor || '—')}</td><td class="right">${s.tipo === 'cargo_tarjeta' ? '—' : dinero(s.precio, e.moneda)}</td>${admin ? `<td class="right muted">${s.tipo === 'cargo_tarjeta' ? dinero(s.gasto, e.moneda) + '<div class="small">cargo</div>' : dinero(s.costo, e.moneda)}</td>` : ''}<td class="acciones">${!cancelado ? `<button class="btn sm" data-es="${i}">Editar</button><button class="btn sm danger" data-ds="${s.id}">✕</button>` : ''}</td></tr>`).join('')}</table></div>` : '<p class="vacio">Agrega los servicios del viaje (hotel, vuelo, traslados…). El total se calcula solo.</p>'}</div>

      <div class="card"><div class="card-h"><h2>Pasajeros</h2><button class="btn sm" id="apas">+ Pasajero</button></div>
        ${e.pasajeros.length ? `<table><tr><th>Nombre</th><th>Nacimiento</th><th>Documento</th><th></th></tr>${e.pasajeros.map((p, i) => `<tr><td>${esc(p.nombre)} ${p.es_titular ? badge('ok', 'Titular') : ''}</td><td>${fecha(p.fecha_nacimiento)}</td><td>${esc(p.documento || '—')}</td><td class="acciones"><button class="btn sm" data-ep="${i}">Editar</button><button class="btn sm danger" data-dp="${p.id}">✕</button></td></tr>`).join('')}</table>` : '<p class="vacio">Sin pasajeros. El cliente también puede capturarlos desde su enlace.</p>'}</div>

      <div class="card"><div class="card-h"><h2>Pagos</h2>${!cancelado ? `<button class="btn primary sm" id="apago">+ Registrar pago</button>` : ''}</div>
        ${e.pagos.length ? `<div class="tbl-wrap"><table><tr><th>Recibo</th><th>Fecha</th><th>Tipo</th><th>Método</th><th>Referencia</th><th class="right">Monto</th><th></th></tr>${e.pagos.map(p => `<tr style="${p.anulado ? 'opacity:.55;text-decoration:line-through' : ''}"><td>${esc(p.recibo)} ${p.anulado ? badge('cancelado', 'Anulado') : ''}</td><td>${fecha(p.fecha)}</td><td>${TIPO_PAGO[p.tipo]}</td><td>${esc(p.metodo)}</td><td class="small">${esc(p.referencia || '')}</td><td class="right">${dinero(p.monto, e.moneda)}</td><td class="acciones"><button class="btn sm" data-rec="${p.id}">Recibo PDF</button>${p.archivo_id ? `<button class="btn sm" data-vcp="${p.id}">Ver comprobante</button>` : (!p.anulado ? `<button class="btn sm" data-acp="${p.id}">Adjuntar comprobante</button>` : '')}${admin && !p.anulado ? `<button class="btn sm danger" data-anu="${p.id}">Anular</button>` : ''}</td></tr>`).join('')}</table></div>` : '<p class="vacio">Aún no hay pagos.</p>'}</div>

      <div class="card"><div class="card-h"><h2>Time limits</h2><div><button class="btn sm" id="acal">Calendario de cobros</button> <button class="btn sm" id="alim">+ Time limit</button></div></div>
        ${e.limites.length ? `<div class="tbl-wrap"><table><tr><th>Tipo</th><th>Fecha límite</th><th>Servicio</th><th class="right">Monto</th><th>Estado</th><th></th></tr>${e.limites.map((l, i) => `<tr><td>${tipoTxt(l.tipo, TIPO_LIMITE)}</td><td>${fecha(l.fecha_limite)}</td><td class="small">${esc(l.servicio || '')}</td><td class="right">${dinero(l.monto, e.moneda)}</td><td>${l.estado === 'pendiente' ? badgeUrgencia(l.urgencia) : badge(l.estado)}</td><td class="acciones">${l.tipo !== 'cobro_cliente' && l.estado === 'pendiente' ? (admin ? `<button class="btn primary sm" data-pl="${l.id}">Pagar</button>` : `<button class="btn sm" data-lp="${l.id}">Marcar pagado</button>`) : ''}${l.tipo !== 'cobro_cliente' && l.estado === 'pagado' ? `<button class="btn sm" data-lr="${l.id}">Reabrir</button>` : ''}<button class="btn sm" data-el="${i}">Editar</button><button class="btn sm danger" data-dl="${l.id}">✕</button></td></tr>`).join('')}</table></div>` : '<p class="vacio">Sin time limits. Los cobros al cliente se marcan solos al registrar sus pagos.</p>'}</div>

      ${admin ? '<div class="card" id="cprov"><p class="muted small">Cargando pagos a proveedor…</p></div>' : ''}

      <div class="card"><div class="card-h"><h2>Documentos</h2><div><button class="btn sm" data-gd="contrato">Generar contrato</button> <button class="btn sm" data-gd="voucher">Generar voucher</button> <button class="btn sm" data-gd="cupon">Generar cupón de servicio</button></div></div>
        ${e.documentos.length ? `<table>${e.documentos.map(d => `<tr><td>${DOC[d.tipo]} · versión ${d.version}</td><td class="small muted">${fechaHora(d.creado_en)} · ${esc(d.generado_por || '')}</td><td>${d.tipo === 'contrato' ? (d.aceptaciones ? badge('ok', 'Aceptado por el cliente') : badge('pendiente', 'Sin aceptar')) : ''}</td><td class="right"><button class="btn sm" data-vd="${d.id}">Abrir PDF</button></td></tr>`).join('')}</table>` : '<p class="vacio">Aún no hay documentos generados. Cada vez que generes uno se guarda una versión nueva.</p>'}
        ${e.aceptaciones.length ? `<p class="small muted" style="margin-bottom:0">${e.aceptaciones.map(a => `Aceptó <b>${esc(a.nombre)}</b> el ${fechaHora(a.creado_en)} (IP ${esc(a.ip || '?')})`).join('<br>')}</p>` : ''}</div>

      <div class="card"><div class="card-h"><h2>Enlace del cliente</h2><div>${e.enlace ? '<button class="btn sm danger" id="renl">Revocar</button> ' : ''}${!cancelado ? '<button class="btn sol sm" id="venl">' + (e.enlace ? 'Ver / reenviar enlace' : 'Generar enlace') + '</button>' : ''}</div></div>
        <p class="small muted" style="margin:0">${e.enlace ? `Activo hasta el ${fecha(e.enlace.expira_en)} · ${e.enlace.accesos} visita(s)${e.enlace.ultimo_acceso ? ', la última ' + fechaHora(e.enlace.ultimo_acceso) : ''}.` : 'El cliente podrá ver su saldo, recibos y contrato, capturar pasajeros sin usuario ni contraseña.'}</p>
        ${e.comprobantes.length ? `<table style="margin-top:.6rem">${e.comprobantes.map(k => `<tr><td>Comprobante #${k.id}</td><td>${k.monto_declarado ? dinero(k.monto_declarado, e.moneda) : '—'}</td><td class="small">${esc(k.referencia || '')}</td><td>${badge(k.estado)}</td><td class="small">${esc(k.nota || '')}</td><td class="right">${k.estado === 'pendiente' ? `<button class="btn sm" data-vc="${k.id}">Revisar</button>` : ''}</td></tr>`).join('')}</table>` : ''}</div>`;

    const on = (sel, fn) => { const b = $(sel, el); if (b) b.onclick = fn; };
    const todos = (attr, fn) => el.querySelectorAll(`[${attr}]`).forEach(b => b.onclick = () => fn(b.getAttribute(attr)));
    const act = (fn) => async (...a) => { try { await fn(...a); } catch (er) { falla(er); } };

    // -- datos del viaje / estado
    on('#edit', () => { let leerEdades = () => []; const m = formulario({ titulo: 'Editar datos del viaje', valores: e, alEnviar: (d) => { d.edades_menores = leerEdades(); },
      campos: [{ n: 'destino', l: 'Destino', req: 1 }, { n: 'fecha_salida', l: 'Salida', t: 'date', req: 1, dos: 1 }, { n: 'fecha_regreso', l: 'Regreso', t: 'date', req: 1 }, { n: 'adultos', l: 'Adultos', t: 'number', dos: 1 }, { n: 'menores', l: 'Menores', t: 'number' },
        { n: 'moneda', l: 'Moneda', t: 'select', opts: [['MXN', 'MXN'], ['USD', 'USD']] }, { n: 'notas', l: 'Notas', t: 'textarea' }],
      onSubmit: async (d) => { await api('PUT', '/api/expedientes/' + id, d); toast('Guardado'); recargar(); } }); leerEdades = edadesUI(m.querySelector('form'), e.edades_menores || []); });
    on('#conf', act(async () => { await api('PUT', '/api/expedientes/' + id, { ...e, estado: 'confirmado' }); recargar(); }));
    on('#cancel', act(async () => { if (await confirmar('¿Cancelar este expediente? Ya no se podrán registrar pagos ni enlaces.', 'Cancelar expediente')) { await api('PUT', '/api/expedientes/' + id, { ...e, estado: 'cancelado' }); recargar(); } }));
    on('#react', act(async () => { await api('PUT', '/api/expedientes/' + id, { ...e, estado: 'confirmado' }); recargar(); }));

    // -- cupón
    on('#acup', () => formulario({ titulo: 'Aplicar cupón', campos: [{ n: 'codigo', l: 'Código del cupón', req: 1 }], ok: 'Aplicar', onSubmit: async (d) => { await api('POST', `/api/expedientes/${id}/cupon`, d); toast('Cupón aplicado'); recargar(); } }));
    on('#qcup', act(async () => { await api('DELETE', `/api/expedientes/${id}/cupon`); recargar(); }));

    // -- servicios
    const formServicio = async (s) => { const provs = await opProv();
      const pctDef = admin ? (Number((await api('GET', '/api/configuracion')).comision_default) || 16) : 16;
      const pctIni = s ? (s.comision_pct != null ? s.comision_pct : (s.precio > 0 && s.costo != null ? Math.round((1 - s.costo / s.precio) * 10000) / 100 : pctDef)) : pctDef;
      const esCharter = s && s.tipo === 'charter';
      const valores = s ? { ...s, precio: s.tipo === 'cargo_tarjeta' ? s.gasto : s.tipo === 'descuento' ? Math.abs(s.precio) : s.precio, proveedor_nombre: s.proveedor || '', comision_pct: pctIni, pax: s.pax ?? (esCharter ? 1 : ''), precio_unitario: s.precio_unitario ?? (esCharter ? s.precio : ''), con_bebe: s.bebes > 0, bebes: s.bebes || 1 }
        : { tipo: 'hotel', comision_pct: pctDef, bebes: 1 };
      const m = formulario({ titulo: s ? 'Editar servicio' : 'Nuevo servicio', ancho: true, valores,
        campos: [{ n: 'tipo', l: 'Tipo', t: 'select', opts: [...window.TIPOS_SERVICIO, ['descuento', 'Descuento'], ...(admin ? [['cargo_tarjeta', 'Cargo por tarjeta (resta de la comisión)']] : [])], dos: 1 }, { n: 'operador_id', l: 'Operador (quien nos vende el viaje)', t: 'select', opts: provs.operadores }, { n: 'proveedor_nombre', l: 'Hotel o proveedor (escribe el nombre)', list: 'dlNombres', ph: 'Ej. Sheraton Buganvilias' }, { n: 'descripcion', l: 'Descripción', req: 1, ph: 'Hotel 5 noches todo incluido' },
          { n: 'fecha_inicio', l: 'Inicio', t: 'date', dos: 1 }, { n: 'fecha_fin', l: 'Fin', t: 'date' }, { n: 'confirmacion_proveedor', l: 'Clave de confirmación del proveedor' },
          { n: 'precio_unitario', l: 'Precio por pax', t: 'number', step: '0.01', dos: 1 }, { n: 'pax', l: 'Número de pax (asientos)', t: 'number' },
          { n: 'con_bebe', l: 'Viaja bebé en piernas (no ocupa asiento ni suma al total)', t: 'checkbox' }, { n: 'bebes', l: 'Cantidad de bebés en piernas', t: 'number' },
          { n: 'precio', l: 'Precio al cliente', t: 'number', step: '0.01', req: 1, dos: admin }, ...(admin ? [{ n: 'comision_pct', l: 'Comisión %', t: 'number', step: '0.01' }, { n: 'costo', l: 'Costo (se calcula con la comisión)', t: 'number', step: '0.01' }] : [])],
        extraFin: `<datalist id="dlNombres">${provs.nombres.map(n => `<option value="${esc(n)}">`).join('')}</datalist>`,
        alEnviar: (d) => { d.bebes = d.con_bebe ? (d.bebes || 1) : 0; delete d.con_bebe; delete d.proveedor_id; },
        onSubmit: async (d) => { if (s) await api('PUT', '/api/servicios/' + s.id, d); else await api('POST', `/api/expedientes/${id}/servicios`, d); toast('Servicio guardado'); recargar(); } });
      const f = m.querySelector('form'), E = f.elements;
      const gPax = E.pax.closest('.dos'), gBebe = E.con_bebe.closest('label'), gNum = E.bebes.closest('label');
      const gris = (el, ro) => { el.readOnly = ro; el.style.background = ro ? '#f3f5ee' : ''; };
      const OCULTOS_DESC = ['operador_id', 'proveedor_nombre', 'fecha_inicio', 'fecha_fin', 'confirmacion_proveedor', 'precio_unitario', 'comision_pct', 'costo'];
      const calc = () => {
        const dc = E.tipo.value === 'descuento' || E.tipo.value === 'cargo_tarjeta';
        OCULTOS_DESC.forEach(n => { if (E[n]) { const g = E[n].closest('label'); if (g) g.style.display = dc ? 'none' : ''; } });
        if (dc) { gPax.style.display = 'none'; gBebe.style.display = 'none'; gNum.style.display = 'none'; gris(E.precio, false); E.precio.labels[0].firstChild.textContent = E.tipo.value === 'cargo_tarjeta' ? 'Monto del cargo (se resta de tu comisión; no cambia el total del cliente)' : 'Monto del descuento'; if (admin) E.costo.value = ''; return; }
        const ch = E.tipo.value === 'charter';
        gPax.style.display = ch ? '' : 'none'; gBebe.style.display = ch ? '' : 'none'; gNum.style.display = ch && E.con_bebe.checked ? '' : 'none';
        gris(E.precio, ch);
        if (ch) { const pu = parseFloat(E.precio_unitario.value), px = parseInt(E.pax.value, 10); E.precio.value = pu >= 0 && px >= 1 ? (Math.round(pu * px * 100) / 100).toFixed(2) : ''; E.precio.labels[0].firstChild.textContent = 'Precio total (precio por pax × pax)'; }
        else E.precio.labels[0].firstChild.textContent = 'Precio al cliente';
        if (admin) { const p = parseFloat(E.precio.value), c = parseFloat(E.comision_pct.value); E.costo.value = (p >= 0 && c >= 0 && c < 100) ? (Math.round(p * (1 - c / 100) * 100) / 100).toFixed(2) : ''; }
      };
      if (admin) gris(E.costo, true);
      ['tipo', 'precio_unitario', 'pax', 'precio', 'con_bebe'].forEach(n => { E[n].addEventListener('input', calc); E[n].addEventListener('change', calc); });
      if (admin) E.comision_pct.addEventListener('input', calc);
      calc(); };
    on('#aserv', act(() => formServicio(null)));
    todos('data-es', act((i) => formServicio(e.servicios[i])));
    todos('data-ds', act(async (sid) => { if (await confirmar('¿Eliminar este servicio?', 'Eliminar')) { await api('DELETE', '/api/servicios/' + sid); recargar(); } }));

    // -- pasajeros
    const formPas = (p) => formulario({ titulo: p ? 'Editar pasajero' : 'Nuevo pasajero', valores: p || {},
      campos: [{ n: 'nombre', l: 'Nombre completo (como en su identificación)', req: 1 }, { n: 'fecha_nacimiento', l: 'Nacimiento', t: 'date', dos: 1 }, { n: 'documento', l: 'Pasaporte / identificación' }, { n: 'es_titular', l: 'Es el titular de la reserva', t: 'checkbox' }],
      onSubmit: async (d) => { if (p) await api('PUT', '/api/pasajeros/' + p.id, d); else await api('POST', `/api/expedientes/${id}/pasajeros`, d); recargar(); } });
    on('#apas', () => formPas(null));
    todos('data-ep', (i) => formPas(e.pasajeros[i]));
    todos('data-dp', act(async (pid) => { if (await confirmar('¿Quitar pasajero?', 'Quitar')) { await api('DELETE', '/api/pasajeros/' + pid); recargar(); } }));

    // -- pagos
    let mPago;
    on('#apago', () => mPago = formulario({ titulo: 'Registrar pago', ok: 'Registrar y generar recibo', valores: { monto: Math.max(0, r.saldo) || '', fecha: hoyISO(), metodo: 'transferencia' },
      extra: `<p class="small muted" style="margin:0">Saldo pendiente: <b>${dinero(Math.max(0, r.saldo), e.moneda)}</b>. El tipo (anticipo, abono o liquidación) se calcula solo.</p>`,
      campos: [{ n: 'monto', l: 'Monto', t: 'number', step: '0.01', req: 1, dos: 1 }, { n: 'fecha', l: 'Fecha del pago', t: 'date', req: 1 }, { n: 'metodo', l: 'Método', t: 'select', opts: METODOS, dos: 1 }, { n: 'referencia', l: 'Referencia / folio (no aplica en efectivo)' }],
      extraFin: campoArchivo('Comprobante: foto o PDF de la transferencia, del efectivo o del recibo (opcional)'),
      onSubmit: async (d) => { const comprobante = await leerAdjuntoForm(mPago.querySelector('form')); const x = await api('POST', `/api/expedientes/${id}/pagos`, { ...d, comprobante }); toast('Pago registrado · ' + x.recibo); recargar(); abrirPdf(`/api/pagos/${x.id}/recibo`); } }));
    todos('data-rec', (pid) => abrirPdf(`/api/pagos/${pid}/recibo`));
    // Adjuntar (o reemplazar) la foto / PDF de un comprobante en un pago del cliente o a un proveedor
    const formAdjuntar = (ruta) => { const m = formulario({ titulo: 'Adjuntar comprobante', ok: 'Subir', campos: [], extraFin: campoArchivo('Foto o PDF'),
      onSubmit: async () => { const a = await leerAdjuntoForm(m.querySelector('form')); if (!a) throw new Error('Elige la foto o el PDF'); await api('POST', ruta, a); toast('Comprobante guardado'); recargar(); } }); };
    todos('data-vcp', (pid) => verArchivo(`/api/pagos/${pid}/comprobante`));
    todos('data-acp', (pid) => formAdjuntar(`/api/pagos/${pid}/comprobante`));
    todos('data-anu', (pid) => formulario({ titulo: 'Anular pago', ok: 'Anular', campos: [{ n: 'motivo', l: 'Motivo (queda en la bitácora y en el recibo)', t: 'textarea', req: 1 }],
      onSubmit: async (d) => { await api('POST', `/api/pagos/${pid}/anular`, d); toast('Pago anulado'); recargar(); } }));

    // -- time limits
    const PROV = ['anticipo_proveedor', 'liquidacion_proveedor'];
    // Lo que falta liquidar al proveedor de un servicio: costo (precio - comisión) menos lo ya programado en otros time limits.
    const pendienteProv = (sid, excluirId) => { const sv = e.servicios.find(x => String(x.id) === String(sid)); if (!sv || sv.costo === undefined) return null;
      const otros = e.limites.filter(x => PROV.includes(x.tipo) && String(x.servicio_id) === String(sid) && x.estado !== 'cancelado' && x.id !== excluirId).reduce((t, x) => t + x.monto, 0);
      return Math.max(0, Math.round((sv.costo - otros) * 100) / 100); };
    const formLimite = (l) => { const m = formulario({ titulo: l ? 'Editar time limit' : 'Nuevo time limit', valores: l || { tipo: 'liquidacion_proveedor' },
      campos: [{ n: 'tipo', l: 'Tipo', t: 'select', opts: TIPO_LIMITE }, { n: 'servicio_id', l: 'Servicio relacionado', t: 'select', opts: [['', '—'], ...e.servicios.map(s => [s.id, s.descripcion])] },
        { n: 'fecha_limite', l: 'Fecha límite', t: 'date', req: 1, dos: 1 }, { n: 'monto', l: admin ? 'Monto (a proveedor: precio − comisión)' : 'Monto (a proveedor: vacío = costo del servicio)', t: 'number', step: '0.01', req: admin }],
      onSubmit: async (d) => { if (l) await api('PUT', '/api/limites/' + l.id, d); else await api('POST', `/api/expedientes/${id}/limites`, d); recargar(); } });
      const F = m.querySelector('form').elements; let auto = !l;
      F.monto.addEventListener('input', () => { auto = false; });
      const sugerir = () => { if (!admin || !auto || !PROV.includes(F.tipo.value) || !F.servicio_id.value) return; const v = pendienteProv(F.servicio_id.value, l && l.id); if (v !== null) F.monto.value = v.toFixed(2); };
      F.tipo.addEventListener('change', sugerir); F.servicio_id.addEventListener('change', sugerir); sugerir(); };
    on('#alim', () => formLimite(null));
    todos('data-el', (i) => formLimite(e.limites[i]));
    on('#acal', () => formulario({ titulo: 'Calendario de cobros', ok: 'Generar', valores: { parcialidades: 3, intervalo_dias: 15, primera: hoyISO() },
      extra: `<p class="small muted" style="margin:0">Reparte el saldo pendiente (${dinero(Math.max(0, r.saldo), e.moneda)}) en parcialidades. Reemplaza los cobros pendientes que ya existan.</p>`,
      campos: [{ n: 'parcialidades', l: 'Parcialidades', t: 'number', req: 1, dos: 1 }, { n: 'intervalo_dias', l: 'Cada (días)', t: 'number', req: 1 }, { n: 'primera', l: 'Fecha de la primera', t: 'date', req: 1 }],
      onSubmit: async (d) => { await api('POST', `/api/expedientes/${id}/calendario-cobros`, d); recargar(); } }));
    todos('data-lp', (lid) => formulario({ titulo: 'Marcar pago a proveedor', ok: 'Marcar pagado', campos: [{ n: 'referencia', l: 'Referencia del pago (opcional)' }], onSubmit: async (d) => { await api('POST', `/api/limites/${lid}/pagar`, d); recargar(); } }));
    todos('data-lr', act(async (lid) => { await api('POST', `/api/limites/${lid}/pagar`, { reabrir: true }); recargar(); }));
    todos('data-dl', act(async (lid) => { if (await confirmar('¿Eliminar este time limit?', 'Eliminar')) { await api('DELETE', '/api/limites/' + lid); recargar(); } }));

    // -- pagos a proveedor (solo administrador): lo que pagamos del costo del viaje, con su comprobante
    const cargarProv = async () => {
      const box = $('#cprov', el); if (!box) return;
      const d = await api('GET', `/api/expedientes/${id}/pagos-proveedor`), rs = d.resumen;
      const m$ = (n) => dinero(n, e.moneda);
      box.innerHTML = `<div class="card-h"><h2>Pagos a proveedor</h2><button class="btn primary sm" id="app">+ Pago a proveedor</button></div>
        <p class="small" style="margin-top:0">Costo del viaje <b>${m$(rs.costo)}</b> · Pagado <b class="pos">${m$(rs.pagado)}</b> · Por pagar <b class="${rs.por_pagar > 0.005 ? 'neg' : 'pos'}">${m$(rs.por_pagar)}</b></p>
        ${d.pagos.length ? `<div class="tbl-wrap"><table><tr><th>Fecha</th><th>Pagado a</th><th>Método</th><th class="right">Monto</th><th></th></tr>${d.pagos.map(p => `<tr style="${p.anulado ? 'opacity:.55;text-decoration:line-through' : ''}">
          <td>${fecha(p.fecha)}</td><td>${esc(p.proveedor)}<div class="small muted">${esc(p.servicio || 'Todo el expediente')}${p.nota ? ' · ' + esc(p.nota) : ''}</div></td>
          <td>${esc(p.metodo === 'saldo_favor' ? 'saldo a favor' : p.metodo)}<div class="small muted">${esc(p.referencia || '')}</div></td><td class="right">${m$(p.monto)}${p.excedente > 0 ? `<div class="small" style="color:#b45309">${m$(p.excedente)} quedó como saldo a favor</div>` : ''}${p.anulado ? ' ' + badge('cancelado', 'Anulado') : ''}</td>
          <td class="acciones">${p.archivo_id ? `<button class="btn sm" data-vpp="${p.id}">Ver comprobante</button>` : (!p.anulado && p.metodo !== 'saldo_favor' ? `<button class="btn sm" data-app="${p.id}">Adjuntar comprobante</button>` : '')}${!p.anulado ? `<button class="btn sm danger" data-anp="${p.id}">Anular</button>` : ''}</td></tr>`).join('')}</table></div>` : '<p class="vacio">Aún no se registra ningún pago a operadores o proveedores.</p>'}`;
      const disp = await api('GET', `/api/expedientes/${id}/saldos-disponibles`).catch(() => []);
      if (disp.length) {
        const ban = document.createElement('div'); ban.className = 'aviso'; ban.style.cssText = 'background:#ecf6ee;border:1px solid #b8dcc0;border-radius:8px;padding:10px 12px;margin:0 0 10px';
        ban.innerHTML = disp.map(x => `<div style="display:flex;gap:10px;align-items:center;justify-content:space-between;flex-wrap:wrap"><span class="small">Saldo a favor con <b>${esc(x.proveedor)}</b>: <b>${m$(x.restante)}</b> <span class="muted">(de ${esc(x.folio)})</span></span><button class="btn sm primary" data-sf="${x.id}">Aplicar a esta reserva</button></div>`).join('');
        box.insertBefore(ban, box.children[2]);
        ban.querySelectorAll('[data-sf]').forEach(bt => bt.onclick = () => aplicarSaldo(disp.find(x => String(x.id) === bt.dataset.sf)));
      }
      box.querySelector('#app').onclick = () => formPagoProv({});
      box.querySelectorAll('[data-vpp]').forEach(b => b.onclick = () => verArchivo(`/api/pagos-proveedor/${b.dataset.vpp}/comprobante`));
      box.querySelectorAll('[data-app]').forEach(b => b.onclick = () => formAdjuntar(`/api/pagos-proveedor/${b.dataset.app}/comprobante`));
      box.querySelectorAll('[data-anp]').forEach(b => b.onclick = () => formulario({ titulo: 'Anular pago a proveedor', ok: 'Anular', campos: [{ n: 'motivo', l: 'Motivo', t: 'textarea', req: 1 }],
        onSubmit: async (x) => { await api('POST', `/api/pagos-proveedor/${b.dataset.anp}/anular`, x); toast('Pago anulado'); recargar(); } }));
      cargarProv.resumen = rs;
    };
    const aplicarSaldo = (x) => {
      const tope = Math.max(0, Math.min(x.restante, x.pendiente));
      const m = formulario({ titulo: 'Aplicar saldo a favor', ok: 'Aplicar saldo', valores: { monto: tope ? tope.toFixed(2) : '', servicio_id: x.servicios.length === 1 ? x.servicios[0].id : '' },
        extra: `<p class="small" style="margin:0">Saldo a favor con <b>${esc(x.proveedor)}</b> (pago de ${esc(x.folio)}): <b>${dinero(x.restante, e.moneda)}</b>. Por pagar a ese proveedor en esta reserva: <b>${dinero(x.pendiente, e.moneda)}</b>.</p>`,
        campos: [{ n: 'servicio_id', l: 'Servicio', t: 'select', opts: [['', '— Todos los servicios de este proveedor —'], ...x.servicios.map(s => [s.id, `${s.descripcion} (por pagar ${dinero(s.por_pagar, e.moneda)})`])] },
          { n: 'monto', l: 'Monto a aplicar', t: 'number', step: '0.01', req: 1 }, { n: 'nota', l: 'Nota (opcional)' }],
        onSubmit: async (d) => { await api('POST', `/api/saldos-proveedor/${x.id}/aplicar`, { ...d, folio: e.folio }); toast('Saldo a favor aplicado'); recargar(); } });
      return m;
    };
    const formPagoProv = async (pre) => {
      const provs = (await api('GET', '/api/proveedores')).filter(p => p.activo), nombres = await api('GET', '/api/servicios/nombres').catch(() => []);
      const rs = cargarProv.resumen || { servicios: [] };
      const provDe = (sid) => { const sv = e.servicios.find(x => String(x.id) === String(sid)); return sv ? { id: sv.operador_id || sv.proveedor_id || '', nombre: sv.operador_id || sv.proveedor_id ? '' : (sv.proveedor || '') } : { id: '', nombre: '' }; };
      const porPagar = (sid) => { const s = rs.servicios.find(x => String(x.id) === String(sid)); return s ? s.por_pagar : null; };
      let confirmado = false, botonOk = { textContent: '' };
      const m = formulario({ titulo: 'Pago a operador / proveedor', ok: 'Registrar pago', valores: { fecha: hoyISO(), metodo: 'transferencia', ...pre },
        extra: `<p class="small muted" style="margin:0">Por pagar de todo el expediente: <b>${dinero(rs.por_pagar || 0, e.moneda)}</b> (costo = precio − comisión).</p>`,
        campos: [{ n: 'servicio_id', l: 'Servicio', t: 'select', opts: [['', '— Todo el expediente —'], ...e.servicios.map(s => [s.id, s.descripcion])] },
          { n: 'proveedor_id', l: 'Se paga a (operador o proveedor registrado)', t: 'select', opts: [['', '— Otro: escribir el nombre abajo —'], ...provs.map(p => [p.id, p.nombre + (p.tipo === 'operador' ? ' (operador)' : '')])] },
          { n: 'beneficiario', l: 'O escribe el nombre (por ejemplo el hotel)', list: 'dlNombresPago' },
          { n: 'monto', l: 'Monto', t: 'number', step: '0.01', req: 1, dos: 1 }, { n: 'fecha', l: 'Fecha del pago', t: 'date', req: 1 },
          { n: 'metodo', l: 'Método', t: 'select', opts: METODOS, dos: 1 }, { n: 'referencia', l: 'Referencia / folio (no se pide en efectivo)' }, { n: 'nota', l: 'Nota (opcional)' }],
        extraFin: `<datalist id="dlNombresPago">${nombres.map(n => `<option value="${esc(n)}">`).join('')}</datalist>` + campoArchivo('Comprobante: foto o PDF de la transferencia, del efectivo o del recibo (opcional)'),
        onSubmit: async (d) => { const comprobante = await leerAdjuntoForm(m.querySelector('form'));
          if (d.proveedor_id) d.beneficiario = '';
          const pend = d.servicio_id ? porPagar(d.servicio_id) : rs.por_pagar, monto = Number(d.monto);
          let confirmar_excedente = false;
          if (pend !== null && monto > pend + 0.005) {
            const quien = d.proveedor_id ? (provs.find(p => String(p.id) === String(d.proveedor_id)) || {}).nombre : d.beneficiario;
            const exc = Math.round((monto - Math.max(0, pend)) * 100) / 100;
            // La confirmación se hace en este mismo formulario (sin abrir otra ventana) para no perder lo capturado ni los errores
            if (!confirmado) {
              confirmado = true; botonOk.textContent = 'Confirmar: dejar saldo a favor';
              throw new Error(`El pago excede por ${dinero(exc, e.moneda)} lo que falta pagar (${dinero(Math.max(0, pend), e.moneda)}). Pulsa "Confirmar" para registrar ese excedente como saldo a favor con ${quien || 'el proveedor'} (lo podrás aplicar a otra reserva del mismo proveedor), o corrige el monto.`);
            }
            confirmar_excedente = true;
          }
          await api('POST', `/api/expedientes/${id}/pagos-proveedor`, { ...d, confirmar_excedente, comprobante, limite_id: pre.limite_id, marcar_limite: !!pre.limite_id }); toast('Pago a proveedor registrado'); recargar(); } });
      const F = m.querySelector('form').elements; let auto = !pre.monto;
      botonOk = m.querySelector('form button.primary');
      ['monto', 'servicio_id', 'proveedor_id'].forEach(n => F[n].addEventListener('input', () => { if (confirmado) { confirmado = false; botonOk.textContent = 'Registrar pago'; } }));
      F.monto.addEventListener('input', () => { auto = false; });
      F.servicio_id.addEventListener('change', () => { const p = provDe(F.servicio_id.value); if (p.id || p.nombre) { F.proveedor_id.value = p.id; F.beneficiario.value = p.nombre; } const v = porPagar(F.servicio_id.value); if (auto && v !== null) F.monto.value = v.toFixed(2); });
    };
    todos('data-pl', act(async (lid) => { const l = e.limites.find(x => String(x.id) === String(lid)), sv = e.servicios.find(x => String(x.id) === String(l.servicio_id));
      await cargarProv(); const dest = sv && (sv.operador_id || sv.proveedor_id) ? { proveedor_id: sv.operador_id || sv.proveedor_id } : { beneficiario: sv ? sv.proveedor || '' : '' };
      await formPagoProv({ limite_id: l.id, servicio_id: l.servicio_id || '', ...dest, monto: l.monto }); }));
    if (admin) cargarProv().catch(falla);

    // -- documentos
    todos('data-gd', act(async (tipo) => { const x = await api('POST', `/api/expedientes/${id}/documentos`, { tipo }); toast(`${DOC[tipo]} versión ${x.version} generado`); await recargar(); abrirPdf('/api/documentos/' + x.id); }));
    todos('data-vd', (did) => abrirPdf('/api/documentos/' + did));

    // -- enlace del cliente y comprobantes
    on('#venl', act(async () => mostrarEnlace(await api('POST', `/api/expedientes/${id}/enlace`, {}), id, recargar)));
    on('#renl', act(async () => { if (await confirmar('El enlace actual dejará de funcionar. ¿Revocarlo?', 'Revocar')) { await api('POST', `/api/expedientes/${id}/enlace/revocar`, {}); recargar(); } }));
    todos('data-vc', (kid) => window.revisarComprobante({ id: Number(kid), expediente_id: Number(id), moneda: e.moneda, monto_declarado: (e.comprobantes.find(k => k.id == kid) || {}).monto_declarado, referencia: (e.comprobantes.find(k => k.id == kid) || {}).referencia, saldo: r.saldo }, recargar));
  }

  function mostrarEnlace(l, id, recargar) {
    const m = modal(`<h2>Enlace del cliente</h2><p class="small muted">Vence el ${fecha(l.expira_en)}. Cualquiera con este enlace puede ver el expediente, así que mándalo solo al cliente.</p>
      <div class="copiable">${esc(l.url)}</div><p class="small">Mensaje sugerido:</p><div class="copiable">${esc(l.texto)}</div>
      <div class="pie" style="flex-wrap:wrap"><button class="btn" id="n">Generar uno nuevo</button><button class="btn" id="c">Copiar enlace</button><button class="btn" id="ct">Copiar mensaje</button>
      <button class="btn wa" id="w">${l.tiene_telefono ? 'Enviar por WhatsApp' : 'WhatsApp (sin teléfono del cliente)'}</button><button class="btn primary" id="x">Cerrar</button></div>`, { ancho: true });
    $('#x', m).onclick = () => { cerrarModal(); recargar(); };
    $('#c', m).onclick = () => copiar(l.url); $('#ct', m).onclick = () => copiar(l.texto);
    $('#w', m).onclick = () => { if (!l.tiene_telefono) return toast('Captura el teléfono del cliente para usar WhatsApp', true); window.open(l.wa_url, '_blank'); };
    $('#n', m).onclick = async () => { if (await confirmar('El enlace anterior dejará de funcionar. ¿Generar uno nuevo?', 'Generar')) mostrarEnlace(await api('POST', `/api/expedientes/${id}/enlace`, { renovar: true }), id, recargar); };
  }
  window.mostrarEnlace = mostrarEnlace;
})();
