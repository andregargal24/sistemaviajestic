// PDF de Viajestic (pdfkit): recibo, contrato, voucher y cupón de servicio.
const path = require('path');
const PDFDocument = require('pdfkit');
const { db, config } = require('./db');
const { dinero, fechaLarga, fechaCorta, r2 } = require('./util');
const { importeEnLetra } = require('./letras');

const LOGO = path.join(__dirname, 'assets', 'logo.png');
const BOSQUE = '#133429', MAR = '#2a785a', SOL = '#f6a248', GRIS = '#587066', LINEA = '#dde2d3', CREMA = '#f6f6ee', ROJO = '#c0392b';

const ETIQUETA_TIPO = { anticipo: 'Anticipo', abono: 'Abono', liquidacion: 'Liquidación' };
const ETIQUETA_METODO = { transferencia: 'Transferencia', efectivo: 'Efectivo', tarjeta: 'Tarjeta', deposito: 'Depósito', cheque: 'Cheque' };
const ETIQUETA_SERVICIO = { hotel: 'Hotel', vuelo: 'Vuelo', traslado: 'Traslado', tour: 'Tour', charter: 'Charter', circuito: 'Circuito', paquete: 'Paquete', seguro: 'Seguro', descuento: 'Descuento', otro: 'Otro' };

function crearDoc(opts = {}) {
  const doc = new PDFDocument({ size: 'LETTER', margin: 50, bufferPages: true, ...opts });
  // En las hojas siguientes (la primera lleva el encabezado completo) va un cintillo verde delgado.
  doc.on('pageAdded', () => { doc.save(); doc.rect(0, 0, doc.page.width, 12).fill(BOSQUE); doc.rect(0, 12, doc.page.width, 2).fill(SOL); doc.restore(); });
  return doc;
}
function aBuffer(doc) {
  return new Promise((resolve, reject) => {
    const partes = [];
    doc.on('data', d => partes.push(d));
    doc.on('end', () => resolve(Buffer.concat(partes)));
    doc.on('error', reject);
    doc.end();
  });
}
const ancho = (doc) => doc.page.width - doc.page.margins.left - doc.page.margins.right;

// Encabezado: cintillo verde a todo lo ancho con el logo a la izquierda y el título a la derecha, y una línea naranja debajo.
function encabezado(doc, titulo, subtitulo, cfg) {
  const x = doc.page.margins.left, w = ancho(doc), top = doc.page.margins.top - 20;
  const alto = top + 62;
  doc.save(); doc.rect(0, 0, doc.page.width, alto).fill(BOSQUE); doc.rect(0, alto, doc.page.width, 3).fill(SOL); doc.restore();
  doc.image(LOGO, x, top + 2, { height: 54 });
  doc.fillColor('#ffffff').font('Helvetica-Bold').fontSize(16).text(titulo, x, top + 10, { width: w, align: 'right' });
  if (subtitulo) doc.fillColor('#cfe0d6').font('Helvetica').fontSize(10).text(subtitulo, x, top + 32, { width: w, align: 'right' });
  doc.fillColor(BOSQUE);
  doc.x = x; doc.y = alto + 17;
  void cfg;
}

function fila(doc, etiqueta, valor, { negrita = false, size = 10, color = BOSQUE, ancho1 = 0.34 } = {}) {
  const x = doc.page.margins.left, w = ancho(doc), y = doc.y;
  doc.font('Helvetica').fontSize(size).fillColor(GRIS).text(etiqueta, x, y, { width: w * ancho1 });
  const h1 = doc.y;
  doc.font(negrita ? 'Helvetica-Bold' : 'Helvetica').fillColor(color).text(String(valor ?? '—'), x + w * ancho1, y, { width: w * (1 - ancho1) });
  doc.y = Math.max(h1, doc.y) + 3;
  doc.fillColor(BOSQUE);
}
function linea(doc) {
  const x = doc.page.margins.left;
  doc.moveTo(x, doc.y).lineTo(x + ancho(doc), doc.y).strokeColor(LINEA).lineWidth(0.7).stroke();
  doc.y += 8;
}
function seccion(doc, titulo) {
  if (doc.y > doc.page.height - 130) doc.addPage();
  doc.moveDown(0.4);
  doc.fillColor(MAR).font('Helvetica-Bold').fontSize(11).text(titulo.toUpperCase(), doc.page.margins.left, doc.y);
  doc.fillColor(BOSQUE).moveDown(0.3);
}

