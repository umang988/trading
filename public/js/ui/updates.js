// App version and updates. The footer shows the version this window runs, with Check for
// updates. When GitHub has a newer release, Update available in the top bar opens what's new,
// and Update now has the server install it and restart: this window reloads once the new
// version answers. Windows still running older code than the server (another tab, a phone)
// are offered Reload instead.

import { getUpdate, checkUpdate, installUpdate } from '../trade-api.js';
import { escapeHtml } from '../format.js';

const POLL_MS = 15 * 60_000;
const FOLLOW_EVERY_MS = 1000;
const COME_BACK_WITHIN_MS = 3 * 60_000;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Release notes (the version's CHANGELOG section, in Markdown) as simple HTML. */
export function notesHtml(markdown) {
  const inline = (t) => escapeHtml(t)
    .replace(/\[([^\]]+)]\([^)]*\)/g, '$1')
    .replace(/\*\*([^*]+)\*\*/g, '<b>$1</b>')
    .replace(/`([^`]+)`/g, '<code>$1</code>');
  const out = [];
  let list = false;
  for (const raw of String(markdown || '').split('\n')) {
    const line = raw.trim();
    const item = /^[-*] (.*)$/.exec(line);
    if (item) {
      if (!list) out.push('<ul>');
      list = true;
      out.push(`<li>${inline(item[1])}</li>`);
      continue;
    }
    if (list) out.push('</ul>');
    list = false;
    if (!line) continue;
    out.push(line.startsWith('#') ? `<h3>${inline(line.replace(/^#+\s*/, ''))}</h3>` : `<p>${inline(line)}</p>`);
  }
  if (list) out.push('</ul>');
  return out.join('');
}

export class Updates {
  constructor({ button, version, dialog, toast }) {
    this.btn = button;
    this.versionEl = version;
    this.d = dialog;
    this.toast = toast;
    /** The server's last answer from /api/update. */
    this.s = null;
    /** The version this window's code is: what the server ran when the page loaded. */
    this.loaded = null;
    this.following = false;
    this.lastPoll = 0;
    const $ = (id) => dialog.querySelector(`#${id}`);
    this.el = { title: $('up-title'), sub: $('up-sub'), notes: $('up-notes'), msg: $('up-msg'), link: $('up-link'), submit: $('up-submit') };

    button.addEventListener('click', () => (this.stale() ? location.reload() : this.open()));
    version.addEventListener('click', (e) => { if (e.target.closest('[data-act="check"]')) this.checkNow(); });
    $('up-close').addEventListener('click', () => dialog.close());
    $('up-cancel').addEventListener('click', () => dialog.close());
    dialog.querySelector('form').addEventListener('submit', (e) => { e.preventDefault(); this.install(); });
  }

  start() {
    this.poll();
    setInterval(() => this.poll(), POLL_MS);
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible' && Date.now() - this.lastPoll > 5 * 60_000) this.poll();
    });
  }

  async poll() {
    this.lastPoll = Date.now();
    try {
      this.set(await getUpdate());
    } catch { /* offline: keep what we have */ }
  }

  set(s) {
    this.s = s;
    this.loaded ??= s.version;
    this.render();
  }

  /** The server was updated since this page loaded, so this window runs old code. */
  stale() {
    return Boolean(this.s && this.loaded && this.s.version !== this.loaded);
  }

  render() {
    const s = this.s;
    this.versionEl.innerHTML = `Version ${escapeHtml(this.loaded)} · <button type="button" class="link-plain" data-act="check">Check for updates</button>`;
    const b = this.btn;
    const label = {
      available: ['Update', ' available', `Version ${s.latest?.version} is out. See what's new.`],
      installing: ['Updating…', '', 'Installing the new version.'],
      restarting: ['Updating…', '', 'Restarting the server on the new version.'],
      'restart-needed': ['Restart', ' to update', `Version ${s.latest?.version} is installed. Restart the server to start using it.`],
    }[s.status];
    if (this.stale()) {
      b.innerHTML = `Reload<span class="wide-only"> for ${escapeHtml(s.version)}</span>`;
      b.title = `The app was updated to ${s.version}. Reload to start using it.`;
    } else if (label && s.latest) {
      b.innerHTML = `${label[0]}<span class="wide-only">${label[1]}</span>`;
      b.title = label[2];
    }
    b.hidden = !this.stale() && !(label && s.latest);
    if (this.d.open) this.renderDialog();
  }

  renderDialog() {
    const s = this.s;
    const latest = s.latest;
    const e = this.el;
    e.title.textContent = s.status === 'restart-needed' ? `${latest.version} is installed` : `Update to ${latest.version}`;
    const released = latest.publishedAt
      ? ` · released ${new Date(latest.publishedAt).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' })}`
      : '';
    e.sub.textContent = `You have ${this.loaded}${released}`;
    e.notes.innerHTML = latest.notes ? `<h2>What's new</h2>${notesHtml(latest.notes)}` : '';
    e.link.hidden = !latest.url;
    if (latest.url) e.link.href = latest.url;

    let msg;
    let tone = '';
    let busy = false;
    let ready = false;
    let button = 'Update now';
    if (s.status === 'available') {
      if (s.install && !s.install.ok) {
        msg = `${s.install.reason} To update by hand, run git pull and npm install in the app's folder, then restart the server.`;
        tone = 'warn';
      } else if (!s.allowed) {
        msg = s.pinRequired
          ? 'Enter the app PIN on the Trade screen first, then update.'
          : 'Only a browser on the computer running the server can update it. Open the app there, or set APP_PIN on the server to update from other devices.';
        tone = 'warn';
      } else if (s.error) {
        msg = s.error;
        tone = 'warn';
        ready = true;
        button = 'Try again';
      } else {
        msg = `The server downloads ${latest.version} from GitHub, installs it and restarts, which takes under a minute. `
          + 'Your paper account, alerts and notification settings are kept. If you use Zerodha, log in again afterwards.'
          + (s.restarts ? '' : " This server wasn't started with npm start, so restart it yourself afterwards.");
        ready = true;
      }
    } else if (s.status === 'installing' || s.status === 'restarting') {
      msg = s.status === 'restarting' ? 'Restarting the server. This page reloads when it is back.' : (s.step || 'Installing…');
      busy = true;
      button = 'Updating…';
    } else if (s.status === 'restart-needed') {
      msg = `Restart the server to start using ${latest.version}: press Ctrl+C in its terminal, then run npm start.`;
      tone = 'good';
    } else {
      msg = `You have the latest version, ${this.loaded}.`;
    }
    e.msg.className = `callout ${tone}${busy ? ' busy' : ''}`;
    e.msg.innerHTML = `${busy ? '<span class="spinner" aria-hidden="true"></span>' : ''}<span>${escapeHtml(msg)}</span>`;
    e.submit.textContent = button;
    e.submit.disabled = !ready;
    e.submit.hidden = s.status === 'restart-needed' || s.status === 'up-to-date';
  }

  open() {
    if (!this.s?.latest) return;
    this.renderDialog();
    if (!this.d.open) this.d.showModal();
    if (this.s.status === 'installing' || this.s.status === 'restarting') this.follow(this.s.latest.version);
  }

  async checkNow() {
    try {
      this.set(await checkUpdate());
    } catch (err) {
      this.toast(escapeHtml(err.message));
      return;
    }
    const s = this.s;
    if (this.stale()) this.toast(`Version ${escapeHtml(s.version)} is installed. Press Reload at the top to start using it.`);
    else if (s.status === 'failed') this.toast(escapeHtml(s.error));
    else if (s.latest && ['available', 'installing', 'restarting', 'restart-needed'].includes(s.status)) this.open();
    else this.toast(`You have the latest version, ${escapeHtml(this.loaded)}.`);
  }

  async install() {
    this.el.submit.disabled = true;
    try {
      this.set(await installUpdate());
    } catch (err) {
      this.el.msg.className = 'callout warn';
      this.el.msg.textContent = err.message;
      this.el.submit.disabled = false;
      return;
    }
    this.follow(this.s.latest.version);
  }

  /** Follows the install on the server, and reloads once the new version answers. */
  async follow(target) {
    if (this.following) return;
    this.following = true;
    try {
      const until = Date.now() + COME_BACK_WITHIN_MS;
      while (Date.now() < until) {
        await sleep(FOLLOW_EVERY_MS);
        let s;
        try {
          s = await getUpdate();
        } catch {
          continue; // restarting: not answering yet
        }
        if (s.version === target) {
          location.reload();
          return;
        }
        this.set(s);
        if (s.status !== 'installing' && s.status !== 'restarting') return; // failed, or restart it yourself
      }
      this.el.msg.className = 'callout warn';
      this.el.msg.textContent = "The server hasn't come back yet. Check the terminal it runs in, then reload this page.";
    } finally {
      this.following = false;
    }
  }
}
