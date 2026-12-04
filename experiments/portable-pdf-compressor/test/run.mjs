// Sıkıştırma testi: derlenen HTML'yi gerçek Chromium'da açar, PDF'leri sıkıştırır,
// çıktıyı pdf-lib ile yapısal olarak ve poppler (pdftoppm) ile görsel olarak doğrular.
import { writeFileSync, readFileSync, existsSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import assert from 'node:assert/strict';
import { PDFDocument, PDFName, PDFRawStream } from 'pdf-lib';
import pako from 'pako';
import { openApp, outDir, renderPages, psnr, b64, unb64, root } from './helpers.mjs';

rmSync(join(root, 'test', 'out', 'compress'), { recursive: true, force: true });
const out = outDir('compress');
const SECRET = 'Gizli Kisi 4711';

async function inspect(bytes) {
  const doc = await PDFDocument.load(bytes, { updateMetadata: false });
  const ctx = doc.context;
  const texts = [];
  for (const [, obj] of ctx.enumerateIndirectObjects()) {
    if (obj instanceof PDFRawStream) {
      let data = obj.contents;
      if (obj.dict.lookup(PDFName.of('Filter')) === PDFName.of('FlateDecode')) {
        try { data = pako.inflate(data); } catch { /* ikili veri */ }
      }
      texts.push(Buffer.from(data).toString('latin1'));
    } else {
      texts.push(obj.toString());
    }
  }
  return {
    pages: doc.getPageCount(),
    info: ctx.trailerInfo.Info,
    catalog: ctx.lookup(ctx.trailerInfo.Root),
    allText: texts.join('\n'),
    raw: Buffer.from(bytes).toString('latin1'),
  };
}

async function imageWidths(bytes) {
  const doc = await PDFDocument.load(bytes, { updateMetadata: false });
  const widths = [];
  for (const [, obj] of doc.context.enumerateIndirectObjects()) {
    if (obj instanceof PDFRawStream && obj.dict.lookup(PDFName.of('Subtype')) === PDFName.of('Image')) {
      widths.push(obj.dict.lookup(PDFName.of('Width')).asNumber());
    }
  }
  return widths.sort((a, b) => a - b);
}

const { page, finish } = await openApp();

const fetchBlocked = await page.evaluate(async () => {
  try { await fetch('https://example.com/'); return false; } catch { return true; }
});
assert.ok(fetchBlocked, 'CSP ağ isteğini engellemeli');

// Test PDF'i: fotoğraf, yinelenen JPEG, ekran görüntüsü, sıkıştırılmamış metin, küçük basılan
// büyük fotoğraf, meta veri, kullanılmayan nesne ve JavaScript.
const samplePdf = unb64(await page.evaluate(async (secret) => {
  const { PDFDocument, PDFName, PDFString, StandardFonts, rgb } = PDFLib;
  const doc = await PDFDocument.create();
  doc.setAuthor(secret);
  doc.setTitle('Rapor ' + secret);
  doc.setCreator('TestCreator');
  const ctx = doc.context;
  const font = await doc.embedFont(StandardFonts.Helvetica);

  const photo = (w, h, seed) => {
    const c = new OffscreenCanvas(w, h);
    const g = c.getContext('2d');
    const grad = g.createLinearGradient(0, 0, w, h);
    grad.addColorStop(0, '#2b5876'); grad.addColorStop(0.5, '#e8c07d'); grad.addColorStop(1, '#4e4376');
    g.fillStyle = grad; g.fillRect(0, 0, w, h);
    let s = seed;
    const rnd = () => ((s = (Math.imul(s, 1103515245) + 12345) >>> 0) / 2 ** 32);
    for (let i = 0; i < 400; i++) {
      g.fillStyle = `hsla(${rnd() * 360},60%,${30 + rnd() * 40}%,0.35)`;
      g.beginPath(); g.arc(rnd() * w, rnd() * h, 10 + rnd() * w / 8, 0, 7); g.fill();
    }
    const img = g.getImageData(0, 0, w, h);
    for (let i = 0; i < img.data.length; i += 4) {
      const n = (rnd() - 0.5) * 18;
      img.data[i] += n; img.data[i + 1] += n; img.data[i + 2] += n;
    }
    g.putImageData(img, 0, 0);
    return c;
  };
  const rgbBytes = (canvas) => {
    const d = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height).data;
    const o = new Uint8Array(canvas.width * canvas.height * 3);
    for (let i = 0, j = 0; i < d.length; i += 4) { o[j++] = d[i]; o[j++] = d[i + 1]; o[j++] = d[i + 2]; }
    return o;
  };
  const rawImage = (canvas) => ctx.register(ctx.flateStream(rgbBytes(canvas), {
    Type: 'XObject', Subtype: 'Image', Width: canvas.width, Height: canvas.height, ColorSpace: 'DeviceRGB', BitsPerComponent: 8,
  }));

  const flatePhoto = rawImage(photo(4000, 2600, 7));
  const jpegBytes = new Uint8Array(await (await photo(2400, 1600, 3).convertToBlob({ type: 'image/jpeg', quality: 0.98 })).arrayBuffer());
  const jpegDict = { Type: 'XObject', Subtype: 'Image', Width: 2400, Height: 1600, ColorSpace: 'DeviceRGB', BitsPerComponent: 8, Filter: 'DCTDecode' };
  const jpegA = ctx.register(ctx.stream(jpegBytes, jpegDict));
  const jpegB = ctx.register(ctx.stream(jpegBytes.slice(), jpegDict));
  const shot = new OffscreenCanvas(1200, 800);
  const sg = shot.getContext('2d');
  sg.fillStyle = '#fff'; sg.fillRect(0, 0, 1200, 800);
  sg.fillStyle = '#000'; sg.font = '28px sans-serif';
  for (let y = 40; y < 800; y += 40) sg.fillText('Ekran görüntüsü metni 0123456789 ' + y, 20, y);
  const shotRef = rawImage(shot);

  const addImagePage = (name, ref, w, h) => {
    const p = doc.addPage([595, 842]);
    p.node.setXObject(PDFName.of(name), ref);
    p.node.addContentStream(ctx.register(ctx.stream(`q 555 0 0 ${(555 * h / w).toFixed(2)} 20 300 cm /${name} Do Q`)));
    p.drawText('Sayfa metni korunmali', { x: 20, y: 800, size: 18, font, color: rgb(0, 0, 0) });
  };
  addImagePage('Im1', flatePhoto, 4000, 2600);
  addImagePage('Im2', jpegA, 2400, 1600);
  addImagePage('Im3', jpegB, 2400, 1600);
  addImagePage('Im4', shotRef, 1200, 800);

  const p5 = doc.addPage([595, 842]);
  let ops = 'BT /F1 9 Tf 20 820 Td 11 TL\n';
  for (let i = 0; i < 70; i++) ops += `(Satir ${i} sikistirilmamis icerik akisi tekrar tekrar) '\n`;
  ops += 'ET';
  p5.node.setFontDictionary(PDFName.of('F1'), font.ref);
  p5.node.addContentStream(ctx.register(ctx.stream(ops)));

  // Sayfada küçük (150 pt genişlik) basılan büyük fotoğraf.
  const p6 = doc.addPage([595, 842]);
  p6.node.setXObject(PDFName.of('Im6'), rawImage(photo(3000, 2000, 11)));
  p6.node.addContentStream(ctx.register(ctx.stream('q 150 0 0 100 40 600 cm /Im6 Do Q')));

  const xmp = ctx.register(ctx.stream(`<x:xmpmeta><dc:creator>${secret}</dc:creator></x:xmpmeta>`, { Type: 'Metadata', Subtype: 'XML' }));
  doc.catalog.set(PDFName.of('Metadata'), xmp);
  ctx.register(ctx.stream('kullanilmayan '.repeat(5000)));
  doc.catalog.set(PDFName.of('OpenAction'), ctx.obj({ S: 'JavaScript', JS: PDFString.of('app.alert(1)') }));
  return __b64(await doc.save({ useObjectStreams: false }));
}, SECRET));