// Tabla simple con salto de página. columnas: [{ t, w (fracción), a (align) }]
function tabla(doc, columnas, filas) {
  const x0 = doc.page.margins.left, W = ancho(doc);
  const dibujaEnc = () => {
    const y = doc.y;
    doc.rect(x0, y, W, 18).fill(CREMA);
    let x = x0;
    doc.fillColor(MAR).font('Helvetica-Bold').fontSize(8.5);
    for (const c of columnas) { doc.text(c.t, x + 4, y + 5, { width: W * c.w - 8, align: c.a || 'left' }); x += W * c.w; }
    doc.fillColor(BOSQUE); doc.y = y + 22;
  };
  dibujaEnc();
  for (const f of filas) {
    doc.font('Helvetica').fontSize(9);
    const alto = Math.max(...f.map((v, i) => doc.heightOfString(String(v ?? ''), { width: W * columnas[i].w - 8 }))) + 8;
    if (doc.y + alto > doc.page.height - doc.page.margins.bottom - 10) { doc.addPage(); dibujaEnc(); }
    const y = doc.y;
    let x = x0;
    f.forEach((v, i) => { doc.fillColor(BOSQUE).font('Helvetica').fontSize(9).text(String(v ?? ''), x + 4, y + 3, { width: W * columnas[i].w - 8, align: columnas[i].a || 'left' }); x += W * columnas[i].w; });
    doc.y = y + alto;
    doc.moveTo(x0, doc.y - 2).lineTo(x0 + W, doc.y - 2).strokeColor(LINEA).lineWidth(0.5).stroke();
  }
  doc.y += 4;
}

function pies(doc, izquierda) {
  const r = doc.bufferedPageRange();
  for (let i = 0; i < r.count; i++) {
    doc.switchToPage(r.start + i);
    const y = doc.page.height - 34, mb = doc.page.margins.bottom;
    doc.page.margins.bottom = 0; // escribir dentro del margen inferior no debe crear páginas nuevas
    doc.font('Helvetica').fontSize(8).fillColor(GRIS);
    if (izquierda) doc.text(izquierda, doc.page.margins.left, y, { width: 380, lineBreak: false });
    doc.text(`Página ${i + 1} de ${r.count}`, doc.page.width - doc.page.margins.right - 120, y, { width: 120, align: 'right', lineBreak: false });
    doc.page.margins.bottom = mb;
  }
}

const contacto = (cfg) => [cfg.negocio_telefono && `Tel. ${cfg.negocio_telefono}`, cfg.negocio_whatsapp && `WhatsApp ${cfg.negocio_whatsapp}`, cfg.negocio_email].filter(Boolean).join('  ·  ');

// ---------------------------------------------------------------- Recibo
// Formato de una hoja A4 con las olas de la marca, los datos del cliente y de la reserva, el detalle de pagos, firmas, totales y contacto.
const MENTA = '#dcf8ea', TABLA = '#6fc79a', CORAL = '#ee6a50', NARANJA = '#f9b34a', NARANJA2 = '#fba81b', TITULO = '#245f46';

function olasRecibo(doc) {
  const W = doc.page.width, H = doc.page.height;
  doc.save();
  doc.path('M355,0 C336,58 262,112 118,146 C200,100 262,54 276,0 Z').fill(NARANJA);          // ola naranja (arriba)
  doc.path('M206,58 C150,114 62,160 0,188 L0,148 C56,126 130,96 206,58 Z').fill(CORAL);       // ola coral
  doc.path('M0,0 L262,0 C248,70 150,118 0,160 Z').fill(BOSQUE);                                // esquina verde con el logo
  doc.path(`M0,${H} L0,${H - 52} C48,${H - 40} 122,${H - 16} 176,${H} Z`).fill(BOSQUE);        // abajo: verde, menta y naranja
  doc.path(`M236,${H} C300,${H - 14} 372,${H - 14} 430,${H} Z`).fill(TABLA);
  doc.path(`M0,${H} L0,${H - 28} C92,${H - 46} 172,${H - 4} 292,${H - 24} C402,${H - 42} 478,${H - 54} ${W},${H - 38} L${W},${H} Z`).fill(NARANJA2);
  doc.restore();
  doc.image(LOGO, 14, 10, { height: 78 });
}
function iconoRecibo(doc, cx, cy, tipo) {
  doc.save(); doc.circle(cx, cy, 11).fill(TABLA);
  if (tipo === 'tel') doc.roundedRect(cx - 4, cy - 6.5, 8, 13, 1.8).lineWidth(1.4).strokeColor('#fff').stroke();
  else { doc.path(`M${cx},${cy + 7} L${cx - 5},${cy - 1.5} A5.5,5.5 0 1 1 ${cx + 5},${cy - 1.5} Z`).fill('#fff'); doc.circle(cx, cy - 2.5, 2).fill(TABLA); }
  doc.restore();
}

