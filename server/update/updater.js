// Where looking for, and installing, a new version of the app has got to. One per server:
// it looks on GitHub at start and every few hours, and installs when someone asks from the app.
//
// status: 'idle' → 'up-to-date' | 'available' | 'failed' (after each look on GitHub)
//         'available' → 'installing' → 'restarting' (npm start brings the server back)
//                                    | 'restart-needed' (started some other way: restart it yourself)
//                                    | 'available' again, with `error`, when the install failed

import { isNewer } from './releases.js';

/** Exit code that asks scripts/run.js to start the server again, on the new version. */
export const RESTART_EXIT_CODE = 75;

const RECHECK_MS = 6 * 60 * 60_000;
const MANUAL_MIN_GAP_MS = 30_000;
const READY_TTL_MS = 30_000;

export function createUpdater({ version, releases, installer, supervised, restart, log = console, now = Date.now }) {
  const s = { status: 'idle', latest: null, checkedAt: null, step: null, error: null, installed: null };
  let checking = null;
  let readyCache = null;

  const busy = () => ['installing', 'restarting', 'restart-needed'].includes(s.status);

  /** Looks on GitHub, unless it looked recently. `manual`: someone pressed Check for updates. */
  function check({ manual = false } = {}) {
    if (checking) return checking;
    if (busy()) return Promise.resolve();
    const age = s.checkedAt === null ? Infinity : now() - s.checkedAt;
    if (age < (manual ? MANUAL_MIN_GAP_MS : RECHECK_MS - 60_000) && s.status !== 'failed') return Promise.resolve();
    checking = (async () => {
      try {
        const latest = await releases.latest();
        s.latest = latest;
        s.status = latest && isNewer(latest.version, version) ? 'available' : 'up-to-date';
        s.error = null;
      } catch (err) {
        s.status = 'failed';
        s.error = "Couldn't reach GitHub to look for a new version. Check the internet connection, then try again.";
        log.warn?.(`[update] check failed: ${err.message}`);
      } finally {
        s.checkedAt = now();
        readyCache = null;
        checking = null;
      }
    })();
    return checking;
  }

  /** Whether this copy can install updates by itself (cached briefly: it runs git). */
  async function ready() {
    if (!readyCache || now() - readyCache.at > READY_TTL_MS) {
      readyCache = { at: now(), result: installer.ready() };
    }
    return readyCache.result;
  }

  /** Starts installing the available release; the screen follows along through status(). */
  async function install() {
    if (s.status !== 'available') {
      throw Object.assign(new Error(busy() ? 'An update is already under way.' : 'There is no new version to install.'), { status: 409 });
    }
    readyCache = null;
    const r = await ready();
    if (!r.ok) throw Object.assign(new Error(r.reason), { status: 409 });
    const target = s.latest.version;
    Object.assign(s, { status: 'installing', step: 'Starting…', error: null });
    log.log?.(`[update] installing ${target}`);
    (async () => {
      try {
        await installer.install(target, (step) => { s.step = step; });
        s.installed = target;
        if (supervised) {
          Object.assign(s, { status: 'restarting', step: 'Restarting the server…' });
          log.log?.(`[update] ${target} installed, restarting`);
          setTimeout(restart, 300);
        } else {
          Object.assign(s, { status: 'restart-needed', step: null });
          log.log?.(`[update] ${target} installed. Restart the server to start using it.`);
        }
      } catch (err) {
        Object.assign(s, { status: 'available', step: null, error: err.message });
        readyCache = null;
        log.warn?.(`[update] install failed: ${err.message}`);
      }
    })();
  }

  function status() {
    return {
      version,
      status: s.status,
      latest: s.latest,
      checkedAt: s.checkedAt,
      step: s.step,
      error: s.error,
      installed: s.installed,
      /** npm start brings the server back by itself after an update. */
      restarts: Boolean(supervised),
    };
  }

  function start() {
    setTimeout(() => check(), 15_000).unref();
    setInterval(() => check(), RECHECK_MS).unref();
  }

  return { check, install, ready, status, start };
}
