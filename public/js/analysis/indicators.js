// Technical indicators. Every function returns arrays aligned to the input
// (same length), with `null` during each indicator's warm-up period.

const isNum = (v) => v !== null && v !== undefined && Number.isFinite(v);

export function sma(values, period) {
  const out = new Array(values.length).fill(null);
  let sum = 0;
  let count = 0;
  for (let i = 0; i < values.length; i++) {
    const v = values[i];
    if (!isNum(v)) { sum = 0; count = 0; continue; }
    sum += v;
    count++;
    if (count > period) { sum -= values[i - period]; count = period; }
    if (count === period) out[i] = sum / period;
  }
  return out;
}

// EMA seeded with the SMA of the first `period` valid values; skips leading nulls
// so it can be chained (e.g. MACD signal line = EMA of the MACD line).
export function ema(values, period) {
  const out = new Array(values.length).fill(null);
  const k = 2 / (period + 1);
  let prev = null;
  let seedSum = 0;
  let seedCount = 0;
  for (let i = 0; i < values.length; i++) {
    const v = values[i];
    if (!isNum(v)) continue;
    if (prev === null) {
      seedSum += v;
      seedCount++;
      if (seedCount === period) { prev = seedSum / period; out[i] = prev; }
      continue;
    }
    prev = v * k + prev * (1 - k);
    out[i] = prev;
  }
  return out;
}

// Wilder's smoothing (used by RSI, ATR, ADX).
function wilder(values, period, startIndex) {
  const out = new Array(values.length).fill(null);
  if (values.length - startIndex < period) return out;
  let sum = 0;
  for (let i = startIndex; i < startIndex + period; i++) sum += values[i];
  let prev = sum / period;
  out[startIndex + period - 1] = prev;
  for (let i = startIndex + period; i < values.length; i++) {
    prev = (prev * (period - 1) + values[i]) / period;
    out[i] = prev;
  }
  return out;
}

export function rsi(closes, period = 14) {
  const n = closes.length;
  const out = new Array(n).fill(null);
  if (n <= period) return out;
  const gains = new Array(n).fill(0);
  const losses = new Array(n).fill(0);
  for (let i = 1; i < n; i++) {
    const d = closes[i] - closes[i - 1];
    gains[i] = d > 0 ? d : 0;
    losses[i] = d < 0 ? -d : 0;
  }
  const avgG = wilder(gains, period, 1);
  const avgL = wilder(losses, period, 1);
  for (let i = 0; i < n; i++) {
    if (avgG[i] === null) continue;
    if (avgL[i] === 0) out[i] = avgG[i] === 0 ? 50 : 100;
    else out[i] = 100 - 100 / (1 + avgG[i] / avgL[i]);
  }
  return out;
}

export function macd(closes, fast = 12, slow = 26, signalPeriod = 9) {
  const f = ema(closes, fast);
  const s = ema(closes, slow);
  const line = closes.map((_, i) => (isNum(f[i]) && isNum(s[i]) ? f[i] - s[i] : null));
  const signal = ema(line, signalPeriod);
  const hist = line.map((v, i) => (isNum(v) && isNum(signal[i]) ? v - signal[i] : null));
  return { macd: line, signal, hist };
}

export function stdev(values, period) {
  const out = new Array(values.length).fill(null);
  const mean = sma(values, period);
  for (let i = period - 1; i < values.length; i++) {
    if (!isNum(mean[i])) continue;
    let sq = 0;
    for (let j = i - period + 1; j <= i; j++) sq += (values[j] - mean[i]) ** 2;
    out[i] = Math.sqrt(sq / period);
  }
  return out;
}

export function bollinger(closes, period = 20, mult = 2) {
  const middle = sma(closes, period);
  const sd = stdev(closes, period);
  const upper = middle.map((m, i) => (isNum(m) ? m + mult * sd[i] : null));
  const lower = middle.map((m, i) => (isNum(m) ? m - mult * sd[i] : null));
  const pctB = closes.map((c, i) => {
    if (!isNum(upper[i])) return null;
    const range = upper[i] - lower[i];
    return range === 0 ? 0.5 : (c - lower[i]) / range;
  });
  const width = middle.map((m, i) => (isNum(m) && m !== 0 ? (upper[i] - lower[i]) / m : null));
  return { upper, middle, lower, pctB, width };
}

export function trueRange(highs, lows, closes) {
  return highs.map((h, i) => {
    if (i === 0) return h - lows[i];
    const pc = closes[i - 1];
    return Math.max(h - lows[i], Math.abs(h - pc), Math.abs(lows[i] - pc));
  });
}

export function atr(highs, lows, closes, period = 14) {
  return wilder(trueRange(highs, lows, closes), period, 0);
}

