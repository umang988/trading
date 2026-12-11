// Request trust: the optional app PIN, and telling a browser on this computer
// apart from one coming through the network, a tunnel or a reverse proxy.
import crypto from 'node:crypto';

/** Checks the X-App-Pin header against APP_PIN (always true when no PIN is set). */
export function pinChecker(pin = '') {
  const want = Buffer.from(String(pin));
  return (req) => {
    if (!want.length) return true;
    const got = Buffer.from(String(req.headers['x-app-pin'] || ''));
    return got.length === want.length && crypto.timingSafeEqual(got, want);
  };
}

const LOOPBACK = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1']);

// Added by Cloudflare Tunnel, Tailscale Serve/Funnel, ngrok, nginx, Caddy and most hosts.
const PROXY_HEADERS = ['x-forwarded-for', 'x-forwarded-host', 'x-forwarded-proto', 'forwarded', 'x-real-ip', 'cf-connecting-ip', 'cf-ray', 'tailscale-user-login'];

/** The request passed through a tunnel or reverse proxy, so it may come from anywhere. */
export const viaProxy = (req) => PROXY_HEADERS.some((h) => h in req.headers);

/** A browser on this computer, talking to the server directly. */
export const isLocalRequest = (req) => LOOPBACK.has(req.socket?.remoteAddress) && !viaProxy(req);
