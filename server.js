// Trading Insight server: serves the web app (PWA) and a small cached market-data API.
// No framework, no runtime dependencies beyond Node >= 18.
//
//   npm start            -> http://localhost:3000
//   PORT=8080 HOST=0.0.0.0 npm start   (to open it from a phone on the same Wi-Fi)

import http from 'node:http';
import { readFileSync } from 'node:fs';
import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { fetchChart, fetchQuote, searchSymbols, isValidSymbol, TIMEFRAMES } from './server/market.js';
import { createTrading } from './server/trading/routes.js';
import { createAlerts, alertChannelsSummary } from './server/alerts/routes.js';
import { createUpdates } from './server/update/routes.js';
import { repoSlug } from './server/update/releases.js';
import { RESTART_EXIT_CODE } from './server/update/updater.js';
import { pinChecker, viaProxy } from './server/auth.js';
import { analyze } from './public/js/analysis/engine.js';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC = path.join(ROOT, 'public');
const PORT = Number(process.env.PORT) || 3000;
const HOST = process.env.HOST || '127.0.0.1';
const DATA_DIR = process.env.DATA_DIR || path.join(ROOT, 'data');
const PKG = JSON.parse(readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
const VERSION = PKG.version;
// New versions come from this repository's GitHub Releases.
const REPO = repoSlug(PKG.repository?.url ?? PKG.repository);

const STATIC_ALIASES = {
  '/vendor/lightweight-charts.mjs': path.join(ROOT, 'node_modules/lightweight-charts/dist/lightweight-charts.standalone.production.mjs'),
};

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.txt': 'text/plain; charset=utf-8',
};

// --- tiny in-memory cache with TTL and in-flight de-duplication -------------
const cache = new Map();
async function cached(key, ttlMs, loader) {
  const hit = cache.get(key);
  const now = Date.now();
  if (hit && hit.expires > now) return hit.promise;
  const promise = loader();
  cache.set(key, { promise, expires: now + ttlMs });
  promise.catch(() => cache.delete(key));
  if (cache.size > 500) {
    for (const [k, v] of cache) if (v.expires <= now) cache.delete(k);
  }
  return promise;
}

function sendJson(res, status, body, extraHeaders = {}) {
  const data = JSON.stringify(body);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    ...extraHeaders,
  });
  res.end(data);
}

// Quotes are shared by the ticker strip, the order ticket and paper-order fills.
const getQuote = (symbol) => cached(`quote:${symbol.toUpperCase()}`, 10_000, () => fetchQuote(symbol));
const getChart = (symbol, tf) => cached(`chart:${symbol.toUpperCase()}:${tf}`, TIMEFRAMES[tf].intraday ? 60_000 : 5 * 60_000, () => fetchChart(symbol, tf));

const pinOk = pinChecker(process.env.APP_PIN || '');
const holidays = String(process.env.MARKET_HOLIDAYS || '').split(',').map((s) => s.trim()).filter((s) => /^\d{4}-\d{2}-\d{2}$/.test(s));
const trading = createTrading({ dataDir: DATA_DIR, quote: getQuote, pinOk, holidays });
const alerts = createAlerts({ dataDir: DATA_DIR, quote: getQuote, chart: getChart, analyze, pinOk, holidays });
const updates = createUpdates({
  root: ROOT,
  version: VERSION,
  repo: REPO,
  pinOk,
  // npm start (scripts/run.js) starts the server again after an update; otherwise it's up to you.
  supervised: process.env.TI_SUPERVISED === '1',
  restart: restartForUpdate,
});

const MAX_BODY = 16 * 1024;
async function readJson(req) {
  if (!/^application\/json/i.test(req.headers['content-type'] || '')) {
    throw Object.assign(new Error('Expected a JSON body'), { status: 415 });
  }
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > MAX_BODY) throw Object.assign(new Error('Request body too large'), { status: 413 });
    chunks.push(chunk);
  }
  try {
    const v = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
    if (!v || typeof v !== 'object' || Array.isArray(v)) throw new Error();
    return v;
  } catch {
    throw Object.assign(new Error('Invalid JSON body'), { status: 400 });
  }
}

// Browsers send Origin on cross-site POST/DELETE; refuse anything not from this app.
// Behind a tunnel or proxy the public host may arrive as X-Forwarded-Host (a page on
// another site can't set that header without a CORS preflight, which is never granted).
function sameOrigin(req) {
  const origin = req.headers.origin;
  if (!origin) return true;
  try {
    const host = new URL(origin).host;
    return host === req.headers.host || host === req.headers['x-forwarded-host'];
  } catch {
    return false;
  }
}

// Through a tunnel (e.g. to install the app on a phone) the server is reachable from
// the internet, so trading and alerts need APP_PIN there. Market data stays open.
const PRIVATE_API = /^\/api\/(trade|broker|alerts)(\/|$)/;
const PUBLIC_EXCEPTIONS = new Set(['/api/trade/config', '/api/broker/kite/callback']);
function needsPinSetup(req, url) {
  return !process.env.APP_PIN && viaProxy(req) && PRIVATE_API.test(url.pathname) && !PUBLIC_EXCEPTIONS.has(url.pathname);
}

