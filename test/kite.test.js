// The live adapter is checked against a fake Kite server: exact URLs, headers,
// form fields and response mapping. (No real orders are ever sent by the tests.)
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { KiteBroker } from '../server/trading/kite.js';
import { validateOrder } from '../server/trading/paper.js';

function fakeKite(routes) {
  const calls = [];
  const fetchImpl = async (url, init = {}) => {
    const u = new URL(url);
    const call = { method: init.method || 'GET', path: u.pathname, query: u.search, headers: init.headers || {}, form: Object.fromEntries(new URLSearchParams(init.body || '')) };
    calls.push(call);
    const key = `${call.method} ${call.path}`;
    const [status, body] = routes[key] ? routes[key](call) : [404, { status: 'error', message: `no route ${key}` }];
    return { ok: status < 400, status, json: async () => body };
  };
  return { calls, fetchImpl };
}

async function loggedIn(routes) {
  const k = fakeKite({
    'POST /session/token': () => [200, { status: 'success', data: { access_token: 'tok123', user_id: 'AB1234', user_name: 'Test User' } }],
    ...routes,
  });
  const kite = new KiteBroker({ apiKey: 'key1', apiSecret: 'sec1', fetchImpl: k.fetchImpl });
  const url = new URL(kite.loginUrl());
  const state = new URLSearchParams(url.searchParams.get('redirect_params')).get('state');
  await kite.completeLogin('reqtoken01', state);
  return { kite, ...k };
}

test('login: checksum = sha256(api_key + request_token + api_secret), state nonce is single-use', async () => {
  const { kite, calls } = await loggedIn({});
  const c = calls[0];
  assert.equal(c.path, '/session/token');
  assert.equal(c.headers['X-Kite-Version'], '3');
  assert.equal(c.form.checksum, crypto.createHash('sha256').update('key1reqtoken01sec1').digest('hex'));
  assert.equal(kite.status().user.name, 'Test User');
  await assert.rejects(kite.completeLogin('reqtoken01', 'not-a-nonce'), /expired|not started/);
});

test('placing an order sends the documented form fields with the auth header', async () => {
  const { kite, calls } = await loggedIn({
    'POST /orders/regular': () => [200, { status: 'success', data: { order_id: '250101000000001' } }],
    'POST /orders/amo': () => [200, { status: 'success', data: { order_id: '250101000000002' } }],
  });
  const o = validateOrder({ symbol: 'RELIANCE.BO', side: 'BUY', qty: 5, product: 'CNC', type: 'LIMIT', price: 1300.05 });
  const res = await kite.placeOrder(o);
  const c = calls.at(-1);
  assert.match(c.path, /^\/orders\/(regular|amo)$/);
  assert.equal(c.headers.Authorization, 'token key1:tok123');
  assert.equal(c.headers['Content-Type'], 'application/x-www-form-urlencoded');
  assert.deepEqual(
    { ...c.form, tag: undefined },
    { tradingsymbol: 'RELIANCE', exchange: 'BSE', transaction_type: 'BUY', order_type: 'LIMIT', quantity: '5', product: 'CNC', price: '1300.05', validity: 'DAY', tag: undefined },
  );
  assert.ok(!('trigger_price' in c.form), 'no trigger for a plain limit order');
  assert.ok(res.id.startsWith('2501'));
});

test('an expired token logs out and asks to reconnect', async () => {
  const { kite } = await loggedIn({
    'GET /user/margins/equity': () => [403, { status: 'error', error_type: 'TokenException', message: 'Incorrect `api_key` or `access_token`.' }],
    'GET /orders': () => [200, { status: 'success', data: [] }],
    'GET /portfolio/positions': () => [200, { status: 'success', data: { net: [], day: [] } }],
    'GET /portfolio/holdings': () => [200, { status: 'success', data: [] }],
  });
  await assert.rejects(kite.account(), (err) => err.status === 401 && err.code === 'KITE_LOGIN');
  assert.equal(kite.connected, false);
});

test('account data is mapped to Yahoo symbols and the shared shape', async () => {
  const { kite } = await loggedIn({
    'GET /user/margins/equity': () => [200, { status: 'success', data: { net: 50000, available: { opening_balance: 60000 }, utilised: { debits: 10000 } } }],
    'GET /orders': () => [200, { status: 'success', data: [
      { order_id: '1', variety: 'regular', exchange: 'NSE', tradingsymbol: 'INFY', transaction_type: 'BUY', order_type: 'MARKET', product: 'MIS', quantity: 10, filled_quantity: 10, price: 0, trigger_price: 0, average_price: 1500, status: 'COMPLETE', order_timestamp: '2026-12-08 10:15:00', validity: 'DAY' },
      { order_id: '2', variety: 'regular', exchange: 'NFO', tradingsymbol: 'NIFTY26DECFUT', transaction_type: 'BUY', order_type: 'MARKET', product: 'NRML', quantity: 75, status: 'OPEN' },
    ] }],
    'GET /portfolio/positions': () => [200, { status: 'success', data: { net: [{ exchange: 'NSE', tradingsymbol: 'INFY', product: 'MIS', quantity: 10, average_price: 1500, last_price: 1510, pnl: 100, realised: 0, unrealised: 100, buy_quantity: 10, sell_quantity: 0, buy_price: 1500 }], day: [] } }],
    'GET /portfolio/holdings': () => [200, { status: 'success', data: [{ exchange: 'BSE', tradingsymbol: 'TCS', quantity: 3, t1_quantity: 1, average_price: 3000, last_price: 3100, close_price: 3050, pnl: 400, day_change: 50, day_change_percentage: 1.64 }] }],
  });
  const a = await kite.account();
  assert.equal(a.funds.available, 50000);
  assert.equal(a.orders.length, 1, 'F&O orders are left out');
  assert.equal(a.orders[0].symbol, 'INFY.NS');
  assert.equal(a.orders[0].placedAt, Date.parse('2026-12-08T10:15:00+05:30'));
  assert.equal(a.positions[0].pnl, 100);
  assert.equal(a.holdings[0].symbol, 'TCS.BO');
  assert.equal(a.holdings[0].qty, 4);
  assert.equal(a.holdings[0].dayChange, 200);
});
