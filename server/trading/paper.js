// Paper-trading broker for NSE & BSE cash equities.
//
// Behaves like a discount broker's equity segment, with simulated fills:
//   * Products: CNC (delivery, no shorting) and MIS (intraday, 5x leverage, auto
//     square-off at 15:20 IST, shorting allowed).
//   * Order types: MARKET, LIMIT, SL (stop-loss limit) and SL-M (stop-loss market);
//     validity DAY or IOC. Orders placed outside market hours become AMOs for the
//     next session.
//   * Fills happen at the last traded price from the quote feed, and only when that
//     price is from the current session. The whole quantity fills at once.
//   * Funds: delivery buys debit the full value; intraday blocks 20% margin. Pending
//     buy orders block funds. Charges are estimated per fill (see shared/charges.js).
// State is one JSON file, written atomically after every change.

import { readFile, writeFile, rename, mkdir } from 'node:fs/promises';
import path from 'node:path';
import { estimateCharges } from '../../public/js/shared/charges.js';
import {
  marketPhase, sessionDateFor, nextTradingDay, istClock, istTime, parseIndian, OPEN, CLOSE, MIS_CUTOFF,
} from '../../public/js/shared/india.js';

export const MIS_MARGIN = 0.2;
export const DEFAULT_CAPITAL = 1_000_000;
export const PRICE_BAND = 0.2; // limit/trigger must be within ±20 % of the last price
const PENDING = new Set(['OPEN', 'TRIGGER PENDING', 'AMO REQ RECEIVED']);
const MAX_ORDERS_KEPT = 500;

const r2 = (v) => Math.round(v * 100) / 100;
const isNum = (v) => typeof v === 'number' && Number.isFinite(v);

export class OrderError extends Error {
  constructor(message) { super(message); this.status = 400; }
}

/** Normalise and check an order request (shared with the live broker). */
export function validateOrder(input) {
  const id = parseIndian(input.symbol);
  if (!id) throw new OrderError('Only NSE (.NS) and BSE (.BO) equities can be traded, e.g. RELIANCE.NS or RELIANCE.BO.');
  const side = String(input.side || '').toUpperCase();
  const product = String(input.product || 'CNC').toUpperCase();
  const type = String(input.type || 'MARKET').toUpperCase();
  const validity = String(input.validity || 'DAY').toUpperCase();
  const qty = Number(input.qty);
  const price = input.price === undefined || input.price === null || input.price === '' ? null : Number(input.price);
  const trigger = input.trigger === undefined || input.trigger === null || input.trigger === '' ? null : Number(input.trigger);
  if (!['BUY', 'SELL'].includes(side)) throw new OrderError('Side must be BUY or SELL.');
  if (!['CNC', 'MIS'].includes(product)) throw new OrderError('Product must be CNC (delivery) or MIS (intraday).');
  if (!['MARKET', 'LIMIT', 'SL', 'SL-M'].includes(type)) throw new OrderError('Order type must be MARKET, LIMIT, SL or SL-M.');
  if (!['DAY', 'IOC'].includes(validity)) throw new OrderError('Validity must be DAY or IOC.');
  if (!Number.isInteger(qty) || qty < 1 || qty > 1_000_000) throw new OrderError('Quantity must be a whole number of shares (1 to 10,00,000).');
  if ((type === 'LIMIT' || type === 'SL') && !(price > 0)) throw new OrderError('Enter a limit price.');
  if ((type === 'SL' || type === 'SL-M') && !(trigger > 0)) throw new OrderError('Enter a trigger price.');
  if (type === 'SL' && side === 'BUY' && price < trigger) throw new OrderError('For a stop-loss buy, the limit price must be at or above the trigger price.');
  if (type === 'SL' && side === 'SELL' && price > trigger) throw new OrderError('For a stop-loss sell, the limit price must be at or below the trigger price.');
  if (validity === 'IOC' && (type === 'SL' || type === 'SL-M')) throw new OrderError('Stop-loss orders must be DAY orders.');
  const symbol = `${id.tradingsymbol}.${id.exchange === 'NSE' ? 'NS' : 'BO'}`;
  return {
    symbol,
    exchange: id.exchange,
    tradingsymbol: id.tradingsymbol,
    side,
    product,
    type,
    validity,
    qty,
    price: type === 'LIMIT' || type === 'SL' ? r2(price) : null,
    trigger: type === 'SL' || type === 'SL-M' ? r2(trigger) : null,
    tag: typeof input.tag === 'string' ? input.tag.slice(0, 20) : '',
  };
}

