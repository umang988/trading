// Order ticket (a modal <dialog>): NSE/BSE, buy/sell, delivery/intraday,
// market/limit/SL/SL-M, risk-based position sizing from the analysis plan,
// live charges estimate, and a confirm step for real (live-broker) orders.

import { getQuotes, placeOrder, TradeError } from '../trade-api.js';
import { attachSymbolSearch } from './symbol-search.js';
import { estimateCharges, CHARGE_LABELS } from '../shared/charges.js';
import { parseIndian, twinSymbol, yahooSymbol, marketPhase } from '../shared/india.js';
import { fmtMoney, fmtPct, escapeHtml } from '../format.js';

const MIS_MARGIN = 0.2;
const tick = (v) => Math.round(v * 20) / 20; // ₹0.05 price step
const num = (el) => (el.value === '' ? null : Number(el.value));

export class Ticket {
  constructor({ dialog, getContext, onPlaced, toast }) {
    this.d = dialog;
    this.getContext = getContext; // () => { broker, funds, holdingQty(symbol), positionQty(symbol, product) }
    this.onPlaced = onPlaced;
    this.toast = toast;
    this.$ = (id) => dialog.querySelector(`#${id}`);
    this.s = { symbol: null, side: 'BUY', product: 'CNC', type: 'MARKET', validity: 'DAY', quotes: {}, plan: null, confirm: false, busy: false };
    this.wire();
  }

  wire() {
    const { $ } = this;
    const seg = (id, key, after) => $(id).addEventListener('click', (e) => {
      const b = e.target.closest('button[data-v]');
      if (!b || b.disabled) return;
      this.s[key] = b.dataset.v;
      this.edited();
      after?.();
      this.update();
    });
    seg('tk-side', 'side', () => this.prefillStops(true));
    seg('tk-product', 'product');
    seg('tk-type', 'type', () => this.prefillPrices());
    seg('tk-validity', 'validity');
    $('tk-exch').addEventListener('click', (e) => {
      const b = e.target.closest('button[data-symbol]');
      if (b && !b.disabled && b.dataset.symbol !== this.s.symbol) this.setSymbol(b.dataset.symbol, { keepPrices: false });
    });
    for (const id of ['tk-qty', 'tk-price', 'tk-trigger', 'tk-stop', 'tk-riskamt']) $(id).addEventListener('input', () => { this.edited(); this.update(); });
    $('tk-use-qty').addEventListener('click', () => {
      if (this.suggested > 0) { $('tk-qty').value = this.suggested; this.update(); }
    });
    $('tk-close').addEventListener('click', () => this.close());
    $('tk-cancel').addEventListener('click', () => this.close());
    this.d.addEventListener('close', () => clearInterval(this.timer));
    this.d.addEventListener('click', (e) => { if (e.target === this.d) this.close(); }); // backdrop
    $('tk-form').addEventListener('submit', (e) => { e.preventDefault(); this.submit(); });

    // Symbol search inside the ticket (Indian listings only).
    attachSymbolSearch($('tk-symbol'), $('tk-suggest'), {
      onPick: (sym) => this.setSymbol(sym),
      filter: (r) => parseIndian(r.symbol),
      emptyText: 'No NSE/BSE match. Press Enter to use as typed (e.g. TCS.NS).',
      normalize: (v) => (v.includes('.') ? v : `${v}.NS`),
    });
  }

  /**
   * @param {{symbol?:string, side?:'BUY'|'SELL', product?:string, type?:string, qty?:number, price?:number, plan?:object, name?:string}} o
   */
  open(o = {}) {
    const { $ } = this;
    Object.assign(this.s, { side: o.side || 'BUY', product: o.product || 'CNC', type: o.type || 'MARKET', validity: 'DAY', plan: o.plan || null, confirm: false, quotes: {} });
    $('tk-qty').value = o.qty || '';
    $('tk-price').value = o.price || '';
    $('tk-trigger').value = '';
    $('tk-stop').value = '';
    $('tk-riskamt').value = '';
    $('tk-msg').hidden = true;
    $('tk-risk').open = Boolean(o.plan) && !o.qty;
    this.setSymbol(o.symbol || this.s.symbol || 'RELIANCE.NS', { name: o.name });
    if (!this.d.open) this.d.showModal();
    if (!o.symbol) setTimeout(() => $('tk-symbol').select(), 50);
    clearInterval(this.timer);
    this.timer = setInterval(() => { if (marketPhase().isOpen) this.loadQuotes(); }, 10_000);
  }

