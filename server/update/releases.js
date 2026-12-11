// New versions of the app, as published on GitHub Releases (see scripts/publish-release.ps1).
// A release is a tag vMAJOR.MINOR.PATCH plus notes taken from CHANGELOG.md; the app
// updates by fetching that tag with git (see installer.js), so no files are attached.

/** "umang988/trading" from a GitHub URL such as https://github.com/umang988/trading.git, or null. */
export function repoSlug(url) {
  const m = /github\.com[/:]([\w.-]+)\/([\w.-]+?)(?:\.git)?\/?$/i.exec(String(url || '').trim());
  return m ? `${m[1]}/${m[2]}` : null;
}

/** The release in GitHub's release JSON, or null when its tag is not a version. */
export function parseRelease(json) {
  const r = typeof json === 'string' ? JSON.parse(json) : json;
  const text = (v) => (typeof v === 'string' ? v.trim() : '');
  const version = text(r?.tag_name).replace(/^v/i, '');
  if (!/^\d+(\.\d+)*$/.test(version)) return null;
  const url = text(r.html_url);
  return {
    version,
    name: text(r.name) || `Version ${version}`,
    /** What changed, as written on the release page (the version's CHANGELOG section, Markdown). */
    notes: text(r.body).replace(/\r/g, ''),
    url: url.startsWith('https://') ? url : null,
    publishedAt: text(r.published_at) || null,
  };
}

const parts = (v) => String(v).trim().replace(/^v/i, '').split('.').map((p) => Number.parseInt(p, 10) || 0);

/** Whether version `candidate` ("1.10.0") comes after `current` ("1.9.2"). Parts compare as numbers; a missing part is 0. */
export function isNewer(candidate, current) {
  const a = parts(candidate);
  const b = parts(current);
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const x = a[i] ?? 0;
    const y = b[i] ?? 0;
    if (x !== y) return x > y;
  }
  return false;
}

/** The newest release of `repo` on GitHub. Drafts and pre-releases are never "latest". */
export function githubReleases(repo, { fetch: get = fetch, timeoutMs = 15_000 } = {}) {
  const url = `https://api.github.com/repos/${repo}/releases/latest`;
  return {
    /** The newest published release, or null when none is. Throws when GitHub cannot be reached. */
    async latest() {
      const res = await get(url, {
        headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'trading-insight-updater' },
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (res.status === 404) return null; // nothing published yet
      if (!res.ok) throw new Error(`GitHub answered ${res.status}`);
      return parseRelease(await res.json());
    },
  };
}