export class PaperBroker {
  /**
   * @param {{file?:string, quote:(symbol:string)=>Promise<{price:number,time:number,prevClose?:number}>, now?:()=>number, holidays?:string[]}} o
   */
  constructor({ file = null, quote, now = Date.now, holidays = [] }) {
    this.file = file;
    this.quote = quote;
    this.now = now;
    this.holidays = holidays;
    this.state = null;
    this.chain = Promise.resolve();
  }

  // Run state changes one at a time so concurrent requests can't double-spend.
  exclusive(fn) {
    const run = this.chain.then(fn, fn);
    this.chain = run.catch(() => {});
    return run;
  }

  freshState(capital = DEFAULT_CAPITAL) {
    return {
      version: 1,
      capital,
      cash: capital,
      chargesPaid: 0,
      realizedTotal: 0,
      seq: 0,
      dayKey: istClock(this.now()).dateKey,
      createdAt: this.now(),
      orders: [],
      positions: {},
      holdings: {},
    };
  }

  async load() {
    if (this.state) return this.state;
    if (this.file) {
      try {
        const s = JSON.parse(await readFile(this.file, 'utf8'));
        if (s && s.version === 1) this.state = s;
      } catch { /* first run */ }
    }
    if (!this.state) this.state = this.freshState();
    return this.state;
  }

  async save() {
    if (!this.file) return;
    await mkdir(path.dirname(this.file), { recursive: true });
    const tmp = `${this.file}.tmp`;
    await writeFile(tmp, JSON.stringify(this.state));
    await rename(tmp, this.file);
  }

  reset(capital = DEFAULT_CAPITAL) {
    return this.exclusive(async () => {
      if (!isNum(capital) || capital < 10_000 || capital > 1e10) throw new OrderError('Starting capital must be between ₹10,000 and ₹1,000 crore.');
      this.state = this.freshState(Math.round(capital));
      await this.save();
      return this.state;
    });
  }

  // -------------------------------------------------------------------------
  // Funds
  // -------------------------------------------------------------------------
  marginUsed() {
    return Object.values(this.state.positions)
      .filter((p) => p.product === 'MIS')
      .reduce((s, p) => s + Math.abs(p.net) * p.avg * MIS_MARGIN, 0);
  }

  blockedByOrders() {
    return this.state.orders.filter((o) => PENDING.has(o.status)).reduce((s, o) => s + (o.blocked || 0), 0);
  }

  available() {
    return this.state.cash - this.marginUsed() - this.blockedByOrders();
  }

  sellableQty(symbol) {
    const h = this.state.holdings[symbol]?.qty || 0;
    const p = this.state.positions[`${symbol}|CNC`]?.net || 0;
    const pendingSells = this.state.orders
      .filter((o) => PENDING.has(o.status) && o.symbol === symbol && o.product === 'CNC' && o.side === 'SELL')
      .reduce((s, o) => s + o.qty, 0);
    return h + Math.max(0, p) - pendingSells;
  }