  // Any change cancels a pending live-order confirmation.
  edited() {
    if (this.s.confirm) { this.s.confirm = false; this.showMsg(''); }
  }

  close() {
    clearInterval(this.timer);
    if (this.d.open) this.d.close();
  }

  setSymbol(symbol, { name } = {}) {
    const s = String(symbol).toUpperCase();
    if (!(s in this.s.quotes)) this.s.quotes = {}; // keep prices when switching NSE <-> BSE
    this.s.symbol = s;
    this.s.name = name || null;
    this.edited();
    this.$('tk-symbol').value = s;
    this.loadQuotes();
    this.update();
  }

  async loadQuotes() {
    const sym = this.s.symbol;
    const id = parseIndian(sym);
    if (!id) return;
    const pair = [yahooSymbol('NSE', id.tradingsymbol), yahooSymbol('BSE', id.tradingsymbol)];
    try {
      const qs = await getQuotes(pair);
      if (this.s.symbol !== sym) return;
      this.s.quotes = Object.fromEntries(qs.map((q, i) => [pair[i], q.error ? null : q]));
      const mine = this.s.quotes[sym];
      if (mine && !this.s.name) this.s.name = mine.name;
      if (!this.$('tk-qty').value) this.$('tk-qty').value = 1;
      this.prefillPrices();
      if (!this.$('tk-stop').value) this.prefillStops(true);
    } catch {
      this.s.quotes = {};
    }
    this.update();
  }

  ltp() {
    return this.s.quotes[this.s.symbol]?.price ?? null;
  }

  prefillPrices() {
    const ltp = this.ltp();
    if (!ltp) return;
    const { $, s } = this;
    if ((s.type === 'LIMIT' || s.type === 'SL') && !$('tk-price').value) $('tk-price').value = tick(ltp).toFixed(2);
    if ((s.type === 'SL' || s.type === 'SL-M') && !$('tk-trigger').value) {
      const planStop = s.side === 'SELL' && s.plan && s.plan.stop < ltp ? s.plan.stop : null;
      const trig = tick(planStop ?? (s.side === 'SELL' ? ltp * 0.98 : ltp * 1.02));
      $('tk-trigger').value = trig.toFixed(2);
      if (s.type === 'SL') $('tk-price').value = trig.toFixed(2);
    }
  }

  prefillStops(force = false) {
    const ltp = this.ltp();
    const { $, s } = this;
    if (!ltp || (!force && $('tk-stop').value)) return;
    // Stop for sizing: from the analysis plan when it is on the right side of the price.
    const p = s.plan;
    let stop = null;
    if (p && s.side === 'BUY' && p.stop < ltp) stop = p.stop;
    else if (p && s.side === 'SELL' && p.stop > ltp) stop = p.stop;
    else if (p?.atr) stop = s.side === 'BUY' ? ltp - 2 * p.atr : ltp + 2 * p.atr;
    $('tk-stop').value = stop ? tick(stop).toFixed(2) : '';
    if (!$('tk-riskamt').value) {
      const avail = this.getContext().funds?.available;
      $('tk-riskamt').value = avail > 0 ? Math.max(500, Math.round((avail * 0.01) / 100) * 100) : 1000;
    }
  }

