// Price chart built on TradingView Lightweight Charts (Apache-2.0).
// Pane 0: candles (hollow = up, filled = down) + volume + overlays + markers.
// Pane 1: RSI.  Pane 2: MACD.

import {
  createChart, CandlestickSeries, HistogramSeries, LineSeries, createSeriesMarkers,
  LineStyle, CrosshairMode, ColorType,
} from '/vendor/lightweight-charts.mjs';
import { fmtPrice, fmtNum, fmtPct, fmtCompact, fmtTime, escapeHtml } from '../format.js';

export const OVERLAYS = [
  { key: 'sma20', label: 'SMA 20', color: '--s1', default: true },
  { key: 'sma50', label: 'SMA 50', color: '--s2', default: true },
  { key: 'sma200', label: 'SMA 200', color: '--s3', default: true },
  { key: 'bb', label: 'Bollinger', color: '--band', default: false },
  { key: 'levels', label: 'Support / resistance', color: '--text-2', default: true },
  { key: 'patterns', label: 'Candle patterns', color: '--text-2', default: true },
  { key: 'shapes', label: 'Chart patterns', color: '--text-2', default: true },
  { key: 'trades', label: 'Backtest trades', color: '--text-2', default: false },
  { key: 'projection', label: 'Analog projection', color: '--s3', default: true },
];

const css = (name) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();

