const express = require('express');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const crypto = require('crypto');
const path = require('path');
const { db, audit, init, hoy, config } = require('./db');
const { txt } = require('./util');

const app = express();
app.use(require('compression')()); // comprime HTML, JS, CSS y JSON: la página carga bastante más rápido
app.use(express.json({ limit: '8mb' })); // los comprobantes llegan como base64
app.set('trust proxy', 1); // Railway pone un proxy delante: así req.ip es la IP real del visitante

// Secreto: variable JWT_SECRET o, si no existe, uno generado y guardado en la base de datos.
// Firma las sesiones y cifra los magic links. En producción conviene fijar JWT_SECRET en Railway.
let SECRET = process.env.JWT_SECRET;
async function cargarSecreto() {
  if (!SECRET) {
    await db.run("INSERT INTO configuracion (clave, valor) VALUES ('jwt_secret', $1) ON CONFLICT DO NOTHING", [crypto.randomBytes(48).toString('hex')]);
    SECRET = (await db.get("SELECT valor FROM configuracion WHERE clave = 'jwt_secret'")).valor;
  }
  app.locals.secret = SECRET;
}

// ---------- Auth ----------
const intentos = new Map(); // limitador simple contra fuerza bruta
const bloqueado = (ip) => { const r = intentos.get(ip); return r && r.n >= 8 && Date.now() - r.t < 10 * 60 * 1000; };
const pub = (u) => ({ id: u.id, usuario: u.usuario, nombre: u.nombre, rol: u.rol });

app.post('/api/login', async (req, res) => {
  const ip = req.ip;
  if (bloqueado(ip)) return res.status(429).json({ error: 'Demasiados intentos. Espera unos minutos.' });
  const { usuario, password } = req.body || {};
  const u = await db.get('SELECT * FROM usuarios WHERE usuario = $1 AND activo', [String(usuario || '').trim()]);
  if (!u || !bcrypt.compareSync(String(password || ''), u.password_hash)) {
    const r = intentos.get(ip) || { n: 0, t: Date.now() };
    intentos.set(ip, { n: r.n + 1, t: Date.now() });
    return res.status(401).json({ error: 'Usuario o contraseña incorrectos' });
  }
  intentos.delete(ip);
  const token = jwt.sign({ id: u.id }, SECRET, { expiresIn: '12h' });
  await audit(u, 'login', 'usuario', u.id, null);
  res.json({ token, usuario: pub(u) });
});

async function auth(req, res, next) {
  try {
    // El token viaja en el encabezado; los PDF se abren en pestaña nueva y usan ?token=
    const h = (req.headers.authorization || '').replace(/^Bearer /, '') || String(req.query.token || '');
    const { id } = jwt.verify(h, SECRET);
    const u = await db.get('SELECT * FROM usuarios WHERE id = $1 AND activo', [id]);
    if (!u) throw new Error('inactivo');
    req.user = u;
    next();
  } catch {
    res.status(401).json({ error: 'Sesión no válida' });
  }
}
const soloAdmin = (req, res, next) => req.user.rol === 'admin' ? next() : res.status(403).json({ error: 'Solo el administrador puede hacer esto' });
const ctx = { auth, soloAdmin, app };

app.get('/api/me', auth, (req, res) => res.json(pub(req.user)));

app.post('/api/me/password', auth, async (req, res) => {
  const { actual, nueva } = req.body || {};
  if (!bcrypt.compareSync(String(actual || ''), req.user.password_hash)) return res.status(400).json({ error: 'La contraseña actual no es correcta' });
  if (!nueva || String(nueva).length < 8) return res.status(400).json({ error: 'La nueva contraseña debe tener al menos 8 caracteres' });
  await db.run('UPDATE usuarios SET password_hash = $1 WHERE id = $2', [bcrypt.hashSync(String(nueva), 10), req.user.id]);
  await audit(req.user, 'modificar', 'usuario', req.user.id, 'Cambio de contraseña');
  res.json({ ok: true });
});

// ---------- Usuarios (solo administrador) ----------
app.get('/api/usuarios', auth, soloAdmin, async (req, res) =>
  res.json(await db.all('SELECT id, usuario, nombre, rol, activo, creado_en FROM usuarios ORDER BY id')));

app.post('/api/usuarios', auth, soloAdmin, async (req, res) => {
  const { usuario, nombre, password, rol } = req.body || {};
  if (!txt(usuario) || !txt(nombre) || !password || !['admin', 'agente'].includes(rol)) return res.status(400).json({ error: 'Completa usuario, nombre, contraseña y rol' });
  if (String(password).length < 8) return res.status(400).json({ error: 'La contraseña debe tener al menos 8 caracteres' });
  try {
    const r = await db.run('INSERT INTO usuarios (usuario,nombre,password_hash,rol) VALUES ($1,$2,$3,$4)', [String(usuario).trim(), String(nombre).trim(), bcrypt.hashSync(String(password), 10), rol]);
    await audit(req.user, 'crear', 'usuario', r.id, `${usuario} (${rol})`);
    res.status(201).json({ id: r.id });
  } catch (e) {
    res.status(400).json({ error: e.code === '23505' ? 'Ese usuario ya existe' : 'No se pudo crear el usuario' });
  }
});

