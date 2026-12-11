import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { repoSlug, parseRelease, isNewer, githubReleases } from '../server/update/releases.js';
import { createUpdater } from '../server/update/updater.js';
import { createUpdates } from '../server/update/routes.js';
import { gitInstaller } from '../server/update/installer.js';
import { pinChecker } from '../server/auth.js';
import { notesHtml } from '../public/js/ui/updates.js';

const quiet = { log() {}, warn() {} };
const tick = () => new Promise((r) => setImmediate(r));

test('repository URL to owner/name', () => {
  assert.equal(repoSlug('https://github.com/umang988/trading.git'), 'umang988/trading');
  assert.equal(repoSlug('git@github.com:umang988/trading.git'), 'umang988/trading');
  assert.equal(repoSlug('https://github.com/umang988/trading'), 'umang988/trading');
  assert.equal(repoSlug('https://gitlab.com/x/y.git'), null);
});

test('release JSON from GitHub', () => {
  const r = parseRelease({
    tag_name: 'v1.2.0', name: 'Trading Insight 1.2.0', body: '### Added\r\n- Thing\r\n',
    html_url: 'https://github.com/umang988/trading/releases/tag/v1.2.0', published_at: '2026-12-11T10:00:00Z',
  });
  assert.deepEqual(r, {
    version: '1.2.0', name: 'Trading Insight 1.2.0', notes: '### Added\n- Thing',
    url: 'https://github.com/umang988/trading/releases/tag/v1.2.0', publishedAt: '2026-12-11T10:00:00Z',
  });
  assert.equal(parseRelease({ tag_name: 'nightly' }), null);
  assert.equal(parseRelease({ tag_name: null }), null);
  assert.equal(parseRelease(JSON.stringify({ tag_name: '2.0', body: null })).notes, '');
});

test('version order', () => {
  assert.equal(isNewer('1.10.0', '1.9.2'), true);
  assert.equal(isNewer('1.1.0', '1.1.0'), false);
  assert.equal(isNewer('1.1', '1.1.0'), false);
  assert.equal(isNewer('v2.0.0', '1.99.99'), true);
  assert.equal(isNewer('1.0.9', '1.1.0'), false);
});

test('GitHub client: latest release, nothing published, unreachable', async () => {
  const answer = (status, body) => async () => ({ status, ok: status < 300, json: async () => body });
  assert.equal((await githubReleases('a/b', { fetch: answer(200, { tag_name: 'v3.0.0' }) }).latest()).version, '3.0.0');
  assert.equal(await githubReleases('a/b', { fetch: answer(404, {}) }).latest(), null);
  await assert.rejects(githubReleases('a/b', { fetch: answer(403, {}) }).latest(), /403/);
});

// ---------------------------------------------------------------------------
// Updater

function fakes({ latest = { version: '1.1.0', notes: '' }, ready = { ok: true, reason: null }, installError = null } = {}) {
  const calls = { install: [], restart: 0 };
  return {
    calls,
    releases: { latest: async () => { if (latest instanceof Error) throw latest; return latest; } },
    installer: {
      ready: async () => ready,
      install: async (version, onStep) => { calls.install.push(version); onStep('Downloading…'); if (installError) throw installError; },
    },
    restart: () => { calls.restart++; },
  };
}

test('updater: finds a newer release, installs it and restarts', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const f = fakes();
  const u = createUpdater({ version: '1.0.0', ...f, supervised: true, log: quiet });
  assert.equal(u.status().status, 'idle');
  await u.check();
  assert.equal(u.status().status, 'available');
  assert.equal(u.status().latest.version, '1.1.0');
  await u.install();
  await tick();
  assert.deepEqual(f.calls.install, ['1.1.0']);
  assert.equal(u.status().status, 'restarting');
  assert.equal(f.calls.restart, 0, 'restarts only after the answer went out');
  t.mock.timers.tick(300);
  assert.equal(f.calls.restart, 1);
  await assert.rejects(u.install(), /already under way/);
});

test('updater: started without npm start, so the user restarts', async () => {
  const f = fakes();
  const u = createUpdater({ version: '1.0.0', ...f, supervised: false, log: quiet });
  await u.check();
  await u.install();
  await tick();
  assert.equal(u.status().status, 'restart-needed');
  assert.equal(u.status().installed, '1.1.0');
  assert.equal(f.calls.restart, 0);
});

