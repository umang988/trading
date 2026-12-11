// Pattern recognition: candlestick patterns, swing pivots, support/resistance
// levels and classical chart patterns (double top/bottom, head & shoulders,
// triangles/wedges/channels, breakouts, crosses, RSI divergences).

import { linearFit } from './indicators.js';

const BULL = 'bullish';
const BEAR = 'bearish';
const NEUTRAL = 'neutral';

// ---------------------------------------------------------------------------
// Candlestick patterns
// ---------------------------------------------------------------------------

function candle(b) {
  const body = Math.abs(b.close - b.open);
  const range = b.high - b.low;
  return {
    body,
    range,
    upper: b.high - Math.max(b.open, b.close),
    lower: Math.min(b.open, b.close) - b.low,
    bull: b.close > b.open,
    bear: b.close < b.open,
    mid: (b.open + b.close) / 2,
  };
}

// Prior-trend context measured in ATRs over the 5 bars before `i`.
function priorTrend(bars, atr, i) {
  if (i < 6) return 0;
  const a = atr[i - 1] || Math.abs(bars[i - 1].close) * 0.02;
  const move = (bars[i - 1].close - bars[i - 6].close) / a;
  if (move <= -1) return -1;
  if (move >= 1) return 1;
  return 0;
}

function avgBody(bars, i, n = 10) {
  let s = 0;
  let c = 0;
  for (let j = Math.max(0, i - n); j < i; j++) { s += Math.abs(bars[j].close - bars[j].open); c++; }
  return c ? s / c : Math.abs(bars[i].close - bars[i].open);
}

export const CANDLE_INFO = {
  'Hammer': 'Long lower wick after a decline: sellers pushed price down but buyers took it back. Possible bottom.',
  'Inverted Hammer': 'Long upper wick after a decline: early sign buyers are testing higher prices.',
  'Hanging Man': 'Hammer shape after a rally: buyers may be losing control.',
  'Shooting Star': 'Long upper wick after a rally: higher prices were rejected. Possible top.',
  'Bullish Engulfing': 'A rising candle fully engulfs the prior falling candle: buyers overwhelmed sellers.',
  'Bearish Engulfing': 'A falling candle fully engulfs the prior rising candle: sellers overwhelmed buyers.',
  'Piercing Line': 'Opens below the prior low, closes above the midpoint of the prior falling candle.',
  'Dark Cloud Cover': 'Opens above the prior high, closes below the midpoint of the prior rising candle.',
  'Morning Star': 'Three-candle bottom: big falling candle, small indecisive candle, strong rising candle.',
  'Evening Star': 'Three-candle top: big rising candle, small indecisive candle, strong falling candle.',
  'Three White Soldiers': 'Three strong rising candles in a row, each closing higher: strong buying.',
  'Three Black Crows': 'Three strong falling candles in a row, each closing lower: strong selling.',
  'Bullish Harami': 'Small rising candle inside the prior large falling candle: selling momentum is fading.',
  'Bearish Harami': 'Small falling candle inside the prior large rising candle: buying momentum is fading.',
  'Bullish Marubozu': 'Large rising candle with almost no wicks: buyers controlled the whole session.',
  'Bearish Marubozu': 'Large falling candle with almost no wicks: sellers controlled the whole session.',
  'Doji': 'Open and close almost equal: indecision; watch the next candle for direction.',
  'Dragonfly Doji': 'Doji with a long lower wick after a decline: possible reversal up.',
  'Gravestone Doji': 'Doji with a long upper wick after a rally: possible reversal down.',
};

