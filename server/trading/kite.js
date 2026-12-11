// Live trading through Zerodha Kite Connect (v3 REST API).
//
// Opt-in: set KITE_API_KEY and KITE_API_SECRET (from developers.kite.trade) and add
//   http://127.0.0.1:3000/api/broker/kite/callback   (or your deployed URL)
// as the app's redirect URL. The access token lives only in this process's memory
// and Kite expires it every morning, so you log in once per trading day.
//
// Orders, funds, positions and holdings come from Kite. Prices for charts and the
// order ticket still come from the public quote feed.

import crypto from 'node:crypto';
import { marketPhase, yahooSymbol } from '../../public/js/shared/india.js';
import { OrderError } from './paper.js';

const API = 'https://api.kite.trade';
const LOGIN = 'https://kite.zerodha.com/connect/login';
const FINAL = new Set(['COMPLETE', 'REJECTED', 'CANCELLED']);

// Kite timestamps are IST wall-clock "YYYY-MM-DD HH:MM:SS".
const istMs = (s) => (s ? Date.parse(`${String(s).replace(' ', 'T')}+05:30`) : null);

export class KiteBroker {
  constructor({ apiKey, apiSecret, fetchImpl = fetch }) {
    this.apiKey = apiKey || '';
    this.apiSecret = apiSecret || '';
    this.fetch = fetchImpl;
    this.session = null; // { accessToken, userId, userName, loginTime }
    this.states = new Map(); // login nonce -> expiry
  }

  get configured() { return Boolean(this.apiKey && this.apiSecret); }
  get connected() { return Boolean(this.session); }

  status() {
    return {
      broker: 'kite',
      label: 'Zerodha Kite',
      configured: this.configured,
      connected: this.connected,
      user: this.session ? { id: this.session.userId, name: this.session.userName } : null,
    };
  }

  /** Login URL with a one-time nonce echoed back to the callback (blocks login CSRF). */
  loginUrl() {
    if (!this.configured) throw new OrderError('Kite is not configured: set KITE_API_KEY and KITE_API_SECRET and restart the server.');
    const nonce = crypto.randomBytes(16).toString('hex');
    const now = Date.now();
    for (const [k, exp] of this.states) if (exp < now) this.states.delete(k);
    this.states.set(nonce, now + 10 * 60_000);
    const redirectParams = new URLSearchParams({ state: nonce }).toString();
    return `${LOGIN}?v=3&api_key=${encodeURIComponent(this.apiKey)}&redirect_params=${encodeURIComponent(redirectParams)}`;
  }

  async completeLogin(requestToken, state) {
    const exp = this.states.get(state);
    this.states.delete(state);
    if (!exp || exp < Date.now()) throw new OrderError('Login link expired or was not started from this app. Try connecting again.');
    if (!/^[A-Za-z0-9]{8,64}$/.test(requestToken || '')) throw new OrderError('Kite did not return a valid request token.');
    const checksum = crypto.createHash('sha256').update(this.apiKey + requestToken + this.apiSecret).digest('hex');
    const data = await this.call('POST', '/session/token', { api_key: this.apiKey, request_token: requestToken, checksum }, false);
    this.session = { accessToken: data.access_token, userId: data.user_id, userName: data.user_name || data.user_shortname || data.user_id, loginTime: Date.now() };
    return this.status();
  }

  async logout() {
    if (!this.session) return;
    const token = this.session.accessToken;
    this.session = null;
    try {
      await this.call('DELETE', `/session/token?api_key=${encodeURIComponent(this.apiKey)}&access_token=${encodeURIComponent(token)}`, null, false);
    } catch { /* token already invalid */ }
  }