  // -------------------------------------------------------------------------
  // Orders
  // -------------------------------------------------------------------------
  placeOrder(input) {
    return this.exclusive(async () => {
      await this.load();
      await this.housekeep();
      const o = this.validate(input);
      const now = this.now();
      const mkt = marketPhase(now, this.holidays);
      if (o.product === 'MIS' && mkt.afterMisCutoff) {
        return this.reject(o, 'Intraday (MIS) orders are blocked after 15:20 IST. Use Delivery (CNC).');
      }
      let q;
      try {
        q = await this.quote(o.symbol);
      } catch (err) {
        return this.reject(o, `No live price for ${o.symbol}: ${err.message}`);
      }
      const ltp = q.price;
      for (const [k, v] of [['price', o.price], ['trigger', o.trigger]]) {
        if (v && Math.abs(v / ltp - 1) > PRICE_BAND) {
          return this.reject(o, `${k === 'price' ? 'Limit price' : 'Trigger price'} ₹${v} is more than ${PRICE_BAND * 100}% away from the last price ₹${r2(ltp)}.`);
        }
      }
      o.ltpAtPlacement = ltp;

      // Session: today while the market is open (or before it opens), otherwise the next trading day.
      o.sessionKey = sessionDateFor(now, this.holidays);
      const fresh = this.isFresh(q, now);
      if (mkt.isOpen && !fresh && mkt.minutes > OPEN + 20) {
        // Prices haven't moved all day: the exchange is shut (holiday). Queue for the next session.
        o.sessionKey = nextTradingDay(mkt.dateKey, this.holidays);
      }
      const isAmo = o.sessionKey !== mkt.dateKey || !mkt.isOpen;

      // Funds / holdings check.
      const ref = o.type === 'MARKET' ? ltp : o.type === 'SL-M' ? o.trigger : o.price;
      if (o.product === 'CNC' && o.side === 'SELL') {
        const can = this.sellableQty(o.symbol);
        if (o.qty > can) {
          return this.reject(o, can > 0
            ? `You can sell at most ${can} ${o.tradingsymbol} (delivery holdings). Short selling needs Intraday (MIS).`
            : `You don't hold ${o.tradingsymbol}. Short selling is only allowed with Intraday (MIS).`);
        }
        o.blocked = 0;
      } else {
        const required = this.requiredFunds(o, ref);
        const avail = this.available();
        if (required > avail + 1e-6) {
          return this.reject(o, `Insufficient funds: this order needs ₹${r2(required).toLocaleString('en-IN')} but ₹${r2(Math.max(0, avail)).toLocaleString('en-IN')} is available.`);
        }
        o.blocked = r2(required);
      }

      o.status = isAmo ? 'AMO REQ RECEIVED' : o.type === 'SL' || o.type === 'SL-M' ? 'TRIGGER PENDING' : 'OPEN';
      o.amo = isAmo;
      o.message = isAmo ? `After-market order: queued for the ${o.sessionKey} session.` : '';
      this.addOrder(o);

      if (!isAmo && fresh) this.tryFill(o, q);
      if (o.validity === 'IOC' && PENDING.has(o.status) && !isAmo) {
        this.close(o, 'CANCELLED', 'IOC order could not be filled immediately at your price.');
      }
      await this.save();
      return o;
    });
  }

  requiredFunds(o, ref) {
    const charges = estimateCharges({ exchange: o.exchange, product: o.product, side: o.side, qty: o.qty, price: ref }).total;
    if (o.product === 'CNC') return o.qty * ref + charges;
    // MIS: margin only on the part that opens or extends exposure.
    const pos = this.state.positions[`${o.symbol}|MIS`];
    const net = pos?.net || 0;
    const closable = o.side === 'BUY' ? Math.max(0, -net) : Math.max(0, net);
    const opening = Math.max(0, o.qty - closable);
    return opening * ref * MIS_MARGIN + charges;
  }

  validate(input) { return validateOrder(input); }

  addOrder(o) {
    const now = this.now();
    this.state.seq += 1;
    o.id = `PT${istClock(now).dateKey.replace(/-/g, '').slice(2)}${String(this.state.seq).padStart(5, '0')}`;
    o.placedAt = now;
    o.updatedAt = now;
    o.filledQty = 0;
    o.avgPrice = null;
    o.charges = 0;
    o.triggered = false;
    this.state.orders.unshift(o);
    if (this.state.orders.length > MAX_ORDERS_KEPT) {
      // Drop the oldest finished orders.
      const keep = [];
      let finished = 0;
      for (const x of this.state.orders) {
        if (!PENDING.has(x.status) && ++finished > MAX_ORDERS_KEPT - 50) continue;
        keep.push(x);
      }
      this.state.orders = keep;
    }
  }

  reject(o, message) {
    o.status = 'REJECTED';
    o.message = message;
    o.blocked = 0;
    o.sessionKey = o.sessionKey || istClock(this.now()).dateKey;
    this.addOrder(o);
    return this.save().then(() => o);
  }

  close(o, status, message) {
    o.status = status;
    o.message = message;
    o.blocked = 0;
    o.updatedAt = this.now();
  }