const samplePath = join(out, 'sample.pdf');
writeFileSync(samplePath, samplePdf);
const reference = renderPages(samplePath);
console.log(`örnek PDF: ${(samplePdf.length / 1024).toFixed(0)} KB, ${reference.length} sayfa`);

async function compressInPage(bytes, options) {
  const res = await page.evaluate(async ({ data, options }) => {
    const t0 = performance.now();
    const { bytes, stats } = await PdfCompressor.compressPdf(__u8(data), options);
    stats.ms = Math.round(performance.now() - t0);
    return { data: __b64(bytes), stats };
  }, { data: b64(bytes), options });
  return { bytes: unb64(res.data), stats: res.stats };
}

const minPsnr = { lossless: Infinity, high: 38, balanced: 34, small: 30, ultra: 28 };
for (const preset of Object.keys(minPsnr)) {
  const { bytes, stats } = await compressInPage(samplePdf, { preset });
  const path = join(out, `sample-${preset}.pdf`);
  writeFileSync(path, bytes);
  const scores = renderPages(path).map((p, i) => psnr(reference[i], p));
  const info = await inspect(bytes);
  console.log(`${preset.padEnd(9)} ${(stats.newSize / 1024).toFixed(0).padStart(6)} KB (−%${(100 - stats.newSize / stats.originalSize * 100).toFixed(1)})  `
    + `görüntü ${stats.imagesRecompressed}/${stats.images}  genişlikler ${(await imageWidths(bytes)).join(',')}  ${stats.ms} ms  `
    + `PSNR ${scores.map((s) => (s === Infinity ? '∞' : s.toFixed(1))).join(' ')}`);

  assert.equal(info.pages, 6);
  assert.ok(stats.newSize < stats.originalSize, 'dosya küçülmeli');
  assert.equal(stats.duplicatesMerged, 1, 'yinelenen JPEG birleşmeli');
  assert.ok(stats.unusedRemoved >= 1, 'kullanılmayan nesne silinmeli');
  assert.equal(info.info, undefined, 'Info sözlüğü kaldırılmalı');
  assert.ok(!info.allText.includes(SECRET) && !info.raw.includes(SECRET), 'kişisel bilgi kalmamalı');
  assert.ok(!info.allText.includes('TestCreator'));
  assert.equal(info.catalog.get(PDFName.of('OpenAction')), undefined, 'JavaScript eylemi kaldırılmalı');
  assert.ok(info.allText.includes('sikistirilmamis icerik'), 'metin içeriği korunmalı');
  for (const s of scores) assert.ok(s >= minPsnr[preset], `${preset}: PSNR ${s} < ${minPsnr[preset]}`);
  if (!stats.rasterized) assert.equal(scores[3], Infinity, 'keskin görüntü kayıpsız kalmalı');
  if (preset === 'lossless') assert.equal(stats.imagesRecompressed, 0);
  else assert.ok(stats.imagesRecompressed >= 2);
  if (preset === 'high') {
    // 150 pt = 2,08 inç; 300 DPI için 625 piksel yeterli (3000 yerine).
    assert.ok((await imageWidths(bytes)).includes(625), 'küçük basılan görüntü gerçek boyutuna göre küçülmeli');
  }
  if (preset === 'ultra') assert.ok(!stats.rasterError, stats.rasterError);
}

