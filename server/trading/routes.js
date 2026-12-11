// HTTP routes for trading: /api/trade/* (paper or live) and /api/broker/kite/*.
//
// Safety:
//  * APP_PIN (optional) must be sent as the X-App-Pin header on every trading call.
//  * Without APP_PIN, live trading is allowed only from a browser on this computer:
//    not from other devices on the network, nor through a tunnel or reverse proxy
//    (which make remote requests look local), so nobody else can place orders.
//  * State-changing calls are POST/DELETE with a same-origin check (see server.js).

import path from 'node:path';
import { PaperBroker, validateOrder, DEFAULT_CAPITAL, OrderError } from './paper.js';
import { KiteBroker } from './kite.js';
import { isLocalRequest } from '../auth.js';

export function createTrading({ dataDir, quote, pinOk, holidays = [], env = process.env }) {
  const paper = new PaperBroker({ file: path.join(dataDir, 'paper-account.json'), quote, holidays });
  const kite = new KiteBroker({ apiKey: env.KITE_API_KEY, apiSecret: env.KITE_API_SECRET });
  const pin = String(env.APP_PIN || '');
  const liveAllowed = (req) => pin.length > 0 || isLocalRequest(req);

  // Fill pending paper orders, square off intraday at 15:20, roll over each day.
  const timer = setInterval(() => paper.tick().catch((err) => console.error('[paper] tick failed:', err.message)), 15_000);
  timer.unref();

  function pick(name, req) {
    if (name !== 'kite') return paper;
    if (!liveAllowed(req)) {
      throw Object.assign(new Error('Live trading from another device needs a PIN. Set APP_PIN on the server and restart it.'), { status: 403 });
    }
    return kite;
  }

  function config(req) {
    return {
      pinRequired: pin.length > 0,
      brokers: {
        paper: { broker: 'paper', label: 'Paper trading', configured: true, connected: true, startingCapital: DEFAULT_CAPITAL },
        kite: { ...kite.status(), allowed: liveAllowed(req) },
      },
    };
  }

  /** Returns true when the request was handled. */
  return async function handle(req, res, url, { readJson, sendJson }) {
    const p = url.pathname;
    if (!p.startsWith('/api/trade/') && !p.startsWith('/api/broker/')) return false;

    // Kite redirects the browser here after login; protected by the one-time state nonce.
    if (p === '/api/broker/kite/callback' && req.method === 'GET') {
      const status = url.searchParams.get('status');
      let target = '/#/trade?kite=connected';
      if (status !== 'success') target = '/#/trade?kite=cancelled';
      else {
        try {
          await kite.completeLogin(url.searchParams.get('request_token'), url.searchParams.get('state'));
        } catch (err) {
          target = `/#/trade?kite=error&msg=${encodeURIComponent(err.message)}`;
        }
      }
      res.writeHead(302, { Location: target, 'Cache-Control': 'no-store' });
      res.end();
      return true;
    }

    if (p === '/api/trade/config' && req.method === 'GET') { sendJson(res, 200, config(req)); return true; }

    if (!pinOk(req)) { sendJson(res, 401, { error: 'Enter the app PIN to use trading.', code: 'PIN' }); return true; }

    if (p === '/api/trade/account' && req.method === 'GET') {
      const b = pick(url.searchParams.get('broker'), req);
      sendJson(res, 200, await b.account());
      return true;
    }

    if (p === '/api/trade/orders' && req.method === 'POST') {
      const body = await readJson(req);
      const b = pick(body.broker, req);
      const order = b === paper ? await paper.placeOrder(body) : await kite.placeOrder(validateOrder(body));
      sendJson(res, 200, { order });
      return true;
    }

    const m = /^\/api\/trade\/orders\/([A-Za-z0-9]+)$/.exec(p);
    if (m && req.method === 'DELETE') {
      const b = pick(url.searchParams.get('broker'), req);
      sendJson(res, 200, { order: await b.cancelOrder(m[1]) });
      return true;
    }

    if (p === '/api/trade/paper/reset' && req.method === 'POST') {
      const body = await readJson(req);
      await paper.reset(Number(body.capital) || DEFAULT_CAPITAL);
      sendJson(res, 200, await paper.account());
      return true;
    }

    if (p === '/api/broker/kite/login' && req.method === 'POST') {
      pick('kite', req);
      sendJson(res, 200, { url: kite.loginUrl() });
      return true;
    }

    if (p === '/api/broker/kite/logout' && req.method === 'POST') {
      await kite.logout();
      sendJson(res, 200, config(req));
      return true;
    }

    throw Object.assign(new Error('Not found'), { status: 404 });
  };
}

export { OrderError };