export function detectCandlePatterns(bars, atr) {
  const found = [];
  const push = (i, name, type, strength) =>
    found.push({ index: i, time: bars[i].time, name, type, strength, kind: 'candle', description: CANDLE_INFO[name] });

  for (let i = 2; i < bars.length; i++) {
    const b = bars[i];
    const p = bars[i - 1];
    const pp = bars[i - 2];
    const c = candle(b);
    const pc = candle(p);
    const ppc = candle(pp);
    if (c.range <= 0) continue;
    const trend = priorTrend(bars, atr, i);
    const ab = avgBody(bars, i);
    const longBody = (x) => x.body > ab * 1.1;
    const smallBody = (x) => x.body < ab * 0.5;

    // --- Single-candle -----------------------------------------------------
    const isDoji = c.body <= c.range * 0.1;
    if (isDoji) {
      if (c.lower > c.range * 0.6 && trend < 0) push(i, 'Dragonfly Doji', BULL, 1);
      else if (c.upper > c.range * 0.6 && trend > 0) push(i, 'Gravestone Doji', BEAR, 1);
      else if (c.range > ab * 0.5) push(i, 'Doji', NEUTRAL, 1);
    } else {
      const hammerShape = c.lower >= 2 * c.body && c.upper <= Math.max(c.body * 0.5, c.range * 0.1);
      const invShape = c.upper >= 2 * c.body && c.lower <= Math.max(c.body * 0.5, c.range * 0.1);
      if (hammerShape && trend < 0) push(i, 'Hammer', BULL, 2);
      else if (hammerShape && trend > 0) push(i, 'Hanging Man', BEAR, 1);
      if (invShape && trend < 0) push(i, 'Inverted Hammer', BULL, 1);
      else if (invShape && trend > 0) push(i, 'Shooting Star', BEAR, 2);

      if (c.body > ab * 1.5 && c.upper + c.lower <= c.range * 0.08) {
        push(i, c.bull ? 'Bullish Marubozu' : 'Bearish Marubozu', c.bull ? BULL : BEAR, 1);
      }
    }

    // --- Two-candle --------------------------------------------------------
    if (pc.bear && c.bull && b.open <= p.close && b.close >= p.open && c.body > pc.body && trend <= 0) {
      push(i, 'Bullish Engulfing', BULL, trend < 0 ? 3 : 2);
    }
    if (pc.bull && c.bear && b.open >= p.close && b.close <= p.open && c.body > pc.body && trend >= 0) {
      push(i, 'Bearish Engulfing', BEAR, trend > 0 ? 3 : 2);
    }
    if (trend < 0 && pc.bear && longBody(pc) && c.bull && b.open < p.close && b.close > pc.mid && b.close < p.open) {
      push(i, 'Piercing Line', BULL, 2);
    }
    if (trend > 0 && pc.bull && longBody(pc) && c.bear && b.open > p.close && b.close < pc.mid && b.close > p.open) {
      push(i, 'Dark Cloud Cover', BEAR, 2);
    }
    if (trend < 0 && pc.bear && longBody(pc) && c.bull && smallBody(c) &&
        Math.max(b.open, b.close) < p.open && Math.min(b.open, b.close) > p.close) {
      push(i, 'Bullish Harami', BULL, 1);
    }
    if (trend > 0 && pc.bull && longBody(pc) && c.bear && smallBody(c) &&
        Math.max(b.open, b.close) < p.close && Math.min(b.open, b.close) > p.open) {
      push(i, 'Bearish Harami', BEAR, 1);
    }

    // --- Three-candle ------------------------------------------------------
    const trend2 = priorTrend(bars, atr, i - 1);
    if (trend2 < 0 && ppc.bear && longBody(ppc) && smallBody(pc) && c.bull && b.close > ppc.mid &&
        Math.max(p.open, p.close) <= pp.close + ab * 0.1) {
      push(i, 'Morning Star', BULL, 3);
    }
    if (trend2 > 0 && ppc.bull && longBody(ppc) && smallBody(pc) && c.bear && b.close < ppc.mid &&
        Math.min(p.open, p.close) >= pp.close - ab * 0.1) {
      push(i, 'Evening Star', BEAR, 3);
    }
    const soldier = (x, xb, prev) => x.bull && x.body > ab * 0.8 && x.upper < x.body * 0.35 &&
      xb.close > prev.close && xb.open > Math.min(prev.open, prev.close) && xb.open < Math.max(prev.open, prev.close) + ab * 0.05;
    if (i >= 3 && soldier(ppc, pp, bars[i - 3]) && soldier(pc, p, pp) && soldier(c, b, p) && trend2 <= 0) {
      push(i, 'Three White Soldiers', BULL, 3);
    }
    const crow = (x, xb, prev) => x.bear && x.body > ab * 0.8 && x.lower < x.body * 0.35 &&
      xb.close < prev.close && xb.open < Math.max(prev.open, prev.close) && xb.open > Math.min(prev.open, prev.close) - ab * 0.05;
    if (i >= 3 && crow(ppc, pp, bars[i - 3]) && crow(pc, p, pp) && crow(c, b, p) && trend2 >= 0) {
      push(i, 'Three Black Crows', BEAR, 3);
    }
  }
  return found;
}