app.put('/api/usuarios/:id', auth, soloAdmin, async (req, res) => {
  const id = Number(req.params.id);
  const u = await db.get('SELECT * FROM usuarios WHERE id = $1', [id]);
  if (!u) return res.status(404).json({ error: 'Usuario no encontrado' });
  const { nombre, rol, activo, password } = req.body || {};
  const nuevoRol = rol ?? u.rol;
  const nuevoActivo = activo === undefined ? u.activo : !!activo;
  if (!['admin', 'agente'].includes(nuevoRol)) return res.status(400).json({ error: 'Rol no válido' });
  if (id === req.user.id && (nuevoRol !== 'admin' || !nuevoActivo)) return res.status(400).json({ error: 'No puedes quitarte el acceso de administrador a ti mismo' });
  if (password && String(password).length < 8) return res.status(400).json({ error: 'La contraseña debe tener al menos 8 caracteres' });
  await db.run('UPDATE usuarios SET nombre = $1, rol = $2, activo = $3 WHERE id = $4', [txt(nombre) ?? u.nombre, nuevoRol, nuevoActivo, id]);
  if (password) await db.run('UPDATE usuarios SET password_hash = $1 WHERE id = $2', [bcrypt.hashSync(String(password), 10), id]);
  await audit(req.user, 'modificar', 'usuario', id, { rol: nuevoRol, activo: nuevoActivo, password: !!password });
  res.json({ ok: true });
});

// ---------- Auditoría (solo administrador) ----------
app.get('/api/auditoria', auth, soloAdmin, async (req, res) => {
  const limit = Math.min(Number(req.query.limit) || 100, 500);
  const { entidad, usuario_id, accion, desde, hasta, q } = req.query;
  const w = [], p = [];
  const add = (cond, v) => { p.push(v); w.push(cond.replace('?', '$' + p.length)); };
  if (entidad) add('entidad = ?', entidad);
  if (usuario_id) add('usuario_id = ?', Number(usuario_id));
  if (accion) add('accion = ?', accion);
  if (desde) add("(fecha AT TIME ZONE 'America/Mexico_City')::date >= ?", desde);
  if (hasta) add("(fecha AT TIME ZONE 'America/Mexico_City')::date <= ?", hasta);
  if (q) add('detalle ILIKE ?', `%${q}%`);
  p.push(limit);
  res.json(await db.all(`SELECT * FROM auditoria ${w.length ? 'WHERE ' + w.join(' AND ') : ''} ORDER BY id DESC LIMIT $${p.length}`, p));
});

// ---------- Configuración y cláusulas (solo administrador) ----------
const CLAVES_CONFIG = ['negocio_nombre', 'negocio_razon_social', 'negocio_rfc', 'negocio_direccion', 'negocio_telefono', 'negocio_whatsapp',
  'negocio_email', 'negocio_ciudad', 'folio_prefijo', 'dias_aviso_cobro', 'dias_vigencia_enlace', 'voucher_requiere_liquidacion', 'comision_default'];
