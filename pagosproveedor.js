// Pagos a operadores y proveedores (lo que Viajestic paga por el viaje), con comprobante de la transferencia, el efectivo o el recibo.
// Solo el administrador los ve: muestran el costo real de cada servicio.
const { db, audit, hoy } = require('./db');
const { txt, r2, esFecha } = require('./util');
const { guardarArchivo, leerArchivo, leerAdjunto } = require('./archivos');

const METODOS = ['transferencia', 'efectivo', 'tarjeta', 'deposito', 'cheque'];

function mount(app, { auth, soloAdmin }) {
  const publico = (res, e) => { if (e.publico) return res.status(e.status).json({ error: e.message }); throw e; };
  const falla = (error) => { throw Object.assign(new Error(error), { status: 400, publico: true }); };

  // Costo, pagado y por pagar de un expediente, y por servicio
  async function resumenProveedor(expedienteId) {
    const servicios = await db.all(
      `SELECT s.id, s.descripcion, s.tipo, s.costo,
              COALESCE((SELECT SUM(pp.monto) FROM pagos_proveedor pp WHERE pp.servicio_id = s.id AND NOT pp.anulado), 0) pagado
         FROM servicios s WHERE s.expediente_id = $1 ORDER BY s.fecha_inicio NULLS LAST, s.id`, [expedienteId]);
    servicios.forEach(s => { s.por_pagar = Math.max(0, r2(s.costo - s.pagado)); });
    const costo = r2(servicios.reduce((t, s) => t + s.costo, 0));
    const pagado = r2((await db.get('SELECT COALESCE(SUM(monto),0) t FROM pagos_proveedor WHERE expediente_id = $1 AND NOT anulado', [expedienteId])).t);
    return { costo, pagado, por_pagar: Math.max(0, r2(costo - pagado)), servicios };
  }

  app.get('/api/expedientes/:id/pagos-proveedor', auth, soloAdmin, async (req, res) => {
    const e = await db.get('SELECT id FROM expedientes WHERE id = $1', [req.params.id]);
    if (!e) return res.status(404).json({ error: 'Expediente no encontrado' });
    const pagos = await db.all(
      `SELECT pp.*, COALESCE(pr.nombre, pp.beneficiario) proveedor, pr.tipo proveedor_tipo, s.descripcion servicio, u.nombre registro
         FROM pagos_proveedor pp LEFT JOIN proveedores pr ON pr.id = pp.proveedor_id
         LEFT JOIN servicios s ON s.id = pp.servicio_id LEFT JOIN usuarios u ON u.id = pp.registrado_por
        WHERE pp.expediente_id = $1 ORDER BY pp.id`, [e.id]);
    res.json({ pagos, resumen: await resumenProveedor(e.id) });
  });

  app.post('/api/expedientes/:id/pagos-proveedor', auth, soloAdmin, async (req, res) => {
    const b = req.body || {};
    try {
      const monto = r2(Number(b.monto));
      if (!Number.isFinite(monto) || monto <= 0) falla('Captura un importe válido');
      if (!METODOS.includes(b.metodo)) falla('Elige el método de pago');
      if (b.metodo !== 'efectivo' && !txt(b.referencia)) falla('Captura la referencia, folio o número de operación');
      const fecha = b.fecha || hoy();
      if (!esFecha(fecha)) falla('Fecha no válida');
      if (fecha > hoy()) falla('La fecha del pago no puede ser futura');
      const adjunto = b.comprobante && b.comprobante.datos ? leerAdjunto(b.comprobante) : null;

      const out = await db.tx(async () => {
        const e = await db.get('SELECT * FROM expedientes WHERE id = $1 FOR UPDATE', [req.params.id]);
        if (!e) falla('Expediente no encontrado');
        let prov = null;
        if (b.proveedor_id) { prov = await db.get('SELECT nombre FROM proveedores WHERE id = $1', [b.proveedor_id]); if (!prov) falla('El operador o proveedor no existe'); }
        const benef = txt(b.beneficiario);
        if (!prov && !benef) falla('Elige o escribe a quién se paga');
        if (benef && benef.length > 120) falla('El nombre de quien recibe el pago es muy largo');
        let servicio = null, limite = null;
        if (b.servicio_id) {
          servicio = await db.get('SELECT * FROM servicios WHERE id = $1 AND expediente_id = $2', [b.servicio_id, e.id]);
          if (!servicio) falla('El servicio no pertenece a este expediente');
        }
        if (b.limite_id) {
          limite = await db.get(`SELECT * FROM limites WHERE id = $1 AND expediente_id = $2 AND tipo IN ('anticipo_proveedor','liquidacion_proveedor')`, [b.limite_id, e.id]);
          if (!limite) falla('El time limit no pertenece a este expediente');
        }
        // No se paga más de lo que cuesta (el costo ya descuenta la comisión)
        const r = await resumenProveedor(e.id);
        if (servicio) {
          const s = r.servicios.find(x => x.id === servicio.id);
          if (monto > s.por_pagar + 0.005) falla(`El pago excede lo que falta pagar de este servicio (${s.por_pagar.toFixed(2)})`);
        } else if (monto > r.por_pagar + 0.005) falla(`El pago excede lo que falta pagar del expediente (${r.por_pagar.toFixed(2)})`);

        const archivoId = adjunto ? await guardarArchivo(`pago-proveedor-${e.folio}-${Date.now()}.${adjunto.ext}`, adjunto.mime, adjunto.buf) : null;
        const ins = await db.run(
          `INSERT INTO pagos_proveedor (expediente_id, proveedor_id, beneficiario, servicio_id, limite_id, monto, metodo, referencia, fecha, nota, archivo_id, registrado_por)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,
          [e.id, prov ? Number(b.proveedor_id) : null, prov ? null : benef, servicio ? servicio.id : null, limite ? limite.id : null, monto, b.metodo, txt(b.referencia), fecha, txt(b.nota), archivoId, req.user.id]);
        if (limite && b.marcar_limite && limite.estado === 'pendiente')
          await db.run(`UPDATE limites SET estado='pagado', pagado_en=now(), pagado_por=$1, referencia_pago=$2 WHERE id=$3`, [req.user.id, txt(b.referencia), limite.id]);
        await audit(req.user, 'pago', 'expediente', e.id, `${e.folio}: pago a ${prov ? prov.nombre : benef} $${monto.toFixed(2)} (${b.metodo})`);
        return { id: ins.id };
      });
      res.status(201).json({ ...out, resumen: await resumenProveedor(Number(req.params.id)) });
    } catch (e) { publico(res, e); }
  });

  app.post('/api/pagos-proveedor/:id/anular', auth, soloAdmin, async (req, res) => {
    const p = await db.get('SELECT * FROM pagos_proveedor WHERE id = $1', [req.params.id]);
    if (!p) return res.status(404).json({ error: 'Pago no encontrado' });
    if (p.anulado) return res.status(400).json({ error: 'El pago ya está anulado' });
    const motivo = txt(req.body && req.body.motivo);
    if (!motivo) return res.status(400).json({ error: 'Escribe el motivo de la anulación' });
    await db.tx(async () => {
      await db.run('UPDATE pagos_proveedor SET anulado = TRUE, motivo_anulacion = $1, anulado_por = $2 WHERE id = $3', [motivo, req.user.id, p.id]);
      // si ese pago había cerrado un time limit y ya no queda otro pago vigente ligado a él, se vuelve a abrir
      if (p.limite_id && !(await db.get('SELECT 1 FROM pagos_proveedor WHERE limite_id = $1 AND NOT anulado', [p.limite_id])))
        await db.run(`UPDATE limites SET estado='pendiente', pagado_en=NULL, pagado_por=NULL, referencia_pago=NULL WHERE id = $1 AND estado = 'pagado'`, [p.limite_id]);
      await audit(req.user, 'anular', 'expediente', p.expediente_id, `Pago a proveedor #${p.id} anulado: ${motivo}`);
    });
    res.json({ resumen: await resumenProveedor(p.expediente_id) });
  });

  app.post('/api/pagos-proveedor/:id/comprobante', auth, soloAdmin, async (req, res) => {
    const p = await db.get('SELECT id, expediente_id FROM pagos_proveedor WHERE id = $1', [req.params.id]);
    if (!p) return res.status(404).json({ error: 'Pago no encontrado' });
    try {
      const a = leerAdjunto(req.body || {});
      const id = await guardarArchivo(`pago-proveedor-${p.id}-${Date.now()}.${a.ext}`, a.mime, a.buf);
      await db.run('UPDATE pagos_proveedor SET archivo_id = $1 WHERE id = $2', [id, p.id]);
      await audit(req.user, 'modificar', 'expediente', p.expediente_id, `Comprobante adjunto al pago a proveedor #${p.id}`);
      res.json({ ok: true });
    } catch (e) { publico(res, e); }
  });
  app.get('/api/pagos-proveedor/:id/comprobante', auth, soloAdmin, async (req, res) => {
    const p = await db.get('SELECT archivo_id FROM pagos_proveedor WHERE id = $1', [req.params.id]);
    const a = p && p.archivo_id && await leerArchivo(p.archivo_id);
    if (!a) return res.status(404).json({ error: 'Este pago no tiene comprobante adjunto' });
    res.set({ 'Content-Type': a.mime, 'Content-Disposition': `inline; filename="${a.nombre}"`, 'X-Content-Type-Options': 'nosniff' }).send(a.datos);
  });

  // Lista general (tesorería de proveedores)
  app.get('/api/pagos-proveedor', auth, soloAdmin, async (req, res) => {
    const { desde, hasta, proveedor_id, q } = req.query;
    const w = [], p = [];
    const add = (c, v) => { p.push(v); w.push(c.replace(/\?/g, '$' + p.length)); };
    if (desde) add('pp.fecha >= ?', desde);
    if (hasta) add('pp.fecha <= ?', hasta);
    if (proveedor_id) add('pp.proveedor_id = ?', Number(proveedor_id));
    if (q) add('(e.folio ILIKE ? OR c.nombre ILIKE ? OR pr.nombre ILIKE ? OR pp.beneficiario ILIKE ? OR pp.referencia ILIKE ?)', `%${q}%`);
    res.json(await db.all(
      `SELECT pp.id, pp.monto, pp.metodo, pp.referencia, pp.fecha, pp.anulado, (pp.archivo_id IS NOT NULL) tiene_comprobante,
              e.id expediente_id, e.folio, e.moneda, c.nombre cliente, COALESCE(pr.nombre, pp.beneficiario) proveedor, s.descripcion servicio
         FROM pagos_proveedor pp JOIN expedientes e ON e.id = pp.expediente_id JOIN clientes c ON c.id = e.cliente_id
         LEFT JOIN proveedores pr ON pr.id = pp.proveedor_id LEFT JOIN servicios s ON s.id = pp.servicio_id
         ${w.length ? 'WHERE ' + w.join(' AND ') : ''} ORDER BY pp.id DESC LIMIT 500`, p));
  });
}

module.exports = { mount };
