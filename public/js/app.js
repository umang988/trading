// App controller: routing, search, theme, chart view and scanner wiring.

import { getChart, searchSymbols, NotFoundError } from './api.js';
import { runAnalysis } from './analysis-client.js';
import { PriceChart, EquityChart, OVERLAYS } from './ui/chart.js';
import { renderSignal, renderPlan, renderReasons, renderPatterns, renderModel, renderAnalogs, renderStats, renderBacktest } from './ui/panels.js';
import { Scanner } from './ui/scanner.js';
import { allWatchlists, getMyList, toggleInMyList } from './watchlists.js';
import { fmtPrice, fmtPct, fmtTime, escapeHtml } from './format.js';
import { Ticker } from './ui/ticker.js';
import { Ticket } from './ui/ticket.js';
import { Portfolio } from './ui/portfolio.js';
import { Alerts } from './ui/alerts.js';
import { Updates } from './ui/updates.js';
import { parseIndian, twinSymbol } from './shared/india.js';

const $ = (id) => document.getElementById(id);

const state = {
  view: 'scanner',
  symbol: localStorage.getItem('ti-last-symbol') || 'RELIANCE.NS',
  tf: localStorage.getItem('ti-last-tf') || '1d',
  watchlist: localStorage.getItem('ti-watchlist-key') || 'india',
  scanTf: '1d',
  loadId: 0,
  scannedKey: null,
};

let priceChart = null;
let equityChart = null;

// ---------------------------------------------------------------------------
// Theme
// ---------------------------------------------------------------------------
function setTheme(theme) {
  document.documentElement.setAttribute('data-theme', theme);
  localStorage.setItem('ti-theme', theme);
  document.querySelector('meta[name="theme-color"]').setAttribute('content', theme === 'light' ? '#ffffff' : '#191919');
  priceChart?.applyTheme();
  equityChart?.applyTheme();
  if (equityChart && state.analysis?.backtests) equityChart.setData(state.analysis.backtests.results);
}
$('theme-toggle').addEventListener('click', () => {
  setTheme(document.documentElement.getAttribute('data-theme') === 'light' ? 'dark' : 'light');
});

// ---------------------------------------------------------------------------
// Banner
// ---------------------------------------------------------------------------
function showBanner(html) {
  const b = $('banner');
  if (!html) { b.hidden = true; return; }
  b.innerHTML = `<span class="icon" aria-hidden="true">!</span><span>${html}</span>`;
  b.hidden = false;
}

// ---------------------------------------------------------------------------
// Routing: #/scanner  |  #/chart/<symbol>/<tf>  |  #/trade  |  #/alerts
// ---------------------------------------------------------------------------
function navigate(hash) {
  if (location.hash === hash) route();
  else location.hash = hash;
}

export function openSymbol(symbol, tf = state.tf) {
  navigate(`#/chart/${encodeURIComponent(symbol)}/${tf}`);
}

