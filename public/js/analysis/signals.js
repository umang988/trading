// Signal scoring: turns indicators, patterns and model outputs into a single
// score in [-100, 100], a recommendation, human-readable reasons and a trade plan.

const clamp = (v, lo = -1, hi = 1) => Math.max(lo, Math.min(hi, v));
const TECH_WEIGHTS = { trend: 0.35, momentum: 0.3, meanReversion: 0.1, volume: 0.1, candles: 0.15 };
const ok = (v) => v !== null && v !== undefined && Number.isFinite(v);

/**
 * Rule-based technical score at bar `i`, using only data up to and including `i`
 * (so it can also be used for backtesting without look-ahead).
 * Returns { score in [-1,1], parts, reasons }.
 */
export function technicalScoreAt(ind, candleScore, i, withReasons = false) {
  const c = ind.close[i];
  const reasons = [];
  let section = 'trend';
  const add = (text, impact) => { if (withReasons) reasons.push({ text, impact, section }); };
  const atr = ind.atr[i] || c * 0.02;
  const u = ind.unit || 'day';

  // --- Trend --------------------------------------------------------------
  let trend = 0;
  let trendW = 0;
  if (ok(ind.sma50[i])) {
    const above = c > ind.sma50[i];
    trend += above ? 0.3 : -0.3; trendW += 0.3;
    add(above ? `Price is above the 50-${u} average (medium-term uptrend)` : `Price is below the 50-${u} average (medium-term downtrend)`, above ? 0.3 : -0.3);
  }
  if (ok(ind.sma200[i])) {
    const above = c > ind.sma200[i];
    trend += above ? 0.3 : -0.3; trendW += 0.3;
    add(above ? `Price is above the 200-${u} average (long-term uptrend)` : `Price is below the 200-${u} average (long-term downtrend)`, above ? 0.3 : -0.3);
  }
  if (ok(ind.sma20[i]) && ok(ind.sma20[i - 5])) {
    const slope = clamp((ind.sma20[i] - ind.sma20[i - 5]) / atr);
    trend += 0.2 * slope; trendW += 0.2;
    if (Math.abs(slope) > 0.4) add(slope > 0 ? `20-${u} average is rising` : `20-${u} average is falling`, 0.2 * slope);
  }
  if (ok(ind.adx.adx[i])) {
    const a = ind.adx.adx[i];
    const dir = ind.adx.plusDI[i] >= ind.adx.minusDI[i] ? 1 : -1;
    if (a > 20) {
      const s = dir * Math.min(1, 0.5 + (a - 20) / 30);
      trend += 0.2 * s;
      add(`ADX ${a.toFixed(0)}: strong ${dir > 0 ? 'up' : 'down'}trend in force`, 0.2 * s);
    } else {
      add(`ADX ${a.toFixed(0)}: weak trend, signals less reliable`, 0);
    }
    trendW += 0.2;
  }
  trend = trendW ? clamp(trend / trendW) : 0;

  // --- Momentum -----------------------------------------------------------
  section = 'momentum';
  let mom = 0;
  const h = ind.macd.hist;
  if (ok(h[i]) && ok(h[i - 1])) {
    mom += h[i] > 0 ? 0.3 : -0.3;
    const rising = h[i] > h[i - 1];
    mom += rising ? 0.2 : -0.2;
    add(`MACD momentum is ${h[i] > 0 ? 'positive' : 'negative'} and ${rising ? 'improving' : 'fading'}`, (h[i] > 0 ? 0.3 : -0.3) + (rising ? 0.2 : -0.2));
    for (let j = Math.max(1, i - 2); j <= i; j++) {
      if (ok(h[j - 1]) && h[j - 1] <= 0 && h[j] > 0) { mom += 0.3; add('Fresh MACD bullish crossover', 0.3); break; }
      if (ok(h[j - 1]) && h[j - 1] >= 0 && h[j] < 0) { mom -= 0.3; add('Fresh MACD bearish crossover', -0.3); break; }
    }
  }
  const r = ind.rsi[i];
  if (ok(r)) {
    let s = 0;
    if (r < 30) { s = 0.5; add(`RSI ${r.toFixed(0)}: oversold, rebound potential`, s); }
    else if (r > 70) { s = -0.5; add(`RSI ${r.toFixed(0)}: overbought, pullback risk`, s); }
    else if (r >= 50) { s = 0.2; add(`RSI ${r.toFixed(0)}: bullish momentum zone`, s); }
    else { s = -0.2; add(`RSI ${r.toFixed(0)}: bearish momentum zone`, s); }
    mom += s;
  }
  const k = ind.stoch.k[i];
  const d = ind.stoch.d[i];
  if (ok(k) && ok(d)) {
    if (k < 20 && k > d) { mom += 0.2; add('Stochastic turning up from oversold', 0.2); }
    else if (k > 80 && k < d) { mom -= 0.2; add('Stochastic turning down from overbought', -0.2); }
  }
  mom = clamp(mom);

  // --- Mean reversion (Bollinger) ----------------------------------------
  section = 'meanReversion';
  let mr = 0;
  const pb = ind.bb.pctB[i];
  if (ok(pb)) {
    if (pb < 0) { mr = 0.6; add('Closed below the lower Bollinger Band (stretched to the downside)', 0.6); }
    else if (pb > 1) { mr = -0.6; add('Closed above the upper Bollinger Band (stretched to the upside)', -0.6); }
    else mr = clamp((0.5 - pb) * 0.6);
  }

  // --- Volume -------------------------------------------------------------
  section = 'volume';
  let vol = 0;
  if (ok(ind.volSma20[i]) && ind.volSma20[i] > 0 && i > 0) {
    const rel = ind.volume[i] / ind.volSma20[i];
    const dayDir = Math.sign(c - ind.close[i - 1]);
    if (rel > 1.5 && dayDir !== 0) {
      vol += 0.6 * dayDir;
      add(`Volume ${rel.toFixed(1)}× average on a ${dayDir > 0 ? 'rising' : 'falling'} bar`, 0.6 * dayDir);
    }
    if (i >= 20) {
      const obvSlope = Math.sign(ind.obv[i] - ind.obv[i - 20]);
      vol += 0.4 * obvSlope;
      if (obvSlope !== 0) add(`On-balance volume ${obvSlope > 0 ? 'rising: accumulation' : 'falling: distribution'}`, 0.4 * obvSlope);
    }
  }
  vol = clamp(vol);

  // --- Recent candlestick patterns ----------------------------------------
  let cp = 0;
  const decay = [1, 0.6, 0.3];
  for (let j = 0; j < 3 && i - j >= 0; j++) cp += (candleScore[i - j] || 0) * decay[j];
  cp = clamp(cp / 3);

  const parts = { trend, momentum: mom, meanReversion: mr, volume: vol, candles: cp };
  const score = clamp(TECH_WEIGHTS.trend * trend + TECH_WEIGHTS.momentum * mom + TECH_WEIGHTS.meanReversion * mr +
    TECH_WEIGHTS.volume * vol + TECH_WEIGHTS.candles * cp);
  // Express each reason as its share of the technical score so they rank fairly.
  const trendScale = trendW ? 1 / trendW : 1;
  for (const r of reasons) r.impact *= TECH_WEIGHTS[r.section] * (r.section === 'trend' ? trendScale : 1);
  return { score, parts, reasons };
}

