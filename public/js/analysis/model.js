// Prediction models.
//
// 1. Logistic regression on technical features predicting whether price will be
//    higher `horizon` bars from now. It is evaluated walk-forward (trained only on
//    the past, tested on the following unseen period, repeated), so the reported
//    accuracy is out-of-sample and is compared against a naive baseline.
// 2. Historical analogs (nearest-neighbour pattern matching): find past windows
//    whose price shape most resembles the latest one and look at what happened next.

const FEATURE_NAMES = [
  '1-bar return', '5-bar return', '20-bar return', 'RSI', 'MACD histogram', 'MACD line',
  'Bollinger %B', 'Distance from SMA20', 'Distance from SMA50', 'SMA20 vs SMA50',
  'Volatility (ATR %)', 'Bollinger width', 'Relative volume', 'Stochastic %K',
  'ADX trend direction', 'Position in 60-bar range', 'Candle patterns',
];

const ok = (v) => v !== null && v !== undefined && Number.isFinite(v);

export function buildFeatures(ind, candleScore) {
  const n = ind.close.length;
  const rows = new Array(n).fill(null);
  const c = ind.close;
  for (let i = 60; i < n; i++) {
    const atr = ind.atr[i];
    const req = [ind.rsi[i], ind.macd.hist[i], ind.macd.macd[i], ind.bb.pctB[i], ind.sma20[i], ind.sma50[i],
      atr, ind.bb.width[i], ind.stoch.k[i], ind.adx.adx[i], ind.high60[i], ind.low60[i]];
    if (!req.every(ok) || atr <= 0) continue;
    const vol = ind.volume[i];
    const vAvg = ind.volSma20[i];
    const relVol = vAvg > 0 && vol > 0 ? Math.log(vol / vAvg) : 0;
    const dirSign = (ind.adx.plusDI[i] ?? 0) >= (ind.adx.minusDI[i] ?? 0) ? 1 : -1;
    const range = ind.high60[i] - ind.low60[i];
    rows[i] = [
      c[i] / c[i - 1] - 1,
      c[i] / c[i - 5] - 1,
      c[i] / c[i - 20] - 1,
      (ind.rsi[i] - 50) / 50,
      ind.macd.hist[i] / atr,
      ind.macd.macd[i] / atr,
      ind.bb.pctB[i] - 0.5,
      (c[i] - ind.sma20[i]) / atr,
      (c[i] - ind.sma50[i]) / atr,
      (ind.sma20[i] - ind.sma50[i]) / atr,
      atr / c[i],
      ind.bb.width[i],
      relVol,
      (ind.stoch.k[i] - 50) / 50,
      (ind.adx.adx[i] / 50) * dirSign,
      range > 0 ? (c[i] - ind.low60[i]) / range - 0.5 : 0,
      (candleScore[i] || 0) / 3,
    ];
  }
  return rows;
}

function standardizer(X) {
  const d = X[0].length;
  const mean = new Array(d).fill(0);
  const std = new Array(d).fill(0);
  for (const r of X) for (let j = 0; j < d; j++) mean[j] += r[j];
  for (let j = 0; j < d; j++) mean[j] /= X.length;
  for (const r of X) for (let j = 0; j < d; j++) std[j] += (r[j] - mean[j]) ** 2;
  for (let j = 0; j < d; j++) std[j] = Math.sqrt(std[j] / X.length) || 1;
  return { mean, std, apply: (r) => r.map((v, j) => Math.max(-5, Math.min(5, (v - mean[j]) / std[j]))) };
}

const sigmoid = (z) => 1 / (1 + Math.exp(-Math.max(-30, Math.min(30, z))));

