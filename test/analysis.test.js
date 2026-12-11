import { test } from 'node:test';
import assert from 'node:assert/strict';
import { sma, ema, rsi, macd, bollinger, atr, linearFit } from '../public/js/analysis/indicators.js';
import { detectCandlePatterns, findPivots, supportResistance } from '../public/js/analysis/patterns.js';
import { directionModel, findAnalogs, trainLogistic } from '../public/js/analysis/model.js';
import { analyze, summarizeForScan } from '../public/js/analysis/engine.js';
import { recommendation } from '../public/js/analysis/signals.js';
import { runBacktests } from '../public/js/analysis/backtest.js';
import { computeAll } from '../public/js/analysis/indicators.js';
import { demoChart } from '../public/js/api.js';

const close = (a, b, eps = 1e-6) => assert.ok(Math.abs(a - b) < eps, `${a} != ${b}`);

// Deterministic random walk.
function randomBars(n, seed = 1, drift = 0) {
  let s = seed;
  const rnd = () => { s = (s * 16807) % 2147483647; return s / 2147483647; };
  const bars = [];
  let p = 100;
  for (let i = 0; i < n; i++) {
    const o = p;
    const c = o * Math.exp(drift + (rnd() - 0.5) * 0.04);
    bars.push({ time: 1_600_000_000 + i * 86400, open: o, high: Math.max(o, c) * (1 + rnd() * 0.01), low: Math.min(o, c) * (1 - rnd() * 0.01), close: c, volume: 1000 + rnd() * 1000 });
    p = c;
  }
  return bars;
}

test('sma / ema basic values', () => {
  const v = [1, 2, 3, 4, 5, 6];
  assert.deepEqual(sma(v, 3), [null, null, 2, 3, 4, 5]);
  const e = ema(v, 3);
  assert.equal(e[1], null);
  close(e[2], 2); // seeded with SMA
  close(e[3], 3); // 4*0.5 + 2*0.5
  close(e[5], 5);
});

test('rsi is 100 for a strictly rising series and ~50 for alternating moves', () => {
  const up = Array.from({ length: 30 }, (_, i) => 100 + i);
  assert.equal(rsi(up, 14).at(-1), 100);
  const alt = Array.from({ length: 60 }, (_, i) => 100 + (i % 2));
  close(rsi(alt, 14).at(-1), 50, 6);
});

test('macd histogram = macd - signal; bollinger brackets the mean', () => {
  const bars = randomBars(200);
  const c = bars.map((b) => b.close);
  const m = macd(c);
  const i = 150;
  close(m.hist[i], m.macd[i] - m.signal[i]);
  const bb = bollinger(c, 20, 2);
  assert.ok(bb.upper[i] > bb.middle[i] && bb.lower[i] < bb.middle[i]);
});

test('atr of constant-range bars equals the range', () => {
  const h = Array(30).fill(11);
  const l = Array(30).fill(9);
  const c = Array(30).fill(10);
  close(atr(h, l, c, 14).at(-1), 2);
});

test('linearFit recovers a perfect line', () => {
  const f = linearFit([1, 3, 5, 7, 9]);
  close(f.slope, 2);
  close(f.r2, 1);
});

test('detects a bullish engulfing after a decline', () => {
  const bars = [];
  let p = 120;
  for (let i = 0; i < 12; i++) { bars.push({ time: i, open: p, high: p + 0.5, low: p - 2.5, close: p - 2, volume: 1 }); p -= 2; }
  // prior: small falling candle; current: big rising candle engulfing it
  bars.push({ time: 12, open: p, high: p + 0.2, low: p - 1.2, close: p - 1, volume: 1 });
  bars.push({ time: 13, open: p - 1.3, high: p + 2.2, low: p - 1.4, close: p + 2, volume: 1 });
  const ind = computeAll(bars);
  const found = detectCandlePatterns(bars, ind.atr).filter((x) => x.index === 13).map((x) => x.name);
  assert.ok(found.includes('Bullish Engulfing'), `found: ${found}`);
});

test('pivots and support/resistance bracket the last price', () => {
  const bars = randomBars(400, 7);
  const piv = findPivots(bars, 5, 5);
  assert.ok(piv.highs.length > 5 && piv.lows.length > 5);
  const last = bars.at(-1).close;
  const lv = supportResistance(bars, piv, 1);
  for (const s of lv.supports) assert.ok(s.price < last);
  for (const r of lv.resistances) assert.ok(r.price > last);
});