function route() {
  const [path, query = ''] = location.hash.replace(/^#\/?/, '').split('?');
  const parts = path.split('/');
  const view = ['chart', 'trade', 'alerts'].includes(parts[0]) ? parts[0] : 'scanner';
  state.view = view;
  document.querySelectorAll('.tabs a').forEach((a) => {
    a.classList.toggle('active', a.dataset.view === view);
    if (a.dataset.view === view) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current');
  });
  $('view-scanner').hidden = view !== 'scanner';
  $('view-chart').hidden = view !== 'chart';
  $('view-trade').hidden = view !== 'trade';
  $('view-alerts').hidden = view !== 'alerts';
  portfolio.show(view === 'trade');
  alerts.show(view === 'alerts');
  if (view === 'alerts') {
    state.persistentBanner = null;
    showBanner(null);
  } else if (view === 'trade') {
    state.persistentBanner = null;
    showBanner(null);
    handleKiteReturn(new URLSearchParams(query));
  } else if (view === 'chart') {
    if (parts[1]) state.symbol = decodeURIComponent(parts[1]);
    if (parts[2] && ['15m', '1h', '1d', '1wk'].includes(parts[2])) state.tf = parts[2];
    document.querySelector('.tabs a[data-view="chart"]').href = `#/chart/${encodeURIComponent(state.symbol)}/${state.tf}`;
    loadChart();
  } else {
    state.persistentBanner = null;
    showBanner(null);
    const key = `${state.watchlist}|${state.scanTf}`;
    if (state.scannedKey !== key) runScan();
  }
  window.scrollTo({ top: 0 });
}
window.addEventListener('hashchange', route);

// ---------------------------------------------------------------------------
// Search (combobox)
// ---------------------------------------------------------------------------
const searchInput = $('search');
const resultsEl = $('search-results');
let searchTimer = null;
let searchItems = [];
let activeIdx = -1;

function closeSearch() {
  resultsEl.hidden = true;
  searchInput.setAttribute('aria-expanded', 'false');
  activeIdx = -1;
}

function renderSearch() {
  if (!searchItems.length) {
    resultsEl.innerHTML = '<li class="muted" aria-disabled="true">No matches. Press Enter to try the symbol as typed.</li>';
  } else {
    resultsEl.innerHTML = searchItems.map((r, i) => `
      <li role="option" id="sr-${i}" data-i="${i}" aria-selected="${i === activeIdx}">
        <span class="sym">${escapeHtml(r.symbol)}</span><span class="nm">${escapeHtml(r.name)}</span><span class="ex">${escapeHtml([r.exchange, r.type].filter(Boolean).join(' · '))}</span>
      </li>`).join('');
  }
  resultsEl.hidden = false;
  searchInput.setAttribute('aria-expanded', 'true');
  searchInput.setAttribute('aria-activedescendant', activeIdx >= 0 ? `sr-${activeIdx}` : '');
}

function pickSearch(symbol) {
  closeSearch();
  searchInput.value = '';
  searchInput.blur();
  openSymbol(symbol.toUpperCase());
}

searchInput.addEventListener('input', () => {
  clearTimeout(searchTimer);
  const q = searchInput.value.trim();
  if (!q) { closeSearch(); return; }
  searchTimer = setTimeout(async () => {
    const items = await searchSymbols(q);
    if (searchInput.value.trim() !== q) return;
    searchItems = items;
    activeIdx = items.length ? 0 : -1;
    renderSearch();
  }, 250);
});
searchInput.addEventListener('keydown', (e) => {
  if (e.key === 'ArrowDown' && searchItems.length) { e.preventDefault(); activeIdx = (activeIdx + 1) % searchItems.length; renderSearch(); }
  else if (e.key === 'ArrowUp' && searchItems.length) { e.preventDefault(); activeIdx = (activeIdx - 1 + searchItems.length) % searchItems.length; renderSearch(); }
  else if (e.key === 'Enter') {
    e.preventDefault();
    const q = searchInput.value.trim();
    if (activeIdx >= 0 && searchItems[activeIdx] && !resultsEl.hidden) pickSearch(searchItems[activeIdx].symbol);
    else if (q) pickSearch(q.toUpperCase());
  } else if (e.key === 'Escape') closeSearch();
});
resultsEl.addEventListener('mousedown', (e) => {
  const li = e.target.closest('li[data-i]');
  if (li) { e.preventDefault(); pickSearch(searchItems[Number(li.dataset.i)].symbol); }
});
searchInput.addEventListener('blur', () => setTimeout(closeSearch, 150));
document.addEventListener('keydown', (e) => {
  if (e.key === '/' && document.activeElement !== searchInput && !/input|select|textarea/i.test(document.activeElement.tagName)) {
    e.preventDefault();
    searchInput.focus();
  }
});

// ---------------------------------------------------------------------------
// Chart view
// ---------------------------------------------------------------------------
function buildToggles() {
  const wrap = $('overlay-toggles');
  wrap.innerHTML = OVERLAYS.map((o) => `
    <label class="toggle ${o.default ? 'on' : ''}">
      <input type="checkbox" data-key="${o.key}" ${o.default ? 'checked' : ''}>
      <span class="sw" style="background:var(${o.color})"></span>${escapeHtml(o.label)}
    </label>`).join('');
  wrap.addEventListener('change', (e) => {
    const input = e.target.closest('input[data-key]');
    if (!input) return;
    input.parentElement.classList.toggle('on', input.checked);
    priceChart?.setToggle(input.dataset.key, input.checked);
  });
}

document.querySelectorAll('#tf-buttons button').forEach((btn) => {
  btn.addEventListener('click', () => openSymbol(state.symbol, btn.dataset.tf));
});

$('star-btn').addEventListener('click', () => {
  const added = toggleInMyList(state.symbol);
  updateStar();
  if (state.watchlist === 'mine') state.scannedKey = null;
  $('star-btn').blur();
  toast(added ? `${escapeHtml(state.symbol)} added to My watchlist.` : `${escapeHtml(state.symbol)} removed from My watchlist.`);
});

let toastTimer = null;
function toast(html) {
  const t = $('toast');
  t.innerHTML = html;
  t.hidden = false;
  t.classList.remove('out');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    t.classList.add('out');
    toastTimer = setTimeout(() => { t.hidden = true; }, 250);
  }, 3500);
}

