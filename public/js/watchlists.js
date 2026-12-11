// Preset watchlists + the user's own list (stored in localStorage).

export const PRESETS = {
  india: {
    label: 'NSE · NIFTY leaders',
    symbols: [
      'RELIANCE.NS', 'TCS.NS', 'HDFCBANK.NS', 'ICICIBANK.NS', 'INFY.NS', 'BHARTIARTL.NS', 'ITC.NS', 'SBIN.NS',
      'LT.NS', 'HINDUNILVR.NS', 'KOTAKBANK.NS', 'AXISBANK.NS', 'BAJFINANCE.NS', 'MARUTI.NS', 'SUNPHARMA.NS',
      'TITAN.NS', 'ASIANPAINT.NS', 'NTPC.NS', 'M&M.NS', 'TATASTEEL.NS', 'HCLTECH.NS', 'ULTRACEMCO.NS', 'WIPRO.NS', 'POWERGRID.NS',
    ],
  },
  bse: {
    label: 'BSE · SENSEX leaders',
    symbols: [
      'RELIANCE.BO', 'HDFCBANK.BO', 'ICICIBANK.BO', 'INFY.BO', 'TCS.BO', 'BHARTIARTL.BO', 'ITC.BO', 'SBIN.BO',
      'LT.BO', 'HINDUNILVR.BO', 'KOTAKBANK.BO', 'AXISBANK.BO', 'BAJFINANCE.BO', 'MARUTI.BO', 'SUNPHARMA.BO',
      'TITAN.BO', 'ASIANPAINT.BO', 'NTPC.BO', 'M&M.BO', 'TATASTEEL.BO', 'ULTRACEMCO.BO', 'ADANIPORTS.BO',
    ],
  },
  us: {
    label: 'US large caps',
    symbols: ['AAPL', 'MSFT', 'NVDA', 'AMZN', 'GOOGL', 'META', 'TSLA', 'AVGO', 'JPM', 'V', 'NFLX', 'AMD', 'COST', 'XOM', 'LLY', 'WMT'],
  },
  indices: {
    label: 'Indices & commodities',
    symbols: ['^NSEI', '^BSESN', '^NSEBANK', '^CNXIT', '^NSEMDCP50', '^GSPC', '^IXIC', '^DJI', '^FTSE', '^N225', 'GC=F', 'SI=F', 'CL=F', 'INR=X'],
  },
  crypto: {
    label: 'Crypto',
    symbols: ['BTC-USD', 'ETH-USD', 'SOL-USD', 'BNB-USD', 'XRP-USD', 'ADA-USD', 'DOGE-USD', 'AVAX-USD', 'LINK-USD', 'DOT-USD'],
  },
};

const KEY = 'ti-watchlist';

export function getMyList() {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) || '[]');
    return Array.isArray(v) ? v.filter((s) => typeof s === 'string') : [];
  } catch {
    return [];
  }
}

export function setMyList(list) {
  localStorage.setItem(KEY, JSON.stringify([...new Set(list)]));
}

export function toggleInMyList(symbol) {
  const list = getMyList();
  const has = list.includes(symbol);
  setMyList(has ? list.filter((s) => s !== symbol) : [...list, symbol]);
  return !has;
}

export function allWatchlists() {
  return {
    ...PRESETS,
    mine: { label: '★ My watchlist', symbols: getMyList() },
  };
}

// Offline search fallback.
export const KNOWN_SYMBOLS = [...new Set(Object.values(PRESETS).flatMap((p) => p.symbols))];
