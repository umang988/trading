import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import { mkdtemp } from 'node:fs/promises';
import { pinChecker, viaProxy, isLocalRequest } from '../server/auth.js';
import { createTrading } from '../server/trading/routes.js';

const req = (remoteAddress, headers = {}) => ({ socket: { remoteAddress }, headers, method: 'GET' });

test('requests through a tunnel or proxy are never treated as local', () => {
  assert.equal(isLocalRequest(req('127.0.0.1')), true);
  assert.equal(isLocalRequest(req('::1')), true);
  assert.equal(isLocalRequest(req('::ffff:127.0.0.1')), true);
  assert.equal(isLocalRequest(req('192.168.1.20')), false, 'phone on the Wi-Fi');
  for (const h of ['x-forwarded-for', 'cf-connecting-ip', 'tailscale-user-login', 'forwarded', 'x-forwarded-host']) {
    const r = req('127.0.0.1', { [h]: 'x' });
    assert.equal(viaProxy(r), true, h);
    assert.equal(isLocalRequest(r), false, `${h} from a tunnel on this PC`);
  }
});

test('pin check', () => {
  assert.equal(pinChecker('')(req('1.2.3.4')), true);
  const ok = pinChecker('2468');
  assert.equal(ok(req('127.0.0.1')), false);
  assert.equal(ok(req('127.0.0.1', { 'x-app-pin': '2468' })), true);
  assert.equal(ok(req('127.0.0.1', { 'x-app-pin': '24689' })), false);
});

async function liveAllowed(env, r) {
  const dataDir = await mkdtemp(path.join(os.tmpdir(), 'ti-auth-'));
  const handle = createTrading({ dataDir, quote: async () => ({}), pinOk: pinChecker(env.APP_PIN || ''), env });
  let body = null;
  const sendJson = (_res, _status, b) => { body = b; };
  await handle(r, {}, new URL('http://x/api/trade/config'), { readJson: async () => ({}), sendJson });
  return body.brokers.kite.allowed;
}

test('live trading without a PIN only from a browser on this computer', async () => {
  assert.equal(await liveAllowed({}, req('127.0.0.1')), true);
  assert.equal(await liveAllowed({}, req('192.168.1.20')), false);
  assert.equal(await liveAllowed({}, req('127.0.0.1', { 'x-forwarded-for': '203.0.113.9', 'cf-ray': 'abc' })), false, 'Cloudflare tunnel');
  assert.equal(await liveAllowed({ APP_PIN: '2468' }, req('127.0.0.1', { 'x-forwarded-for': '203.0.113.9' })), true, 'with a PIN (checked on each call)');
});