// Full-batch gradient descent with L2 regularisation.
export function trainLogistic(X, y, { iterations = 250, lr = 0.3, l2 = 0.02 } = {}) {
  const scaler = standardizer(X);
  const Z = X.map(scaler.apply);
  const d = Z[0].length;
  const m = Z.length;
  const w = new Array(d).fill(0);
  let b = 0;
  const grad = new Array(d);
  for (let it = 0; it < iterations; it++) {
    grad.fill(0);
    let gb = 0;
    for (let i = 0; i < m; i++) {
      const zi = Z[i];
      let s = b;
      for (let j = 0; j < d; j++) s += w[j] * zi[j];
      const err = sigmoid(s) - y[i];
      for (let j = 0; j < d; j++) grad[j] += err * zi[j];
      gb += err;
    }
    for (let j = 0; j < d; j++) w[j] -= lr * (grad[j] / m + l2 * w[j]);
    b -= lr * (gb / m);
  }
  const predict = (row) => {
    const z = scaler.apply(row);
    let s = b;
    for (let j = 0; j < d; j++) s += w[j] * z[j];
    return sigmoid(s);
  };
  const contributions = (row) => {
    const z = scaler.apply(row);
    return z.map((v, j) => ({ feature: FEATURE_NAMES[j], value: w[j] * v }));
  };
  return { w, b, predict, contributions };
}

/**
 * Walk-forward evaluated direction model.
 * @returns {{
 *   probUp:number|null, horizon:number, drivers:Array, oos:Array<{index:number, prob:number, up:number, ret:number}>,
 *   metrics:{n:number, accuracy:number, baseline:number, edge:number, upRate:number,
 *            bullHits:number, bullCount:number, bullAvgRet:number, avgRet:number, bearCount:number, bearAvgRet:number},
 *   reliability:'good'|'weak'|'none'|'insufficient'
 * }}
 */
export function directionModel(ind, candleScore, { horizon = 5, folds = 5 } = {}) {
  const n = ind.close.length;
  const feats = buildFeatures(ind, candleScore);
  const samples = [];
  for (let i = 0; i < n - horizon; i++) {
    if (!feats[i]) continue;
    const ret = ind.close[i + horizon] / ind.close[i] - 1;
    samples.push({ index: i, x: feats[i], y: ret > 0 ? 1 : 0, ret });
  }
  const latest = feats[n - 1];
  const empty = {
    probUp: null, horizon, drivers: [], oos: [], reliability: 'insufficient',
    metrics: { n: 0, accuracy: 0, baseline: 0, edge: 0, upRate: 0, bullHits: 0, bullCount: 0, bullAvgRet: 0, avgRet: 0, bearCount: 0, bearAvgRet: 0 },
  };
  if (samples.length < 150 || !latest) return empty;

  // --- Walk-forward evaluation -------------------------------------------------
  const testStart = Math.floor(samples.length * 0.5);
  const foldSize = Math.ceil((samples.length - testStart) / folds);
  const oos = [];
  for (let f = 0; f < folds; f++) {
    const a = testStart + f * foldSize;
    const bEnd = Math.min(samples.length, a + foldSize);
    if (a >= bEnd) break;
    // Purge: training labels must be fully known before the test period starts.
    const cutoff = samples[a].index - horizon;
    const train = samples.filter((s) => s.index < cutoff);
    if (train.length < 80) continue;
    const model = trainLogistic(train.map((s) => s.x), train.map((s) => s.y));
    for (let k = a; k < bEnd; k++) {
      const s = samples[k];
      oos.push({ index: s.index, prob: model.predict(s.x), up: s.y, ret: s.ret });
    }
  }
  if (oos.length < 50) return empty;

  const correct = oos.filter((o) => (o.prob > 0.5 ? 1 : 0) === o.up).length;
  const upRate = oos.reduce((s, o) => s + o.up, 0) / oos.length;
  const accuracy = correct / oos.length;
  const baseline = Math.max(upRate, 1 - upRate);
  const bull = oos.filter((o) => o.prob > 0.55);
  const bear = oos.filter((o) => o.prob < 0.45);
  const mean = (arr, f) => (arr.length ? arr.reduce((s, o) => s + f(o), 0) / arr.length : 0);
  const metrics = {
    n: oos.length,
    accuracy,
    baseline,
    edge: accuracy - baseline,
    upRate,
    bullCount: bull.length,
    bullHits: bull.filter((o) => o.up).length,
    bullAvgRet: mean(bull, (o) => o.ret),
    bearCount: bear.length,
    bearAvgRet: mean(bear, (o) => o.ret),
    avgRet: mean(oos, (o) => o.ret),
  };
  // "good" means it beat the naive baseline AND its bullish calls outperformed the average.
  let reliability = 'none';
  if (metrics.edge >= 0.02 && metrics.bullAvgRet > metrics.avgRet) reliability = 'good';
  else if (metrics.edge > 0 || (metrics.bullCount >= 20 && metrics.bullAvgRet > metrics.avgRet)) reliability = 'weak';

  // --- Final model on all labelled history, applied to the latest bar ------------
  const finalModel = trainLogistic(samples.map((s) => s.x), samples.map((s) => s.y));
  const probUp = finalModel.predict(latest);
  const drivers = finalModel.contributions(latest)
    .sort((p, q) => Math.abs(q.value) - Math.abs(p.value))
    .slice(0, 4)
    .map((d) => ({ ...d, direction: d.value >= 0 ? 'bullish' : 'bearish' }));

  return { probUp, horizon, drivers, oos, metrics, reliability };
}

