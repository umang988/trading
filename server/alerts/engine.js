// Alert engine: price levels, daily % moves and signal changes, checked on the
// server so they fire with the app closed. Delivery (push, Telegram) is injected.
//
//   price  : last price goes above / below a level
//   change : today's move reaches ±X % (at most once per day)
//   signal : the analysis signal (Strong Buy ... Strong Sell) changes, for one timeframe
//
// Indian symbols are checked while NSE/BSE is open (plus a few minutes after the
// close); crypto, US stocks etc. around the clock.

import { readFile, writeFile, rename, mkdir } from 'node:fs/promises';
import path from 'node:path';
import { marketPhase, parseIndian, istClock, istTime, CLOSE } from '../../public/js/shared/india.js';

export const SIGNAL_EVERY = { '15m': 5 * 60_000, '1h': 5 * 60_000, '1d': 10 * 60_000, '1wk': 30 * 60_000 };
const TF_LABEL = { '15m': '15-minute', '1h': 'hourly', '1d': 'daily', '1wk': 'weekly' };
const MAX_ALERTS = 200;
const MAX_EVENTS = 200;
const MAX_SUBS = 20;
const REARM_COOLDOWN = 15 * 60_000;
const SYMBOL_RE = /^[A-Za-z0-9.^=&\-]{1,24}$/;

export class AlertError extends Error {
  constructor(message) { super(message); this.status = 400; }
}

const isBuy = (l) => /Buy/.test(l || '');
const isSell = (l) => /Sell/.test(l || '');
const indianMarket = (s) => Boolean(parseIndian(s)) || /^\^(NSE|BSE|CNX|INDIAVIX|NIFTY)/i.test(s);

export function fmtLevel(v, currency) {
  if (!Number.isFinite(v)) return '—';
  const sym = { INR: '₹', USD: '$', EUR: '€', GBP: '£' }[currency] ?? '';
  const d = Math.abs(v) < 1 ? 4 : 2;
  return `${sym}${v.toLocaleString(currency === 'INR' ? 'en-IN' : 'en-US', { minimumFractionDigits: d, maximumFractionDigits: d })}`;
}

export function displayName(symbol) {
  const p = parseIndian(symbol);
  return p ? `${p.tradingsymbol} (${p.exchange})` : symbol;
}

/** Plain-language condition, e.g. "Price above ₹1,400.00". */
export function describe(a, currency = a.currency) {
  if (a.type === 'price') return `Price ${a.op === 'above' ? 'rises above' : 'falls below'} ${fmtLevel(a.level, currency)}`;
  if (a.type === 'change') return `${a.dir === 'up' ? 'Up' : a.dir === 'down' ? 'Down' : 'Moves'} ${a.pct}%${a.dir === 'either' ? ' either way' : ''} in a day`;
  const when = { any: 'changes', buy: 'turns Buy', sell: 'turns Sell' }[a.when];
  return `${TF_LABEL[a.tf][0].toUpperCase()}${TF_LABEL[a.tf].slice(1)} signal ${when}`;
}

export function validateAlert(input = {}) {
  const symbol = String(input.symbol || '').trim().toUpperCase();
  if (!SYMBOL_RE.test(symbol)) throw new AlertError('Enter a valid symbol, e.g. RELIANCE.NS.');
  const type = String(input.type || '');
  const note = String(input.note || '').replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, 80);
  const base = { symbol, type, note, repeat: Boolean(input.repeat) };
  if (type === 'price') {
    const op = input.op === 'below' ? 'below' : input.op === 'above' ? 'above' : null;
    const level = Number(input.level);
    if (!op) throw new AlertError('Choose "rises above" or "falls below".');
    if (!(level > 0) || !Number.isFinite(level)) throw new AlertError('Enter the price level.');
    return { ...base, op, level: Math.round(level * 1e4) / 1e4 };
  }
  if (type === 'change') {
    const pct = Number(input.pct);
    const dir = ['up', 'down', 'either'].includes(input.dir) ? input.dir : 'either';
    if (!(pct >= 0.5 && pct <= 50)) throw new AlertError('The move must be between 0.5% and 50%.');
    return { ...base, pct: Math.round(pct * 10) / 10, dir };
  }
  if (type === 'signal') {
    const tf = SIGNAL_EVERY[input.tf] ? input.tf : '1d';
    const when = ['any', 'buy', 'sell'].includes(input.when) ? input.when : 'any';
    return { ...base, tf, when };
  }
  throw new AlertError('Alert type must be price, change or signal.');
}