  update() {
    const { $, s } = this;
    const ctx = this.getContext();
    const id = parseIndian(s.symbol);
    const ltp = this.ltp();

    // Segmented controls.
    for (const [gid, key] of [['tk-side', 'side'], ['tk-product', 'product'], ['tk-type', 'type'], ['tk-validity', 'validity']]) {
      $(gid).querySelectorAll('button[data-v]').forEach((b) => b.setAttribute('aria-checked', String(b.dataset.v === s[key])));
    }
    const ioc = $('tk-validity').querySelector('[data-v="IOC"]');
    ioc.disabled = s.type === 'SL' || s.type === 'SL-M';
    if (ioc.disabled && s.validity === 'IOC') { s.validity = 'DAY'; $('tk-validity').querySelector('[data-v="DAY"]').setAttribute('aria-checked', 'true'); ioc.setAttribute('aria-checked', 'false'); }
    this.d.dataset.side = s.side;

    // Header + exchange choice with both prices.
    $('tk-title').textContent = id ? id.tradingsymbol : s.symbol || '—';
    $('tk-name').textContent = s.name || (id ? '' : 'Only NSE (.NS) and BSE (.BO) stocks can be traded');
    const ex = $('tk-exch');
    ex.hidden = !id;
    if (id) {
      ex.innerHTML = ['NSE', 'BSE'].map((e) => {
        const sym = yahooSymbol(e, id.tradingsymbol);
        const q = s.quotes[sym];
        const chg = q?.changePct;
        const tone = chg > 0 ? 'tone-up' : chg < 0 ? 'tone-down' : 'tone-neutral';
        return `<button type="button" role="radio" data-symbol="${escapeHtml(sym)}" aria-checked="${sym === s.symbol}" ${q === null ? 'disabled title="Not listed / no price"' : ''}>
          <span class="ex">${e}</span><b>${q ? fmtMoney(q.price) : q === null ? 'n/a' : '…'}</b>
          <span class="${tone} small">${q && Number.isFinite(chg) ? `${chg > 0 ? '▲' : chg < 0 ? '▼' : ''} ${fmtPct(chg)}` : ''}</span></button>`;
      }).join('');
    }

    // Field availability.
    const needPrice = s.type === 'LIMIT' || s.type === 'SL';
    const needTrig = s.type === 'SL' || s.type === 'SL-M';
    $('tk-price').disabled = !needPrice;
    $('tk-trigger').disabled = !needTrig;
    $('tk-price').closest('.field').classList.toggle('off', !needPrice);
    $('tk-trigger').closest('.field').classList.toggle('off', !needTrig);
    if (!needPrice) $('tk-price').placeholder = 'Market';
    if (!needTrig) $('tk-trigger').placeholder = '—';

    // Numbers.
    const qty = Math.floor(num($('tk-qty')) || 0);
    const ref = s.type === 'MARKET' ? ltp : s.type === 'SL-M' ? num($('tk-trigger')) : num($('tk-price'));
    const value = qty > 0 && ref > 0 ? qty * ref : null;
    const ch = value ? estimateCharges({ exchange: id?.exchange, product: s.product, side: s.side, qty, price: ref }) : null;
    const avail = ctx.funds?.available;
    let required = null;
    let reqLabel = 'Funds required';
    if (value) {
      if (s.product === 'CNC' && s.side === 'SELL') {
        const held = ctx.holdingQty?.(s.symbol) ?? 0;
        reqLabel = 'You hold';
        required = null;
        $('tk-required').textContent = `${held} share${held === 1 ? '' : 's'}`;
      } else {
        const closable = s.product === 'MIS' ? Math.max(0, (s.side === 'BUY' ? -1 : 1) * (ctx.positionQty?.(s.symbol, 'MIS') || 0)) : 0;
        required = s.product === 'CNC' ? value + ch.total : Math.max(0, qty - closable) * ref * MIS_MARGIN + ch.total;
        if (s.product === 'MIS') reqLabel = 'Margin required (5×)';
      }
    }
    $('tk-req-label').textContent = reqLabel;
    if (reqLabel !== 'You hold') $('tk-required').textContent = required === null ? '—' : fmtMoney(required);
    $('tk-required').classList.toggle('tone-down', required !== null && avail != null && required > avail);
    $('tk-value').textContent = value ? fmtMoney(value) : '—';
    $('tk-available').textContent = avail == null ? '—' : fmtMoney(avail);
    $('tk-charges').textContent = ch ? fmtMoney(ch.total) : '—';
    $('tk-charge-list').innerHTML = ch
      ? Object.entries(CHARGE_LABELS).filter(([k]) => ch[k] > 0).map(([k, l]) => `<dt>${l}</dt><dd>${fmtMoney(ch[k])}</dd>`).join('') || '<dt>No charges</dt><dd>—</dd>'
      : '';

    // Risk sizing.
    const stop = num($('tk-stop'));
    const riskAmt = num($('tk-riskamt'));
    const entry = ref || ltp;
    this.suggested = 0;
    let note = '';
    if (entry && stop && riskAmt > 0) {
      const per = Math.abs(entry - stop);
      const wrongSide = s.side === 'BUY' ? stop >= entry : stop <= entry;
      if (wrongSide) note = `The stop must be ${s.side === 'BUY' ? 'below' : 'above'} the entry for a ${s.side === 'BUY' ? 'buy' : 'sell'}.`;
      else {
        const byRisk = Math.floor(riskAmt / per);
        const perShareFunds = s.product === 'MIS' ? entry * MIS_MARGIN : entry;
        const byFunds = avail > 0 ? Math.floor(avail / (perShareFunds * 1.002)) : byRisk;
        this.suggested = Math.max(0, Math.min(byRisk, byFunds));
        note = `Risk ${fmtMoney(per)} per share (${fmtPct((per / entry) * 100, 1, false)} to the stop). ${this.suggested} shares risk ${fmtMoney(this.suggested * per)}${byFunds < byRisk ? ', capped by available funds' : ''}.`;
        const p = s.plan;
        if (p?.target1 && ((s.side === 'BUY' && p.target1 > entry) || (s.side === 'SELL' && p.target1 < entry))) {
          note += ` Target 1 ${fmtMoney(p.target1)} gives ${(Math.abs(p.target1 - entry) / per).toFixed(1)} : 1 reward-to-risk.`;
        }
      }
    }
    $('tk-use-qty').textContent = this.suggested > 0 ? `Use ${this.suggested}` : '—';
    $('tk-use-qty').disabled = !(this.suggested > 0);
    $('tk-risk-note').textContent = note;
    const p = s.plan;
    $('tk-plan-hint').textContent = p ? `Analysis plan: stop ${fmtMoney(p.stop)} · target ${fmtMoney(p.target1)}` : '';

    // Session note.
    const m = marketPhase();
    const live = ctx.broker === 'kite';
    let session = '';
    if (!m.isOpen) session = `Market closed: this becomes an after-market order (AMO), executed ${m.nextOpenLabel ? m.nextOpenLabel.replace('Opens ', '') : 'at the next open'}.`;
    else if (m.afterMisCutoff && s.product === 'MIS') session = 'Intraday orders are blocked after 15:20 IST. Use Delivery.';
    $('tk-session').textContent = session;
    $('tk-session').hidden = !session;

    // Footer.
    $('tk-mode').textContent = live ? 'Live · Zerodha' : 'Paper';
    $('tk-mode').className = `mode-badge ${live ? 'live' : 'paper'}`;
    const verb = s.side === 'BUY' ? 'Buy' : 'Sell';
    const btn = $('tk-submit');
    btn.className = `btn ${s.side === 'BUY' ? 'btn-buy' : 'btn-sell'}`;
    btn.textContent = s.busy ? 'Placing…' : s.confirm ? `Confirm real ${verb.toLowerCase()} order` : `${verb}${qty > 0 ? ` ${qty}` : ''}${id ? ` on ${id.exchange}` : ''}`;
    btn.disabled = s.busy || !id || !(qty > 0) || (!ltp && s.type === 'MARKET');
  }

