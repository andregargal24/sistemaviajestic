// Base de datos PostgreSQL de Viajestic (Railway: variable DATABASE_URL).
// Interfaz: db.get / db.all / db.run con parámetros $1, $2... (todo es asíncrono).
// Las transacciones usan AsyncLocalStorage: dentro de db.tx(async () => {...}) todas las consultas
// (incluida audit) usan automáticamente la misma conexión.
const { Pool, types } = require('pg');
const { AsyncLocalStorage } = require('async_hooks');
const bcrypt = require('bcryptjs');

types.setTypeParser(20, (v) => parseInt(v, 10));   // bigint (COUNT)
types.setTypeParser(1700, (v) => parseFloat(v));   // numeric -> número
types.setTypeParser(1082, (v) => v);               // date -> 'AAAA-MM-DD' (sin zona horaria)

const URL_DB = process.env.DATABASE_URL;
if (!URL_DB) {
  console.error('Falta la variable DATABASE_URL (cadena de conexión de PostgreSQL).');
  process.exit(1);
}
const usaSSL = process.env.PGSSL === '1' || (process.env.PGSSL !== '0' && /rlwy\.net|proxy|sslmode=require/.test(URL_DB));
const pool = new Pool({ connectionString: URL_DB, ssl: usaSSL ? { rejectUnauthorized: false } : undefined, max: 10 });
pool.on('error', (e) => console.error('Error en conexión de base de datos:', e.message));

const TZ = process.env.TZ_NEGOCIO || 'America/Mexico_City';
const als = new AsyncLocalStorage();
const ejecutor = () => als.getStore() || pool;

const db = {
  get: async (sql, p = []) => (await ejecutor().query(sql, p)).rows[0],
  all: async (sql, p = []) => (await ejecutor().query(sql, p)).rows,
  // INSERT sin RETURNING devuelve el id nuevo automáticamente
  run: async (sql, p = []) => {
    const ins = /^\s*INSERT\s+INTO/i.test(sql) && !/RETURNING/i.test(sql) && !/ON CONFLICT/i.test(sql);
    const r = await ejecutor().query(ins ? sql + ' RETURNING id' : sql, p);
    return { changes: r.rowCount, id: ins ? r.rows[0]?.id : undefined };
  },
  exec: (sql) => ejecutor().query(sql),
  pool,
};

// Ejecuta fn dentro de una transacción. Si lanza un error, se revierte todo.
db.tx = async function tx(fn) {
  if (als.getStore()) return fn(); // ya estamos en una transacción
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const out = await als.run(client, fn);
    await client.query('COMMIT');
    return out;
  } catch (e) {
    await client.query('ROLLBACK').catch(() => {});
    throw e;
  } finally { client.release(); }
};

