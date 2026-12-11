// Promise wrapper around the analysis worker, with a main-thread fallback.
import { analyze, summarizeForScan } from './analysis/engine.js';

let worker = null;
let seq = 0;
const pending = new Map();

function getWorker() {
  if (worker === false) return null;
  if (worker) return worker;
  try {
    worker = new Worker(new URL('./worker.js', import.meta.url), { type: 'module' });
    worker.onmessage = (e) => {
      const p = pending.get(e.data.id);
      if (!p) return;
      pending.delete(e.data.id);
      if (e.data.error) p.reject(new Error(e.data.error));
      else p.resolve(e.data.result);
    };
    worker.onerror = (e) => {
      console.warn('Analysis worker failed, using main thread:', e.message);
      worker = false;
      for (const [, p] of pending) p.fallback();
      pending.clear();
    };
    return worker;
  } catch {
    worker = false;
    return null;
  }
}

function runLocal(bars, mode, opts) {
  const a = analyze(bars, opts);
  return mode === 'summary' ? summarizeForScan(a) : a;
}

export function runAnalysis(bars, { mode = 'full', opts = {} } = {}) {
  const w = getWorker();
  if (!w) return Promise.resolve().then(() => runLocal(bars, mode, opts));
  return new Promise((resolve, reject) => {
    const id = ++seq;
    pending.set(id, {
      resolve,
      reject,
      fallback: () => { try { resolve(runLocal(bars, mode, opts)); } catch (err) { reject(err); } },
    });
    w.postMessage({ id, bars, mode, opts });
  });
}
