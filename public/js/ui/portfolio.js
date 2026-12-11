// Trade screen: broker switch (paper / live Zerodha), funds & P&L tiles, and
// positions, holdings and order book tables.

import { getConfig, getAccount, cancelOrder, resetPaper, kiteLoginUrl, kiteLogout, getBroker, setBroker, setPin, TradeError } from '../trade-api.js';
import { fmtMoney, fmtMoneyShort, fmtPct, escapeHtml, relativeTime } from '../format.js';
import { marketPhase } from '../shared/india.js';

const tone = (v) => (v > 0 ? 'tone-up' : v < 0 ? 'tone-down' : 'tone-neutral');
const glyph = (v) => (v > 0 ? '▲' : v < 0 ? '▼' : '');
const signed = (v) => `<span class="${tone(v)}">${glyph(v)} ${fmtMoney(v, { signed: true })}</span>`;
const PRODUCT = { CNC: 'Delivery', MIS: 'Intraday', NRML: 'Normal', MTF: 'MTF' };

const STATUS_TONE = {
  COMPLETE: 'up', REJECTED: 'down', CANCELLED: 'neutral', OPEN: 'info', 'TRIGGER PENDING': 'info', 'AMO REQ RECEIVED': 'info',
};

function instrument(x) {
  return `<span class="inst"><b>${escapeHtml(x.tradingsymbol)}</b><span class="ex-tag">${escapeHtml(x.exchange)}</span></span>`;
}

export class Portfolio {
  constructor(root, { onOpenChart, onTrade, toast }) {
    this.root = root;
    this.onOpenChart = onOpenChart;
    this.onTrade = onTrade;
    this.toast = toast;
    this.broker = getBroker();
    this.tab = localStorage.getItem('ti-trade-tab') || 'positions';
    this.account = null;
    this.config = null;
    this.loadedAt = 0;
    this.timer = null;
    this.visible = false;
    this.$ = (id) => root.querySelector(`#${id}`);
    this.wire();
  }

  wire() {
    const { $ } = this;
    $('broker-switch').addEventListener('click', (e) => {
      const b = e.target.closest('button[data-v]');
      if (!b || b.dataset.v === this.broker) return;
      this.broker = b.dataset.v;
      setBroker(this.broker);
      this.account = null;
      this.refresh();
    });
    $('trade-tabs').addEventListener('click', (e) => {
      const b = e.target.closest('button[data-tab]');
      if (!b) return;
      this.tab = b.dataset.tab;
      localStorage.setItem('ti-trade-tab', this.tab);
      this.renderTables();
    });
    $('new-order-btn').addEventListener('click', () => this.onTrade({}));
    $('pin-card').addEventListener('submit', (e) => {
      e.preventDefault();
      setPin($('pin-input').value.trim());
      $('pin-input').value = '';
      this.refresh();
    });
    this.root.addEventListener('click', async (e) => {
      const act = e.target.closest('[data-act]');
      if (!act) return;
      const { act: a, symbol, product, side, qty, id } = act.dataset;
      if (a === 'chart') this.onOpenChart(symbol);
      else if (a === 'trade') this.onTrade({ symbol, side, product, qty: qty ? Number(qty) : undefined });
      else if (a === 'cancel') this.cancel(id, act);
      else if (a === 'reset') this.reset();
      else if (a === 'kite-login') this.kiteLogin(act);
      else if (a === 'kite-logout') { await kiteLogout().catch(() => {}); this.refresh(); }
    });
  }

  show(on) {
    this.visible = on;
    if (on) this.refresh();
    else clearTimeout(this.timer);
  }

  schedule() {
    clearTimeout(this.timer);
    if (!this.visible) return;
    this.timer = setTimeout(() => this.refresh(), marketPhase().isOpen ? 15_000 : 60_000);
  }