// Net candle-pattern score per bar index (+strength for bullish, -strength for bearish).
export function candleScoreByIndex(patterns, length) {
  const s = new Array(length).fill(0);
  for (const p of patterns) {
    if (p.type === BULL) s[p.index] += p.strength;
    else if (p.type === BEAR) s[p.index] -= p.strength;
  }
  return s;
}

// ---------------------------------------------------------------------------
// Pivots & support / resistance
// ---------------------------------------------------------------------------

export function findPivots(bars, left = 5, right = 5) {
  const highs = [];
  const lows = [];
  for (let i = left; i < bars.length - right; i++) {
    let isHigh = true;
    let isLow = true;
    for (let j = i - left; j <= i + right; j++) {
      if (j === i) continue;
      if (bars[j].high > bars[i].high || (j > i && bars[j].high === bars[i].high)) isHigh = false;
      if (bars[j].low < bars[i].low || (j > i && bars[j].low === bars[i].low)) isLow = false;
      if (!isHigh && !isLow) break;
    }
    if (isHigh) highs.push({ index: i, time: bars[i].time, price: bars[i].high });
    if (isLow) lows.push({ index: i, time: bars[i].time, price: bars[i].low });
  }
  return { highs, lows };
}

export function supportResistance(bars, pivots, atrNow, lookback = 250) {
  const n = bars.length;
  const last = bars[n - 1].close;
  const start = Math.max(0, n - lookback);
  const pts = [...pivots.highs, ...pivots.lows]
    .filter((p) => p.index >= start)
    .sort((a, b) => a.price - b.price);
  const tol = Math.max(atrNow * 0.8, last * 0.006);
  const clusters = [];
  for (const p of pts) {
    const c = clusters[clusters.length - 1];
    if (c && Math.abs(p.price - c.price) <= tol) {
      c.points.push(p);
      c.price = c.points.reduce((s, x) => s + x.price, 0) / c.points.length;
      c.lastIndex = Math.max(c.lastIndex, p.index);
    } else {
      clusters.push({ price: p.price, points: [p], lastIndex: p.index });
    }
  }
  const levels = clusters.map((c) => ({
    price: c.price,
    touches: c.points.length,
    lastIndex: c.lastIndex,
    strength: c.points.length + (c.lastIndex > n - 60 ? 1 : 0),
  }));
  const supports = levels
    .filter((l) => l.price < last)
    .sort((a, b) => b.price - a.price)
    .slice(0, 6)
    .sort((a, b) => b.strength - a.strength || b.price - a.price)
    .slice(0, 3)
    .sort((a, b) => b.price - a.price)
    .map((l) => ({ ...l, type: 'support' }));
  const resistances = levels
    .filter((l) => l.price > last)
    .sort((a, b) => a.price - b.price)
    .slice(0, 6)
    .sort((a, b) => b.strength - a.strength || a.price - b.price)
    .slice(0, 3)
    .sort((a, b) => a.price - b.price)
    .map((l) => ({ ...l, type: 'resistance' }));
  return { supports, resistances };
}

// ---------------------------------------------------------------------------
// Chart patterns
// ---------------------------------------------------------------------------

function minBetween(bars, a, b, key = 'low') {
  let m = Infinity; let idx = a;
  for (let i = a; i <= b; i++) if (bars[i][key] < m) { m = bars[i][key]; idx = i; }
  return { price: m, index: idx };
}

