// PDF → Word testleri. Kaynak belgeler python-docx ile üretilir, LibreOffice ile PDF'e çevrilir;
// araç çıktısı yapı (python-docx), metin doğruluğu ve LibreOffice'te yeniden render edilerek
// kelime konumları açısından karşılaştırılır.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync, readdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { openApp, outDir, b64, unb64, root } from './helpers.mjs';

const out = outDir('pdf2docx');
const py = (...args) => execFileSync('python3', args, { encoding: 'utf8' });
const soffice = (file) => {
  execFileSync('soffice', ['--headless', '--convert-to', 'pdf', '--outdir', out, file], { stdio: 'ignore', timeout: 180000 });
  return file.replace(/\.docx$/, '.pdf');
};
const inspect = (file) => JSON.parse(py('-I', join(root, 'test', 'inspect_docx.py'), file));

// pdftotext -bbox: [{ text, x, y }] (pt, sol üst köşe)
function pdfWords(pdf) {
  const xml = execFileSync('pdftotext', ['-bbox', pdf, '-'], { encoding: 'utf8' });
  return [...xml.matchAll(/<word xMin="([\d.]+)" yMin="([\d.]+)" xMax="[\d.]+" yMax="[\d.]+">([^<]*)<\/word>/g)]
    .map((m) => ({ x: +m[1], y: +m[2], text: m[3].replace(/\uf0b7/g, '•').replace(/&amp;/g, '&').replace(/&apos;/g, "'").replace(/&quot;/g, '"') }));
}

// Kelime dizileri arasında en uzun ortak alt dizi (eşleşen çiftler).
function lcs(a, b) {
  const n = a.length;
  const m = b.length;
  const dp = Array.from({ length: n + 1 }, () => new Uint16Array(m + 1));
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) dp[i][j] = a[i] === b[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
  const pairs = [];
  for (let i = 0, j = 0; i < n && j < m;) {
    if (a[i] === b[j]) { pairs.push([i, j]); i++; j++; } else if (dp[i + 1][j] >= dp[i][j + 1]) i++; else j++;
  }
  return pairs;
}

function layoutDiff(srcPdf, outPdf) {
  const a = pdfWords(srcPdf);
  const b = pdfWords(outPdf);
  const pairs = lcs(a.map((w) => w.text), b.map((w) => w.text));
  const d = pairs.map(([i, j]) => Math.max(Math.abs(a[i].x - b[j].x), Math.abs(a[i].y - b[j].y))).sort((p, q) => p - q);
  return { matched: pairs.length / a.length, median: d[d.length >> 1], p90: d[Math.floor(d.length * 0.9)] };
}

const allText = (blocks) => blocks.flatMap((b) => (b.type === 'p' ? [b.text] : b.rows.flat().flatMap((c) => allText(c.blocks))));
const allMarks = (blocks) => blocks.flatMap((b) => (b.type === 'p' ? b.marks : b.rows.flat().flatMap((c) => allMarks(c.blocks))));
const tokens = (s) => s.replace(/[\t\n]/g, ' ').split(/\s+/).filter(Boolean);
function wordAccuracy(expected, actual) {
  const pool = new Map();
  for (const t of actual) pool.set(t, (pool.get(t) || 0) + 1);
  let hit = 0;
  for (const t of expected) if (pool.get(t)) { hit++; pool.set(t, pool.get(t) - 1); }
  return hit / Math.max(expected.length, actual.length);
}
const tables = (blocks, bordered) => blocks.filter((b) => b.type === 'table' && b.bordered === bordered);

