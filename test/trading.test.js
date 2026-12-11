import test from 'node:test';
import assert from 'node:assert/strict';
import { marketPhase, sessionDateFor, parseIndian, twinSymbol, looksLikeHoliday } from '../public/js/shared/india.js';
import { estimateCharges } from '../public/js/shared/charges.js';
import { PaperBroker, MIS_MARGIN } from '../server/trading/paper.js';
import { spliceHistory } from '../server/market.js';

const ist = (s) => Date.parse(`${s}+05:30`);
const near = (a, b, eps = 0.02) => assert.ok(Math.abs(a - b) <= eps, `${a} ≈ ${b}`);

// A controllable market: clock + last traded prices.
function market(start) {
  const m = { t: ist(start), prices: { 'RELIANCE.NS': 1000, 'TCS.BO': 3000, 'INFY.NS': 1500 } };
  m.now = () => m.t;
  m.quote = async (symbol) => {
    if (!(symbol in m.prices)) throw new Error('unknown');
    return { price: m.prices[symbol], time: m.t - 5000, prevClose: m.prices[symbol] };
  };
  m.at = (s) => { m.t = ist(s); };
  return m;
}
const broker = (m, capital = 100_000) => {
  const b = new PaperBroker({ quote: m.quote, now: m.now });
  b.state = b.freshState(capital);
  return b;
};

test('market phase follows the NSE/BSE session in IST', () => {
  assert.equal(marketPhase(ist('2026-12-08T10:00:00')).phase, 'open'); // Tuesday
  assert.equal(marketPhase(ist('2026-12-08T09:05:00')).phase, 'pre-open');
  assert.equal(marketPhase(ist('2026-12-08T15:30:00')).phase, 'closed');
  assert.equal(marketPhase(ist('2026-12-08T15:25:00')).afterMisCutoff, true);
  const sat = marketPhase(ist('2026-12-12T11:00:00'));
  assert.equal(sat.phase, 'closed');
  assert.equal(sat.label, 'Closed · weekend');
  assert.equal(sat.nextOpenLabel, 'Opens Mon 09:15');
  assert.equal(marketPhase(ist('2026-12-08T10:00:00'), ['2026-12-08']).label, 'Closed · holiday');
  // Friday after the close -> Monday's session.
  assert.equal(sessionDateFor(ist('2026-12-11T16:00:00')), '2026-12-14');
  assert.equal(sessionDateFor(ist('2026-12-11T08:00:00')), '2026-12-11');
});

test('a stale index price well after the open means a holiday', () => {
  assert.equal(looksLikeHoliday(ist('2026-12-08T11:00:00'), ist('2026-12-07T15:29:00')), true);
  assert.equal(looksLikeHoliday(ist('2026-12-08T11:00:00'), ist('2026-12-08T10:59:00')), false);
  assert.equal(looksLikeHoliday(ist('2026-12-08T09:20:00'), ist('2026-12-07T15:29:00')), false);
});

test('symbol helpers map Yahoo listings to exchanges', () => {
  assert.deepEqual(parseIndian('RELIANCE.NS'), { exchange: 'NSE', tradingsymbol: 'RELIANCE' });
  assert.deepEqual(parseIndian('m&m.bo'), { exchange: 'BSE', tradingsymbol: 'M&M' });
  assert.equal(parseIndian('AAPL'), null);
  assert.equal(twinSymbol('TCS.NS'), 'TCS.BO');
  assert.equal(twinSymbol('TCS.BO'), 'TCS.NS');
});

test('charges: delivery and intraday estimates', () => {
  const d = estimateCharges({ exchange: 'NSE', product: 'CNC', side: 'BUY', qty: 100, price: 1000 });
  assert.equal(d.brokerage, 0);
  near(d.stt, 100);
  near(d.stamp, 15);
  near(d.exchangeTxn, 2.97);
  near(d.total, 118.62, 0.05);
  const i = estimateCharges({ exchange: 'NSE', product: 'MIS', side: 'SELL', qty: 100, price: 1000 });
  near(i.brokerage, 20); // capped at ₹20
  near(i.stt, 25);
  assert.equal(i.stamp, 0);
  near(i.total, 52.22, 0.05);
  const bse = estimateCharges({ exchange: 'BSE', product: 'CNC', side: 'SELL', qty: 100, price: 1000 });
  near(bse.exchangeTxn, 3.75);
  assert.ok(bse.dp > 0, 'delivery sell pays DP charge');
});

