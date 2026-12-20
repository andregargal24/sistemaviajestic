// Archivos guardados en la base de datos (PDF generados y comprobantes de pago).
const { db } = require('./db');
async function guardarArchivo(nombre, mime, buf) {
  return (await db.run('INSERT INTO archivos (nombre, mime, datos) VALUES ($1,$2,$3)', [nombre, mime, buf])).id;
}
const leerArchivo = (id) => db.get('SELECT nombre, mime, datos FROM archivos WHERE id = $1', [id]);

// Firma de archivos permitidos (no se confía en el tipo que declara el navegador)
function tipoReal(buf) {
  if (buf.length < 12) return null;
  if (buf.subarray(0, 4).toString('latin1') === '%PDF') return 'application/pdf';
  if (buf[0] === 0xff && buf[1] === 0xd8) return 'image/jpeg';
  if (buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png';
  if (buf.subarray(0, 4).toString('latin1') === 'RIFF' && buf.subarray(8, 12).toString('latin1') === 'WEBP') return 'image/webp';
  return null;
}
const EXT = { 'application/pdf': 'pdf', 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' };

// Valida un adjunto { datos: base64 } de un comprobante y lo deja listo para guardar. Lanza un error público si no sirve.
function leerAdjunto(adj) {
  const falla = (error) => { throw Object.assign(new Error(error), { status: 400, publico: true }); };
  const base64 = String((adj && adj.datos) || '').replace(/^data:[^;]+;base64,/, '');
  const buf = Buffer.from(base64, 'base64');
  if (!buf.length) falla('Adjunta la foto o el PDF del comprobante');
  if (buf.length > 5 * 1024 * 1024) falla('El archivo pesa más de 5 MB');
  const mime = tipoReal(buf);
  if (!mime) falla('Solo se aceptan imágenes (JPG, PNG, WEBP) o PDF');
  return { buf, mime, ext: EXT[mime] };
}
module.exports = { guardarArchivo, leerArchivo, tipoReal, EXT, leerAdjunto };