  /** Context the order ticket needs (funds, what you hold). */
  context() {
    const a = this.account;
    return {
      broker: this.broker,
      funds: a?.funds || null,
      holdingQty: (symbol) => a?.holdings.find((h) => h.symbol === symbol)?.qty ?? 0,
      positionQty: (symbol, product) => a?.positions.find((p) => p.symbol === symbol && p.product === product)?.net ?? 0,
    };
  }

  /** Summary line for the chart header: what you hold in this symbol. */
  holdingSummary(symbol) {
    const a = this.account;
    if (!a) return null;
    const h = a.holdings.find((x) => x.symbol === symbol);
    const ps = a.positions.filter((x) => x.symbol === symbol && x.net !== 0);
    if (!h && !ps.length) return null;
    const parts = [];
    if (h) parts.push(`Holding ${h.qty} @ ${fmtMoney(h.avg)} · ${signed(h.pnl)}`);
    for (const p of ps) parts.push(`${PRODUCT[p.product] || p.product} ${p.net > 0 ? '+' : ''}${p.net} @ ${fmtMoney(p.avg)} · ${signed(p.unrealized)}`);
    return parts.join(' &nbsp;|&nbsp; ');
  }

  async ensureLoaded(maxAgeMs = 60_000) {
    if (this.account && Date.now() - this.loadedAt < maxAgeMs) return this.account;
    await this.refresh({ quiet: true });
    return this.account;
  }

  async refresh({ quiet = false } = {}) {
    const { $ } = this;
    try {
      if (!this.config) this.config = await getConfig();
    } catch { /* offline */ }
    this.renderBroker();
    try {
      $('trade-body').classList.add('loading');
      this.account = await getAccount(this.broker);
      this.loadedAt = Date.now();
      this.error = null;
    } catch (err) {
      this.account = null;
      this.error = err;
    } finally {
      $('trade-body').classList.remove('loading');
    }
    if (!quiet || this.visible) this.render();
    this.schedule();
    return this.account;
  }

  renderBroker() {
    const { $ } = this;
    $('broker-switch').querySelectorAll('button[data-v]').forEach((b) => b.setAttribute('aria-checked', String(b.dataset.v === this.broker)));
    const live = this.broker === 'kite';
    $('trade-mode').textContent = live ? 'Live · Zerodha' : 'Paper';
    $('trade-mode').className = `mode-badge ${live ? 'live' : 'paper'}`;
    $('trade-sub').textContent = live
      ? 'Real orders on NSE and BSE through your Zerodha account. Every order asks for confirmation.'
      : 'Practice on NSE and BSE with live prices. Orders fill at the last traded price; charges are estimated like a discount broker’s.';
  }

  render() {
    const { $ } = this;
    const err = this.error;
    const pinNeeded = err instanceof TradeError && err.code === 'PIN';
    $('pin-card').hidden = !pinNeeded;
    const kite = this.config?.brokers?.kite;
    let notice = '';
    if (this.broker === 'kite' && kite && !kite.allowed) {
      notice = '<h2>Live trading is locked</h2><p class="muted">Without a PIN, live orders are accepted only from a browser on the computer running the server. Restart the server with <code>APP_PIN</code> set to trade live from this device.</p>';
    } else if (this.broker === 'kite' && kite && !kite.configured) {
      notice = `<h2>Connect Zerodha to trade live</h2>
        <ol class="steps">
          <li>Create a Kite Connect app at <a href="https://developers.kite.trade" target="_blank" rel="noopener">developers.kite.trade</a>.</li>
          <li>Set its redirect URL to <code>${escapeHtml(location.origin)}/api/broker/kite/callback</code>.</li>
          <li>Restart the server with <code>KITE_API_KEY</code> and <code>KITE_API_SECRET</code> set.</li>
        </ol>
        <p class="muted small">Brokers may also require a registered static IP for API orders. Check your Kite Connect app settings.</p>`;
    } else if (this.broker === 'kite' && err instanceof TradeError && (err.code === 'KITE_LOGIN' || err.status === 401) && !pinNeeded) {
      notice = `<h2>Log in to Zerodha</h2><p class="muted">${escapeHtml(err.message)} Kite sessions expire every morning.</p>
        <button class="btn btn-primary" data-act="kite-login">Log in with Kite</button>`;
    } else if (err && !pinNeeded) {
      notice = `<h2>Could not load your account</h2><p class="muted">${escapeHtml(err.message)}</p>`;
    }
    $('broker-card').innerHTML = notice;
    $('broker-card').hidden = !notice;
    const a = this.account;
    $('trade-body').hidden = !a;
    if (!a) return;
    this.renderTiles(a);
    this.renderTables();
    const who = a.user ? `Connected as ${escapeHtml(a.user.name)} · <button class="link" data-act="kite-logout">Disconnect</button>` : '';
    const since = a.since ? `Paper account since ${new Date(a.since).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' })} · <button class="link" data-act="reset">Reset</button>` : '';
    $('trade-meta').innerHTML = `${who || since} · updated ${relativeTime(this.loadedAt)}`;
  }