// Ağır gömülü veri (ör. büyük fontlar): Ultra sayfaları görüntüye çevirmeli.
{
  const heavy = unb64(await page.evaluate(async () => {
    const { PDFDocument, StandardFonts, PDFName } = PDFLib;
    const doc = await PDFDocument.create();
    const helv = await doc.embedFont(StandardFonts.Helvetica);
    for (let p = 0; p < 3; p++) {
      const pg = doc.addPage([595, 842]);
      pg.drawText('Brosur sayfasi ' + (p + 1), { x: 60, y: 760, size: 32, font: helv });
      pg.drawRectangle({ x: 60, y: 200, width: 470, height: 500, borderWidth: 4 });
      const blob = new Uint8Array(1500000);
      for (let o = 0; o < blob.length; o += 65536) crypto.getRandomValues(blob.subarray(o, o + 65536));
      const file = doc.context.register(doc.context.stream(blob, { Length1: blob.length }));
      const desc = doc.context.register(doc.context.obj({ Type: 'FontDescriptor', FontName: 'Gomulu' + p, FontFile2: file, Flags: 32 }));
      const font = doc.context.register(doc.context.obj({ Type: 'Font', Subtype: 'TrueType', BaseFont: 'Gomulu' + p, FontDescriptor: desc }));
      pg.node.setFontDictionary(PDFName.of('FX' + p), font);
    }
    return __b64(await doc.save());
  }));
  const hpath = join(out, 'heavy.pdf');
  writeFileSync(hpath, heavy);
  const href = renderPages(hpath);
  const { bytes, stats } = await compressInPage(heavy, { preset: 'ultra' });
  const opath = join(out, 'heavy-ultra.pdf');
  writeFileSync(opath, bytes);
  const scores = renderPages(opath).map((p, i) => psnr(href[i], p));
  console.log(`ağır gömülü veri ultra: ${(heavy.length / 1024).toFixed(0)} KB → ${(bytes.length / 1024).toFixed(0)} KB `
    + `${stats.rasterized ? 'RASTER' : stats.rasterError || 'nesne'} PSNR ${scores.map((x) => x.toFixed(1)).join(' ')}`);
  assert.ok(stats.rasterized, stats.rasterError || 'sayfalar görüntüye çevrilmeli');
  assert.equal((await inspect(bytes)).pages, 3);
  for (const x of scores) assert.ok(x >= 15, `ultra PSNR ${x}`);
}

