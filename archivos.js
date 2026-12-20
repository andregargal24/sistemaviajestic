// Archivos guardados en la base de datos (PDF generados y comprobantes del cliente).
const { db } = require('./db');
async function guardarArchivo(nombre, mime, buf) {
  return (await db.run('INSERT INTO archivos (nombre, mime, datos) VALUES ($1,$2,$3)', [nombre, mime, buf])).id;
}
const leerArchivo = (id) => db.get('SELECT nombre, mime, datos FROM archivos WHERE id = $1', [id]);
module.exports = { guardarArchivo, leerArchivo };