async function reciboPDF(pagoId) {
  const p = await db.get(`SELECT pg.*, u.nombre recibio FROM pagos pg LEFT JOIN usuarios u ON u.id = pg.registrado_por WHERE pg.id = $1`, [pagoId]);
  const e = await db.get('SELECT * FROM expedientes WHERE id = $1', [p.expediente_id]);
  const c = await db.get('SELECT * FROM clientes WHERE id = $1', [e.cliente_id]);
  const cfg = await config();
  const neto = r2(e.total - e.descuento);
  // Pagos vigentes hasta este recibo (los anulados no cuentan; si este recibo es el anulado, se muestra igual)
  const pagos = await db.all('SELECT id, fecha, tipo, metodo, referencia, monto FROM pagos WHERE expediente_id = $1 AND (id = $2 OR NOT anulado) AND id <= $2 ORDER BY id', [e.id, p.id]);
  const pagado = r2(pagos.filter(x => x.id === p.id ? !p.anulado : true).reduce((t, x) => t + Number(x.monto), 0));
  const saldo = Math.max(0, r2(neto - pagado));
  const servicios = await db.all(`SELECT s.tipo, COALESCE(NULLIF(s.proveedor_nombre, ''), pr.nombre) proveedor FROM servicios s LEFT JOIN proveedores pr ON pr.id = s.proveedor_id WHERE s.expediente_id = $1 AND s.tipo <> 'cargo_tarjeta' ORDER BY s.id`, [e.id]);
  const limite = saldo > 0.005 ? await db.get(`SELECT MAX(fecha_limite) f FROM limites WHERE expediente_id = $1 AND tipo = 'cobro_cliente' AND estado <> 'cancelado'`, [e.id]) : null;

  const doc = crearDoc({ size: 'A4', margin: 0 });
  const W = doc.page.width, H = doc.page.height;
  olasRecibo(doc);
  const T = (txt, x, y, o = {}) => doc.text(String(txt ?? ''), x, y, { lineBreak: false, ...o });

  doc.fillColor(TITULO).font('Helvetica-Bold').fontSize(24);
  T('RECIBO DE PAGO', 235, 118, { width: W - 235 - 30, align: 'center', characterSpacing: 2 });

  // Datos del cliente (izquierda) y número / fecha del recibo (derecha)
  doc.fillColor(TITULO).font('Helvetica-Bold').fontSize(11.5); T('DATOS DEL CLIENTE', 52, 186);
  doc.fontSize(10.5).font('Helvetica-Bold').fillColor(TITULO); T('Nombre y apellidos: ', 52, 210);
  const xn = 52 + doc.widthOfString('Nombre y apellidos: ');
  doc.fillColor('#000').font('Helvetica-Bold'); T(c.nombre, xn, 210, { width: 330 - xn, ellipsis: true });
  if (c.telefono) { doc.fillColor(TITULO).font('Helvetica-Bold').fontSize(10.5); T('Teléfono: ', 52, 230); const wTel = doc.widthOfString('Teléfono: '); doc.fillColor('#000').font('Helvetica'); T(c.telefono, 52 + wTel + 4, 230); }
  doc.fillColor(TITULO).font('Helvetica-Bold').fontSize(10.5); T('Recibo', 372, 186); T('Fecha:', 372, 210);
  doc.fillColor('#000').font('Helvetica'); T(p.recibo, 420, 186, { width: 135, align: 'right' }); T(fechaLarga(p.fecha), 420, 210, { width: 135, align: 'right' });

  // Datos de la reserva
  const hoteles = [...new Set(servicios.filter(s => s.tipo === 'hotel' && s.proveedor).map(s => s.proveedor))].join(', ');
  const tipos = [...new Set(servicios.map(s => ETIQUETA_SERVICIO[s.tipo] || s.tipo))].join(', ');
  const yb = 260, hb = hoteles ? 114 : 96;
  doc.rect(18, yb, W - 36, hb).fill(MENTA);
  doc.fillColor(TITULO).font('Helvetica-Bold').fontSize(11.5); T('DATOS DE LA RESERVA', 54, yb + 12);
  const linea2 = (etq, val, x, y, wMax) => { doc.font('Helvetica-Bold').fontSize(10).fillColor('#111'); T(etq + ' ', x, y); const ex = x + doc.widthOfString(etq + ' '); doc.font('Helvetica-Bold').fillColor('#111'); T(val, ex, y, { width: wMax - (ex - x), ellipsis: true }); };
  let yy = yb + 36;
  linea2('Destino:', e.destino, 54, yy, 300); yy += 16;
  if (tipos) { linea2('Servicio:', tipos, 54, yy, 300); yy += 16; }
  if (hoteles) { linea2('Hotel:', hoteles, 54, yy, 330); yy += 16; }
  linea2('Fecha de salida:', fechaLarga(e.fecha_salida), 54, yy, 300); yy += 16;
  linea2('Fecha de regreso:', fechaLarga(e.fecha_regreso), 54, yy, 300);
  linea2('Lugares:', String((e.adultos || 0) + (e.menores || 0)), 400, yb + 34, 160);
  linea2('Folio:', e.folio, 400, yb + 50, 160);

  // Detalle de pagos
  let yt = yb + hb + 22;
  const xs = [45, 230, 415], wc = 140;
  doc.fillColor('#fff').font('Helvetica').fontSize(11.5);
  ['Fecha', 'Pago', 'Cantidad'].forEach((h, k) => { doc.rect(xs[k], yt, wc, 28).fill(TABLA); doc.fillColor('#fff'); T(h, xs[k], yt + 9, { width: wc, align: 'center' }); });
  yt += 38;
  let filas = pagos.map((x, k) => ({ ...x, n: k + 1 }));
  let resumen = null;
  if (filas.length > 4) { const ocultos = filas.slice(0, filas.length - 3); resumen = { n: ocultos.length, suma: r2(ocultos.reduce((t, x) => t + Number(x.monto), 0)) }; filas = filas.slice(-3); }
  if (resumen) {
    doc.fillColor(GRIS).font('Helvetica-Oblique').fontSize(9.5); T(`${resumen.n} pagos anteriores`, xs[1], yt + 4, { width: wc, align: 'center' }); T(dinero(resumen.suma, e.moneda), xs[2], yt + 4, { width: wc, align: 'center' }); yt += 22;
  }
  for (const x of filas) {
    const actual = x.id === p.id;
    if (actual) doc.roundedRect(38, yt - 5, W - 76, 36, 5).fill('#f1fbf6');
    doc.fillColor('#111').font(actual ? 'Helvetica-Bold' : 'Helvetica').fontSize(10.5);
    T(fechaLarga(x.fecha), xs[0] - 6, yt + 2, { width: wc + 12, align: 'center' });
    T(`${x.n}. ${ETIQUETA_TIPO[x.tipo] || x.tipo}`, xs[1], yt, { width: wc, align: 'center' });
    doc.fillColor(GRIS).font('Helvetica').fontSize(8.5); T(`${ETIQUETA_METODO[x.metodo] || x.metodo}${x.referencia ? ' · ' + x.referencia : ''}`, xs[1], yt + 14, { width: wc, align: 'center', ellipsis: true });
    doc.fillColor('#111').font(actual ? 'Helvetica-Bold' : 'Helvetica').fontSize(11); T(dinero(x.monto, e.moneda), xs[2], yt + 2, { width: wc, align: 'center' });
    yt += 35;
  }
  doc.fillColor(GRIS).font('Helvetica').fontSize(8.5);
  T(`Este recibo: ${dinero(p.monto, e.moneda)} (${importeEnLetra(p.monto, e.moneda)})`, 45, yt - 2, { width: W - 90, align: 'center' });

  // Firmas
  const ys = yt + 34;
  doc.fillColor('#111').font('Helvetica').fontSize(11);
  T(p.recibio || '', 70, ys - 18, { width: 200, align: 'center', ellipsis: true }); T(c.nombre, 325, ys - 18, { width: 200, align: 'center', ellipsis: true });
  doc.lineWidth(0.9).strokeColor('#2c7fd1'); doc.moveTo(66, ys).lineTo(274, ys).stroke(); doc.moveTo(321, ys).lineTo(529, ys).stroke();
  doc.fillColor(TITULO).font('Helvetica-Bold').fontSize(11); T('Recibe', 66, ys + 10, { width: 208, align: 'center' }); T('Cliente', 321, ys + 10, { width: 208, align: 'center' });

  // Leyenda
  const yl = ys + 32;
  doc.roundedRect(60, yl, W - 120, 42, 6).lineWidth(0.8).strokeColor(TABLA).stroke();
  doc.fillColor(TITULO).font('Helvetica-Bold').fontSize(9.5);
  doc.text('Este recibo solo ampara la cantidad indicada en él y se rige por el contrato de servicios del expediente.', 70, yl + 6, { width: W - 140, align: 'center' });
  const razon = `${cfg.negocio_razon_social || cfg.negocio_nombre || ''}${cfg.negocio_rfc ? ' · RFC ' + cfg.negocio_rfc : ''}`;
  if (razon.trim()) { doc.fillColor(GRIS).font('Helvetica').fontSize(7.5); T(razon, 70, yl + 30, { width: W - 140, align: 'center' }); }

  // Contacto (izquierda) y totales (derecha)
  const yc = yl + 56;
  const hayContacto = cfg.negocio_telefono || cfg.negocio_whatsapp || cfg.negocio_direccion;
  if (hayContacto) { doc.fillColor(TITULO).font('Helvetica-Bold').fontSize(10.5); T('Información de Contacto', 44, yc); }
  let yi = yc + 28;
  const tel = cfg.negocio_telefono, wa = cfg.negocio_whatsapp, mismo = tel && wa && tel.replace(/\D/g, '') === wa.replace(/\D/g, '');
  if (tel || wa) {
    iconoRecibo(doc, 56, yi + 7, 'tel');
    doc.fillColor(TITULO).font('Helvetica-Bold').fontSize(9.5); T(mismo ? 'Teléfono y WhatsApp:' : tel ? 'Teléfono:' : 'WhatsApp:', 76, yi - 1);
    doc.fillColor('#111'); T(tel || wa, 76, yi + 11);
    if (tel && wa && !mismo) { doc.fillColor(TITULO); T('WhatsApp: ', 76, yi + 23); doc.fillColor('#111'); T(wa, 76 + doc.widthOfString('WhatsApp: '), yi + 23); }
    yi += tel && wa && !mismo ? 46 : 34;
  }
  if (cfg.negocio_direccion) { iconoRecibo(doc, 56, yi + 7, 'dir'); doc.fillColor('#111').font('Helvetica-Bold').fontSize(9); doc.text(cfg.negocio_direccion, 76, yi, { width: 190, height: 26, ellipsis: true }); }
  const tot = (etq, val, y, o = {}) => { doc.fillColor('#111').font('Helvetica').fontSize(10.5); T(etq, 340, y, { width: 110, align: 'right' }); doc.font(o.neg ? 'Helvetica-Bold' : 'Helvetica').fillColor(o.color || '#111'); T(val, 455, y, { width: 100, align: 'right' }); };
  tot('Total:', dinero(neto, e.moneda), yc); tot('Pagado:', dinero(pagado, e.moneda), yc + 22);
  tot('Saldo:', dinero(saldo, e.moneda), yc + 44, { neg: true, color: saldo > 0.005 ? ROJO : MAR });
  if (saldo <= 0.005) { doc.fillColor(MAR).font('Helvetica-Bold').fontSize(10.5); T('VIAJE LIQUIDADO', 340, yc + 68, { width: 215, align: 'right' }); }
  else if (limite && limite.f) { doc.rect(340, yc + 66, 82, 32).fill(CORAL); doc.fillColor('#fff').font('Helvetica').fontSize(9.5).text('Fecha\nliquidación:', 340, yc + 71, { width: 82, align: 'center', lineGap: 1 }); doc.fillColor('#111').font('Helvetica').fontSize(10); T(fechaLarga(limite.f), 426, yc + 76, { width: 130, align: 'right' }); }

  if (p.anulado) { // marca diagonal sobre el recibo
    doc.save().rotate(-30, { origin: [W / 2, H / 2] });
    doc.fillColor(ROJO).opacity(0.22).font('Helvetica-Bold').fontSize(90).text('ANULADO', 0, H / 2 - 45, { width: W, align: 'center', lineBreak: false });
    doc.restore().opacity(1);
    doc.fillColor(ROJO).font('Helvetica-Bold').fontSize(10); T(`Anulado${p.motivo_anulacion ? ': ' + p.motivo_anulacion : ''}`, 60, yl - 14, { width: W - 120, align: 'center', ellipsis: true });
  }
  return aBuffer(doc);
}