test('market buy fills at the last price and debits value + charges', async () => {
  const m = market('2026-12-08T10:00:00');
  const b = broker(m);
  const o = await b.placeOrder({ symbol: 'RELIANCE.NS', side: 'BUY', qty: 10, product: 'CNC', type: 'MARKET' });
  assert.equal(o.status, 'COMPLETE');
  assert.equal(o.avgPrice, 1000);
  near(b.state.cash, 100_000 - 10_000 - o.charges);
  const a = await b.account();
  assert.equal(a.positions[0].net, 10);
  near(a.funds.accountValue, 100_000 - o.charges);
});

test('delivery cannot short; selling more than you hold is rejected', async () => {
  const m = market('2026-12-08T10:00:00');
  const b = broker(m);
  const r = await b.placeOrder({ symbol: 'RELIANCE.NS', side: 'SELL', qty: 1, product: 'CNC', type: 'MARKET' });
  assert.equal(r.status, 'REJECTED');
  assert.match(r.message, /Short selling/);
});

test('insufficient funds are rejected and nothing changes', async () => {
  const m = market('2026-12-08T10:00:00');
  const b = broker(m, 50_000);
  const r = await b.placeOrder({ symbol: 'RELIANCE.NS', side: 'BUY', qty: 100, product: 'CNC', type: 'MARKET' });
  assert.equal(r.status, 'REJECTED');
  assert.match(r.message, /Insufficient funds/);
  assert.equal(b.state.cash, 50_000);
});

test('intraday short uses 20% margin and is squared off at 15:20', async () => {
  const m = market('2026-12-08T10:00:00');
  const b = broker(m);
  const o = await b.placeOrder({ symbol: 'INFY.NS', side: 'SELL', qty: 100, product: 'MIS', type: 'MARKET' });
  assert.equal(o.status, 'COMPLETE');
  near(b.marginUsed(), 100 * 1500 * MIS_MARGIN);
  m.prices['INFY.NS'] = 1480;
  m.at('2026-12-08T15:21:00');
  await b.tick();
  const pos = b.state.positions['INFY.NS|MIS'];
  assert.equal(pos.net, 0);
  near(pos.realized, 2000); // sold 1500, bought back 1480
  const sq = b.state.orders[0];
  assert.equal(sq.tag, 'square-off');
  assert.equal(sq.side, 'BUY');
  assert.equal(b.marginUsed(), 0);
});

test('new intraday orders are blocked after 15:20', async () => {
  const m = market('2026-12-08T15:22:00');
  const b = broker(m);
  const r = await b.placeOrder({ symbol: 'INFY.NS', side: 'BUY', qty: 1, product: 'MIS', type: 'MARKET' });
  assert.equal(r.status, 'REJECTED');
});

test('limit buy waits, blocks funds, then fills when the price comes down', async () => {
  const m = market('2026-12-08T10:00:00');
  const b = broker(m);
  const o = await b.placeOrder({ symbol: 'RELIANCE.NS', side: 'BUY', qty: 10, product: 'CNC', type: 'LIMIT', price: 980 });
  assert.equal(o.status, 'OPEN');
  assert.ok(b.blockedByOrders() >= 9800);
  m.prices['RELIANCE.NS'] = 975;
  m.at('2026-12-08T11:00:00');
  await b.tick();
  assert.equal(o.status, 'COMPLETE');
  assert.equal(o.avgPrice, 975);
  assert.equal(b.blockedByOrders(), 0);
});

test('SL-M sell triggers below the trigger and exits the position', async () => {
  const m = market('2026-12-08T10:00:00');
  const b = broker(m);
  await b.placeOrder({ symbol: 'RELIANCE.NS', side: 'BUY', qty: 10, product: 'MIS', type: 'MARKET' });
  const sl = await b.placeOrder({ symbol: 'RELIANCE.NS', side: 'SELL', qty: 10, product: 'MIS', type: 'SL-M', trigger: 990 });
  assert.equal(sl.status, 'TRIGGER PENDING');
  m.prices['RELIANCE.NS'] = 995;
  m.at('2026-12-08T10:30:00');
  await b.tick();
  assert.equal(sl.status, 'TRIGGER PENDING');
  m.prices['RELIANCE.NS'] = 988;
  m.at('2026-12-08T10:45:00');
  await b.tick();
  assert.equal(sl.status, 'COMPLETE');
  assert.equal(b.state.positions['RELIANCE.NS|MIS'].net, 0);
  near(b.state.positions['RELIANCE.NS|MIS'].realized, -120);
});