const ESQUEMA = `
CREATE TABLE IF NOT EXISTS usuarios (
  id SERIAL PRIMARY KEY,
  usuario TEXT NOT NULL UNIQUE,
  nombre TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  rol TEXT NOT NULL CHECK (rol IN ('admin','agente')),
  activo BOOLEAN NOT NULL DEFAULT TRUE,
  creado_en TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS clientes (
  id SERIAL PRIMARY KEY,
  nombre TEXT NOT NULL,
  email TEXT, telefono TEXT, rfc TEXT,
  fecha_nacimiento DATE,
  notas TEXT,
  creado_en TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS proveedores (
  id SERIAL PRIMARY KEY,
  nombre TEXT NOT NULL,
  tipo TEXT NOT NULL DEFAULT 'otro',
  email TEXT, telefono TEXT, notas TEXT,
  activo BOOLEAN NOT NULL DEFAULT TRUE
);

CREATE TABLE IF NOT EXISTS cupones (
  id SERIAL PRIMARY KEY,
  codigo TEXT NOT NULL UNIQUE,
  tipo TEXT NOT NULL CHECK (tipo IN ('porcentaje','monto')),
  valor NUMERIC(12,2) NOT NULL CHECK (valor > 0),
  vigente_hasta DATE,
  usos_max INTEGER,
  usos INTEGER NOT NULL DEFAULT 0,
  activo BOOLEAN NOT NULL DEFAULT TRUE,
  creado_en TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS expedientes (
  id SERIAL PRIMARY KEY,
  folio TEXT NOT NULL UNIQUE,
  cliente_id INTEGER NOT NULL REFERENCES clientes(id),
  vendedor_id INTEGER REFERENCES usuarios(id),
  estado TEXT NOT NULL DEFAULT 'cotizacion' CHECK (estado IN ('cotizacion','confirmado','parcial','liquidado','cancelado')),
  destino TEXT NOT NULL,
  fecha_salida DATE NOT NULL,
  fecha_regreso DATE NOT NULL,
  adultos INTEGER NOT NULL DEFAULT 1,
  menores INTEGER NOT NULL DEFAULT 0,
  edades_menores INTEGER[] NOT NULL DEFAULT '{}',
  moneda TEXT NOT NULL DEFAULT 'MXN' CHECK (moneda IN ('MXN','USD')),
  total NUMERIC(12,2) NOT NULL DEFAULT 0,
  descuento NUMERIC(12,2) NOT NULL DEFAULT 0,
  cupon_id INTEGER REFERENCES cupones(id),
  notas TEXT,
  creado_en TIMESTAMPTZ NOT NULL DEFAULT now(),
  actualizado_en TIMESTAMPTZ NOT NULL DEFAULT now()
);
ALTER TABLE expedientes ADD COLUMN IF NOT EXISTS edades_menores INTEGER[] NOT NULL DEFAULT '{}';
CREATE INDEX IF NOT EXISTS idx_exp_cliente ON expedientes(cliente_id);
CREATE INDEX IF NOT EXISTS idx_exp_salida ON expedientes(fecha_salida);
CREATE INDEX IF NOT EXISTS idx_exp_estado ON expedientes(estado);

CREATE TABLE IF NOT EXISTS servicios (
  id SERIAL PRIMARY KEY,
  expediente_id INTEGER NOT NULL REFERENCES expedientes(id) ON DELETE CASCADE,
  proveedor_id INTEGER REFERENCES proveedores(id),
  tipo TEXT NOT NULL DEFAULT 'otro',
  descripcion TEXT,
  fecha_inicio DATE, fecha_fin DATE,
  confirmacion_proveedor TEXT,
  precio NUMERIC(12,2) NOT NULL DEFAULT 0,
  costo NUMERIC(12,2) NOT NULL DEFAULT 0
);
ALTER TABLE servicios ADD COLUMN IF NOT EXISTS operador_id INTEGER REFERENCES proveedores(id);
ALTER TABLE servicios ADD COLUMN IF NOT EXISTS comision_pct NUMERIC(5,2);
ALTER TABLE servicios ADD COLUMN IF NOT EXISTS pax INTEGER;
ALTER TABLE servicios ADD COLUMN IF NOT EXISTS precio_unitario NUMERIC(12,2);
ALTER TABLE servicios ADD COLUMN IF NOT EXISTS bebes INTEGER NOT NULL DEFAULT 0;
CREATE INDEX IF NOT EXISTS idx_serv_exp ON servicios(expediente_id);

CREATE TABLE IF NOT EXISTS pasajeros (
  id SERIAL PRIMARY KEY,
  expediente_id INTEGER NOT NULL REFERENCES expedientes(id) ON DELETE CASCADE,
  nombre TEXT NOT NULL,
  fecha_nacimiento DATE,
  documento TEXT,
  es_titular BOOLEAN NOT NULL DEFAULT FALSE
);
CREATE INDEX IF NOT EXISTS idx_pas_exp ON pasajeros(expediente_id);

-- Archivos (PDF generados y comprobantes del cliente) dentro de la base: Railway no conserva el disco.
CREATE TABLE IF NOT EXISTS archivos (
  id SERIAL PRIMARY KEY,
  nombre TEXT NOT NULL,
  mime TEXT NOT NULL,
  datos BYTEA NOT NULL,
  creado_en TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Libro de pagos: el saldo siempre se calcula (total - pagos vigentes), nunca se guarda.
CREATE TABLE IF NOT EXISTS pagos (
  id SERIAL PRIMARY KEY,
  expediente_id INTEGER NOT NULL REFERENCES expedientes(id),
  recibo TEXT NOT NULL UNIQUE,
  tipo TEXT NOT NULL CHECK (tipo IN ('anticipo','abono','liquidacion')),
  monto NUMERIC(12,2) NOT NULL CHECK (monto > 0),
  metodo TEXT NOT NULL CHECK (metodo IN ('transferencia','efectivo','tarjeta','deposito','cheque')),
  referencia TEXT,
  fecha DATE NOT NULL,
  anulado BOOLEAN NOT NULL DEFAULT FALSE,
  motivo_anulacion TEXT,
  anulado_por INTEGER REFERENCES usuarios(id),
  registrado_por INTEGER REFERENCES usuarios(id),
  creado_en TIMESTAMPTZ NOT NULL DEFAULT now()
);
ALTER TABLE pagos ADD COLUMN IF NOT EXISTS archivo_id INTEGER REFERENCES archivos(id);
-- El hotel (u otro proveedor del servicio) se escribe al armar el expediente: solo el nombre, sin registrarlo antes.
ALTER TABLE servicios ADD COLUMN IF NOT EXISTS proveedor_nombre TEXT;
ALTER TABLE servicios ADD COLUMN IF NOT EXISTS descuento NUMERIC(12,2) NOT NULL DEFAULT 0;
ALTER TABLE servicios ADD COLUMN IF NOT EXISTS gasto NUMERIC(12,2) NOT NULL DEFAULT 0;
CREATE INDEX IF NOT EXISTS idx_pagos_exp ON pagos(expediente_id);

-- Pagos que Viajestic hace a operadores y proveedores (el costo del viaje), con su comprobante.
CREATE TABLE IF NOT EXISTS pagos_proveedor (
  id SERIAL PRIMARY KEY,
  expediente_id INTEGER NOT NULL REFERENCES expedientes(id),
  proveedor_id INTEGER NOT NULL REFERENCES proveedores(id),
  servicio_id INTEGER REFERENCES servicios(id) ON DELETE SET NULL,
  limite_id INTEGER REFERENCES limites(id) ON DELETE SET NULL,
  monto NUMERIC(12,2) NOT NULL CHECK (monto > 0),
  metodo TEXT NOT NULL CHECK (metodo IN ('transferencia','efectivo','tarjeta','deposito','cheque')),
  referencia TEXT,
  fecha DATE NOT NULL,
  nota TEXT,
  archivo_id INTEGER REFERENCES archivos(id),
  anulado BOOLEAN NOT NULL DEFAULT FALSE,
  motivo_anulacion TEXT,
  anulado_por INTEGER REFERENCES usuarios(id),
  registrado_por INTEGER REFERENCES usuarios(id),
  creado_en TIMESTAMPTZ NOT NULL DEFAULT now()
);
ALTER TABLE pagos_proveedor ADD COLUMN IF NOT EXISTS beneficiario TEXT;
ALTER TABLE pagos_proveedor ALTER COLUMN proveedor_id DROP NOT NULL;
-- Saldo a favor: lo que se pagó de más a un proveedor queda como excedente y se puede aplicar a otra reserva del mismo proveedor.
ALTER TABLE pagos_proveedor ADD COLUMN IF NOT EXISTS excedente NUMERIC(12,2) NOT NULL DEFAULT 0;
ALTER TABLE pagos_proveedor ADD COLUMN IF NOT EXISTS saldo_origen_id INTEGER REFERENCES pagos_proveedor(id);
ALTER TABLE pagos_proveedor DROP CONSTRAINT IF EXISTS pagos_proveedor_metodo_check;
ALTER TABLE pagos_proveedor ADD CONSTRAINT pagos_proveedor_metodo_check CHECK (metodo IN ('transferencia','efectivo','tarjeta','deposito','cheque','saldo_favor'));
CREATE INDEX IF NOT EXISTS idx_pagprov_origen ON pagos_proveedor(saldo_origen_id);
CREATE INDEX IF NOT EXISTS idx_pagprov_exp ON pagos_proveedor(expediente_id);

-- Time limits: fechas límite de pago a proveedores y de cobro al cliente.
CREATE TABLE IF NOT EXISTS limites (
  id SERIAL PRIMARY KEY,
  expediente_id INTEGER NOT NULL REFERENCES expedientes(id) ON DELETE CASCADE,
  servicio_id INTEGER REFERENCES servicios(id) ON DELETE SET NULL,
  tipo TEXT NOT NULL CHECK (tipo IN ('anticipo_proveedor','liquidacion_proveedor','cobro_cliente')),
  fecha_limite DATE NOT NULL,
  monto NUMERIC(12,2) NOT NULL DEFAULT 0,
  estado TEXT NOT NULL DEFAULT 'pendiente' CHECK (estado IN ('pendiente','pagado','cancelado')),
  pagado_en TIMESTAMPTZ,
  pagado_por INTEGER REFERENCES usuarios(id),
  referencia_pago TEXT,
  ultimo_recordatorio TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS idx_lim_fecha ON limites(fecha_limite) WHERE estado = 'pendiente';
CREATE INDEX IF NOT EXISTS idx_lim_exp ON limites(expediente_id);

-- Documentos generados (contrato, voucher, cupón de servicio): cada regeneración es una versión nueva.
CREATE TABLE IF NOT EXISTS documentos (
  id SERIAL PRIMARY KEY,
  expediente_id INTEGER NOT NULL REFERENCES expedientes(id),
  tipo TEXT NOT NULL CHECK (tipo IN ('contrato','voucher','cupon')),
  version INTEGER NOT NULL DEFAULT 1,
  archivo_id INTEGER NOT NULL REFERENCES archivos(id),
  generado_por INTEGER REFERENCES usuarios(id),
  creado_en TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_doc_exp ON documentos(expediente_id);

CREATE TABLE IF NOT EXISTS clausulas (
  id SERIAL PRIMARY KEY,
  titulo TEXT NOT NULL,
  texto TEXT NOT NULL,
  orden INTEGER NOT NULL DEFAULT 0,
  activa BOOLEAN NOT NULL DEFAULT TRUE
);

-- Magic links: solo se guarda el hash del token (para buscar) y el token cifrado (para que el agente
-- pueda volver a mandar el mismo enlace por WhatsApp). Expiran y se pueden revocar.
CREATE TABLE IF NOT EXISTS enlaces (
  id SERIAL PRIMARY KEY,
  expediente_id INTEGER NOT NULL REFERENCES expedientes(id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL UNIQUE,
  token_cifrado TEXT NOT NULL,
  expira_en TIMESTAMPTZ NOT NULL,
  revocado BOOLEAN NOT NULL DEFAULT FALSE,
  creado_por INTEGER REFERENCES usuarios(id),
  creado_en TIMESTAMPTZ NOT NULL DEFAULT now(),
  ultimo_acceso TIMESTAMPTZ,
  accesos INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_enlaces_exp ON enlaces(expediente_id);

CREATE TABLE IF NOT EXISTS comprobantes (
  id SERIAL PRIMARY KEY,
  expediente_id INTEGER NOT NULL REFERENCES expedientes(id) ON DELETE CASCADE,
  enlace_id INTEGER REFERENCES enlaces(id) ON DELETE SET NULL,
  archivo_id INTEGER NOT NULL REFERENCES archivos(id),
  monto_declarado NUMERIC(12,2),
  referencia TEXT,
  estado TEXT NOT NULL DEFAULT 'pendiente' CHECK (estado IN ('pendiente','validado','rechazado')),
  nota TEXT,
  pago_id INTEGER REFERENCES pagos(id),
  revisado_por INTEGER REFERENCES usuarios(id),
  revisado_en TIMESTAMPTZ,
  creado_en TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_comp_estado ON comprobantes(estado);

-- Aceptación del contrato por el cliente desde su enlace (queda ligada a la versión exacta del documento).
CREATE TABLE IF NOT EXISTS aceptaciones (
  id SERIAL PRIMARY KEY,
  expediente_id INTEGER NOT NULL REFERENCES expedientes(id) ON DELETE CASCADE,
  documento_id INTEGER NOT NULL REFERENCES documentos(id),
  enlace_id INTEGER REFERENCES enlaces(id) ON DELETE SET NULL,
  nombre TEXT NOT NULL,
  ip TEXT, user_agent TEXT,
  creado_en TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS configuracion (
  clave TEXT PRIMARY KEY,
  valor TEXT
);

CREATE TABLE IF NOT EXISTS auditoria (
  id SERIAL PRIMARY KEY,
  usuario_id INTEGER REFERENCES usuarios(id),
  usuario_nombre TEXT,
  accion TEXT NOT NULL,
  entidad TEXT NOT NULL,
  entidad_id INTEGER,
  detalle TEXT,
  fecha TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_auditoria_fecha ON auditoria(fecha DESC);
`;