function maxBetween(bars, a, b, key = 'high') {
  let m = -Infinity; let idx = a;
  for (let i = a; i <= b; i++) if (bars[i][key] > m) { m = bars[i][key]; idx = i; }
  return { price: m, index: idx };
}

function line(bars, i1, p1, i2, p2) {
  return [{ time: bars[i1].time, value: p1 }, { time: bars[i2].time, value: p2 }];
}

function doubleTopBottom(bars, pivots, atrNow) {
  const out = [];
  const n = bars.length;
  const last = bars[n - 1].close;
  const recentFrom = n - 60;

  const hs = pivots.highs.filter((p) => p.index >= n - 120);
  for (let k = hs.length - 1; k >= 1; k--) {
    const h2 = hs[k];
    if (h2.index < recentFrom) break;
    const h1 = hs.slice(0, k).reverse().find((h) => h2.index - h.index >= 8 && Math.abs(h.price - h2.price) / h2.price < 0.025);
    if (!h1) continue;
    const trough = minBetween(bars, h1.index, h2.index, 'low');
    const depth = (Math.min(h1.price, h2.price) - trough.price);
    if (depth < Math.max(atrNow * 1.5, h2.price * 0.03)) continue;
    // Invalidated if price already broke well above the twin highs.
    if (last > Math.max(h1.price, h2.price) + atrNow * 0.5) continue;
    const confirmed = last < trough.price;
    if (last < trough.price - depth) continue; // already played out
    out.push({
      name: 'Double Top', type: BEAR, strength: confirmed ? 3 : 2, kind: 'chart', index: h2.index, time: h2.time,
      status: confirmed ? 'confirmed (neckline broken)' : 'forming (watch neckline)',
      description: `Two peaks near ${h1.price.toFixed(2)} with a neckline at ${trough.price.toFixed(2)}. A close below the neckline confirms the top.`,
      lines: [line(bars, h1.index, h1.price, h2.index, h2.price), line(bars, h1.index, trough.price, n - 1, trough.price)],
      target: trough.price - depth,
    });
    break;
  }

  const ls = pivots.lows.filter((p) => p.index >= n - 120);
  for (let k = ls.length - 1; k >= 1; k--) {
    const l2 = ls[k];
    if (l2.index < recentFrom) break;
    const l1 = ls.slice(0, k).reverse().find((l) => l2.index - l.index >= 8 && Math.abs(l.price - l2.price) / l2.price < 0.025);
    if (!l1) continue;
    const peak = maxBetween(bars, l1.index, l2.index, 'high');
    const height = peak.price - Math.max(l1.price, l2.price);
    if (height < Math.max(atrNow * 1.5, l2.price * 0.03)) continue;
    if (last < Math.min(l1.price, l2.price) - atrNow * 0.5) continue;
    const confirmed = last > peak.price;
    if (last > peak.price + height) continue; // already played out
    out.push({
      name: 'Double Bottom', type: BULL, strength: confirmed ? 3 : 2, kind: 'chart', index: l2.index, time: l2.time,
      status: confirmed ? 'confirmed (neckline broken)' : 'forming (watch neckline)',
      description: `Two lows near ${l1.price.toFixed(2)} with a neckline at ${peak.price.toFixed(2)}. A close above the neckline confirms the bottom.`,
      lines: [line(bars, l1.index, l1.price, l2.index, l2.price), line(bars, l1.index, peak.price, n - 1, peak.price)],
      target: peak.price + height,
    });
    break;
  }
  // A double top and a double bottom contradict each other; keep the more recent one.
  if (out.length === 2) return [out[0].index >= out[1].index ? out[0] : out[1]];
  return out;
}