export function stochastic(highs, lows, closes, period = 14, smoothD = 3) {
  const n = closes.length;
  const k = new Array(n).fill(null);
  for (let i = period - 1; i < n; i++) {
    let hh = -Infinity;
    let ll = Infinity;
    for (let j = i - period + 1; j <= i; j++) {
      if (highs[j] > hh) hh = highs[j];
      if (lows[j] < ll) ll = lows[j];
    }
    k[i] = hh === ll ? 50 : ((closes[i] - ll) / (hh - ll)) * 100;
  }
  return { k, d: sma(k, smoothD) };
}

export function adx(highs, lows, closes, period = 14) {
  const n = closes.length;
  const plusDM = new Array(n).fill(0);
  const minusDM = new Array(n).fill(0);
  for (let i = 1; i < n; i++) {
    const up = highs[i] - highs[i - 1];
    const down = lows[i - 1] - lows[i];
    plusDM[i] = up > down && up > 0 ? up : 0;
    minusDM[i] = down > up && down > 0 ? down : 0;
  }
  const tr = trueRange(highs, lows, closes);
  const sTR = wilder(tr, period, 1);
  const sPlus = wilder(plusDM, period, 1);
  const sMinus = wilder(minusDM, period, 1);
  const plusDI = new Array(n).fill(null);
  const minusDI = new Array(n).fill(null);
  const dx = new Array(n).fill(0);
  let firstDx = -1;
  for (let i = 0; i < n; i++) {
    if (!isNum(sTR[i]) || sTR[i] === 0) continue;
    plusDI[i] = (100 * sPlus[i]) / sTR[i];
    minusDI[i] = (100 * sMinus[i]) / sTR[i];
    const sum = plusDI[i] + minusDI[i];
    dx[i] = sum === 0 ? 0 : (100 * Math.abs(plusDI[i] - minusDI[i])) / sum;
    if (firstDx < 0) firstDx = i;
  }
  const adxLine = firstDx < 0 ? new Array(n).fill(null) : wilder(dx, period, firstDx);
  return { adx: adxLine, plusDI, minusDI };
}

export function obv(closes, volumes) {
  const out = new Array(closes.length).fill(0);
  for (let i = 1; i < closes.length; i++) {
    const v = volumes[i] || 0;
    if (closes[i] > closes[i - 1]) out[i] = out[i - 1] + v;
    else if (closes[i] < closes[i - 1]) out[i] = out[i - 1] - v;
    else out[i] = out[i - 1];
  }
  return out;
}

export function rollingMax(values, period) {
  return values.map((_, i) => {
    if (i < period - 1) return null;
    let m = -Infinity;
    for (let j = i - period + 1; j <= i; j++) if (values[j] > m) m = values[j];
    return m;
  });
}

export function rollingMin(values, period) {
  return values.map((_, i) => {
    if (i < period - 1) return null;
    let m = Infinity;
    for (let j = i - period + 1; j <= i; j++) if (values[j] < m) m = values[j];
    return m;
  });
}

// Least-squares slope / R² of the last `period` values (x = 0..period-1).
export function linearFit(values) {
  const n = values.length;
  if (n < 2) return { slope: 0, intercept: values[0] ?? 0, r2: 0 };
  let sx = 0, sy = 0, sxy = 0, sxx = 0, syy = 0;
  for (let i = 0; i < n; i++) {
    const y = values[i];
    sx += i; sy += y; sxy += i * y; sxx += i * i; syy += y * y;
  }
  const denom = n * sxx - sx * sx;
  const slope = denom === 0 ? 0 : (n * sxy - sx * sy) / denom;
  const intercept = (sy - slope * sx) / n;
  const varY = n * syy - sy * sy;
  const r = denom === 0 || varY <= 0 ? 0 : (n * sxy - sx * sy) / Math.sqrt(denom * varY);
  return { slope, intercept, r2: r * r };
}

// Compute the full indicator set used by the rest of the engine, once per dataset.
export function computeAll(bars) {
  const o = bars.map((b) => b.open);
  const h = bars.map((b) => b.high);
  const l = bars.map((b) => b.low);
  const c = bars.map((b) => b.close);
  const v = bars.map((b) => b.volume || 0);
  return {
    open: o, high: h, low: l, close: c, volume: v,
    sma20: sma(c, 20),
    sma50: sma(c, 50),
    sma200: sma(c, 200),
    ema12: ema(c, 12),
    ema26: ema(c, 26),
    rsi: rsi(c, 14),
    macd: macd(c),
    bb: bollinger(c, 20, 2),
    atr: atr(h, l, c, 14),
    stoch: stochastic(h, l, c, 14, 3),
    adx: adx(h, l, c, 14),
    obv: obv(c, v),
    volSma20: sma(v, 20),
    high20: rollingMax(h, 20),
    low20: rollingMin(l, 20),
    high60: rollingMax(h, 60),
    low60: rollingMin(l, 60),
  };
}
