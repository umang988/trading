// Alerts: the Alerts screen, the "new alert" dialog, polling for fired alerts
// (toast + unread badge), and browser push notifications for this device.

import {
  getAlerts, createAlert, createAlerts, updateAlert, deleteAlert, testAlert, pushSubscribe, pushUnsubscribe, getQuotes, TradeError,
} from '../trade-api.js';
import { attachSymbolSearch } from './symbol-search.js';
import { fmtPrice, fmtPct, escapeHtml, relativeTime } from '../format.js';
import { parseIndian, marketPhase } from '../shared/india.js';

const SEEN_KEY = 'ti-alerts-seen';
const TF_LABEL = { '15m': '15-minute', '1h': 'Hourly', '1d': 'Daily', '1wk': 'Weekly' };
const b64ToBytes = (s) => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(s.length / 4) * 4, '=')), (c) => c.charCodeAt(0));
const bytesToB64u = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const num = (el) => (el.value === '' ? null : Number(el.value));

function symbolLabel(symbol) {
  const p = parseIndian(symbol);
  return p ? `<b>${escapeHtml(p.tradingsymbol)}</b><span class="ex-tag">${p.exchange}</span>` : `<b>${escapeHtml(symbol)}</b>`;
}

export function describeAlert(a) {
  if (a.type === 'price') return `Price ${a.op === 'above' ? 'rises above' : 'falls below'} ${fmtPrice(a.level, a.currency)}`;
  if (a.type === 'change') return `${a.dir === 'up' ? 'Up' : a.dir === 'down' ? 'Down' : 'Moves'} ${a.pct}%${a.dir === 'either' ? ' either way' : ''} in a day`;
  return `${TF_LABEL[a.tf]} signal ${{ any: 'changes', buy: 'turns Buy', sell: 'turns Sell' }[a.when]}`;
}

export class Alerts {
  constructor({ root, dialog, toast, onOpenChart, onChange, getChartContext }) {
    Object.assign(this, { root, d: dialog, toast, onOpenChart, onChange, getChartContext });
    this.alerts = [];
    this.events = [];
    this.lastEventId = null;
    this.info = { push: null, telegram: false, lastCheck: null, checkEverySec: 30 };
    this.visible = false;
    this.pushActive = false;
    this.quotes = new Map();
    this.f = { symbol: null, type: 'price', op: 'above', dir: 'either', tf: '1d', when: 'any', quote: null, opTouched: false };
    this.$ = (id) => document.getElementById(id);
    this.wire();
  }

  // -------------------------------------------------------------------------
  // Polling
  // -------------------------------------------------------------------------
  start() {
    this.poll(true).then(() => this.syncPush());
    document.addEventListener('visibilitychange', () => { if (!document.hidden) this.poll(); });
  }