// Cláusulas iniciales: BORRADOR genérico. Que las revise un abogado y se editen desde el panel (Configuración).
const CLAUSULAS_INICIALES = [
  ['Objeto', 'LA AGENCIA se obliga a intermediar y gestionar, por cuenta de EL CLIENTE, la contratación de los servicios turísticos descritos en este contrato con los proveedores correspondientes (hoteles, líneas aéreas, transportistas y demás prestadores de servicios).'],
  ['Precio y forma de pago', 'EL CLIENTE se obliga a pagar el precio total indicado en las fechas señaladas en el calendario de pagos. La falta de pago en las fechas indicadas faculta a LA AGENCIA a liberar la reserva, y las cantidades ya pagadas se sujetarán a las políticas del proveedor.'],
  ['Cambios y cancelaciones', 'Cualquier cambio o cancelación debe solicitarse por escrito. Las penalidades, cargos y reembolsos aplicables serán los establecidos por cada proveedor en sus políticas y los que LA AGENCIA haya informado previamente por escrito a EL CLIENTE.'],
  ['Documentación de viaje', 'Es responsabilidad de EL CLIENTE contar con la documentación vigente necesaria para viajar (identificación oficial, pasaporte, visas, permisos para menores y requisitos sanitarios, en su caso). LA AGENCIA no será responsable por la negativa de abordaje o ingreso derivada de documentación incompleta o vencida.'],
  ['Responsabilidad', 'LA AGENCIA actúa como intermediaria; la prestación material de los servicios es responsabilidad de cada proveedor. LA AGENCIA dará seguimiento a las quejas de EL CLIENTE ante los proveedores, sin responder por hechos fuera de su control.'],
  ['Itinerarios y horarios', 'Los horarios, itinerarios y condiciones de los servicios pueden ser modificados por los proveedores. LA AGENCIA informará oportunamente a EL CLIENTE cualquier cambio de que tenga conocimiento.'],
  ['Datos personales', 'EL CLIENTE autoriza el tratamiento de sus datos personales y los de los pasajeros para la gestión de la reserva, conforme al aviso de privacidad de LA AGENCIA, que le fue puesto a su disposición.'],
  ['Jurisdicción', 'Para la interpretación y cumplimiento de este contrato, las partes se someten a las leyes aplicables y a los tribunales competentes de la ciudad indicada en este documento, renunciando a cualquier otro fuero que pudiera corresponderles.'],
];

