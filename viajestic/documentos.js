// Contrato, voucher y cupón de servicio. Cada generación guarda una versión nueva (el PDF queda tal cual).
const { db, audit } = require('./db');
const { contratoPDF, voucherPDF, cuponPDF } = require('./pdf');
const { guardarArchivo } = require('./archivos');

const GENERADORES = { contrato: contratoPDF, voucher: voucherPDF, cupon: cuponPDF };
const NOMBRES = { contrato: 'Contrato', voucher: 'Voucher', cupon: 'Cupon-de-servicio' };

// Genera y guarda una versión nueva. Lo usa el panel (y el portal solo lee las ya generadas).
async function generarDocumento(user, expedienteId, tipo) {
  const e = await db.get('SELECT folio FROM expedientes WHERE id = $1', [expedienteId]);
  return db.tx(async () => {
    const version = (await db.get('SELECT COALESCE(MAX(version),0)::int v FROM documentos WHERE expediente_id = $1 AND tipo = $2', [expedienteId, tipo])).v + 1;
    const pdf = await GENERADORES[tipo](expedienteId, version);
    const archivoId = await guardarArchivo(`${NOMBRES[tipo]}-${e.folio}-v${version}.pdf`, 'application/pdf', pdf);
    const r = await db.run('INSERT INTO documentos (expediente_id, tipo, version, archivo_id, generado_por) VALUES ($1,$2,$3,$4,$5)', [expedienteId, tipo, version, archivoId, user ? user.id : null]);
    await audit(user, 'crear', 'expediente', expedienteId, `${e.folio}: ${NOMBRES[tipo]} versión ${version}`);
    return { id: r.id, version };
  });
}

function mount(app, { auth }) {
  app.post('/api/expedientes/:id/documentos', auth, async (req, res) => {
    const tipo = req.body && req.body.tipo;
    if (!GENERADORES[tipo]) return res.status(400).json({ error: 'Tipo de documento no válido' });
    const e = await db.get('SELECT id FROM expedientes WHERE id = $1', [req.params.id]);
    if (!e) return res.status(404).json({ error: 'Expediente no encontrado' });
    if (!(await db.get('SELECT 1 FROM servicios WHERE expediente_id = $1', [e.id]))) return res.status(400).json({ error: 'Agrega al menos un servicio antes de generar documentos' });
    res.status(201).json(await generarDocumento(req.user, e.id, tipo));
  });

  app.get('/api/documentos/:id', auth, async (req, res) => {
    const d = await db.get('SELECT a.nombre, a.mime, a.datos FROM documentos d JOIN archivos a ON a.id = d.archivo_id WHERE d.id = $1', [req.params.id]);
    if (!d) return res.status(404).json({ error: 'Documento no encontrado' });
    res.set({ 'Content-Type': d.mime, 'Content-Disposition': `inline; filename="${d.nombre}"` }).send(d.datos);
  });
}
module.exports = { mount, generarDocumento };
