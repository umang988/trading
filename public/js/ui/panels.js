// Renders the analysis side panels and the backtest table.

import { fmtPrice, fmtNum, fmtPct, fmtRet, fmtTime, escapeHtml, arrow } from '../format.js';
import { SERIES_COLOR_VAR } from './chart.js';

const glyph = (tone) => (tone === 'up' ? '▲' : tone === 'down' ? '▼' : '■');

export function scoreBar(score, width = 100) {
  const pct = Math.min(100, Math.abs(score)) / 2; // half-track is 50%
  const cls = score >= 0 ? 'up' : 'down';
  return `<span class="scorebar" title="Score ${score} on a −100…+100 scale">
    <span class="track" style="width:${width}px"><span class="fill ${cls}" style="width:${pct}%"></span></span>
    <span class="val">${score > 0 ? '+' : ''}${score}</span></span>`;
}

export function signalBadge(signal) {
  return `<span class="badge ${signal.tone}">${glyph(signal.tone)} ${escapeHtml(signal.label)}</span>`;
}

export function renderSignal(el, a, data) {
  const s = a.signal;
  const needle = 50 + s.score / 2;
  const comps = s.components.map((c) => {
    const v = Math.round(c.value * 100);
    const off = c.weight < 0.05;
    return `<div class="component ${off ? 'off' : ''}" title="${off ? 'Down-weighted: this source has not proven reliable for this symbol' : `Weight ${(c.weight * 100).toFixed(0)}%`}">
      <span class="name">${escapeHtml(c.label)}${off ? ' <span class="muted">(low weight)</span>' : ''}</span>${scoreBar(v, 80)}<span></span></div>`;
  }).join('');
  el.innerHTML = `
    <div class="verdict">
      <div>
        <h3>Signal · ${escapeHtml(timeframeLabel(data.timeframe))}</h3>
        <div class="label ${s.tone}">${glyph(s.tone)} ${escapeHtml(s.label)}</div>
      </div>
      <div style="text-align:right">
        <div class="muted small">Score</div>
        <div style="font-size:22px;font-weight:700">${s.score > 0 ? '+' : ''}${s.score}</div>
        <div class="muted small">Confidence ${s.confidence}%</div>
      </div>
    </div>
    <div class="gauge" role="img" aria-label="Score ${s.score} from minus 100 (strong sell) to plus 100 (strong buy)">
      <div class="track"><span class="needle" style="left:${needle}%"></span></div>
      <div class="scale"><span>Strong sell</span><span>Hold</span><span>Strong buy</span></div>
    </div>
    <div class="components">${comps}</div>
    ${data.demo ? '<p class="callout warn">Simulated data: live prices could not be loaded, so this signal is for demonstration only.</p>' : ''}`;
}

function timeframeLabel(tf) {
  return { '15m': '15-minute', '1h': 'Hourly', '1d': 'Daily', '1wk': 'Weekly' }[tf] || tf;
}

export function renderPlan(el, a, data) {
  const pl = a.signal.plan;
  const cur = data.currency;
  const pctFrom = (v) => fmtPct((v / pl.entry - 1) * 100, 1);
  const title = pl.side === 'long' ? 'Trade plan (long)' : pl.side === 'watch' ? 'Levels to watch' : 'Trade plan (short / exit)';
  let note = '';
  if (pl.side === 'watch') note = '<p class="plan-note">No clear edge right now. These are the levels that would change the picture: a close above the target zone or below the stop zone.</p>';
  else if (pl.rr < 1.5) note = `<p class="plan-note warn">Reward-to-risk is only ${fmtNum(pl.rr, 1)}: the nearest ${pl.side === 'long' ? 'resistance' : 'support'} is close. Consider waiting for a better entry.</p>`;
  else note = `<p class="plan-note">Reward-to-risk ${fmtNum(pl.rr, 1)} : 1. Stop is ~2 ATR (or just beyond the nearest level), sized to normal volatility.</p>`;
  el.innerHTML = `
    <h2>${title}</h2>
    <dl class="kv">
      <dt>Entry (last close)</dt><dd>${fmtPrice(pl.entry, cur)}</dd>
      <dt>Stop-loss</dt><dd class="tone-down">${fmtPrice(pl.stop, cur)} <span class="muted small">${pctFrom(pl.stop)}</span></dd>
      <dt>Target 1</dt><dd class="tone-up">${fmtPrice(pl.target1, cur)} <span class="muted small">${pctFrom(pl.target1)}</span></dd>
      <dt>Target 2</dt><dd class="tone-up">${fmtPrice(pl.target2, cur)} <span class="muted small">${pctFrom(pl.target2)}</span></dd>
      <dt>Reward : risk</dt><dd>${fmtNum(pl.rr, 2)}</dd>
      <dt>ATR (typical bar range)</dt><dd>${fmtPrice(pl.atr, cur)}</dd>
    </dl>
    ${note}`;
}