  cancelOrder(id) {
    return this.exclusive(async () => {
      await this.load();
      const o = this.state.orders.find((x) => x.id === id);
      if (!o) throw Object.assign(new Error('Order not found'), { status: 404 });
      if (!PENDING.has(o.status)) throw new OrderError(`Order is already ${o.status.toLowerCase()}.`);
      this.close(o, 'CANCELLED', 'Cancelled by you.');
      await this.save();
      return o;
    });
  }

  // A quote is usable for a fill only if it traded in today's session.
  isFresh(q, now) {
    const today = istClock(now).dateKey;
    return isNum(q?.price) && q.time >= istTime(today, 9 * 60) && q.time <= now + 60_000;
  }

  /** Try to execute a pending order against a fresh quote. */
  tryFill(o, q) {
    const ltp = q.price;
    if (o.type === 'SL' || o.type === 'SL-M') {
      if (!o.triggered) {
        const hit = o.side === 'BUY' ? ltp >= o.trigger : ltp <= o.trigger;
        if (!hit) return false;
        o.triggered = true;
        o.status = 'OPEN';
        o.updatedAt = this.now();
      }
    }
    let fillPrice = null;
    if (o.type === 'MARKET' || o.type === 'SL-M') fillPrice = ltp;
    else if (o.side === 'BUY' && ltp <= o.price) fillPrice = ltp;
    else if (o.side === 'SELL' && ltp >= o.price) fillPrice = ltp;
    if (fillPrice === null) return false;
    return this.execute(o, r2(fillPrice));
  }

  execute(o, price) {
    // Re-check delivery holdings at fill time (another order may have sold them).
    if (o.product === 'CNC' && o.side === 'SELL') {
      const h = this.state.holdings[o.symbol]?.qty || 0;
      const p = Math.max(0, this.state.positions[`${o.symbol}|CNC`]?.net || 0);
      if (o.qty > h + p) {
        this.close(o, 'REJECTED', 'Not enough delivery holdings at the time of execution.');
        return false;
      }
    }
    o.blocked = 0; // release the reservation; the fill debits the real amount
    const ch = estimateCharges({ exchange: o.exchange, product: o.product, side: o.side, qty: o.qty, price });
    if (o.side === 'BUY' && o.product === 'CNC' && o.qty * price + ch.total > this.available() + 1e-6) {
      this.close(o, 'REJECTED', 'Insufficient funds at the time of execution (the price moved up).');
      return false;
    }
    const realized = this.applyFill(o, price, ch.total);
    o.status = 'COMPLETE';
    o.filledQty = o.qty;
    o.avgPrice = price;
    o.charges = ch.total;
    o.realized = r2(realized);
    o.message = '';
    o.updatedAt = this.now();
    return true;
  }

  /** Update positions, holdings and cash for a fill. Returns the realised P&L of the fill. */
  applyFill(o, price, charges) {
    const s = this.state;
    const key = `${o.symbol}|${o.product}`;
    const pos = s.positions[key] || (s.positions[key] = {
      symbol: o.symbol, exchange: o.exchange, tradingsymbol: o.tradingsymbol, product: o.product,
      net: 0, avg: 0, realized: 0, buyQty: 0, buyValue: 0, sellQty: 0, sellValue: 0, charges: 0, lastPrice: price,
    });
    const value = o.qty * price;
    let realized = 0;
    pos.lastPrice = price;
    pos.charges = r2(pos.charges + charges);
    if (o.side === 'BUY') { pos.buyQty += o.qty; pos.buyValue += value; } else { pos.sellQty += o.qty; pos.sellValue += value; }

    if (o.product === 'CNC') {
      if (o.side === 'BUY') {
        pos.avg = (pos.net * pos.avg + value) / (pos.net + o.qty);
        pos.net += o.qty;
        s.cash -= value + charges;
      } else {
        // Sell today's delivery buys first, then holdings.
        let left = o.qty;
        const fromPos = Math.min(left, Math.max(0, pos.net));
        if (fromPos) { realized += (price - pos.avg) * fromPos; pos.net -= fromPos; left -= fromPos; if (!pos.net) pos.avg = 0; }
        if (left) {
          const h = s.holdings[o.symbol];
          realized += (price - h.avg) * left;
          h.qty -= left;
          h.realized = (h.realized || 0) + (price - h.avg) * left;
          if (h.qty <= 0) delete s.holdings[o.symbol];
        }
        s.cash += value - charges;
      }
    } else {
      // MIS: signed net position, average-cost method.
      const dir = o.side === 'BUY' ? 1 : -1;
      let left = o.qty;
      if (pos.net !== 0 && Math.sign(pos.net) !== dir) {
        const closing = Math.min(left, Math.abs(pos.net));
        realized += (price - pos.avg) * closing * Math.sign(pos.net);
        pos.net += dir * closing;
        left -= closing;
        if (pos.net === 0) pos.avg = 0;
      }
      if (left) {
        const absNet = Math.abs(pos.net);
        pos.avg = (absNet * pos.avg + left * price) / (absNet + left);
        pos.net += dir * left;
      }
      s.cash += realized - charges;
    }
    pos.realized = r2(pos.realized + realized);
    s.realizedTotal = r2(s.realizedTotal + realized);
    s.chargesPaid = r2(s.chargesPaid + charges);
    s.cash = r2(s.cash);
    return realized;
  }