function updateStar() {
  const on = getMyList().includes(state.symbol);
  const b = $('star-btn');
  b.setAttribute('aria-pressed', String(on));
  b.textContent = on ? '★ Watchlist' : '☆ Watchlist';
  b.title = on ? 'Remove from My watchlist' : 'Add to My watchlist';
}

// NSE / BSE switch and Buy / Sell on the chart header (Indian listings only).
function updateTradeControls() {
  const id = parseIndian(state.symbol);
  $('ex-switch').hidden = !id;
  $('buy-btn').hidden = !id;
  $('sell-btn').hidden = !id;
  if (id) {
    $('ex-switch').querySelectorAll('button').forEach((b) => b.setAttribute('aria-checked', String(b.dataset.ex === id.exchange)));
  }
  updateHoldingLine();
}

function updateHoldingLine() {
  const line = $('holding-line');
  const html = parseIndian(state.symbol) ? portfolio.holdingSummary(state.symbol) : null;
  line.hidden = !html;
  line.innerHTML = html ? `<span class="mode-badge ${portfolio.broker === 'kite' ? 'live' : 'paper'}">${portfolio.broker === 'kite' ? 'Live' : 'Paper'}</span> ${html}` : '';
}

$('ex-switch').addEventListener('click', (e) => {
  const b = e.target.closest('button[data-ex]');
  const id = parseIndian(state.symbol);
  if (b && id && b.dataset.ex !== id.exchange) openSymbol(twinSymbol(state.symbol), state.tf);
});

function openTicket(side) {
  const plan = state.analysis?.signal?.plan;
  const sameSymbol = state.data && state.data.symbol?.toUpperCase() === state.symbol.toUpperCase();
  ticket.open({
    symbol: state.symbol,
    side,
    name: sameSymbol ? state.data.name : undefined,
    plan: sameSymbol && plan ? { stop: plan.stop, target1: plan.target1, atr: plan.atr, side: plan.side } : null,
  });
}
$('buy-btn').addEventListener('click', () => openTicket('BUY'));
$('alert-btn').addEventListener('click', () => alerts.open({ symbol: state.symbol.toUpperCase(), tf: ['15m', '1h', '1d', '1wk'].includes(state.tf) ? state.tf : '1d' }));

/** Levels and signal from the chart on screen, offered as one-tap choices in the alert dialog. */
function chartContext(symbol) {
  const d = state.data;
  const a = state.analysis;
  if (!d || !a || d.symbol?.toUpperCase() !== String(symbol).toUpperCase()) return null;
  const pl = a.signal.plan;
  const levels = [];
  if (pl && pl.side !== 'watch') {
    levels.push({ label: 'Stop', price: pl.stop, title: 'Stop-loss from the trade plan' });
    levels.push({ label: 'Target 1', price: pl.target1, title: 'First target from the trade plan' });
    levels.push({ label: 'Target 2', price: pl.target2, title: 'Second target from the trade plan' });
  }
  a.levels.resistances.slice(0, 2).forEach((l, k) => levels.push({ label: `R${k + 1}`, price: l.price, title: `Resistance, ${l.touches} touches` }));
  a.levels.supports.slice(0, 2).forEach((l, k) => levels.push({ label: `S${k + 1}`, price: l.price, title: `Support, ${l.touches} touches` }));
  return {
    levels: levels.filter((l) => Number.isFinite(l.price) && l.price > 0),
    signal: { tf: d.timeframe || state.tf, label: a.signal.label, score: a.signal.score },
  };
}

function updateAlertLines() {
  if (priceChart) priceChart.setAlertLevels(alerts.levelsFor(state.symbol.toUpperCase()));
}
$('sell-btn').addEventListener('click', () => openTicket('SELL'));