export function renderReasons(el, a) {
  const pos = a.signal.reasons.filter((r) => r.impact > 0).slice(0, 7);
  const neg = a.signal.reasons.filter((r) => r.impact < 0).slice(0, 7);
  const li = (r, tone) => `<li><span class="g ${tone === 'up' ? 'tone-up' : 'tone-down'}" aria-hidden="true">${glyph(tone)}</span>
    <span>${escapeHtml(r.text)}<span class="src">${escapeHtml(r.source)}</span></span></li>`;
  el.innerHTML = `
    <h2>Why this signal</h2>
    <div class="reason-group"><h3>Bullish factors (${pos.length})</h3>
      ${pos.length ? `<ul class="reason-list">${pos.map((r) => li(r, 'up')).join('')}</ul>` : '<p class="muted small">None right now.</p>'}</div>
    <div class="reason-group"><h3>Bearish factors (${neg.length})</h3>
      ${neg.length ? `<ul class="reason-list">${neg.map((r) => li(r, 'down')).join('')}</ul>` : '<p class="muted small">None right now.</p>'}</div>`;
}

export function renderPatterns(el, a, data, onFocus) {
  const intraday = data.timeframe === '15m' || data.timeframe === '1h';
  const items = [
    ...a.chartPatterns.map((p) => ({ ...p, group: 'Chart pattern' })),
    ...a.recentCandles.map((p) => ({ ...p, group: 'Candlestick' })),
  ];
  const tone = (t) => (t === 'bullish' ? 'up' : t === 'bearish' ? 'down' : 'neutral');
  el.innerHTML = `
    <h2>Patterns found <span class="muted small">(${items.length})</span></h2>
    ${items.length ? `<ul class="pattern-list">${items.map((p, k) => `
      <li><button data-k="${k}" title="Show on chart">
        <div class="top"><b>${escapeHtml(p.name)}</b><span class="badge ${tone(p.type)}">${glyph(tone(p.type))} ${escapeHtml(p.type)}</span></div>
        <div class="desc">${escapeHtml(p.group)} · ${fmtTime(p.time, intraday)}${p.status ? ` · ${escapeHtml(p.status)}` : ''}</div>
        <div class="desc">${escapeHtml(p.description || '')}</div>
      </button></li>`).join('')}</ul>`
      : '<p class="muted small">No notable chart or candlestick patterns in the most recent bars.</p>'}
    <p class="muted small" style="margin:10px 0 0">Candles in the last 10 bars are listed; older ones are marked on the chart (strength ≥ 2).</p>`;
  el.querySelectorAll('button[data-k]').forEach((btn) => {
    btn.addEventListener('click', () => onFocus(items[Number(btn.dataset.k)].index));
  });
}

