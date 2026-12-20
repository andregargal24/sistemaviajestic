// Clientes y proveedores.
const { db, audit } = require('./db');
const { txt, esFecha } = require('./util');

const TIPOS_PROV = ['operador', 'hotel', 'vuelo', 'traslado', 'tour', 'charter', 'circuito', 'paquete', 'seguro', 'otro'];

function mount(app, { auth, soloAdmin }) {
  // ----- Clientes -----
  app.get('/api/clientes', auth, async (req, res) => {
    const q = txt(req.query.q);
    const p = [], w = [];
    if (q) { p.push(`%${q}%`); w.push(`(c.nombre ILIKE $1 OR c.telefono ILIKE $1 OR c.email ILIKE $1)`); }
    res.json(await db.all(
      `SELECT c.*, (SELECT COUNT(*)::int FROM expedientes e WHERE e.cliente_id = c.id) expedientes
       FROM clientes c ${w.length ? 'WHERE ' + w.join(' AND ') : ''} ORDER BY c.nombre LIMIT 500`, p));
  });

  app.get('/api/clientes/:id', auth, async (req, res) => {
    const c = await db.get('SELECT * FROM clientes WHERE id = $1', [req.params.id]);
    if (!c) return res.status(404).json({ error: 'Cliente no encontrado' });
    c.expedientes = await db.all('SELECT id, folio, destino, fecha_salida, estado FROM expedientes WHERE cliente_id = $1 ORDER BY fecha_salida DESC', [c.id]);
    res.json(c);
  });

  const leerCliente = (b) => {
    const nombre = txt(b.nombre);
    if (!nombre) return { error: 'Captura el nombre del cliente' };
    if (b.fecha_nacimiento && !esFecha(b.fecha_nacimiento)) return { error: 'Fecha de nacimiento no válida' };
    return { v: [nombre, txt(b.email), txt(b.telefono), txt(b.rfc) && txt(b.rfc).toUpperCase(), b.fecha_nacimiento || null, txt(b.notas)] };
  };

  app.post('/api/clientes', auth, async (req, res) => {
    const { error, v } = leerCliente(req.body || {});
    if (error) return res.status(400).json({ error });
    const r = await db.run('INSERT INTO clientes (nombre,email,telefono,rfc,fecha_nacimiento,notas) VALUES ($1,$2,$3,$4,$5,$6)', v);
    await audit(req.user, 'crear', 'cliente', r.id, v[0]);
    res.status(201).json({ id: r.id });
  });

  app.put('/api/clientes/:id', auth, async (req, res) => {
    const { error, v } = leerCliente(req.body || {});
    if (error) return res.status(400).json({ error });
    const r = await db.run('UPDATE clientes SET nombre=$1,email=$2,telefono=$3,rfc=$4,fecha_nacimiento=$5,notas=$6 WHERE id=$7', [...v, req.params.id]);
    if (!r.changes) return res.status(404).json({ error: 'Cliente no encontrado' });
    await audit(req.user, 'modificar', 'cliente', Number(req.params.id), v[0]);
    res.json({ ok: true });
  });

  app.delete('/api/clientes/:id', auth, soloAdmin, async (req, res) => {
    const n = (await db.get('SELECT COUNT(*)::int c FROM expedientes WHERE cliente_id = $1', [req.params.id])).c;
    if (n) return res.status(400).json({ error: 'El cliente tiene expedientes; no se puede eliminar' });
    await db.run('DELETE FROM clientes WHERE id = $1', [req.params.id]);
    await audit(req.user, 'eliminar', 'cliente', Number(req.params.id), null);
    res.json({ ok: true });
  });

  // ----- Proveedores -----
  app.get('/api/proveedores', auth, async (req, res) =>
    res.json(await db.all('SELECT * FROM proveedores ORDER BY activo DESC, nombre')));

  const leerProv = (b) => {
    const nombre = txt(b.nombre);
    if (!nombre) return { error: 'Captura el nombre del proveedor' };
    const tipo = TIPOS_PROV.includes(b.tipo) ? b.tipo : 'otro';
    return { v: [nombre, tipo, txt(b.email), txt(b.telefono), txt(b.notas), b.activo === undefined ? true : !!b.activo] };
  };

  app.post('/api/proveedores', auth, async (req, res) => {
    const { error, v } = leerProv(req.body || {});
    if (error) return res.status(400).json({ error });
    const r = await db.run('INSERT INTO proveedores (nombre,tipo,email,telefono,notas,activo) VALUES ($1,$2,$3,$4,$5,$6)', v);
    await audit(req.user, 'crear', 'proveedor', r.id, v[0]);
    res.status(201).json({ id: r.id });
  });

  app.put('/api/proveedores/:id', auth, async (req, res) => {
    const { error, v } = leerProv(req.body || {});
    if (error) return res.status(400).json({ error });
    const r = await db.run('UPDATE proveedores SET nombre=$1,tipo=$2,email=$3,telefono=$4,notas=$5,activo=$6 WHERE id=$7', [...v, req.params.id]);
    if (!r.changes) return res.status(404).json({ error: 'Proveedor no encontrado' });
    await audit(req.user, 'modificar', 'proveedor', Number(req.params.id), v[0]);
    res.json({ ok: true });
  });
}

module.exports = { mount, TIPOS_PROV };
