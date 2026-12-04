// Araç testleri: birleştirme, bölme, çıkarma, silme, döndürme, karıştırma, düzenleyici,
// görüntü ↔ PDF, filigran, sayfa numarası, meta veri, boyutlandırma, ZIP ve arayüz akışları.
import { writeFileSync, readFileSync, rmSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import assert from 'node:assert/strict';
import { PDFDocument } from 'pdf-lib';
import { openApp, outDir, renderPages, colorBox, b64, unb64, root } from './helpers.mjs';

rmSync(join(root, 'test', 'out', 'tools'), { recursive: true, force: true });
const out = outDir('tools');
const { page, finish } = await openApp();

// Sayfaları genişliklerinden tanınan test belgeleri: A = 401..405 pt, B = 501..503 pt.
// A'nın yer imleri: "Bölüm 1" → s.1, "Bölüm 2" → s.3 (alt: "Kısım 2.1" → s.4).
const [docA, docB] = (await page.evaluate(async () => {
  const { PDFDocument, PDFName, PDFHexString, PDFNull } = PDFLib;
  const make = async (prefix, widths, withOutline) => {
    const doc = await PDFDocument.create();
    widths.forEach((w, i) => doc.addPage([w, 600]).drawText(`${prefix}${i + 1}`, { x: 40, y: 500, size: 40 }));
    if (withOutline) {
      const ctx = doc.context;
      const pages = doc.getPages();
      const root = ctx.nextRef(), b1 = ctx.nextRef(), b2 = ctx.nextRef(), b21 = ctx.nextRef();
      const dest = (i) => ctx.obj([pages[i].ref, PDFName.of('Fit')]);
      ctx.assign(b1, ctx.obj({ Title: PDFHexString.fromText('Bölüm 1'), Parent: root, Next: b2, Dest: dest(0) }));
      ctx.assign(b2, ctx.obj({ Title: PDFHexString.fromText('Bölüm 2'), Parent: root, Prev: b1, Dest: dest(2), First: b21, Last: b21, Count: 1 }));
      ctx.assign(b21, ctx.obj({ Title: PDFHexString.fromText('Kısım 2.1'), Parent: b2, Dest: dest(3) }));
      ctx.assign(root, ctx.obj({ Type: 'Outlines', First: b1, Last: b2, Count: 3 }));
      doc.catalog.set(PDFName.of('Outlines'), root);
    }
    return __b64(await doc.save());
  };
  return [await make('A', [401, 402, 403, 404, 405], true), await make('B', [501, 502, 503], false)];
})).map(unb64);
writeFileSync(join(out, 'A.pdf'), docA);
writeFileSync(join(out, 'B.pdf'), docB);

const call = (fn, ...args) => page.evaluate(async ({ fn, args }) => {
  const decode = (v) => (v && v.__bytes ? __u8(v.__bytes) : Array.isArray(v) ? v.map(decode)
    : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, decode(x)])) : v);
  const encode = (v) => (v instanceof Uint8Array ? { __bytes: __b64(v) } : Array.isArray(v) ? v.map(encode)
    : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, encode(x)])) : v);
  return encode(await PdfTools[fn](...decode(args)));
}, { fn, args: encode(args) }).then(decode);
function encode(v) {
  return v instanceof Uint8Array ? { __bytes: b64(v) } : Array.isArray(v) ? v.map(encode)
    : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, encode(x)])) : v;
}
function decode(v) {
  return v && v.__bytes ? unb64(v.__bytes) : Array.isArray(v) ? v.map(decode)
    : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, decode(x)])) : v;
}

async function widths(bytes) {
  const doc = await PDFDocument.load(bytes);
  return doc.getPages().map((p) => Math.round(p.getWidth()));
}
async function rotations(bytes) {
  const doc = await PDFDocument.load(bytes);
  return doc.getPages().map((p) => p.getRotation().angle);
}
const outlineTitles = async (bytes) => {
  const flat = (items, depth = 0) => items.flatMap((i) => [`${'  '.repeat(depth)}${i.title}@${i.page + 1}`, ...flat(i.children, depth + 1)]);
  return flat((await call('info', bytes)).outline);
};
const ok = (label) => console.log(`✓ ${label}`);