// ------------------------------------------------- Datos comunes de expediente
async function datosExpediente(id) {
  const e = await db.get('SELECT * FROM expedientes WHERE id = $1', [id]);
  const c = await db.get('SELECT * FROM clientes WHERE id = $1', [e.cliente_id]);
  const servicios = await db.all(`SELECT s.*, COALESCE(NULLIF(s.proveedor_nombre, ''), p.nombre) proveedor FROM servicios s LEFT JOIN proveedores p ON p.id = s.proveedor_id WHERE s.expediente_id = $1 AND s.tipo <> 'cargo_tarjeta' ORDER BY s.fecha_inicio NULLS LAST, s.id`, [id]);
  const pasajeros = await db.all('SELECT * FROM pasajeros WHERE expediente_id = $1 ORDER BY es_titular DESC, id', [id]);
  return { e, c, servicios, pasajeros, cfg: await config() };
}

// ---------------------------------------------------------------- Contrato
async function contratoPDF(id, version) {
  const { e, c, servicios, pasajeros, cfg } = await datosExpediente(id);
  const clausulas = await db.all('SELECT * FROM clausulas WHERE activa ORDER BY orden, id');
  const calendario = await db.all(`SELECT fecha_limite, monto FROM limites WHERE expediente_id = $1 AND tipo = 'cobro_cliente' AND estado != 'cancelado' ORDER BY fecha_limite`, [id]);
  const neto = r2(e.total - e.descuento);
  const doc = crearDoc();
  const x = doc.page.margins.left, w = ancho(doc);
  encabezado(doc, 'CONTRATO DE SERVICIOS TURÍSTICOS', `Expediente ${e.folio}`, cfg);

  doc.font('Helvetica').fontSize(10).fillColor(BOSQUE).text(
    `En ${cfg.negocio_ciudad || 'la ciudad de la agencia'}, a ${fechaLarga(new Date().toLocaleDateString('sv-SE', { timeZone: process.env.TZ_NEGOCIO || 'America/Mexico_City' }))}, celebran este contrato, por una parte ` +
    `${cfg.negocio_razon_social || cfg.negocio_nombre}${cfg.negocio_rfc ? ' (RFC ' + cfg.negocio_rfc + ')' : ''}${cfg.negocio_direccion ? ', con domicilio en ' + cfg.negocio_direccion : ''}, ` +
    `en adelante "LA AGENCIA", y por la otra ${c.nombre}${c.rfc ? ' (RFC ' + c.rfc + ')' : ''}, en adelante "EL CLIENTE".`, x, doc.y, { width: w, align: 'justify' });

  seccion(doc, 'Datos del viaje');
  fila(doc, 'Destino', e.destino, { negrita: true });
  fila(doc, 'Salida', fechaLarga(e.fecha_salida));
  fila(doc, 'Regreso', fechaLarga(e.fecha_regreso));
  fila(doc, 'Viajeros', `${e.adultos} adulto(s)${e.menores ? ` y ${e.menores} menor(es)${(e.edades_menores || []).length ? ' (' + e.edades_menores.map(x => (x === 0 ? '<1' : x)).join(', ') + ' años)' : ''}` : ''}`);

  seccion(doc, 'Servicios contratados');
  if (servicios.length) {
    tabla(doc, [{ t: 'Servicio', w: 0.14 }, { t: 'Descripción', w: 0.42 }, { t: 'Fechas', w: 0.22 }, { t: 'Precio', w: 0.22, a: 'right' }],
      servicios.map(s => [ETIQUETA_SERVICIO[s.tipo] || s.tipo, s.descripcion, s.fecha_inicio ? `${fechaCorta(s.fecha_inicio)}${s.fecha_fin ? ' – ' + fechaCorta(s.fecha_fin) : ''}` : '—', dinero(s.precio, e.moneda)]));
  } else doc.fontSize(9).fillColor(GRIS).text('Sin servicios capturados.');

  if (pasajeros.length) {
    seccion(doc, 'Pasajeros');
    tabla(doc, [{ t: 'Nombre', w: 0.6 }, { t: 'Nacimiento', w: 0.2 }, { t: 'Titular', w: 0.2 }],
      pasajeros.map(p => [p.nombre, p.fecha_nacimiento ? fechaCorta(p.fecha_nacimiento) : '—', p.es_titular ? 'Sí' : '']));
  }

  seccion(doc, 'Precio y forma de pago');
  fila(doc, 'Subtotal', dinero(e.total, e.moneda));
  if (e.descuento > 0) fila(doc, 'Descuento', '- ' + dinero(e.descuento, e.moneda));
  fila(doc, 'Total a pagar', dinero(neto, e.moneda), { negrita: true, size: 11, color: MAR });
  doc.font('Helvetica').fontSize(8.5).fillColor(GRIS).text(`(${importeEnLetra(neto, e.moneda)})`, x, doc.y, { width: w });
  doc.moveDown(0.5);
  if (calendario.length) {
    tabla(doc, [{ t: 'Fecha límite de pago', w: 0.6 }, { t: 'Monto', w: 0.4, a: 'right' }], calendario.map(l => [fechaLarga(l.fecha_limite), dinero(l.monto, e.moneda)]));
  } else doc.fontSize(9).fillColor(GRIS).text('El calendario de pagos se acordará por escrito con LA AGENCIA.', x, doc.y, { width: w });

  seccion(doc, 'Cláusulas');
  clausulas.forEach((cl, i) => {
    if (doc.y > doc.page.height - 110) doc.addPage();
    doc.fillColor(BOSQUE).font('Helvetica-Bold').fontSize(9.5).text(`${i + 1}. ${cl.titulo.toUpperCase()}. `, x, doc.y, { continued: true, width: w, align: 'justify' });
    doc.font('Helvetica').text(cl.texto, { width: w, align: 'justify' });
    doc.moveDown(0.5);
  });

  if (doc.y > doc.page.height - 170) doc.addPage();
  doc.moveDown(2);
  const yf = doc.y + 30;
  doc.strokeColor(GRIS).lineWidth(0.6);
  doc.moveTo(x, yf).lineTo(x + w * 0.42, yf).stroke();
  doc.moveTo(x + w * 0.58, yf).lineTo(x + w, yf).stroke();
  doc.font('Helvetica').fontSize(9).fillColor(BOSQUE);
  doc.text('LA AGENCIA', x, yf + 4, { width: w * 0.42, align: 'center' });
  doc.fillColor(GRIS).fontSize(8).text(cfg.negocio_razon_social || cfg.negocio_nombre, x, yf + 16, { width: w * 0.42, align: 'center' });
  doc.fillColor(BOSQUE).fontSize(9).text('EL CLIENTE', x + w * 0.58, yf + 4, { width: w * 0.42, align: 'center' });
  doc.fillColor(GRIS).fontSize(8).text(c.nombre, x + w * 0.58, yf + 16, { width: w * 0.42, align: 'center' });
  pies(doc, `${e.folio} · Contrato versión ${version}`);
  return aBuffer(doc);
}

