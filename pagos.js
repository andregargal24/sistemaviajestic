// Pagos, recibos PDF y anulación. El saldo nunca se guarda: siempre sale del libro de pagos.
const { db, audit, hoy } = require('./db');
const { txt, r2, esFecha } = require('./util');
const { resumen, recalcularEstado, conciliarCobros } = require('./finanzas');
const { reciboPDF } = require('./pdf');
const { guardarArchivo, leerArchivo, leerAdjunto } = require('./archivos');

const METODOS = ['transferencia', 'efectivo', 'tarjeta', 'deposito', 'cheque'];

// El tipo se deduce solo: cubre todo el saldo -> liquidación; primer pago parcial -> anticipo; los demás -> abono.
const inferirTipo = (monto, saldo, hayPagos) => monto >= saldo - 0.005 ? 'liquidacion' : (hayPagos ? 'abono' : 'anticipo');

async function nuevoRecibo() {
  await db.exec('SELECT pg_advisory_xact_lock(7420004)');
  const base = `REC-${hoy().slice(0, 4)}-`;
  let n = (await db.get('SELECT COUNT(*)::int c FROM pagos WHERE recibo LIKE $1', [base + '%'])).c + 1;
  while (await db.get('SELECT 1 FROM pagos WHERE recibo = $1', [base + String(n).padStart(4, '0')])) n++;
  return base + String(n).padStart(4, '0');
}