  renderTiles(a) {
    const f = a.funds;
    const posPnl = a.positions.reduce((s, p) => s + (p.pnl || 0), 0);
    const realized = a.positions.reduce((s, p) => s + (p.realized || 0), 0);
    const dayHold = a.holdings.reduce((s, h) => s + (h.dayChange || 0), 0);
    const holdVal = a.holdings.reduce((s, h) => s + (h.value || 0), 0);
    const holdInv = a.holdings.reduce((s, h) => s + (h.invested || 0), 0);
    const holdPnl = holdVal - holdInv;
    const today = posPnl + dayHold;
    const tile = (label, value, delta, valueTone = '') => `
      <div class="stat"><span class="stat-label">${label}</span><span class="stat-value ${valueTone}">${value}</span><span class="stat-delta">${delta}</span></div>`;
    const tiles = [];
    if (a.broker === 'paper') {
      const pct = f.capital ? (f.totalPnl / f.capital) * 100 : 0;
      tiles.push(tile('Account value', fmtMoneyShort(f.accountValue), `<span class="${tone(f.totalPnl)}">${glyph(f.totalPnl)} ${fmtMoneyShort(f.totalPnl, { signed: true })} (${fmtPct(pct)})</span> since start`));
    }
    tiles.push(tile("Today's P&amp;L", `${glyph(today)} ${fmtMoneyShort(today, { signed: true })}`,
      `positions ${fmtMoneyShort(posPnl, { signed: true })} · holdings ${fmtMoneyShort(dayHold, { signed: true })}`, tone(today)));
    tiles.push(tile('Holdings', fmtMoneyShort(holdVal),
      a.holdings.length ? `<span class="${tone(holdPnl)}">${glyph(holdPnl)} ${fmtMoneyShort(holdPnl, { signed: true })} (${fmtPct(holdInv ? (holdPnl / holdInv) * 100 : 0)})</span> on ${fmtMoneyShort(holdInv)}` : 'No holdings yet'));
    tiles.push(tile('Available funds', fmtMoneyShort(f.available),
      `margin used ${fmtMoneyShort(f.marginUsed || 0)}${f.blocked ? ` · in orders ${fmtMoneyShort(f.blocked)}` : ''}`));
    if (a.broker !== 'paper') {
      tiles.push(tile('Realised today', fmtMoneyShort(realized, { signed: true }), `${a.orders.filter((o) => o.status === 'COMPLETE').length} executed orders`));
    }
    this.$('kpis').innerHTML = tiles.join('');
  }