function headAndShoulders(bars, pivots, atrNow) {
  const out = [];
  const n = bars.length;
  const last = bars[n - 1].close;
  const hs = pivots.highs.filter((p) => p.index >= n - 150);
  if (hs.length >= 3) {
    const [s1, head, s2] = hs.slice(-3);
    const shouldersClose = Math.abs(s1.price - s2.price) / head.price < 0.04;
    const headHigher = head.price > s1.price + atrNow && head.price > s2.price + atrNow;
    if (shouldersClose && headHigher && s2.index >= n - 40) {
      const t1 = minBetween(bars, s1.index, head.index, 'low');
      const t2 = minBetween(bars, head.index, s2.index, 'low');
      const neckAtEnd = t1.price + ((t2.price - t1.price) / (t2.index - t1.index || 1)) * (n - 1 - t1.index);
      if (last < head.price) {
        const confirmed = last < neckAtEnd;
        out.push({
          name: 'Head & Shoulders', type: BEAR, strength: confirmed ? 3 : 2, kind: 'chart', index: s2.index, time: s2.time,
          status: confirmed ? 'confirmed (neckline broken)' : 'forming (watch neckline)',
          description: 'Three peaks with the middle one highest. A break below the neckline signals a trend reversal down.',
          lines: [
            [{ time: s1.time, value: s1.price }, { time: head.time, value: head.price }, { time: s2.time, value: s2.price }],
            line(bars, t1.index, t1.price, n - 1, neckAtEnd),
          ],
          target: neckAtEnd - (head.price - (t1.price + t2.price) / 2),
        });
      }
    }
  }
  const ls = pivots.lows.filter((p) => p.index >= n - 150);
  if (ls.length >= 3) {
    const [s1, head, s2] = ls.slice(-3);
    const shouldersClose = Math.abs(s1.price - s2.price) / head.price < 0.04;
    const headLower = head.price < s1.price - atrNow && head.price < s2.price - atrNow;
    if (shouldersClose && headLower && s2.index >= n - 40) {
      const p1 = maxBetween(bars, s1.index, head.index, 'high');
      const p2 = maxBetween(bars, head.index, s2.index, 'high');
      const neckAtEnd = p1.price + ((p2.price - p1.price) / (p2.index - p1.index || 1)) * (n - 1 - p1.index);
      if (last > head.price) {
        const confirmed = last > neckAtEnd;
        out.push({
          name: 'Inverse Head & Shoulders', type: BULL, strength: confirmed ? 3 : 2, kind: 'chart', index: s2.index, time: s2.time,
          status: confirmed ? 'confirmed (neckline broken)' : 'forming (watch neckline)',
          description: 'Three troughs with the middle one lowest. A break above the neckline signals a trend reversal up.',
          lines: [
            [{ time: s1.time, value: s1.price }, { time: head.time, value: head.price }, { time: s2.time, value: s2.price }],
            line(bars, p1.index, p1.price, n - 1, neckAtEnd),
          ],
          target: neckAtEnd + ((p1.price + p2.price) / 2 - head.price),
        });
      }
    }
  }
  return out;
}

