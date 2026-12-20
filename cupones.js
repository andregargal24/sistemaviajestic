// Cupones de descuento (los administra el administrador; los agentes los aplican a un expediente por código).
const { db, audit } = require('./db');
const { txt, esFecha } = require('./util');

function mount(app, { auth, soloAdmin }) {
  app.get('/api/cupones', auth, soloAdmin, async (req, res) =>
    res.json(await db.all('SELECT * FROM cupones ORDER BY activo DESC, id DESC')));

  const leer = (b) => {
    const codigo = txt(b.codigo) && txt(b.codigo).toUpperCase().replace(/\s+/g, '');
    const valor = Number(b.valor);
    if (!codigo) return { error: 'Captura el código del cupón' };
    if (!['porcentaje', 'monto'].includes(b.tipo)) return { error: 'Elige si es porcentaje o monto' };
    if (!(valor > 0) || (b.tipo === 'porcentaje' && valor > 100)) return { error: 'El valor no es válido' };
    if (b.vigente_hasta && !esFecha(b.vigente_hasta)) return { error: 'Fecha de vigencia no válida' };
    const usosMax = b.usos_max === '' || b.usos_max == null ? null : Math.max(1, parseInt(b.usos_max, 10) || 1);
    return { v: [codigo, b.tipo, valor, b.vigente_hasta || null, usosMax, b.activo === undefined ? true : !!b.activo] };
  };

  app.post('/api/cupones', auth, soloAdmin, async (req, res) => {
    const { error, v } = leer(req.body || {});
    if (error) return res.status(400).json({ error });
    try {
      const r = await db.run('INSERT INTO cupones (codigo,tipo,valor,vigente_hasta,usos_max,activo) VALUES ($1,$2,$3,$4,$5,$6)', v);
      await audit(req.user, 'crear', 'cupon', r.id, v[0]);
      res.status(201).json({ id: r.id });
    } catch (e) { res.status(400).json({ error: e.code === '23505' ? 'Ya existe un cupón con ese código' : 'No se pudo crear' }); }
  });

  app.put('/api/cupones/:id', auth, soloAdmin, async (req, res) => {
    const { error, v } = leer(req.body || {});
    if (error) return res.status(400).json({ error });
    try {
      const r = await db.run('UPDATE cupones SET codigo=$1,tipo=$2,valor=$3,vigente_hasta=$4,usos_max=$5,activo=$6 WHERE id=$7', [...v, req.params.id]);
      if (!r.changes) return res.status(404).json({ error: 'Cupón no encontrado' });
      await audit(req.user, 'modificar', 'cupon', Number(req.params.id), v[0]);
      res.json({ ok: true });
    } catch (e) { res.status(400).json({ error: e.code === '23505' ? 'Ya existe un cupón con ese código' : 'No se pudo guardar' }); }
  });
}
module.exports = { mount };
