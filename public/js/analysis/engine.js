// Orchestrates the full analysis of one instrument. Pure function of the bars,
// shared by the chart view, the scanner and the tests.

import { computeAll } from './indicators.js';
import { detectCandlePatterns, candleScoreByIndex, findPivots, supportResistance, detectChartPatterns, trendSummary } from './patterns.js';
import { directionModel, findAnalogs } from './model.js';
import { compositeSignal, technicalScoreSeries } from './signals.js';
import { runBacktests } from './backtest.js';

export const MIN_BARS = 120;

// 'day' | 'week' | 'bar' from the typical spacing between bars (used in wording).
export function barUnit(bars) {
  const d = [];
  for (let i = Math.max(1, bars.length - 30); i < bars.length; i++) d.push(bars[i].time - bars[i - 1].time);
  d.sort((a, b) => a - b);
  const med = d[Math.floor(d.length / 2)] || 86400;
  if (med >= 5 * 86400) return 'week';
  if (med >= 20 * 3600) return 'day';
  return 'bar';
}

/**
 * @param {Array<{time:number, open:number, high:number, low:number, close:number, volume:number}>} bars
 * @param {{horizon?:number, backtest?:boolean}} opts
 */
export function analyze(bars, { horizon = 5, backtest = true } = {}) {
  if (!bars || bars.length < MIN_BARS) {
    throw new Error(`Not enough price history to analyse (${bars ? bars.length : 0} bars, need ${MIN_BARS}).`);
  }
  const ind = computeAll(bars);
  ind.unit = barUnit(bars);
  const n = bars.length;
  const candles = detectCandlePatterns(bars, ind.atr);
  const candleScore = candleScoreByIndex(candles, n);
  const pivots = findPivots(bars, 5, 5);
  const atrNow = ind.atr[n - 1] || bars[n - 1].close * 0.02;
  const levels = supportResistance(bars, pivots, atrNow);
  const chartPatterns = detectChartPatterns(bars, ind, pivots);
  const trend = trendSummary(ind.close, 50);
  const model = directionModel(ind, candleScore, { horizon });
  const analogs = findAnalogs(ind.close, { window: 20, horizon: horizon * 2, k: 12 });
  const signal = compositeSignal({ ind, candleScore, chartPatterns, model, analogs, levels, bars });
  const techScores = technicalScoreSeries(ind, candleScore, 50);
  const backtests = backtest ? runBacktests(bars, ind, techScores, model) : null;

  const last = bars[n - 1];
  const prev = bars[n - 2];
  return {
    last: {
      time: last.time,
      close: last.close,
      change: last.close - prev.close,
      changePct: (last.close / prev.close - 1) * 100,
      rsi: ind.rsi[n - 1],
      atr: atrNow,
      atrPct: (atrNow / last.close) * 100,
      high52: Math.max(...bars.slice(-252).map((b) => b.high)),
      low52: Math.min(...bars.slice(-252).map((b) => b.low)),
    },
    ind,
    candles,
    recentCandles: candles.filter((c) => c.index >= n - 10).reverse(),
    pivots,
    levels,
    chartPatterns,
    trend,
    model,
    analogs,
    signal,
    techScores,
    backtests,
  };
}

// Compact per-symbol result for the scanner table.
export function summarizeForScan(a) {
  const s = a.signal;
  const dir = s.score >= 0 ? 1 : -1;
  const top = s.reasons.find((r) => Math.sign(r.impact) === dir) || s.reasons[0];
  return {
    price: a.last.close,
    changePct: a.last.changePct,
    score: s.score,
    label: s.label,
    action: s.action,
    tone: s.tone,
    confidence: s.confidence,
    probUp: a.model.probUp,
    edge: a.model.probUp == null ? null : a.model.metrics.edge,
    accuracy: a.model.metrics.accuracy,
    baseline: a.model.metrics.baseline,
    reliability: a.model.reliability,
    analogUp: a.analogs ? a.analogs.upCount / a.analogs.count : null,
    analogText: a.analogs ? `${a.analogs.upCount}/${a.analogs.count}` : '—',
    trend: a.trend.label,
    topReason: top ? top.text : '',
    patterns: a.chartPatterns.map((p) => p.name),
  };
}