async function loadChart() {
  const loadId = ++state.loadId;
  const { symbol, tf } = state;
  localStorage.setItem('ti-last-symbol', symbol);
  localStorage.setItem('ti-last-tf', tf);
  document.querySelectorAll('#tf-buttons button').forEach((b) => b.setAttribute('aria-checked', String(b.dataset.tf === tf)));
  updateStar();
  updateTradeControls();
  if (parseIndian(symbol)) portfolio.ensureLoaded().then(() => { if (state.symbol === symbol) updateHoldingLine(); }).catch(() => {});
  $('chart-loading').hidden = false;
  if (!priceChart) {
    priceChart = new PriceChart($('chart'), $('chart-legend'));
    equityChart = new EquityChart($('equity-chart'));
  }
  try {
    const data = await getChart(symbol, tf);
    if (loadId !== state.loadId) return;
    const analysis = await runAnalysis(data.bars, { mode: 'full' });
    if (loadId !== state.loadId) return;
    state.data = data;
    state.analysis = analysis;
    renderChartView(data, analysis);
    state.persistentBanner = data.demo
      ? `Live prices for <b>${escapeHtml(symbol)}</b> could not be loaded (${escapeHtml(data.demoReason || 'offline')}). Showing <b>simulated</b> data so you can explore the tools.`
      : data.backfill
        ? `BSE history for <b>${escapeHtml(symbol)}</b> on the data feed starts ${escapeHtml(fmtTime(data.backfill.until))}. The ${data.backfill.bars} earlier bars come from the NSE listing of the same company (prices match within paise; volumes rescaled to BSE's level).`
        : null;
    showBanner(state.persistentBanner);
  } catch (err) {
    if (loadId !== state.loadId) return;
    const twin = twinSymbol(symbol);
    const msg = err instanceof NotFoundError
      ? `No data found for <b>${escapeHtml(symbol)}</b>. Check the symbol: NSE stocks end in <b>.NS</b> (e.g. TCS.NS), BSE in <b>.BO</b>, crypto like <b>BTC-USD</b>.${twin ? ` Try <a href="#/chart/${encodeURIComponent(twin)}/${tf}">${escapeHtml(twin)}</a>.` : ''}`
      : `Could not analyse <b>${escapeHtml(symbol)}</b>: ${escapeHtml(err.message)}${tf === '15m' ? ' (try a longer timeframe)' : ''}`;
    state.persistentBanner = msg;
    showBanner(msg);
    $('sym-name').textContent = symbol;
  } finally {
    if (loadId === state.loadId) $('chart-loading').hidden = true;
  }
}

function renderChartView(data, a) {
  document.title = `${data.symbol} · ${a.signal.label} · Trading Insight`;
  $('sym-name').textContent = data.name && data.name !== data.symbol ? `${data.name}` : data.symbol;
  $('sym-meta').textContent = [data.symbol, data.exchange, data.currency].filter(Boolean).join(' · ');
  $('sym-price').textContent = fmtPrice(a.last.close, data.currency);
  const chg = $('sym-change');
  chg.className = `change ${a.last.change > 0 ? 'tone-up' : a.last.change < 0 ? 'tone-down' : ''}`;
  chg.textContent = `${a.last.change > 0 ? '▲' : a.last.change < 0 ? '▼' : ''} ${fmtPrice(Math.abs(a.last.change), data.currency)} (${fmtPct(a.last.changePct)})`;

  priceChart.setData(data, a);
  updateAlertLines();
  renderSignal($('signal-card'), a, data);
  renderPlan($('plan-card'), a, data);
  renderReasons($('reasons-card'), a);
  renderPatterns($('patterns-card'), a, data, (index) => {
    priceChart.focusIndex(index);
    $('chart').scrollIntoView({ behavior: 'smooth', block: 'center' });
  });
  renderModel($('model-card'), a);
  renderAnalogs($('analogs-card'), a, data);
  renderStats($('stats-card'), a, data);
  const hasBt = renderBacktest($('bt-table'), $('bt-period'), $('bt-note'), a, data);
  $('equity-chart').hidden = !hasBt;
  if (hasBt) equityChart.setData(a.backtests.results);
}

// ---------------------------------------------------------------------------
// Scanner view
// ---------------------------------------------------------------------------
const scanner = new Scanner({
  body: $('scan-body'),
  buys: $('top-buys'),
  sells: $('top-sells'),
  status: $('scan-status'),
  progress: $('scan-progress'),
  honesty: $('honesty-card'),
  table: $('scan-table'),
  onOpen: (symbol) => openSymbol(symbol, state.scanTf),
});

function renderWatchlistChips() {
  const lists = allWatchlists();
  $('watchlist-chips').innerHTML = Object.entries(lists).map(([key, l]) => `
    <button role="tab" data-key="${key}" aria-selected="${key === state.watchlist}">${escapeHtml(l.label)}${key === 'mine' ? ` (${l.symbols.length})` : ''}</button>`).join('');
}