  // -------------------------------------------------------------------------
  // Time-driven work: AMO activation, fills, expiry, square-off, day rollover
  // -------------------------------------------------------------------------
  tick() {
    return this.exclusive(async () => {
      await this.load();
      const changed = await this.housekeep();
      if (changed) await this.save();
      return changed;
    });
  }

  async housekeep() {
    const s = this.state;
    const now = this.now();
    const mkt = marketPhase(now, this.holidays);
    let changed = false;

    // 1. A new IST day: settle yesterday's book.
    if (s.dayKey !== mkt.dateKey) { this.rollover(mkt.dateKey); changed = true; }

    // 2. Expire DAY orders whose session has closed.
    for (const o of s.orders) {
      if (PENDING.has(o.status) && now >= istTime(o.sessionKey, CLOSE)) {
        this.close(o, 'CANCELLED', 'Expired: the order was not filled before the session closed.');
        changed = true;
      }
    }

    // 3. Intraday square-off from 15:20.
    const pastCutoff = mkt.tradingDay && mkt.minutes >= MIS_CUTOFF;
    const mis = Object.values(s.positions).filter((p) => p.product === 'MIS' && p.net !== 0);
    if (pastCutoff) {
      for (const o of s.orders) {
        if (PENDING.has(o.status) && o.product === 'MIS' && o.sessionKey === mkt.dateKey) {
          this.close(o, 'CANCELLED', 'Intraday orders are cancelled at the 15:20 auto square-off.');
          changed = true;
        }
      }
      for (const p of mis) {
        const q = await this.safeQuote(p.symbol);
        this.squareOff(p, q && this.isFresh(q, now) ? q.price : p.lastPrice, 'Auto square-off at 15:20 (intraday)');
        changed = true;
      }
    }

    // 4. Fill pending orders during the session.
    if (mkt.isOpen) {
      const due = s.orders.filter((o) => PENDING.has(o.status) && o.sessionKey === mkt.dateKey).reverse(); // oldest first
      const quotes = new Map();
      for (const o of due) {
        if (!quotes.has(o.symbol)) quotes.set(o.symbol, await this.safeQuote(o.symbol));
        const q = quotes.get(o.symbol);
        if (!q || !this.isFresh(q, now)) continue;
        if (o.status === 'AMO REQ RECEIVED') {
          o.status = o.type === 'SL' || o.type === 'SL-M' ? 'TRIGGER PENDING' : 'OPEN';
          o.message = '';
          changed = true;
        }
        if (this.tryFill(o, q)) changed = true;
        else if (o.validity === 'IOC') { this.close(o, 'CANCELLED', 'IOC order could not be filled at the open.'); changed = true; }
      }
      // Keep last prices current for positions (used if the server sleeps through square-off).
      for (const p of Object.values(s.positions)) {
        const q = quotes.get(p.symbol);
        if (q && this.isFresh(q, now)) p.lastPrice = q.price;
      }
    }
    return changed;
  }

  async safeQuote(symbol) {
    try { return await this.quote(symbol); } catch { return null; }
  }

