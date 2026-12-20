// Magic links: el cliente abre /r/<token> y ve SU expediente sin usuario ni contraseña.
//  - El token es aleatorio (32 bytes). En la base se guarda su hash (para buscarlo) y una copia cifrada
//    (para que el agente pueda reenviar el mismo enlace). Expira y se puede revocar.
//  - El portal solo muestra lo necesario: nunca costos, ganancia ni proveedores, y los documentos de
//    identidad aparecen enmascarados.
//  - El cliente puede: ver saldo y calendario, bajar recibos/contrato/voucher, capturar datos de pasajeros,
//    subir comprobantes de pago (quedan "por validar") y aceptar el contrato.
const crypto = require('crypto');
const { db, audit, hoy, config, SISTEMA, TZ } = require('./db');
const { txt, r2, esFecha, sumarDias, telWhatsApp } = require('./util');
const { resumen } = require('./finanzas');
const { registrarPago, METODOS } = require('./pagos');
const { guardarArchivo, leerArchivo } = require('./archivos');

const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');
let _app;
const clave = () => crypto.createHash('sha256').update(String(_app.locals.secret) + ':enlaces').digest();
function cifrar(txtPlano) {
  const iv = crypto.randomBytes(12), c = crypto.createCipheriv('aes-256-gcm', clave(), iv);
  const ct = Buffer.concat([c.update(txtPlano, 'utf8'), c.final()]);
  return Buffer.concat([iv, c.getAuthTag(), ct]).toString('base64url');
}
function descifrar(b64) {
  const b = Buffer.from(b64, 'base64url');
  const d = crypto.createDecipheriv('aes-256-gcm', clave(), b.subarray(0, 12));
  d.setAuthTag(b.subarray(12, 28));
  return Buffer.concat([d.update(b.subarray(28)), d.final()]).toString('utf8');
}

const baseUrl = (req) => (process.env.PUBLIC_URL || `${req.protocol}://${req.get('host')}`).replace(/\/+$/, '');
const primerNombre = (n) => String(n || '').trim().split(/\s+/)[0] || '';

// Devuelve el enlace vigente del expediente (o crea uno). Con renovar=true revoca los anteriores y crea uno nuevo.
async function asegurarEnlace(user, expedienteId, { renovar = false } = {}) {
  if (!renovar) {
    const vivo = await db.get('SELECT * FROM enlaces WHERE expediente_id = $1 AND NOT revocado AND expira_en > now() ORDER BY id DESC LIMIT 1', [expedienteId]);
    if (vivo) { try { return { id: vivo.id, token: descifrar(vivo.token_cifrado), expira_en: vivo.expira_en, nuevo: false }; } catch { /* secreto cambiado: se crea uno nuevo */ } }
  }
  const e = await db.get('SELECT folio, fecha_regreso FROM expedientes WHERE id = $1', [expedienteId]);
  const cfg = await config();
  const vigencia = Math.max(1, parseInt(cfg.dias_vigencia_enlace, 10) || 30);
  let expira = sumarDias(e.fecha_regreso, vigencia);
  if (expira < sumarDias(hoy(), 7)) expira = sumarDias(hoy(), 7); // viaje pasado: al menos una semana
  const token = crypto.randomBytes(32).toString('base64url');
  return db.tx(async () => {
    await db.run('UPDATE enlaces SET revocado = TRUE WHERE expediente_id = $1 AND NOT revocado', [expedienteId]);
    const r = await db.run('INSERT INTO enlaces (expediente_id, token_hash, token_cifrado, expira_en, creado_por) VALUES ($1,$2,$3,$4,$5)',
      [expedienteId, sha(token), cifrar(token), `${expira} 23:59:59 ${TZ}`, user ? user.id : null]);
    await audit(user, 'crear', 'enlace', r.id, `${e.folio}: enlace para el cliente (vence ${expira})`);
    return { id: r.id, token, expira_en: `${expira} 23:59:59 ${TZ}`, nuevo: true };
  });
}