  async call(method, path, form, auth = true) {
    if (auth && !this.session) throw Object.assign(new Error('Not logged in to Kite. Connect your Zerodha account first.'), { status: 401, code: 'KITE_LOGIN' });
    const headers = { 'X-Kite-Version': '3' };
    if (auth) headers.Authorization = `token ${this.apiKey}:${this.session.accessToken}`;
    let body;
    if (form) {
      headers['Content-Type'] = 'application/x-www-form-urlencoded';
      body = new URLSearchParams(Object.entries(form).filter(([, v]) => v !== null && v !== undefined && v !== '').map(([k, v]) => [k, String(v)])).toString();
    }
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), 15_000);
    let res;
    let json;
    try {
      res = await this.fetch(API + path, { method, headers, body, signal: ctrl.signal });
      json = await res.json().catch(() => null);
    } catch (err) {
      throw Object.assign(new Error(err.name === 'AbortError' ? 'Kite did not respond in time.' : `Could not reach Kite: ${err.message}`), { status: 502 });
    } finally {
      clearTimeout(t);
    }
    if (!res.ok || json?.status !== 'success') {
      if (json?.error_type === 'TokenException') {
        this.session = null;
        throw Object.assign(new Error('Your Kite session has expired. Connect again to continue.'), { status: 401, code: 'KITE_LOGIN' });
      }
      const status = res.status >= 400 && res.status < 500 ? 400 : 502;
      throw Object.assign(new Error(json?.message || `Kite returned HTTP ${res.status}`), { status });
    }
    return json.data;
  }

  async account() {
    const [margins, orders, positions, holdings] = await Promise.all([
      this.call('GET', '/user/margins/equity'),
      this.call('GET', '/orders'),
      this.call('GET', '/portfolio/positions'),
      this.call('GET', '/portfolio/holdings'),
    ]);
    const eq = (x) => x.exchange === 'NSE' || x.exchange === 'BSE';
    const pos = (positions?.net || []).filter(eq).map((p) => ({
      symbol: yahooSymbol(p.exchange, p.tradingsymbol),
      exchange: p.exchange,
      tradingsymbol: p.tradingsymbol,
      product: p.product,
      net: p.quantity,
      avg: p.average_price,
      ltp: p.last_price,
      buyQty: p.buy_quantity,
      sellQty: p.sell_quantity,
      buyAvg: p.buy_quantity ? p.buy_price : null,
      sellAvg: p.sell_quantity ? p.sell_price : null,
      realized: p.realised,
      unrealized: p.unrealised,
      pnl: p.pnl,
    }));
    const hold = (holdings || []).filter(eq).map((h) => {
      const qty = (h.quantity || 0) + (h.t1_quantity || 0);
      const prev = h.close_price || h.last_price;
      return {
        symbol: yahooSymbol(h.exchange, h.tradingsymbol),
        exchange: h.exchange,
        tradingsymbol: h.tradingsymbol,
        qty,
        t1Qty: h.t1_quantity || 0,
        avg: h.average_price,
        ltp: h.last_price,
        prevClose: prev,
        invested: qty * h.average_price,
        value: qty * h.last_price,
        pnl: h.pnl,
        pnlPct: h.average_price ? (h.last_price / h.average_price - 1) * 100 : 0,
        dayChange: (h.day_change || 0) * qty,
        dayChangePct: h.day_change_percentage || 0,
        priced: true,
      };
    });
    const ord = (orders || []).filter(eq).reverse().map((o) => ({
      id: o.order_id,
      variety: o.variety,
      symbol: yahooSymbol(o.exchange, o.tradingsymbol),
      exchange: o.exchange,
      tradingsymbol: o.tradingsymbol,
      side: o.transaction_type,
      product: o.product,
      type: o.order_type,
      validity: o.validity,
      qty: o.quantity,
      filledQty: o.filled_quantity,
      price: o.price || null,
      trigger: o.trigger_price || null,
      avgPrice: o.average_price || null,
      status: o.status,
      message: o.status_message || '',
      placedAt: istMs(o.order_timestamp),
      cancellable: !FINAL.has(o.status),
      tag: o.tag || '',
    }));
    return {
      broker: 'kite',
      user: this.status().user,
      funds: {
        available: margins?.net ?? null,
        cash: margins?.available?.opening_balance ?? null,
        marginUsed: margins?.utilised?.debits ?? null,
        blocked: 0,
        accountValue: null,
        totalPnl: null,
      },
      positions: pos,
      holdings: hold,
      orders: ord,
    };
  }

  async placeOrder(o) {
    // Regular orders are accepted during market hours; at other times Kite takes AMOs.
    const variety = marketPhase(Date.now()).isOpen ? 'regular' : 'amo';
    const data = await this.call('POST', `/orders/${variety}`, {
      tradingsymbol: o.tradingsymbol,
      exchange: o.exchange,
      transaction_type: o.side,
      order_type: o.type,
      quantity: o.qty,
      product: o.product,
      price: o.type === 'LIMIT' || o.type === 'SL' ? o.price : null,
      trigger_price: o.type === 'SL' || o.type === 'SL-M' ? o.trigger : null,
      validity: o.validity,
      tag: 'tradinginsight',
    });
    return { id: data.order_id, status: variety === 'amo' ? 'AMO REQ RECEIVED' : 'PUT ORDER REQ RECEIVED', message: variety === 'amo' ? 'Placed as an after-market order (AMO).' : '', ...o };
  }

  async cancelOrder(id) {
    if (!/^[0-9A-Za-z]{4,40}$/.test(id)) throw new OrderError('Invalid order id.');
    const orders = await this.call('GET', '/orders');
    const o = (orders || []).find((x) => x.order_id === id);
    if (!o) throw Object.assign(new Error('Order not found'), { status: 404 });
    await this.call('DELETE', `/orders/${o.variety}/${encodeURIComponent(id)}`);
    return { id, status: 'CANCEL PENDING' };
  }
}