$('watchlist-chips').addEventListener('click', (e) => {
  const b = e.target.closest('button[data-key]');
  if (!b) return;
  state.watchlist = b.dataset.key;
  localStorage.setItem('ti-watchlist-key', state.watchlist);
  runScan();
});
$('scan-tf').addEventListener('change', (e) => { state.scanTf = e.target.value; runScan(); });
$('scan-btn').addEventListener('click', () => runScan());
$('scan-alert-btn').addEventListener('click', () => {
  const lists = allWatchlists();
  const list = lists[state.watchlist] || lists.india;
  const tfName = { '15m': '15-minute', '1h': 'hourly', '1d': 'daily', '1wk': 'weekly' }[state.scanTf];
  if (!list.symbols.length) { toast('This watchlist is empty.'); return; }
  const n = Math.min(list.symbols.length, 60);
  if (!confirm(`Watch the ${tfName} buy/sell signal of ${n} stock${n === 1 ? '' : 's'} in "${list.label}"?

You'll be notified each time one changes (e.g. Hold → Buy). Stocks already watched are skipped.`)) return;
  alerts.bulkSignal(list.symbols.slice(0, 60), state.scanTf);
});

async function runScan() {
  renderWatchlistChips();
  const lists = allWatchlists();
  const list = lists[state.watchlist] || lists.india;
  state.scannedKey = `${state.watchlist}|${state.scanTf}`;
  const btn = $('scan-btn');
  btn.disabled = true;
  try {
    await scanner.scan(list.symbols, state.scanTf);
  } finally {
    btn.disabled = false;
  }
}

// ---------------------------------------------------------------------------
// PWA: service worker + install button
// ---------------------------------------------------------------------------
if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost' || location.hostname === '127.0.0.1')) {
  navigator.serviceWorker.register('/sw.js').catch((err) => console.warn('Service worker registration failed:', err));
}
let deferredInstall = null;
window.addEventListener('beforeinstallprompt', (e) => {
  e.preventDefault();
  deferredInstall = e;
  $('install-btn').hidden = false;
});
$('install-btn').addEventListener('click', async () => {
  if (!deferredInstall) return;
  deferredInstall.prompt();
  await deferredInstall.userChoice;
  deferredInstall = null;
  $('install-btn').hidden = true;
});
window.addEventListener('appinstalled', () => { $('install-btn').hidden = true; });

// ---------------------------------------------------------------------------
// Trading: market strip, portfolio, order ticket
// ---------------------------------------------------------------------------
const ticker = new Ticker($('ticker'), { onOpen: (symbol) => openSymbol(symbol, '1d') });

const portfolio = new Portfolio($('view-trade'), {
  onOpenChart: (symbol) => openSymbol(symbol, state.tf),
  onTrade: (o) => ticket.open(o),
  toast,
});

const ticket = new Ticket({
  dialog: $('ticket'),
  getContext: () => portfolio.context(),
  toast,
  onPlaced: () => portfolio.refresh({ quiet: state.view !== 'trade' }).then(updateHoldingLine),
});

const alerts = new Alerts({
  root: $('view-alerts'),
  dialog: $('alert-dlg'),
  toast,
  onOpenChart: (symbol) => openSymbol(symbol, state.tf),
  getChartContext: chartContext,
  onChange: () => { if (state.view === 'chart') updateAlertLines(); },
});

const updates = new Updates({ button: $('update-btn'), version: $('app-version'), dialog: $('update-dlg'), toast });

// A tapped notification opens its chart (sent by the service worker when the app is already open).
navigator.serviceWorker?.addEventListener('message', (e) => {
  if (e.data?.type === 'open' && typeof e.data.url === 'string' && e.data.url.startsWith('/#/')) navigate(e.data.url.slice(1));
});

function handleKiteReturn(params) {
  const k = params.get('kite');
  if (!k) return;
  history.replaceState(null, '', '#/trade');
  if (k === 'connected') {
    portfolio.broker = 'kite';
    localStorage.setItem('ti-broker', 'kite');
    portfolio.config = null;
    portfolio.refresh();
    toast('Connected to Zerodha. Live orders will ask for confirmation.');
  } else if (k === 'cancelled') toast('Zerodha login was cancelled.');
  else toast(`Zerodha login failed: ${escapeHtml(params.get('msg') || 'unknown error')}`);
}

// ---------------------------------------------------------------------------
buildToggles();
renderWatchlistChips();
document.querySelector('.tabs a[data-view="chart"]').href = `#/chart/${encodeURIComponent(state.symbol)}/${state.tf}`;
if (!location.hash) location.replace('#/scanner');
route();
ticker.start();
alerts.start();
updates.start();
