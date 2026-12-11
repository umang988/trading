// Client for the server's market-data API, with an offline fallback to clearly
// labelled simulated data so the app stays usable without a connection.

import { KNOWN_SYMBOLS } from './watchlists.js';

export const TIMEFRAMES = {
  '15m': { label: '15 min', intraday: true, seconds: 900 },
  '1h': { label: '1 hour', intraday: true, seconds: 3600 },
  '1d': { label: 'Daily', intraday: false, seconds: 86400 },
  '1wk': { label: 'Weekly', intraday: false, seconds: 7 * 86400 },
};

export class NotFoundError extends Error {}

async function getJson(url, timeoutMs = 20000) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(url, { signal: ctrl.signal });
    let body = null;
    try { body = await res.json(); } catch { /* non-JSON */ }
    if (res.status === 404 || res.status === 400) throw new NotFoundError(body?.error || 'Symbol not found');
    if (!res.ok) throw new Error(body?.error || `HTTP ${res.status}`);
    return body;
  } finally {
    clearTimeout(t);
  }
}

export async function getChart(symbol, tf = '1d', { allowDemo = true } = {}) {
  try {
    const data = await getJson(`/api/chart?symbol=${encodeURIComponent(symbol)}&tf=${encodeURIComponent(tf)}`);
    return { ...data, demo: false };
  } catch (err) {
    if (err instanceof NotFoundError || !allowDemo) throw err;
    console.warn(`Live data unavailable for ${symbol} (${err.message}); using simulated data.`);
    return demoChart(symbol, tf, err.message);
  }
}

export async function searchSymbols(q) {
  try {
    return await getJson(`/api/search?q=${encodeURIComponent(q)}`, 8000);
  } catch {
    const up = q.toUpperCase();
    return KNOWN_SYMBOLS.filter((s) => s.includes(up)).slice(0, 8).map((s) => ({ symbol: s, name: s, exchange: '', type: '' }));
  }
}

// ---------------------------------------------------------------------------
// Simulated data (only used when live data cannot be fetched)
// ---------------------------------------------------------------------------

function seededRandom(seedStr) {
  let h = 2166136261;
  for (let i = 0; i < seedStr.length; i++) { h ^= seedStr.charCodeAt(i); h = Math.imul(h, 16777619); }
  return () => {
    h += 0x6d2b79f5;
    let t = h;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function gaussian(rand) {
  const u = Math.max(rand(), 1e-12);
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * rand());
}

export function demoChart(symbol, tf = '1d', reason = '') {
  const rand = seededRandom(`${symbol}|${tf}`);
  const spec = TIMEFRAMES[tf] || TIMEFRAMES['1d'];
  const crypto = /-USD$/.test(symbol);
  const count = tf === '1wk' ? 520 : tf === '15m' ? 600 : tf === '1h' ? 1500 : 1250;
  const bars = [];
  let price = 50 + rand() * 2000;
  let drift = 0.0003;
  // Daily volatility scaled to the bar length (a trading day ~ 6.5 h for stocks).
  const dayVol = crypto ? 0.035 : 0.016;
  let vol = spec.intraday ? dayVol * Math.sqrt(spec.seconds / (crypto ? 86400 : 23400)) : dayVol * Math.sqrt(spec.seconds / 86400);
  let t = Math.floor(Date.now() / 1000 / spec.seconds) * spec.seconds;
  const times = [];
  while (times.length < count) {
    const day = new Date(t * 1000).getUTCDay();
    if (crypto || tf === '1wk' || (day !== 0 && day !== 6)) times.push(t);
    t -= spec.seconds;
  }
  times.reverse();
  for (const time of times) {
    if (rand() < 0.01) drift = (rand() - 0.45) * 0.004; // regime change
    if (rand() < 0.02) vol *= 0.8 + rand() * 0.5;
    const open = price * (1 + gaussian(rand) * vol * 0.2);
    const close = open * Math.exp(drift + gaussian(rand) * vol);
    const high = Math.max(open, close) * (1 + Math.abs(gaussian(rand)) * vol * 0.5);
    const low = Math.min(open, close) * (1 - Math.abs(gaussian(rand)) * vol * 0.5);
    bars.push({ time, open, high, low, close, volume: Math.round(1e6 * (0.5 + rand()) * (1 + Math.abs(close / open - 1) * 40)) });
    price = close;
  }
  return {
    symbol,
    name: `${symbol} (simulated)`,
    currency: '',
    exchange: 'Simulated',
    timeframe: tf,
    price: bars[bars.length - 1].close,
    bars,
    demo: true,
    demoReason: reason,
  };
}