const CONFIG_INICIAL = [
  ['negocio_nombre', 'VIAJESTIC'], ['negocio_razon_social', 'Razón social de Viajestic'], ['negocio_rfc', ''],
  ['negocio_direccion', ''], ['negocio_telefono', ''], ['negocio_whatsapp', ''], ['negocio_email', ''],
  ['negocio_ciudad', 'San Luis Potosí, S.L.P.'], ['folio_prefijo', 'VJ'],
  ['dias_aviso_cobro', '3'],        // cuántos días antes del límite aparece un cobro en Recordatorios
  ['dias_vigencia_enlace', '30'],   // el enlace del cliente vence N días después del regreso del viaje
  ['comision_default', '16'],       // % de comisión que se aplica por omisión para calcular el costo de cada servicio
  ['voucher_requiere_liquidacion', '1'], // el cliente solo ve voucher y cupón desde su enlace si ya liquidó
];

async function seed() {
  if (!(await db.get('SELECT COUNT(*)::int c FROM clausulas')).c) {
    for (const [i, [t, x]] of CLAUSULAS_INICIALES.entries())
      await db.run('INSERT INTO clausulas (titulo, texto, orden) VALUES ($1,$2,$3)', [t, x, (i + 1) * 10]);
  }
  if (!(await db.get('SELECT COUNT(*)::int c FROM usuarios')).c) {
    const pass = process.env.ADMIN_PASSWORD || 'viajestic2026';
    await db.run('INSERT INTO usuarios (usuario,nombre,password_hash,rol) VALUES ($1,$2,$3,$4)',
      ['admin', 'Administrador', bcrypt.hashSync(pass, 10), 'admin']);
    console.log(`Usuario inicial creado: admin / ${process.env.ADMIN_PASSWORD ? '(ADMIN_PASSWORD)' : pass}  -> cámbiala al entrar.`);
  }
  for (const [k, v] of CONFIG_INICIAL)
    await db.run('INSERT INTO configuracion (clave,valor) VALUES ($1,$2) ON CONFLICT DO NOTHING', [k, v]);
}

