import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { AlertEngine, validateAlert, describe } from '../server/alerts/engine.js';
import { encryptPayload, vapidAuthorization, generateVapidKeys, isPushEndpoint, fromB64u, b64u } from '../server/alerts/webpush.js';

const ist = (s) => Date.parse(`${s}+05:30`);

// Controllable clock, prices and signals.
function world(start) {
  const w = { t: ist(start), px: { 'RELIANCE.NS': 1000, 'BTC-USD': 60000 }, prev: { 'RELIANCE.NS': 1000, 'BTC-USD': 60000 }, labels: ['Hold'], delivered: [] };
  w.now = () => w.t;
  w.at = (s) => { w.t = ist(s); };
  w.quote = async (s) => ({
    symbol: s, price: w.px[s], prevClose: w.prev[s], changePct: (w.px[s] / w.prev[s] - 1) * 100,
    currency: s.endsWith('.NS') ? 'INR' : 'USD', name: s, time: w.t - 5000,
  });
  w.chart = async () => ({ bars: [], currency: 'INR' });
  w.analyze = () => ({ signal: { label: w.labels[0], score: 10 }, last: { close: 1000 } });
  w.engine = new AlertEngine({ quote: w.quote, chart: w.chart, analyze: w.analyze, now: w.now, notify: async (ev) => { w.delivered.push(ev); return { summary: { devices: 1 } }; } });
  return w;
}

test('validation and plain-language descriptions', () => {
  assert.throws(() => validateAlert({ symbol: 'RELIANCE.NS', type: 'price', op: 'above' }), /price level/);
  assert.throws(() => validateAlert({ symbol: 'bad symbol!', type: 'price', op: 'above', level: 1 }), /valid symbol/);
  assert.throws(() => validateAlert({ symbol: 'TCS.NS', type: 'change', pct: 0.1 }), /0.5%/);
  const a = validateAlert({ symbol: 'tcs.ns', type: 'price', op: 'below', level: '2500.5', note: 'buy zone\n' });
  assert.equal(a.symbol, 'TCS.NS');
  assert.equal(a.note, 'buy zone');
  assert.equal(describe({ ...a, currency: 'INR' }), 'Price falls below ₹2,500.50');
  assert.equal(describe(validateAlert({ symbol: 'X', type: 'signal', tf: '1h', when: 'buy' })), 'Hourly signal turns Buy');
});

test('price alert fires once when the level is crossed during market hours', async () => {
  const w = world('2026-12-08T10:00:00');
  await w.engine.create({ symbol: 'RELIANCE.NS', type: 'price', op: 'above', level: 1050 });
  assert.equal((await w.engine.check()).length, 0);
  w.px['RELIANCE.NS'] = 1051;
  w.at('2026-12-08T10:01:00');
  const fired = await w.engine.check();
  assert.equal(fired.length, 1);
  assert.match(fired[0].title, /RELIANCE \(NSE\) ▲ above ₹1,050\.00/);
  assert.equal(w.delivered.length, 1);
  assert.equal(w.engine.state.alerts[0].status, 'triggered');
  assert.equal(w.engine.state.events[0].delivered.devices, 1);
  w.at('2026-12-08T10:02:00');
  assert.equal((await w.engine.check()).length, 0, 'one-shot alerts do not fire again');
});

test('repeating price alert re-arms only after the price crosses back', async () => {
  const w = world('2026-12-08T10:00:00');
  await w.engine.create({ symbol: 'RELIANCE.NS', type: 'price', op: 'below', level: 990, repeat: true });
  w.px['RELIANCE.NS'] = 985;
  assert.equal((await w.engine.check()).length, 1);
  w.at('2026-12-08T10:05:00');
  assert.equal((await w.engine.check()).length, 0, 'still below: no repeat');
  w.px['RELIANCE.NS'] = 995;
  w.at('2026-12-08T10:30:00');
  await w.engine.check(); // back above -> re-armed
  w.px['RELIANCE.NS'] = 980;
  w.at('2026-12-08T10:31:00');
  assert.equal((await w.engine.check()).length, 1);
  assert.equal(w.engine.state.alerts[0].triggerCount, 2);
});

test('Indian symbols are not checked while the market is closed; crypto is', async () => {
  const w = world('2026-12-08T10:00:00');
  await w.engine.create({ symbol: 'RELIANCE.NS', type: 'price', op: 'above', level: 1100 });
  await w.engine.create({ symbol: 'BTC-USD', type: 'price', op: 'above', level: 61000 });
  w.px['RELIANCE.NS'] = 1200;
  w.px['BTC-USD'] = 62000;
  w.at('2026-12-12T11:00:00'); // Saturday
  const fired = await w.engine.check();
  assert.deepEqual(fired.map((e) => e.symbol), ['BTC-USD']);
});

