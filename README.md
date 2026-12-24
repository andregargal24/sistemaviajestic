# Viajestic · Sistema administrativo

Node.js + Express 5 + PostgreSQL, panel en JavaScript plano (sin build). Misma fórmula que Wonder Toys: un solo servicio en Railway, las tablas se crean solas al arrancar y los archivos (PDF) viven dentro de la base.

## Qué incluye
- **Clientes, operadores, expedientes** con servicios, pasajeros y cupón de descuento. El **hotel o proveedor del servicio no se registra antes**: se escribe su nombre al armar el expediente (el campo sugiere los nombres ya usados). Solo los operadores se dan de alta en Proveedores. Para dar un **descuento** se agrega un servicio de tipo *Descuento* (solo descripción y monto): resta al total del cliente, no tiene costo con ningún proveedor y por eso lo absorbe la comisión. El administrador también puede agregar un servicio *Cargo por tarjeta*: no cambia el total del cliente ni genera pagos a proveedor, solo se resta de la ganancia (los agentes no lo ven). El total se calcula con los servicios; el saldo sale siempre del libro de pagos.
- **Pagos con recibo PDF** (folio `REC-AAAA-0001`). El tipo (anticipo / abono / liquidación) se deduce solo. No se aceptan pagos mayores al saldo. Solo el administrador anula (queda marcado en el recibo y en la bitácora).
- **Contrato, voucher y cupón de servicio** en PDF, con versiones. Cláusulas editables en *Configuración*.
- **Comprobante en cada pago**: al registrar un pago se puede adjuntar la foto o el PDF de la transferencia, del efectivo entregado o del recibo (JPG, PNG, WEBP o PDF, máx. 5 MB; la foto del celular se reduce sola). También se adjunta o se ve después desde la tabla de pagos.
- **Pagos a proveedor** (solo administrador): caja aparte donde se registra lo que se paga a operadores y proveedores, con su comprobante. Se elige al operador registrado o se escribe el nombre (por ejemplo el hotel). Liga cada pago a un servicio y, si se quiere, a un time limit (lo marca como pagado; al anular el pago se reabre). No permite pagar más que el costo (precio − comisión). Lista general en el menú "Pagos a proveedor". Si un pago excede lo que falta pagar, se pide confirmar y el excedente queda como **saldo a favor** con ese proveedor (menú "Saldos a favor"): se puede aplicar a otra reserva solo si tiene servicios del mismo proveedor y la misma moneda; no se puede anular un pago cuyo saldo ya se aplicó (primero se anula la aplicación).
- **Time limits** (pagos a proveedores y cobros al cliente) con semáforo. Los cobros al cliente se marcan solos al registrar pagos. Calendario de cobros en N parcialidades.
- **Recordatorios de cobro**: lista de cobros que vencen en N días o ya vencieron; un clic arma el mensaje de WhatsApp con el enlace del cliente.
- **Magic links para reservas** (`/r/<token>`): el cliente ve su saldo, calendario de pagos, recibos y contrato, captura sus pasajeros y **acepta el contrato** (queda ligado a la versión del PDF, con fecha, IP y navegador).
- Usuarios `admin` / `agente`, bitácora completa, respaldo JSON.

### Roles
| | Agente | Admin |
|---|---|---|
| Expedientes, clientes, pagos, documentos, enlaces | ✔ | ✔ |
| Costos y ganancia | ✘ | ✔ |
| Anular pagos, pagos a proveedor, cupones, usuarios, bitácora, configuración, respaldo | ✘ | ✔ |

### Seguridad de los magic links
- Token aleatorio de 32 bytes; en la base solo se guarda su **hash** y una copia **cifrada** (AES-256-GCM con `JWT_SECRET`) para poder reenviar el mismo enlace.
- Expira (por omisión 30 días después del regreso) y se puede **revocar** o regenerar.
- El portal nunca muestra costos, ganancia ni proveedores; los documentos de identidad salen enmascarados (`••••678`).
- Voucher, cupones y claves de confirmación se liberan solo con el viaje **liquidado** (configurable).
- El cliente no sube pagos desde el enlace: los pagos los registra siempre un agente, que es quien genera el recibo.
- Límite de intentos por IP, `noindex`, `no-referrer` y `no-store`.
- La aceptación del contrato es un registro electrónico simple (nombre, fecha, IP), no una firma electrónica avanzada.

## Publicar en Railway
1. Sube esta carpeta a un repositorio nuevo de GitHub.
2. Railway: **New Project → Deploy from GitHub repo**.
3. En el mismo proyecto: **+ New → Database → Add PostgreSQL**.
4. En el servicio de la app → **Variables**:
   - `DATABASE_URL` = `${{Postgres.DATABASE_URL}}`
   - `ADMIN_PASSWORD` = contraseña inicial del usuario `admin` (solo se usa la primera vez)
   - `JWT_SECRET` = cadena larga aleatoria (**obligatoria en producción**: firma sesiones y cifra los magic links; si la cambias, los enlaces ya enviados se vuelven a generar al reenviarlos)
   - `PUBLIC_URL` = `https://tu-dominio` (base de los enlaces que reciben los clientes; si no, se usa el host de la petición)
5. **Settings → Networking → Generate Domain** (o conecta tu dominio).
6. Entra con `admin` y tu `ADMIN_PASSWORD`, y captura *Configuración → Datos del negocio* y revisa las cláusulas (son un borrador genérico: que las revise un abogado).
7. Activa los respaldos del servicio de Postgres en Railway.

## Cómo se suben los cambios
`git push` a `main` → Railway construye y publica solo. Si agregas columnas o tablas, edita el `ESQUEMA` de `db.js` con `CREATE TABLE IF NOT EXISTS` / `ALTER TABLE … ADD COLUMN IF NOT EXISTS`; se aplican al arrancar.

## Uso local
    npm install
    # necesitas un PostgreSQL y DATABASE_URL (ver .env.example)
    npm start            # http://localhost:3000
    BASE=http://localhost:3000 ADMIN_PASSWORD=... npm test   # prueba de punta a punta (60 comprobaciones)

Variables opcionales: `PORT`, `TZ_NEGOCIO` (por omisión `America/Mexico_City`), `PGSSL` (1 fuerza SSL, 0 lo desactiva).

## Pendiente / ideas
- Enviar recordatorios solos (WhatsApp Business API o correo): hoy son un clic del agente.
- Moneda: cada expediente es MXN o USD; no hay conversión.
- Si Railway deja de ser suficiente, los PDF pueden pasar a un bucket (R2/S3) sin cambiar el resto.