export function technicalScoreSeries(ind, candleScore, start = 50) {
  const out = new Array(ind.close.length).fill(null);
  for (let i = start; i < ind.close.length; i++) out[i] = technicalScoreAt(ind, candleScore, i).score;
  return out;
}

export function recommendation(score) {
  if (score >= 35) return { label: 'Strong Buy', action: 'buy', tone: 'up' };
  if (score >= 12) return { label: 'Buy', action: 'buy', tone: 'up' };
  if (score <= -35) return { label: 'Strong Sell', action: 'sell', tone: 'down' };
  if (score <= -12) return { label: 'Sell', action: 'sell', tone: 'down' };
  return { label: 'Hold', action: 'hold', tone: 'neutral' };
}

/**
 * Combine every source of evidence for the latest bar.
 */
export function compositeSignal({ ind, candleScore, chartPatterns, model, analogs, levels, bars }) {
  const i = ind.close.length - 1;
  const tech = technicalScoreAt(ind, candleScore, i, true);
  const reasons = tech.reasons.filter((r) => r.impact !== 0).map((r) => ({ text: r.text, impact: r.impact * 0.45, source: 'Indicators' }));
  const components = [];
  components.push({ key: 'technical', label: 'Technical indicators', value: tech.score, weight: 0.45 });

  // Chart patterns (recent, directional).
  let pat = 0;
  for (const p of chartPatterns) {
    if (p.type === 'neutral') continue;
    const dir = p.type === 'bullish' ? 1 : -1;
    const age = i - p.index;
    const fresh = age <= 10 ? 1 : 0.6;
    pat += dir * p.strength * 0.15 * fresh;
    reasons.push({ text: `${p.name}${p.status ? ` (${p.status})` : ''}`, impact: dir * p.strength * 0.15 * fresh * 0.15, source: 'Chart patterns' });
  }
  pat = clamp(pat);
  components.push({ key: 'patterns', label: 'Chart patterns', value: pat, weight: 0.15 });

  // ML model, weighted by how well it did out of sample.
  if (model && model.probUp != null) {
    const relW = { good: 1, weak: 0.5, none: 0.15, insufficient: 0 }[model.reliability] ?? 0;
    const v = clamp((model.probUp - 0.5) * 4);
    components.push({ key: 'model', label: 'ML model', value: v, weight: 0.25 * relW });
    reasons.push({
      text: `ML model: ${(model.probUp * 100).toFixed(0)}% chance of rising over the next ${model.horizon} bars (reliability: ${model.reliability})`,
      impact: v * 0.25 * relW,
      source: 'ML model',
    });
  }

  // Historical analogs.
  if (analogs) {
    const ratio = analogs.upCount / analogs.count;
    const v = clamp((ratio - 0.5) * 2 * 0.6 + clamp(analogs.avgRet * 10) * 0.4);
    components.push({ key: 'analogs', label: 'Similar past setups', value: v, weight: 0.15 });
    reasons.push({
      text: `${analogs.upCount} of ${analogs.count} most similar past setups rose over the next ${analogs.horizon} bars (avg ${(analogs.avgRet * 100).toFixed(1)}%)`,
      impact: v * 0.15,
      source: 'Pattern matching',
    });
  }

  const totalW = components.reduce((s, c) => s + c.weight, 0) || 1;
  for (const r of reasons) r.impact /= totalW;
  const raw = components.reduce((s, c) => s + c.value * c.weight, 0) / totalW;
  const score = Math.round(raw * 100);
  const rec = recommendation(score);

  // Agreement between sources = confidence.
  const signs = components.filter((c) => c.weight > 0 && Math.abs(c.value) > 0.05).map((c) => Math.sign(c.value));
  const agree = signs.length ? Math.abs(signs.reduce((s, v) => s + v, 0)) / signs.length : 0;
  const confidence = Math.round(Math.min(100, Math.abs(score) * 0.6 + agree * 40));

  return {
    score,
    ...rec,
    confidence,
    components,
    techParts: tech.parts,
    reasons: reasons.sort((a, b) => Math.abs(b.impact) - Math.abs(a.impact)),
    plan: tradePlan(bars, ind, levels, rec.action),
  };
}