// ---------------------------------------------------------------- Voucher
async function voucherPDF(id, version) {
  const { e, c, servicios, pasajeros, cfg } = await datosExpediente(id);
  const doc = crearDoc();
  const x = doc.page.margins.left, w = ancho(doc);
  encabezado(doc, 'VOUCHER DE VIAJE', `Expediente ${e.folio}`, cfg);
  fila(doc, 'Titular de la reserva', c.nombre, { negrita: true });
  fila(doc, 'Destino', e.destino, { negrita: true });
  fila(doc, 'Salida', fechaLarga(e.fecha_salida));
  fila(doc, 'Regreso', fechaLarga(e.fecha_regreso));

  seccion(doc, 'Pasajeros');
  if (pasajeros.length) tabla(doc, [{ t: 'Nombre', w: 0.7 }, { t: 'Titular', w: 0.3 }], pasajeros.map(p => [p.nombre, p.es_titular ? 'Sí' : '']));
  else doc.fontSize(9).fillColor(GRIS).text('Pasajeros por confirmar.');

  seccion(doc, 'Servicios confirmados');
  tabla(doc, [{ t: 'Servicio', w: 0.14 }, { t: 'Detalle', w: 0.34 }, { t: 'Proveedor', w: 0.2 }, { t: 'Fechas', w: 0.16 }, { t: 'Confirmación', w: 0.16 }],
    servicios.map(s => [ETIQUETA_SERVICIO[s.tipo] || s.tipo, s.descripcion, s.proveedor || '—', s.fecha_inicio ? `${fechaCorta(s.fecha_inicio)}${s.fecha_fin ? ' – ' + fechaCorta(s.fecha_fin) : ''}` : '—', s.confirmacion_proveedor || 'Por confirmar']));

  seccion(doc, 'Importante');
  ['Presenta este voucher y una identificación oficial vigente al registrarte o abordar.',
    'Verifica horarios, políticas y condiciones directamente con el proveedor usando la clave de confirmación indicada.',
    'Este voucher es personal, no es transferible ni canjeable por dinero.',
    `Ante cualquier cambio o emergencia durante tu viaje, comunícate con ${cfg.negocio_nombre} indicando tu folio de expediente.`]
    .forEach(t => doc.font('Helvetica').fontSize(9).fillColor(BOSQUE).text('•  ' + t, x + 6, doc.y, { width: w - 6 }).moveDown(0.2));
  doc.moveDown(0.8);
  doc.font('Helvetica-Bold').fontSize(10).fillColor(MAR).text(`Contacto ${cfg.negocio_nombre}`, x, doc.y);
  doc.font('Helvetica').fontSize(9.5).fillColor(BOSQUE).text(contacto(cfg) || '—', x, doc.y);
  pies(doc, `${e.folio} · Voucher versión ${version}`);
  return aBuffer(doc);
}