// Triangles, wedges and channels from regression lines through recent pivots.
function trendlineShapes(bars, pivots, atrNow, window = 80) {
  const n = bars.length;
  const start = n - window;
  const hs = pivots.highs.filter((p) => p.index >= start);
  const ls = pivots.lows.filter((p) => p.index >= start);
  if (hs.length < 2 || ls.length < 2) return [];
  const fit = (pts) => {
    const x0 = pts[0].index;
    // Linear fit with explicit x positions.
    const m = pts.length;
    let sx = 0, sy = 0, sxy = 0, sxx = 0;
    for (const p of pts) { const x = p.index - x0; sx += x; sy += p.price; sxy += x * p.price; sxx += x * x; }
    const d = m * sxx - sx * sx;
    const slope = d === 0 ? 0 : (m * sxy - sx * sy) / d;
    const intercept = (sy - slope * sx) / m;
    return { slope, at: (i) => intercept + slope * (i - x0) };
  };
  const hi = fit(hs);
  const lo = fit(ls);
  const flat = atrNow * 0.02; // slope (price per bar) treated as flat
  const hiS = hi.slope;
  const loS = lo.slope;
  const widthStart = hi.at(start) - lo.at(start);
  const widthEnd = hi.at(n - 1) - lo.at(n - 1);
  if (widthEnd <= 0 || widthStart <= 0) return [];
  const converging = widthEnd < widthStart * 0.75;
  const last = bars[n - 1].close;
  // Price must still be roughly inside the shape for it to be current.
  if (last > hi.at(n - 1) + atrNow * 1.5 || last < lo.at(n - 1) - atrNow * 1.5) return [];

  let name = null; let type = NEUTRAL; let description = '';
  if (Math.abs(hiS) <= flat && loS > flat && converging) {
    name = 'Ascending Triangle'; type = BULL;
    description = 'Flat resistance with rising lows: buyers keep stepping in higher. Usually breaks upward.';
  } else if (hiS < -flat && Math.abs(loS) <= flat && converging) {
    name = 'Descending Triangle'; type = BEAR;
    description = 'Flat support with falling highs: sellers are pressing. Usually breaks downward.';
  } else if (hiS < -flat && loS > flat && converging) {
    name = 'Symmetrical Triangle'; type = NEUTRAL;
    description = 'Highs falling and lows rising: volatility is compressing ahead of a breakout in either direction.';
  } else if (hiS > flat && loS > flat && converging) {
    name = 'Rising Wedge'; type = BEAR;
    description = 'Both trendlines rise but converge: upside momentum is weakening. Often breaks down.';
  } else if (hiS < -flat && loS < -flat && converging) {
    name = 'Falling Wedge'; type = BULL;
    description = 'Both trendlines fall but converge: downside momentum is weakening. Often breaks up.';
  } else if (hiS > flat && loS > flat) {
    name = 'Rising Channel'; type = BULL;
    description = 'Price is moving up between two parallel trendlines.';
  } else if (hiS < -flat && loS < -flat) {
    name = 'Falling Channel'; type = BEAR;
    description = 'Price is moving down between two parallel trendlines.';
  }
  if (!name) return [];
  const s = Math.min(hs[0].index, ls[0].index);
  return [{
    name, type, strength: 2, kind: 'chart', index: n - 1, time: bars[n - 1].time,
    status: `upper line ${hi.at(n - 1).toFixed(2)}, lower line ${lo.at(n - 1).toFixed(2)}`,
    description,
    lines: [line(bars, s, hi.at(s), n - 1, hi.at(n - 1)), line(bars, s, lo.at(s), n - 1, lo.at(n - 1))],
  }];
}