app.get('/api/configuracion', auth, async (req, res) => {
  const c = await config();
  res.json(Object.fromEntries(CLAVES_CONFIG.filter(k => k !== 'comision_default' || req.user.rol === 'admin').map(k => [k, c[k] ?? ''])));
});
app.put('/api/configuracion', auth, soloAdmin, async (req, res) => {
  const b = req.body || {};
  if (b.comision_default !== undefined && !(Number(b.comision_default) >= 0 && Number(b.comision_default) < 100)) return res.status(400).json({ error: 'La comisión debe estar entre 0 y 99.99 %' });
  for (const k of CLAVES_CONFIG) {
    if (b[k] === undefined) continue;
    await db.run('INSERT INTO configuracion (clave, valor) VALUES ($1,$2) ON CONFLICT (clave) DO UPDATE SET valor = excluded.valor', [k, String(b[k]).trim()]);
  }
  await audit(req.user, 'modificar', 'configuracion', null, 'Datos del negocio y parámetros');
  res.json({ ok: true });
});
app.get('/api/clausulas', auth, soloAdmin, async (req, res) => res.json(await db.all('SELECT * FROM clausulas ORDER BY orden, id')));
app.post('/api/clausulas', auth, soloAdmin, async (req, res) => {
  const { titulo, texto, orden } = req.body || {};
  if (!txt(titulo) || !txt(texto)) return res.status(400).json({ error: 'Captura título y texto' });
  const r = await db.run('INSERT INTO clausulas (titulo, texto, orden) VALUES ($1,$2,$3)', [txt(titulo), txt(texto), Number(orden) || 999]);
  await audit(req.user, 'crear', 'clausula', r.id, titulo);
  res.status(201).json({ id: r.id });
});
app.put('/api/clausulas/:id', auth, soloAdmin, async (req, res) => {
  const { titulo, texto, orden, activa } = req.body || {};
  const c = await db.get('SELECT * FROM clausulas WHERE id = $1', [req.params.id]);
  if (!c) return res.status(404).json({ error: 'Cláusula no encontrada' });
  await db.run('UPDATE clausulas SET titulo = $1, texto = $2, orden = $3, activa = $4 WHERE id = $5',
    [txt(titulo) ?? c.titulo, txt(texto) ?? c.texto, orden === undefined ? c.orden : Number(orden), activa === undefined ? c.activa : !!activa, c.id]);
  await audit(req.user, 'modificar', 'clausula', c.id, c.titulo);
  res.json({ ok: true });
});
app.delete('/api/clausulas/:id', auth, soloAdmin, async (req, res) => {
  await db.run('DELETE FROM clausulas WHERE id = $1', [req.params.id]);
  await audit(req.user, 'eliminar', 'clausula', Number(req.params.id), null);
  res.json({ ok: true });
});

// ---------- Respaldo (solo administrador) ----------
// JSON con todas las tablas (sin archivos ni contraseñas ni tokens). Railway también respalda la base.
const TABLAS_RESPALDO = ['clientes', 'proveedores', 'cupones', 'expedientes', 'servicios', 'pasajeros', 'pagos', 'pagos_proveedor', 'limites', 'documentos', 'clausulas', 'comprobantes', 'aceptaciones', 'auditoria'];
app.get('/api/respaldo', auth, soloAdmin, async (req, res) => {
  const out = { generado: new Date().toISOString(), version: 1 };
  for (const t of TABLAS_RESPALDO) out[t] = await db.all(`SELECT * FROM ${t} ORDER BY 1`);
  out.usuarios = (await db.all('SELECT id, usuario, nombre, rol, activo, creado_en FROM usuarios ORDER BY id'));
  out.configuracion = await db.all("SELECT clave, valor FROM configuracion WHERE clave != 'jwt_secret'");
  await audit(req.user, 'respaldo', 'sistema', null, 'Descarga de respaldo');
  res.set({ 'Content-Type': 'application/json', 'Content-Disposition': `attachment; filename="viajestic-respaldo-${hoy()}.json"` }).send(JSON.stringify(out));
});

// ---------- Módulos ----------
require('./catalogo').mount(app, ctx);      // clientes y proveedores
require('./expedientes').mount(app, ctx);   // expedientes, servicios, pasajeros, time limits, cupón aplicado
require('./cupones').mount(app, ctx);       // cupones de descuento (admin)
require('./pagos').mount(app, ctx);         // pagos, recibos, anulación
require('./pagosproveedor').mount(app, ctx); // pagos a operadores y proveedores con comprobante (admin)
require('./documentos').mount(app, ctx);    // contrato, voucher, cupón de servicio
require('./enlaces').mount(app, ctx);       // magic links, comprobantes, portal del cliente
require('./recordatorios').mount(app, ctx); // cobros por recordar + dashboard

// ---------- Estáticos ----------
app.get('/r/:token', (req, res) => { // portal del cliente: nunca indexar ni cachear
  res.set({ 'X-Robots-Tag': 'noindex, nofollow', 'Referrer-Policy': 'no-referrer', 'Cache-Control': 'no-store' });
  res.sendFile(path.join(__dirname, 'public', 'portal.html'));
});
app.use(express.static(path.join(__dirname, 'public'), { setHeaders: (res, ruta) => res.set('Cache-Control', ruta.endsWith('logo.png') ? 'public, max-age=86400' : 'no-cache') }));
app.get('/salud', async (req, res) => { try { await db.get('SELECT 1'); res.send('ok'); } catch { res.status(500).send('sin base de datos'); } });
app.use('/api', (req, res) => res.status(404).json({ error: 'No encontrado' }));
app.use((err, req, res, next) => { // errores no controlados (Express 5 envía aquí las promesas rechazadas)
  console.error(err);
  if (res.headersSent) return next(err);
  res.status(500).json({ error: 'Error interno del servidor' });
});

const PORT = process.env.PORT || 3000;
if (require.main === module) {
  init().then(cargarSecreto).then(() => {
    app.listen(PORT, '0.0.0.0', () => console.log(`Viajestic en http://localhost:${PORT}`));
  }).catch((e) => { console.error('No se pudo iniciar:', e); process.exit(1); });
}
module.exports = app;
