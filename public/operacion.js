// Operación diaria: time limits, recordatorios de cobro, comprobantes por validar y lista de pagos.
(() => {
  const { $, esc, dinero, fecha, fechaHora, hoyISO, api, toast, falla, formulario, confirmar, abrirPdf, verArchivo, badge, badgeUrgencia, vista, modal, cerrarModal, copiar } = Panel;
  const METODOS = [['transferencia', 'Transferencia'], ['efectivo', 'Efectivo'], ['tarjeta', 'Tarjeta'], ['deposito', 'Depósito'], ['cheque', 'Cheque']];
  const TIPO_LIMITE = { anticipo_proveedor: 'Anticipo a proveedor', liquidacion_proveedor: 'Liquidación a proveedor', cobro_cliente: 'Cobro al cliente' };

  // ---------------- Time limits ----------------
  vista('limites', async (el) => {
    el.innerHTML = `<div class="page-h"><h1>Time limits</h1></div>
      <div class="filtros"><select id="tipo"><option value="">Todos los tipos</option>${Object.entries(TIPO_LIMITE).map(([k, v]) => `<option value="${k}">${v}</option>`).join('')}</select>
      <select id="est"><option value="pendiente">Pendientes</option><option value="pagado">Pagados</option><option value="todos">Todos</option></select></div><div class="card" id="lista"></div>`;
    const cargar = async () => {
      const filas = await api('GET', `/api/limites?estado=${$('#est', el).value}&tipo=${$('#tipo', el).value}`);
      $('#lista', el).innerHTML = filas.length ? `<div class="tbl-wrap"><table><tr><th>Fecha límite</th><th></th><th>Tipo</th><th>Expediente</th><th>Detalle</th><th class="right">Monto</th><th></th></tr>${filas.map(l => `<tr>
        <td><b>${fecha(l.fecha_limite)}</b></td><td>${l.estado === 'pendiente' ? badgeUrgencia(l.urgencia) : badge(l.estado)}</td><td>${TIPO_LIMITE[l.tipo]}</td>
        <td><a href="#/expedientes/${l.expediente_id}">${esc(l.folio)}</a><div class="small muted">${esc(l.cliente)} · ${esc(l.destino)}</div></td>
        <td class="small">${esc([l.servicio, l.proveedor].filter(Boolean).join(' · '))}</td><td class="right">${dinero(l.monto, l.moneda)}</td>
        <td class="acciones">${l.tipo !== 'cobro_cliente' && l.estado === 'pendiente' ? `<button class="btn sm" data-p="${l.id}">Marcar pagado</button>` : ''}</td></tr>`).join('')}</table></div>` : '<p class="vacio">Nada pendiente. 🎉</p>';
      el.querySelectorAll('[data-p]').forEach(b => b.onclick = () => formulario({ titulo: 'Marcar pago a proveedor', ok: 'Marcar pagado', campos: [{ n: 'referencia', l: 'Referencia del pago (opcional)' }],
        onSubmit: async (d) => { await api('POST', `/api/limites/${b.dataset.p}/pagar`, d); cargar(); } }));
    };
    el.querySelectorAll('select').forEach(s => s.onchange = () => cargar().catch(falla));
    await cargar();
  });

  // ---------------- Recordatorios de cobro ----------------
  vista('recordatorios', async (el) => {
    const d = await api('GET', '/api/recordatorios');
    el.innerHTML = `<div class="page-h"><h1>Recordatorios de cobro</h1></div>
      <p class="muted">Cobros que vencen en los próximos ${d.dias_aviso} días o ya vencieron, con saldo pendiente. Al enviar se arma el mensaje con el enlace del cliente, donde puede ver su saldo y subir su comprobante.</p>
      <div class="card">${d.recordatorios.length ? `<div class="tbl-wrap"><table><tr><th>Vence</th><th></th><th>Cliente</th><th>Expediente</th><th class="right">Cobro</th><th class="right">Saldo total</th><th></th></tr>${d.recordatorios.map((r, i) => `<tr>
        <td><b>${fecha(r.fecha_limite)}</b></td><td>${badgeUrgencia(r.urgencia)}</td><td>${esc(r.cliente)}<div class="small muted">${esc(r.telefono || 'Sin teléfono')}</div></td>
        <td><a href="#/expedientes/${r.expediente_id}">${esc(r.folio)}</a><div class="small muted">${esc(r.destino)}</div></td>
        <td class="right">${dinero(r.monto, r.moneda)}</td><td class="right">${dinero(r.saldo, r.moneda)}</td>
        <td class="acciones">${r.recordado_hoy ? badge('ok', 'Enviado hoy') : ''}<button class="btn wa sm" data-i="${i}">${r.recordado_hoy ? 'Reenviar' : 'Enviar'} por WhatsApp</button></td></tr>`).join('')}</table></div>` : '<p class="vacio">No hay cobros por recordar. 🎉</p>'}</div>`;
    el.querySelectorAll('[data-i]').forEach(b => b.onclick = async () => {
      const r = d.recordatorios[b.dataset.i]; b.disabled = true;
      try {
        const m = await api('POST', `/api/recordatorios/${r.id}/preparar`, {});
        if (m.tiene_telefono) window.open(m.wa_url, '_blank');
        else { const w = modal(`<h2>Mensaje para ${esc(r.cliente)}</h2><p class="small muted">El cliente no tiene teléfono capturado. Copia el mensaje y envíalo por el medio que prefieras.</p><div class="copiable">${esc(m.texto)}</div><div class="pie"><button class="btn" id="c">Copiar mensaje</button><button class="btn primary" id="x">Cerrar</button></div>`, { ancho: true });
          $('#c', w).onclick = () => copiar(m.texto); $('#x', w).onclick = cerrarModal; }
        Panel.ruta();
      } catch (e) { falla(e); b.disabled = false; }
    });
  });

  // ---------------- Comprobantes por validar ----------------
  window.revisarComprobante = (k, despues) => {
    const m = modal(`<h2>Comprobante #${k.id}</h2>
      <p class="small muted">${k.folio ? esc(k.folio) + ' · ' : ''}El cliente declaró ${k.monto_declarado ? '<b>' + dinero(k.monto_declarado, k.moneda) + '</b>' : 'sin monto'}${k.referencia ? ' · ref. ' + esc(k.referencia) : ''}. Revisa el archivo contra tu banco antes de validar.</p>
      <div class="pie" style="justify-content:flex-start"><button class="btn" id="ver">Ver comprobante</button></div>
      <form class="form" id="f"><div class="dos"><label>Monto recibido<input name="monto" type="number" step="0.01" value="${k.monto_declarado || ''}" required></label><label>Fecha del pago<input name="fecha" type="date" value="${hoyISO()}" required></label></div>
      <div class="dos"><label>Método<select name="metodo">${METODOS.map(([v, t]) => `<option value="${v}">${t}</option>`).join('')}</select></label><label>Referencia<input name="referencia" value="${esc(k.referencia || '')}"></label></div>
      <p class="error" id="err"></p><div class="pie"><button type="button" class="btn danger" id="rech">Rechazar</button><button type="button" class="btn" id="x">Cancelar</button><button class="btn primary">Validar y registrar pago</button></div></form>`, { ancho: true });
    $('#ver', m).onclick = () => verArchivo(`/api/comprobantes/${k.id}/archivo`);
    $('#x', m).onclick = cerrarModal;
    $('#f', m).onsubmit = async (e) => {
      e.preventDefault(); const d = Object.fromEntries(new FormData(e.target));
      try { const r = await api('POST', `/api/comprobantes/${k.id}/validar`, d); cerrarModal(); toast('Pago registrado · ' + r.recibo); abrirPdf(`/api/pagos/${r.id}/recibo`); despues(); } catch (er) { $('#err', m).textContent = er.message; }
    };
    $('#rech', m).onclick = () => formulario({ titulo: 'Rechazar comprobante', ok: 'Rechazar', campos: [{ n: 'nota', l: 'Motivo (lo verá el cliente)', t: 'textarea', req: 1 }],
      onSubmit: async (d) => { await api('POST', `/api/comprobantes/${k.id}/rechazar`, d); toast('Comprobante rechazado'); despues(); } });
  };

  vista('comprobantes', async (el) => {
    const filas = await api('GET', '/api/comprobantes?estado=pendiente');
    el.innerHTML = `<div class="page-h"><h1>Comprobantes por validar</h1></div>
      <p class="muted">Los clientes los suben desde su enlace. Nada se registra como pago hasta que tú lo valides.</p>
      <div class="card">${filas.length ? `<table><tr><th>Recibido</th><th>Expediente</th><th class="right">Monto declarado</th><th>Referencia</th><th></th></tr>${filas.map((k, i) => `<tr><td class="small">${fechaHora(k.creado_en)}</td>
        <td><a href="#/expedientes/${k.expediente_id}">${esc(k.folio)}</a><div class="small muted">${esc(k.cliente)} · saldo ${dinero(Math.max(0, k.neto - k.pagado), k.moneda)}</div></td>
        <td class="right">${k.monto_declarado ? dinero(k.monto_declarado, k.moneda) : '—'}</td><td>${esc(k.referencia || '')}</td><td class="right"><button class="btn primary sm" data-i="${i}">Revisar</button></td></tr>`).join('')}</table>` : '<p class="vacio">No hay comprobantes pendientes.</p>'}</div>`;
    el.querySelectorAll('[data-i]').forEach(b => b.onclick = () => window.revisarComprobante(filas[b.dataset.i], () => Panel.ruta()));
  });

  // ---------------- Pagos (tesorería) ----------------
  vista('pagos', async (el) => {
    const mes = hoyISO().slice(0, 8) + '01';
    el.innerHTML = `<div class="page-h"><h1>Pagos</h1></div>
      <div class="filtros"><input id="q" placeholder="Recibo, folio, cliente o referencia" style="min-width:240px"><input id="desde" type="date" value="${mes}" title="Desde"><input id="hasta" type="date" title="Hasta">
      <select id="met"><option value="">Todos los métodos</option>${METODOS.map(([v, t]) => `<option value="${v}">${t}</option>`).join('')}</select></div><div class="card" id="lista"></div>`;
    const cargar = async () => {
      const p = new URLSearchParams({ q: $('#q', el).value, desde: $('#desde', el).value, hasta: $('#hasta', el).value, metodo: $('#met', el).value });
      const filas = await api('GET', '/api/pagos?' + p);
      const tot = {}; filas.filter(x => !x.anulado && x.metodo !== 'saldo_favor').forEach(x => { tot[x.moneda] = (tot[x.moneda] || 0) + x.monto; });
      $('#lista', el).innerHTML = filas.length ? `<p><b>Total del periodo:</b> ${Object.entries(tot).map(([m, t]) => dinero(t, m)).join(' · ') || dinero(0)}</p><div class="tbl-wrap"><table><tr><th>Fecha</th><th>Recibo</th><th>Expediente</th><th>Método</th><th class="right">Monto</th><th>Registró</th><th></th></tr>${filas.map(x => `<tr style="${x.anulado ? 'opacity:.55;text-decoration:line-through' : ''}">
        <td>${fecha(x.fecha)}</td><td>${esc(x.recibo)}</td><td><a href="#/expedientes/${x.expediente_id}">${esc(x.folio)}</a><div class="small muted">${esc(x.cliente)}</div></td><td>${esc(x.metodo)}<div class="small muted">${esc(x.referencia || '')}</div></td>
        <td class="right">${dinero(x.monto, x.moneda)}</td><td class="small">${esc(x.registro || 'Sistema')}</td><td class="right"><button class="btn sm" data-r="${x.id}">Recibo</button>${x.tiene_comprobante ? ` <button class="btn sm" data-c="${x.id}">Comprobante</button>` : ''}</td></tr>`).join('')}</table></div>` : '<p class="vacio">Sin pagos en este periodo.</p>';
      el.querySelectorAll('[data-r]').forEach(b => b.onclick = () => abrirPdf(`/api/pagos/${b.dataset.r}/recibo`));
      el.querySelectorAll('[data-c]').forEach(b => b.onclick = () => verArchivo(`/api/pagos/${b.dataset.c}/comprobante`));
    };
    let tm; el.querySelectorAll('input,select').forEach(i => { i.oninput = i.onchange = () => { clearTimeout(tm); tm = setTimeout(() => cargar().catch(falla), 250); }; });
    await cargar();
  });

  // ---------------- Pagos a proveedor (tesorería, solo administrador) ----------------
  vista('pagosprov', async (el) => {
    const mes = hoyISO().slice(0, 8) + '01';
    el.innerHTML = `<div class="page-h"><h1>Pagos a proveedor</h1></div>
      <p class="muted small" style="margin-top:0">Lo que se paga a operadores y proveedores. Se registra desde cada expediente, en la tarjeta "Pagos a proveedor" o con el botón "Pagar" de un time limit.</p>
      <div class="filtros"><input id="q" placeholder="Proveedor, folio, cliente o referencia" style="min-width:240px"><input id="desde" type="date" value="${mes}" title="Desde"><input id="hasta" type="date" title="Hasta"></div><div class="card" id="lista"></div>`;
    const cargar = async () => {
      const p = new URLSearchParams({ q: $('#q', el).value, desde: $('#desde', el).value, hasta: $('#hasta', el).value });
      const filas = await api('GET', '/api/pagos-proveedor?' + p);
      const tot = {}; filas.filter(x => !x.anulado).forEach(x => { tot[x.moneda] = (tot[x.moneda] || 0) + x.monto; });
      $('#lista', el).innerHTML = filas.length ? `<p><b>Total pagado en el periodo:</b> ${Object.entries(tot).map(([m, t]) => dinero(t, m)).join(' · ') || dinero(0)}</p><div class="tbl-wrap"><table><tr><th>Fecha</th><th>Pagado a</th><th>Expediente</th><th>Método</th><th class="right">Monto</th><th></th></tr>${filas.map(x => `<tr style="${x.anulado ? 'opacity:.55;text-decoration:line-through' : ''}">
        <td>${fecha(x.fecha)}</td><td>${esc(x.proveedor)}<div class="small muted">${esc(x.servicio || 'Todo el expediente')}</div></td><td><a href="#/expedientes/${x.expediente_id}">${esc(x.folio)}</a><div class="small muted">${esc(x.cliente)}</div></td>
        <td>${esc(x.metodo === 'saldo_favor' ? 'saldo a favor' : x.metodo)}<div class="small muted">${esc(x.referencia || '')}</div></td><td class="right">${dinero(x.monto, x.moneda)}${x.excedente > 0 ? `<div class="small" style="color:#b45309">${dinero(x.excedente, x.moneda)} a saldo a favor</div>` : ''}</td>
        <td class="right">${x.metodo === 'saldo_favor' ? '<span class="small muted">No es salida de dinero</span>' : x.tiene_comprobante ? `<button class="btn sm" data-c="${x.id}">Comprobante</button>` : '<span class="small muted">Sin comprobante</span>'}</td></tr>`).join('')}</table></div>` : '<p class="vacio">Sin pagos a proveedor en este periodo.</p>';
      el.querySelectorAll('[data-c]').forEach(b => b.onclick = () => verArchivo(`/api/pagos-proveedor/${b.dataset.c}/comprobante`));
    };
    let tm; el.querySelectorAll('input').forEach(i => { i.oninput = i.onchange = () => { clearTimeout(tm); tm = setTimeout(() => cargar().catch(falla), 250); }; });
    await cargar();
  });
  // ---------------- Saldos a favor con proveedores (solo administrador) ----------------
  vista('saldosprov', async (el) => {
    el.innerHTML = `<div class="page-h"><h1>Saldos a favor</h1></div>
      <p class="muted small" style="margin-top:0">Cuando un pago a proveedor excede lo que faltaba pagar, el excedente queda aquí. Se puede aplicar a otra reserva, siempre del mismo proveedor y en la misma moneda.</p>
      <div class="filtros"><label class="small"><input type="checkbox" id="solo" checked> Solo con saldo disponible</label><input id="q" placeholder="Proveedor, folio o cliente" style="min-width:240px"></div><div class="card" id="lista"></div>`;
    let datos = [];
    const pintar = () => {
      const q = $('#q', el).value.trim().toLowerCase(), solo = $('#solo', el).checked;
      const filas = datos.filter(x => (!solo || x.restante > 0.005) && (!q || [x.proveedor, x.folio, x.cliente].some(t => String(t || '').toLowerCase().includes(q))));
      const tot = {}; filas.forEach(x => { const k = x.proveedor + '|' + x.moneda; tot[k] = (tot[k] || 0) + x.restante; });
      $('#lista', el).innerHTML = filas.length ? `<p><b>Disponible:</b> ${Object.entries(tot).filter(([, t]) => t > 0.005).map(([k, t]) => `${esc(k.split('|')[0])} ${dinero(t, k.split('|')[1])}`).join(' · ') || dinero(0)}</p>
        <div class="tbl-wrap"><table><tr><th>Proveedor</th><th>Origen</th><th class="right">Saldo</th><th>Aplicaciones</th><th></th></tr>${filas.map((x, i) => `<tr>
          <td><b>${esc(x.proveedor)}</b></td>
          <td><a href="#/expedientes/${x.expediente_id}">${esc(x.folio)}</a><div class="small muted">${esc(x.cliente)} · ${fecha(x.fecha)}</div></td>
          <td class="right">${dinero(x.restante, x.moneda)}<div class="small muted">de ${dinero(x.excedente, x.moneda)}</div></td>
          <td class="small">${x.aplicaciones.length ? x.aplicaciones.map(a => `<div style="${a.anulado ? 'opacity:.5;text-decoration:line-through' : ''}">${dinero(a.monto, x.moneda)} → <a href="#/expedientes/${a.expediente_id}">${esc(a.folio)}</a> <span class="muted">${fecha(a.fecha)}</span>${a.anulado ? '' : ` <a href="#" data-an="${a.id}">anular</a>`}</div>`).join('') : '<span class="muted">Sin aplicar</span>'}</td>
          <td class="acciones">${x.restante > 0.005 ? `<button class="btn sm primary" data-ap="${i}">Aplicar a otra reserva</button>` : badge('ok', 'Aplicado')}</td></tr>`).join('')}</table></div>` : '<p class="vacio">No hay saldos a favor con proveedores.</p>';
      el.querySelectorAll('[data-ap]').forEach(b => b.onclick = () => { const x = filas[b.dataset.ap];
        formulario({ titulo: 'Aplicar saldo a favor', ok: 'Aplicar saldo', valores: { monto: x.restante.toFixed(2) },
          extra: `<p class="small" style="margin:0">Saldo a favor con <b>${esc(x.proveedor)}</b> (pago de ${esc(x.folio)}): <b>${dinero(x.restante, x.moneda)}</b>. Solo se acepta una reserva que tenga servicios de ese proveedor y por pagar.</p>`,
          campos: [{ n: 'folio', l: 'Folio de la reserva donde se aplica', req: 1, ph: 'Ej. VJ-2026-0007' }, { n: 'monto', l: 'Monto a aplicar', t: 'number', step: '0.01', req: 1 }, { n: 'nota', l: 'Nota (opcional)' }],
          onSubmit: async (d) => { await api('POST', `/api/saldos-proveedor/${x.id}/aplicar`, d); toast('Saldo a favor aplicado'); await cargar(); } }); });
      el.querySelectorAll('[data-an]').forEach(a => a.onclick = (ev) => { ev.preventDefault();
        formulario({ titulo: 'Anular aplicación del saldo', ok: 'Anular', campos: [{ n: 'motivo', l: 'Motivo', t: 'textarea', req: 1 }],
          onSubmit: async (d) => { await api('POST', `/api/pagos-proveedor/${a.dataset.an}/anular`, d); toast('Aplicación anulada; el saldo vuelve a estar disponible'); await cargar(); } }); });
    };
    const cargar = async () => { datos = await api('GET', '/api/saldos-proveedor'); pintar(); };
    el.querySelectorAll('input').forEach(i => { i.oninput = i.onchange = pintar; });
    await cargar();
  });
})();
