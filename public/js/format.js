// Formatting helpers. Bar times are exchange-local wall-clock time encoded as
// UTC seconds, so always format them with timeZone: 'UTC'.

const CURRENCY_SYMBOL = { INR: '₹', USD: '$', EUR: '€', GBP: '£', JPY: '¥' };

export function decimalsFor(price) {
  const a = Math.abs(price);
  if (a >= 1000) return 2;
  if (a >= 1) return 2;
  if (a >= 0.01) return 4;
  return 6;
}

// Indian rupee amounts use lakh/crore grouping (₹12,34,567.00).
const localeFor = (currency) => (currency === 'INR' ? 'en-IN' : 'en-US');

export function fmtPrice(v, currency = '') {
  if (v === null || v === undefined || !Number.isFinite(v)) return '—';
  const d = decimalsFor(v);
  const s = v.toLocaleString(localeFor(currency), { minimumFractionDigits: d, maximumFractionDigits: d });
  const sym = CURRENCY_SYMBOL[currency] ?? '';
  return sym ? `${sym}${s}` : s;
}

/** Money amount, optionally signed: +₹1,234.50 / −₹980.00. */
export function fmtMoney(v, { currency = 'INR', signed = false, decimals = 2 } = {}) {
  if (v === null || v === undefined || !Number.isFinite(v)) return '—';
  const s = Math.abs(v).toLocaleString(localeFor(currency), { minimumFractionDigits: decimals, maximumFractionDigits: decimals });
  const sym = CURRENCY_SYMBOL[currency] ?? '';
  const sign = v < 0 ? '−' : signed && v > 0 ? '+' : '';
  return `${sign}${sym}${s}`;
}

/** Short rupee amount for tiles: ₹12.35 L, ₹1.20 Cr. */
export function fmtMoneyShort(v, { signed = false } = {}) {
  if (v === null || v === undefined || !Number.isFinite(v)) return '—';
  const a = Math.abs(v);
  const sign = v < 0 ? '−' : signed && v > 0 ? '+' : '';
  if (a >= 1e7) return `${sign}₹${(a / 1e7).toFixed(2)} Cr`;
  if (a >= 1e5) return `${sign}₹${(a / 1e5).toFixed(2)} L`;
  return fmtMoney(v, { signed, decimals: a >= 1000 ? 0 : 2 });
}

export function fmtNum(v, d = 2) {
  if (v === null || v === undefined || !Number.isFinite(v)) return '—';
  return v.toLocaleString('en-US', { minimumFractionDigits: d, maximumFractionDigits: d });
}

export function fmtPct(v, d = 2, signed = true) {
  if (v === null || v === undefined || !Number.isFinite(v)) return '—';
  const s = `${Math.abs(v).toFixed(d)}%`;
  if (!signed) return s;
  return v > 0 ? `+${s}` : v < 0 ? `−${s}` : s;
}

// Fraction (0.123) -> "+12.3%"
export const fmtRet = (f, d = 1) => fmtPct(f * 100, d);

export function fmtCompact(v) {
  if (!Number.isFinite(v)) return '—';
  return Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: 1 }).format(v);
}

export function fmtTime(t, intraday = false) {
  const d = new Date(t * 1000);
  const opts = intraday
    ? { timeZone: 'UTC', day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit', hour12: false }
    : { timeZone: 'UTC', day: '2-digit', month: 'short', year: 'numeric' };
  return d.toLocaleString('en-GB', opts);
}

export function toneOf(v) {
  if (v > 0) return 'up';
  if (v < 0) return 'down';
  return 'neutral';
}

export const arrow = (v) => (v > 0 ? '▲' : v < 0 ? '▼' : '■');

export function escapeHtml(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

export function relativeTime(ms) {
  const s = Math.round((Date.now() - ms) / 1000);
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
  return `${Math.floor(s / 86400)} d ago`;
}