// ------------------------------------------- Cupón de servicio (una hoja por servicio)
async function cuponPDF(id, version) {
  const { e, c, servicios, pasajeros, cfg } = await datosExpediente(id);
  const doc = crearDoc();
  const x = doc.page.margins.left, w = ancho(doc);
  const reales = servicios.filter(s => s.tipo !== 'descuento');
  const lista = reales.length ? reales : [null];
  lista.forEach((s, i) => {
    if (i > 0) doc.addPage();
    encabezado(doc, 'CUPÓN DE SERVICIO', `${e.folio} · ${i + 1} de ${lista.length}`, cfg);
    if (!s) { doc.fontSize(10).text('El expediente no tiene servicios capturados.'); return; }
    doc.roundedRect(x, doc.y, w, 54, 8).fill(CREMA);
    doc.fillColor(MAR).font('Helvetica-Bold').fontSize(9).text((ETIQUETA_SERVICIO[s.tipo] || s.tipo).toUpperCase(), x + 12, doc.y + 10);
    doc.fillColor(BOSQUE).font('Helvetica-Bold').fontSize(14).text(s.descripcion, x + 12, doc.y + 4, { width: w - 24 });
    doc.y = doc.y + 22;
    fila(doc, 'Proveedor', s.proveedor || '—', { negrita: true });
    fila(doc, 'Clave de confirmación', s.confirmacion_proveedor || 'Por confirmar', { negrita: true, color: s.confirmacion_proveedor ? MAR : ROJO });
    if (s.pax) fila(doc, 'Pasajeros en el servicio', `${s.pax} pax${s.bebes ? ` + ${s.bebes} bebé(s) en piernas` : ''}`, { negrita: true });
    fila(doc, 'Fecha del servicio', s.fecha_inicio ? `${fechaLarga(s.fecha_inicio)}${s.fecha_fin ? ' al ' + fechaLarga(s.fecha_fin) : ''}` : '—');
    fila(doc, 'Titular', c.nombre);
    seccion(doc, 'Pasajeros');
    (pasajeros.length ? pasajeros.map(p => p.nombre) : ['Por confirmar']).forEach(n => doc.font('Helvetica').fontSize(10).fillColor(BOSQUE).text('•  ' + n, x + 6, doc.y, { width: w - 6 }));
    doc.moveDown(1);
    doc.font('Helvetica').fontSize(9).fillColor(GRIS).text('Presenta este cupón con una identificación oficial vigente. Es personal, no transferible y no canjeable por dinero.', x, doc.y, { width: w });
    doc.moveDown(0.6);
    doc.text(`Dudas o cambios: ${contacto(cfg) || cfg.negocio_nombre}`, x, doc.y, { width: w });
  });
  pies(doc, `${e.folio} · Cupón versión ${version}`);
  return aBuffer(doc);
}

module.exports = { reciboPDF, contratoPDF, voucherPDF, cuponPDF };
