// Web Push without dependencies: VAPID (RFC 8292) + aes128gcm payload
// encryption (RFC 8291 / RFC 8188), using node:crypto only.

import crypto from 'node:crypto';
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import path from 'node:path';

export const b64u = (buf) => Buffer.from(buf).toString('base64url');
export const fromB64u = (s) => Buffer.from(String(s), 'base64url');
const hmac = (key, data) => crypto.createHmac('sha256', key).update(data).digest();

// Only real browser push services, so the server can't be used to POST to arbitrary URLs.
const PUSH_HOSTS = [
  /(^|\.)fcm\.googleapis\.com$/, // Chrome, Edge (Android), Opera, Samsung
  /(^|\.)android\.googleapis\.com$/,
  /(^|\.)push\.services\.mozilla\.com$/, // Firefox
  /\.notify\.windows\.com$/, // Edge on Windows
  /(^|\.)push\.apple\.com$/, // Safari / iOS home-screen apps
];

export function isPushEndpoint(url) {
  try {
    const u = new URL(url);
    return u.protocol === 'https:' && !u.port && PUSH_HOSTS.some((r) => r.test(u.hostname));
  } catch {
    return false;
  }
}

export function generateVapidKeys() {
  const { privateKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const jwk = privateKey.export({ format: 'jwk' });
  const pub = Buffer.concat([Buffer.from([4]), fromB64u(jwk.x), fromB64u(jwk.y)]);
  return { publicKey: b64u(pub), privateKey: jwk.d };
}

/** VAPID keys from env, else data/vapid.json (created on first run). */
export async function loadVapid({ file, env = process.env }) {
  if (env.VAPID_PUBLIC_KEY && env.VAPID_PRIVATE_KEY) return { publicKey: env.VAPID_PUBLIC_KEY, privateKey: env.VAPID_PRIVATE_KEY };
  try {
    const v = JSON.parse(await readFile(file, 'utf8'));
    if (v.publicKey && v.privateKey) return v;
  } catch { /* first run */ }
  const v = generateVapidKeys();
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, JSON.stringify(v));
  return v;
}

function signingKey(vapid) {
  const pub = fromB64u(vapid.publicKey);
  return crypto.createPrivateKey({
    key: { kty: 'EC', crv: 'P-256', d: vapid.privateKey, x: b64u(pub.subarray(1, 33)), y: b64u(pub.subarray(33, 65)) },
    format: 'jwk',
  });
}

/** Authorization header value for a push endpoint (ES256 JWT, valid 12 h). */
export function vapidAuthorization(endpoint, vapid, subject, now = Date.now()) {
  const header = b64u(JSON.stringify({ typ: 'JWT', alg: 'ES256' }));
  const claims = b64u(JSON.stringify({ aud: new URL(endpoint).origin, exp: Math.floor(now / 1000) + 12 * 3600, sub: subject }));
  const sig = crypto.sign('sha256', Buffer.from(`${header}.${claims}`), { key: signingKey(vapid), dsaEncoding: 'ieee-p1363' });
  return `vapid t=${header}.${claims}.${b64u(sig)}, k=${vapid.publicKey}`;
}

/**
 * Encrypt a payload for one subscription (single aes128gcm record).
 * `asPrivate` / `salt` are only passed in tests (RFC 8291 test vector).
 */
export function encryptPayload(subscription, plaintext, { salt = crypto.randomBytes(16), asPrivate = null } = {}) {
  const uaPublic = fromB64u(subscription?.keys?.p256dh);
  const authSecret = fromB64u(subscription?.keys?.auth);
  if (uaPublic.length !== 65 || uaPublic[0] !== 4 || authSecret.length < 16) throw new Error('Invalid push subscription keys');
  const as = crypto.createECDH('prime256v1');
  if (asPrivate) as.setPrivateKey(asPrivate);
  else as.generateKeys();
  const asPublic = as.getPublicKey();
  const shared = as.computeSecret(uaPublic);

  const prkKey = hmac(authSecret, shared);
  const ikm = hmac(prkKey, Buffer.concat([Buffer.from('WebPush: info\0'), uaPublic, asPublic, Buffer.from([1])]));
  const prk = hmac(salt, ikm);
  const cek = hmac(prk, Buffer.from('Content-Encoding: aes128gcm\0\x01', 'binary')).subarray(0, 16);
  const nonce = hmac(prk, Buffer.from('Content-Encoding: nonce\0\x01', 'binary')).subarray(0, 12);

  const data = Buffer.concat([Buffer.from(plaintext), Buffer.from([2])]); // 0x02 = last record, no padding
  const cipher = crypto.createCipheriv('aes-128-gcm', cek, nonce);
  const ct = Buffer.concat([cipher.update(data), cipher.final(), cipher.getAuthTag()]);
  const rs = Buffer.alloc(4);
  rs.writeUInt32BE(4096);
  return Buffer.concat([salt, rs, Buffer.from([asPublic.length]), asPublic, ct]);
}

/** Send one notification. Returns { ok, gone, status } (gone = subscription expired). */
export async function sendPush(subscription, payload, { vapid, subject, fetchImpl = fetch, ttl = 6 * 3600 }) {
  if (!isPushEndpoint(subscription.endpoint)) return { ok: false, gone: true, status: 0 };
  const text = JSON.stringify(payload).slice(0, 3000);
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), 10_000);
  try {
    const res = await fetchImpl(subscription.endpoint, {
      method: 'POST',
      headers: {
        'Content-Encoding': 'aes128gcm',
        'Content-Type': 'application/octet-stream',
        TTL: String(ttl),
        Urgency: 'high',
        Authorization: vapidAuthorization(subscription.endpoint, vapid, subject),
      },
      body: encryptPayload(subscription, text),
      signal: ctrl.signal,
    });
    return { ok: res.status >= 200 && res.status < 300, gone: res.status === 404 || res.status === 410, status: res.status };
  } catch (err) {
    return { ok: false, gone: false, status: 0, error: err.message };
  } finally {
    clearTimeout(t);
  }
}
