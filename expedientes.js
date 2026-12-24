// Expedientes (reservas): datos del viaje, servicios, pasajeros, cupón aplicado y time limits.
const { db, audit, hoy, config } = require('./db');
const { txt, r2, esFecha, entero, sumarDias } = require('./util');
const { resumen, sincronizarTotal, recalcularEstado, conciliarCobros, descuentoDe } = require('./finanzas');
const { TIPOS_PROV } = require('./catalogo');

const TIPOS_LIMITE = ['anticipo_proveedor', 'liquidacion_proveedor', 'cobro_cliente'];

async function nuevoFolio() {
  await db.exec('SELECT pg_advisory_xact_lock(7420003)'); // dentro de db.tx: un folio por vez
  const cfg = await config();
  const base = `${cfg.folio_prefijo || 'VJ'}-${hoy().slice(0, 4)}-`;
  const n = (await db.get('SELECT COUNT(*)::int c FROM expedientes WHERE folio LIKE $1', [base + '%'])).c + 1;
  let num = n;
  while (await db.get('SELECT 1 FROM expedientes WHERE folio = $1', [base + String(num).padStart(4, '0')])) num++;
  return base + String(num).padStart(4, '0');
}

// El semáforo de un time limit se calcula con la fecha, no se guarda.
function urgencia(fecha, estado) {
  if (estado !== 'pendiente') return null;
  const d = Math.round((Date.parse(fecha + 'T00:00:00Z') - Date.parse(hoy() + 'T00:00:00Z')) / 86400000);
  return { dias: d, nivel: d < 0 ? 'vencido' : d === 0 ? 'hoy' : d <= 3 ? 'urgente' : d <= 7 ? 'proximo' : 'ok' };
}