test('order placed after the close is an AMO and fills at the next open', async () => {
  const m = market('2026-12-08T18:00:00');
  const b = broker(m);
  const o = await b.placeOrder({ symbol: 'TCS.BO', side: 'BUY', qty: 5, product: 'CNC', type: 'MARKET' });
  assert.equal(o.status, 'AMO REQ RECEIVED');
  assert.equal(o.sessionKey, '2026-12-09');
  m.at('2026-12-09T09:00:00');
  await b.tick(); // pre-open: still waiting
  assert.equal(o.status, 'AMO REQ RECEIVED');
  m.prices['TCS.BO'] = 3010;
  m.at('2026-12-09T09:16:00');
  await b.tick();
  assert.equal(o.status, 'COMPLETE');
  assert.equal(o.avgPrice, 3010);
  assert.equal(o.exchange, 'BSE');
});

test('unfilled DAY orders expire at the close; delivery buys become holdings next day', async () => {
  const m = market('2026-12-08T10:00:00');
  const b = broker(m);
  await b.placeOrder({ symbol: 'RELIANCE.NS', side: 'BUY', qty: 10, product: 'CNC', type: 'MARKET' });
  const lim = await b.placeOrder({ symbol: 'RELIANCE.NS', side: 'BUY', qty: 10, product: 'CNC', type: 'LIMIT', price: 900 });
  m.at('2026-12-08T15:31:00');
  await b.tick();
  assert.equal(lim.status, 'CANCELLED');
  m.at('2026-12-09T08:00:00');
  await b.tick();
  assert.deepEqual(Object.keys(b.state.positions), []);
  assert.equal(b.state.holdings['RELIANCE.NS'].qty, 10);
  assert.equal(b.state.holdings['RELIANCE.NS'].avg, 1000);
  // Sell part of the holding the next day.
  m.prices['RELIANCE.NS'] = 1100;
  m.at('2026-12-09T10:00:00');
  const s = await b.placeOrder({ symbol: 'RELIANCE.NS', side: 'SELL', qty: 4, product: 'CNC', type: 'MARKET' });
  assert.equal(s.status, 'COMPLETE');
  near(s.realized, 400);
  assert.equal(b.state.holdings['RELIANCE.NS'].qty, 6);
});

test('IOC limit that cannot fill is cancelled immediately', async () => {
  const m = market('2026-12-08T10:00:00');
  const b = broker(m);
  const o = await b.placeOrder({ symbol: 'RELIANCE.NS', side: 'BUY', qty: 1, product: 'CNC', type: 'LIMIT', price: 950, validity: 'IOC' });
  assert.equal(o.status, 'CANCELLED');
  assert.equal(b.blockedByOrders(), 0);
});

test('limit price far from the market is rejected', async () => {
  const m = market('2026-12-08T10:00:00');
  const b = broker(m);
  const o = await b.placeOrder({ symbol: 'RELIANCE.NS', side: 'BUY', qty: 1, product: 'CNC', type: 'LIMIT', price: 500 });
  assert.equal(o.status, 'REJECTED');
});

test('non-Indian symbols and bad input are refused with a clear error', async () => {
  const m = market('2026-12-08T10:00:00');
  const b = broker(m);
  await assert.rejects(b.placeOrder({ symbol: 'AAPL', side: 'BUY', qty: 1 }), /NSE/);
  await assert.rejects(b.placeOrder({ symbol: 'TCS.NS', side: 'BUY', qty: 1.5 }), /whole number/);
  await assert.rejects(b.placeOrder({ symbol: 'TCS.NS', side: 'BUY', qty: 1, type: 'SL', price: 90, trigger: 100 }), /at or above/);
});

test('concurrent orders cannot spend the same cash twice', async () => {
  const m = market('2026-12-08T10:00:00');
  const b = broker(m, 15_000);
  const [x, y] = await Promise.all([
    b.placeOrder({ symbol: 'RELIANCE.NS', side: 'BUY', qty: 10, product: 'CNC', type: 'MARKET' }),
    b.placeOrder({ symbol: 'RELIANCE.NS', side: 'BUY', qty: 10, product: 'CNC', type: 'MARKET' }),
  ]);
  assert.deepEqual([x.status, y.status].sort(), ['COMPLETE', 'REJECTED']);
  assert.ok(b.state.cash >= 0);
});

test('BSE history is backfilled from NSE with volumes rescaled', () => {
  const day = 86400;
  const nse = { bars: Array.from({ length: 10 }, (_, i) => ({ time: i * day, open: 100, high: 101, low: 99, close: 100, volume: 1000 })) };
  const bse = { symbol: 'X.BO', bars: Array.from({ length: 3 }, (_, k) => ({ time: (7 + k) * day, open: 100, high: 101, low: 99, close: 100.05, volume: 100 })) };
  const out = spliceHistory(bse, nse);
  assert.equal(out.bars.length, 10);
  assert.equal(out.backfill.bars, 7);
  assert.equal(out.bars[0].volume, 100); // NSE 1000 scaled to BSE's 10%
  assert.equal(out.bars[0].close, 100); // prices within 2%: not rescaled
});
