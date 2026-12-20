// Importe en letra para recibos y contratos: 15,000.50 -> "QUINCE MIL PESOS 50/100 M.N."
const U = ['', 'UN', 'DOS', 'TRES', 'CUATRO', 'CINCO', 'SEIS', 'SIETE', 'OCHO', 'NUEVE'];
const E = ['DIEZ', 'ONCE', 'DOCE', 'TRECE', 'CATORCE', 'QUINCE', 'DIECISÉIS', 'DIECISIETE', 'DIECIOCHO', 'DIECINUEVE'];
const D = ['', '', 'VEINTE', 'TREINTA', 'CUARENTA', 'CINCUENTA', 'SESENTA', 'SETENTA', 'OCHENTA', 'NOVENTA'];
const V = ['VEINTE', 'VEINTIÚN', 'VEINTIDÓS', 'VEINTITRÉS', 'VEINTICUATRO', 'VEINTICINCO', 'VEINTISÉIS', 'VEINTISIETE', 'VEINTIOCHO', 'VEINTINUEVE'];
const C = ['', 'CIENTO', 'DOSCIENTOS', 'TRESCIENTOS', 'CUATROCIENTOS', 'QUINIENTOS', 'SEISCIENTOS', 'SETECIENTOS', 'OCHOCIENTOS', 'NOVECIENTOS'];

function menos100(n) {
  if (n < 10) return U[n];
  if (n < 20) return E[n - 10];
  if (n < 30) return V[n - 20];
  const d = Math.floor(n / 10), u = n % 10;
  return u ? `${D[d]} Y ${U[u]}` : D[d];
}
function menos1000(n) {
  if (n === 100) return 'CIEN';
  const c = Math.floor(n / 100), r = n % 100, p = [];
  if (c) p.push(C[c]);
  if (r) p.push(menos100(r));
  return p.join(' ');
}
function entero(n) {
  if (n === 0) return 'CERO';
  const mill = Math.floor(n / 1e6), mil = Math.floor((n % 1e6) / 1000), resto = n % 1000, p = [];
  if (mill) p.push(mill === 1 ? 'UN MILLÓN' : `${menos1000(mill)} MILLONES`);
  if (mil) p.push(mil === 1 ? 'MIL' : `${menos1000(mil)} MIL`);
  if (resto) p.push(menos1000(resto));
  return p.join(' ');
}
function importeEnLetra(monto, moneda = 'MXN') {
  const r = Math.round(monto * 100) / 100, ent = Math.floor(r), cts = Math.round((r - ent) * 100);
  const usd = moneda === 'USD';
  const unidad = usd ? (ent === 1 ? 'DÓLAR' : 'DÓLARES') : (ent === 1 ? 'PESO' : 'PESOS');
  const de = ent >= 1e6 && ent % 1e6 === 0 ? ' DE' : '';
  return `${entero(ent)}${de} ${unidad} ${String(cts).padStart(2, '0')}/100 ${usd ? 'USD' : 'M.N.'}`;
}
module.exports = { importeEnLetra };
