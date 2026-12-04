#!/usr/bin/env node
// Erzeugt alle PNG-Icons aus apps/web/public/icon.svg.
//
//   npm run icons        (oder: node scripts/make-icons.mjs)
//
// Ausgabe:
//   apps/web/public/icon-192.png            PWA, transparente Ecken erlaubt
//   apps/web/public/icon-512.png            PWA, transparente Ecken erlaubt
//   apps/web/public/icon-maskable-512.png   PWA maskable: volle Fläche, Motiv im Sicherheitsbereich (70 %)
//   apps/web/public/apple-touch-icon.png    iOS-Startbildschirm, 180 px, ohne Transparenz
//   apps/mobile/.../AppIcon-512@2x.png      iOS-App-Icon, 1024 px, ohne Alpha-Kanal (App Store verlangt das)
//
// Rendering: Headless-Chromium aus dem Playwright-Cache (kein npm-Paket nötig).
// Alpha-Kanal entfernen: reines Node (zlib), ohne Abhängigkeiten.
// Anderen Browser nehmen: CHROME_BIN=/pfad/zum/chrome node scripts/make-icons.mjs

import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { deflateSync, inflateSync } from 'node:zlib';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const SOURCE = join(ROOT, 'apps/web/public/icon.svg');
const WEB_PUBLIC = join(ROOT, 'apps/web/public');
const IOS_ICON = join(ROOT, 'apps/mobile/ios/App/App/Assets.xcassets/AppIcon.appiconset/AppIcon-512@2x.png');

const src = readFileSync(SOURCE, 'utf8');
const rect = src.match(/<rect\b[^>]*\/>/)?.[0];
if (!rect) throw new Error(`Kein <rect> als Hintergrund in ${SOURCE} gefunden`);
const bg = rect.match(/fill="([^"]+)"/)?.[1];
if (!bg) throw new Error('Hintergrundfarbe (fill) nicht gefunden');
// Motiv ohne Hintergrund-Rechteck und ohne äußeres <svg>-Tag
const inner = src
  .replace(rect, '')
  .replace(/^[\s\S]*?<svg[^>]*>/, '')
  .replace(/<\/svg>\s*$/, '');
const SVG_OPEN = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64">';

const variants = {
  // Original mit abgerundeten Ecken
  any: src,
  // Volle Fläche; Motiv auf 70 % verkleinert, damit es im Maskenkreis (80 %) bleibt
  maskable: `${SVG_OPEN}<rect width="64" height="64" fill="${bg}"/><g transform="translate(32 32) scale(0.7) translate(-32 -32)">${inner}</g></svg>`,
  // Volle Fläche ohne Rundung (iOS rundet selbst)
  square: `${SVG_OPEN}<rect width="64" height="64" fill="${bg}"/>${inner}</svg>`,
};

const OUTPUTS = [
  { file: join(WEB_PUBLIC, 'icon-192.png'), variant: 'any', size: 192, opaque: false },
  { file: join(WEB_PUBLIC, 'icon-512.png'), variant: 'any', size: 512, opaque: false },
  { file: join(WEB_PUBLIC, 'icon-maskable-512.png'), variant: 'maskable', size: 512, opaque: true },
  { file: join(WEB_PUBLIC, 'apple-touch-icon.png'), variant: 'square', size: 180, opaque: true },
  { file: IOS_ICON, variant: 'square', size: 1024, opaque: true },
];

function findChrome() {
  if (process.env.CHROME_BIN) return process.env.CHROME_BIN;
  const cache = join(homedir(), 'Library/Caches/ms-playwright');
  const dirs = existsSync(cache)
    ? readdirSync(cache)
        .filter((d) => /^chromium_headless_shell-\d+$/.test(d))
        .sort((a, b) => Number(b.split('-')[1]) - Number(a.split('-')[1]))
    : [];
  const arch = process.arch === 'arm64' ? 'arm64' : 'x64';
  const subdirs = [`chrome-headless-shell-mac-${arch}`, 'chrome-headless-shell-linux64'];
  for (const d of dirs) {
    for (const s of subdirs) {
      const bin = join(cache, d, s, 'chrome-headless-shell');
      if (existsSync(bin)) return bin;
    }
  }
  throw new Error('Kein Headless-Chromium gefunden. CHROME_BIN setzen oder Playwright-Browser installieren.');
}