test('updater: up to date, nothing published, GitHub unreachable', async () => {
  const same = createUpdater({ version: '1.1.0', ...fakes(), log: quiet });
  await same.check();
  assert.equal(same.status().status, 'up-to-date');
  await assert.rejects(same.install(), /no new version/);

  const none = createUpdater({ version: '1.0.0', ...fakes({ latest: null }), log: quiet });
  await none.check();
  assert.equal(none.status().status, 'up-to-date');

  const offline = createUpdater({ version: '1.0.0', ...fakes({ latest: new Error('ENOTFOUND') }), log: quiet });
  await offline.check();
  assert.equal(offline.status().status, 'failed');
  assert.match(offline.status().error, /Couldn't reach GitHub/);
});

test('updater: a failed install can be tried again, and a copy that cannot update says why', async () => {
  const f = fakes({ installError: new Error('network down') });
  const u = createUpdater({ version: '1.0.0', ...f, supervised: true, log: quiet });
  await u.check();
  await u.install();
  await tick();
  assert.equal(u.status().status, 'available');
  assert.equal(u.status().error, 'network down');

  const dirty = createUpdater({ version: '1.0.0', ...fakes({ ready: { ok: false, reason: 'Uncommitted changes.' } }), log: quiet });
  await dirty.check();
  await assert.rejects(dirty.install(), (err) => err.status === 409 && /Uncommitted/.test(err.message));
  assert.equal(dirty.status().status, 'available');
});

test('updater: looks on GitHub at most every 30 s when asked, and every few hours by itself', async () => {
  let now = 0;
  let asked = 0;
  const u = createUpdater({
    version: '1.0.0', supervised: true, log: quiet, now: () => now,
    releases: { latest: async () => { asked++; return null; } }, installer: fakes().installer, restart() {},
  });
  await u.check();
  await u.check({ manual: true });
  assert.equal(asked, 1);
  now += 31_000;
  await u.check();
  assert.equal(asked, 1, 'automatic checks wait hours');
  await u.check({ manual: true });
  assert.equal(asked, 2);
});

// ---------------------------------------------------------------------------
// Routes: who may update

const req = (remoteAddress, headers = {}, method = 'GET') => ({ socket: { remoteAddress }, headers, method });

async function call(handle, r, pathname) {
  let out = null;
  await handle(r, {}, new URL(`http://x${pathname}`), { sendJson: (_res, status, body) => { out = { status, body }; } });
  return out;
}

function routes(env = {}) {
  const f = fakes();
  const handle = createUpdates({
    pinOk: pinChecker(env.APP_PIN || ''), env,
    updater: createUpdater({ version: '1.0.0', ...f, supervised: true, log: quiet }),
  });
  return { handle, f };
}

test('only this computer, or someone with the PIN, can install an update', async () => {
  const { handle, f } = routes();
  const status = await call(handle, req('192.168.1.20'), '/api/update');
  assert.equal(status.status, 200);
  assert.equal(status.body.version, '1.0.0');
  assert.equal(status.body.allowed, false);

  await call(handle, req('127.0.0.1', {}, 'POST'), '/api/update/check');
  assert.equal((await call(handle, req('192.168.1.20', {}, 'POST'), '/api/update/install')).status, 403, 'phone on the Wi-Fi');
  assert.equal((await call(handle, req('127.0.0.1', { 'x-forwarded-for': '203.0.113.9' }, 'POST'), '/api/update/install')).status, 403, 'tunnel');
  assert.equal(f.calls.install.length, 0);
  const local = await call(handle, req('127.0.0.1', {}, 'POST'), '/api/update/install');
  assert.equal(local.status, 202);
  assert.ok(['installing', 'restarting'].includes(local.body.status), local.body.status);
  assert.equal(f.calls.install.length, 1);

  const withPin = routes({ APP_PIN: '2468' });
  await call(withPin.handle, req('127.0.0.1', {}, 'POST'), '/api/update/check');
  assert.equal((await call(withPin.handle, req('127.0.0.1', {}, 'POST'), '/api/update/install')).status, 401, 'PIN set: needed even here');
  const viaTunnel = await call(withPin.handle, req('127.0.0.1', { 'x-forwarded-for': '203.0.113.9', 'x-app-pin': '2468' }, 'POST'), '/api/update/install');
  assert.equal(viaTunnel.status, 202);
});

// ---------------------------------------------------------------------------
// Installing with real git, from a local stand-in for the GitHub repository

const GIT_ID = ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', '-c', 'init.defaultBranch=main', '-c', 'core.autocrlf=false'];
const git = (cwd, ...args) => execFileSync('git', [...GIT_ID, ...args], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();

async function release(dir, version, files) {
  for (const [name, text] of Object.entries(files)) await writeFile(path.join(dir, name), text);
  git(dir, 'add', '-A');
  git(dir, 'commit', '-q', '-m', `Release v${version}`);
  git(dir, 'tag', '-a', `v${version}`, '-m', `v${version}`);
  return git(dir, 'rev-parse', 'HEAD');
}

async function setup() {
  const tmp = await mkdtemp(path.join(os.tmpdir(), 'ti-update-'));
  const dev = path.join(tmp, 'dev');
  const hub = path.join(tmp, 'hub.git');
  const app = path.join(tmp, 'app');
  git(tmp, 'init', '-q', dev);
  await release(dev, '1.0.0', { 'package.json': '{"version":"1.0.0"}\n', 'server.js': 'one\n' });
  git(tmp, 'clone', '-q', '--bare', dev, hub);
  git(tmp, 'clone', '-q', hub, app);
  const publish = async (version, files) => {
    const sha = await release(dev, version, files);
    git(dev, 'push', '-q', hub, 'main', `v${version}`);
    return sha;
  };
  let npmRuns = 0;
  let npmFails = false;
  const installer = gitInstaller({
    root: app, repoUrl: hub,
    npm: async () => { npmRuns++; if (npmFails) throw new Error('npm exploded'); },
  });
  return {
    tmp, app, publish, installer,
    npm: { get runs() { return npmRuns; }, fail() { npmFails = true; } },
  };
}

test('installer: moves a clean clone to the release, running npm only when packages change', async (t) => {
  const s = await setup();
  t.after(() => rm(s.tmp, { recursive: true, force: true }));
  assert.deepEqual(await s.installer.ready(), { ok: true, reason: null });

  const v110 = await s.publish('1.1.0', { 'server.js': 'two\n' });
  const steps = [];
  await s.installer.install('1.1.0', (x) => steps.push(x));
  assert.equal(git(s.app, 'rev-parse', 'HEAD'), v110);
  assert.equal(git(s.app, 'branch', '--show-current'), 'main', 'still on its branch');
  assert.equal(s.npm.runs, 0);
  assert.deepEqual(steps, ['Downloading 1.1.0 from GitHub…', 'Installing 1.1.0…']);

  const v120 = await s.publish('1.2.0', { 'package.json': '{"version":"1.2.0"}\n' });
  await s.installer.install('1.2.0');
  assert.equal(git(s.app, 'rev-parse', 'HEAD'), v120);
  assert.equal(s.npm.runs, 1);
});

test('installer: refuses uncommitted changes and its own commits, and undoes a failed npm install', async (t) => {
  const s = await setup();
  t.after(() => rm(s.tmp, { recursive: true, force: true }));
  await s.publish('1.1.0', { 'package.json': '{"version":"1.1.0"}\n' });

  await writeFile(path.join(s.app, 'server.js'), 'edited\n');
  assert.equal((await s.installer.ready()).ok, false);
  await assert.rejects(s.installer.install('1.1.0'), /changes that aren't committed/);
  git(s.app, 'checkout', '-q', '--', 'server.js');

  const before = git(s.app, 'rev-parse', 'HEAD');
  s.npm.fail();
  await assert.rejects(s.installer.install('1.1.0'), /update was undone/);
  assert.equal(git(s.app, 'rev-parse', 'HEAD'), before);
  assert.equal((await s.installer.ready()).ok, true, 'left clean');

  await writeFile(path.join(s.app, 'mine.txt'), 'local work\n');
  git(s.app, 'add', 'mine.txt');
  git(s.app, 'commit', '-q', '-m', 'local');
  await assert.rejects(s.installer.install('1.1.0'), /commits that aren't in 1\.1\.0/);

  await assert.rejects(s.installer.install('9.9.9'), /Couldn't download 9\.9\.9/);
});

test('installer: a copy without git cannot update itself', async (t) => {
  const tmp = await mkdtemp(path.join(os.tmpdir(), 'ti-nogit-'));
  t.after(() => rm(tmp, { recursive: true, force: true }));
  const r = await gitInstaller({ root: tmp, repoUrl: 'x' }).ready();
  assert.equal(r.ok, false);
  assert.match(r.reason, /git clone/);
});

test('release notes as HTML', () => {
  assert.equal(
    notesHtml('### Added\n- **Update** button <now>\n- See [docs](https://x)\n\nRun `npm start`.'),
    '<h3>Added</h3><ul><li><b>Update</b> button &lt;now&gt;</li><li>See docs</li></ul><p>Run <code>npm start</code>.</p>',
  );
});