  renderTables() {
    const a = this.account;
    if (!a) return;
    const counts = {
      positions: a.positions.length,
      holdings: a.holdings.length,
      orders: a.orders.length,
    };
    const open = a.orders.filter((o) => o.cancellable).length;
    this.$('trade-tabs').querySelectorAll('button[data-tab]').forEach((b) => {
      const k = b.dataset.tab;
      b.setAttribute('aria-selected', String(k === this.tab));
      b.querySelector('.n').textContent = k === 'orders' && open ? `${counts[k]} · ${open} open` : counts[k];
    });
    const el = this.$('trade-table');
    if (this.tab === 'holdings') el.innerHTML = this.holdingsTable(a);
    else if (this.tab === 'orders') el.innerHTML = this.ordersTable(a);
    else el.innerHTML = this.positionsTable(a);
  }

  positionsTable(a) {
    if (!a.positions.length) return '<p class="empty">No positions today. Open a chart and press <b>Buy</b>, or use <b>New order</b>.</p>';
    const rows = a.positions.map((p) => {
      const exit = p.net !== 0 ? `<button class="btn btn-sm" data-act="trade" data-symbol="${escapeHtml(p.symbol)}" data-product="${p.product}" data-side="${p.net > 0 ? 'SELL' : 'BUY'}" data-qty="${Math.abs(p.net)}">Exit</button>` : '';
      return `<tr>
        <td data-l="Instrument">${instrument(p)} <span class="muted small">${PRODUCT[p.product] || p.product}</span></td>
        <td class="num" data-l="Qty">${p.net > 0 ? '+' : ''}${p.net}</td>
        <td class="num" data-l="Avg">${p.net ? fmtMoney(p.avg) : '—'}</td>
        <td class="num" data-l="LTP">${fmtMoney(p.ltp)}</td>
        <td class="num" data-l="Realised">${p.realized ? signed(p.realized) : '—'}</td>
        <td class="num" data-l="P&amp;L"><b>${signed(p.pnl)}</b></td>
        <td class="actions" data-l="">${exit}<button class="btn btn-sm btn-ghost" data-act="chart" data-symbol="${escapeHtml(p.symbol)}">Chart</button></td></tr>`;
    }).join('');
    const total = a.positions.reduce((s, p) => s + p.pnl, 0);
    return `<div class="table-wrap"><table class="trade-table stack">
      <thead><tr><th>Instrument</th><th class="num">Qty</th><th class="num">Avg</th><th class="num">LTP</th><th class="num">Realised</th><th class="num">P&amp;L</th><th></th></tr></thead>
      <tbody>${rows}</tbody>
      <tfoot><tr><td colspan="5">Total</td><td class="num"><b>${signed(total)}</b></td><td></td></tr></tfoot></table></div>
      <p class="muted small table-note">Intraday positions are squared off automatically at 15:20 IST. Delivery buys move to Holdings the next day.</p>`;
  }

  holdingsTable(a) {
    if (!a.holdings.length) return '<p class="empty">No holdings. Delivery (CNC) buys appear here from the next trading day.</p>';
    const rows = a.holdings.map((h) => `<tr>
      <td data-l="Instrument">${instrument(h)}</td>
      <td class="num" data-l="Qty">${h.qty}${h.t1Qty ? ` <span class="muted small">(T1 ${h.t1Qty})</span>` : ''}</td>
      <td class="num" data-l="Avg cost">${fmtMoney(h.avg)}</td>
      <td class="num" data-l="LTP">${fmtMoney(h.ltp)}</td>
      <td class="num" data-l="Value">${fmtMoney(h.value)}</td>
      <td class="num" data-l="P&amp;L">${signed(h.pnl)} <span class="${tone(h.pnl)} small">${fmtPct(h.pnlPct)}</span></td>
      <td class="num" data-l="Today"><span class="${tone(h.dayChangePct)}">${glyph(h.dayChangePct)} ${fmtPct(h.dayChangePct)}</span></td>
      <td class="actions" data-l="">
        <button class="btn btn-sm" data-act="trade" data-symbol="${escapeHtml(h.symbol)}" data-product="CNC" data-side="SELL" data-qty="${h.qty}">Sell</button>
        <button class="btn btn-sm btn-ghost" data-act="chart" data-symbol="${escapeHtml(h.symbol)}">Chart</button></td></tr>`).join('');
    const inv = a.holdings.reduce((s, h) => s + h.invested, 0);
    const val = a.holdings.reduce((s, h) => s + h.value, 0);
    return `<div class="table-wrap"><table class="trade-table stack">
      <thead><tr><th>Instrument</th><th class="num">Qty</th><th class="num">Avg cost</th><th class="num">LTP</th><th class="num">Value</th><th class="num">P&amp;L</th><th class="num">Today</th><th></th></tr></thead>
      <tbody>${rows}</tbody>
      <tfoot><tr><td colspan="4">Invested ${fmtMoney(inv)}</td><td class="num">${fmtMoney(val)}</td><td class="num">${signed(val - inv)}</td><td colspan="2"></td></tr></tfoot></table></div>`;
  }