function signalEvents(bars, ind, pivots) {
  const out = [];
  const n = bars.length;
  const i = n - 1;
  const { close, volume, sma50, sma200, volSma20, high20, low20, macd, rsi } = ind;

  // Breakout / breakdown of the prior 20-bar range on above-average volume.
  for (let j = Math.max(21, n - 3); j < n; j++) {
    // Indices often report no volume: never claim 'high volume' without data.
    const volOk = volSma20[j] > 0 && volume[j] > volSma20[j] * 1.4;
    if (high20[j - 1] && close[j] > high20[j - 1]) {
      out.push({ name: volOk ? 'Breakout (high volume)' : 'Breakout', type: BULL, strength: volOk ? 3 : 2, kind: 'chart', index: j, time: bars[j].time,
        description: `Closed above the prior 20-bar high (${high20[j - 1].toFixed(2)})${volOk ? ' with strong volume' : ''}.` });
      break;
    }
    if (low20[j - 1] && close[j] < low20[j - 1]) {
      out.push({ name: volOk ? 'Breakdown (high volume)' : 'Breakdown', type: BEAR, strength: volOk ? 3 : 2, kind: 'chart', index: j, time: bars[j].time,
        description: `Closed below the prior 20-bar low (${low20[j - 1].toFixed(2)})${volOk ? ' with strong volume' : ''}.` });
      break;
    }
  }

  // Golden / death cross in the last 15 bars.
  for (let j = Math.max(1, n - 15); j < n; j++) {
    if (sma50[j] == null || sma200[j] == null || sma50[j - 1] == null || sma200[j - 1] == null) continue;
    if (sma50[j - 1] <= sma200[j - 1] && sma50[j] > sma200[j]) {
      out.push({ name: 'Golden Cross', type: BULL, strength: 2, kind: 'chart', index: j, time: bars[j].time,
        description: `50-${ind.unit || 'day'} average crossed above the 200-${ind.unit || 'day'} average: long-term trend turning up.` });
    } else if (sma50[j - 1] >= sma200[j - 1] && sma50[j] < sma200[j]) {
      out.push({ name: 'Death Cross', type: BEAR, strength: 2, kind: 'chart', index: j, time: bars[j].time,
        description: `50-${ind.unit || 'day'} average crossed below the 200-${ind.unit || 'day'} average: long-term trend turning down.` });
    }
  }

  // MACD crossovers in the last 3 bars.
  for (let j = Math.max(1, n - 3); j < n; j++) {
    const h0 = macd.hist[j - 1];
    const h1 = macd.hist[j];
    if (h0 == null || h1 == null) continue;
    if (h0 <= 0 && h1 > 0) out.push({ name: 'MACD Bullish Cross', type: BULL, strength: 1, kind: 'chart', index: j, time: bars[j].time,
      description: 'MACD line crossed above its signal line: momentum turning up.' });
    if (h0 >= 0 && h1 < 0) out.push({ name: 'MACD Bearish Cross', type: BEAR, strength: 1, kind: 'chart', index: j, time: bars[j].time,
      description: 'MACD line crossed below its signal line: momentum turning down.' });
  }

  // RSI divergences using the last two swing lows / highs.
  const lows = pivots.lows;
  if (lows.length >= 2) {
    const a = lows[lows.length - 2];
    const b = lows[lows.length - 1];
    if (b.index >= n - 20 && b.index - a.index >= 5 && b.price < a.price && rsi[a.index] != null && rsi[b.index] > rsi[a.index] + 3) {
      out.push({ name: 'Bullish RSI Divergence', type: BULL, strength: 2, kind: 'chart', index: b.index, time: b.time,
        description: 'Price made a lower low but RSI made a higher low: selling pressure is weakening.',
        lines: [line(bars, a.index, a.price, b.index, b.price)] });
    }
  }
  const highs = pivots.highs;
  if (highs.length >= 2) {
    const a = highs[highs.length - 2];
    const b = highs[highs.length - 1];
    if (b.index >= n - 20 && b.index - a.index >= 5 && b.price > a.price && rsi[a.index] != null && rsi[b.index] < rsi[a.index] - 3) {
      out.push({ name: 'Bearish RSI Divergence', type: BEAR, strength: 2, kind: 'chart', index: b.index, time: b.time,
        description: 'Price made a higher high but RSI made a lower high: buying pressure is weakening.',
        lines: [line(bars, a.index, a.price, b.index, b.price)] });
    }
  }
  return out;
}

export function trendSummary(closes, period = 50) {
  const seg = closes.slice(-period).map((v) => Math.log(v));
  const { slope, r2 } = linearFit(seg);
  const perBarPct = (Math.exp(slope) - 1) * 100;
  let label;
  if (r2 > 0.5 && slope > 0) label = 'Strong uptrend';
  else if (r2 > 0.5 && slope < 0) label = 'Strong downtrend';
  else if (r2 > 0.2 && slope > 0) label = 'Uptrend';
  else if (r2 > 0.2 && slope < 0) label = 'Downtrend';
  else label = 'Sideways / range-bound';
  return { label, slopePctPerBar: perBarPct, r2, period };
}

export function detectChartPatterns(bars, ind, pivots) {
  const n = bars.length;
  const atrNow = ind.atr[n - 1] || bars[n - 1].close * 0.02;
  return [
    ...doubleTopBottom(bars, pivots, atrNow),
    ...headAndShoulders(bars, pivots, atrNow),
    ...trendlineShapes(bars, pivots, atrNow),
    ...signalEvents(bars, ind, pivots),
  ];
}
