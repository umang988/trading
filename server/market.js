// Market data provider (Yahoo Finance public chart/search endpoints, no API key).
// Normalises responses into { symbol, name, currency, exchange, bars[] }.

const UA = 'Mozilla/5.0 (compatible; TradingInsight/1.0)';
const HOSTS = ['https://query1.finance.yahoo.com', 'https://query2.finance.yahoo.com'];

// Timeframe presets: key -> Yahoo interval/range. Intraday ranges are capped by Yahoo.
export const TIMEFRAMES = {
  '15m': { interval: '15m', range: '1mo', intraday: true, label: '15 min' },
  '1h': { interval: '60m', range: '1y', intraday: true, label: '1 hour' },
  '1d': { interval: '1d', range: '5y', intraday: false, label: 'Daily' },
  '1wk': { interval: '1wk', range: '10y', intraday: false, label: 'Weekly' },
};

const SYMBOL_RE = /^[A-Za-z0-9.^=&\-]{1,24}$/;
export const isValidSymbol = (s) => typeof s === 'string' && SYMBOL_RE.test(s);

async function getJson(path, timeoutMs = 12000) {
  let lastErr;
  for (const host of HOSTS) {
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), timeoutMs);
    try {
      const res = await fetch(host + path, { headers: { 'User-Agent': UA, Accept: 'application/json' }, signal: ctrl.signal });
      const text = await res.text();
      let json;
      try { json = JSON.parse(text); } catch { throw new Error(`Bad response from data provider (HTTP ${res.status})`); }
      if (!res.ok && !json?.chart?.error) throw new Error(`Data provider returned HTTP ${res.status}`);
      return json;
    } catch (err) {
      lastErr = err.name === 'AbortError' ? new Error('Data provider timed out') : err;
    } finally {
      clearTimeout(t);
    }
  }
  throw lastErr;
}

export function normalizeChart(json, tfKey) {
  const err = json?.chart?.error;
  if (err) {
    const e = new Error(err.description || err.code || 'Symbol not found');
    e.status = 404;
    throw e;
  }
  const r = json?.chart?.result?.[0];
  if (!r || !r.timestamp) {
    const e = new Error('No price data for this symbol');
    e.status = 404;
    throw e;
  }
  const meta = r.meta || {};
  const offset = meta.gmtoffset || 0;
  const q = r.indicators?.quote?.[0] || {};
  const daily = !TIMEFRAMES[tfKey]?.intraday;
  const byTime = new Map();
  for (let i = 0; i < r.timestamp.length; i++) {
    const o = q.open?.[i];
    const h = q.high?.[i];
    const l = q.low?.[i];
    const c = q.close?.[i];
    if (![o, h, l, c].every((v) => typeof v === 'number' && Number.isFinite(v)) || c <= 0) continue;
    let t = r.timestamp[i] + offset; // display in exchange-local time
    if (daily) t = Math.floor(t / 86400) * 86400; // one bar per calendar day/week
    byTime.set(t, {
      time: t,
      open: o,
      high: Math.max(h, o, c),
      low: Math.min(l, o, c),
      close: c,
      volume: q.volume?.[i] ?? 0,
    });
  }
  const bars = [...byTime.values()].sort((a, b) => a.time - b.time);
  return {
    symbol: meta.symbol,
    name: meta.longName || meta.shortName || meta.symbol,
    currency: meta.currency || '',
    exchange: meta.fullExchangeName || meta.exchangeName || '',
    instrumentType: meta.instrumentType || '',
    timezone: meta.exchangeTimezoneName || '',
    price: meta.regularMarketPrice ?? bars[bars.length - 1]?.close,
    timeframe: tfKey,
    bars,
  };
}

async function fetchChartRaw(symbol, tfKey) {
  const tf = TIMEFRAMES[tfKey];
  if (!tf) throw Object.assign(new Error('Unknown timeframe'), { status: 400 });
  const path = `/v8/finance/chart/${encodeURIComponent(symbol)}?range=${tf.range}&interval=${tf.interval}&includePrePost=false&events=div%2Csplits`;
  return normalizeChart(await getJson(path), tfKey);
}

// Yahoo's daily/weekly history for some BSE listings (e.g. RELIANCE.BO) only goes
// back a few weeks. Below this many bars, older bars are taken from the NSE listing.
const BSE_MIN_BARS = 200;

export async function fetchChart(symbol, tfKey = '1d') {
  const data = await fetchChartRaw(symbol, tfKey);
  if (/\.BO$/i.test(symbol) && !TIMEFRAMES[tfKey].intraday && data.bars.length < BSE_MIN_BARS) {
    try {
      const nse = await fetchChartRaw(symbol.replace(/\.BO$/i, '.NS'), tfKey);
      return spliceHistory(data, nse);
    } catch {
      return data; // no NSE twin: keep what BSE has
    }
  }
  return data;
}