  schedule() {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.poll(), document.hidden ? 60_000 : 20_000);
  }

  async poll(initial = false) {
    try {
      const r = await getAlerts(initial ? null : this.lastEventId);
      if (initial || this.lastEventId === null) {
        this.events = r.events;
      } else if (r.events.length) {
        this.events = [...r.events, ...this.events].slice(0, 100);
        this.announce(r.events);
      }
      this.lastEventId = r.lastEventId;
      this.alerts = r.alerts;
      this.info = { push: r.push, telegram: r.telegram, lastCheck: r.lastCheck, checkEverySec: r.checkEverySec };
      this.error = null;
      if (initial && localStorage.getItem(SEEN_KEY) === null) localStorage.setItem(SEEN_KEY, String(r.lastEventId));
    } catch (err) {
      this.error = err;
    }
    this.loaded = true;
    if (this.visible) this.markSeen(); else this.updateBadge();
    this.onChange?.(this.alerts);
    if (this.visible) {
      this.render();
      if (Date.now() - (this.quotesAt || 0) > 60_000) this.loadQuotes();
    }
    this.schedule();
  }

  announce(events) {
    // The test button confirms its own result.
    const real = events.filter((e) => e.type !== 'test');
    if (!real.length) return;
    const show = real.slice(0, 3);
    for (const e of show) this.toast(`<b>${escapeHtml(e.title)}</b><br>${escapeHtml(e.body)}`);
    if (real.length > 3) this.toast(`${real.length} alerts fired. Open Alerts to see them all.`);
    // With push on, the service worker already shows a system notification.
    if (document.hidden && !this.pushActive && 'Notification' in window && Notification.permission === 'granted') {
      navigator.serviceWorker?.ready.then((reg) => {
        for (const e of show) reg.showNotification(e.title, { body: e.body, tag: `alert-${e.alertId || 'test'}`, data: { url: e.url }, icon: '/icons/icon-192.png', badge: '/icons/icon-192.png' });
      }).catch(() => {});
    }
  }

  unseen() {
    const seen = Number(localStorage.getItem(SEEN_KEY) || 0);
    return this.events.filter((e) => e.id > seen && e.type !== 'test').length;
  }

  markSeen() {
    if (this.lastEventId !== null) localStorage.setItem(SEEN_KEY, String(this.lastEventId));
    this.updateBadge();
  }

  updateBadge() {
    const n = this.unseen();
    document.querySelectorAll('.tabs a[data-view="alerts"] .count').forEach((el) => {
      el.textContent = n > 9 ? '9+' : String(n);
      el.hidden = n === 0;
    });
  }

  show(on) {
    this.visible = on;
    if (on) {
      this.markSeen();
      if (this.loaded) this.render();
      this.poll();
    }
  }

  /** Active price levels for a symbol, drawn on its chart. */
  levelsFor(symbol) {
    return this.alerts.filter((a) => a.symbol === symbol && a.type === 'price' && a.status === 'active').map((a) => ({ price: a.level, op: a.op }));
  }

  // -------------------------------------------------------------------------
  // Screen
  // -------------------------------------------------------------------------
  wire() {
    this.root.addEventListener('click', async (e) => {
      const el = e.target.closest('[data-act]');
      if (!el) return;
      const { act, id, symbol, url } = el.dataset;
      if (act === 'new') this.open({});
      else if (act === 'chart') this.onOpenChart(symbol);
      else if (act === 'event') location.hash = url.replace(/^\/?#/, '#');
      else if (act === 'pause' || act === 'resume') {
        await this.safe(() => updateAlert(id, { status: act === 'pause' ? 'paused' : 'active' }));
        this.poll();
      } else if (act === 'delete') {
        el.disabled = true;
        await this.safe(() => deleteAlert(id));
        this.poll();
      } else if (act === 'push-on') this.enablePush(el);
      else if (act === 'push-off') this.disablePush(el);
      else if (act === 'test') {
        el.disabled = true;
        const r = await this.safe(() => testAlert());
        el.disabled = false;
        if (r) this.toast(`Test sent${r.event?.delivered ? ` to ${this.channelText(r.event.delivered)}` : ''}.`);
        this.poll();
      }
    });
    this.wireDialog();
  }

  async safe(fn) {
    try {
      return await fn();
    } catch (err) {
      this.toast(escapeHtml(err instanceof TradeError && err.code === 'PIN' ? 'Enter the app PIN on the Trade screen first.' : err.message));
      return null;
    }
  }

  channelText(d) {
    const parts = [];
    if (d.devices) parts.push(`${d.devices} device${d.devices === 1 ? '' : 's'}`);
    if (d.telegram) parts.push('Telegram');
    return parts.join(' + ') || 'this app only';
  }

  async loadQuotes() {
    const syms = [...new Set(this.alerts.filter((a) => a.status !== 'triggered').map((a) => a.symbol))].slice(0, 25);
    if (!syms.length) return;
    this.quotesAt = Date.now();
    try {
      for (const q of await getQuotes(syms)) if (!q.error) this.quotes.set(q.symbol, q);
      if (this.visible) this.renderList();
    } catch { /* keep server values */ }
  }

  render() {
    if (this.error) {
      const pin = this.error instanceof TradeError && this.error.code === 'PIN';
      this.$('al-list').innerHTML = `<p class="empty">${escapeHtml(pin ? 'Enter the app PIN on the Trade screen to use alerts.' : `Could not load alerts: ${this.error.message}`)}</p>`;
      return;
    }
    this.renderDelivery();
    this.renderList();
    this.renderEvents();
  }

  async renderDelivery() {
    const st = await this.pushState();
    const p = this.info.push;
    const others = Math.max(0, (p?.devices ?? 0) - (st.subscribed ? 1 : 0));
    const othersLine = others ? `<p class="muted small">${others} other device${others === 1 ? '' : 's'} also get${others === 1 ? 's' : ''} notifications.</p>` : '';
    let device = '';
    if (!st.supported) {
      device = `<p class="muted">This browser can't receive push notifications from this page. On iPhone, add the app to the Home Screen first. Elsewhere, open it over HTTPS (or on this computer at localhost). Alerts still show here while the app is open.</p>`;
    } else if (st.permission === 'denied') {
      device = '<p class="muted">Notifications are blocked for this site. Allow them in the browser\'s site settings, then reload.</p>';
    } else if (st.subscribed) {
      device = `<p><span class="state on">On</span> Alerts reach this device even when the app is closed.</p>
        <button class="btn btn-sm" data-act="push-off">Turn off on this device</button>`;
    } else {
      device = `<p class="muted">Get a notification on this device when an alert fires, even with the app closed.</p>
        <button class="btn btn-primary btn-sm" data-act="push-on">Turn on notifications</button>`;
    }
    const tg = this.info.telegram
      ? '<p><span class="state on">On</span> Alerts are also sent to your Telegram chat.</p>'
      : '<p class="muted">Off. Set <code>TELEGRAM_BOT_TOKEN</code> and <code>TELEGRAM_CHAT_ID</code> on the server to get alerts on Telegram, even when the server runs only on your PC.</p>';
    const last = this.info.lastCheck ? `Last server check ${relativeTime(this.info.lastCheck)}` : 'Server check pending';
    const mkt = marketPhase();
    this.$('al-delivery').innerHTML = `
      <div class="al-channel"><h3>This device</h3>${device}${othersLine}</div>
      <div class="al-channel"><h3>Telegram</h3>${tg}</div>
      <div class="al-channel"><h3>Checks</h3>
        <p class="muted">${escapeHtml(last)}. Every ${this.info.checkEverySec} s for NSE/BSE symbols while the market is open (${escapeHtml(mkt.label.toLowerCase())} now); crypto and US symbols around the clock. Signals are re-analysed every 5 to 30 minutes.</p>
        <button class="btn btn-sm" data-act="test">Send a test alert</button></div>`;
  }

  renderList() {
    const el = this.$('al-list');
    this.$('al-count').textContent = this.alerts.length ? `${this.alerts.filter((a) => a.status === 'active').length} active` : '';
    if (!this.alerts.length) {
      el.innerHTML = `<div class="empty al-empty"><p>No alerts yet.</p><p class="muted small">Open a chart and press <b>Alert</b> to pick a level from the analysis, or create one here.</p>
        <button class="btn btn-primary" data-act="new">New alert</button></div>`;
      return;
    }
    const order = { active: 0, paused: 1, triggered: 2 };
    const rows = [...this.alerts].sort((a, b) => order[a.status] - order[b.status] || b.createdAt - a.createdAt).map((a) => {
      const q = this.quotes.get(a.symbol);
      const price = q?.price ?? a.lastPrice;
      let meta = [];
      if (a.type === 'price' && Number.isFinite(price)) {
        const gap = (a.level / price - 1) * 100;
        meta.push(`now ${fmtPrice(price, a.currency)} · ${fmtPct(Math.abs(gap), 1, false)} ${gap > 0 ? 'below the level' : 'above the level'}`);
      } else if (a.type === 'change' && Number.isFinite(q?.changePct ?? a.lastChangePct)) {
        meta.push(`today ${fmtPct(q?.changePct ?? a.lastChangePct)}`);
      } else if (a.type === 'signal') {
        meta.push(a.lastLabel ? `now ${escapeHtml(a.lastLabel)}${Number.isFinite(a.lastScore) ? ` (${a.lastScore > 0 ? '+' : ''}${a.lastScore})` : ''}` : 'reading the signal…');
      }
      if (a.triggerCount) meta.push(`fired ${a.triggerCount}× · last ${relativeTime(a.triggeredAt)}`);
      if (a.repeat) meta.push('repeats');
      if (a.lastError) meta.push(`<span class="tone-down">${escapeHtml(a.lastError)}</span>`);
      const badge = { paused: ['neutral', 'Paused'], triggered: ['info', 'Fired'] }[a.status];
      const toggle = a.status === 'active'
        ? `<button class="btn btn-sm btn-ghost" data-act="pause" data-id="${a.id}">Pause</button>`
        : `<button class="btn btn-sm" data-act="resume" data-id="${a.id}">${a.status === 'triggered' ? 'Re-arm' : 'Resume'}</button>`;
      return `<li class="al-row ${a.status}">
        <div class="al-main">
          <button class="al-sym link-plain" data-act="chart" data-symbol="${escapeHtml(a.symbol)}">${symbolLabel(a.symbol)}</button>
          <span class="al-cond">${escapeHtml(describeAlert(a))}</span>
          <span class="al-meta">${meta.join(' · ')}</span>
          ${a.note ? `<span class="al-note">${escapeHtml(a.note)}</span>` : ''}
        </div>
        ${badge ? `<span class="badge ${badge[0]}">${badge[1]}</span>` : '<span></span>'}
        <div class="al-actions">${toggle}<button class="btn btn-sm btn-ghost" data-act="delete" data-id="${a.id}" aria-label="Delete alert">Delete</button></div>
      </li>`;
    }).join('');
    el.innerHTML = `<ul class="al-rows">${rows}</ul>`;
  }

  renderEvents() {
    const el = this.$('al-events');
    if (!this.events.length) {
      el.innerHTML = '<p class="empty">Nothing has fired yet.</p>';
      return;
    }
    const t = (ms) => new Date(ms).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit', hour12: false });
    el.innerHTML = `<ol class="ev-list">${this.events.slice(0, 40).map((e) => `
      <li><button class="ev link-plain" data-act="event" data-url="${escapeHtml(e.url || '#/alerts')}">
        <time>${t(e.time)}</time>
        <span class="ev-body"><b>${escapeHtml(e.title)}</b><span>${escapeHtml(e.body)}</span>
        ${e.delivered ? `<span class="muted small">Sent to ${escapeHtml(this.channelText(e.delivered))}</span>` : ''}</span>
      </button></li>`).join('')}</ol>`;
  }

  // -------------------------------------------------------------------------
  // Push notifications for this device
  // -------------------------------------------------------------------------
  async pushState() {
    const supported = 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window && window.isSecureContext;
    if (!supported) return { supported: false };
    try {
      const reg = await navigator.serviceWorker.ready;
      const sub = await reg.pushManager.getSubscription();
      this.pushActive = Boolean(sub);
      return { supported, permission: Notification.permission, subscribed: Boolean(sub) };
    } catch {
      return { supported: false };
    }
  }

  /** Keep the server's copy of this device's subscription current (e.g. after a server reset or key change). */
  async syncPush() {
    const st = await this.pushState();
    if (!st.subscribed || !this.info.push?.publicKey) return;
    const reg = await navigator.serviceWorker.ready;
    let sub = await reg.pushManager.getSubscription();
    const key = sub.options?.applicationServerKey ? bytesToB64u(sub.options.applicationServerKey) : null;
    if (key && key !== this.info.push.publicKey) {
      await sub.unsubscribe();
      sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64ToBytes(this.info.push.publicKey) });
    }
    await pushSubscribe(sub.toJSON(), navigator.userAgent).catch(() => {});
  }

  async enablePush(btn) {
    btn.disabled = true;
    try {
      const perm = await Notification.requestPermission();
      if (perm !== 'granted') { this.toast('Notifications were not allowed.'); return; }
      const reg = await navigator.serviceWorker.ready;
      let sub = await reg.pushManager.getSubscription();
      if (!sub) sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64ToBytes(this.info.push.publicKey) });
      await pushSubscribe(sub.toJSON(), navigator.userAgent);
      this.pushActive = true;
      this.toast('Notifications are on for this device. Send a test to check.');
    } catch (err) {
      this.toast(`Could not turn on push: ${escapeHtml(err.message)}. Alerts will still show while the app is open.`);
    } finally {
      btn.disabled = false;
      this.poll();
    }
  }

  async disablePush(btn) {
    btn.disabled = true;
    try {
      const reg = await navigator.serviceWorker.ready;
      const sub = await reg.pushManager.getSubscription();
      if (sub) {
        await pushUnsubscribe(sub.endpoint).catch(() => {});
        await sub.unsubscribe();
      }
      this.pushActive = false;
    } finally {
      this.poll();
    }
  }

  /** One signal-change alert per symbol (duplicates skipped). */
  async bulkSignal(symbols, tf) {
    this.toast(`Reading the current signal of ${symbols.length} stocks…`);
    const r = await this.safe(() => createAlerts(symbols.map((symbol) => ({ symbol, type: 'signal', tf, when: 'any', repeat: true }))));
    if (r) {
      this.toast(`Watching ${TF_LABEL[tf].toLowerCase()} signals: ${r.created} new alert${r.created === 1 ? '' : 's'}${r.skipped ? `, ${r.skipped} already set` : ''}${r.errors.length ? `, ${r.errors.length} failed` : ''}.`);
      this.poll();
    }
  }

  // -------------------------------------------------------------------------
  // New-alert dialog
  // -------------------------------------------------------------------------
  wireDialog() {
    const { $ } = this;
    const seg = (id, key, after) => $(id).addEventListener('click', (e) => {
      const b = e.target.closest('button[data-v]');
      if (!b) return;
      this.f[key] = b.dataset.v;
      after?.();
      this.dlgUpdate();
    });
    seg('al-type', 'type', () => { $('al-repeat').checked = this.f.type === 'signal'; });
    seg('al-op', 'op', () => { this.f.opTouched = true; });
    seg('al-dir', 'dir');
    seg('al-tf', 'tf');
    seg('al-when', 'when');
    $('al-level').addEventListener('input', () => {
      const lv = num($('al-level'));
      const px = this.f.quote?.price;
      if (!this.f.opTouched && lv && px) this.f.op = lv >= px ? 'above' : 'below';
      this.dlgUpdate();
    });
    for (const id of ['al-pct', 'al-note', 'al-repeat']) $(id).addEventListener('input', () => this.dlgUpdate());
    $('al-chips').addEventListener('click', (e) => {
      const b = e.target.closest('button[data-level]');
      if (!b) return;
      $('al-level').value = b.dataset.level;
      const px = this.f.quote?.price;
      if (px) this.f.op = Number(b.dataset.level) >= px ? 'above' : 'below';
      this.f.opTouched = false;
      this.dlgUpdate();
    });
    attachSymbolSearch($('al-symbol'), $('al-suggest'), { onPick: (s) => this.setSymbol(s) });
    $('al-close').addEventListener('click', () => this.d.close());
    $('al-cancel').addEventListener('click', () => this.d.close());
    this.d.addEventListener('click', (e) => { if (e.target === this.d) this.d.close(); });
    $('al-form').addEventListener('submit', (e) => { e.preventDefault(); this.dlgSubmit(); });
  }

  /** @param {{symbol?:string, type?:string, level?:number, op?:string, tf?:string}} o */
  open(o = {}) {
    const { $ } = this;
    Object.assign(this.f, { type: o.type || 'price', op: o.op || 'above', dir: 'either', tf: o.tf || '1d', when: 'any', opTouched: Boolean(o.op), busy: false });
    $('al-level').value = o.level ? Number(o.level).toFixed(2) : '';
    $('al-pct').value = 3;
    $('al-note').value = '';
    $('al-repeat').checked = this.f.type === 'signal';
    $('al-msg').hidden = true;
    this.setSymbol(o.symbol || this.f.symbol || 'RELIANCE.NS');
    if (!this.d.open) this.d.showModal();
    if (!o.symbol) setTimeout(() => $('al-symbol').select(), 50);
  }

  async setSymbol(symbol) {
    const s = String(symbol).toUpperCase();
    this.f.symbol = s;
    this.f.quote = null;
    this.$('al-symbol').value = s;
    this.dlgUpdate();
    try {
      const [q] = await getQuotes([s]);
      if (this.f.symbol !== s) return;
      this.f.quote = q && !q.error ? q : null;
      if (!q || q.error) this.showMsg(`No price found for ${s}. Check the symbol.`);
    } catch { /* offline */ }
    this.dlgUpdate();
  }

  showMsg(text) {
    const el = this.$('al-msg');
    el.textContent = text;
    el.hidden = !text;
  }

  dlgUpdate() {
    const { $, f } = this;
    for (const [id, key] of [['al-type', 'type'], ['al-op', 'op'], ['al-dir', 'dir'], ['al-tf', 'tf'], ['al-when', 'when']]) {
      $(id).querySelectorAll('button[data-v]').forEach((b) => b.setAttribute('aria-checked', String(b.dataset.v === f[key])));
    }
    $('al-price-fields').hidden = f.type !== 'price';
    $('al-change-fields').hidden = f.type !== 'change';
    $('al-signal-fields').hidden = f.type !== 'signal';

    const q = f.quote;
    const cur = q?.currency;
    $('al-now').innerHTML = q
      ? `${symbolLabel(f.symbol)} <span>${fmtPrice(q.price, cur)}</span> <span class="${q.changePct > 0 ? 'tone-up' : q.changePct < 0 ? 'tone-down' : 'tone-neutral'}">${q.changePct > 0 ? '▲' : q.changePct < 0 ? '▼' : ''} ${fmtPct(q.changePct)} today</span>`
      : `${symbolLabel(f.symbol || '—')} <span class="muted">loading price…</span>`;

    // Suggested levels: analysis plan and support/resistance for this chart, plus round moves.
    const ctx = this.getChartContext?.(f.symbol);
    const chips = [];
    if (ctx?.levels) chips.push(...ctx.levels);
    if (q?.price) for (const pct of [-5, -2, 2, 5]) chips.push({ label: `${pct > 0 ? '+' : ''}${pct}%`, price: q.price * (1 + pct / 100) });
    $('al-chips').innerHTML = chips.map((c) => `<button type="button" data-level="${c.price.toFixed(2)}" title="${escapeHtml(c.title || '')}">${escapeHtml(c.label)} <span>${fmtPrice(c.price, cur)}</span></button>`).join('');

    // Hints.
    let hint = '';
    const lv = num($('al-level'));
    if (f.type === 'price' && q?.price && lv) {
      const met = f.op === 'above' ? q.price >= lv : q.price <= lv;
      hint = met
        ? `The price is already ${f.op} this level, so the alert fires at the next check.`
        : `${fmtPct(Math.abs((lv / q.price - 1) * 100), 1, false)} ${f.op === 'above' ? 'above' : 'below'} the current price.`;
    } else if (f.type === 'signal') {
      hint = ctx?.signal && ctx.signal.tf === f.tf
        ? `Current ${TF_LABEL[f.tf].toLowerCase()} signal: ${ctx.signal.label} (${ctx.signal.score > 0 ? '+' : ''}${ctx.signal.score}). You'll hear about changes from now on.`
        : 'The server reads the current signal now and alerts you when it changes.';
    } else if (f.type === 'change' && q) {
      hint = `Today so far: ${fmtPct(q.changePct)}. Fires at most once per day.`;
    }
    $('al-hint').textContent = hint;
    $('al-hint').hidden = !hint;
    $('al-repeat-label').textContent = {
      price: 'Repeat: alert again after the price crosses back (15 min cooldown)',
      change: 'Repeat every day',
      signal: 'Keep watching after the first change',
    }[f.type];

    const p = this.info.push;
    const to = [p?.devices ? `${p.devices} device${p.devices === 1 ? '' : 's'}` : null, this.info.telegram ? 'Telegram' : null].filter(Boolean).join(' + ');
    $('al-channel').textContent = `Sends to: ${to || 'this app only'}`;
    $('al-channel').title = to ? '' : 'Turn on notifications on the Alerts screen to get alerts with the app closed.';
    const valid = f.symbol && (f.type !== 'price' || lv > 0) && (f.type !== 'change' || num($('al-pct')) >= 0.5);
    $('al-submit').disabled = !valid || f.busy;
    $('al-submit').textContent = f.busy ? 'Creating…' : 'Create alert';
  }

  async dlgSubmit() {
    const { $, f } = this;
    const body = { symbol: f.symbol, type: f.type, note: $('al-note').value, repeat: $('al-repeat').checked };
    if (f.type === 'price') Object.assign(body, { op: f.op, level: num($('al-level')) });
    if (f.type === 'change') Object.assign(body, { pct: num($('al-pct')), dir: f.dir });
    if (f.type === 'signal') Object.assign(body, { tf: f.tf, when: f.when });
    f.busy = true;
    this.showMsg('');
    this.dlgUpdate();
    try {
      const { alert } = await createAlert(body);
      this.d.close();
      this.toast(`Alert set: ${escapeHtml(alert.symbol)} · ${escapeHtml(describeAlert(alert))}`);
      this.poll();
    } catch (err) {
      this.showMsg(err instanceof TradeError && err.code === 'PIN' ? 'Enter the app PIN on the Trade screen first.' : err.message);
    } finally {
      f.busy = false;
      this.dlgUpdate();
    }
  }
}