  showMsg(text, tone = 'warn') {
    const el = this.$('tk-msg');
    el.textContent = text;
    el.className = `tk-msg callout ${tone}`;
    el.hidden = !text;
  }

  async submit() {
    const { $, s } = this;
    const ctx = this.getContext();
    const id = parseIndian(s.symbol);
    if (!id || s.busy) return;
    const order = {
      symbol: s.symbol,
      side: s.side,
      product: s.product,
      type: s.type,
      validity: s.validity,
      qty: Math.floor(num($('tk-qty')) || 0),
      price: s.type === 'LIMIT' || s.type === 'SL' ? num($('tk-price')) : null,
      trigger: s.type === 'SL' || s.type === 'SL-M' ? num($('tk-trigger')) : null,
    };
    if (ctx.broker === 'kite' && !s.confirm) {
      s.confirm = true;
      const px = order.type === 'MARKET' ? 'at market' : order.type === 'SL-M' ? `stop ${order.trigger}` : `@ ${order.price}${order.trigger ? `, trigger ${order.trigger}` : ''}`;
      this.showMsg(`This sends a REAL order to Zerodha: ${order.side} ${order.qty} ${id.tradingsymbol} on ${id.exchange}, ${order.type} ${px}, ${order.product === 'CNC' ? 'delivery' : 'intraday'}. Press again to confirm.`, 'warn');
      this.update();
      return;
    }
    s.busy = true;
    this.showMsg('');
    this.update();
    try {
      const { order: res } = await placeOrder(ctx.broker, order);
      if (res.status === 'REJECTED') {
        this.showMsg(`Rejected: ${res.message}`, 'warn');
      } else {
        this.close();
        const done = res.status === 'COMPLETE';
        this.toast(`${done ? (res.side === 'BUY' ? 'Bought' : 'Sold') : 'Order placed:'} ${res.qty} ${escapeHtml(res.tradingsymbol)} on ${res.exchange}${done && res.avgPrice ? ` at ${fmtMoney(res.avgPrice)}` : ''}${!done ? ` · ${escapeHtml(res.status.toLowerCase())}` : ''}`);
      }
      this.onPlaced?.(res);
    } catch (err) {
      const msg = err instanceof TradeError && err.code === 'PIN' ? 'Enter the app PIN on the Trade screen first.' : err.message;
      this.showMsg(msg, 'warn');
    } finally {
      s.busy = false;
      s.confirm = false;
      this.update();
    }
  }
}
