// Prueba de punta a punta contra un servidor en marcha:  BASE=http://localhost:3100 ADMIN_PASSWORD=... node test/flujo.js
const BASE = process.env.BASE || 'http://localhost:3000';
const ADMIN = process.env.ADMIN_PASSWORD || 'viajestic2026';
let fallos = 0, n = 0;
const ok = (c, m) => { n++; if (!c) { fallos++; console.log('  ✗ FALLA:', m); } else console.log('  ✓', m); };
let tok = '';
async function api(m, p, body, t = tok, raw = false) {
  const r = await fetch(BASE + p, { method: m, headers: { 'Content-Type': 'application/json', ...(t ? { Authorization: 'Bearer ' + t } : {}) }, body: body ? JSON.stringify(body) : undefined });
  if (raw) return r;
  let j = null; try { j = await r.json(); } catch { /* sin cuerpo */ }
  return { s: r.status, j };
}
const hoy = new Date().toLocaleDateString('sv-SE', { timeZone: 'America/Mexico_City' });
const mas = (d) => new Date(Date.now() + d * 86400000).toLocaleDateString('sv-SE', { timeZone: 'America/Mexico_City' });
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');

(async () => {
  console.log('Sesión y usuarios');
  let r = await api('POST', '/api/login', { usuario: 'admin', password: 'mala' }, '');
  ok(r.s === 401, 'contraseña incorrecta rechazada');
  r = await api('POST', '/api/login', { usuario: 'admin', password: ADMIN }, '');
  ok(r.s === 200 && r.j.token, 'login admin'); tok = r.j.token;
  const sufijo = Date.now().toString().slice(-5);
  r = await api('POST', '/api/usuarios', { usuario: 'ag' + sufijo, nombre: 'Agente Prueba', password: 'agente1234', rol: 'agente' });
  ok(r.s === 201, 'crear agente');
  const ag = (await api('POST', '/api/login', { usuario: 'ag' + sufijo, password: 'agente1234' }, '')).j.token;

  console.log('Catálogo y expediente');
  const cli = (await api('POST', '/api/clientes', { nombre: 'María Fernanda López Ruiz', telefono: '444 123 4567', email: 'maria@example.com' })).j.id;
  const prov = (await api('POST', '/api/proveedores', { nombre: 'Hotel Krystal', tipo: 'hotel' })).j.id;
  ok(cli && prov, 'cliente y proveedor creados');
  const base = { cliente_id: cli, destino: 'Puerto Vallarta', fecha_salida: mas(40), fecha_regreso: mas(45), adultos: 2 };
  r = await api('POST', '/api/expedientes', { ...base, menores: 2 }, ag);
  ok(r.s === 400, 'menores sin edad rechazados');
  r = await api('POST', '/api/expedientes', { ...base, menores: 2, edades_menores: [5] }, ag);
  ok(r.s === 400, 'una edad por cada menor');
  r = await api('POST', '/api/expedientes', { ...base, menores: 1, edades_menores: [18] }, ag);
  ok(r.s === 400, 'edad mayor a 17 rechazada');
  r = await api('POST', '/api/expedientes', { ...base, menores: 2, edades_menores: [0, 7] }, ag);
  ok(r.s === 201, 'expediente con dos menores (<1 y 7 años)');
  const exEd = r.j.id;
  r = await api('GET', `/api/expedientes/${exEd}`, null, ag);
  ok(JSON.stringify(r.j.edades_menores) === '[0,7]', 'edades guardadas y devueltas');
  r = await api('PUT', `/api/expedientes/${exEd}`, { menores: 1, edades_menores: [9] }, ag);
  ok(r.s === 200, 'editar número y edades de menores');
  r = await api('PUT', `/api/expedientes/${exEd}`, { estado: 'confirmado' }, ag);
  ok(r.s === 200, 'cambiar estado conserva las edades');
  r = await api('POST', '/api/expedientes', { ...base, menores: 1, edades_menores: [4] }, ag);
  ok(r.s === 201 && /^VJ-\d{4}-\d{4}$/.test(r.j.folio), 'expediente con folio ' + r.j.folio);
  const ex = r.j.id;
  const oper = (await api('POST', '/api/proveedores', { nombre: 'La Operadora SLP', tipo: 'operador' })).j.id;
  r = await api('GET', '/api/proveedores');
  ok((r.j.find(x => x.id === oper) || {}).tipo === 'operador', 'proveedor de tipo operador');
  r = await api('POST', `/api/expedientes/${ex}/servicios`, { tipo: 'hotel', proveedor_id: prov, operador_id: oper, descripcion: 'Hotel 5 noches todo incluido', precio: 20000, costo: 15000, confirmacion_proveedor: 'KR-77821', fecha_inicio: mas(40), fecha_fin: mas(45) }, ag);
  ok(r.s === 201 && r.j.resumen.total === 20000, 'servicio suma al total');
  const sv1 = r.j.id;
  const g = await api('GET', `/api/expedientes/${ex}`, null, ag);
  ok(g.j.servicios[0].operador === 'La Operadora SLP' && g.j.servicios[0].proveedor === 'Hotel Krystal', 'servicio con operador y hotel');
  r = await api('PUT', `/api/servicios/${sv1}`, { tipo: 'hotel', proveedor_id: prov, operador_id: oper, descripcion: 'Hotel 5 noches todo incluido', precio: 20000, costo: 15000, confirmacion_proveedor: 'KR-77821', fecha_inicio: mas(40), fecha_fin: mas(45) });
  ok(r.s === 200, 'solo el admin captura el costo del servicio');
  await api('POST', `/api/expedientes/${ex}/servicios`, { tipo: 'traslado', descripcion: 'Traslado aeropuerto', precio: 1000, costo: 600 });
  let d = (await api('GET', `/api/expedientes/${ex}`, null, ag)).j;
  ok(d.servicios.every(s => s.costo === undefined) && d.ganancia === undefined, 'el agente no ve costos ni ganancia');
  d = (await api('GET', `/api/expedientes/${ex}`)).j;
  ok(d.ganancia === 5400 && d.servicios[0].costo === 15000, 'el admin ve costos y ganancia (21000-15600=5400)');
  await api('POST', `/api/expedientes/${ex}/pasajeros`, { nombre: 'María Fernanda López Ruiz', documento: 'G12345678', es_titular: true });

  console.log('Cupones');
  r = await api('POST', '/api/cupones', { codigo: 'prueba' + sufijo, tipo: 'porcentaje', valor: 10, usos_max: 2 }, ag);
  ok(r.s === 403, 'el agente no crea cupones');
  r = await api('POST', '/api/cupones', { codigo: 'prueba' + sufijo, tipo: 'porcentaje', valor: 10, usos_max: 2 });
  ok(r.s === 201, 'admin crea cupón');
  r = await api('POST', `/api/expedientes/${ex}/cupon`, { codigo: 'PRUEBA' + sufijo }, ag);
  ok(r.s === 200 && r.j.resumen.descuento === 2100 && r.j.resumen.neto === 18900, 'cupón 10% aplicado: neto 18,900');
  r = await api('POST', `/api/expedientes/${ex}/cupon`, { codigo: 'NOEXISTE' }, ag);
  ok(r.s === 400, 'cupón inexistente rechazado');

  console.log('Calendario de cobros y pagos');
  r = await api('POST', `/api/expedientes/${ex}/calendario-cobros`, { parcialidades: 3, primera: mas(2), intervalo_dias: 10 });
  ok(r.s === 201, 'calendario de 3 cobros');
  d = (await api('GET', `/api/expedientes/${ex}`)).j;
  const cobros = d.limites.filter(l => l.tipo === 'cobro_cliente');
  ok(cobros.length === 3 && Math.abs(cobros.reduce((t, l) => t + l.monto, 0) - 18900) < 0.01, 'las 3 parcialidades suman el saldo');
  r = await api('POST', `/api/expedientes/${ex}/pagos`, { monto: 100000, metodo: 'efectivo' }, ag);
  ok(r.s === 400, 'pago mayor al saldo rechazado');
  r = await api('POST', `/api/expedientes/${ex}/pagos`, { monto: 6300, metodo: 'transferencia' }, ag);
  ok(r.s === 400, 'transferencia sin referencia rechazada');
  r = await api('POST', `/api/expedientes/${ex}/pagos`, { monto: 6300, metodo: 'transferencia', referencia: 'SPEI123' }, ag);
  ok(r.s === 201 && r.j.tipo === 'anticipo' && /^REC-\d{4}-\d{4}$/.test(r.j.recibo), 'anticipo ' + r.j.recibo);
  const pago1 = r.j.id;
  d = (await api('GET', `/api/expedientes/${ex}`)).j;
  ok(d.estado === 'parcial', 'estado pasa a parcial');
  ok(d.limites.filter(l => l.tipo === 'cobro_cliente' && l.estado === 'pagado').length === 1, 'primera parcialidad conciliada como pagada');
  let rr = await api('GET', `/api/pagos/${pago1}/recibo?token=${tok}`, null, '', true);
  const pdf = Buffer.from(await rr.arrayBuffer());
  ok(rr.status === 200 && pdf.subarray(0, 4).toString() === '%PDF', 'recibo PDF (' + pdf.length + ' bytes)');
  require('fs').writeFileSync('/tmp/recibo.pdf', pdf);

  console.log('Documentos');
  r = await api('POST', `/api/expedientes/${ex}/documentos`, { tipo: 'contrato' }, ag);
  ok(r.s === 201 && r.j.version === 1, 'contrato v1');
  const docC = r.j.id;
  r = await api('POST', `/api/expedientes/${ex}/documentos`, { tipo: 'voucher' }, ag);
  ok(r.s === 201, 'voucher');
  r = await api('POST', `/api/expedientes/${ex}/documentos`, { tipo: 'cupon' }, ag);
  ok(r.s === 201, 'cupón de servicio');
  for (const [nom, id] of [['contrato', docC]]) {
    rr = await api('GET', `/api/documentos/${id}?token=${tok}`, null, '', true);
    const b = Buffer.from(await rr.arrayBuffer());
    ok(rr.status === 200 && b.subarray(0, 4).toString() === '%PDF', nom + ' descargable');
    require('fs').writeFileSync('/tmp/contrato.pdf', b);
  }
  d = (await api('GET', `/api/expedientes/${ex}`)).j;
  require('fs').writeFileSync('/tmp/ids.json', JSON.stringify({ voucher: d.documentos.find(x => x.tipo === 'voucher').id, cupon: d.documentos.find(x => x.tipo === 'cupon').id }));

  console.log('Magic link y portal del cliente');
  r = await api('POST', `/api/expedientes/${ex}/enlace`, {}, ag);
  ok(r.s === 201 && /\/r\/[\w-]{40,}$/.test(r.j.url), 'enlace creado');
  const url = r.j.url, token = url.split('/r/')[1];
  const r2 = await api('POST', `/api/expedientes/${ex}/enlace`, {}, ag);
  ok(r2.s === 200 && r2.j.url === url, 'reenviar da el mismo enlace');
  ok(r.j.wa_url.startsWith('https://wa.me/524441234567?text='), 'enlace de WhatsApp con teléfono normalizado');
  let p = await api('GET', `/api/portal/${token}`, null, '');
  ok(p.s === 200 && p.j.expediente.folio && p.j.resumen.saldo === 12600, 'portal muestra saldo 12,600');
  const txtPortal = JSON.stringify(p.j);
  ok(!/"costo"|ganancia|"proveedor":|Hotel Krystal|G12345678/.test(txtPortal), 'el portal no expone costos, proveedores ni documentos completos');
  ok(p.j.pasajeros[0].documento === '••••678', 'documento enmascarado');
  ok(p.j.voucher_bloqueado === true && p.j.documentos.voucher === null && p.j.servicios[0].confirmacion_proveedor === null, 'voucher y claves bloqueados hasta liquidar');
  rr = await api('GET', `/api/portal/${token}/documento/${JSON.parse(require('fs').readFileSync('/tmp/ids.json')).voucher}`, null, '', true);
  ok(rr.status === 403, 'voucher por URL directa también bloqueado');
  rr = await api('GET', `/api/portal/${token}/documento/${docC}`, null, '', true);
  ok(rr.status === 200, 'contrato descargable desde el portal');
  rr = await api('GET', `/api/portal/${token}/recibo/${pago1}`, null, '', true);
  ok(rr.status === 200, 'recibo descargable desde el portal');
  r = await api('GET', '/api/portal/' + 'x'.repeat(43), null, '');
  ok(r.s === 404, 'token inválido -> 404');
  r = await api('GET', '/api/expedientes/' + ex, null, '');
  ok(r.s === 401, 'sin sesión no se accede al panel');

  r = await api('POST', `/api/portal/${token}/pasajeros`, { pasajeros: [{ nombre: 'Luis Ángel Pérez Soto', fecha_nacimiento: '1990-04-02', documento: 'P998877' }, { id: p.j.pasajeros[0].id, nombre: 'María Fernanda López Ruiz', documento: '••••678' }] }, '');
  ok(r.s === 200 && r.j.pasajeros.length === 2 && r.j.pasajeros[0].documento === '••••678', 'el cliente captura pasajeros (el documento enmascarado no pisa el real)');
  r = await api('POST', `/api/portal/${token}/aceptar`, { nombre: 'María Fernanda López Ruiz', acepto: false }, '');
  ok(r.s === 400, 'aceptar exige marcar la casilla');
  r = await api('POST', `/api/portal/${token}/aceptar`, { nombre: 'María Fernanda López Ruiz', acepto: true }, '');
  ok(r.s === 201 && r.j.contrato_aceptado && r.j.contrato_aceptado.nombre.startsWith('María'), 'contrato aceptado');
  r = await api('POST', `/api/portal/${token}/aceptar`, { nombre: 'María Fernanda López Ruiz', acepto: true }, '');
  ok(r.s === 409, 'no se acepta dos veces la misma versión');

  r = await api('POST', `/api/portal/${token}/comprobante`, { datos: Buffer.from('<script>alert(1)</script>').toString('base64') }, '');
  ok(r.s === 400, 'archivo que no es imagen/PDF rechazado');
  r = await api('POST', `/api/portal/${token}/comprobante`, { datos: PNG.toString('base64'), monto: 6300, referencia: 'SPEI-998' }, '');
  ok(r.s === 201, 'comprobante subido por el cliente');
  const comp = r.j.id;
  d = (await api('GET', `/api/expedientes/${ex}`)).j;
  ok(d.resumen.pagado === 6300, 'subir comprobante NO registra pago por sí solo');
  r = await api('GET', '/api/comprobantes', null, ag);
  ok(r.j.some(k => k.id === comp), 'aparece en pendientes por validar');
  r = await api('POST', `/api/comprobantes/${comp}/validar`, { monto: 6300, metodo: 'transferencia', referencia: 'SPEI-998' }, ag);
  ok(r.s === 200 && r.j.tipo === 'abono', 'agente valida: se registra abono ' + r.j.recibo);
  r = await api('POST', `/api/comprobantes/${comp}/validar`, { monto: 1, metodo: 'efectivo' }, ag);
  ok(r.s === 400, 'no se valida dos veces');

  console.log('Recordatorios y liquidación');
  await api('POST', `/api/expedientes/${ex}/limites`, { tipo: 'cobro_cliente', fecha_limite: mas(-1), monto: 100 });
  r = await api('GET', '/api/recordatorios', null, ag);
  ok(r.s === 200 && Array.isArray(r.j.recordatorios), 'lista de recordatorios (' + r.j.recordatorios.length + ')');
  if (r.j.recordatorios.length) {
    const pr = await api('POST', `/api/recordatorios/${r.j.recordatorios[0].id}/preparar`, {}, ag);
    ok(pr.s === 200 && pr.j.texto.includes('/r/') && pr.j.wa_url.startsWith('https://wa.me/'), 'mensaje de WhatsApp listo con enlace');
  }
  r = await api('POST', `/api/expedientes/${ex}/pagos`, { monto: 6300, metodo: 'efectivo' }, ag);
  ok(r.s === 201 && r.j.tipo === 'liquidacion' && r.j.resumen.saldo === 0, 'liquidación: saldo 0');
  d = (await api('GET', `/api/expedientes/${ex}`)).j;
  ok(d.estado === 'liquidado', 'estado liquidado');
  p = await api('GET', `/api/portal/${token}`, null, '');
  ok(p.j.voucher_bloqueado === false && p.j.documentos.voucher && p.j.servicios[0].confirmacion_proveedor === 'KR-77821', 'al liquidar se libera el voucher');
  rr = await api('GET', `/api/portal/${token}/documento/${p.j.documentos.voucher.id}`, null, '', true);
  ok(rr.status === 200, 'voucher descargable tras liquidar');
  const pagoLiq = r.j.id;

  console.log('Anulación, tablero y auditoría');
  r = await api('POST', `/api/pagos/${pagoLiq}/anular`, { motivo: 'Error de captura' }, ag);
  ok(r.s === 403, 'el agente no anula pagos');
  r = await api('POST', `/api/pagos/${pagoLiq}/anular`, { motivo: 'Error de captura' });
  ok(r.s === 200 && r.j.resumen.saldo === 6300, 'admin anula: vuelve el saldo');
  d = (await api('GET', `/api/expedientes/${ex}`)).j;
  ok(d.estado === 'parcial', 'estado regresa a parcial');
  rr = await api('GET', `/api/pagos/${pagoLiq}/recibo?token=${tok}`, null, '', true);
  require('fs').writeFileSync('/tmp/recibo_anulado.pdf', Buffer.from(await rr.arrayBuffer()));
  r = await api('GET', '/api/dashboard', null, ag);
  ok(r.s === 200 && r.j.ganancia_mes === undefined, 'tablero del agente sin ganancia');
  r = await api('GET', '/api/dashboard');
  ok(r.s === 200 && Array.isArray(r.j.ganancia_mes), 'tablero del admin con ganancia');
  r = await api('GET', '/api/auditoria?q=' + encodeURIComponent('cliente'));
  ok(r.s === 200 && r.j.length > 0, 'bitácora registra acciones del cliente');
  r = await api('POST', `/api/expedientes/${ex}/enlace/revocar`, {}, ag);
  p = await api('GET', `/api/portal/${token}`, null, '');
  ok(p.s === 404, 'enlace revocado deja de funcionar');
  r = await api('GET', '/api/respaldo');
  ok(r.s === 200 && r.j.expedientes.length > 0 && !JSON.stringify(r.j).includes('password_hash') && !JSON.stringify(r.j).includes('token_hash'), 'respaldo sin contraseñas ni tokens');

  console.log(`\n${n - fallos}/${n} pruebas correctas`);
  process.exit(fallos ? 1 : 0);
})().catch(e => { console.error(e); process.exit(2); });