  squareOff(p, price, message) {
    const o = {
      symbol: p.symbol, exchange: p.exchange, tradingsymbol: p.tradingsymbol,
      side: p.net > 0 ? 'SELL' : 'BUY', product: 'MIS', type: 'MARKET', validity: 'DAY',
      qty: Math.abs(p.net), price: null, trigger: null, tag: 'square-off', blocked: 0,
      sessionKey: p.dayKey || this.state.dayKey, amo: false,
    };
    this.addOrder(o);
    this.execute(o, r2(price));
    o.message = message;
  }

  rollover(today) {
    const s = this.state;
    for (const p of Object.values(s.positions)) {
      if (p.product === 'MIS' && p.net !== 0) this.squareOff(p, p.lastPrice || p.avg, 'Auto square-off (intraday position carried past the close)');
    }
    for (const p of Object.values(s.positions)) {
      if (p.product !== 'CNC' || p.net <= 0) continue;
      const h = s.holdings[p.symbol] || (s.holdings[p.symbol] = { symbol: p.symbol, exchange: p.exchange, tradingsymbol: p.tradingsymbol, qty: 0, avg: 0, realized: 0, since: s.dayKey });
      h.avg = (h.qty * h.avg + p.net * p.avg) / (h.qty + p.net);
      h.qty += p.net;
    }
    s.positions = {};
    s.dayKey = today;
  }

  // -------------------------------------------------------------------------
  // Read model (with live prices)
  // -------------------------------------------------------------------------
  account() {
    return this.exclusive(async () => {
      await this.load();
      if (await this.housekeep()) await this.save();
      const s = this.state;
      const syms = [...new Set([...Object.values(s.positions).map((p) => p.symbol), ...Object.keys(s.holdings)])];
      const quotes = new Map(await Promise.all(syms.map(async (sym) => [sym, await this.safeQuote(sym)])));

      const positions = Object.values(s.positions).map((p) => {
        const q = quotes.get(p.symbol);
        const ltp = q?.price ?? p.lastPrice;
        const unrealized = p.net * (ltp - p.avg);
        return {
          symbol: p.symbol, exchange: p.exchange, tradingsymbol: p.tradingsymbol, product: p.product,
          net: p.net, avg: r2(p.avg), ltp,
          buyQty: p.buyQty, sellQty: p.sellQty,
          buyAvg: p.buyQty ? r2(p.buyValue / p.buyQty) : null,
          sellAvg: p.sellQty ? r2(p.sellValue / p.sellQty) : null,
          realized: r2(p.realized), unrealized: r2(unrealized), pnl: r2(p.realized + unrealized), charges: p.charges,
        };
      });
      const holdings = Object.values(s.holdings).map((h) => {
        const q = quotes.get(h.symbol);
        const ltp = q?.price ?? h.avg;
        const prev = q?.prevClose ?? ltp;
        return {
          symbol: h.symbol, exchange: h.exchange, tradingsymbol: h.tradingsymbol,
          qty: h.qty, avg: r2(h.avg), ltp, prevClose: prev,
          invested: r2(h.qty * h.avg), value: r2(h.qty * ltp),
          pnl: r2(h.qty * (ltp - h.avg)), pnlPct: h.avg ? (ltp / h.avg - 1) * 100 : 0,
          dayChange: r2(h.qty * (ltp - prev)), dayChangePct: prev ? (ltp / prev - 1) * 100 : 0,
          priced: !!q,
        };
      });
      const marginUsed = this.marginUsed();
      const blocked = this.blockedByOrders();
      const holdingsValue = holdings.reduce((t, h) => t + h.value, 0);
      // MIS P&L is already in cash when realised; add the open part. CNC positions are valued at market.
      const openValue = positions.reduce((t, p) => t + (p.product === 'CNC' ? p.net * p.ltp : p.unrealized), 0);
      const accountValue = s.cash + holdingsValue + openValue;
      return {
        broker: 'paper',
        funds: {
          available: r2(s.cash - marginUsed - blocked),
          cash: r2(s.cash),
          marginUsed: r2(marginUsed),
          blocked: r2(blocked),
          capital: s.capital,
          accountValue: r2(accountValue),
          totalPnl: r2(accountValue - s.capital),
          chargesPaid: s.chargesPaid,
        },
        positions,
        holdings,
        orders: s.orders.slice(0, 200).map((o) => ({ ...o, cancellable: PENDING.has(o.status) })),
        since: s.createdAt,
      };
    });
  }
}