const sameAlert = (a, b) => a.symbol === b.symbol && a.type === b.type && a.status !== 'triggered' &&
  (a.type === 'price' ? a.op === b.op && a.level === b.level : a.type === 'change' ? a.pct === b.pct && a.dir === b.dir : a.tf === b.tf && a.when === b.when);

export class AlertEngine {
  /**
   * @param {{file?:string, quote:Function, chart?:Function, analyze?:Function, notify?:Function, now?:()=>number, holidays?:string[]}} o
   */
  constructor({ file = null, quote, chart, analyze, notify = async () => {}, now = Date.now, holidays = [] }) {
    Object.assign(this, { file, quote, chart, analyze, notify, now, holidays });
    this.state = null;
    this.chain = Promise.resolve();
    this.lastCheck = null;
    this.checking = false;
  }

  exclusive(fn) {
    const run = this.chain.then(fn, fn);
    this.chain = run.catch(() => {});
    return run;
  }

  async load() {
    if (this.state) return this.state;
    if (this.file) {
      try {
        const s = JSON.parse(await readFile(this.file, 'utf8'));
        if (s?.version === 1) this.state = s;
      } catch { /* first run */ }
    }
    this.state ||= { version: 1, seq: 0, eventSeq: 0, alerts: [], events: [], subscriptions: [] };
    return this.state;
  }

  async save() {
    if (!this.file) return;
    await mkdir(path.dirname(this.file), { recursive: true });
    const tmp = `${this.file}.tmp`;
    await writeFile(tmp, JSON.stringify(this.state));
    await rename(tmp, this.file);
  }

  // -------------------------------------------------------------------------
  // CRUD
  // -------------------------------------------------------------------------
  async list(since = null) {
    await this.load();
    const s = this.state;
    const events = since === null ? s.events.slice(0, 50) : s.events.filter((e) => e.id > since);
    return { alerts: s.alerts, events, lastEventId: s.eventSeq, lastCheck: this.lastCheck };
  }

  /** Create one alert. Signal alerts record the current signal first, so only later changes fire. */
  create(input, { skipDuplicates = false } = {}) {
    return this.exclusive(async () => {
      await this.load();
      const a = validateAlert(input);
      const dup = this.state.alerts.find((x) => sameAlert(x, a));
      if (dup) {
        if (skipDuplicates) return { alert: dup, duplicate: true };
        throw new AlertError('You already have this alert.');
      }
      if (this.state.alerts.length >= MAX_ALERTS) throw new AlertError(`You can keep up to ${MAX_ALERTS} alerts. Delete some first.`);
      const q = await this.safeQuote(a.symbol);
      if (!q && a.type !== 'signal') throw new AlertError(`No price found for ${a.symbol}. Check the symbol.`);
      Object.assign(a, {
        id: `A${++this.state.seq}`,
        status: 'active',
        armed: true,
        createdAt: this.now(),
        currency: q?.currency || '',
        name: q?.name || a.symbol,
        lastPrice: q?.price ?? null,
        lastChangePct: q?.changePct ?? null,
        lastCheckedAt: q ? this.now() : null,
        triggerCount: 0,
      });
      if (a.type === 'signal') {
        const sig = await this.signalOf(a);
        a.lastLabel = sig?.label ?? null;
        a.lastScore = sig?.score ?? null;
        a.lastSignalCheck = sig ? this.now() : 0;
        if (!sig && !q) throw new AlertError(`No price history found for ${a.symbol}. Check the symbol.`);
      }
      this.state.alerts.unshift(a);
      await this.save();
      return { alert: a, duplicate: false };
    });
  }

