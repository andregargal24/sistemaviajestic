// Recordatorios de cobro (se mandan por WhatsApp con el enlace del cliente) y tablero principal.
const { db, audit, hoy, config } = require('./db');
const { resumen } = require('./finanzas');
const { urgencia } = require('./expedientes');
const { asegurarEnlace, baseUrl } = require('./enlaces');
const { dinero, fechaCorta, sumarDias, telWhatsApp } = require('./util');

const primerNombre = (n) => String(n || '').trim().split(/\s+/)[0] || '';

function textoRecordatorio({ nombre, destino, monto, moneda, fecha, nivel, url }) {
  const cuando = nivel === 'vencido' ? `venció el ${fechaCorta(fecha)}` : nivel === 'hoy' ? 'vence hoy' : `vence el ${fechaCorta(fecha)}`;
  return `Hola ${primerNombre(nombre)}, te recordamos que el pago de ${dinero(monto, moneda)} de tu viaje a ${destino} ${cuando}. ` +
    `Aquí puedes ver tu saldo, tus recibos y tu contrato: ${url}  Si ya pagaste, ignora este mensaje. ¡Gracias!`;
}

function mount(app, { auth, soloAdmin }) {
  // Cobros al cliente que vencen pronto o ya vencieron (con saldo real pendiente)
  app.get('/api/recordatorios', auth, async (req, res) => {
    const cfg = await config();
    const aviso = Math.max(0, parseInt(cfg.dias_aviso_cobro, 10) || 3);
    const filas = await db.all(
      `SELECT l.id, l.fecha_limite, l.monto, l.ultimo_recordatorio, e.id expediente_id, e.folio, e.destino, e.moneda, c.nombre cliente, c.telefono
       FROM limites l JOIN expedientes e ON e.id = l.expediente_id JOIN clientes c ON c.id = e.cliente_id
       WHERE l.tipo = 'cobro_cliente' AND l.estado = 'pendiente' AND e.estado != 'cancelado' AND l.fecha_limite <= $1
       ORDER BY l.fecha_limite, l.id`, [sumarDias(hoy(), aviso)]);
    const out = [];
    for (const f of filas) {
      const r = await resumen(f.expediente_id);
      if (r.saldo <= 0.005) continue;
      const u = urgencia(f.fecha_limite, 'pendiente');
      const recordadoHoy = f.ultimo_recordatorio && new Date(f.ultimo_recordatorio).toLocaleDateString('sv-SE', { timeZone: process.env.TZ_NEGOCIO || 'America/Mexico_City' }) === hoy();
      out.push({ ...f, saldo: r.saldo, urgencia: u, recordado_hoy: !!recordadoHoy, tiene_telefono: !!telWhatsApp(f.telefono) });
    }
    res.json({ dias_aviso: aviso, recordatorios: out });
  });

  // Prepara el mensaje (crea/recupera el enlace del cliente) y lo marca como recordado.
  app.post('/api/recordatorios/:id/preparar', auth, async (req, res) => {
    const f = await db.get(
      `SELECT l.*, e.destino, e.moneda, e.estado exp_estado, c.nombre cliente, c.telefono FROM limites l
       JOIN expedientes e ON e.id = l.expediente_id JOIN clientes c ON c.id = e.cliente_id WHERE l.id = $1 AND l.tipo = 'cobro_cliente'`, [req.params.id]);
    if (!f) return res.status(404).json({ error: 'Recordatorio no encontrado' });
    if (f.exp_estado === 'cancelado') return res.status(400).json({ error: 'El expediente está cancelado' });
    const enlace = await asegurarEnlace(req.user, f.expediente_id);
    const url = `${baseUrl(req)}/r/${enlace.token}`;
    const u = urgencia(f.fecha_limite, 'pendiente') || { nivel: 'ok' };
    const texto = textoRecordatorio({ nombre: f.cliente, destino: f.destino, monto: f.monto, moneda: f.moneda, fecha: f.fecha_limite, nivel: u.nivel, url });
    await db.run('UPDATE limites SET ultimo_recordatorio = now() WHERE id = $1', [f.id]);
    await audit(req.user, 'modificar', 'limite', f.id, `Recordatorio de cobro preparado para ${f.cliente}`);
    const tel = telWhatsApp(f.telefono);
    res.json({ url, texto, wa_url: `https://wa.me/${tel || ''}?text=${encodeURIComponent(texto)}`, tiene_telefono: !!tel });
  });

  // ----- Tablero -----
  app.get('/api/dashboard', auth, async (req, res) => {
    const admin = req.user.rol === 'admin';
    const d = hoy(), mes = d.slice(0, 7);
    const porEstado = Object.fromEntries((await db.all('SELECT estado, COUNT(*)::int n FROM expedientes GROUP BY estado')).map(r => [r.estado, r.n]));
    const porCobrar = await db.all(
      `SELECT e.moneda, COALESCE(SUM(GREATEST(0, (e.total - e.descuento) - COALESCE((SELECT SUM(monto) FROM pagos pg WHERE pg.expediente_id = e.id AND NOT pg.anulado),0))),0) t
       FROM expedientes e WHERE e.estado IN ('confirmado','parcial') GROUP BY e.moneda`);
    const cobradoMes = await db.all(
      `SELECT e.moneda, COALESCE(SUM(pg.monto),0) t FROM pagos pg JOIN expedientes e ON e.id = pg.expediente_id
       WHERE NOT pg.anulado AND to_char(pg.fecha,'YYYY-MM') = $1 GROUP BY e.moneda`, [mes]);
    const lim = await db.all(
      `SELECT l.fecha_limite FROM limites l JOIN expedientes e ON e.id = l.expediente_id WHERE l.estado = 'pendiente' AND e.estado != 'cancelado'`);
    const niv = { vencido: 0, hoy: 0, urgente: 0 };
    for (const l of lim) { const u = urgencia(l.fecha_limite, 'pendiente'); if (niv[u.nivel] !== undefined) niv[u.nivel]++; }
    const salidas = await db.all(
      `SELECT e.id, e.folio, e.destino, e.fecha_salida, e.estado, c.nombre cliente
       FROM expedientes e JOIN clientes c ON c.id = e.cliente_id
       WHERE e.estado IN ('confirmado','parcial','liquidado') AND e.fecha_salida >= $1 AND e.fecha_salida <= $2 ORDER BY e.fecha_salida LIMIT 8`, [d, sumarDias(d, 30)]);
    const out = {
      fecha: d, por_estado: porEstado, por_cobrar: porCobrar, cobrado_mes: cobradoMes, time_limits: niv, salidas,
      comprobantes_pendientes: (await db.get(`SELECT COUNT(*)::int c FROM comprobantes WHERE estado = 'pendiente'`)).c,
    };
    if (admin) {
      out.ganancia_mes = await db.all(
        `SELECT e.moneda, COALESCE(SUM(s.precio - s.costo - s.gasto),0) - COALESCE((SELECT SUM(x.descuento) FROM expedientes x WHERE x.id = ANY(ARRAY_AGG(DISTINCT e.id))),0) t
         FROM expedientes e JOIN servicios s ON s.expediente_id = e.id
         WHERE e.estado IN ('confirmado','parcial','liquidado') AND to_char(e.fecha_salida,'YYYY-MM') = $1 GROUP BY e.moneda`, [mes]);
      out.actividad = await db.all('SELECT * FROM auditoria ORDER BY id DESC LIMIT 10');
    }
    res.json(out);
  });
}
module.exports = { mount };