export function renderModel(el, a) {
  const m = a.model;
  if (m.probUp == null) {
    el.innerHTML = `<h2>ML prediction</h2><p class="muted">Not enough history to train and test a model on this timeframe.</p>`;
    return;
  }
  const mt = m.metrics;
  const up = Math.round(m.probUp * 100);
  const relText = {
    good: ['good', 'The model beat the naive baseline on unseen data and its bullish calls did better than average. Still noisy: treat it as one input.'],
    weak: ['warn', 'The model shows only a small or inconsistent edge on unseen data. It is given reduced weight in the signal.'],
    none: ['warn', 'On unseen data the model did not beat simply guessing the more common direction. Its prediction is shown for study but barely affects the signal.'],
  }[m.reliability] || ['warn', 'Insufficient data.'];
  el.innerHTML = `
    <h2>ML prediction <span class="muted small">(next ${m.horizon} bars)</span></h2>
    <div class="prob"><span class="big ${up >= 50 ? 'tone-up' : 'tone-down'}">${up}%</span><span class="muted">chance price is higher in ${m.horizon} bars</span></div>
    <div class="meter" role="img" aria-label="${up}% up, ${100 - up}% down">
      <span style="width:${up}%;background:var(--up)"></span><span style="width:${100 - up}%;background:var(--down)"></span>
    </div>
    <h3>Out-of-sample track record</h3>
    <dl class="kv" style="margin-top:6px">
      <dt>Predictions tested</dt><dd>${mt.n}</dd>
      <dt>Accuracy</dt><dd>${fmtPct(mt.accuracy * 100, 1, false)}</dd>
      <dt>Naive baseline</dt><dd>${fmtPct(mt.baseline * 100, 1, false)}</dd>
      <dt>Edge vs baseline</dt><dd class="${mt.edge > 0 ? 'tone-up' : 'tone-down'}">${arrow(mt.edge)} ${fmtPct(mt.edge * 100, 1)}</dd>
      <dt>Avg ${m.horizon}-bar return when model bullish</dt><dd>${fmtRet(mt.bullAvgRet, 2)} <span class="muted small">(n=${mt.bullCount})</span></dd>
      <dt>Avg ${m.horizon}-bar return overall</dt><dd>${fmtRet(mt.avgRet, 2)}</dd>
    </dl>
    <div class="callout ${relText[0]}"><b>Reliability: ${escapeHtml(m.reliability)}.</b> ${relText[1]}</div>
    <h3 style="margin-top:12px">Main drivers now</h3>
    <ul class="drivers">${m.drivers.map((d) => `<li><span>${escapeHtml(d.feature)}</span><span class="${d.direction === 'bullish' ? 'tone-up' : 'tone-down'}">${glyph(d.direction === 'bullish' ? 'up' : 'down')} ${d.direction}</span></li>`).join('')}</ul>
    <p class="muted small" style="margin:10px 0 0">Logistic regression on 17 technical features, retrained walk-forward (trained only on the past, tested on the following period).</p>`;
}

export function renderAnalogs(el, a, data) {
  const an = a.analogs;
  if (!an) { el.innerHTML = '<h2>Similar past setups</h2><p class="muted">Not enough history.</p>'; return; }
  const intraday = data.timeframe === '15m' || data.timeframe === '1h';
  const ratio = an.upCount / an.count;
  const rows = an.matches.slice(0, 6).map((m) => `<tr><td>${fmtTime(data.bars[m.end].time, intraday)}</td><td class="num ${m.ret >= 0 ? 'tone-up' : 'tone-down'}">${arrow(m.ret)} ${fmtRet(m.ret, 1)}</td></tr>`).join('');
  el.innerHTML = `
    <h2>Similar past setups</h2>
    <p style="margin:0 0 8px">The last ${an.window} bars look most like these ${an.count} moments in this chart's history.
      Afterwards, <b>${an.upCount} of ${an.count}</b> rose over ${an.horizon} bars.</p>
    <div class="meter" role="img" aria-label="${an.upCount} rose, ${an.count - an.upCount} fell">
      <span style="width:${ratio * 100}%;background:var(--up)"></span><span style="width:${(1 - ratio) * 100}%;background:var(--down)"></span>
    </div>
    <dl class="kv">
      <dt>Average outcome</dt><dd>${fmtRet(an.avgRet, 2)}</dd>
      <dt>Median outcome</dt><dd>${fmtRet(an.medianRet, 2)}</dd>
      <dt>Best / worst</dt><dd>${fmtRet(an.best, 1)} / ${fmtRet(an.worst, 1)}</dd>
    </dl>
    <table style="margin-top:10px"><thead><tr><th>Closest matches</th><th class="num">Next ${an.horizon} bars</th></tr></thead><tbody>${rows}</tbody></table>
    <p class="muted small" style="margin:10px 0 0">The dashed violet line on the chart is the average path after these matches: a scenario, not a forecast.</p>`;
}