function withAlpha(color, alpha) {
  const c = color.trim();
  if (c.startsWith('#') && (c.length === 7 || c.length === 4)) {
    const hex = c.length === 4 ? c.slice(1).split('').map((x) => x + x).join('') : c.slice(1);
    const n = parseInt(hex, 16);
    return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${alpha})`;
  }
  return c;
}

function palette() {
  return {
    surface: css('--surface'), text: css('--text'), text2: css('--text-2'), grid: css('--grid'), axis: css('--axis'),
    border: css('--axis'), up: css('--up'), down: css('--down'), s1: css('--s1'), s2: css('--s2'), s3: css('--s3'),
    band: css('--band'), warning: css('--warning'),
  };
}

const lineOpts = (color, width = 2, extra = {}) => ({
  color, lineWidth: width, priceLineVisible: false, lastValueVisible: false, crosshairMarkerVisible: false, ...extra,
});

export class PriceChart {
  constructor(container, legendEl) {
    this.container = container;
    this.legendEl = legendEl;
    this.toggles = Object.fromEntries(OVERLAYS.map((o) => [o.key, o.default]));
    this.priceLines = [];
    this.alertLines = [];
    this.alertLevels = [];
    this.shapeSeries = [];
    this.data = null;
    this.analysis = null;
    this.build();
  }

  build() {
    const p = palette();
    this.p = p;
    this.chart = createChart(this.container, {
      autoSize: true,
      layout: {
        background: { type: ColorType.Solid, color: p.surface },
        textColor: p.text2,
        fontFamily: 'system-ui, -apple-system, "Segoe UI", sans-serif',
        fontSize: 11,
        panes: { separatorColor: p.grid, separatorHoverColor: withAlpha(p.text2, 0.2), enableResize: true },
        attributionLogo: true,
      },
      grid: { vertLines: { color: p.grid }, horzLines: { color: p.grid } },
      rightPriceScale: { borderColor: p.axis },
      timeScale: { borderColor: p.axis, rightOffset: 6, minBarSpacing: 1.5 },
      crosshair: { mode: CrosshairMode.Normal },
      localization: { priceFormatter: (v) => fmtNum(v, Math.abs(v) < 1 ? 4 : 2) },
    });

    this.candles = this.chart.addSeries(CandlestickSeries, {
      upColor: 'rgba(0,0,0,0)', downColor: p.down,
      borderUpColor: p.up, borderDownColor: p.down,
      wickUpColor: p.up, wickDownColor: p.down,
      borderVisible: true,
    }, 0);
    this.candles.priceScale().applyOptions({ scaleMargins: { top: 0.08, bottom: 0.2 } });

    this.volume = this.chart.addSeries(HistogramSeries, {
      priceFormat: { type: 'volume' }, priceScaleId: 'vol', lastValueVisible: false, priceLineVisible: false,
    }, 0);
    this.volume.priceScale().applyOptions({ scaleMargins: { top: 0.84, bottom: 0 } });

    this.sma20 = this.chart.addSeries(LineSeries, lineOpts(p.s1), 0);
    this.sma50 = this.chart.addSeries(LineSeries, lineOpts(p.s2), 0);
    this.sma200 = this.chart.addSeries(LineSeries, lineOpts(p.s3), 0);
    this.bbUpper = this.chart.addSeries(LineSeries, lineOpts(p.band, 1), 0);
    this.bbLower = this.chart.addSeries(LineSeries, lineOpts(p.band, 1), 0);
    this.projection = this.chart.addSeries(LineSeries, lineOpts(p.s3, 2, { lineStyle: LineStyle.Dashed, lastValueVisible: true, title: 'Projection' }), 0);

    this.rsi = this.chart.addSeries(LineSeries, lineOpts(p.s1, 2, { lastValueVisible: true, priceFormat: { type: 'price', precision: 1, minMove: 0.1 } }), 1);
    this.rsiHi = this.rsi.createPriceLine({ price: 70, color: withAlpha(p.down, 0.6), lineWidth: 1, lineStyle: LineStyle.Solid, axisLabelVisible: false, title: '70' });
    this.rsiLo = this.rsi.createPriceLine({ price: 30, color: withAlpha(p.up, 0.7), lineWidth: 1, lineStyle: LineStyle.Solid, axisLabelVisible: false, title: '30' });

    this.macdHist = this.chart.addSeries(HistogramSeries, { priceLineVisible: false, lastValueVisible: false }, 2);
    this.macdLine = this.chart.addSeries(LineSeries, lineOpts(p.s1, 2), 2);
    this.macdSignal = this.chart.addSeries(LineSeries, lineOpts(p.s2, 2), 2);

    const panes = this.chart.panes();
    if (panes[0]) panes[0].setStretchFactor(5);
    if (panes[1]) panes[1].setStretchFactor(1.3);
    if (panes[2]) panes[2].setStretchFactor(1.3);

    this.markers = createSeriesMarkers(this.candles, []);
    this.chart.subscribeCrosshairMove((param) => this.updateLegend(param));
  }

  applyTheme() {
    const p = palette();
    this.p = p;
    this.chart.applyOptions({
      layout: { background: { type: ColorType.Solid, color: p.surface }, textColor: p.text2, panes: { separatorColor: p.grid } },
      grid: { vertLines: { color: p.grid }, horzLines: { color: p.grid } },
      rightPriceScale: { borderColor: p.axis },
      timeScale: { borderColor: p.axis },
    });
    this.candles.applyOptions({ downColor: p.down, borderUpColor: p.up, borderDownColor: p.down, wickUpColor: p.up, wickDownColor: p.down });
    this.sma20.applyOptions({ color: p.s1 });
    this.sma50.applyOptions({ color: p.s2 });
    this.sma200.applyOptions({ color: p.s3 });
    this.bbUpper.applyOptions({ color: p.band });
    this.bbLower.applyOptions({ color: p.band });
    this.projection.applyOptions({ color: p.s3 });
    this.rsi.applyOptions({ color: p.s1 });
    this.rsiHi.applyOptions({ color: withAlpha(p.down, 0.6) });
    this.rsiLo.applyOptions({ color: withAlpha(p.up, 0.7) });
    this.macdLine.applyOptions({ color: p.s1 });
    this.macdSignal.applyOptions({ color: p.s2 });
    if (this.data) this.render(false);
    else this.drawAlertLines();
  }

  /** Active price alerts for this symbol, drawn as dashed threshold lines. @param {{price:number, op:'above'|'below'}[]} levels */
  setAlertLevels(levels = []) {
    this.alertLevels = levels;
    this.drawAlertLines();
  }

  drawAlertLines() {
    for (const pl of this.alertLines) this.candles.removePriceLine(pl);
    this.alertLines = this.alertLevels.map((l) => this.candles.createPriceLine({
      price: l.price, color: this.p.warning, lineWidth: 1, lineStyle: LineStyle.Dashed, axisLabelVisible: true,
      title: `Alert ${l.op === 'above' ? '▲' : '▼'}`,
    }));
  }

  setData(data, analysis) {
    this.data = data;
    this.analysis = analysis;
    this.patternsAt = new Map();
    for (const c of [...analysis.candles, ...analysis.chartPatterns]) {
      if (!this.patternsAt.has(c.index)) this.patternsAt.set(c.index, []);
      this.patternsAt.get(c.index).push(c);
    }
    this.intraday = data.timeframe === '15m' || data.timeframe === '1h';
    this.chart.applyOptions({ timeScale: { timeVisible: this.intraday, secondsVisible: false } });
    this.render(true);
  }

  setToggle(key, on) {
    this.toggles[key] = on;
    if (this.data) this.render(false);
  }

  render(resetView) {
    const { bars } = this.data;
    const a = this.analysis;
    const ind = a.ind;
    const p = this.p;
    const t = this.toggles;
    const n = bars.length;
    const line = (arr) => {
      const out = [];
      for (let i = 0; i < n; i++) if (arr[i] !== null && arr[i] !== undefined) out.push({ time: bars[i].time, value: arr[i] });
      return out;
    };

    this.candles.setData(bars.map((b) => ({ time: b.time, open: b.open, high: b.high, low: b.low, close: b.close })));
    this.volume.setData(bars.map((b, i) => ({
      time: b.time,
      value: b.volume || 0,
      color: withAlpha(i > 0 && b.close < bars[i - 1].close ? p.down : p.up, 0.35),
    })));

    this.sma20.setData(t.sma20 ? line(ind.sma20) : []);
    this.sma50.setData(t.sma50 ? line(ind.sma50) : []);
    this.sma200.setData(t.sma200 ? line(ind.sma200) : []);
    this.bbUpper.setData(t.bb ? line(ind.bb.upper) : []);
    this.bbLower.setData(t.bb ? line(ind.bb.lower) : []);

    this.rsi.setData(line(ind.rsi));
    this.macdHist.setData(bars.map((b, i) => {
      const v = ind.macd.hist[i];
      if (v === null) return { time: b.time };
      return { time: b.time, value: v, color: withAlpha(v >= 0 ? p.up : p.down, 0.55) };
    }));
    this.macdLine.setData(line(ind.macd.macd));
    this.macdSignal.setData(line(ind.macd.signal));

    // Support / resistance price lines.
    for (const pl of this.priceLines) this.candles.removePriceLine(pl);
    this.priceLines = [];
    if (t.levels) {
      a.levels.supports.forEach((l, k) => this.priceLines.push(this.candles.createPriceLine({
        price: l.price, color: withAlpha(p.up, 0.75), lineWidth: 1, lineStyle: LineStyle.Solid, axisLabelVisible: true, title: `S${k + 1}`,
      })));
      a.levels.resistances.forEach((l, k) => this.priceLines.push(this.candles.createPriceLine({
        price: l.price, color: withAlpha(p.down, 0.75), lineWidth: 1, lineStyle: LineStyle.Solid, axisLabelVisible: true, title: `R${k + 1}`,
      })));
    }

    this.drawAlertLines();

    // Chart-pattern trendlines.
    for (const s of this.shapeSeries) this.chart.removeSeries(s);
    this.shapeSeries = [];
    if (t.shapes) {
      for (const pat of a.chartPatterns) {
        if (!pat.lines) continue;
        const color = pat.type === 'bullish' ? p.up : pat.type === 'bearish' ? p.down : p.text2;
        for (const pts of pat.lines) {
          const dedup = [];
          for (const pt of [...pts].sort((x, y) => x.time - y.time)) {
            if (dedup.length && dedup[dedup.length - 1].time === pt.time) dedup[dedup.length - 1] = pt;
            else dedup.push(pt);
          }
          if (dedup.length < 2) continue;
          const s = this.chart.addSeries(LineSeries, lineOpts(color, 2, { lineStyle: LineStyle.Solid, autoscaleInfoProvider: () => null }), 0);
          s.setData(dedup);
          this.shapeSeries.push(s);
        }
      }
    }

    // Analog projection into the future.
    this.projection.setData(t.projection && a.analogs ? this.projectionPoints() : []);

    // Markers: candle patterns (strength >= 2) and backtest trades.
    const markers = [];
    if (t.patterns) {
      const byIndex = new Map();
      for (const c of a.candles) {
        if (c.strength < 2 || c.type === 'neutral') continue;
        const prev = byIndex.get(c.index);
        if (!prev || c.strength > prev.strength) byIndex.set(c.index, c);
      }
      for (const c of byIndex.values()) {
        // Arrows only: names would collide; the hover legend names the pattern.
        markers.push(c.type === 'bullish'
          ? { time: c.time, position: 'belowBar', shape: 'arrowUp', color: p.up, size: 1 }
          : { time: c.time, position: 'aboveBar', shape: 'arrowDown', color: p.down, size: 1 });
      }
    }
    if (t.trades && a.backtests) {
      const strat = a.backtests.results.find((r) => r.name === 'Signal strategy');
      for (const tr of strat?.tradeList || []) {
        markers.push({ time: tr.entryTime, position: 'belowBar', shape: 'circle', color: p.s1, text: 'Buy' });
        if (!tr.open) markers.push({ time: tr.exitTime, position: 'aboveBar', shape: 'circle', color: p.s2, text: tr.stopped ? 'Stop' : 'Sell' });
      }
    }
    markers.sort((x, y) => x.time - y.time);
    this.markers.setMarkers(markers);

    if (resetView) {
      const visible = this.intraday ? 160 : this.data.timeframe === '1wk' ? 160 : 260;
      this.chart.timeScale().setVisibleLogicalRange({ from: Math.max(0, n - visible), to: n + (t.projection ? 14 : 6) });
    }
    this.updateLegend(null);
  }

  projectionPoints() {
    const { bars } = this.data;
    const a = this.analysis.analogs;
    const n = bars.length;
    const last = bars[n - 1];
    const times = futureTimes(bars, a.horizon);
    return [{ time: last.time, value: last.close }, ...a.avgPath.map((r, k) => ({ time: times[k], value: last.close * (1 + r) }))];
  }

  focusIndex(index) {
    const n = this.data.bars.length;
    const half = 60;
    this.chart.timeScale().setVisibleLogicalRange({ from: Math.max(0, index - half), to: Math.min(n + 10, index + half) });
  }

  updateLegend(param) {
    if (!this.data) return;
    const { bars, currency } = this.data;
    const ind = this.analysis.ind;
    let i = bars.length - 1;
    if (param && param.time !== undefined) {
      const idx = this.indexByTime(param.time);
      if (idx >= 0) i = idx;
    }
    const b = bars[i];
    const prev = bars[i - 1] || b;
    const chg = (b.close / prev.close - 1) * 100;
    const tone = chg > 0 ? 'tone-up' : chg < 0 ? 'tone-down' : 'tone-neutral';
    const sw = (v) => `<span class="sw" style="background:var(${v})"></span>`;
    const t = this.toggles;
    const ma = [
      t.sma20 && `${sw('--s1')}<span class="k">SMA20</span>${fmtNum(ind.sma20[i])}`,
      t.sma50 && `${sw('--s2')}<span class="k">SMA50</span>${fmtNum(ind.sma50[i])}`,
      t.sma200 && `${sw('--s3')}<span class="k">SMA200</span>${fmtNum(ind.sma200[i])}`,
      t.bb && `${sw('--band')}<span class="k">BB</span>${fmtNum(ind.bb.lower[i])} – ${fmtNum(ind.bb.upper[i])}`,
    ].filter(Boolean);
    const pats = this.patternsAt?.get(i) || [];
    this.legendEl.innerHTML = `
      <div class="row"><b>${escapeHtml(this.data.symbol)}</b><span class="muted">${fmtTime(b.time, this.intraday)}</span></div>
      <div class="row tabular">
        <span><span class="k">O</span>${fmtPrice(b.open, currency)}</span>
        <span><span class="k">H</span>${fmtPrice(b.high, currency)}</span>
        <span><span class="k">L</span>${fmtPrice(b.low, currency)}</span>
        <span><span class="k">C</span>${fmtPrice(b.close, currency)}</span>
        <span class="${tone}">${chg > 0 ? '▲' : chg < 0 ? '▼' : ''} ${fmtPct(chg)}</span>
        ${b.volume ? `<span><span class="k">Vol</span>${fmtCompact(b.volume)}</span>` : ''}
      </div>
      ${ma.length ? `<div class="row tabular">${ma.map((m) => `<span>${m}</span>`).join('')}</div>` : ''}
      ${pats.length ? `<div class="row">${pats.map((x) => `<span class="${x.type === 'bullish' ? 'tone-up' : x.type === 'bearish' ? 'tone-down' : 'muted'}">${x.type === 'bullish' ? '▲' : x.type === 'bearish' ? '▼' : '■'} ${escapeHtml(x.name)}</span>`).join('')}</div>` : ''}
      <div class="row tabular">
        <span>${sw('--s1')}<span class="k">RSI 14</span>${fmtNum(ind.rsi[i], 1)}</span>
        <span>${sw('--s1')}<span class="k">MACD</span>${fmtNum(ind.macd.macd[i])}</span>
        <span>${sw('--s2')}<span class="k">Signal</span>${fmtNum(ind.macd.signal[i])}</span>
      </div>`;
  }

  indexByTime(time) {
    const bars = this.data.bars;
    let lo = 0;
    let hi = bars.length - 1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (bars[mid].time === time) return mid;
      if (bars[mid].time < time) lo = mid + 1; else hi = mid - 1;
    }
    return -1;
  }

  destroy() {
    this.chart.remove();
  }
}

// Generate future bar times continuing the series' spacing; skips weekends when
// the instrument does not trade on weekends.
export function futureTimes(bars, count) {
  const n = bars.length;
  const diffs = [];
  for (let i = Math.max(1, n - 30); i < n; i++) diffs.push(bars[i].time - bars[i - 1].time);
  diffs.sort((a, b) => a - b);
  const step = diffs[Math.floor(diffs.length / 2)] || 86400;
  const tradesWeekends = bars.slice(-60).some((b) => [0, 6].includes(new Date(b.time * 1000).getUTCDay()));
  const out = [];
  let t = bars[n - 1].time;
  while (out.length < count) {
    t += step;
    if (step <= 86400 && !tradesWeekends) {
      const day = new Date(t * 1000).getUTCDay();
      if (day === 0 || day === 6) continue;
    }
    out.push(t);
  }
  return out;
}

// Small equity-curve chart for the backtest card.
export class EquityChart {
  constructor(container) {
    this.container = container;
    const p = palette();
    this.chart = createChart(container, {
      autoSize: true,
      layout: { background: { type: ColorType.Solid, color: p.surface }, textColor: p.text2, fontSize: 11, attributionLogo: false },
      grid: { vertLines: { visible: false }, horzLines: { color: p.grid } },
      rightPriceScale: { borderColor: p.axis },
      timeScale: { borderColor: p.axis },
      handleScroll: false,
      handleScale: false,
      localization: { priceFormatter: (v) => `${((v - 1) * 100).toFixed(0)}%` },
    });
    this.series = [];
  }

  setData(results) {
    for (const s of this.series) this.chart.removeSeries(s);
    this.series = [];
    const p = palette();
    const colorFor = { 'Signal strategy': p.s1, 'ML model strategy': p.s3, 'Buy & hold': p.s2 };
    for (const r of results) {
      const s = this.chart.addSeries(LineSeries, lineOpts(colorFor[r.name] || p.text2, 2, { lastValueVisible: true, title: '' }));
      s.setData(r.curve);
      this.series.push(s);
    }
    this.chart.timeScale().fitContent();
  }

  applyTheme() {
    const p = palette();
    this.chart.applyOptions({
      layout: { background: { type: ColorType.Solid, color: p.surface }, textColor: p.text2 },
      grid: { horzLines: { color: p.grid } },
      rightPriceScale: { borderColor: p.axis },
      timeScale: { borderColor: p.axis },
    });
  }
}

export const SERIES_COLOR_VAR = { 'Signal strategy': '--s1', 'ML model strategy': '--s3', 'Buy & hold': '--s2' };