test('daily move alert fires at most once a day, on today\'s prices only', async () => {
  const w = world('2026-12-08T10:00:00');
  await w.engine.create({ symbol: 'RELIANCE.NS', type: 'change', pct: 3, dir: 'either', repeat: true });
  w.px['RELIANCE.NS'] = 965; // -3.5 %
  const f1 = await w.engine.check();
  assert.equal(f1.length, 1);
  assert.match(f1[0].title, /▼ down 3\.50% today/);
  w.px['RELIANCE.NS'] = 950;
  w.at('2026-12-08T11:00:00');
  assert.equal((await w.engine.check()).length, 0, 'once per day');
  w.prev['RELIANCE.NS'] = 950;
  w.px['RELIANCE.NS'] = 990; // +4.2 % next day
  w.at('2026-12-09T10:00:00');
  assert.equal((await w.engine.check()).length, 1);
});

test('signal alert records the current signal, then fires on the right change', async () => {
  const w = world('2026-12-08T10:00:00');
  await w.engine.create({ symbol: 'RELIANCE.NS', type: 'signal', tf: '1d', when: 'buy', repeat: true });
  assert.equal(w.engine.state.alerts[0].lastLabel, 'Hold');
  w.labels[0] = 'Sell';
  w.at('2026-12-08T10:11:00');
  assert.equal((await w.engine.check()).length, 0, 'Hold -> Sell is not "turns Buy"');
  w.labels[0] = 'Buy';
  w.at('2026-12-08T10:15:00');
  assert.equal((await w.engine.check()).length, 0, 'daily signals are re-checked every 10 minutes');
  w.at('2026-12-08T10:22:00');
  const fired = await w.engine.check();
  assert.equal(fired.length, 1);
  assert.equal(fired[0].title, 'RELIANCE (NSE): Sell → Buy');
  assert.equal(fired[0].url, '/#/chart/RELIANCE.NS/1d');
});

test('duplicates are refused (or skipped in bulk); pause and delete work', async () => {
  const w = world('2026-12-08T10:00:00');
  const spec = { symbol: 'RELIANCE.NS', type: 'price', op: 'above', level: 1100 };
  const { alert } = await w.engine.create(spec);
  await assert.rejects(w.engine.create(spec), /already have/);
  assert.equal((await w.engine.create(spec, { skipDuplicates: true })).duplicate, true);
  await w.engine.update(alert.id, { status: 'paused' });
  w.px['RELIANCE.NS'] = 1200;
  assert.equal((await w.engine.check()).length, 0);
  await w.engine.remove(alert.id);
  assert.equal(w.engine.state.alerts.length, 0);
});

test('expired push subscriptions are dropped after delivery', async () => {
  const w = world('2026-12-08T10:00:00');
  w.engine.notify = async (ev, subs) => ({ gone: subs.map((s) => s.endpoint), summary: { devices: 0 } });
  await w.engine.addSubscription({ endpoint: 'https://fcm.googleapis.com/fcm/send/x', keys: { p256dh: 'a', auth: 'b' } });
  await w.engine.test();
  assert.equal(w.engine.state.subscriptions.length, 0);
});

// --- Web Push -------------------------------------------------------------

test('payload encryption matches the RFC 8291 test vector byte for byte', () => {
  const sub = { keys: { p256dh: 'BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4', auth: 'BTBZMqHH6r4Tts7J_aSIgg' } };
  const out = encryptPayload(sub, 'When I grow up, I want to be a watermelon', {
    salt: fromB64u('DGv6ra1nlYgDCS1FRnbzlw'),
    asPrivate: fromB64u('yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw'),
  });
  assert.equal(b64u(out), 'DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN');
});

test('VAPID token is a valid ES256 JWT for the push service origin', () => {
  const v = generateVapidKeys();
  const h = vapidAuthorization('https://fcm.googleapis.com/fcm/send/abc', v, 'mailto:alerts@example.com', 1_800_000_000_000);
  const [, jwt, k] = /^vapid t=([^,]+), k=(.+)$/.exec(h);
  assert.equal(k, v.publicKey);
  const [hd, cl, sig] = jwt.split('.');
  const claims = JSON.parse(fromB64u(cl));
  assert.equal(claims.aud, 'https://fcm.googleapis.com');
  assert.equal(claims.exp, 1_800_000_000 + 12 * 3600);
  const pub = fromB64u(v.publicKey);
  const key = crypto.createPublicKey({ key: { kty: 'EC', crv: 'P-256', x: b64u(pub.subarray(1, 33)), y: b64u(pub.subarray(33)) }, format: 'jwk' });
  assert.ok(crypto.verify('sha256', Buffer.from(`${hd}.${cl}`), { key, dsaEncoding: 'ieee-p1363' }, fromB64u(sig)));
});

test('only real push services are accepted as endpoints', () => {
  assert.ok(isPushEndpoint('https://fcm.googleapis.com/fcm/send/abc'));
  assert.ok(isPushEndpoint('https://updates.push.services.mozilla.com/wpush/v2/x'));
  assert.ok(isPushEndpoint('https://wns2-pn1p.notify.windows.com/w/?token=x'));
  assert.ok(isPushEndpoint('https://web.push.apple.com/abc'));
  for (const bad of ['http://fcm.googleapis.com/x', 'https://127.0.0.1/x', 'https://fcm.googleapis.com.evil.io/x', 'https://fcm.googleapis.com:8443/x', 'file:///etc/passwd']) {
    assert.equal(isPushEndpoint(bad), false, bad);
  }
});
