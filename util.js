// Utilidades comunes: validación de entradas y formatos.
const txt = (v) => { const s = (v ?? '').toString().trim(); return s === '' ? null : s; };
const r2 = (n) => Math.round((Number(n) + Number.EPSILON) * 100) / 100;
const esFecha = (s) => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s) && !isNaN(Date.parse(s + 'T12:00:00Z'));
const fechaONull = (s) => (s === undefined || s === null || s === '' ? null : s);
const entero = (v, def = 0) => { const n = parseInt(v, 10); return Number.isFinite(n) && n >= 0 ? n : def; };
const dinero = (n, moneda = 'MXN') => new Intl.NumberFormat('es-MX', { style: 'currency', currency: moneda }).format(Number(n) || 0);
const MESES = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];
const fechaLarga = (f) => { if (!f) return '—'; const [y, m, d] = String(f).slice(0, 10).split('-').map(Number); return `${d} de ${MESES[m - 1]} de ${y}`; };
const fechaCorta = (f) => { if (!f) return '—'; const [y, m, d] = String(f).slice(0, 10).split('-'); return `${d}/${m}/${y}`; };
const dias = (desde, hasta) => Math.round((Date.parse(hasta + 'T00:00:00Z') - Date.parse(desde + 'T00:00:00Z')) / 86400000);
const sumarDias = (f, n) => { const [y, m, d] = f.split('-').map(Number); return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10); };
// Teléfono para wa.me: solo dígitos; si son 10 se asume México (52)
const telWhatsApp = (t) => { const d = String(t || '').replace(/\D/g, ''); if (!d) return null; return d.length === 10 ? '52' + d : d.replace(/^521(\d{10})$/, '52$1'); };
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
module.exports = { txt, r2, esFecha, fechaONull, entero, dinero, fechaLarga, fechaCorta, dias, sumarDias, telWhatsApp, esc };