// ---------------------------------------------------------------------------
// Historical analogs (k-nearest-neighbour shape matching)
// ---------------------------------------------------------------------------

function zNormPath(closes, end, window) {
  const base = closes[end];
  const path = [];
  for (let k = end - window; k <= end; k++) path.push(Math.log(closes[k] / base));
  const mean = path.reduce((s, v) => s + v, 0) / path.length;
  const sd = Math.sqrt(path.reduce((s, v) => s + (v - mean) ** 2, 0) / path.length) || 1e-9;
  return path.map((v) => (v - mean) / sd);
}

export function findAnalogs(closes, { window = 20, horizon = 10, k = 12 } = {}) {
  const n = closes.length;
  if (n < window * 4 + horizon) return null;
  const target = zNormPath(closes, n - 1, window);
  const candidates = [];
  for (let end = window; end + horizon < n - window; end++) {
    const p = zNormPath(closes, end, window);
    let d = 0;
    for (let j = 0; j < p.length; j++) d += (p[j] - target[j]) ** 2;
    candidates.push({ end, dist: Math.sqrt(d / p.length) });
  }
  candidates.sort((a, b) => a.dist - b.dist);
  const chosen = [];
  for (const c of candidates) {
    if (chosen.some((x) => Math.abs(x.end - c.end) < window / 2)) continue;
    chosen.push(c);
    if (chosen.length === k) break;
  }
  if (!chosen.length) return null;
  const matches = chosen.map((c) => {
    const path = [];
    for (let t = 1; t <= horizon; t++) path.push(closes[c.end + t] / closes[c.end] - 1);
    return { end: c.end, dist: c.dist, ret: path[path.length - 1], path };
  });
  const rets = matches.map((m) => m.ret).sort((a, b) => a - b);
  const median = rets[Math.floor(rets.length / 2)];
  const avgPath = [];
  for (let t = 0; t < horizon; t++) avgPath.push(matches.reduce((s, m) => s + m.path[t], 0) / matches.length);
  return {
    window, horizon,
    count: matches.length,
    upCount: matches.filter((m) => m.ret > 0).length,
    avgRet: matches.reduce((s, m) => s + m.ret, 0) / matches.length,
    medianRet: median,
    best: rets[rets.length - 1],
    worst: rets[0],
    avgPath,
    matches,
    similarity: 1 / (1 + matches.reduce((s, m) => s + m.dist, 0) / matches.length),
  };
}

export { FEATURE_NAMES };
