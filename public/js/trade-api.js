// Client for the trading API (/api/trade/*, /api/broker/*), alerts (/api/alerts/*), app updates (/api/update) and live quotes.

const PIN_KEY = 'ti-pin';
const BROKER_KEY = 'ti-broker';

export class TradeError extends Error {
  constructor(message, status, code) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

async function call(method, url, body) {
  const headers = {};
  const pin = localStorage.getItem(PIN_KEY);
  if (pin) headers['X-App-Pin'] = pin;
  if (body) headers['Content-Type'] = 'application/json';
  let res;
  try {
    res = await fetch(url, { method, headers, body: body ? JSON.stringify(body) : undefined, cache: 'no-store' });
  } catch {
    throw new TradeError('You appear to be offline: the trading server could not be reached.', 0, 'OFFLINE');
  }
  let json = null;
  try { json = await res.json(); } catch { /* empty body */ }
  if (!res.ok) throw new TradeError(json?.error || `Server returned HTTP ${res.status}`, res.status, json?.code);
  return json;
}

export const getConfig = () => call('GET', '/api/trade/config');
export const getAccount = (broker) => call('GET', `/api/trade/account?broker=${encodeURIComponent(broker)}`);
export const placeOrder = (broker, order) => call('POST', '/api/trade/orders', { broker, ...order });
export const cancelOrder = (broker, id) => call('DELETE', `/api/trade/orders/${encodeURIComponent(id)}?broker=${encodeURIComponent(broker)}`);
export const resetPaper = (capital) => call('POST', '/api/trade/paper/reset', { capital });
export const kiteLoginUrl = () => call('POST', '/api/broker/kite/login', {});
export const kiteLogout = () => call('POST', '/api/broker/kite/logout', {});

// Alerts
export const getAlerts = (since = null) => call('GET', `/api/alerts${since !== null ? `?since=${since}` : ''}`);
export const createAlert = (alert) => call('POST', '/api/alerts', alert);
export const createAlerts = (alerts) => call('POST', '/api/alerts', { alerts });
export const updateAlert = (id, patch) => call('POST', `/api/alerts/${encodeURIComponent(id)}`, patch);
export const deleteAlert = (id) => call('DELETE', `/api/alerts/${encodeURIComponent(id)}`);
export const testAlert = () => call('POST', '/api/alerts/test', {});
export const pushSubscribe = (subscription, label) => call('POST', '/api/alerts/push/subscribe', { subscription, label });
export const pushUnsubscribe = (endpoint) => call('POST', '/api/alerts/push/unsubscribe', { endpoint });

// App updates
export const getUpdate = () => call('GET', '/api/update');
export const checkUpdate = () => call('POST', '/api/update/check', {});
export const installUpdate = () => call('POST', '/api/update/install', {});

export async function getQuotes(symbols) {
  if (!symbols.length) return [];
  const res = await fetch(`/api/quote?symbols=${symbols.map(encodeURIComponent).join(',')}`, { cache: 'no-store' });
  if (!res.ok) throw new Error(`Quotes unavailable (HTTP ${res.status})`);
  return res.json();
}

export const getBroker = () => (localStorage.getItem(BROKER_KEY) === 'kite' ? 'kite' : 'paper');
export const setBroker = (b) => localStorage.setItem(BROKER_KEY, b === 'kite' ? 'kite' : 'paper');
export const setPin = (pin) => (pin ? localStorage.setItem(PIN_KEY, pin) : localStorage.removeItem(PIN_KEY));
