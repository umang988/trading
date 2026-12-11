// Estimated statutory charges + brokerage for an Indian cash-equity trade, as
// charged by a typical discount broker (zero-brokerage delivery, flat-capped
// intraday). Rates change: treat the result as an estimate, not a contract note.

export const RATES = {
  brokerageIntradayPct: 0.0003, // 0.03 %
  brokerageIntradayCap: 20, // ₹20 per executed order
  sttDelivery: 0.001, // 0.1 % on buy and sell
  sttIntradaySell: 0.00025, // 0.025 % on the sell side
  exchangeTxn: { NSE: 0.0000297, BSE: 0.0000375 },
  sebiPerCrore: 10,
  stampDeliveryBuy: 0.00015,
  stampIntradayBuy: 0.00003,
  gst: 0.18, // on brokerage + exchange + SEBI charges
  dpPerSell: 15.93, // depository charge per scrip on a delivery sell (incl. GST)
};

const r2 = (v) => Math.round(v * 100) / 100;

/**
 * @param {{exchange?:'NSE'|'BSE', product?:'CNC'|'MIS', side?:'BUY'|'SELL', qty:number, price:number}} t
 */
export function estimateCharges({ exchange = 'NSE', product = 'CNC', side = 'BUY', qty, price }) {
  const turnover = Math.max(0, qty * price);
  const intraday = product === 'MIS';
  const buy = side === 'BUY';
  const brokerage = intraday ? Math.min(RATES.brokerageIntradayCap, turnover * RATES.brokerageIntradayPct) : 0;
  const stt = intraday ? (buy ? 0 : turnover * RATES.sttIntradaySell) : turnover * RATES.sttDelivery;
  const exchangeTxn = turnover * (RATES.exchangeTxn[exchange] ?? RATES.exchangeTxn.NSE);
  const sebi = (turnover * RATES.sebiPerCrore) / 1e7;
  const stamp = buy ? turnover * (intraday ? RATES.stampIntradayBuy : RATES.stampDeliveryBuy) : 0;
  const gst = RATES.gst * (brokerage + exchangeTxn + sebi);
  const dp = !intraday && !buy && turnover > 0 ? RATES.dpPerSell : 0;
  const parts = { brokerage, stt, exchangeTxn, sebi, stamp, gst, dp };
  const total = Object.values(parts).reduce((s, v) => s + v, 0);
  return { turnover: r2(turnover), ...Object.fromEntries(Object.entries(parts).map(([k, v]) => [k, r2(v)])), total: r2(total) };
}

export const CHARGE_LABELS = {
  brokerage: 'Brokerage',
  stt: 'STT',
  exchangeTxn: 'Exchange transaction',
  sebi: 'SEBI fee',
  stamp: 'Stamp duty',
  gst: 'GST',
  dp: 'DP charge',
};
