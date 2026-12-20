// Cálculos financieros de un expediente (la fuente de verdad es el libro de pagos).
//   TOTAL NETO = suma de servicios - descuento (cupón)
//   PAGADO     = pagos no anulados
//   SALDO      = neto - pagado
const { db, audit } = require('./db');
const { r2 } = require('./util');

async function resumen(expedienteId) {
  const e = await db.get('SELECT total, descuento, moneda FROM expedientes WHERE id = $1', [expedienteId]);
  if (!e) return null;
  const p = await db.get('SELECT COALESCE(SUM(monto),0) t, COUNT(*)::int n FROM pagos WHERE expediente_id = $1 AND NOT anulado', [expedienteId]);
  const neto = r2(e.total - e.descuento);
  const pagado = r2(p.t);
  const saldo = r2(neto - pagado);
  return { moneda: e.moneda, total: r2(e.total), descuento: r2(e.descuento), neto, pagado, saldo, pagos: p.n,
    pct: neto > 0 ? Math.min(100, Math.round((pagado / neto) * 1000) / 10) : 0 };
}

// El total del expediente es la suma del precio de sus servicios. Si tiene cupón, se recalcula el descuento.
async function sincronizarTotal(id) {
  const t = (await db.get('SELECT COALESCE(SUM(precio),0) t FROM servicios WHERE expediente_id = $1', [id])).t;
  const e = await db.get('SELECT cupon_id FROM expedientes WHERE id = $1', [id]);
  let descuento = 0;
  if (e.cupon_id) {
    const c = await db.get('SELECT tipo, valor FROM cupones WHERE id = $1', [e.cupon_id]);
    if (c) descuento = descuentoDe(c, t);
  }
  await db.run('UPDATE expedientes SET total = $1, descuento = $2, actualizado_en = now() WHERE id = $3', [t, descuento, id]);
}

function descuentoDe(c, total) {
  const d = c.tipo === 'porcentaje' ? total * (c.valor / 100) : c.valor;
  return r2(Math.min(Math.max(d, 0), total));
}

// Después de cada movimiento: el estado se deduce solo (cotizado y cancelado los decide una persona).
async function recalcularEstado(user, id) {
  const e = await db.get('SELECT folio, estado FROM expedientes WHERE id = $1', [id]);
  if (!e || e.estado === 'cancelado') return e && e.estado;
  const r = await resumen(id);
  let nuevo = e.estado;
  if (r.neto > 0 && r.pagado >= r.neto - 0.005) nuevo = 'liquidado';
  else if (r.pagado > 0) nuevo = 'parcial';
  else if (e.estado === 'parcial' || e.estado === 'liquidado') nuevo = 'confirmado';
  if (nuevo !== e.estado) {
    await db.run('UPDATE expedientes SET estado = $1, actualizado_en = now() WHERE id = $2', [nuevo, id]);
    await audit(user, 'modificar', 'expediente', id, `${e.folio}: estado ${e.estado} → ${nuevo} (automático)`);
  }
  return nuevo;
}

// Marca como pagados los cobros al cliente que ya cubre lo pagado (en orden de fecha) y reabre los que no.
async function conciliarCobros(id) {
  const pagado = (await resumen(id)).pagado;
  const filas = await db.all(`SELECT id, monto, estado FROM limites WHERE expediente_id = $1 AND tipo = 'cobro_cliente' AND estado != 'cancelado' ORDER BY fecha_limite, id`, [id]);
  let acum = 0;
  for (const f of filas) {
    acum += f.monto;
    const cubierto = pagado >= acum - 0.005;
    if (cubierto && f.estado !== 'pagado') await db.run(`UPDATE limites SET estado = 'pagado', pagado_en = now() WHERE id = $1`, [f.id]);
    if (!cubierto && f.estado === 'pagado') await db.run(`UPDATE limites SET estado = 'pendiente', pagado_en = NULL WHERE id = $1`, [f.id]);
  }
}

module.exports = { resumen, sincronizarTotal, recalcularEstado, conciliarCobros, descuentoDe };