test('logistic regression learns a separable rule', () => {
  const X = [];
  const y = [];
  for (let i = 0; i < 400; i++) { const a = (i % 40) / 20 - 1; const b = ((i * 7) % 13) / 6.5 - 1; X.push([a, b]); y.push(a + 0.2 * b > 0 ? 1 : 0); }
  const m = trainLogistic(X, y, { iterations: 400 });
  const acc = X.filter((x, i) => (m.predict(x) > 0.5 ? 1 : 0) === y[i]).length / X.length;
  assert.ok(acc > 0.9, `accuracy ${acc}`);
});

test('direction model on pure noise does not claim a strong edge', () => {
  const bars = randomBars(1200, 42);
  const ind = computeAll(bars);
  const m = directionModel(ind, new Array(bars.length).fill(0), { horizon: 5 });
  assert.ok(m.probUp > 0 && m.probUp < 1);
  assert.ok(m.metrics.n > 300);
  assert.ok(m.metrics.edge < 0.06, `edge on noise ${m.metrics.edge}`);
  // Out-of-sample predictions must come strictly after the first training cut.
  assert.ok(m.oos[0].index > 500);
});

test('analogs return a coherent summary', () => {
  const bars = randomBars(800, 3);
  const a = findAnalogs(bars.map((b) => b.close), { window: 20, horizon: 10, k: 12 });
  assert.equal(a.count, 12);
  assert.ok(a.upCount >= 0 && a.upCount <= 12);
  assert.equal(a.avgPath.length, 10);
  // Matches never overlap the current window.
  for (const m of a.matches) assert.ok(m.end + 10 < bars.length - 20);
});

test('backtest: buy & hold return matches price change (minus costs)', () => {
  const bars = randomBars(600, 9, 0.001);
  const ind = computeAll(bars);
  const scores = new Array(bars.length).fill(0.5); // always long
  const bt = runBacktests(bars, ind, scores, null, { cost: 0 });
  const bh = bt.results.find((r) => r.name === 'Buy & hold');
  // Decision on the first bar's close (bar 1: bar 0 has no prior close), fill at the next open.
  const start = Math.max(scores.findIndex((s) => s !== null), 1);
  close(bh.totalReturn, bars.at(-1).close / bars[start + 1].open - 1, 1e-9);
});

test('backtest has no look-ahead: future bars do not change past trades', () => {
  const bars = randomBars(700, 11);
  const ind = computeAll(bars);
  const scores = bars.map((_, i) => (i < 60 ? null : Math.sin(i / 9)));
  const full = runBacktests(bars, ind, scores, null);
  const cut = 650;
  const bars2 = bars.slice(0, cut);
  const part = runBacktests(bars2, computeAll(bars2), scores.slice(0, cut), null);
  const closedBefore = (r) => r.tradeList.filter((t) => !t.open && t.exitIndex < cut - 1).map((t) => [t.entryIndex, t.exitIndex, t.ret.toFixed(10)]);
  assert.deepEqual(closedBefore(part.results[0]), closedBefore(full.results[0]));
});

test('recommendation thresholds', () => {
  assert.equal(recommendation(50).label, 'Strong Buy');
  assert.equal(recommendation(20).label, 'Buy');
  assert.equal(recommendation(0).label, 'Hold');
  assert.equal(recommendation(-20).label, 'Sell');
  assert.equal(recommendation(-50).label, 'Strong Sell');
});

test('full analysis runs end-to-end on simulated data and is serialisable', () => {
  const data = demoChart('TEST.NS', '1d');
  const a = analyze(data.bars);
  assert.ok(a.signal.score >= -100 && a.signal.score <= 100);
  assert.ok(['buy', 'sell', 'hold'].includes(a.signal.action));
  assert.ok(a.signal.plan.stop > 0 && a.signal.plan.target1 > 0);
  assert.ok(a.backtests.results.length >= 2);
  const s = summarizeForScan(a);
  assert.equal(typeof s.topReason, 'string');
  // Must survive structured cloning (sent from the Web Worker).
  const cloned = structuredClone(a);
  assert.equal(cloned.signal.score, a.signal.score);
});

test('analysis rejects too-short history with a clear message', () => {
  assert.throws(() => analyze(randomBars(50)), /Not enough price history/);
});
