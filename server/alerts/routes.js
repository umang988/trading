// HTTP routes for alerts (/api/alerts/*) and notification delivery:
// Web Push to every subscribed browser/phone, and Telegram if configured.

import path from 'node:path';
import { AlertEngine } from './engine.js';
import { loadVapid, sendPush, isPushEndpoint } from './webpush.js';

const CHECK_EVERY = 30_000;

async function sendTelegram({ token, chatId }, text) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), 10_000);
  try {
    const res = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ chat_id: chatId, text, disable_web_page_preview: true }),
      signal: ctrl.signal,
    });
    return res.ok;
  } catch {
    return false;
  } finally {
    clearTimeout(t);
  }
}

export function createAlerts({ dataDir, quote, chart, analyze, pinOk, holidays = [], env = process.env }) {
  const vapidReady = loadVapid({ file: path.join(dataDir, 'vapid.json'), env });
  const subject = env.VAPID_SUBJECT || 'mailto:alerts@example.com';
  const telegram = env.TELEGRAM_BOT_TOKEN && env.TELEGRAM_CHAT_ID ? { token: env.TELEGRAM_BOT_TOKEN, chatId: env.TELEGRAM_CHAT_ID } : null;

  async function notify(ev, subscriptions) {
    const vapid = await vapidReady;
    const payload = { title: ev.title, body: ev.body, url: ev.url, tag: ev.alertId ? `alert-${ev.alertId}` : 'alert-test', id: ev.id };
    const results = await Promise.all(subscriptions.map(async (s) => ({ s, r: await sendPush(s, payload, { vapid, subject }) })));
    const tg = telegram ? await sendTelegram(telegram, `${ev.title}\n${ev.body}`) : null;
    const failed = results.filter(({ r }) => !r.ok && !r.gone);
    if (failed.length) console.warn(`[alerts] push failed for ${failed.length} device(s):`, failed.map(({ r }) => r.status || r.error).join(', '));
    return {
      gone: results.filter(({ r }) => r.gone).map(({ s }) => s.endpoint),
      summary: { devices: results.filter(({ r }) => r.ok).length, telegram: tg },
    };
  }

  const engine = new AlertEngine({ file: path.join(dataDir, 'alerts.json'), quote, chart, analyze, notify, holidays });
  const run = () => engine.check().catch((err) => console.error('[alerts] check failed:', err.message));
  setTimeout(run, 5_000).unref();
  setInterval(run, CHECK_EVERY).unref();

  return async function handle(req, res, url, { readJson, sendJson }) {
    const p = url.pathname;
    if (p !== '/api/alerts' && !p.startsWith('/api/alerts/')) return false;
    if (!pinOk(req)) { sendJson(res, 401, { error: 'Enter the app PIN to use alerts.', code: 'PIN' }); return true; }

    if (p === '/api/alerts' && req.method === 'GET') {
      const sinceRaw = url.searchParams.get('since');
      const since = sinceRaw !== null && /^\d+$/.test(sinceRaw) ? Number(sinceRaw) : null;
      const vapid = await vapidReady;
      const s = await engine.load();
      sendJson(res, 200, {
        ...(await engine.list(since)),
        push: { publicKey: vapid.publicKey, devices: s.subscriptions.length },
        telegram: Boolean(telegram),
        checkEverySec: CHECK_EVERY / 1000,
      });
      return true;
    }

    if (p === '/api/alerts' && req.method === 'POST') {
      const body = await readJson(req);
      if (Array.isArray(body.alerts)) {
        const list = body.alerts.slice(0, 60);
        let created = 0;
        let skipped = 0;
        const errors = [];
        for (const a of list) {
          try {
            const r = await engine.create(a, { skipDuplicates: true });
            if (r.duplicate) skipped++; else created++;
          } catch (err) {
            errors.push(`${a?.symbol || '?'}: ${err.message}`);
          }
        }
        sendJson(res, 200, { created, skipped, errors });
      } else {
        const { alert } = await engine.create(body);
        sendJson(res, 200, { alert });
      }
      return true;
    }

    if (p === '/api/alerts/test' && req.method === 'POST') {
      const ev = await engine.test();
      sendJson(res, 200, { event: ev });
      return true;
    }

    if (p === '/api/alerts/push/subscribe' && req.method === 'POST') {
      const body = await readJson(req);
      const sub = body.subscription;
      if (!sub || !isPushEndpoint(sub.endpoint) || !sub.keys?.p256dh || !sub.keys?.auth) {
        sendJson(res, 400, { error: 'This browser returned a push subscription this server cannot use.' });
        return true;
      }
      const devices = await engine.addSubscription(sub, body.label);
      sendJson(res, 200, { devices });
      return true;
    }

    if (p === '/api/alerts/push/unsubscribe' && req.method === 'POST') {
      const body = await readJson(req);
      await engine.removeSubscription(String(body.endpoint || ''));
      sendJson(res, 200, { ok: true });
      return true;
    }

    const m = /^\/api\/alerts\/(A\d{1,6})$/.exec(p);
    if (m && req.method === 'POST') {
      const body = await readJson(req);
      sendJson(res, 200, { alert: await engine.update(m[1], body) });
      return true;
    }
    if (m && req.method === 'DELETE') {
      await engine.remove(m[1]);
      sendJson(res, 200, { ok: true });
      return true;
    }

    throw Object.assign(new Error('Not found'), { status: 404 });
  };
}

export function alertChannelsSummary(env = process.env) {
  return `push notifications on${env.TELEGRAM_BOT_TOKEN && env.TELEGRAM_CHAT_ID ? ' + Telegram' : ' (set TELEGRAM_BOT_TOKEN and TELEGRAM_CHAT_ID for Telegram)'}`;
}