// Sayfa aralıkları
assert.deepEqual(await call('parseRanges', '1-3, 5, 8-son', 10), [0, 1, 2, 4, 7, 8, 9]);
assert.deepEqual(await call('parseRanges', '4-2', 5), [3, 2, 1]);
assert.deepEqual(await call('parseRanges', '', 3), [0, 1, 2]);
assert.match(await page.evaluate(() => { try { PdfTools.parseRanges('7', 5); return ''; } catch (e) { return e.message; } }), /Geçersiz sayfa/);
ok('sayfa aralıkları');

// Birleştir: aralık, yer imleri ve tek sayfa sonrası boş sayfa.
{
  const merged = await call('merge', [{ bytes: docA, name: 'A.pdf', range: '1-3' }, { bytes: docB, name: 'B.pdf', range: '' }], { bookmarks: 'both' });
  assert.deepEqual(await widths(merged), [401, 402, 403, 501, 502, 503]);
  assert.deepEqual(await outlineTitles(merged), ['A@1', '  Bölüm 1@1', '  Bölüm 2@3', 'B@4']);
  const blank = await call('merge', [{ bytes: docA, name: 'A.pdf', range: '1-3' }, { bytes: docB, name: 'B.pdf' }], { bookmarks: 'none', blankIfOdd: true });
  assert.deepEqual(await widths(blank), [401, 402, 403, 403, 501, 502, 503, 503]);
  assert.deepEqual(await outlineTitles(blank), []);
  const norm = await call('merge', [{ bytes: docA, name: 'A.pdf', range: '1' }, { bytes: docB, name: 'B.pdf', range: '1' }], { normalize: true });
  assert.deepEqual(await widths(norm), [401, 401]);
  writeFileSync(join(out, 'merged.pdf'), merged);
  ok('birleştir (aralık, yer imleri, boş sayfa, genişlik eşitleme)');
}

// Böl: tüm yöntemler.
{
  const pages = async (parts) => Promise.all(parts.map((p) => widths(p.bytes)));
  assert.deepEqual(await pages(await call('split', docA, 'A.pdf', { mode: 'every', n: 2 })), [[401, 402], [403, 404], [405]]);
  assert.deepEqual(await pages(await call('split', docA, 'A.pdf', { mode: 'after', pages: '2,4' })), [[401, 402], [403, 404], [405]]);
  assert.deepEqual(await pages(await call('split', docA, 'A.pdf', { mode: 'ranges', ranges: '1-2; 5' })), [[401, 402], [405]]);
  assert.deepEqual(await pages(await call('split', docA, 'A.pdf', { mode: 'oddeven' })), [[401, 403, 405], [402, 404]]);
  const byMark = await call('split', docA, 'A.pdf', { mode: 'bookmarks', level: 1 });
  assert.deepEqual(byMark.map((p) => p.name), ['A_1_Bölüm 1.pdf', 'A_2_Bölüm 2.pdf']);
  assert.deepEqual(await pages(byMark), [[401, 402], [403, 404, 405]]);
  assert.deepEqual(await outlineTitles(byMark[1].bytes), ['Bölüm 2@1', '  Kısım 2.1@2']);
  const level2 = await call('split', docA, 'A.pdf', { mode: 'bookmarks', level: 2 });
  assert.deepEqual(await pages(level2), [[401, 402, 403], [404, 405]]);
  ok('böl (N sayfa, sayfadan sonra, aralık, tek/çift, yer imi seviyeleri)');

  // Boyuta göre: her sayfada ~120 KB sıkıştırılamaz görüntü.
  const heavy = unb64(await page.evaluate(async () => {
    const doc = await PDFLib.PDFDocument.create();
    for (let p = 0; p < 6; p++) {
      const c = new OffscreenCanvas(256, 160);
      const g = c.getContext('2d');
      const img = g.createImageData(256, 160);
      for (let o = 0; o < img.data.length; o += 65536) crypto.getRandomValues(img.data.subarray(o, o + 65536));
      for (let i = 3; i < img.data.length; i += 4) img.data[i] = 255;
      g.putImageData(img, 0, 0);
      const png = await doc.embedPng(new Uint8Array(await (await c.convertToBlob({ type: 'image/png' })).arrayBuffer()));
      doc.addPage([300, 200]).drawImage(png, { x: 0, y: 0, width: 300, height: 200 });
    }
    return __b64(await doc.save());
  }));
  const parts = await call('split', heavy, 'H.pdf', { mode: 'size', sizeMb: 0.3 });
  const sizes = parts.map((p) => p.bytes.length);
  assert.ok(parts.length >= 2, 'birden fazla parça');
  assert.ok(sizes.every((s) => s <= 0.3 * 1024 * 1024), `parçalar sınırı aşmamalı: ${sizes}`);
  assert.equal(parts.reduce((a, p) => a + p.pages, 0), 6);
  ok(`böl (boyuta göre: ${parts.map((p) => `${p.pages} sayfa/${(p.bytes.length / 1024).toFixed(0)} KB`).join(', ')})`);
}

