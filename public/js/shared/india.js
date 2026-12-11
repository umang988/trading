// Indian equity market helpers shared by the browser, the server and the tests:
// NSE/BSE session clock (IST, no daylight saving) and symbol mapping between
// Yahoo Finance (RELIANCE.NS / RELIANCE.BO) and broker style (NSE:RELIANCE).

export const IST_OFFSET_MS = 330 * 60_000; // UTC+05:30
export const PRE_OPEN = 9 * 60; //        09:00 pre-open order entry
export const OPEN = 9 * 60 + 15; //       09:15 continuous trading
export const MIS_CUTOFF = 15 * 60 + 20; // 15:20 intraday square-off
export const CLOSE = 15 * 60 + 30; //     15:30 close

const pad = (n) => String(n).padStart(2, '0');

/** Wall-clock parts of a timestamp in IST. */
export function istClock(ms = Date.now()) {
  const d = new Date(ms + IST_OFFSET_MS);
  const minutes = d.getUTCHours() * 60 + d.getUTCMinutes();
  return {
    dateKey: d.toISOString().slice(0, 10),
    dow: d.getUTCDay(),
    minutes,
    hhmm: `${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}`,
  };
}

/** Epoch ms of an IST wall-clock time on a YYYY-MM-DD date. */
export const istTime = (dateKey, minutes) =>
  Date.parse(`${dateKey}T${pad(Math.floor(minutes / 60))}:${pad(minutes % 60)}:00+05:30`);

const addDays = (dateKey, n) => new Date(Date.parse(`${dateKey}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
const dowOf = (dateKey) => new Date(`${dateKey}T00:00:00Z`).getUTCDay();

export function isTradingDay(dateKey, holidays = []) {
  const dow = dowOf(dateKey);
  return dow !== 0 && dow !== 6 && !holidays.includes(dateKey);
}

/** The trading date an order placed at `ms` is for: today until the close, else the next trading day. */
export function sessionDateFor(ms = Date.now(), holidays = []) {
  const c = istClock(ms);
  if (isTradingDay(c.dateKey, holidays) && c.minutes < CLOSE) return c.dateKey;
  return nextTradingDay(c.dateKey, holidays);
}

export function nextTradingDay(dateKey, holidays = []) {
  let d = addDays(dateKey, 1);
  for (let i = 0; i < 15 && !isTradingDay(d, holidays); i++) d = addDays(d, 1);
  return d;
}

const DAY_NAME = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

/**
 * NSE/BSE cash-market phase from the clock alone. Exchange holidays are only known
 * if passed in; callers can also mark a day closed when prices stop updating.
 */
export function marketPhase(ms = Date.now(), holidays = []) {
  const c = istClock(ms);
  const tradingDay = isTradingDay(c.dateKey, holidays);
  let phase = 'closed';
  if (tradingDay && c.minutes >= OPEN && c.minutes < CLOSE) phase = 'open';
  else if (tradingDay && c.minutes >= PRE_OPEN && c.minutes < OPEN) phase = 'pre-open';
  const next = tradingDay && c.minutes < OPEN ? c.dateKey : nextTradingDay(c.dateKey, holidays);
  const nextOpenMs = istTime(next, OPEN);
  const nextLabel = next === c.dateKey ? 'today 09:15' : next === addDays(c.dateKey, 1) ? 'tomorrow 09:15' : `${DAY_NAME[dowOf(next)]} 09:15`;
  let label = 'Open';
  if (phase === 'pre-open') label = 'Pre-open';
  else if (phase === 'closed') label = !tradingDay ? (c.dow === 0 || c.dow === 6 ? 'Closed · weekend' : 'Closed · holiday') : 'Closed';
  return {
    phase,
    isOpen: phase === 'open',
    label,
    nextOpenLabel: phase === 'open' ? null : `Opens ${nextLabel}`,
    nextOpenMs,
    closeMs: tradingDay ? istTime(c.dateKey, CLOSE) : null,
    afterMisCutoff: phase === 'open' && c.minutes >= MIS_CUTOFF,
    tradingDay,
    ...c,
  };
}

/**
 * Did the exchange trade today? `lastTradeMs` is the time of the latest price of a
 * liquid instrument (e.g. NIFTY 50). If it is still from an earlier day well after
 * the open, today is almost certainly an exchange holiday.
 */
export function looksLikeHoliday(ms, lastTradeMs) {
  const m = marketPhase(ms);
  if (!m.isOpen || !lastTradeMs) return false;
  return m.minutes > OPEN + 20 && istClock(lastTradeMs).dateKey !== m.dateKey;
}

// ---------------------------------------------------------------------------
// Symbols
// ---------------------------------------------------------------------------

const SUFFIX = { NS: 'NSE', BO: 'BSE' };

/** 'RELIANCE.NS' -> { exchange: 'NSE', tradingsymbol: 'RELIANCE' }; null if not an Indian listing. */
export function parseIndian(symbol) {
  const m = /^([A-Z0-9&\-_]+)\.(NS|BO)$/i.exec(String(symbol || '').trim());
  if (!m) return null;
  return { exchange: SUFFIX[m[2].toUpperCase()], tradingsymbol: m[1].toUpperCase() };
}

export const yahooSymbol = (exchange, tradingsymbol) =>
  `${String(tradingsymbol).toUpperCase()}.${exchange === 'BSE' ? 'BO' : 'NS'}`;

/** RELIANCE.NS <-> RELIANCE.BO */
export function twinSymbol(symbol) {
  const p = parseIndian(symbol);
  if (!p) return null;
  return yahooSymbol(p.exchange === 'NSE' ? 'BSE' : 'NSE', p.tradingsymbol);
}

export const isTradable = (symbol) => parseIndian(symbol) !== null;

/** Exchange label for a Yahoo symbol or exchange name. */
export function exchangeLabel(symbol, exchangeName = '') {
  const p = parseIndian(symbol);
  if (p) return p.exchange;
  if (/^\^(NSE|CNX|INDIAVIX)/i.test(symbol) || exchangeName === 'NSI') return 'NSE';
  if (/^\^BSE/i.test(symbol)) return 'BSE';
  return exchangeName === 'Bombay' ? 'BSE' : exchangeName;
}