const page = (svg, size) =>
  `<!doctype html><html><head><meta charset="utf-8"><style>html,body{margin:0;padding:0;background:transparent;overflow:hidden}svg{display:block;width:${size}px;height:${size}px}</style></head><body>${svg}</body></html>`;

// --- PNG ohne Alpha-Kanal -------------------------------------------------

const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
const crc32 = (buf) => {
  let c = 0xffffffff;
  for (const b of buf) c = CRC_TABLE[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
};
function pngChunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
}
function paeth(a, b, c) {
  const p = a + b - c;
  const pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
  return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
}

function toOpaquePng(buf) {
  let pos = 8;
  let width = 0, height = 0, bitDepth = 0, colorType = 0;
  const idat = [];
  while (pos < buf.length) {
    const len = buf.readUInt32BE(pos);
    const type = buf.toString('ascii', pos + 4, pos + 8);
    const data = buf.subarray(pos + 8, pos + 8 + len);
    if (type === 'IHDR') {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      bitDepth = data[8];
      colorType = data[9];
    } else if (type === 'IDAT') idat.push(data);
    pos += 12 + len;
    if (type === 'IEND') break;
  }
  if (bitDepth !== 8) throw new Error(`Unerwartete PNG-Bittiefe ${bitDepth}`);
  // Chrome schreibt vollflächige Bilder oft schon als RGB; dann nichts zu tun
  if (colorType === 2) return buf;
  if (colorType !== 6) throw new Error(`Unerwartetes PNG-Format (Typ ${colorType})`);

  // Scanlines zurückfiltern (RGBA, 4 Byte pro Pixel)
  const raw = inflateSync(Buffer.concat(idat));
  const bpp = 4;
  const stride = width * bpp;
  const px = Buffer.alloc(stride * height);
  let prev = Buffer.alloc(stride);
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)];
    const line = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1));
    const cur = px.subarray(y * stride, (y + 1) * stride);
    for (let x = 0; x < stride; x++) {
      const a = x >= bpp ? cur[x - bpp] : 0;
      const b = prev[x];
      const c = x >= bpp ? prev[x - bpp] : 0;
      const pred = [0, a, b, (a + b) >> 1, paeth(a, b, c)][filter];
      if (pred === undefined) throw new Error(`Unbekannter PNG-Filter ${filter}`);
      cur[x] = (line[x] + pred) & 0xff;
    }
    prev = cur;
  }

  // Alpha darf nirgends unter 255 liegen, sonst würden Stellen schwarz
  for (let i = 3; i < px.length; i += 4) {
    if (px[i] !== 255) throw new Error('Icon hat transparente Stellen; Quelle prüfen');
  }

  // RGB, Filter 0 pro Zeile
  const rowLen = width * 3 + 1;
  const rgb = Buffer.alloc(rowLen * height);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const s = (y * width + x) * 4;
      const d = y * rowLen + 1 + x * 3;
      rgb[d] = px[s];
      rgb[d + 1] = px[s + 1];
      rgb[d + 2] = px[s + 2];
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // Bit-Tiefe
  ihdr[9] = 2; // RGB
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', deflateSync(rgb, { level: 9 })),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

// --- Lauf -----------------------------------------------------------------

const chrome = findChrome();
const tmp = mkdtempSync(join(tmpdir(), 'grundumsatz-icons-'));
try {
  for (const o of OUTPUTS) {
    const name = `${o.variant}-${o.size}`;
    const html = join(tmp, `${name}.html`);
    const shot = join(tmp, `${name}.png`);
    writeFileSync(html, page(variants[o.variant], o.size));
    execFileSync(
      chrome,
      [
        '--headless',
        '--no-sandbox',
        '--hide-scrollbars',
        '--default-background-color=00000000',
        '--force-device-scale-factor=1',
        `--window-size=${o.size},${o.size}`,
        `--user-data-dir=${join(tmp, 'profile')}`,
        `--screenshot=${shot}`,
        pathToFileURL(html).href,
      ],
      { stdio: ['ignore', 'ignore', 'ignore'] },
    );
    if (!existsSync(shot)) throw new Error(`Screenshot fehlt: ${name}`);
    let png = readFileSync(shot);
    if (o.opaque) png = toOpaquePng(png);
    writeFileSync(o.file, png);
    console.log(`${relative(ROOT, o.file)}  ${o.size}x${o.size}${o.opaque ? '  (ohne Transparenz)' : ''}`);
  }
} finally {
  rmSync(tmp, { recursive: true, force: true });
}