// Çıkar, sil, döndür, karıştır, düzenle.
{
  assert.deepEqual(await widths(await call('extract', docA, '5-3')), [405, 404, 403]);
  assert.deepEqual(await widths(await call('removePages', docA, '2, 4')), [401, 403, 405]);
  assert.deepEqual(await rotations(await call('rotate', docA, 'odd', 90)), [90, 0, 90, 0, 90]);
  assert.deepEqual(await rotations(await call('rotate', docA, '2-3', 270)), [0, 270, 270, 0, 0]);
  const twice = await call('rotate', await call('rotate', docA, 'all', 180), 'all', 270);
  assert.deepEqual(await rotations(twice), [90, 90, 90, 90, 90]);
  const mixed = await call('mix', [{ bytes: docA }, { bytes: docB }], { reverseSecond: true, step: 1 });
  assert.deepEqual(await widths(mixed), [401, 503, 402, 502, 403, 501, 404, 405]);
  const org = await call('organize', [docA, docB], [{ src: 1, page: 2, rotate: 90 }, { blank: true }, { src: 0, page: 0, rotate: 0 }]);
  assert.deepEqual(await widths(org), [503, 595, 401]);
  assert.deepEqual(await rotations(org), [90, 0, 0]);
  ok('çıkar, sil, döndür, karıştır, düzenleyici');
}

// Görüntüden PDF ve PDF'den görüntü.
{
  const images = await page.evaluate(async () => {
    const mk = async (w, h, type) => {
      const c = new OffscreenCanvas(w, h);
      const g = c.getContext('2d');
      g.fillStyle = '#3a7'; g.fillRect(0, 0, w, h);
      return { name: `g.${type.split('/')[1]}`, type, bytes: __b64(new Uint8Array(await (await c.convertToBlob({ type })).arrayBuffer())) };
    };
    return [await mk(800, 600, 'image/jpeg'), await mk(300, 900, 'image/png'), await mk(400, 400, 'image/webp')];
  });
  const files = images.map((i) => ({ ...i, bytes: unb64(i.bytes) }));
  const pdf = await call('imagesToPdf', files, { pageSize: 'A4', orientation: 'auto', margin: 20 });
  const doc = await PDFDocument.load(pdf);
  assert.deepEqual(doc.getPages().map((p) => [Math.round(p.getWidth()), Math.round(p.getHeight())]), [[842, 595], [595, 842], [595, 842]]);
  const fit = await call('imagesToPdf', files.slice(0, 1), { pageSize: 'fit' });
  assert.deepEqual(await widths(fit), [600]);

  const pngs = await call('pdfToImages', docA, 'A.pdf', { format: 'png', dpi: 72, range: '1-2' });
  assert.deepEqual(pngs.map((p) => p.name), ['A_sayfa_1.png', 'A_sayfa_2.png']);
  assert.equal(Buffer.from(pngs[0].bytes.subarray(1, 4)).toString(), 'PNG');
  assert.equal(Buffer.from(pngs[1].bytes).readUInt32BE(16), 402, 'PNG genişliği 72 DPI ile sayfa genişliğine eşit');
  const jpgs = await call('pdfToImages', docA, 'A.pdf', { format: 'jpg', dpi: 100 });
  assert.equal(jpgs.length, 5);
  assert.equal(jpgs[0].bytes[0], 0xff);
  ok('görüntüden PDF (A4, yön, kenar boşluğu, WebP) ve PDF\'den görüntü (PNG/JPG, DPI)');
}

