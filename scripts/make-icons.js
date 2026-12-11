// Generates the PNG app icons (no dependencies): node scripts/make-icons.js
import { deflateSync } from 'node:zlib';
import { writeFileSync } from 'node:fs';

const BG = [25, 25, 25];
const UP = [0, 168, 136];
const DOWN = [235, 98, 99];
const LINE = [51, 140, 237];

function crc32(buf) {
  let c, crc = 0xffffffff;
  for (let n = 0; n < buf.length; n++) {
    c = (crc ^ buf[n]) & 0xff;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    crc = (crc >>> 8) ^ c;
  }
  return (crc ^ 0xffffffff) >>> 0;
}
function chunk(type, data) {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type), data]);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
}

function render(size, { maskable = false } = {}) {
  const px = new Uint8Array(size * size * 4);
  const S = size / 64; // design grid is 64x64
  const pad = maskable ? 0.12 : 0; // keep artwork inside the maskable safe zone
  const map = (v) => (pad * 64 + v * (1 - 2 * pad)) * S;
  const radius = maskable ? 0 : 14 * S;
  const set = (x, y, c, a = 1) => {
    if (x < 0 || y < 0 || x >= size || y >= size) return;
    const i = (y * size + x) * 4;
    for (let k = 0; k < 3; k++) px[i + k] = Math.round(px[i + k] * (1 - a) + c[k] * a);
  };
  // Background (rounded square, anti-aliased corners)
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    const i = (y * size + x) * 4;
    let a = 1;
    if (radius) {
      const cx = Math.min(Math.max(x + 0.5, radius), size - radius);
      const cy = Math.min(Math.max(y + 0.5, radius), size - radius);
      const d = Math.hypot(x + 0.5 - cx, y + 0.5 - cy);
      a = Math.max(0, Math.min(1, radius - d + 0.5));
    }
    px[i] = BG[0]; px[i + 1] = BG[1]; px[i + 2] = BG[2]; px[i + 3] = Math.round(a * 255);
  }
  const rect = (x0, y0, x1, y1, c) => {
    for (let y = Math.round(map(y0)); y < Math.round(map(y1)); y++) for (let x = Math.round(map(x0)); x < Math.round(map(x1)); x++) set(x, y, c);
  };
  const hollow = (x0, y0, x1, y1, c, w) => {
    rect(x0, y0, x1, y0 + w, c); rect(x0, y1 - w, x1, y1, c); rect(x0, y0, x0 + w, y1, c); rect(x1 - w, y0, x1, y1, c);
  };
  const seg = (x0, y0, x1, y1, c, w) => {
    const steps = Math.ceil(Math.hypot(map(x1) - map(x0), map(y1) - map(y0)) * 2);
    const r = (w * S * (1 - 2 * pad)) / 2;
    for (let s = 0; s <= steps; s++) {
      const cx = map(x0 + ((x1 - x0) * s) / steps);
      const cy = map(y0 + ((y1 - y0) * s) / steps);
      for (let y = Math.floor(cy - r - 1); y <= cy + r + 1; y++) for (let x = Math.floor(cx - r - 1); x <= cx + r + 1; x++) {
        const d = Math.hypot(x + 0.5 - cx, y + 0.5 - cy);
        const a = Math.max(0, Math.min(1, r - d + 0.5));
        if (a > 0) set(x, y, c, a);
      }
    }
  };
  // Candles
  seg(17, 22, 17, 46, DOWN, 2.5); rect(13, 27, 21, 40, DOWN);
  seg(32, 18, 32, 24, UP, 2.5); seg(32, 38, 32, 44, UP, 2.5); hollow(28, 24, 36, 38, UP, 2.5);
  seg(47, 10, 47, 14, UP, 2.5); seg(47, 30, 47, 36, UP, 2.5); hollow(43, 14, 51, 30, UP, 2.5);
  // Trend line
  seg(10, 52, 24, 46, LINE, 3); seg(24, 46, 36, 48, LINE, 3); seg(36, 48, 54, 38, LINE, 3);

  const raw = Buffer.alloc((size * 4 + 1) * size);
  for (let y = 0; y < size; y++) {
    raw[y * (size * 4 + 1)] = 0;
    Buffer.from(px.buffer, y * size * 4, size * 4).copy(raw, y * (size * 4 + 1) + 1);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0); ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; ihdr[9] = 6; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0)),
  ]);
}

const out = new URL('../public/icons/', import.meta.url);
writeFileSync(new URL('icon-192.png', out), render(192));
writeFileSync(new URL('icon-512.png', out), render(512));
writeFileSync(new URL('icon-maskable-512.png', out), render(512, { maskable: true }));
console.log('Icons written to public/icons/');