// Crea tablas y datos iniciales. Se llama una vez al arrancar.
let _init;
function init() {
  if (!_init) _init = (async () => {
    // advisory lock: evita carreras si Railway arranca dos instancias a la vez
    const c = await pool.connect();
    try { await c.query('SELECT pg_advisory_lock(7420002)'); await c.query(ESQUEMA); await als.run(c, seed); }
    finally { await c.query('SELECT pg_advisory_unlock(7420002)').catch(() => {}); c.release(); }
  })();
  return _init;
}

async function audit(user, accion, entidad, entidad_id, detalle) {
  await db.run('INSERT INTO auditoria (usuario_id,usuario_nombre,accion,entidad,entidad_id,detalle) VALUES ($1,$2,$3,$4,$5,$6)',
    [user ? user.id : null, user ? user.nombre : null, accion, entidad, entidad_id ?? null,
      typeof detalle === 'string' ? detalle : JSON.stringify(detalle ?? null)]);
}

const hoy = () => new Date().toLocaleDateString('sv-SE', { timeZone: TZ }); // AAAA-MM-DD en la zona del negocio
const SISTEMA = { id: null, nombre: 'Sistema' };

async function config() {
  const c = {};
  (await db.all('SELECT clave, valor FROM configuracion')).forEach(r => { c[r.clave] = r.valor; });
  return c;
}

module.exports = { db, audit, init, hoy, config, SISTEMA, TZ };