// Filigran ve sayfa numarası: döndürülmüş sayfada da doğru konumda görünmeli.
{
  const rotated = await call('rotate', docA, '2', 90); // 2. sayfa yatay görünür
  const red = (r, g, b) => r > 150 && r - g > 60 && r - b > 60;
  const wm = await call('watermark', rotated, { text: 'GİZLİ ŞĞÜ', sizePct: 60, opacity: 0.5, angle: 0, color: '#ff0000' });
  writeFileSync(join(out, 'wm.pdf'), wm);
  const wmPages = renderPages(join(out, 'wm.pdf'), { dpi: 40, gray: false });
  for (const [i, img] of wmPages.entries()) {
    const box = colorBox(img, red);
    assert.ok(box, `sayfa ${i + 1}: filigran görünmeli`);
    assert.ok(Math.abs(box.cx - 0.5) < 0.06 && Math.abs(box.cy - 0.5) < 0.06, `sayfa ${i + 1}: filigran ortada olmalı ${JSON.stringify(box)}`);
    assert.ok(box.maxX - box.minX > 0.45 && box.maxX - box.minX < 0.7, `sayfa ${i + 1}: genişlik ~%60 ${box.maxX - box.minX}`);
    assert.ok(box.maxY - box.minY < box.maxX - box.minX, `sayfa ${i + 1}: yazı yatay okunmalı`);
  }
  // Filigran sayfadaki metni silmemeli.
  const text = execFileSync('pdftotext', [join(out, 'wm.pdf'), '-']).toString();
  assert.ok(text.includes('A1') && text.includes('A5'));

  const nums = await call('pageNumbers', rotated, 'A.pdf', { format: '{bates}', prefix: 'DAVA-', digits: 4, start: 7, position: 'bottom-right', fontSize: 14, margin: 20, color: '#ff0000' });
  writeFileSync(join(out, 'nums.pdf'), nums);
  for (const [i, img] of renderPages(join(out, 'nums.pdf'), { dpi: 40, gray: false }).entries()) {
    const box = colorBox(img, red);
    assert.ok(box, `sayfa ${i + 1}: numara görünmeli`);
    assert.ok(box.minX > 0.5 && box.minY > 0.85, `sayfa ${i + 1}: numara sağ altta olmalı ${JSON.stringify(box)}`);
  }
  ok('filigran (Türkçe karakter, döndürülmüş sayfa, ortalama) ve Bates numarası (sağ alt)');
}

// Belge bilgileri, sayfa boyutu, ZIP.
{
  const meta = await call('setMetadata', docA, { title: 'Başlık Ğ', author: 'Yazar', keywords: 'bir, iki' }, true);
  const info = await call('info', meta);
  assert.equal(info.metadata.title, 'Başlık Ğ');
  assert.equal(info.metadata.author, 'Yazar');
  assert.equal(info.metadata.keywords, 'bir iki');

  const a4 = await call('resize', await call('rotate', docA, '1', 90), 'A4', '');
  const doc = await PDFDocument.load(a4);
  // 1. sayfa 90° döndürülmüş: kutusu dikey A4, ekranda yatay A4 olarak görünür.
  assert.deepEqual(doc.getPages().map((p) => [Math.round(p.getWidth()), Math.round(p.getHeight()), p.getRotation().angle]),
    [[595, 842, 90], [595, 842, 0], [595, 842, 0], [595, 842, 0], [595, 842, 0]]);
  writeFileSync(join(out, 'a4.pdf'), a4);
  const a4Text = execFileSync('pdftotext', [join(out, 'a4.pdf'), '-']).toString();
  assert.ok(a4Text.includes('A3'));

  const zip = unb64(await page.evaluate((a) => __b64(PdfZip.createZip([
    { name: 'bölüm.pdf', bytes: __u8(a) }, { name: 'bölüm.pdf', bytes: new Uint8Array([1, 2, 3]) },
  ])), b64(docA)));
  writeFileSync(join(out, 't.zip'), zip);
  const listing = execFileSync('unzip', ['-l', join(out, 't.zip')]).toString();
  assert.ok(listing.includes('bölüm.pdf') && listing.includes('bölüm (2).pdf'), listing);
  execFileSync('unzip', ['-tq', join(out, 't.zip')]);
  ok('belge bilgileri, A4\'e boyutlandırma, ZIP (UTF-8 adlar, CRC)');
}