function mount(app, { auth, soloAdmin }) {
  const esAdmin = (req) => req.user.rol === 'admin';

  async function cargar(req, res) {
    const e = await db.get('SELECT * FROM expedientes WHERE id = $1', [req.params.id]);
    if (!e) { res.status(404).json({ error: 'Expediente no encontrado' }); return null; }
    return e;
  }

  // ----- Lista -----
  app.get('/api/expedientes', auth, async (req, res) => {
    const { q, estado, desde, hasta, cliente_id } = req.query;
    const w = [], p = [];
    const add = (c, v) => { p.push(v); w.push(c.replace(/\?/g, '$' + p.length)); };
    if (q) add('(e.folio ILIKE ? OR c.nombre ILIKE ? OR e.destino ILIKE ?)', `%${q}%`);
    if (estado) add('e.estado = ?', estado);
    if (desde) add('e.fecha_salida >= ?', desde);
    if (hasta) add('e.fecha_salida <= ?', hasta);
    if (cliente_id) add('e.cliente_id = ?', Number(cliente_id));
    res.json(await db.all(
      `SELECT e.id, e.folio, e.estado, e.destino, e.fecha_salida, e.fecha_regreso, e.moneda, (e.total - e.descuento) neto,
              COALESCE((SELECT SUM(monto) FROM pagos pg WHERE pg.expediente_id = e.id AND NOT pg.anulado),0) pagado,
              c.nombre cliente, c.telefono
       FROM expedientes e JOIN clientes c ON c.id = e.cliente_id
       ${w.length ? 'WHERE ' + w.join(' AND ') : ''} ORDER BY e.fecha_salida DESC, e.id DESC LIMIT 500`, p));
  });

  const leer = (b, { permitirVacio = false } = {}) => {
    const destino = txt(b.destino);
    if (!destino) return { error: 'Captura el destino' };
    if (!esFecha(b.fecha_salida) || !esFecha(b.fecha_regreso)) return { error: 'Captura fechas de salida y regreso válidas' };
    if (b.fecha_regreso < b.fecha_salida) return { error: 'El regreso no puede ser antes de la salida' };
    const adultos = entero(b.adultos, 1), menores = entero(b.menores, 0);
    if (adultos + menores < 1) return { error: 'Debe haber al menos un pasajero' };
    if (menores > 12) return { error: 'Máximo 12 menores por expediente' };
    let edades = b.edades_menores;
    if (typeof edades === 'string') edades = edades.split(',').filter(x => x.trim() !== '');
    edades = Array.isArray(edades) ? edades.map(Number) : [];
    if (menores === 0) edades = [];
    else if (edades.length !== menores && !(permitirVacio && edades.length === 0)) return { error: 'Indica la edad de cada menor' };
    if (edades.some(x => !Number.isInteger(x) || x < 0 || x > 17)) return { error: 'La edad de los menores debe estar entre 0 y 17 años' };
    return { v: { destino, salida: b.fecha_salida, regreso: b.fecha_regreso, adultos, menores, edades, moneda: b.moneda === 'USD' ? 'USD' : 'MXN', notas: txt(b.notas) } };
  };

  app.post('/api/expedientes', auth, async (req, res) => {
    const b = req.body || {};
    const { error, v } = leer(b);
    if (error) return res.status(400).json({ error });
    if (!(await db.get('SELECT 1 FROM clientes WHERE id = $1', [b.cliente_id]))) return res.status(400).json({ error: 'Elige un cliente' });
    const out = await db.tx(async () => {
      const folio = await nuevoFolio();
      const r = await db.run(
        `INSERT INTO expedientes (folio, cliente_id, vendedor_id, destino, fecha_salida, fecha_regreso, adultos, menores, moneda, notas, edades_menores)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
        [folio, Number(b.cliente_id), req.user.id, v.destino, v.salida, v.regreso, v.adultos, v.menores, v.moneda, v.notas, v.edades]);
      await audit(req.user, 'crear', 'expediente', r.id, `${folio} · ${v.destino}`);
      return { id: r.id, folio };
    });
    res.status(201).json(out);
  });

  // ----- Detalle -----
  app.get('/api/expedientes/:id', auth, async (req, res) => {
    const e = await cargar(req, res); if (!e) return;
    const admin = esAdmin(req);
    const cliente = await db.get('SELECT id, nombre, email, telefono, rfc FROM clientes WHERE id = $1', [e.cliente_id]);
    const servicios = await db.all(
      `SELECT s.*, COALESCE(NULLIF(s.proveedor_nombre, ''), p.nombre) proveedor, op.nombre operador FROM servicios s LEFT JOIN proveedores p ON p.id = s.proveedor_id
       LEFT JOIN proveedores op ON op.id = s.operador_id
       WHERE s.expediente_id = $1 ORDER BY s.fecha_inicio NULLS LAST, s.id`, [e.id]);
    if (!admin) { for (let i = servicios.length - 1; i >= 0; i--) if (servicios[i].tipo === 'cargo_tarjeta') servicios.splice(i, 1); servicios.forEach(s => { delete s.costo; delete s.gasto; }); }
    const pasajeros = await db.all('SELECT * FROM pasajeros WHERE expediente_id = $1 ORDER BY es_titular DESC, id', [e.id]);
    const pagos = await db.all(
      `SELECT pg.*, u.nombre registro FROM pagos pg LEFT JOIN usuarios u ON u.id = pg.registrado_por WHERE pg.expediente_id = $1 ORDER BY pg.id`, [e.id]);
    const limites = (await db.all(
      `SELECT l.*, s.descripcion servicio FROM limites l LEFT JOIN servicios s ON s.id = l.servicio_id
       WHERE l.expediente_id = $1 ORDER BY l.fecha_limite, l.id`, [e.id])).map(l => ({ ...l, urgencia: urgencia(l.fecha_limite, l.estado) }));
    const documentos = await db.all(
      `SELECT d.id, d.tipo, d.version, d.creado_en, u.nombre generado_por,
              (SELECT COUNT(*)::int FROM aceptaciones a WHERE a.documento_id = d.id) aceptaciones
       FROM documentos d LEFT JOIN usuarios u ON u.id = d.generado_por WHERE d.expediente_id = $1 ORDER BY d.id DESC`, [e.id]);
    const comprobantes = await db.all(
      `SELECT id, estado, monto_declarado, referencia, nota, creado_en, pago_id FROM comprobantes WHERE expediente_id = $1 ORDER BY id DESC`, [e.id]);
    const aceptaciones = await db.all('SELECT id, documento_id, nombre, ip, creado_en FROM aceptaciones WHERE expediente_id = $1 ORDER BY id DESC', [e.id]);
    const enlace = await db.get(
      `SELECT id, expira_en, creado_en, ultimo_acceso, accesos FROM enlaces
       WHERE expediente_id = $1 AND NOT revocado AND expira_en > now() ORDER BY id DESC LIMIT 1`, [e.id]);
    const cupon = e.cupon_id ? await db.get('SELECT id, codigo, tipo, valor FROM cupones WHERE id = $1', [e.cupon_id]) : null;
    const out = { ...e, cliente, servicios, pasajeros, pagos, limites, documentos, comprobantes, aceptaciones, enlace, cupon, resumen: await resumen(e.id) };
    if (admin) out.ganancia = r2(servicios.reduce((t, s) => t + s.precio - s.costo - Number(s.gasto || 0), 0) - e.descuento);
    res.json(out);
  });

  // ----- Editar datos / estado -----
  app.put('/api/expedientes/:id', auth, async (req, res) => {
    const e = await cargar(req, res); if (!e) return;
    const b = req.body || {};
    const { error, v } = leer({ ...e, ...b, fecha_salida: b.fecha_salida ?? e.fecha_salida, fecha_regreso: b.fecha_regreso ?? e.fecha_regreso }, { permitirVacio: !(e.edades_menores || []).length });
    if (error) return res.status(400).json({ error });
    let estado = e.estado;
    if (b.estado && b.estado !== e.estado) {
      const r = await resumen(e.id);
      if (!['cotizacion', 'confirmado', 'cancelado'].includes(b.estado)) return res.status(400).json({ error: 'El estado parcial/liquidado se calcula solo con los pagos' });
      if (b.estado === 'cotizacion' && r.pagado > 0) return res.status(400).json({ error: 'Ya tiene pagos; no puede volver a cotización' });
      estado = b.estado;
    }
    await db.run(
      `UPDATE expedientes SET destino=$1, fecha_salida=$2, fecha_regreso=$3, adultos=$4, menores=$5, moneda=$6, notas=$7, estado=$8, edades_menores=$9, actualizado_en=now() WHERE id=$10`,
      [v.destino, v.salida, v.regreso, v.adultos, v.menores, v.moneda, v.notas, estado, v.edades, e.id]);
    if (estado !== e.estado) await audit(req.user, 'modificar', 'expediente', e.id, `${e.folio}: estado ${e.estado} → ${estado}`);
    else await audit(req.user, 'modificar', 'expediente', e.id, `${e.folio}: datos del viaje`);
    if (estado === 'confirmado') await recalcularEstado(req.user, e.id); // si reactivan uno cancelado con pagos
    res.json({ ok: true });
  });

  // ----- Cupón de descuento -----
  app.post('/api/expedientes/:id/cupon', auth, async (req, res) => {
    const e = await cargar(req, res); if (!e) return;
    const codigo = (txt(req.body && req.body.codigo) || '').toUpperCase().replace(/\s+/g, '');
    const c = await db.get('SELECT * FROM cupones WHERE codigo = $1', [codigo]);
    if (!c || !c.activo) return res.status(400).json({ error: 'Cupón no válido' });
    if (c.vigente_hasta && c.vigente_hasta < hoy()) return res.status(400).json({ error: 'El cupón ya venció' });
    if (c.usos_max != null && c.usos >= c.usos_max && e.cupon_id !== c.id) return res.status(400).json({ error: 'El cupón ya alcanzó su límite de usos' });
    await db.tx(async () => {
      if (e.cupon_id && e.cupon_id !== c.id) await db.run('UPDATE cupones SET usos = GREATEST(usos - 1, 0) WHERE id = $1', [e.cupon_id]);
      if (e.cupon_id !== c.id) await db.run('UPDATE cupones SET usos = usos + 1 WHERE id = $1', [c.id]);
      await db.run('UPDATE expedientes SET cupon_id = $1 WHERE id = $2', [c.id, e.id]);
      await sincronizarTotal(e.id);
      await recalcularEstado(req.user, e.id);
      await audit(req.user, 'modificar', 'expediente', e.id, `${e.folio}: cupón ${c.codigo} aplicado`);
    });
    res.json({ resumen: await resumen(e.id) });
  });

  app.delete('/api/expedientes/:id/cupon', auth, async (req, res) => {
    const e = await cargar(req, res); if (!e) return;
    if (!e.cupon_id) return res.json({ ok: true });
    await db.tx(async () => {
      await db.run('UPDATE cupones SET usos = GREATEST(usos - 1, 0) WHERE id = $1', [e.cupon_id]);
      await db.run('UPDATE expedientes SET cupon_id = NULL WHERE id = $1', [e.id]);
      await sincronizarTotal(e.id);
      await recalcularEstado(req.user, e.id);
      await audit(req.user, 'modificar', 'expediente', e.id, `${e.folio}: cupón quitado`);
    });
    res.json({ resumen: await resumen(e.id) });
  });

  // ----- Servicios -----
  // Nombres de hoteles y proveedores ya escritos en otros expedientes (para sugerirlos al capturar)
  app.get('/api/servicios/nombres', auth, async (req, res) => {
    res.json((await db.all(`SELECT DISTINCT nombre FROM (
        SELECT proveedor_nombre nombre FROM servicios WHERE COALESCE(proveedor_nombre, '') <> ''
        UNION SELECT nombre FROM proveedores WHERE tipo <> 'operador' AND activo) t ORDER BY nombre LIMIT 500`)).map(r => r.nombre));
  });
  const pctDefecto = async () => { const n = Number((await config()).comision_default); return n >= 0 && n < 100 ? n : 16; };
  const leerServicio = (b, admin, previo, pctDefault = 16) => {
    // Cargo por tarjeta: no cambia el total del cliente, pero se resta de la comisión (ganancia). Solo el administrador lo captura.
    if (b.tipo === 'cargo_tarjeta') {
      if (!admin) return { error: 'Solo el administrador puede registrar un cargo por tarjeta' };
      const monto = Number(b.precio);
      if (!(monto > 0)) return { error: 'Captura el monto del cargo' };
      if (!txt(b.descripcion)) return { error: 'Describe el cargo' };
      return { v: [null, 'cargo_tarjeta', txt(b.descripcion), null, null, null, 0, 0, null, null, null, null, 0, null, 0, r2(monto)] };
    }
    // Descuento: línea que resta al total del cliente. No tiene costo (no se le paga a nadie), así que lo absorbe la comisión.
    if (b.tipo === 'descuento') {
      const monto = Number(b.precio);
      if (!(monto > 0)) return { error: 'Captura el monto del descuento' };
      if (!txt(b.descripcion)) return { error: 'Describe el descuento' };
      return { v: [null, 'descuento', txt(b.descripcion), null, null, null, r2(-monto), 0, null, null, null, null, 0, null, 0, 0] };
    }
    // Charter: el precio es por pax y el total sale de precio × número de pax. Los bebés en piernas no ocupan asiento ni suman al total.
    const charter = b.tipo === 'charter';
    let pax = null, precioUnit = null, bebes = 0, precio = Number(b.precio);
    if (charter) {
      pax = Number(b.pax); precioUnit = Number(b.precio_unitario);
      if (!Number.isInteger(pax) || pax < 1 || pax > 99) return { error: 'Captura el número de pax (de 1 a 99)' };
      if (!(precioUnit >= 0)) return { error: 'Captura el precio por pax' };
      bebes = b.bebes === undefined || b.bebes === '' || b.bebes === null ? 0 : Number(b.bebes);
      if (!Number.isInteger(bebes) || bebes < 0 || bebes > 20) return { error: 'Número de bebés no válido' };
      precio = Math.round(precioUnit * pax * 100) / 100;
    }
    if (!(precio >= 0)) return { error: 'Captura un precio válido' };
    // Descuento: baja lo que paga el cliente, pero NO el costo del proveedor (lo absorbe la comisión).
    // Aquí `precio` es el precio de lista; el que se guarda es el precio al cliente ya con el descuento.
    const desc = b.descuento === undefined || b.descuento === '' || b.descuento === null ? 0 : Number(b.descuento);
    if (!(desc >= 0)) return { error: 'El descuento no es válido' };
    if (desc > precio) return { error: 'El descuento no puede ser mayor al precio' };
    if (!txt(b.descripcion)) return { error: 'Describe el servicio' };
    const nombreProv = txt(b.proveedor_nombre);
    if (nombreProv && nombreProv.length > 120) return { error: 'El nombre del hotel o proveedor es muy largo' };
    if (b.fecha_inicio && !esFecha(b.fecha_inicio)) return { error: 'Fecha de inicio no válida' };
    if (b.fecha_fin && !esFecha(b.fecha_fin)) return { error: 'Fecha de fin no válida' };
    // El precio se captura a mano; el costo sale de la comisión (la ganancia es esa comisión).
    // Solo el administrador fija el porcentaje; el agente usa el del servicio o el predeterminado.
    let pct = previo && previo.comision_pct != null ? Number(previo.comision_pct) : pctDefault;
    let costo;
    if (admin && b.comision_pct !== undefined && b.comision_pct !== '' && b.comision_pct !== null) pct = Number(b.comision_pct);
    else if (admin && b.costo !== undefined && b.costo !== '' && b.comision_pct === undefined) pct = null; // costo capturado a mano (uso por API)
    if (pct === null) costo = Number(b.costo);
    else {
      if (!(pct >= 0 && pct < 100)) return { error: 'La comisión debe estar entre 0 y 99.99 %' };
      costo = precio * (1 - pct / 100);
    }
    if (!(costo >= 0)) return { error: 'Costo no válido' };
    return { v: [b.proveedor_id ? Number(b.proveedor_id) : null, TIPOS_PROV.includes(b.tipo) ? b.tipo : 'otro', txt(b.descripcion),
      b.fecha_inicio || null, b.fecha_fin || null, txt(b.confirmacion_proveedor), r2(precio - desc), r2(costo), b.operador_id ? Number(b.operador_id) : null, pct === null ? null : r2(pct), pax, precioUnit === null ? null : r2(precioUnit), bebes, nombreProv, r2(desc), 0] };
  };

  app.post('/api/expedientes/:id/servicios', auth, async (req, res) => {
    const e = await cargar(req, res); if (!e) return;
    if (e.estado === 'cancelado') return res.status(400).json({ error: 'El expediente está cancelado' });
    const { error, v } = leerServicio(req.body || {}, esAdmin(req), undefined, await pctDefecto());
    if (error) return res.status(400).json({ error });
    const id = await db.tx(async () => {
      const r = await db.run(
        `INSERT INTO servicios (expediente_id, proveedor_id, tipo, descripcion, fecha_inicio, fecha_fin, confirmacion_proveedor, precio, costo, operador_id, comision_pct, pax, precio_unitario, bebes, proveedor_nombre, descuento, gasto)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17)`, [e.id, ...v]);
      await sincronizarTotal(e.id);
      await recalcularEstado(req.user, e.id);
      await audit(req.user, 'crear', 'servicio', r.id, `${e.folio}: ${v[2]} $${v[6]}`);
      return r.id;
    });
    res.status(201).json({ id, resumen: await resumen(e.id) });
  });

  app.put('/api/servicios/:sid', auth, async (req, res) => {
    const s = await db.get('SELECT * FROM servicios WHERE id = $1', [req.params.sid]);
    if (!s) return res.status(404).json({ error: 'Servicio no encontrado' });
    if (s.tipo === 'cargo_tarjeta' && !esAdmin(req)) return res.status(404).json({ error: 'Servicio no encontrado' });
    const e = await db.get('SELECT * FROM expedientes WHERE id = $1', [s.expediente_id]);
    if (e.estado === 'cancelado') return res.status(400).json({ error: 'El expediente está cancelado' });
    const { error, v } = leerServicio(req.body || {}, esAdmin(req), s, await pctDefecto());
    if (error) return res.status(400).json({ error });
    await db.tx(async () => {
      await db.run(
        `UPDATE servicios SET proveedor_id=$1, tipo=$2, descripcion=$3, fecha_inicio=$4, fecha_fin=$5, confirmacion_proveedor=$6, precio=$7, costo=$8, operador_id=$9, comision_pct=$10, pax=$11, precio_unitario=$12, bebes=$13, proveedor_nombre=$14, descuento=$15, gasto=$16 WHERE id=$17`, [...v, s.id]);
      await sincronizarTotal(e.id);
      await recalcularEstado(req.user, e.id);
      await audit(req.user, 'modificar', 'servicio', s.id, `${e.folio}: ${v[2]} $${v[6]}`);
    });
    res.json({ resumen: await resumen(e.id) });
  });

  app.delete('/api/servicios/:sid', auth, async (req, res) => {
    const s = await db.get('SELECT * FROM servicios WHERE id = $1', [req.params.sid]);
    if (!s) return res.status(404).json({ error: 'Servicio no encontrado' });
    if (s.tipo === 'cargo_tarjeta' && !esAdmin(req)) return res.status(404).json({ error: 'Servicio no encontrado' });
    const e = await db.get('SELECT * FROM expedientes WHERE id = $1', [s.expediente_id]);
    await db.tx(async () => {
      await db.run('DELETE FROM servicios WHERE id = $1', [s.id]);
      await sincronizarTotal(e.id);
      await recalcularEstado(req.user, e.id);
      await audit(req.user, 'eliminar', 'servicio', s.id, `${e.folio}: ${s.descripcion}`);
    });
    res.json({ resumen: await resumen(e.id) });
  });

  // ----- Pasajeros -----
  const leerPas = (b) => {
    if (!txt(b.nombre)) return { error: 'Captura el nombre del pasajero' };
    if (b.fecha_nacimiento && !esFecha(b.fecha_nacimiento)) return { error: 'Fecha de nacimiento no válida' };
    return { v: [txt(b.nombre), b.fecha_nacimiento || null, txt(b.documento), !!b.es_titular] };
  };
  app.post('/api/expedientes/:id/pasajeros', auth, async (req, res) => {
    const e = await cargar(req, res); if (!e) return;
    const { error, v } = leerPas(req.body || {});
    if (error) return res.status(400).json({ error });
    const r = await db.tx(async () => {
      if (v[3]) await db.run('UPDATE pasajeros SET es_titular = FALSE WHERE expediente_id = $1', [e.id]);
      return db.run('INSERT INTO pasajeros (expediente_id, nombre, fecha_nacimiento, documento, es_titular) VALUES ($1,$2,$3,$4,$5)', [e.id, ...v]);
    });
    await audit(req.user, 'crear', 'pasajero', r.id, `${e.folio}: ${v[0]}`);
    res.status(201).json({ id: r.id });
  });
  app.put('/api/pasajeros/:pid', auth, async (req, res) => {
    const p = await db.get('SELECT * FROM pasajeros WHERE id = $1', [req.params.pid]);
    if (!p) return res.status(404).json({ error: 'Pasajero no encontrado' });
    const { error, v } = leerPas(req.body || {});
    if (error) return res.status(400).json({ error });
    await db.tx(async () => {
      if (v[3]) await db.run('UPDATE pasajeros SET es_titular = FALSE WHERE expediente_id = $1', [p.expediente_id]);
      await db.run('UPDATE pasajeros SET nombre=$1, fecha_nacimiento=$2, documento=$3, es_titular=$4 WHERE id=$5', [...v, p.id]);
    });
    await audit(req.user, 'modificar', 'pasajero', p.id, v[0]);
    res.json({ ok: true });
  });
  app.delete('/api/pasajeros/:pid', auth, async (req, res) => {
    const p = await db.get('SELECT * FROM pasajeros WHERE id = $1', [req.params.pid]);
    if (!p) return res.status(404).json({ error: 'Pasajero no encontrado' });
    await db.run('DELETE FROM pasajeros WHERE id = $1', [p.id]);
    await audit(req.user, 'eliminar', 'pasajero', p.id, p.nombre);
    res.json({ ok: true });
  });

  // ----- Time limits -----
  // Lista general (pantalla "Time limits"): pendientes primero, por fecha.
  app.get('/api/limites', auth, async (req, res) => {
    const { estado = 'pendiente', tipo } = req.query;
    const w = [], p = [];
    if (estado !== 'todos') { p.push(estado); w.push(`l.estado = $${p.length}`); }
    if (tipo) { p.push(tipo); w.push(`l.tipo = $${p.length}`); }
    const filas = await db.all(
      `SELECT l.*, e.folio, e.destino, e.moneda, c.nombre cliente, s.descripcion servicio, COALESCE(NULLIF(s.proveedor_nombre, ''), pr.nombre) proveedor
       FROM limites l JOIN expedientes e ON e.id = l.expediente_id JOIN clientes c ON c.id = e.cliente_id
       LEFT JOIN servicios s ON s.id = l.servicio_id LEFT JOIN proveedores pr ON pr.id = s.proveedor_id
       WHERE e.estado != 'cancelado' ${w.length ? 'AND ' + w.join(' AND ') : ''}
       ORDER BY l.fecha_limite, l.id LIMIT 500`, p);
    res.json(filas.map(l => ({ ...l, urgencia: urgencia(l.fecha_limite, l.estado) })));
  });

  // Lo que falta pagar al proveedor de un servicio: su costo (precio - comisión) menos los anticipos o liquidaciones ya programados.
  const montoProveedor = async (servicioId, expedienteId, excluirId) => {
    const s = await db.get('SELECT costo FROM servicios WHERE id = $1 AND expediente_id = $2', [servicioId, expedienteId]);
    if (!s) return null;
    const otros = await db.get(
      `SELECT COALESCE(SUM(monto),0) t FROM limites WHERE servicio_id = $1 AND tipo IN ('anticipo_proveedor','liquidacion_proveedor') AND estado != 'cancelado' AND id != $2`, [servicioId, excluirId || 0]);
    return Math.max(0, r2(s.costo - otros.t));
  };
  const leerLimite = async (b, expedienteId, excluirId) => {
    if (!TIPOS_LIMITE.includes(b.tipo)) return { error: 'Tipo de time limit no válido' };
    if (!esFecha(b.fecha_limite)) return { error: 'Captura una fecha límite válida' };
    let monto = Number(b.monto);
    if (b.tipo !== 'cobro_cliente' && (b.monto === undefined || b.monto === null || b.monto === '')) {
      if (!b.servicio_id) return { error: 'Elige el servicio para calcular el monto, o captura el monto' };
      monto = await montoProveedor(Number(b.servicio_id), expedienteId, excluirId);
      if (monto === null) return { error: 'El servicio no pertenece a este expediente' };
    }
    if (!(monto >= 0)) return { error: 'Monto no válido' };
    return { v: [b.tipo, b.fecha_limite, r2(monto), b.servicio_id ? Number(b.servicio_id) : null] };
  };

  app.post('/api/expedientes/:id/limites', auth, async (req, res) => {
    const e = await cargar(req, res); if (!e) return;
    const { error, v } = await leerLimite(req.body || {}, e.id);
    if (error) return res.status(400).json({ error });
    const r = await db.run('INSERT INTO limites (expediente_id, tipo, fecha_limite, monto, servicio_id) VALUES ($1,$2,$3,$4,$5)', [e.id, ...v]);
    if (v[0] === 'cobro_cliente') await conciliarCobros(e.id);
    await audit(req.user, 'crear', 'limite', r.id, `${e.folio}: ${v[0]} ${v[1]} $${v[2]}`);
    res.status(201).json({ id: r.id });
  });

  // Calendario de cobros al cliente: reparte el saldo en N parcialidades, cada `intervalo` días desde `primera`.
  app.post('/api/expedientes/:id/calendario-cobros', auth, async (req, res) => {
    const e = await cargar(req, res); if (!e) return;
    const b = req.body || {};
    const n = Math.min(Math.max(entero(b.parcialidades, 0), 1), 24), intervalo = Math.max(entero(b.intervalo_dias, 30), 1);
    if (!esFecha(b.primera)) return res.status(400).json({ error: 'Captura la fecha de la primera parcialidad' });
    const r = await resumen(e.id);
    if (r.saldo <= 0.005) return res.status(400).json({ error: 'No hay saldo por cobrar' });
    const cuota = Math.floor((r.saldo / n) * 100) / 100;
    await db.tx(async () => {
      await db.run(`DELETE FROM limites WHERE expediente_id = $1 AND tipo = 'cobro_cliente' AND estado = 'pendiente'`, [e.id]);
      let restante = r.saldo;
      for (let i = 0; i < n; i++) {
        const monto = i === n - 1 ? r2(restante) : cuota; // la última absorbe los centavos
        restante = r2(restante - monto);
        await db.run(`INSERT INTO limites (expediente_id, tipo, fecha_limite, monto) VALUES ($1,'cobro_cliente',$2,$3)`, [e.id, sumarDias(b.primera, i * intervalo), monto]);
      }
      await audit(req.user, 'crear', 'limite', e.id, `${e.folio}: calendario de ${n} cobros por $${r.saldo}`);
    });
    res.status(201).json({ ok: true });
  });

  app.put('/api/limites/:lid', auth, async (req, res) => {
    const l = await db.get('SELECT * FROM limites WHERE id = $1', [req.params.lid]);
    if (!l) return res.status(404).json({ error: 'Time limit no encontrado' });
    const { error, v } = await leerLimite({ ...l, ...(req.body || {}), monto: req.body && req.body.monto !== undefined ? req.body.monto : l.monto, fecha_limite: (req.body && req.body.fecha_limite) || l.fecha_limite }, l.expediente_id, l.id);
    if (error) return res.status(400).json({ error });
    await db.run('UPDATE limites SET tipo=$1, fecha_limite=$2, monto=$3, servicio_id=$4 WHERE id=$5', [...v, l.id]);
    if (l.tipo === 'cobro_cliente' || v[0] === 'cobro_cliente') await conciliarCobros(l.expediente_id);
    await audit(req.user, 'modificar', 'limite', l.id, `${v[0]} ${v[1]} $${v[2]}`);
    res.json({ ok: true });
  });

  // Marcar un pago a proveedor como hecho (o reabrirlo). Los cobros al cliente se concilian solos con los pagos.
  app.post('/api/limites/:lid/pagar', auth, async (req, res) => {
    const l = await db.get('SELECT * FROM limites WHERE id = $1', [req.params.lid]);
    if (!l) return res.status(404).json({ error: 'Time limit no encontrado' });
    if (l.tipo === 'cobro_cliente') return res.status(400).json({ error: 'Los cobros al cliente se marcan solos al registrar sus pagos' });
    const reabrir = !!(req.body && req.body.reabrir);
    if (reabrir) await db.run(`UPDATE limites SET estado='pendiente', pagado_en=NULL, pagado_por=NULL, referencia_pago=NULL WHERE id=$1`, [l.id]);
    else await db.run(`UPDATE limites SET estado='pagado', pagado_en=now(), pagado_por=$1, referencia_pago=$2 WHERE id=$3`, [req.user.id, txt(req.body && req.body.referencia), l.id]);
    await audit(req.user, 'modificar', 'limite', l.id, reabrir ? 'Reabierto' : `Pagado a proveedor $${l.monto}`);
    res.json({ ok: true });
  });

  app.delete('/api/limites/:lid', auth, async (req, res) => {
    const l = await db.get('SELECT * FROM limites WHERE id = $1', [req.params.lid]);
    if (!l) return res.status(404).json({ error: 'Time limit no encontrado' });
    await db.run('DELETE FROM limites WHERE id = $1', [l.id]);
    await audit(req.user, 'eliminar', 'limite', l.id, `${l.tipo} ${l.fecha_limite}`);
    res.json({ ok: true });
  });
}

module.exports = { mount, urgencia };
