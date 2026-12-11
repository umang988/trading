// HTTP routes for app updates:
//   GET  /api/update          this version, the newest release and how an update is going
//   POST /api/update/check    look on GitHub now
//   POST /api/update/install  install the newest release and restart
//
// Installing replaces the server's code, so it follows the same rule as live trading:
// with APP_PIN set it needs the PIN, and without one only a browser on this computer may
// ask for it (not other devices on the network, nor anything through a tunnel or proxy).

import { githubReleases } from './releases.js';
import { gitInstaller } from './installer.js';
import { createUpdater } from './updater.js';
import { isLocalRequest } from '../auth.js';

export function createUpdates({
  root, version, repo, pinOk, supervised, restart, env = process.env,
  releases = githubReleases(repo),
  installer = gitInstaller({ root, repoUrl: `https://github.com/${repo}.git` }),
  updater = createUpdater({ version, releases, installer, supervised, restart }),
}) {
  const pin = String(env.APP_PIN || '');
  const allowed = (req) => (pin.length > 0 ? pinOk(req) : isLocalRequest(req));

  async function view(req) {
    const s = updater.status();
    return {
      ...s,
      /** Whether this copy can install updates by itself, and if not why (only worked out when there is one). */
      install: s.status === 'available' ? await updater.ready() : null,
      /** Whether this browser may start an update. */
      allowed: allowed(req),
      pinRequired: pin.length > 0,
    };
  }

  /** Returns true when the request was handled. */
  async function handle(req, res, url, { sendJson }) {
    const p = url.pathname;
    if (p !== '/api/update' && !p.startsWith('/api/update/')) return false;

    if (p === '/api/update' && req.method === 'GET') {
      sendJson(res, 200, await view(req));
      return true;
    }
    if (p === '/api/update/check' && req.method === 'POST') {
      await updater.check({ manual: true });
      sendJson(res, 200, await view(req));
      return true;
    }
    if (p === '/api/update/install' && req.method === 'POST') {
      if (!allowed(req)) {
        if (pin.length > 0) sendJson(res, 401, { error: 'Enter the app PIN on the Trade screen to update the app.', code: 'PIN' });
        else sendJson(res, 403, { error: 'Only a browser on the computer running the server can update it. To update from another device, set APP_PIN on the server and restart it.' });
        return true;
      }
      await updater.install();
      sendJson(res, 202, await view(req));
      return true;
    }
    throw Object.assign(new Error('Not found'), { status: 404 });
  }

  updater.start();
  return handle;
}
