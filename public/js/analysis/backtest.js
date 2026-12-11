// Long-only backtester. Decisions are made on a bar's close and executed at the
// NEXT bar's open (no look-ahead). Costs are charged per side.

function runPositions(bars, start, wantLong, { cost = 0.001, stopAtr = null, atr = null } = {}) {
  let equity = 1;
  let inPos = false;
  let entryPrice = 0;
  let stopPrice = 0;
  let entryEquity = 1;
  let entryIndex = 0;
  let barsIn = 0;
  const trades = [];
  const curve = [];
  let pendingEnter = false;
  let pendingExit = false;

  for (let i = start; i < bars.length; i++) {
    const b = bars[i];
    // Execute orders decided on the previous bar's close at this bar's open.
    if (pendingEnter && !inPos) {
      inPos = true;
      entryPrice = b.open;
      entryEquity = equity;
      entryIndex = i;
      equity *= 1 - cost;
      stopPrice = stopAtr && atr[i - 1] ? entryPrice - stopAtr * atr[i - 1] : -Infinity;
    } else if (pendingExit && inPos) {
      equity *= (b.open / bars[i - 1].close) * (1 - cost);
      trades.push({ entryIndex, exitIndex: i, entryTime: bars[entryIndex].time, exitTime: b.time, entry: entryPrice, exit: b.open, ret: equity / entryEquity - 1 });
      inPos = false;
    }
    pendingEnter = false;
    pendingExit = false;

    if (inPos) {
      barsIn++;
      const ref = i === entryIndex ? entryPrice : bars[i - 1].close;
      if (b.low <= stopPrice) {
        const fill = Math.min(b.open, stopPrice);
        equity *= (fill / ref) * (1 - cost);
        trades.push({ entryIndex, exitIndex: i, entryTime: bars[entryIndex].time, exitTime: b.time, entry: entryPrice, exit: fill, ret: equity / entryEquity - 1, stopped: true });
        inPos = false;
      } else {
        equity *= b.close / ref;
      }
    }
    curve.push({ time: b.time, value: equity });

    if (i < bars.length - 1) {
      const want = wantLong(i, inPos);
      if (want && !inPos) pendingEnter = true;
      else if (!want && inPos) pendingExit = true;
    }
  }
  // Mark open trade to market at the end.
  if (inPos) {
    const last = bars[bars.length - 1];
    trades.push({ entryIndex, exitIndex: bars.length - 1, entryTime: bars[entryIndex].time, exitTime: last.time, entry: entryPrice, exit: last.close, ret: equity / entryEquity - 1, open: true });
  }
  return { equity, trades, curve, exposure: barsIn / Math.max(1, bars.length - start) };
}

function maxDrawdown(curve) {
  let peak = -Infinity;
  let mdd = 0;
  for (const p of curve) {
    if (p.value > peak) peak = p.value;
    const dd = p.value / peak - 1;
    if (dd < mdd) mdd = dd;
  }
  return mdd;
}

function summarize(name, res) {
  const closed = res.trades;
  const wins = closed.filter((t) => t.ret > 0).length;
  return {
    name,
    totalReturn: res.equity - 1,
    trades: closed.length,
    winRate: closed.length ? wins / closed.length : 0,
    avgTrade: closed.length ? closed.reduce((s, t) => s + t.ret, 0) / closed.length : 0,
    maxDrawdown: maxDrawdown(res.curve),
    exposure: res.exposure,
    curve: res.curve,
    tradeList: closed,
  };
}

/**
 * @param bars        OHLC bars
 * @param ind         indicator set (needs atr)
 * @param techScores  technical score series in [-1,1] (null during warm-up)
 * @param model       directionModel() output (optional; uses its out-of-sample predictions)
 */
export function runBacktests(bars, ind, techScores, model, { cost = 0.001, entry = 0.25, exit = -0.05 } = {}) {
  const firstScore = techScores.findIndex((s) => s !== null);
  let start = Math.max(firstScore, 1);
  const probByIndex = new Map();
  if (model && model.oos && model.oos.length) {
    for (const o of model.oos) probByIndex.set(o.index, o.prob);
    start = Math.max(start, model.oos[0].index);
  }
  if (start < 1 || start >= bars.length - 20) return null;

  const signal = runPositions(bars, start, (i, inPos) => {
    const s = techScores[i];
    if (s === null) return inPos;
    return inPos ? s > exit : s >= entry;
  }, { cost, stopAtr: 2.5, atr: ind.atr });

  // Buy & hold enters on the same bar as the earliest possible strategy entry.
  const buyHold = runPositions(bars, start, () => true, { cost });

  const results = [summarize('Signal strategy', signal), summarize('Buy & hold', buyHold)];

  if (probByIndex.size) {
    const ml = runPositions(bars, start, (i, inPos) => {
      const p = probByIndex.get(i);
      if (p === undefined) return inPos;
      return inPos ? p > 0.5 : p > 0.55;
    }, { cost });
    results.splice(1, 0, summarize('ML model strategy', ml));
  }

  return {
    startTime: bars[start].time,
    endTime: bars[bars.length - 1].time,
    bars: bars.length - start,
    cost,
    results,
  };
}