  update(id, patch) {
    return this.exclusive(async () => {
      await this.load();
      const a = this.state.alerts.find((x) => x.id === id);
      if (!a) throw Object.assign(new Error('Alert not found'), { status: 404 });
      if (patch.status === 'paused' || patch.status === 'active') {
        a.status = patch.status;
        if (patch.status === 'active') { a.armed = true; a.lastFireDay = null; }
      }
      if (typeof patch.repeat === 'boolean') a.repeat = patch.repeat;
      await this.save();
      return a;
    });
  }

  remove(id) {
    return this.exclusive(async () => {
      await this.load();
      const n = this.state.alerts.length;
      this.state.alerts = this.state.alerts.filter((x) => x.id !== id);
      if (this.state.alerts.length === n) throw Object.assign(new Error('Alert not found'), { status: 404 });
      await this.save();
      return true;
    });
  }

  // -------------------------------------------------------------------------
  // Push subscriptions (one per browser/device)
  // -------------------------------------------------------------------------
  addSubscription(sub, label = '') {
    return this.exclusive(async () => {
      await this.load();
      const s = this.state;
      s.subscriptions = s.subscriptions.filter((x) => x.endpoint !== sub.endpoint);
      s.subscriptions.unshift({ endpoint: sub.endpoint, keys: { p256dh: sub.keys.p256dh, auth: sub.keys.auth }, label: String(label).slice(0, 60), addedAt: this.now() });
      s.subscriptions = s.subscriptions.slice(0, MAX_SUBS);
      await this.save();
      return s.subscriptions.length;
    });
  }

  removeSubscription(endpoint) {
    return this.exclusive(async () => {
      await this.load();
      this.state.subscriptions = this.state.subscriptions.filter((x) => x.endpoint !== endpoint);
      await this.save();
    });
  }

  // -------------------------------------------------------------------------
  // Checking
  // -------------------------------------------------------------------------
  async safeQuote(symbol) {
    try { return await this.quote(symbol); } catch { return null; }
  }

  async signalOf(a) {
    if (!this.chart || !this.analyze) return null;
    try {
      const data = await this.chart(a.symbol, a.tf);
      await new Promise((r) => setImmediate(r)); // keep the server responsive between analyses
      const r = this.analyze(data.bars, { backtest: false });
      return { label: r.signal.label, score: r.signal.score, price: r.last.close, currency: data.currency };
    } catch (err) {
      a.lastError = err.message;
      return null;
    }
  }

  /** Should this symbol be checked now? */
  live(symbol, mkt, now) {
    if (!indianMarket(symbol)) return true;
    if (mkt.isOpen) return true;
    // One more look just after the close catches the closing price / signal.
    return mkt.tradingDay && now >= istTime(mkt.dateKey, CLOSE) && now < istTime(mkt.dateKey, CLOSE + 10);
  }