async function handleApi(req, res, url) {
  if (await trading(req, res, url, { readJson, sendJson })) return;
  if (await alerts(req, res, url, { readJson, sendJson })) return;
  if (await updates(req, res, url, { sendJson })) return;
  if (req.method !== 'GET' && req.method !== 'HEAD') return sendJson(res, 405, { error: 'Method not allowed' });
  if (url.pathname === '/api/quote') {
    const symbols = [...new Set((url.searchParams.get('symbols') || '').split(',').map((s) => s.trim()).filter(Boolean))].slice(0, 25);
    if (!symbols.length || !symbols.every(isValidSymbol)) return sendJson(res, 400, { error: 'Invalid symbols' });
    const quotes = await Promise.all(symbols.map((s) => getQuote(s).catch((err) => ({ symbol: s, error: err.message }))));
    return sendJson(res, 200, quotes);
  }
  if (url.pathname === '/api/chart') {
    const symbol = (url.searchParams.get('symbol') || '').trim();
    const tf = url.searchParams.get('tf') || '1d';
    if (!isValidSymbol(symbol)) return sendJson(res, 400, { error: 'Invalid symbol' });
    if (!TIMEFRAMES[tf]) return sendJson(res, 400, { error: 'Invalid timeframe' });
    return sendJson(res, 200, await getChart(symbol, tf));
  }
  if (url.pathname === '/api/search') {
    const q = (url.searchParams.get('q') || '').trim().slice(0, 40);
    if (!q) return sendJson(res, 200, []);
    const data = await cached(`search:${q.toLowerCase()}`, 60 * 60_000, () => searchSymbols(q));
    return sendJson(res, 200, data);
  }
  if (url.pathname === '/api/health') return sendJson(res, 200, { ok: true, version: VERSION, time: Date.now() });
  return sendJson(res, 404, { error: 'Not found' });
}

async function serveStatic(req, res, url) {
  let filePath = STATIC_ALIASES[url.pathname];
  if (!filePath) {
    const rel = decodeURIComponent(url.pathname === '/' ? '/index.html' : url.pathname);
    filePath = path.normalize(path.join(PUBLIC, rel));
    if (!filePath.startsWith(PUBLIC + path.sep) && filePath !== PUBLIC) {
      res.writeHead(403); return res.end('Forbidden');
    }
  }
  try {
    let s = await stat(filePath);
    if (s.isDirectory()) {
      filePath = path.join(filePath, 'index.html');
      s = await stat(filePath);
    }
    // Browsers check every file on each load (a 304 when it hasn't changed), so after an
    // update they never mix new pages with old scripts. The service worker handles offline.
    const etag = `W/"${s.size.toString(16)}-${Math.floor(s.mtimeMs).toString(16)}"`;
    const headers = { ETag: etag, 'Cache-Control': 'no-cache', 'X-Content-Type-Options': 'nosniff' };
    if (req.headers['if-none-match'] === etag) {
      res.writeHead(304, headers);
      return res.end();
    }
    const body = await readFile(filePath);
    const ext = path.extname(filePath).toLowerCase();
    res.writeHead(200, { 'Content-Type': MIME[ext] || 'application/octet-stream', ...headers });
    res.end(body);
  } catch {
    // SPA fallback for client-side routes.
    if (!path.extname(url.pathname)) {
      const body = await readFile(path.join(PUBLIC, 'index.html'));
      res.writeHead(200, { 'Content-Type': MIME['.html'], 'Cache-Control': 'no-cache' });
      return res.end(body);
    }
    res.writeHead(404, { 'Content-Type': 'text/plain' });
    res.end('Not found');
  }
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  try {
    if (url.pathname.startsWith('/api/')) {
      if (!['GET', 'HEAD', 'POST', 'DELETE'].includes(req.method)) return sendJson(res, 405, { error: 'Method not allowed' });
      if (req.method !== 'GET' && req.method !== 'HEAD' && !sameOrigin(req)) return sendJson(res, 403, { error: 'Cross-origin request refused' });
      if (needsPinSetup(req, url)) {
        return sendJson(res, 403, { error: 'This server is open to the internet through a tunnel, so trading and alerts need a PIN. Set APP_PIN on the server and restart it.', code: 'PIN_SETUP' });
      }
      return await handleApi(req, res, url);
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.writeHead(405); return res.end();
    }
    return await serveStatic(req, res, url);
  } catch (err) {
    const status = err.status || (err.name === 'OrderError' ? 400 : 502);
    if (status >= 500) console.error(`[${new Date().toISOString()}] ${url.pathname}${url.search}:`, err.message);
    if (!res.headersSent) sendJson(res, status, { error: err.message || 'Server error', ...(err.code ? { code: err.code } : {}) });
    else res.end();
  }
});

// An update was installed: stop taking requests and exit, so scripts/run.js starts the new version.
function restartForUpdate() {
  process.exitCode = RESTART_EXIT_CODE;
  server.close();
  server.closeIdleConnections();
  setTimeout(() => process.exit(RESTART_EXIT_CODE), 1500);
}

server.listen(PORT, HOST, () => {
  console.log(`Trading Insight ${VERSION} running at http://${HOST === '0.0.0.0' ? 'localhost' : HOST}:${PORT}`);
  console.log(`  Paper trading: on (account file: ${path.join(DATA_DIR, 'paper-account.json')})`);
  console.log(`  Live trading (Zerodha Kite): ${process.env.KITE_API_KEY && process.env.KITE_API_SECRET ? 'configured, log in from the Trade screen' : 'off (set KITE_API_KEY and KITE_API_SECRET to enable)'}`);
  console.log(`  Alerts: checked every 30 s, ${alertChannelsSummary()}`);
  console.log(`  Updates: from github.com/${REPO} releases${process.env.TI_SUPERVISED === '1' ? '' : ' (started without npm start: restart the server yourself after an update)'}`);
  if (process.env.APP_PIN) console.log('  App PIN: required for trading and alerts');
  else console.log('  App PIN: not set. Set APP_PIN before opening the app through a tunnel or on other devices.');
});
