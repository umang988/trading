// Installs a release into this copy of the app with git: fetch the release's tag from
// GitHub, fast-forward to it, and run npm install when the packages changed. Saved data
// (data/) and node_modules are not tracked by git, so they are left alone.

import { execFile, exec } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';

const lastLine = (s) => String(s || '').trim().split(/\r?\n/).filter(Boolean).pop() || '';

function gitRunner(cwd) {
  return (args) => new Promise((resolve, reject) => {
    execFile('git', args, {
      cwd,
      windowsHide: true,
      timeout: 120_000,
      maxBuffer: 4 * 1024 * 1024,
      // Never stop to ask for a password: the repository is public.
      env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
    }, (err, stdout, stderr) => {
      if (err) reject(Object.assign(new Error(lastLine(stderr) || err.message), { code: err.code }));
      else resolve(stdout);
    });
  });
}

function npmInstall(cwd) {
  // A fixed command line through the shell, so npm.cmd also runs on Windows.
  return () => new Promise((resolve, reject) => {
    exec('npm install --omit=dev --no-audit --no-fund', { cwd, windowsHide: true, timeout: 10 * 60_000, maxBuffer: 16 * 1024 * 1024 }, (err, _stdout, stderr) => {
      if (err) reject(new Error(lastLine(stderr) || err.message));
      else resolve();
    });
  });
}

/**
 * Updates the git checkout at `root` to a release of `repoUrl`.
 * `git` and `npm` can be replaced in tests.
 */
export function gitInstaller({ root, repoUrl, git = gitRunner(root), npm = npmInstall(root) }) {
  async function ready() {
    if (!existsSync(path.join(root, '.git'))) {
      return { ok: false, reason: "This copy of the app wasn't installed with git clone, so it can't update itself." };
    }
    let changes;
    try {
      changes = await git(['status', '--porcelain', '--untracked-files=no']);
    } catch (err) {
      return { ok: false, reason: `git isn't working in the app's folder (${err.message}).` };
    }
    if (changes.trim()) {
      return { ok: false, reason: "The app's folder has changes that aren't committed, so it can't update itself. Commit or undo them first." };
    }
    return { ok: true, reason: null };
  }

  /** Moves this copy to release `version`; `onStep` gets a line for the screen at each step. */
  async function install(version, onStep = () => {}) {
    const check = await ready();
    if (!check.ok) throw new Error(check.reason);
    const tag = `v${version}`;
    const target = `${tag}^{commit}`;
    const before = (await git(['rev-parse', 'HEAD'])).trim();

    onStep(`Downloading ${version} from GitHub…`);
    try {
      await git(['fetch', '--quiet', '--no-tags', repoUrl, 'tag', tag]);
    } catch (err) {
      throw new Error(`Couldn't download ${version} from GitHub (${err.message}).`);
    }
    try {
      await git(['merge-base', '--is-ancestor', 'HEAD', target]);
    } catch {
      throw new Error(`This copy has commits that aren't in ${version}, so it can't move to it by itself. Update it with git pull.`);
    }

    onStep(`Installing ${version}…`);
    await git(['merge', '--ff-only', '--quiet', target]);
    const changed = (await git(['diff', '--name-only', before, 'HEAD', '--', 'package.json', 'package-lock.json'])).trim();
    if (changed) {
      onStep('Installing packages…');
      try {
        await npm();
      } catch (err) {
        await git(['reset', '--quiet', '--keep', before]).catch(() => {});
        throw new Error(`Couldn't install the packages ${version} needs (${err.message}), so the update was undone. If the app misbehaves, run npm install in its folder.`);
      }
    }
  }

  return { ready, install };
}