export function tradePlan(bars, ind, levels, action) {
  const i = bars.length - 1;
  const price = bars[i].close;
  const atr = ind.atr[i] || price * 0.02;
  const { supports = [], resistances = [] } = levels || {};
  if (action === 'sell') {
    let stop = price + 2 * atr;
    const res = resistances.find((r) => r.price > price + 0.5 * atr && r.price < price + 3 * atr);
    if (res) stop = res.price + 0.3 * atr;
    const sup = supports.find((s) => s.price < price - 1.5 * atr && s.price > price - 6 * atr);
    const target1 = sup ? sup.price : price - 3 * atr;
    const target2 = price - 5 * atr;
    return { side: 'short / exit', entry: price, stop, target1, target2: Math.min(target2, target1), atr, rr: (price - target1) / (stop - price) };
  }
  let stop = price - 2 * atr;
  const sup = supports.find((s) => s.price < price - 0.5 * atr && s.price > price - 3 * atr);
  if (sup) stop = sup.price - 0.3 * atr;
  const res = resistances.find((r) => r.price > price + 1.5 * atr && r.price < price + 6 * atr);
  const target1 = res ? res.price : price + 3 * atr;
  const target2 = price + 5 * atr;
  return { side: action === 'buy' ? 'long' : 'watch', entry: price, stop, target1, target2: Math.max(target2, target1), atr, rr: (target1 - price) / (price - stop) };
}