  ordersTable(a) {
    if (!a.orders.length) return '<p class="empty">No orders yet.</p>';
    const t = (ms) => (ms ? new Date(ms).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit', hour12: false }) : '—');
    const price = (o) => {
      if (o.type === 'MARKET') return 'Market';
      if (o.type === 'SL-M') return `SL-M ${fmtMoney(o.trigger)}`;
      if (o.type === 'SL') return `${fmtMoney(o.price)} <span class="muted small">trg ${fmtMoney(o.trigger)}</span>`;
      return fmtMoney(o.price);
    };
    const rows = a.orders.map((o) => `<tr>
      <td data-l="Time" class="muted">${t(o.placedAt)}</td>
      <td data-l="Instrument">${instrument(o)}</td>
      <td data-l="Side"><span class="side ${o.side === 'BUY' ? 'buy' : 'sell'}">${o.side}</span> <span class="muted small">${PRODUCT[o.product] || o.product}${o.tag === 'square-off' ? ' · auto' : ''}</span></td>
      <td class="num" data-l="Qty">${o.filledQty ?? 0}/${o.qty}</td>
      <td class="num" data-l="Price">${price(o)}</td>
      <td class="num" data-l="Avg">${o.avgPrice ? fmtMoney(o.avgPrice) : '—'}</td>
      <td data-l="Status"><span class="badge ${STATUS_TONE[o.status] || 'neutral'}">${escapeHtml(o.status)}</span>${o.message ? `<span class="o-msg">${escapeHtml(o.message)}</span>` : ''}</td>
      <td class="actions" data-l="">${o.cancellable ? `<button class="btn btn-sm" data-act="cancel" data-id="${escapeHtml(o.id)}">Cancel</button>` : ''}</td></tr>`).join('');
    return `<div class="table-wrap"><table class="trade-table stack orders">
      <thead><tr><th>Time (IST)</th><th>Instrument</th><th>Side</th><th class="num">Filled</th><th class="num">Price</th><th class="num">Avg</th><th>Status</th><th></th></tr></thead>
      <tbody>${rows}</tbody></table></div>`;
  }

  async cancel(id, btn) {
    btn.disabled = true;
    try {
      await cancelOrder(this.broker, id);
      this.toast('Order cancelled.');
    } catch (err) {
      this.toast(`Could not cancel: ${escapeHtml(err.message)}`);
    }
    this.refresh();
  }

  async reset() {
    const v = prompt('Reset the paper account? All positions, holdings and orders are cleared.\n\nStarting capital (₹):', String(this.account?.funds?.capital || 1000000));
    if (v === null) return;
    const capital = Number(String(v).replace(/[,₹\s]/g, ''));
    try {
      await resetPaper(capital);
      this.toast(`Paper account reset with ${fmtMoney(capital, { decimals: 0 })}.`);
    } catch (err) {
      this.toast(escapeHtml(err.message));
    }
    this.refresh();
  }

  async kiteLogin(btn) {
    btn.disabled = true;
    try {
      const { url } = await kiteLoginUrl();
      location.href = url;
    } catch (err) {
      btn.disabled = false;
      this.toast(escapeHtml(err.message));
    }
  }
}