// Arayüz: Birleştir aracı (iki dosya, sıra değiştirme) ve Böl → ZIP.
{
  await page.click('[data-tool=merge]');
  await page.setInputFiles('#picker', [join(out, 'A.pdf'), join(out, 'B.pdf')]);
  await page.locator('#fileList li').nth(1).waitFor();
  await page.locator('#fileList li').nth(1).locator('button[title=Yukarı]').click();
  await page.locator('#fileList li').nth(1).locator('input.range').fill('1-2');
  await page.click('#runBtn');
  const link = page.locator('#outList a.btn');
  await link.waitFor();
  const [dl] = await Promise.all([page.waitForEvent('download'), link.click()]);
  assert.equal(dl.suggestedFilename(), 'B-birlesik.pdf');
  assert.deepEqual(await widths(readFileSync(await dl.path())), [501, 502, 503, 401, 402]);
  ok('arayüz: birleştir (sıralama + aralık)');

  await page.click('#toolView [data-back]');
  await page.click('[data-tool=split]');
  await page.setInputFiles('#picker', join(out, 'A.pdf'));
  await page.locator('#fileList li').waitFor();
  await page.check('input[name=mode][value=every]');
  await page.fill('input[name=n]', '2');
  await page.click('#runBtn');
  await page.locator('#outList li').nth(2).waitFor();
  const [zipDl] = await Promise.all([page.waitForEvent('download'), page.click('#zipBtn')]);
  assert.equal(zipDl.suggestedFilename(), 'A.zip');
  const zipList = execFileSync('unzip', ['-l', await zipDl.path()]).toString();
  assert.ok(['A_1.pdf', 'A_2.pdf', 'A_3.pdf'].every((n) => zipList.includes(n)), zipList);
  ok('arayüz: böl + ZIP indirme');

  // Sayfa düzenleyici: iki PDF ekle, ilk sayfayı sil, sonuncuyu sağa döndür, kaydet.
  await page.click('#toolView [data-back]');
  await page.click('[data-tool=organize]');
  await page.setInputFiles('#orgPicker', [join(out, 'A.pdf'), join(out, 'B.pdf')]);
  await page.locator('.pg').nth(7).waitFor();
  await page.waitForFunction(() => [...document.querySelectorAll('.pg img')].every((i) => i.src.startsWith('blob:')));
  await page.locator('.pg').first().click();
  await page.click('[data-org=delete]');
  await page.locator('.pg').last().click();
  await page.click('[data-org=right]');
  await page.click('[data-org=blank]');
  await page.click('#orgSave');
  const orgLink = page.locator('#orgOut a.btn');
  await orgLink.waitFor();
  const [orgDl] = await Promise.all([page.waitForEvent('download'), orgLink.click()]);
  const saved = readFileSync(await orgDl.path());
  assert.deepEqual(await widths(saved), [402, 403, 404, 405, 501, 502, 503, 595]);
  assert.deepEqual(await rotations(saved), [0, 0, 0, 0, 0, 0, 90, 0]);
  ok('arayüz: sayfa düzenleyici (küçük resimler, sil, döndür, boş sayfa)');
  await page.screenshot({ path: join(out, 'organizer.png'), fullPage: true });
  await page.click('#orgView [data-back]');
  await page.screenshot({ path: join(out, 'home.png'), fullPage: true });
}

await finish();
console.log('ARAÇ TESTLERİ GEÇTİ');
