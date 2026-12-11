// Market strip under the top bar: NSE/BSE session status (IST) and the main
// Indian indices with today's change and an intraday sparkline.

import { getQuotes } from '../trade-api.js';
import { marketPhase, looksLikeHoliday, istClock } from '../shared/india.js';
import { fmtNum, fmtPct, escapeHtml } from '../format.js';

export const TICKER = [
  { symbol: '^NSEI', label: 'NIFTY 50' },
  { symbol: '^BSESN', label: 'SENSEX' },
  { symbol: '^NSEBANK', label: 'BANK NIFTY' },
  { symbol: '^CNXIT', label: 'NIFTY IT' },
  { symbol: '^NSEMDCP50', label: 'MIDCAP 50' },
  { symbol: '^INDIAVIX', label: 'INDIA VIX' },
  { symbol: 'INR=X', label: 'USD/INR' },
];

// Sparkline: de-emphasised line, hairline at the previous close, accent dot on the latest value.
function sparkline(values, prevClose) {
  if (!values || values.length < 2) return '';
  const W = 64;
  const H = 22;
  const pad = 2.5;
  const all = prevClose ? [...values, prevClose] : values;
  const lo = Math.min(...all);
  const hi = Math.max(...all);
  const span = hi - lo || 1;
  const x = (i) => pad + (i / (values.length - 1)) * (W - 2 * pad);
  const y = (v) => H - pad - ((v - lo) / span) * (H - 2 * pad);
  const pts = values.map((v, i) => `${x(i).toFixed(1)},${y(v).toFixed(1)}`).join(' ');
  const last = values[values.length - 1];
  const base = prevClose ? `<line x1="${pad}" x2="${W - pad}" y1="${y(prevClose).toFixed(1)}" y2="${y(prevClose).toFixed(1)}" class="base"/>` : '';
  return `<svg class="spark" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" aria-hidden="true">${base}<polyline points="${pts}"/><circle cx="${x(values.length - 1).toFixed(1)}" cy="${y(last).toFixed(1)}" r="2.25"/></svg>`;
}

export class Ticker {
  constructor(el, { onOpen, onStatus } = {}) {
    this.el = el;
    this.onOpen = onOpen;
    this.onStatus = onStatus;
    this.quotes = new Map();
    this.timer = null;
    this.status = marketPhase();
    el.innerHTML = `
      <div class="mkt" id="mkt-status" role="status" aria-live="polite"></div>
      <div class="tick-list" role="list">${TICKER.map((t) => `
        <button class="tick" role="listitem" data-symbol="${escapeHtml(t.symbol)}" title="Open ${escapeHtml(t.label)} chart">
          <span class="t-name">${escapeHtml(t.label)}</span>
          <span class="t-val">—</span>
          <span class="t-chg"></span>
          <span class="t-spark"></span>
        </button>`).join('')}</div>`;
    el.addEventListener('click', (e) => {
      const b = e.target.closest('.tick[data-symbol]');
      if (b) this.onOpen?.(b.dataset.symbol);
    });
    document.addEventListener('visibilitychange', () => { if (!document.hidden) this.refresh(); });
    this.renderStatus();
    setInterval(() => this.renderStatus(), 20_000);
  }

  start() {
    this.refresh();
  }

  schedule() {
    clearTimeout(this.timer);
    const live = this.status.phase !== 'closed';
    this.timer = setTimeout(() => this.refresh(), live ? 30_000 : 5 * 60_000);
  }

  async refresh() {
    if (document.hidden) { this.schedule(); return; }
    try {
      const quotes = await getQuotes(TICKER.map((t) => t.symbol));
      for (const q of quotes) if (!q.error) this.quotes.set(q.symbol, q);
      this.renderQuotes();
      this.renderStatus();
    } catch {
      this.el.querySelector('.tick-list').classList.add('stale');
    }
    this.schedule();
  }

  renderQuotes() {
    this.el.querySelector('.tick-list').classList.remove('stale');
    for (const t of TICKER) {
      const q = this.quotes.get(t.symbol);
      const b = this.el.querySelector(`.tick[data-symbol="${CSS.escape(t.symbol)}"]`);
      if (!q || !b) continue;
      const tone = q.change > 0 ? 'tone-up' : q.change < 0 ? 'tone-down' : 'tone-neutral';
      const glyph = q.change > 0 ? '▲' : q.change < 0 ? '▼' : '';
      b.querySelector('.t-val').textContent = fmtNum(q.price, 2);
      const chg = b.querySelector('.t-chg');
      chg.className = `t-chg ${tone}`;
      chg.textContent = `${glyph} ${fmtPct(q.changePct)}`;
      b.querySelector('.t-spark').innerHTML = sparkline(q.spark, q.prevClose);
      b.setAttribute('aria-label', `${t.label} ${fmtNum(q.price, 2)}, ${fmtPct(q.changePct)} today`);
    }
  }

  renderStatus() {
    const now = Date.now();
    const s = marketPhase(now);
    const nifty = this.quotes.get('^NSEI');
    if (looksLikeHoliday(now, nifty?.time)) {
      Object.assign(s, { phase: 'closed', isOpen: false, label: 'Closed · holiday', nextOpenLabel: 'No trades on the exchange today' });
    }
    this.status = s;
    const el = this.el.querySelector('#mkt-status');
    el.dataset.phase = s.phase;
    el.innerHTML = `<span class="mkt-text"><span class="dot" aria-hidden="true"></span><b>NSE · BSE</b> <span>${escapeHtml(s.label)}</span></span>
      <span class="mkt-sub">${escapeHtml(s.nextOpenLabel || `Closes 15:30`)} · ${istClock(now).hhmm} IST</span>`;
    this.onStatus?.(s);
  }
}