// ---------- Kaynaklar ----------
for (const f of readdirSync(out)) rmSync(join(out, f), { recursive: true, force: true });
py(join(root, 'test', 'make_word_fixture.py'), join(out, 'rapor.docx'), 'report');
py(join(root, 'test', 'make_word_fixture.py'), join(out, 'bulten.docx'), 'columns');
const raporPdf = soffice(join(out, 'rapor.docx'));
const bultenPdf = soffice(join(out, 'bulten.docx'));
py(join(root, 'test', 'make_scan.py'), raporPdf, join(out, 'scan'));
const scanJpg = readdirSync(out).filter((f) => /^scan-\d+\.jpg$/.test(f)).sort().map((f) => b64(readFileSync(join(out, f))));
const sourceText = tokens(execFileSync('pdftotext', [raporPdf, '-'], { encoding: 'utf8' }).replace(//g, '•'));

const { page, finish } = await openApp();
const res = await page.evaluate(async ({ rapor, bulten, scans }) => {
  const conv = async (bytes, o) => {
    const t = performance.now();
    const r = await PdfToDocx.convert(bytes, o);
    return { docx: __b64(r.bytes), report: r.report, ms: Math.round(performance.now() - t) };
  };
  const scanPdf = await PdfTools.imagesToPdf(scans.map((s, i) => ({ name: `s${i}.jpg`, bytes: __u8(s) })), { pageSize: 'A4', orientation: 'portrait', margin: 0 });

  // Okunamayan kelime: bir kelimenin üstü yoğun gürültüyle bozulur.
  const c = document.createElement('canvas');
  c.width = 1654; c.height = 2339;
  const g = c.getContext('2d');
  g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height);
  g.fillStyle = '#000'; g.font = '46px serif';
  const lines = ['Toplantı tutanağı aşağıda özetlenmiştir.', 'Karar numarası ve tarihi kayda geçirildi.', 'Katılımcılar gündem maddelerini onayladı.'];
  lines.forEach((t, i) => g.fillText(t, 160, 300 + i * 90));
  const m = g.measureText('Karar');
  let seed = 12345;
  const rnd = () => ((seed = (Math.imul(seed, 1103515245) + 12345) >>> 0) / 4294967296);
  for (let k = 0; k < 2600; k++) {
    g.fillStyle = rnd() < 0.5 ? '#fff' : '#000';
    g.fillRect(160 + rnd() * m.width, 345 + rnd() * 52, 3 + rnd() * 5, 3 + rnd() * 5);
  }
  const smudged = await PdfTools.imagesToPdf([{ name: 'x.png', bytes: await PdfRender.canvasBytes(c, 'image/png') }], { pageSize: 'A4', orientation: 'portrait', margin: 0 });
  const mixed = await PdfTools.merge([{ bytes: __u8(rapor) }, { bytes: scanPdf }], {});

  return {
    scanPdf: __b64(scanPdf),
    digital: await conv(__u8(rapor), {}),
    flow: await conv(__u8(rapor), { keepLines: false }),
    scan: await conv(scanPdf, { lang: 'tur' }),
    noComments: await conv(scanPdf, { lang: 'tur', comments: false }),
    columns: await conv(__u8(bulten), {}),
    smudged: await conv(smudged, { lang: 'tur' }),
    mixed: await conv(mixed, { lang: 'tur' }),
    forced: await conv(__u8(rapor), { ocr: 'always', lang: 'tur' }),
    never: await conv(scanPdf, { ocr: 'never' }),
  };
}, { rapor: b64(readFileSync(raporPdf)), bulten: b64(readFileSync(bultenPdf)), scans: scanJpg });

const save = (name, b) => { const p = join(out, name); writeFileSync(p, unb64(b)); return p; };
const scanPdf = save('tarama.pdf', res.scanPdf);
const files = {};
for (const k of ['digital', 'flow', 'scan', 'noComments', 'columns', 'smudged', 'mixed', 'forced', 'never']) {
  files[k] = save(`${k}.docx`, res[k].docx);
  console.log(`${k.padEnd(10)} ${String(res[k].ms).padStart(6)} ms`, JSON.stringify(res[k].report));
}

// ---------- 1. Dijital PDF ----------
{
  const d = inspect(files.digital);
  const text = tokens(allText(d.blocks).join(' '));
  const acc = wordAccuracy(sourceText, text);
  console.log(`dijital: kelime doğruluğu ${(acc * 100).toFixed(1)}%`);
  assert.ok(acc > 0.99, 'dijital metin neredeyse birebir olmalı');
  const [t] = tables(d.blocks, true);
  assert.ok(t, 'kenarlıklı tablo bulunmalı');
  assert.equal(t.rows.length, 5);
  assert.deepEqual(t.rows.map((r) => r.reduce((a, c) => a + c.span, 0)), [4, 4, 4, 4, 4], 'her satır 4 sütun kaplamalı');
  assert.deepEqual(t.rows[4].map((c) => c.span), [1, 3], 'son satırda birleştirilmiş hücre');
  assert.equal(allText(t.rows[1][3].blocks).join(''), '%26,7');
  assert.equal(allText(t.rows[4][1].blocks).join(''), 'Bütçe hedefinin üzerinde gerçekleşti');
  assert.equal(d.images, 1, 'grafik resmi aktarılmalı');
  assert.equal(d.comments, 0, 'dijital metinde OCR yorumu olmamalı');
  const bullets = d.blocks.filter((b) => b.type === 'p' && b.text.startsWith('•'));
  assert.equal(bullets.length, 3, 'madde işaretleri • olarak');
  assert.ok(bullets.every((b) => b.hanging && b.text.startsWith('•\t')), 'madde işaretleri asılı girintili');
  assert.equal(d.blocks[0].text, 'YILLIK FAALİYET RAPORU');
  assert.equal(d.blocks[0].align, 'center');
  assert.ok(d.blocks.some((b) => b.type === 'p' && b.align === 'both' && b.text.startsWith('Bu rapor')), 'iki yana yaslı paragraf');
  assert.ok(d.blocks.some((b) => b.type === 'p' && b.text === 'Hazırlayan: Ayşe Yılmaz\tOnaylayan: Mehmet Öztürk'), 'sekmeli imza satırı');
  const lay = layoutDiff(raporPdf, soffice(files.digital));
  console.log(`dijital düzen: eşleşen %${(lay.matched * 100).toFixed(0)}, kayma ortanca ${lay.median.toFixed(1)} pt, %90 ${lay.p90.toFixed(1)} pt`);
  assert.ok(lay.matched > 0.97 && lay.median < 3 && lay.p90 < 8, 'kelimeler kaynakla aynı yerde olmalı');
}

// ---------- 1b. Akan metin kipi ----------
{
  const d = inspect(files.flow);
  const body = d.blocks.find((b) => b.type === 'p' && b.text.startsWith('Bu rapor'));
  assert.ok(!body.text.includes('\n'), 'akan kipte paragraf içinde satır sonu olmamalı');
  const exact = inspect(files.digital).blocks.find((b) => b.type === 'p' && b.text.startsWith('Bu rapor'));
  assert.equal(exact.text.split('\n').length, 4, 'birebir kipte 4 satır korunmalı');
  assert.equal(body.text, exact.text.replace(/\n/g, ' '));
  const lay = layoutDiff(raporPdf, soffice(files.flow));
  console.log(`akan metin düzeni: kayma ortanca ${lay.median.toFixed(1)} pt, %90 ${lay.p90.toFixed(1)} pt`);
  assert.ok(lay.matched > 0.97 && lay.median < 3);
}

// ---------- 2. Taranmış (gürültülü, eğik) PDF ----------
{
  assert.equal(res.scan.report.ocrPages, 1);
  assert.equal(res.scan.report.skewed, 1, 'eğiklik düzeltilmeli');
  const d = inspect(files.scan);
  const text = tokens(allText(d.blocks).join(' '));
  const acc = wordAccuracy(sourceText, text);
  console.log(`tarama: kelime doğruluğu ${(acc * 100).toFixed(1)}%`);
  assert.ok(acc > 0.93, 'OCR doğruluğu yüksek olmalı');
  const [t] = tables(d.blocks, true);
  assert.ok(t, 'taramada tablo bulunmalı');
  assert.equal(t.rows.length, 5);
  assert.deepEqual(t.rows[4].map((c) => c.span), [1, 3], 'taramada birleştirilmiş hücre');
  assert.ok(t.rows.slice(0, 4).every((r) => r.length === 4 && r.every((c) => !c.vmerge)), 'yanlış birleştirme olmamalı');
  assert.equal(allText(t.rows[2][2].blocks).join(''), '9.040.000');
  // "%" OCR'de "96/90" okunur; düzeltilir ve sarı vurgulanır.
  const marks = allMarks(d.blocks);
  assert.ok(marks.some(([k, v]) => k === 'guess' && v === '%26,7'), 'yüzde tahmini sarı vurgulu');
  assert.ok(marks.some(([k, v]) => k === 'guess' && v === '•'), 'madde işareti tahmini');
  assert.ok(d.comments >= marks.length - 1 && d.comments > 0, 'vurgulara yorum eklenmeli');
  assert.equal(d.images, 1, 'taramadaki grafik resim olarak');
  assert.ok(!text.some((w) => /[»«“]|[A-Z]{2,}[a-z]+[A-Z]/.test(w)), 'grafikten çöp metin üretilmemeli');
  assert.equal(inspect(files.noComments).comments, 0, 'yorum seçeneği kapatılabilmeli');
  const lay = layoutDiff(raporPdf, soffice(files.scan));
  console.log(`tarama düzeni: eşleşen %${(lay.matched * 100).toFixed(0)}, kayma ortanca ${lay.median.toFixed(1)} pt, %90 ${lay.p90.toFixed(1)} pt`);
  assert.ok(lay.matched > 0.85 && lay.median < 5 && lay.p90 < 14, 'taramada da kelimeler yerinde olmalı');
}

// ---------- 3. Okunamayan kelime ----------
{
  const d = inspect(files.smudged);
  const marks = allMarks(d.blocks);
  console.log('bozuk kelime işaretleri:', JSON.stringify(marks));
  assert.ok(res.smudged.report.unreadable >= 1, 'bozuk kelime okunamadı olarak işaretlenmeli');
  assert.ok(marks.some(([k]) => k === 'unreadable'), 'kırmızı vurgu');
  assert.ok(d.comments >= 1);
  const comments = execFileSync('unzip', ['-p', files.smudged, 'word/comments.xml'], { encoding: 'utf8' });
  assert.match(comments, /emin değil \(güven %\d+\)/);
  const text = allText(d.blocks).join(' ');
  assert.match(text, /Toplantı tutanağı aşağıda özetlenmiştir\./);
  assert.match(text, /Katılımcılar gündem maddelerini onayladı\./);
}

// ---------- 4. İki sütun ----------
{
  const d = inspect(files.columns);
  assert.equal(d.blocks[0].text, 'BÜLTEN');
  const layout = d.blocks.find((b) => b.type === 'table' && !b.bordered);
  assert.ok(layout, 'sütunlar kenarlıksız düzen tablosuyla korunmalı');
  assert.equal(layout.rows[0].length, 2);
  const [l, r] = layout.rows[0].map((c) => allText(c.blocks).join(' '));
  assert.ok(l.startsWith('Sol sütun') && !l.includes('Sağ sütun'), 'sol sütun kendi hücresinde');
  assert.ok(r.startsWith('Sağ sütun') && !r.includes('Sol sütun'), 'sağ sütun kendi hücresinde');
  const lay = layoutDiff(bultenPdf, soffice(files.columns));
  console.log(`sütun düzeni: eşleşen %${(lay.matched * 100).toFixed(0)}, kayma ortanca ${lay.median.toFixed(1)} pt, %90 ${lay.p90.toFixed(1)} pt`);
  assert.ok(lay.matched > 0.95 && lay.median < 3 && lay.p90 < 8);
}

// ---------- 5. Karışık belge ve OCR seçenekleri ----------
{
  assert.deepEqual([res.mixed.report.pages, res.mixed.report.ocrPages], [2, 1], 'otomatik kip yalnızca taranmış sayfada OCR yapmalı');
  const d = inspect(files.mixed);
  assert.equal(d.sections, 2, 'her sayfa ayrı bölüm');
  assert.deepEqual(d.pageSizes, [[595, 842], [595, 842]]);
  assert.equal(res.forced.report.ocrPages, 1, 'OCR zorlanabilmeli');
  assert.ok(wordAccuracy(sourceText, tokens(allText(inspect(files.forced).blocks).join(' '))) > 0.95);
  assert.equal(res.never.report.words, 0, 'OCR kapalıyken taramadan metin çıkmaz');
  assert.equal(inspect(files.never).images, 1, 'OCR kapalıyken sayfa resim olarak korunur');
}

// ---------- 6. Arayüz ----------
{
  await page.click('[data-tool="pdf2word"]');
  await page.setInputFiles('#picker', scanPdf);
  await page.click('#runBtn');
  const link = page.locator('#outList a');
  await link.waitFor({ timeout: 120000 });
  const note = await page.locator('#outList small').textContent();
  assert.match(note, /1 sayfa · 1 sayfada OCR · 1 tablo · 1 resim · \d+ tahmin \(sarı\) · \d+ okunamayan \(kırmızı\)/);
  const [dl] = await Promise.all([page.waitForEvent('download'), link.click()]);
  assert.equal(dl.suggestedFilename(), 'tarama.docx');
  const saved = join(out, 'ui.docx');
  await dl.saveAs(saved);
  assert.ok(inspect(saved).blocks.length > 5);
}

await finish();
console.log('PDF → Word testleri geçti.');
