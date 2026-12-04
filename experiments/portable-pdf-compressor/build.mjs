// Tüm bileşenleri tek, bağımsız bir HTML dosyasında birleştirir.
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = dirname(fileURLToPath(import.meta.url));
const read = (p) => readFileSync(join(root, p), 'utf8');
const base64 = (p) => readFileSync(join(root, p)).toString('base64');

// `</script` bir satır içi betiği erken kapatır; kaçışlanması gerekir.
const safe = (code) => code.replace(/<\/script/gi, '<\\/script');

const parts = {
  PAKO: read('node_modules/pako/dist/pako.min.js'),
  PDFLIB: read('node_modules/pdf-lib/dist/pdf-lib.min.js'),
  PDFJS_WORKER: read('node_modules/pdfjs-dist/legacy/build/pdf.worker.min.mjs'),
  PDFJS: read('node_modules/pdfjs-dist/legacy/build/pdf.min.mjs'),
  ENGINE: read('src/compressor.js'),
  RENDER: read('src/render.js'),
  ZIP: read('src/zip.js'),
  TOOLS: read('src/tools.js'),
  OCR: read('src/ocr.js'),
  DOCX: read('src/docx.js'),
  PDF2DOCX: read('src/pdf2docx.js'),
  TESS_CORE: read('node_modules/tesseract.js-core/tesseract-core-simd-lstm.js'),
  TESS_WORKER: read('src/ocr-worker.js'),
  TESS_WASM: base64('node_modules/tesseract.js-core/tesseract-core-simd-lstm.wasm'),
  TESS_TUR: base64('node_modules/@tesseract.js-data/tur/4.0.0_best_int/tur.traineddata.gz'),
  TESS_ENG: base64('node_modules/@tesseract.js-data/eng/4.0.0_best_int/eng.traineddata.gz'),
  APP: read('src/app.js'),
};

// Logo: sayfa başlığında satır içi SVG, sekme simgesi olarak data: URI (ağ isteği yok).
const logo = read('assets/logo.svg').trim();

let html = read('src/index.html');
html = html.replace('/*__LOGO_SVG__*/', () => logo)
  .replace('/*__LOGO_URI__*/', () => `data:image/svg+xml,${encodeURIComponent(logo)}`);
for (const [key, code] of Object.entries(parts)) {
  const marker = `/*__${key}__*/`;
  if (!html.includes(marker)) throw new Error(`Yer tutucu bulunamadı: ${marker}`);
  html = html.replace(marker, () => safe(code));
}

if (/\b(?:src|href)\s*=\s*["']?(?:https?:)?\/\//i.test(html)) {
  throw new Error('Derlenen dosya harici bir kaynağa başvuruyor.');
}

const out = join(root, 'portable', 'PDF-Arac-Kutusu.html');
mkdirSync(dirname(out), { recursive: true });
writeFileSync(out, html);
console.log(`${out} (${(html.length / 1024).toFixed(0)} KB)`);