// Gizlilik seçenekleri kapalıyken meta veri korunmalı.
{
  const { bytes } = await compressInPage(samplePdf, { preset: 'lossless', privacy: false, removeScripts: false });
  const info = await inspect(bytes);
  assert.ok(info.info, 'Info korunmalı');
  assert.ok(info.catalog.get(PDFName.of('OpenAction')), 'OpenAction korunmalı');
  console.log('gizlilik kapalı: meta veri korundu');
}

// Şifreli PDF anlaşılır bir hatayla reddedilmeli.
{
  const doc = await PDFDocument.create();
  doc.addPage();
  doc.context.trailerInfo.Encrypt = doc.context.obj({ Filter: 'Standard', V: 2, R: 3 });
  const msg = await page.evaluate(async (data) => {
    try { await PdfCompressor.compressPdf(__u8(data)); return 'hata yok'; } catch (e) { return e.message; }
  }, b64(await doc.save()));
  assert.match(msg, /şifre/);
  console.log('şifreli PDF reddedildi');
}

// Gerçek bir dış PDF (varsa).
const realPdf = process.env.REAL_PDF;
if (realPdf && existsSync(realPdf)) {
  const original = new Uint8Array(readFileSync(realPdf));
  const copy = join(out, 'real.pdf');
  writeFileSync(copy, original);
  const ref = renderPages(copy);
  for (const preset of ['lossless', 'balanced']) {
    const { bytes, stats } = await compressInPage(original, { preset });
    const path = join(out, `real-${preset}.pdf`);
    writeFileSync(path, bytes);
    const worst = Math.min(...renderPages(path).map((p, i) => psnr(ref[i], p)));
    console.log(`gerçek PDF ${preset}: ${(stats.originalSize / 1024).toFixed(0)} KB → ${(stats.newSize / 1024).toFixed(0)} KB, en düşük PSNR ${worst === Infinity ? '∞' : worst.toFixed(1)}`);
    if (preset === 'lossless') assert.equal(worst, Infinity);
    else assert.ok(worst >= 30);
  }
}

// Arayüz akışı: Sıkıştır aracını aç, dosya seç, başlat, indir.
{
  await page.click('[data-tool=compress]');
  await page.setInputFiles('#picker', samplePath);
  await page.locator('#fileList li').waitFor();
  await page.click('#runBtn');
  const link = page.locator('#outList a.btn');
  await link.waitFor({ timeout: 120000 });
  const [download] = await Promise.all([page.waitForEvent('download'), link.click()]);
  assert.equal(download.suggestedFilename(), 'sample-kucuk.pdf');
  assert.ok(readFileSync(await download.path()).length < samplePdf.length);
  console.log(`arayüz: ${await page.locator('#outList small').textContent()}`);
}

await finish();
console.log('dış ağ isteği: 0');
console.log('SIKIŞTIRMA TESTLERİ GEÇTİ');
