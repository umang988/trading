// Watchlist scanner: fetches every symbol, runs the analysis in a worker and
// ranks the results into buy / sell candidates.

import { getChart } from '../api.js';
import { runAnalysis } from '../analysis-client.js';
import { fmtPrice, fmtPct, escapeHtml, relativeTime } from '../format.js';
import { scoreBar, signalBadge } from './panels.js';

const CONCURRENCY = 4;

export class Scanner {
  constructor({ body, buys, sells, status, progress, honesty, table, onOpen }) {
    Object.assign(this, { body, buys, sells, status, progress, honesty, table, onOpen });
    this.rows = [];
    this.sortKey = 'score';
    this.sortAsc = false;
    this.runId = 0;
    this.lastRun = null;
    this.table.querySelectorAll('th[data-sort]').forEach((th) => {
      th.addEventListener('click', () => {
        const key = th.dataset.sort;
        if (this.sortKey === key) this.sortAsc = !this.sortAsc;
        else { this.sortKey = key; this.sortAsc = key === 'symbol' || key === 'trend'; }
        this.renderTable();
      });
    });
    this.body.addEventListener('click', (e) => {
      const tr = e.target.closest('tr[data-symbol]');
      if (tr) this.onOpen(tr.dataset.symbol);
    });
    this.body.addEventListener('keydown', (e) => {
      const tr = e.target.closest('tr[data-symbol]');
      if (tr && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); this.onOpen(tr.dataset.symbol); }
    });
    for (const list of [this.buys, this.sells]) {
      list.addEventListener('click', (e) => {
        const b = e.target.closest('[data-symbol]');
        if (b) this.onOpen(b.dataset.symbol);
      });
    }
  }

  async scan(symbols, tf) {
    const runId = ++this.runId;
    this.rows = [];
    this.tf = tf;
    if (!symbols.length) {
      this.status.textContent = '';
      this.body.innerHTML = '<tr><td colspan="10" class="empty">This watchlist is empty. Open any symbol and press “☆ Add to watchlist”.</td></tr>';
      this.buys.innerHTML = this.sells.innerHTML = '<p class="empty">Nothing to scan.</p>';
      this.honesty.hidden = true;
      return;
    }
    this.progress.hidden = false;
    const bar = this.progress.firstElementChild;
    bar.style.width = '0%';
    let done = 0;
    let failed = 0;
    let demo = 0;
    this.status.textContent = `Scanning 0 / ${symbols.length}…`;
    const queue = [...symbols];
    const work = async () => {
      while (queue.length) {
        const symbol = queue.shift();
        try {
          const data = await getChart(symbol, tf);
          if (runId !== this.runId) return;
          const summary = await runAnalysis(data.bars, { mode: 'summary', opts: { backtest: false } });
          if (runId !== this.runId) return;
          if (data.demo) demo++;
          this.rows.push({ symbol, name: data.name, currency: data.currency, demo: data.demo, ...summary });
        } catch (err) {
          failed++;
          console.warn(`Scan failed for ${symbol}:`, err.message);
          this.rows.push({ symbol, name: err.message, error: true, score: -999 });
        }
        done++;
        bar.style.width = `${(done / symbols.length) * 100}%`;
        this.status.textContent = `Scanning ${done} / ${symbols.length}…`;
        this.renderTable();
      }
    };
    await Promise.all(Array.from({ length: Math.min(CONCURRENCY, symbols.length) }, work));
    if (runId !== this.runId) return;
    this.lastRun = Date.now();
    this.progress.hidden = true;
    this.status.textContent = `Scanned ${symbols.length} symbols${failed ? ` (${failed} failed)` : ''}${demo ? ` · ${demo} using simulated data` : ''} · ${relativeTime(this.lastRun)}`;
    this.renderTable();
    this.renderPicks();
    this.renderHonesty();
  }

  sorted() {
    const k = this.sortKey;
    const dir = this.sortAsc ? 1 : -1;
    return [...this.rows].sort((a, b) => {
      if (a.error !== b.error) return a.error ? 1 : -1;
      const va = a[k];
      const vb = b[k];
      if (va == null && vb == null) return 0;
      if (va == null) return 1;
      if (vb == null) return -1;
      if (typeof va === 'string') return va.localeCompare(vb) * dir;
      return (va - vb) * dir;
    });
  }

  renderTable() {
    this.table.querySelectorAll('th[data-sort]').forEach((th) => {
      const active = th.dataset.sort === this.sortKey && !th.classList.contains('score-col');
      th.classList.toggle('sorted', active);
      th.classList.toggle('asc', active && this.sortAsc);
      th.setAttribute('aria-sort', active ? (this.sortAsc ? 'ascending' : 'descending') : 'none');
    });
    if (!this.rows.length) {
      this.body.innerHTML = '<tr><td colspan="10" class="empty">Scanning…</td></tr>';
      return;
    }
    this.body.innerHTML = this.sorted().map((r) => {
      if (r.error) {
        return `<tr data-symbol="${escapeHtml(r.symbol)}" tabindex="0"><td class="sym-cell"><b>${escapeHtml(r.symbol)}</b></td>
          <td colspan="9" class="muted small">Could not analyse: ${escapeHtml(r.name)}</td></tr>`;
      }
      const chgTone = r.changePct > 0 ? 'tone-up' : r.changePct < 0 ? 'tone-down' : '';
      return `<tr data-symbol="${escapeHtml(r.symbol)}" tabindex="0">
        <td class="sym-cell"><b>${escapeHtml(r.symbol)}${r.demo ? ' <span class="badge demo">SIM</span>' : ''}</b><span>${escapeHtml(r.name)}</span></td>
        <td class="num">${fmtPrice(r.price, r.currency)}</td>
        <td class="num ${chgTone}">${r.changePct > 0 ? '▲' : r.changePct < 0 ? '▼' : ''} ${fmtPct(r.changePct)}</td>
        <td>${signalBadge(r)}</td>
        <td>${scoreBar(r.score)}</td>
        <td class="num">${r.probUp == null ? '—' : `${Math.round(r.probUp * 100)}%`}</td>
        <td class="num" title="Accuracy ${(r.accuracy * 100).toFixed(1)}% vs baseline ${(r.baseline * 100).toFixed(1)}%">${r.edge == null ? '—' : `<span class="${r.edge > 0 ? 'tone-up' : 'tone-down'}">${fmtPct(r.edge * 100, 1)}</span>`}</td>
        <td class="num">${escapeHtml(r.analogText)}</td>
        <td>${escapeHtml(r.trend)}</td>
        <td class="reason">${escapeHtml(r.topReason)}</td>
      </tr>`;
    }).join('');
  }

  renderPicks() {
    const ok = this.rows.filter((r) => !r.error);
    const buys = ok.filter((r) => r.action === 'buy').sort((a, b) => b.score - a.score).slice(0, 5);
    const sells = ok.filter((r) => r.action === 'sell').sort((a, b) => a.score - b.score).slice(0, 5);
    const card = (r) => `
      <button class="pick" data-symbol="${escapeHtml(r.symbol)}">
        <span class="p-id"><span><span class="p-sym">${escapeHtml(r.symbol)}</span> ${signalBadge(r)}${r.demo ? ' <span class="badge demo">SIM</span>' : ''}</span><span class="p-name">${escapeHtml(r.name)}</span></span>
        <span class="p-score">${scoreBar(r.score, 70)}<span class="muted small">confidence ${r.confidence}%</span></span>
        <span class="p-why">${escapeHtml(r.topReason)}</span>
      </button>`;
    this.buys.innerHTML = buys.length ? buys.map(card).join('') : '<p class="empty">No buy signals in this watchlist right now. Holding cash is a position too.</p>';
    this.sells.innerHTML = sells.length ? sells.map(card).join('') : '<p class="empty">No sell signals in this watchlist right now.</p>';
  }

  renderHonesty() {
    const ok = this.rows.filter((r) => !r.error && r.edge != null);
    if (!ok.length) { this.honesty.hidden = true; return; }
    const avgAcc = ok.reduce((s, r) => s + r.accuracy, 0) / ok.length;
    const avgBase = ok.reduce((s, r) => s + r.baseline, 0) / ok.length;
    const good = ok.filter((r) => r.reliability === 'good').map((r) => r.symbol);
    const beat = ok.filter((r) => r.edge > 0).length;
    this.honesty.hidden = false;
    this.honesty.innerHTML = `
      <h2 style="margin-bottom:6px">Model reality check</h2>
      <p style="margin:0">On unseen data, the ML model averaged <strong>${(avgAcc * 100).toFixed(1)}%</strong> accuracy across these ${ok.length} symbols, against <strong>${(avgBase * 100).toFixed(1)}%</strong> for simply guessing the most common direction.
      It beat that baseline on <strong>${beat} of ${ok.length}</strong> symbols${good.length ? ` and showed a meaningful edge on ${good.map(escapeHtml).join(', ')}` : ''}.
      Short-term price direction is close to random, so the overall signal leans mostly on trend, momentum and pattern evidence, and the model's vote is scaled by its proven reliability per symbol.
      Use the rankings to decide what to study, not as orders.</p>`;
  }
}