  /** Run one check of every active alert. Returns the events fired. */
  check() {
    return this.exclusive(async () => {
      await this.load();
      const now = this.now();
      const mkt = marketPhase(now, this.holidays);
      const fired = [];
      const active = this.state.alerts.filter((a) => a.status === 'active');
      const quotes = new Map();
      const getQuote = async (sym) => {
        if (!quotes.has(sym)) quotes.set(sym, await this.safeQuote(sym));
        return quotes.get(sym);
      };

      for (const a of active) {
        if (!this.live(a.symbol, mkt, now)) continue;
        if (a.type === 'signal') {
          if (now - (a.lastSignalCheck || 0) < SIGNAL_EVERY[a.tf]) continue;
          const sig = await this.signalOf(a);
          if (!sig) continue;
          a.lastSignalCheck = now;
          a.lastError = null;
          const prev = a.lastLabel;
          a.lastLabel = sig.label;
          a.lastScore = sig.score;
          if (!prev || prev === sig.label) continue;
          const hit = a.when === 'any' || (a.when === 'buy' && isBuy(sig.label) && !isBuy(prev)) || (a.when === 'sell' && isSell(sig.label) && !isSell(prev));
          if (hit) {
            fired.push(this.fire(a, now, {
              title: `${displayName(a.symbol)}: ${prev} → ${sig.label}`,
              body: `${TF_LABEL[a.tf][0].toUpperCase()}${TF_LABEL[a.tf].slice(1)} signal, score ${sig.score > 0 ? '+' : ''}${sig.score}. Price ${fmtLevel(sig.price, sig.currency || a.currency)}.`,
              price: sig.price,
            }));
          }
          continue;
        }

        const q = await getQuote(a.symbol);
        if (!q || !Number.isFinite(q.price)) { a.lastError = 'No price'; continue; }
        a.lastPrice = q.price;
        a.lastChangePct = q.changePct;
        a.lastCheckedAt = now;
        a.lastError = null;
        const cur = q.currency || a.currency;

        if (a.type === 'price') {
          const met = a.op === 'above' ? q.price >= a.level : q.price <= a.level;
          if (!met) { if (!a.armed && now - (a.triggeredAt || 0) >= REARM_COOLDOWN) a.armed = true; continue; }
          if (!a.armed) continue;
          fired.push(this.fire(a, now, {
            title: `${displayName(a.symbol)} ${a.op === 'above' ? '▲ above' : '▼ below'} ${fmtLevel(a.level, cur)}`,
            body: `Now ${fmtLevel(q.price, cur)}${Number.isFinite(q.changePct) ? ` (${q.changePct >= 0 ? '+' : '−'}${Math.abs(q.changePct).toFixed(2)}% today)` : ''}.`,
            price: q.price,
          }));
        } else if (a.type === 'change') {
          // "Today" for Indian symbols means a price from today's session.
          const today = istClock(now).dateKey;
          if (indianMarket(a.symbol) && istClock(q.time || 0).dateKey !== today) continue;
          if (a.lastFireDay === today || !Number.isFinite(q.changePct)) continue;
          const c = q.changePct;
          const met = a.dir === 'up' ? c >= a.pct : a.dir === 'down' ? c <= -a.pct : Math.abs(c) >= a.pct;
          if (!met) continue;
          a.lastFireDay = today;
          fired.push(this.fire(a, now, {
            title: `${displayName(a.symbol)} ${c >= 0 ? '▲ up' : '▼ down'} ${Math.abs(c).toFixed(2)}% today`,
            body: `Now ${fmtLevel(q.price, cur)}. Your alert: ${a.dir === 'either' ? '±' : a.dir === 'up' ? '+' : '−'}${a.pct}%.`,
            price: q.price,
          }));
        }
      }
      this.lastCheck = now;
      await this.save();
      return fired;
    }).then(async (fired) => {
      for (const ev of fired) await this.deliver(ev);
      return fired;
    });
  }

  fire(a, now, { title, body, price }) {
    const s = this.state;
    a.triggeredAt = now;
    a.triggerCount = (a.triggerCount || 0) + 1;
    if (a.type === 'price') a.armed = false;
    if (!a.repeat) a.status = 'triggered';
    const ev = {
      id: ++s.eventSeq,
      alertId: a.id,
      type: a.type,
      symbol: a.symbol,
      title,
      body: a.note ? `${body} Note: ${a.note}` : body,
      price,
      time: now,
      url: `/#/chart/${encodeURIComponent(a.symbol)}/${a.type === 'signal' ? a.tf : '1d'}`,
    };
    s.events.unshift(ev);
    if (s.events.length > MAX_EVENTS) s.events.length = MAX_EVENTS;
    return ev;
  }

  /** A test notification through every channel. */
  test() {
    return this.exclusive(async () => {
      await this.load();
      const ev = {
        id: ++this.state.eventSeq, alertId: null, type: 'test', symbol: null,
        title: 'Test alert from Trading Insight',
        body: 'Notifications are working. Real alerts look like this.',
        time: this.now(), url: '/#/alerts',
      };
      this.state.events.unshift(ev);
      await this.save();
      return ev;
    }).then(async (ev) => { await this.deliver(ev); return ev; });
  }

  async deliver(ev) {
    let result = null;
    try { result = await this.notify(ev, this.state.subscriptions); } catch (err) { result = { error: err.message }; }
    if (!result) return;
    await this.exclusive(async () => {
      const e = this.state.events.find((x) => x.id === ev.id);
      if (e) e.delivered = result.summary;
      if (result.gone?.length) this.state.subscriptions = this.state.subscriptions.filter((x) => !result.gone.includes(x.endpoint));
      await this.save();
    });
  }
}