// Registra un pago validando todo. Lanza { status, error } si algo no cuadra. Lo usan el panel y la validación de comprobantes.
async function registrarPago(user, expedienteId, b) {
  const falla = (error) => { throw Object.assign(new Error(error), { status: 400, publico: true }); };
  const monto = r2(Number(b.monto));
  if (!Number.isFinite(monto) || monto <= 0) falla('Captura un importe válido');
  if (!METODOS.includes(b.metodo)) falla('Elige el método de pago');
  if (b.metodo !== 'efectivo' && !txt(b.referencia)) falla('Captura la referencia, folio o número de operación');
  const adjunto = b.comprobante && b.comprobante.datos ? leerAdjunto(b.comprobante) : null; // foto o PDF de la transferencia / recibo
  const fecha = b.fecha || hoy();
  if (!esFecha(fecha)) falla('Fecha no válida');
  if (fecha > hoy()) falla('La fecha del pago no puede ser futura');

  return db.tx(async () => {
    const e = await db.get('SELECT * FROM expedientes WHERE id = $1 FOR UPDATE', [expedienteId]); // evita pagos simultáneos
    if (!e) falla('Expediente no encontrado');
    if (e.estado === 'cancelado') falla('El expediente está cancelado');
    const r = await resumen(e.id);
    if (r.neto <= 0) falla('Primero agrega servicios al expediente (el total es $0)');
    if (r.saldo <= 0.005) falla('El expediente ya está liquidado');
    if (monto > r.saldo + 0.005) falla(`El pago excede el saldo pendiente (${r.saldo.toFixed(2)})`);
    const tipo = inferirTipo(monto, r.saldo, r.pagos > 0);
    const recibo = await nuevoRecibo();
    const archivoId = adjunto ? await guardarArchivo(`comprobante-${recibo}.${adjunto.ext}`, adjunto.mime, adjunto.buf) : null;
    const ins = await db.run(
      `INSERT INTO pagos (expediente_id, recibo, tipo, monto, metodo, referencia, fecha, registrado_por, archivo_id) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
      [e.id, recibo, tipo, monto, b.metodo, txt(b.referencia), fecha, user ? user.id : null, archivoId]);
    await recalcularEstado(user, e.id);
    await conciliarCobros(e.id);
    await audit(user, 'pago', 'expediente', e.id, `${e.folio}: ${tipo} ${monto.toFixed(2)} ${e.moneda} (${b.metodo}) · ${recibo}`);
    return { id: ins.id, recibo, tipo };
  });
}

function mount(app, { auth, soloAdmin }) {
  app.post('/api/expedientes/:id/pagos', auth, async (req, res) => {
    try {
      const p = await registrarPago(req.user, Number(req.params.id), req.body || {});
      res.status(201).json({ ...p, resumen: await resumen(Number(req.params.id)) });
    } catch (e) {
      if (e.publico) return res.status(e.status).json({ error: e.message });
      throw e;
    }
  });

  app.post('/api/pagos/:id/anular', auth, soloAdmin, async (req, res) => {
    const p = await db.get('SELECT * FROM pagos WHERE id = $1', [req.params.id]);
    if (!p) return res.status(404).json({ error: 'Pago no encontrado' });
    if (p.anulado) return res.status(400).json({ error: 'El pago ya está anulado' });
    const motivo = txt(req.body && req.body.motivo);
    if (!motivo) return res.status(400).json({ error: 'Escribe el motivo de la anulación' });
    await db.tx(async () => {
      await db.run('UPDATE pagos SET anulado = TRUE, motivo_anulacion = $1, anulado_por = $2 WHERE id = $3', [motivo, req.user.id, p.id]);
      await recalcularEstado(req.user, p.expediente_id);
      await conciliarCobros(p.expediente_id);
      await audit(req.user, 'anular', 'expediente', p.expediente_id, `Recibo ${p.recibo} anulado: ${motivo}`);
    });
    res.json({ resumen: await resumen(p.expediente_id) });
  });

  // Lista general de pagos (tesorería)
  app.get('/api/pagos', auth, async (req, res) => {
    const { desde, hasta, metodo, q } = req.query;
    const w = [], p = [];
    const add = (c, v) => { p.push(v); w.push(c.replace(/\?/g, '$' + p.length)); };
    if (desde) add('pg.fecha >= ?', desde);
    if (hasta) add('pg.fecha <= ?', hasta);
    if (metodo) add('pg.metodo = ?', metodo);
    if (q) add('(e.folio ILIKE ? OR c.nombre ILIKE ? OR pg.recibo ILIKE ? OR pg.referencia ILIKE ?)', `%${q}%`);
    const filas = await db.all(
      `SELECT pg.id, pg.recibo, pg.tipo, pg.monto, pg.metodo, pg.referencia, pg.fecha, pg.anulado, (pg.archivo_id IS NOT NULL) tiene_comprobante, e.id expediente_id, e.folio, e.moneda, c.nombre cliente, u.nombre registro
       FROM pagos pg JOIN expedientes e ON e.id = pg.expediente_id JOIN clientes c ON c.id = e.cliente_id LEFT JOIN usuarios u ON u.id = pg.registrado_por
       ${w.length ? 'WHERE ' + w.join(' AND ') : ''} ORDER BY pg.id DESC LIMIT 500`, p);
    res.json(filas);
  });

  // Comprobante del pago (foto o PDF de la transferencia, del efectivo entregado o del recibo): adjuntar, reemplazar y ver
  app.post('/api/pagos/:id/comprobante', auth, async (req, res) => {
    const p = await db.get('SELECT id, recibo, expediente_id FROM pagos WHERE id = $1', [req.params.id]);
    if (!p) return res.status(404).json({ error: 'Pago no encontrado' });
    try {
      const a = leerAdjunto(req.body || {});
      const id = await guardarArchivo(`comprobante-${p.recibo}.${a.ext}`, a.mime, a.buf);
      await db.run('UPDATE pagos SET archivo_id = $1 WHERE id = $2', [id, p.id]);
      await audit(req.user, 'modificar', 'expediente', p.expediente_id, `Comprobante adjunto al recibo ${p.recibo}`);
      res.json({ ok: true });
    } catch (e) {
      if (e.publico) return res.status(e.status).json({ error: e.message });
      throw e;
    }
  });
  app.get('/api/pagos/:id/comprobante', auth, async (req, res) => {
    const p = await db.get('SELECT archivo_id FROM pagos WHERE id = $1', [req.params.id]);
    const a = p && p.archivo_id && await leerArchivo(p.archivo_id);
    if (!a) return res.status(404).json({ error: 'Este pago no tiene comprobante adjunto' });
    res.set({ 'Content-Type': a.mime, 'Content-Disposition': `inline; filename="${a.nombre}"`, 'X-Content-Type-Options': 'nosniff' }).send(a.datos);
  });

  app.get('/api/pagos/:id/recibo', auth, async (req, res) => {
    const p = await db.get('SELECT id, recibo FROM pagos WHERE id = $1', [req.params.id]);
    if (!p) return res.status(404).json({ error: 'Pago no encontrado' });
    const buf = await reciboPDF(p.id);
    res.set({ 'Content-Type': 'application/pdf', 'Content-Disposition': `inline; filename="${p.recibo}.pdf"` }).send(buf);
  });
}

module.exports = { mount, registrarPago, METODOS };