export function renderStats(el, a, data) {
  const l = a.last;
  const cur = data.currency;
  const lv = (arr) => arr.map((x) => `${fmtPrice(x.price, cur)} <span class="muted small">(${x.touches}×)</span>`).join('<br>') || '—';
  el.innerHTML = `
    <h2>Key stats &amp; levels</h2>
    <dl class="kv">
      <dt>Trend (50 bars)</dt><dd>${escapeHtml(a.trend.label)}</dd>
      <dt>RSI 14</dt><dd>${fmtNum(l.rsi, 1)}</dd>
      <dt>Volatility (ATR)</dt><dd>${fmtPct(l.atrPct, 2, false)} per bar</dd>
      <dt>${data.timeframe === '1d' ? '52-week' : 'Recent'} high</dt><dd>${fmtPrice(l.high52, cur)}</dd>
      <dt>${data.timeframe === '1d' ? '52-week' : 'Recent'} low</dt><dd>${fmtPrice(l.low52, cur)}</dd>
      <dt>Resistance</dt><dd>${lv(a.levels.resistances)}</dd>
      <dt>Support</dt><dd>${lv(a.levels.supports)}</dd>
    </dl>
    <p class="muted small" style="margin:10px 0 0">Levels cluster swing highs/lows from the last 250 bars; (n×) = number of touches.</p>`;
}

export function renderBacktest(tableEl, periodEl, noteEl, a, data) {
  const bt = a.backtests;
  if (!bt) {
    tableEl.innerHTML = '';
    periodEl.textContent = '';
    noteEl.textContent = 'Not enough history for a backtest on this timeframe.';
    return false;
  }
  const intraday = data.timeframe === '15m' || data.timeframe === '1h';
  periodEl.textContent = `${fmtTime(bt.startTime, intraday)} → ${fmtTime(bt.endTime, intraday)} · ${bt.bars} bars`;
  tableEl.innerHTML = `
    <thead><tr><th>Strategy</th><th class="num">Return</th><th class="num" title="Largest peak-to-trough fall">Max DD</th><th class="num">Trades</th><th class="num">Win %</th><th class="num" title="Share of time holding a position">In market</th></tr></thead>
    <tbody>${bt.results.map((r) => `
      <tr><td><span class="sw" style="background:var(${SERIES_COLOR_VAR[r.name] || '--text-2'})"></span>${escapeHtml(r.name)}</td>
      <td class="num ${r.totalReturn >= 0 ? 'tone-up' : 'tone-down'}">${arrow(r.totalReturn)} ${fmtRet(r.totalReturn, 1)}</td>
      <td class="num">${fmtRet(r.maxDrawdown, 1)}</td>
      <td class="num">${r.name === 'Buy & hold' ? '—' : r.trades}</td>
      <td class="num">${r.name === 'Buy & hold' ? '—' : fmtPct(r.winRate * 100, 0, false)}</td>
      <td class="num">${fmtPct(r.exposure * 100, 0, false)}</td></tr>`).join('')}
    </tbody>`;
  const strat = bt.results.find((r) => r.name === 'Signal strategy');
  const bh = bt.results.find((r) => r.name === 'Buy & hold');
  const beat = strat && bh && strat.totalReturn > bh.totalReturn;
  noteEl.innerHTML = `${beat
    ? `On this symbol the signal strategy <b>beat</b> buy &amp; hold over the test period${strat.maxDrawdown > bh.maxDrawdown ? ' with a smaller drawdown' : ''}.`
    : 'On this symbol the signal strategy <b>did not beat</b> buy &amp; hold over the test period. That is common: timing signals often underperform simply holding.'}
    Long-only; signals act at the next bar's open; ${(bt.cost * 100).toFixed(1)}% cost per trade side; 2.5 ATR stop-loss for the signal strategy. The ML strategy uses only out-of-sample predictions.`;
  return true;
}