/**
 * Prepend the NSE bars older than the first BSE bar. The same company trades within
 * paise on both exchanges; volumes are scaled to BSE's level using the bars both
 * exchanges have, so volume indicators don't jump at the join.
 */
export function spliceHistory(bse, nse) {
  const first = bse.bars[0]?.time;
  if (first === undefined) return bse;
  const older = nse.bars.filter((b) => b.time < first);
  if (!older.length) return bse;
  const nseByTime = new Map(nse.bars.map((b) => [b.time, b]));
  let bseVol = 0;
  let nseVol = 0;
  const ratios = [];
  for (const b of bse.bars) {
    const n = nseByTime.get(b.time);
    if (!n) continue;
    if (b.volume > 0 && n.volume > 0) { bseVol += b.volume; nseVol += n.volume; }
    ratios.push(b.close / n.close);
  }
  const volK = nseVol > 0 ? bseVol / nseVol : 1;
  ratios.sort((a, b) => a - b);
  const med = ratios.length ? ratios[Math.floor(ratios.length / 2)] : 1;
  // Only rescale prices if the two feeds are adjusted differently (e.g. a bonus issue).
  const pk = Math.abs(med - 1) > 0.02 ? med : 1;
  const scaled = older.map((b) => ({
    time: b.time,
    open: b.open * pk,
    high: b.high * pk,
    low: b.low * pk,
    close: b.close * pk,
    volume: Math.round((b.volume || 0) * volK),
  }));
  return { ...bse, bars: [...scaled, ...bse.bars], backfill: { from: 'NSE', bars: scaled.length, until: first } };
}

const EXCHANGE_NAMES = { NSI: 'NSE', BSE: 'BSE', BOM: 'BSE', CCY: 'Currency', CCC: 'Crypto' };

// Downsample to at most `n` points, always keeping the last one.
function downsample(arr, n) {
  if (arr.length <= n) return arr;
  const out = [];
  const step = (arr.length - 1) / (n - 1);
  for (let i = 0; i < n; i++) out.push(arr[Math.round(i * step)]);
  return out;
}

/** Latest price + today's change + an intraday sparkline (5-minute closes). */
export async function fetchQuote(symbol) {
  const json = await getJson(`/v8/finance/chart/${encodeURIComponent(symbol)}?range=1d&interval=5m&includePrePost=false`);
  const err = json?.chart?.error;
  if (err) throw Object.assign(new Error(err.description || 'Symbol not found'), { status: 404 });
  const r = json?.chart?.result?.[0];
  const m = r?.meta;
  if (!m || !Number.isFinite(m.regularMarketPrice)) throw Object.assign(new Error('No price for this symbol'), { status: 404 });
  const closes = (r.indicators?.quote?.[0]?.close || []).filter((v) => typeof v === 'number' && Number.isFinite(v));
  const prevClose = m.chartPreviousClose ?? m.previousClose ?? null;
  const price = m.regularMarketPrice;
  return {
    symbol: m.symbol || symbol,
    name: m.shortName || m.longName || m.symbol || symbol,
    exchange: EXCHANGE_NAMES[m.exchangeName] || m.fullExchangeName || m.exchangeName || '',
    currency: m.currency || '',
    price,
    prevClose,
    change: prevClose ? price - prevClose : null,
    changePct: prevClose ? (price / prevClose - 1) * 100 : null,
    dayHigh: m.regularMarketDayHigh ?? null,
    dayLow: m.regularMarketDayLow ?? null,
    volume: m.regularMarketVolume ?? null,
    time: (m.regularMarketTime || 0) * 1000,
    spark: downsample(closes, 40),
  };
}

export async function searchSymbols(query) {
  const path = `/v1/finance/search?q=${encodeURIComponent(query)}&quotesCount=10&newsCount=0&listsCount=0&enableFuzzyQuery=false`;
  const json = await getJson(path);
  return (json.quotes || [])
    // Instruments with real OHLC candles (mutual funds only publish a daily NAV).
    .filter((q) => q.symbol && ['EQUITY', 'ETF', 'INDEX', 'CRYPTOCURRENCY', 'CURRENCY', 'FUTURE'].includes(q.quoteType))
    .map((q) => ({
      symbol: q.symbol,
      name: q.longname || q.shortname || q.symbol,
      exchange: q.exchDisp === 'Bombay' ? 'BSE' : q.exchDisp || q.exchange || '',
      type: q.typeDisp || q.quoteType,
    }))
    // Indian listings first, NSE before BSE, so "reliance" lands on RELIANCE.NS.
    .sort((a, b) => rank(a.symbol) - rank(b.symbol));
}

function rank(symbol) {
  if (/\.NS$/i.test(symbol)) return 0;
  if (/\.BO$/i.test(symbol)) return 1;
  return 2;
}
