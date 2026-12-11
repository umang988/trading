// Runs the analysis engine off the main thread.
import { analyze, summarizeForScan } from './analysis/engine.js';

self.onmessage = (e) => {
  const { id, bars, mode, opts } = e.data;
  try {
    const a = analyze(bars, opts || {});
    self.postMessage({ id, result: mode === 'summary' ? summarizeForScan(a) : a });
  } catch (err) {
    self.postMessage({ id, error: err.message || String(err) });
  }
};