function mensajeEnlace(nombre, destino, url) {
  return `Hola ${primerNombre(nombre)}, aquí puedes consultar el estado de tu viaje a ${destino}, tus pagos, recibos y contrato, y subir tu comprobante de pago: ${url}`;
}

// Firma de archivos permitidos para comprobantes (no se confía en el tipo que declara el navegador)
function tipoReal(buf) {
  if (buf.length < 12) return null;
  if (buf.subarray(0, 4).toString('latin1') === '%PDF') return 'application/pdf';
  if (buf[0] === 0xff && buf[1] === 0xd8) return 'image/jpeg';
  if (buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png';
  if (buf.subarray(0, 4).toString('latin1') === 'RIFF' && buf.subarray(8, 12).toString('latin1') === 'WEBP') return 'image/webp';
  return null;
}
const EXT = { 'application/pdf': 'pdf', 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' };

function mount(app, { auth }) {
  _app = app;

  // ================== Lado del personal ==================
  app.post('/api/expedientes/:id/enlace', auth, async (req, res) => {
    const e = await db.get('SELECT id, folio, destino, estado, cliente_id FROM expedientes WHERE id = $1', [req.params.id]);
    if (!e) return res.status(404).json({ error: 'Expediente no encontrado' });
    if (e.estado === 'cancelado') return res.status(400).json({ error: 'El expediente está cancelado' });
    const l = await asegurarEnlace(req.user, e.id, { renovar: !!(req.body && req.body.renovar) });
    const c = await db.get('SELECT nombre, telefono FROM clientes WHERE id = $1', [e.cliente_id]);
    const url = `${baseUrl(req)}/r/${l.token}`;
    const texto = mensajeEnlace(c.nombre, e.destino, url);
    const tel = telWhatsApp(c.telefono);
    res.status(l.nuevo ? 201 : 200).json({ id: l.id, url, expira_en: l.expira_en, texto, wa_url: `https://wa.me/${tel || ''}?text=${encodeURIComponent(texto)}`, tiene_telefono: !!tel });
  });

  app.post('/api/expedientes/:id/enlace/revocar', auth, async (req, res) => {
    const r = await db.run('UPDATE enlaces SET revocado = TRUE WHERE expediente_id = $1 AND NOT revocado', [req.params.id]);
    await audit(req.user, 'modificar', 'enlace', Number(req.params.id), 'Enlace del cliente revocado');
    res.json({ revocados: r.changes });
  });

  app.get('/api/comprobantes', auth, async (req, res) => {
    const estado = req.query.estado || 'pendiente';
    res.json(await db.all(
      `SELECT k.id, k.estado, k.monto_declarado, k.referencia, k.nota, k.creado_en, k.expediente_id, e.folio, e.destino, e.moneda, c.nombre cliente,
              (e.total - e.descuento) neto, COALESCE((SELECT SUM(monto) FROM pagos pg WHERE pg.expediente_id = e.id AND NOT pg.anulado),0) pagado
       FROM comprobantes k JOIN expedientes e ON e.id = k.expediente_id JOIN clientes c ON c.id = e.cliente_id
       ${estado === 'todos' ? '' : 'WHERE k.estado = $1'} ORDER BY k.id DESC LIMIT 300`, estado === 'todos' ? [] : [estado]));
  });

  app.get('/api/comprobantes/:id/archivo', auth, async (req, res) => {
    const k = await db.get('SELECT archivo_id FROM comprobantes WHERE id = $1', [req.params.id]);
    const a = k && await leerArchivo(k.archivo_id);
    if (!a) return res.status(404).json({ error: 'Archivo no encontrado' });
    res.set({ 'Content-Type': a.mime, 'Content-Disposition': `inline; filename="${a.nombre}"`, 'X-Content-Type-Options': 'nosniff' }).send(a.datos);
  });

  // Validar = el agente confirma que el dinero llegó: se registra el pago (con recibo) y se liga al comprobante.
  app.post('/api/comprobantes/:id/validar', auth, async (req, res) => {
    const k = await db.get('SELECT * FROM comprobantes WHERE id = $1', [req.params.id]);
    if (!k) return res.status(404).json({ error: 'Comprobante no encontrado' });
    if (k.estado !== 'pendiente') return res.status(400).json({ error: 'Este comprobante ya fue revisado' });
    try {
      const out = await db.tx(async () => {
        const p = await registrarPago(req.user, k.expediente_id, { ...req.body, referencia: (req.body || {}).referencia || k.referencia });
        await db.run(`UPDATE comprobantes SET estado='validado', pago_id=$1, revisado_por=$2, revisado_en=now() WHERE id=$3`, [p.id, req.user.id, k.id]);
        return p;
      });
      res.json({ ok: true, ...out });
    } catch (e) {
      if (e.publico) return res.status(e.status).json({ error: e.message });
      throw e;
    }
  });

  app.post('/api/comprobantes/:id/rechazar', auth, async (req, res) => {
    const k = await db.get('SELECT * FROM comprobantes WHERE id = $1', [req.params.id]);
    if (!k) return res.status(404).json({ error: 'Comprobante no encontrado' });
    if (k.estado !== 'pendiente') return res.status(400).json({ error: 'Este comprobante ya fue revisado' });
    const nota = txt(req.body && req.body.nota);
    if (!nota) return res.status(400).json({ error: 'Escribe el motivo para que el cliente lo vea' });
    await db.run(`UPDATE comprobantes SET estado='rechazado', nota=$1, revisado_por=$2, revisado_en=now() WHERE id=$3`, [nota, req.user.id, k.id]);
    await audit(req.user, 'modificar', 'expediente', k.expediente_id, `Comprobante #${k.id} rechazado: ${nota}`);
    res.json({ ok: true });
  });

  // ================== Lado del cliente (público, sin sesión) ==================
  const ventana = new Map(); // limitador por IP: peticiones y tokens inválidos
  const limitar = (req, res, next) => {
    const ip = req.ip, ahora = Date.now();
    const v = ventana.get(ip) && ahora - ventana.get(ip).t < 10 * 60 * 1000 ? ventana.get(ip) : { t: ahora, n: 0, malos: 0 };
    v.n++; ventana.set(ip, v);
    if (v.malos >= 15 || v.n > 400) return res.status(429).json({ error: 'Demasiados intentos. Intenta más tarde.' });
    res.set({ 'Cache-Control': 'no-store', 'X-Robots-Tag': 'noindex, nofollow', 'Referrer-Policy': 'no-referrer' });
    next();
  };
  setInterval(() => { const lim = Date.now() - 10 * 60 * 1000; for (const [k, v] of ventana) if (v.t < lim) ventana.delete(k); }, 5 * 60 * 1000).unref();

  async function portal(req, res, next) {
    const t = String(req.params.token || '');
    const l = t.length >= 32 && t.length <= 64 ? await db.get('SELECT * FROM enlaces WHERE token_hash = $1 AND NOT revocado AND expira_en > now()', [sha(t)]) : null;
    if (!l) { const v = ventana.get(req.ip); if (v) v.malos++; return res.status(404).json({ error: 'Este enlace no es válido o ya venció. Pide uno nuevo a tu agente.' }); }
    req.enlace = l;
    next();
  }
  const publico = [limitar, portal];

  const mascara = (d) => (d ? '••••' + String(d).slice(-3) : null);

  async function datosPortal(l) {
    const e = await db.get('SELECT * FROM expedientes WHERE id = $1', [l.expediente_id]);
    const c = await db.get('SELECT nombre FROM clientes WHERE id = $1', [e.cliente_id]);
    const cfg = await config();
    const r = await resumen(e.id);
    const puedeVoucher = cfg.voucher_requiere_liquidacion === '1' ? (r.neto > 0 && r.saldo <= 0.005) : true;
    const servicios = (await db.all(`SELECT s.tipo, s.descripcion, s.fecha_inicio, s.fecha_fin, s.confirmacion_proveedor, s.pax, s.bebes,
                      CASE WHEN s.tipo = 'hotel' THEN p.nombre END hotel
                 FROM servicios s LEFT JOIN proveedores p ON p.id = s.proveedor_id
                WHERE s.expediente_id = $1 ORDER BY s.fecha_inicio NULLS LAST, s.id`, [e.id]))
      .map(s => ({ ...s, confirmacion_proveedor: puedeVoucher ? s.confirmacion_proveedor : null }));
    const pasajeros = (await db.all('SELECT id, nombre, fecha_nacimiento, documento, es_titular FROM pasajeros WHERE expediente_id = $1 ORDER BY es_titular DESC, id', [e.id]))
      .map(p => ({ id: p.id, nombre: p.nombre, fecha_nacimiento: p.fecha_nacimiento, documento: mascara(p.documento), tiene_documento: !!p.documento, es_titular: p.es_titular }));
    const pagos = await db.all('SELECT id, recibo, tipo, monto, metodo, fecha FROM pagos WHERE expediente_id = $1 AND NOT anulado ORDER BY id', [e.id]);
    const calendario = await db.all(`SELECT fecha_limite, monto, estado FROM limites WHERE expediente_id = $1 AND tipo = 'cobro_cliente' AND estado != 'cancelado' ORDER BY fecha_limite`, [e.id]);
    const ultimo = async (tipo) => db.get('SELECT id, version, creado_en FROM documentos WHERE expediente_id = $1 AND tipo = $2 ORDER BY version DESC LIMIT 1', [e.id, tipo]);
    const contrato = await ultimo('contrato');
    const voucher = puedeVoucher ? await ultimo('voucher') : null;
    const cupon = puedeVoucher ? await ultimo('cupon') : null;
    const aceptado = contrato ? await db.get('SELECT nombre, creado_en FROM aceptaciones WHERE documento_id = $1 ORDER BY id DESC LIMIT 1', [contrato.id]) : null;
    const comprobantes = await db.all('SELECT id, estado, monto_declarado, nota, creado_en FROM comprobantes WHERE expediente_id = $1 ORDER BY id DESC LIMIT 20', [e.id]);
    return {
      negocio: { nombre: cfg.negocio_nombre, telefono: cfg.negocio_telefono, whatsapp: cfg.negocio_whatsapp, email: cfg.negocio_email },
      cliente: c.nombre,
      expediente: { folio: e.folio, destino: e.destino, fecha_salida: e.fecha_salida, fecha_regreso: e.fecha_regreso, adultos: e.adultos, menores: e.menores, edades_menores: e.edades_menores || [], moneda: e.moneda, estado: e.estado },
      resumen: { total: r.total, descuento: r.descuento, neto: r.neto, pagado: r.pagado, saldo: Math.max(0, r.saldo), pct: r.pct },
      servicios, pasajeros, pagos, calendario,
      documentos: { contrato, voucher, cupon },
      contrato_aceptado: aceptado,
      comprobantes,
      voucher_bloqueado: !puedeVoucher,
      puede_editar_pasajeros: e.estado !== 'cancelado' && e.fecha_salida >= hoy(),
      max_pasajeros: e.adultos + e.menores,
      expira_en: l.expira_en,
    };
  }

  app.get('/api/portal/:token', ...publico, async (req, res) => {
    await db.run('UPDATE enlaces SET accesos = accesos + 1, ultimo_acceso = now() WHERE id = $1', [req.enlace.id]);
    res.json(await datosPortal(req.enlace));
  });

  // El cliente captura/corrige los datos de sus pasajeros (como aparecen en el pasaporte o identificación)
  app.post('/api/portal/:token/pasajeros', ...publico, async (req, res) => {
    const e = await db.get('SELECT * FROM expedientes WHERE id = $1', [req.enlace.expediente_id]);
    if (e.estado === 'cancelado' || e.fecha_salida < hoy()) return res.status(400).json({ error: 'Ya no se pueden editar los pasajeros de este viaje' });
    const lista = Array.isArray(req.body && req.body.pasajeros) ? req.body.pasajeros.slice(0, 30) : [];
    if (!lista.length) return res.status(400).json({ error: 'No hay datos que guardar' });
    for (const p of lista) {
      if (!txt(p.nombre) || String(p.nombre).length > 120) return res.status(400).json({ error: 'Escribe el nombre completo de cada pasajero' });
      if (p.fecha_nacimiento && !esFecha(p.fecha_nacimiento)) return res.status(400).json({ error: 'Fecha de nacimiento no válida' });
      if (p.documento && String(p.documento).length > 40) return res.status(400).json({ error: 'Número de documento demasiado largo' });
    }
    await db.tx(async () => {
      let total = (await db.get('SELECT COUNT(*)::int c FROM pasajeros WHERE expediente_id = $1', [e.id])).c;
      for (const p of lista) {
        const doc = txt(p.documento) && !String(p.documento).includes('•') ? txt(p.documento) : null;
        if (p.id) {
          const ex = await db.get('SELECT id FROM pasajeros WHERE id = $1 AND expediente_id = $2', [Number(p.id), e.id]);
          if (!ex) continue;
          await db.run('UPDATE pasajeros SET nombre = $1, fecha_nacimiento = $2, documento = COALESCE($3, documento) WHERE id = $4', [txt(p.nombre), p.fecha_nacimiento || null, doc, ex.id]);
        } else {
          if (total >= e.adultos + e.menores) continue; // no más pasajeros que los del viaje
          await db.run('INSERT INTO pasajeros (expediente_id, nombre, fecha_nacimiento, documento) VALUES ($1,$2,$3,$4)', [e.id, txt(p.nombre), p.fecha_nacimiento || null, doc]);
          total++;
        }
      }
      await audit(SISTEMA, 'modificar', 'expediente', e.id, `${e.folio}: el cliente actualizó los datos de pasajeros desde su enlace`);
    });
    res.json(await datosPortal(req.enlace));
  });

  // Comprobante de pago: queda "por validar"; nunca registra un pago por sí solo.
  app.post('/api/portal/:token/comprobante', ...publico, async (req, res) => {
    const b = req.body || {};
    const e = await db.get('SELECT * FROM expedientes WHERE id = $1', [req.enlace.expediente_id]);
    if (e.estado === 'cancelado') return res.status(400).json({ error: 'El expediente está cancelado' });
    if ((await db.get(`SELECT COUNT(*)::int c FROM comprobantes WHERE expediente_id = $1 AND estado = 'pendiente'`, [e.id])).c >= 5)
      return res.status(400).json({ error: 'Ya tienes comprobantes en revisión. Espera a que tu agente los valide.' });
    const base64 = String(b.datos || '').replace(/^data:[^;]+;base64,/, '');
    const buf = Buffer.from(base64, 'base64');
    if (!buf.length) return res.status(400).json({ error: 'Adjunta la foto o PDF del comprobante' });
    if (buf.length > 5 * 1024 * 1024) return res.status(400).json({ error: 'El archivo pesa más de 5 MB' });
    const mime = tipoReal(buf);
    if (!mime) return res.status(400).json({ error: 'Solo se aceptan imágenes (JPG, PNG, WEBP) o PDF' });
    const monto = b.monto === '' || b.monto == null ? null : r2(Number(b.monto));
    if (monto != null && !(monto > 0)) return res.status(400).json({ error: 'El monto no es válido' });
    const id = await db.tx(async () => {
      const archivoId = await guardarArchivo(`comprobante-${e.folio}-${Date.now()}.${EXT[mime]}`, mime, buf);
      const r = await db.run('INSERT INTO comprobantes (expediente_id, enlace_id, archivo_id, monto_declarado, referencia) VALUES ($1,$2,$3,$4,$5)',
        [e.id, req.enlace.id, archivoId, monto, txt(b.referencia) && String(b.referencia).slice(0, 80)]);
      await audit(SISTEMA, 'crear', 'expediente', e.id, `${e.folio}: el cliente subió un comprobante${monto ? ' por ' + monto.toFixed(2) : ''} (por validar)`);
      return r.id;
    });
    res.status(201).json({ id });
  });

  // Aceptación del contrato: queda ligada a la versión exacta del PDF, con fecha, IP y navegador.
  app.post('/api/portal/:token/aceptar', ...publico, async (req, res) => {
    const b = req.body || {};
    const e = await db.get('SELECT * FROM expedientes WHERE id = $1', [req.enlace.expediente_id]);
    const doc = await db.get(`SELECT id, version FROM documentos WHERE expediente_id = $1 AND tipo = 'contrato' ORDER BY version DESC LIMIT 1`, [e.id]);
    if (!doc) return res.status(400).json({ error: 'Tu agente aún no genera el contrato' });
    if (!b.acepto) return res.status(400).json({ error: 'Marca la casilla para aceptar el contrato' });
    const nombre = txt(b.nombre);
    if (!nombre || nombre.length < 5 || nombre.length > 120) return res.status(400).json({ error: 'Escribe tu nombre completo' });
    if (await db.get('SELECT 1 FROM aceptaciones WHERE documento_id = $1', [doc.id])) return res.status(409).json({ error: 'Este contrato ya fue aceptado' });
    await db.run('INSERT INTO aceptaciones (expediente_id, documento_id, enlace_id, nombre, ip, user_agent) VALUES ($1,$2,$3,$4,$5,$6)',
      [e.id, doc.id, req.enlace.id, nombre, req.ip, String(req.get('user-agent') || '').slice(0, 250)]);
    await audit(SISTEMA, 'crear', 'expediente', e.id, `${e.folio}: contrato versión ${doc.version} aceptado por ${nombre}`);
    res.status(201).json(await datosPortal(req.enlace));
  });

  const enviarPdf = (res, nombre, datos) => res.set({ 'Content-Type': 'application/pdf', 'Content-Disposition': `inline; filename="${nombre}"`, 'X-Content-Type-Options': 'nosniff' }).send(datos);

  app.get('/api/portal/:token/documento/:id', ...publico, async (req, res) => {
    const d = await db.get('SELECT d.tipo, a.nombre, a.datos FROM documentos d JOIN archivos a ON a.id = d.archivo_id WHERE d.id = $1 AND d.expediente_id = $2', [req.params.id, req.enlace.expediente_id]);
    if (!d) return res.status(404).json({ error: 'Documento no encontrado' });
    if (d.tipo !== 'contrato') { // voucher y cupón solo con el viaje liquidado (si así se configuró)
      const cfg = await config(), r = await resumen(req.enlace.expediente_id);
      if (cfg.voucher_requiere_liquidacion === '1' && !(r.neto > 0 && r.saldo <= 0.005)) return res.status(403).json({ error: 'Este documento estará disponible cuando el viaje esté liquidado' });
    }
    enviarPdf(res, d.nombre, d.datos);
  });

  app.get('/api/portal/:token/recibo/:pagoId', ...publico, async (req, res) => {
    const p = await db.get('SELECT id, recibo FROM pagos WHERE id = $1 AND expediente_id = $2 AND NOT anulado', [req.params.pagoId, req.enlace.expediente_id]);
    if (!p) return res.status(404).json({ error: 'Recibo no encontrado' });
    enviarPdf(res, `${p.recibo}.pdf`, await require('./pdf').reciboPDF(p.id));
  });
}

module.exports = { mount, asegurarEnlace, mensajeEnlace, baseUrl, METODOS };
