// Testlerin ortak yardımcıları: tarayıcıyı açma, veri aktarma, poppler ile render ve karşılaştırma.
import { chromium } from 'playwright';
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, join, basename } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import assert from 'node:assert/strict';

export const root = join(dirname(fileURLToPath(import.meta.url)), '..');
export const html = join(root, 'portable', 'PDF-Arac-Kutusu.html');

export function outDir(name) {
  const dir = join(root, 'test', 'out', name);
  mkdirSync(dir, { recursive: true });
  return dir;
}

export const b64 = (u8) => Buffer.from(u8).toString('base64');
export const unb64 = (s) => new Uint8Array(Buffer.from(s, 'base64'));

// Tarayıcı tarafında base64 ↔ Uint8Array dönüşümü (page.evaluate içinde kullanılır).
export const BROWSER_HELPERS = `
  window.__u8 = (s) => { const b = atob(s); const u = new Uint8Array(b.length); for (let i = 0; i < b.length; i++) u[i] = b.charCodeAt(i); return u; };
  window.__b64 = (u) => { let s = ''; for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode(...u.subarray(i, i + 0x8000)); return btoa(s); };
`;

export async function openApp() {
  const browser = await chromium.launch();
  const page = await browser.newPage({ acceptDownloads: true });
  const external = [];
  const errors = [];
  page.on('request', (r) => { if (!/^(file|data|blob):/.test(r.url())) external.push(r.url()); });
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(pathToFileURL(html).href);
  await page.evaluate(BROWSER_HELPERS);
  return {
    browser, page,
    finish: async () => {
      assert.deepEqual(errors, [], 'sayfa hatası olmamalı');
      assert.deepEqual(external, [], 'hiçbir dış ağ isteği yapılmamalı');
      await browser.close();
    },
  };
}

// pdftoppm ile render: [{ w, h, channels, data }]
export function renderPages(pdfPath, { dpi = 60, gray = true } = {}) {
  const prefix = pdfPath.replace(/\.pdf$/, '');
  execFileSync('pdftoppm', ['-r', String(dpi), ...(gray ? ['-gray'] : []), pdfPath, prefix]);
  const dir = dirname(prefix);
  const stem = basename(prefix);
  const ext = gray ? '.pgm' : '.ppm';
  return readdirSync(dir)
    .filter((f) => f.startsWith(`${stem}-`) && f.endsWith(ext) && /^\d+$/.test(f.slice(stem.length + 1, -ext.length)))
    .sort((a, b) => Number(a.slice(stem.length + 1, -ext.length)) - Number(b.slice(stem.length + 1, -ext.length)))
    .map((f) => readPnm(join(dir, f)));
}

function readPnm(file) {
  const buf = readFileSync(file);
  const header = buf.toString('latin1', 0, 50).split(/\s+/);
  const channels = header[0] === 'P6' ? 3 : 1;
  const [w, h] = [Number(header[1]), Number(header[2])];
  return { w, h, channels, data: buf.subarray(buf.length - w * h * channels) };
}

export function psnr(a, b) {
  assert.equal(a.w, b.w);
  assert.equal(a.h, b.h);
  let se = 0;
  for (let i = 0; i < a.data.length; i++) se += (a.data[i] - b.data[i]) ** 2;
  const mse = se / a.data.length;
  return mse === 0 ? Infinity : 10 * Math.log10(255 ** 2 / mse);
}

// Belirli bir renge yakın piksellerin sınır kutusu ve ağırlık merkezi (0-1 aralığında).
export function colorBox(img, match) {
  let n = 0, sx = 0, sy = 0, minX = Infinity, minY = Infinity, maxX = -1, maxY = -1;
  for (let y = 0; y < img.h; y++) {
    for (let x = 0; x < img.w; x++) {
      const i = (y * img.w + x) * img.channels;
      if (match(img.data[i], img.data[i + 1], img.data[i + 2])) {
        n++; sx += x; sy += y;
        minX = Math.min(minX, x); maxX = Math.max(maxX, x); minY = Math.min(minY, y); maxY = Math.max(maxY, y);
      }
    }
  }
  if (!n) return null;
  return { n, cx: sx / n / img.w, cy: sy / n / img.h, minX: minX / img.w, maxX: maxX / img.w, minY: minY / img.h, maxY: maxY / img.h };
}
