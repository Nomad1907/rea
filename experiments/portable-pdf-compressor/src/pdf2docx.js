/*
 * PDF → Word (DOCX) dönüştürücü.
 *
 * Her sayfa için:
 *   1. Metin: PDF'in metin katmanı varsa kullanılır; yoksa (taranmış sayfa) sayfa 300 DPI'da
 *      render edilir, eğikliği düzeltilir ve Tesseract ile OCR yapılır.
 *   2. Tablo: sayfa görüntüsündeki yatay/dikey çizgilerden ızgara çıkarılır, birleştirilmiş
 *      hücreler çizgi eksikliğinden bulunur.
 *   3. Resim: metin ve tablo dışında kalan mürekkep bölgeleri resim olarak kesilir.
 *   4. Düzen: X-Y kesme ile sütunlar ve bloklar, bloklardan satırlar ve paragraflar
 *      (hizalama, girinti, satır aralığı, sekme durakları) çıkarılır.
 *   5. OCR güveni düşük kelimeler düzeltilmeye çalışılır; tahmin edilenler sarı, okunamayanlar
 *      kırmızı vurgulanır ve isteğe bağlı olarak Word yorumu eklenir.
 * Tüm ölçüler, sol üst köşe başlangıçlı sayfa koordinatlarında punto (pt) cinsindendir.
 */
(function (global) {
  'use strict';

  const OCR_DPI = 300;
  const ANALYSIS_DPI = 150;
  const FIGURE_DPI = 200;
  const CONF_OK = 80;
  const CONF_GUESS = 55;

  const median = (arr, fallback = 0) => {
    if (!arr.length) return fallback;
    const s = [...arr].sort((a, b) => a - b);
    return s[s.length >> 1];
  };
  const hex2 = (n) => Math.max(0, Math.min(255, Math.round(n))).toString(16).padStart(2, '0');

  /* ---------- Görüntü yardımcıları ---------- */

  function grayOf(imageData) {
    const { data, width, height } = imageData;
    const g = new Uint8Array(width * height);
    for (let i = 0, j = 0; j < g.length; i += 4, j++) g[j] = (data[i] * 77 + data[i + 1] * 150 + data[i + 2] * 29) >> 8;
    return g;
  }

  // Taranmış sayfanın eğikliğini (derece) yatay izdüşüm profilinin keskinliğinden bulur.
  function estimateSkew(gray, w, h) {
    const step = Math.max(1, Math.round(w / 1200));
    const pts = [];
    for (let y = 0; y < h; y += step) {
      for (let x = 0; x < w; x += step) if (gray[y * w + x] < 128) pts.push(x, y);
    }
    if (pts.length < 2000) return 0;
    const stride = Math.max(2, Math.floor(pts.length / 2 / 150000) * 2);
    const score = (deg) => {
      const t = Math.tan((deg * Math.PI) / 180);
      const bins = new Float64Array(Math.ceil(h / step) + Math.ceil(w * Math.abs(t) / step) + 4);
      const off = Math.ceil(w * Math.abs(t) / step) + 2;
      for (let i = 0; i < pts.length; i += stride) bins[Math.round((pts[i + 1] - pts[i] * t) / step) + off]++;
      let s = 0;
      for (let i = 1; i < bins.length; i++) s += (bins[i] - bins[i - 1]) ** 2;
      return s;
    };
    let best = 0;
    let bestScore = score(0);
    for (let d = -5; d <= 5; d += 0.25) {
      const s = score(d);
      if (s > bestScore) { bestScore = s; best = d; }
    }
    for (let d = best - 0.25; d <= best + 0.25; d += 0.05) {
      const s = score(d);
      if (s > bestScore) { bestScore = s; best = d; }
    }
    return Math.abs(best) < 0.1 ? 0 : best;
  }

  function rotateCanvas(src, deg) {
    const out = document.createElement('canvas');
    out.width = src.width;
    out.height = src.height;
    const g = out.getContext('2d', { alpha: false });
    g.fillStyle = '#fff';
    g.fillRect(0, 0, out.width, out.height);
    g.translate(out.width / 2, out.height / 2);
    g.rotate((-deg * Math.PI) / 180);
    g.drawImage(src, -src.width / 2, -src.height / 2);
    return out;
  }

  // Kelime rengi: kutudaki en koyu piksellerin ortalaması; siyaha yakınsa null.
  function sampleColor(img, scale, word) {
    const { data, width, height } = img;
    const x0 = Math.max(0, Math.floor(word.x0 * scale));
    const x1 = Math.min(width, Math.ceil(word.x1 * scale));
    const y0 = Math.max(0, Math.floor(word.y0 * scale));
    const y1 = Math.min(height, Math.ceil(word.y1 * scale));
    const samples = [];
    const step = Math.max(1, Math.floor(Math.sqrt(((x1 - x0) * (y1 - y0)) / 400)));
    for (let y = y0; y < y1; y += step) {
      for (let x = x0; x < x1; x += step) {
        const i = (y * width + x) * 4;
        const lum = (data[i] * 77 + data[i + 1] * 150 + data[i + 2] * 29) >> 8;
        if (lum < 170) samples.push([lum, data[i], data[i + 1], data[i + 2]]);
      }
    }
    if (samples.length < 3) return null;
    samples.sort((a, b) => a[0] - b[0]);
    const dark = samples.slice(0, Math.max(1, Math.ceil(samples.length * 0.4)));
    const avg = [1, 2, 3].map((k) => dark.reduce((a, s) => a + s[k], 0) / dark.length);
    const sat = Math.max(...avg) - Math.min(...avg);
    const lum = dark.reduce((a, s) => a + s[0], 0) / dark.length;
    if (sat < 45 && lum < 90) return null;
    return avg.map(hex2).join('').toUpperCase();
  }

  /* ---------- Metin katmanı ---------- */

  const SUBSET = /^[A-Z]{6}\+/;
  const FONT_MAP = [
    [/^times ?new ?roman|^timesnewroman|^times$/i, 'Times New Roman'],
    [/^liberation ?serif|^tinos|^nimbus ?rom/i, 'Times New Roman'],
    [/^arial|^liberation ?sans|^arimo|^helvetica|^nimbus ?sans/i, 'Arial'],
    [/^courier|^liberation ?mono|^cousine|^nimbus ?mono/i, 'Courier New'],
    [/^calibri|^carlito/i, 'Calibri'],
    [/^cambria|^caladea/i, 'Cambria'],
  ];

  function cleanFontName(raw, fallback) {
    if (!raw) return fallback;
    let name = String(raw).replace(SUBSET, '').split(/[,-]/)[0].replace(/(PSMT|PS|MT)$/, '');
    for (const [re, mapped] of FONT_MAP) if (re.test(name)) return mapped;
    name = name.replace(/([a-z])([A-Z])/g, '$1 $2').trim();
    return /^(sans-serif|serif|monospace|g_d\d)/i.test(name) || !name ? fallback : name;
  }

  function fontInfo(page, fontId, style) {
    let obj = null;
    try { if (page.commonObjs.has(fontId)) obj = page.commonObjs.get(fontId); } catch (_) { obj = null; }
    const raw = (obj && obj.name) || '';
    const bold = !!(obj && (obj.bold || obj.black)) || /bold|black|heavy|semibold|demi/i.test(raw);
    const italic = !!(obj && obj.italic) || /italic|oblique/i.test(raw);
    const serif = obj && obj.isSerifFont;
    const generic = style && style.fontFamily;
    return { raw, bold, italic, serif, generic };
  }

  // pdf.js metin öğelerini kelime parçalarına çevirir.
  function textLayerWords(page, tc, viewport, defaultFont) {
    const Util = global.pdfjsLib.Util;
    const words = [];
    const fonts = new Map();
    for (const item of tc.items) {
      if (!item.str || !item.transform || !item.str.trim()) continue;
      const tx = Util.transform(viewport.transform, item.transform);
      const size = Math.hypot(tx[2], tx[3]);
      if (!(size > 0.5)) continue;
      const len = Math.hypot(tx[0], tx[1]) || 1;
      const dir = [tx[0] / len, tx[1] / len];
      const style = tc.styles[item.fontName] || {};
      const ascent = style.ascent || 0.8;
      const descent = style.descent !== undefined ? Math.abs(style.descent) : 0.2;
      if (!fonts.has(item.fontName)) fonts.set(item.fontName, fontInfo(page, item.fontName, style));
      const f = fonts.get(item.fontName);
      const family = cleanFontName(f.raw, f.serif === false ? 'Arial' : f.serif ? 'Times New Roman' : defaultFont);
      const width = item.width * (viewport.scale || 1);
      const str = item.str;
      const total = str.length;
      const re = /\S+/g;
      let m;
      while ((m = re.exec(str))) {
        const a = (m.index / total) * width;
        const b = ((m.index + m[0].length) / total) * width;
        const sx = tx[4] + dir[0] * a;
        const sy = tx[5] + dir[1] * a;
        const ex = tx[4] + dir[0] * b;
        const ey = tx[5] + dir[1] * b;
        // Metin yönüne dik doğrultuda yükseklik (yatay metinde yukarı = -y).
        const nx = dir[1] * size;
        const ny = -dir[0] * size;
        const xs = [sx + nx * ascent, ex + nx * ascent, sx - nx * descent, ex - nx * descent];
        const ys = [sy + ny * ascent, ey + ny * ascent, sy - ny * descent, ey - ny * descent];
        words.push({
          text: symbolFix(m[0]).normalize('NFC'),
          x0: Math.min(...xs), x1: Math.max(...xs), y0: Math.min(...ys), y1: Math.max(...ys),
          baseline: Math.abs(dir[0]) >= Math.abs(dir[1]) ? sy : (Math.min(...ys) + Math.max(...ys)) / 2 + size * 0.3,
          size, font: family, bold: f.bold, italic: f.italic,
          spaceAfter: m.index + m[0].length < total || !!item.hasEOL,
          conf: 100,
        });
      }
    }
    return words;
  }

  // Symbol/Wingdings yazı tiplerinin özel alan (PUA) karakterleri → Unicode karşılıkları.
  const PUA = { 0xf0b7: '•', 0xf0a7: '▪', 0xf06e: '■', 0xf0a8: '◦', 0xf076: '❖', 0xf0d8: '➢', 0xf0fc: '✓', 0xf02d: '–', 0xf06f: '○', 0xf0e0: '→' };
  const symbolFix = (t) => t.replace(/[\uf000-\uf0ff]/g, (c) => PUA[c.codePointAt(0)] || c);

  function textQuality(words) {
    let chars = 0;
    let bad = 0;
    for (const w of words) {
      for (const ch of w.text) {
        chars++;
        const c = ch.codePointAt(0);
        if (c === 0xfffd || (c >= 0xe000 && c <= 0xf8ff) || c < 0x20) bad++;
      }
    }
    return { chars, good: chars >= 15 && bad / Math.max(1, chars) < 0.1 };
  }

  /* ---------- OCR ve tahmin ---------- */

  const TO_DIGIT = { O: '0', o: '0', Q: '0', D: '0', l: '1', I: '1', '|': '1', i: '1', '!': '1', S: '5', s: '5', B: '8', Z: '2', z: '2', G: '6', g: '9', q: '9' };

  // Rakam ağırlıklı kelimelerde harf-rakam karışıklıklarını düzeltir (ör. "1O.5O" → "10.50").
  function guessText(text) {
    // Tesseract "%" işaretini sık sık "96", "90" veya "0" okur: "9026,7" → "%26,7", "9638'ine" → "%38'ine".
    const pct = text.match(/^(?:9[06]|0)(\d{1,2}(?:[.,]\d{1,2})?)(['’]\p{L}+)?$/u);
    if (pct && parseFloat(pct[1].replace(',', '.')) <= 100 && (pct[1].length > 1 || !text.startsWith('0'))) return `%${pct[1]}${pct[2] || ''}`;
    const digits = (text.match(/\d/g) || []).length;
    const letters = (text.match(/\p{L}/gu) || []).length;
    if (digits >= 2 && digits >= letters * 2 && letters <= 3) {
      const fixed = text.replace(/[OoQDlI|i!SsBZzGgq]/g, (c, i) => {
        // Kelime sonundaki birim harflerine (TL, kg) dokunma.
        const rest = text.slice(i);
        if (/^\p{L}{2,}$/u.test(rest)) return c;
        return TO_DIGIT[c] || c;
      });
      if (fixed !== text) return fixed;
    }
    if (letters >= 3 && digits === 1 && /\p{L}0|0\p{L}/u.test(text)) {
      const upper = text === text.toUpperCase();
      return text.replace(/0/g, upper ? 'O' : 'o');
    }
    return text;
  }

  function classify(word, choices) {
    const guessed = guessText(word.text);
    const changed = guessed !== word.text;
    const alts = (choices || []).map((c) => c.text).filter((t) => t && t !== word.text && t !== guessed).slice(0, 3);
    if (changed) {
      word.original = word.text;
      word.text = guessed;
    }
    if (word.conf >= CONF_OK && !changed) return;
    word.mark = word.conf < CONF_GUESS && !changed ? 'unreadable' : 'guess';
    word.alts = alts;
  }

  const BULLET_LOOKALIKE = /^[eoc®©»«*•·●¢°]$/;
  function fixBullet(word, next) {
    if (!word || !next || !BULLET_LOOKALIKE.test(word.text)) return;
    if (next.x0 - word.x1 < word.size * 0.6) return;
    // Madde işareti küçük ve kabaca karedir; satırdaki harflerden belirgin kısa olmalıdır.
    const h = word.y1 - word.y0;
    if (h > (next.y1 - next.y0) * 0.75 || word.x1 - word.x0 > h * 1.6) return;
    if (word.text !== '•') {
      word.original = word.text;
      word.text = '•';
      word.mark = 'guess';
      word.alts = [];
    }
  }

  // Yazı boyutu harf geometrisinden: çıkıntılı harf (b, d, h, büyük harf, rakam, i noktası) içeren
  // ve aksanlı büyük harf içermeyen kelimenin mürekkep yüksekliği ≈ 0,69 em; alt çıkıntı
  // (g, p, y, ş, ç, virgül) varsa ≈ 0,90 em. Aksan/çıkıntı belirsizse tahmin yapılmaz.
  function sizeFromGlyphs(text, heightPt) {
    if (/[İÖÜĞÂÎÛÇŞ"'^`~´¨]/u.test(text) || text.length < 2) return 0;
    const core = text.replace(/[.:!?)(\]\[%/\-–—«»“”‘’]/g, '');
    if (core.length < 2 || !/^[\p{L}\d,;]+$/u.test(core)) return 0;
    const up = /[bdfhklA-Z0-9ijöüğî]/.test(core);
    if (!up) return 0;
    const down = /[gjpqyşçğ,;]/.test(text);
    return heightPt / (down ? 0.9 : 0.69);
  }

  // Sayfadaki yazı boyutlarını kümeler ve yaygın değerlere oturtur (ör. 10,8 / 11,3 → 11).
  function snapSizes(words) {
    const sizes = words.filter((w) => w.ocr).map((w) => w.size).sort((a, b) => a - b);
    const clusters = [];
    for (const v of sizes) {
      const c = clusters[clusters.length - 1];
      if (c && v <= c[0] * 1.09) c.push(v); else clusters.push([v]);
    }
    const snapped = clusters.map((c) => {
      const m = median(c);
      const half = Math.round(m * 2) / 2;
      return { lo: c[0], hi: c[c.length - 1], size: Math.abs(m - Math.round(m)) <= 0.3 ? Math.round(m) : half };
    });
    for (const w of words) {
      if (!w.ocr) continue;
      const c = snapped.find((k) => w.size >= k.lo && w.size <= k.hi);
      if (c) w.size = c.size;
    }
  }

  // Taramada mürekkep bulanıklığı harfleri olduğundan büyük gösterir. Word metni yeniden dizdiğinde
  // fazladan 0,5 pt bile satır kaymasına yol açar. Her boyut kümesi için satırların asıl
  // genişliğine sığan en büyük boyut, yazı tipinin gerçek ölçüleriyle bulunur.
  function fitSizes(words, font) {
    const g = document.createElement('canvas').getContext('2d');
    const probe = 'Hamburgefonstiv ğüşİöç 0123456789';
    g.font = `40px "${font}", monospace`;
    const a = g.measureText(probe).width;
    g.font = '40px monospace';
    if (Math.abs(a - g.measureText(probe).width) < 0.5) return; // yazı tipi bu sistemde yok: ölçülemez
    const bySize = new Map();
    for (const line of groupLines(words.filter((w) => w.ocr))) {
      if (line.words.length < 4) continue;
      const size = line.words[0].size;
      if (line.words.some((w) => w.size !== size)) continue;
      let natural = 0;
      for (const w of line.words) {
        g.font = `${w.bold ? 'bold ' : ''}${size}px "${font}"`;
        natural += g.measureText(w.text).width;
      }
      g.font = `${size}px "${font}"`;
      natural += g.measureText(' ').width * (line.words.length - 1);
      const fit = (size * (line.x1 - line.x0)) / natural;
      if (!bySize.has(size)) bySize.set(size, []);
      bySize.get(size).push(fit);
    }
    for (const [size, fits] of bySize) {
      fits.sort((p, q) => p - q);
      const fit = fits[Math.floor(fits.length * 0.2)];
      if (!(fit < size) || fit < size * 0.88) continue;
      let best = Math.round(fit * 2) / 2;
      if (best > fit * 1.01) best -= 0.5;
      for (const w of words) if (w.ocr && w.size === size) w.size = best;
    }
  }

  function ocrWords(json, scale) {
    const words = [];
    for (const block of json.blocks || []) {
      for (const para of block.paragraphs || []) {
        for (const line of para.lines || []) {
          const rowHeight = line.rowAttributes && line.rowAttributes.rowHeight;
          const lineBox = line.bbox;
          const size = ((rowHeight || (lineBox.y1 - lineBox.y0) * 0.8) / 0.92) / scale;
          const base = line.baseline;
          const lineWords = [];
          for (const w of line.words || []) {
            const text = (w.text || '').trim().normalize('NFC');
            if (!text) continue;
            const b = w.bbox;
            const cx = (b.x0 + b.x1) / 2;
            const baseline = base && base.x1 !== base.x0
              ? base.y0 + ((base.y1 - base.y0) * (cx - base.x0)) / (base.x1 - base.x0) : b.y1;
            const word = {
              text, x0: b.x0 / scale, x1: b.x1 / scale, y0: b.y0 / scale, y1: b.y1 / scale,
              baseline: baseline / scale, size: Math.max(4, Math.min(96, size)),
              bold: false, italic: false, spaceAfter: true, conf: Math.round(w.confidence), ocr: true,
            };
            classify(word, w.choices);
            words.push(word);
            lineWords.push(word);
          }
          // Satırın yazı boyutu: uygun kelimelerin harf geometrisi tahminlerinin ortancası.
          const est = lineWords.map((w) => sizeFromGlyphs(w.text, w.y1 - w.y0)).filter((v) => v > 3);
          if (est.length) {
            const lineSize = Math.max(4, Math.min(96, median(est)));
            for (const w of lineWords) w.size = lineSize;
          }
          // Satır başındaki madde işareti çoğu zaman "e", "o", "®" gibi okunur; ardından geniş boşluk gelir.
          fixBullet(lineWords[0], lineWords[1]);
        }
      }
    }
    return words;
  }

  // Kalınlık: kelime kutusundaki mürekkep yoğunluğu, sayfa ortancasından belirgin fazlaysa.
  // Kalınlık: harf gövdesi kalınlığı (yatay mürekkep koşularının ortalaması) yazı boyutuna oranla
  // sayfanın ortancasından belirgin büyükse kelime kalındır. Yoğunluktan farklı olarak harf
  // biçimine ve boyutuna duyarsızdır.
  function markBold(words, gray, w, scale) {
    const stroke = (word) => {
      const x0 = Math.max(0, Math.floor(word.x0 * scale));
      const x1 = Math.min(w - 1, Math.ceil(word.x1 * scale));
      const hgt = (word.y1 - word.y0) * scale;
      const y0 = Math.max(0, Math.floor(word.y0 * scale + hgt * 0.3));
      const y1 = Math.ceil(word.y1 * scale - hgt * 0.3);
      let runs = 0;
      let total = 0;
      for (let y = y0; y < y1; y++) {
        let len = 0;
        for (let x = x0; x <= x1; x++) {
          if (x < x1 && gray[y * w + x] < 128) len++;
          else if (len) { runs++; total += len; len = 0; }
        }
      }
      return runs ? total / runs / (word.size * scale) : 0;
    };
    const ratios = words.map((wd) => (wd.text.replace(/[^\p{L}\d]/gu, '').length >= 2 ? stroke(wd) : 0));
    const m = median(ratios.filter((r) => r > 0), 0);
    if (!m) return;
    words.forEach((wd, i) => { if (ratios[i] > m * 1.3) wd.bold = true; });
    // Ölçülemeyen kısa kelimeler ("1.", "-") aynı satırdaki en yakın kelimenin kalınlığını alır.
    const measured = words.filter((wd, i) => ratios[i]);
    words.forEach((wd, i) => {
      if (ratios[i]) return;
      let best = null;
      for (const o of measured) {
        if (Math.abs(o.baseline - wd.baseline) > wd.size * 0.3) continue;
        const d = o.x0 > wd.x1 ? o.x0 - wd.x1 : wd.x0 - o.x1;
        if (d >= 0 && d < wd.size * 1.5 && (!best || d < best.d)) best = { d, o };
      }
      if (best) wd.bold = best.o.bold;
    });
  }


  /* ---------- Çizgiler ve tablolar ---------- */

  function detectRulings(gray, w, h, scale, textHeightPt, level = 150) {
    const ink = (i) => gray[i] < level;
    const maxThick = Math.max(3, Math.round(3 * scale));
    const gapTol = Math.max(2, Math.round(scale));

    const runsOf = (len, count, at) => {
      const runs = [];
      for (let line = 0; line < count; line++) {
        let start = -1;
        let last = -1;
        for (let p = 0; p <= len; p++) {
          const on = p < len && ink(at(line, p));
          if (on) {
            if (start < 0) start = p;
            last = p;
          } else if (start >= 0 && p - last > gapTol) {
            runs.push({ line, a: start, b: last });
            start = -1;
          }
        }
      }
      return runs;
    };

    // Ardışık satırlardaki örtüşen koşuları tek çizgide birleştirir.
    const mergeRuns = (runs, minLen) => {
      const long = runs.filter((r) => r.b - r.a + 1 >= minLen).sort((p, q) => p.line - q.line || p.a - q.a);
      const lines = [];
      const open = [];
      for (const r of long) {
        let target = null;
        for (const l of open) {
          if (r.line - l.lineEnd <= 1 && Math.min(r.b, l.b) - Math.max(r.a, l.a) > 0.5 * Math.min(r.b - r.a, l.b - l.a)) { target = l; break; }
        }
        if (target) {
          target.lineEnd = r.line;
          target.a = Math.min(target.a, r.a);
          target.b = Math.max(target.b, r.b);
        } else {
          const l = { lineStart: r.line, lineEnd: r.line, a: r.a, b: r.b };
          open.push(l);
          lines.push(l);
        }
        for (let i = open.length - 1; i >= 0; i--) if (r.line - open[i].lineEnd > 1) open.splice(i, 1);
      }
      return lines.filter((l) => l.lineEnd - l.lineStart + 1 <= maxThick);
    };

    const hMin = Math.round(25 * scale);
    const vMin = Math.round(Math.max(12, textHeightPt * 1.1) * scale);
    // Gerçek çizgi boyunca dolu, iki yanı ise boştur. Metin satırlarının alt/üst kenarları ve harf
    // gövdeleri bu sınamayı geçemez.
    const side = Math.max(2, Math.round(scale * 0.8));
    const solid = (l, at, len) => {
      const fill = (line) => {
        if (line < 0 || line >= len) return 0;
        let n = 0;
        for (let p = l.a; p <= l.b; p++) if (ink(at(line, p))) n++;
        return n / (l.b - l.a + 1);
      };
      let core = 0;
      for (let line = l.lineStart; line <= l.lineEnd; line++) core = Math.max(core, fill(line));
      return core >= 0.85 && fill(l.lineStart - side) < 0.4 && fill(l.lineEnd + side) < 0.4;
    };
    const H = mergeRuns(runsOf(w, h, (y, x) => y * w + x), hMin)
      .filter((l) => solid(l, (y, x) => y * w + x, h))
      .map((l) => ({ y: (l.lineStart + l.lineEnd + 1) / 2 / scale, x0: l.a / scale, x1: (l.b + 1) / scale }));
    const V = mergeRuns(runsOf(h, w, (x, y) => y * w + x), vMin)
      .filter((l) => solid(l, (x, y) => y * w + x, w))
      .map((l) => ({ x: (l.lineStart + l.lineEnd + 1) / 2 / scale, y0: l.a / scale, y1: (l.b + 1) / scale }));
    return { H, V };
  }

  function cluster(values, tol) {
    const s = [...values].sort((a, b) => a - b);
    const groups = [];
    for (const v of s) {
      const g = groups[groups.length - 1];
      if (g && v - g[g.length - 1] <= tol) g.push(v); else groups.push([v]);
    }
    return groups.map((g) => g.reduce((a, b) => a + b, 0) / g.length);
  }

  function buildTables(rulings, pageW, pageH) {
    const tol = 3;
    const segs = [...rulings.H.map((s) => ({ ...s, kind: 'h' })), ...rulings.V.map((s) => ({ ...s, kind: 'v' }))];
    const parent = segs.map((_, i) => i);
    const find = (i) => (parent[i] === i ? i : (parent[i] = find(parent[i])));
    for (let i = 0; i < segs.length; i++) {
      for (let j = i + 1; j < segs.length; j++) {
        const [a, b] = segs[i].kind === 'h' ? [segs[i], segs[j]] : [segs[j], segs[i]];
        if (a.kind !== 'h' || b.kind !== 'v') continue;
        if (b.x >= a.x0 - tol && b.x <= a.x1 + tol && a.y >= b.y0 - tol && a.y <= b.y1 + tol) parent[find(i)] = find(j);
      }
    }
    const comps = new Map();
    segs.forEach((s, i) => {
      const r = find(i);
      if (!comps.has(r)) comps.set(r, []);
      comps.get(r).push(s);
    });
    const tables = [];
    for (const list of comps.values()) {
      const hs = list.filter((s) => s.kind === 'h');
      const vs = list.filter((s) => s.kind === 'v');
      if (hs.length < 2 || vs.length < 2) continue;
      const x0 = Math.min(...hs.map((s) => s.x0), ...vs.map((s) => s.x));
      const x1 = Math.max(...hs.map((s) => s.x1), ...vs.map((s) => s.x));
      const y0 = Math.min(...vs.map((s) => s.y0), ...hs.map((s) => s.y));
      const y1 = Math.max(...vs.map((s) => s.y1), ...hs.map((s) => s.y));
      if (x1 - x0 < 20 || y1 - y0 < 8) continue;
      const xs = cluster([x0, x1, ...vs.map((s) => s.x)], 4);
      const ys = cluster([y0, y1, ...hs.map((s) => s.y)], 4);
      const nr = ys.length - 1;
      const nc = xs.length - 1;
      if (nr < 1 || nc < 1) continue;
      // Sayfayı çevreleyen tek hücreli çerçeve süs kabul edilir, tablo yapılmaz.
      if (nr === 1 && nc === 1 && (x1 - x0) * (y1 - y0) > pageW * pageH * 0.45) continue;
      // Bir hücre kenarının ne kadarını (parçalı da olsa) çizgiler kaplıyor?
      const coverage = (segs, b0, b1) => {
        const parts = segs.map(([a0, a1]) => [Math.max(a0, b0), Math.min(a1, b1)]).filter(([a, b]) => b > a).sort((p, q) => p[0] - q[0]);
        let total = 0;
        let end = b0;
        for (const [a, b] of parts) { if (b > end) { total += b - Math.max(a, end); end = b; } }
        return total / Math.max(1e-6, b1 - b0);
      };
      const hasV = (k, r) => coverage(vs.filter((v) => Math.abs(v.x - xs[k]) <= tol + 1).map((v) => [v.y0, v.y1]), ys[r], ys[r + 1]) >= 0.5;
      const hasH = (k, c) => coverage(hs.filter((h) => Math.abs(h.y - ys[k]) <= tol + 1).map((h) => [h.x0, h.x1]), xs[c], xs[c + 1]) >= 0.5;
      const id = (r, c) => r * nc + c;
      const up = Array.from({ length: nr * nc }, (_, i) => i);
      const root = (i) => (up[i] === i ? i : (up[i] = root(up[i])));
      for (let r = 0; r < nr; r++) {
        for (let c = 0; c < nc; c++) {
          if (c + 1 < nc && !hasV(c + 1, r)) up[root(id(r, c + 1))] = root(id(r, c));
          if (r + 1 < nr && !hasH(r + 1, c)) up[root(id(r + 1, c))] = root(id(r, c));
        }
      }
      const groups = new Map();
      for (let r = 0; r < nr; r++) for (let c = 0; c < nc; c++) {
        const g = root(id(r, c));
        if (!groups.has(g)) groups.set(g, []);
        groups.get(g).push([r, c]);
      }
      const cells = [];
      for (const members of groups.values()) {
        const r0 = Math.min(...members.map((m) => m[0]));
        const r1 = Math.max(...members.map((m) => m[0]));
        const c0 = Math.min(...members.map((m) => m[1]));
        const c1 = Math.max(...members.map((m) => m[1]));
        if (members.length === (r1 - r0 + 1) * (c1 - c0 + 1)) cells.push({ r0, r1, c0, c1, words: [] });
        else for (const [r, c] of members) cells.push({ r0: r, r1: r, c0: c, c1: c, words: [] });
      }
      tables.push({ kind: 'table', x0, y0, x1, y1, xs, ys, cells });
    }
    return tables;
  }

  /* ---------- Resimler ---------- */

  function detectFigures(gray, w, h, scale, words, tables, rulings) {
    const cell = Math.max(2, Math.round(3 * scale));
    const gw = Math.ceil(w / cell);
    const gh = Math.ceil(h / cell);
    const grid = new Uint8Array(gw * gh);
    for (let gy = 0; gy < gh; gy++) {
      for (let gx = 0; gx < gw; gx++) {
        let ink = 0;
        let n = 0;
        for (let y = gy * cell; y < Math.min(h, (gy + 1) * cell); y += 2) {
          for (let x = gx * cell; x < Math.min(w, (gx + 1) * cell); x += 2) { n++; if (gray[y * w + x] < 215) ink++; }
        }
        if (ink / n > 0.06) grid[gy * gw + gx] = 1;
      }
    }
    const clear = (x0, y0, x1, y1) => {
      const a = Math.max(0, Math.floor((x0 * scale) / cell));
      const b = Math.min(gw - 1, Math.floor((x1 * scale) / cell));
      const c = Math.max(0, Math.floor((y0 * scale) / cell));
      const d = Math.min(gh - 1, Math.floor((y1 * scale) / cell));
      for (let y = c; y <= d; y++) for (let x = a; x <= b; x++) grid[y * gw + x] = 0;
    };
    for (const wd of words) {
      const pad = wd.size * 0.3;
      clear(wd.x0 - pad, wd.y0 - pad, wd.x1 + pad, wd.y1 + pad);
    }
    for (const t of tables) clear(t.x0 - 2, t.y0 - 2, t.x1 + 2, t.y1 + 2);
    for (const l of rulings.H) clear(l.x0 - 2, l.y - 3, l.x1 + 2, l.y + 3);
    for (const l of rulings.V) clear(l.x - 3, l.y0 - 2, l.x + 3, l.y1 + 2);

    const seen = new Uint8Array(gw * gh);
    const figures = [];
    for (let i = 0; i < grid.length; i++) {
      if (!grid[i] || seen[i]) continue;
      let minX = gw, minY = gh, maxX = 0, maxY = 0, count = 0;
      const stack = [i];
      seen[i] = 1;
      while (stack.length) {
        const k = stack.pop();
        const x = k % gw;
        const y = (k - x) / gw;
        count++;
        if (x < minX) minX = x; if (x > maxX) maxX = x; if (y < minY) minY = y; if (y > maxY) maxY = y;
        for (let dy = -2; dy <= 2; dy++) {
          for (let dx = -2; dx <= 2; dx++) {
            const nx = x + dx;
            const ny = y + dy;
            if (nx < 0 || ny < 0 || nx >= gw || ny >= gh) continue;
            const j = ny * gw + nx;
            if (grid[j] && !seen[j]) { seen[j] = 1; stack.push(j); }
          }
        }
      }
      const fig = { kind: 'image', x0: (minX * cell) / scale, y0: (minY * cell) / scale, x1: ((maxX + 1) * cell) / scale, y1: ((maxY + 1) * cell) / scale };
      const fw = fig.x1 - fig.x0;
      const fh = fig.y1 - fig.y0;
      if (fw < 24 || fh < 24 || count < 12) continue;
      figures.push(fig);
    }
    return figures;
  }

  async function cropImage(canvas, scale, fig) {
    const c = document.createElement('canvas');
    const sx = Math.max(0, Math.floor(fig.x0 * scale));
    const sy = Math.max(0, Math.floor(fig.y0 * scale));
    c.width = Math.max(1, Math.min(canvas.width - sx, Math.ceil((fig.x1 - fig.x0) * scale)));
    c.height = Math.max(1, Math.min(canvas.height - sy, Math.ceil((fig.y1 - fig.y0) * scale)));
    const g = c.getContext('2d', { alpha: false });
    g.drawImage(canvas, sx, sy, c.width, c.height, 0, 0, c.width, c.height);
    // Çok renkli (fotoğraf) → JPEG, az renkli (logo, çizim) → PNG.
    const d = g.getImageData(0, 0, c.width, c.height).data;
    const colors = new Set();
    const step = Math.max(4, Math.floor(d.length / 4 / 4000) * 4);
    for (let i = 0; i < d.length && colors.size <= 256; i += step) colors.add(((d[i] >> 3) << 10) | ((d[i + 1] >> 3) << 5) | (d[i + 2] >> 3));
    const photo = colors.size > 256;
    const mime = photo ? 'image/jpeg' : 'image/png';
    return { bytes: await global.PdfRender.canvasBytes(c, mime, 0.88), mime };
  }

  /* ---------- Düzen çıkarımı ---------- */

  // Kelimeleri satırlara ayırır (taban çizgisi ve dikey örtüşmeye göre).
  function groupLines(words) {
    const sorted = [...words].sort((a, b) => a.baseline - b.baseline || a.x0 - b.x0);
    const lines = [];
    for (const wd of sorted) {
      let best = null;
      for (let i = lines.length - 1; i >= Math.max(0, lines.length - 4); i--) {
        const l = lines[i];
        const overlap = Math.min(l.y1, wd.y1) - Math.max(l.y0, wd.y0);
        if (Math.abs(l.baseline - wd.baseline) < Math.max(l.size, wd.size) * 0.45
            && overlap > 0.4 * Math.min(l.y1 - l.y0, wd.y1 - wd.y0)) { best = l; break; }
      }
      if (best) {
        best.words.push(wd);
        best.y0 = Math.min(best.y0, wd.y0);
        best.y1 = Math.max(best.y1, wd.y1);
      } else {
        lines.push({ words: [wd], baseline: wd.baseline, y0: wd.y0, y1: wd.y1, size: wd.size });
      }
    }
    for (const l of lines) {
      l.words.sort((a, b) => a.x0 - b.x0);
      l.x0 = Math.min(...l.words.map((w) => w.x0));
      l.x1 = Math.max(...l.words.map((w) => w.x1));
      l.size = median(l.words.map((w) => w.size), l.size);
      l.baseline = median(l.words.map((w) => w.baseline), l.baseline);
    }
    return lines.sort((a, b) => a.baseline - b.baseline);
  }

  function splitAxis(atoms, axis, minGap) {
    const a0 = axis === 'y' ? 'y0' : 'x0';
    const a1 = axis === 'y' ? 'y1' : 'x1';
    const sorted = [...atoms].sort((p, q) => p[a0] - q[a0]);
    const groups = [];
    let end = -Infinity;
    for (const at of sorted) {
      if (!groups.length || at[a0] - end >= minGap) { groups.push([at]); end = at[a1]; }
      else { groups[groups.length - 1].push(at); end = Math.max(end, at[a1]); }
    }
    return groups;
  }

  const bbox = (atoms) => ({
    x0: Math.min(...atoms.map((a) => a.x0)), y0: Math.min(...atoms.map((a) => a.y0)),
    x1: Math.max(...atoms.map((a) => a.x1)), y1: Math.max(...atoms.map((a) => a.y1)),
  });

  // Sütunların satırları hizalıysa (form, kenarlıksız tablo) satır satır bölmek daha doğrudur.
  function rowsAligned(cols, size) {
    const base = cols.map((c) => groupLines(c.filter((a) => a.kind === 'word')).map((l) => l.baseline));
    if (base.some((b) => !b.length)) return false;
    let match = 0;
    let total = 0;
    for (let i = 1; i < base.length; i++) {
      for (const y of base[i]) {
        total++;
        if (base[0].some((y0) => Math.abs(y0 - y) < size * 0.4)) match++;
      }
    }
    return total > 0 && match / total > 0.6;
  }

  function xyCut(atoms, metrics, depth = 0) {
    if (atoms.length <= 1 || depth > 24) return { type: 'leaf', atoms };
    const cols = splitAxis(atoms, 'x', metrics.colGap);
    const bands = splitAxis(atoms, 'y', metrics.bandGap);
    const box = bbox(atoms);
    const tall = box.y1 - box.y0 > metrics.lineH * 3;
    if (cols.length > 1 && tall && !rowsAligned(cols, metrics.size)) {
      return { type: 'cols', parts: cols.map((c) => xyCut(c, metrics, depth + 1)) };
    }
    if (bands.length > 1) return { type: 'stack', parts: bands.map((b) => xyCut(b, metrics, depth + 1)) };
    if (cols.length > 1) return { type: 'cols', parts: cols.map((c) => xyCut(c, metrics, depth + 1)) };
    return { type: 'leaf', atoms };
  }

  // Satırlardan paragraf: aralık, yazı boyutu, madde işareti ve satır sonu boşluğuna göre.
  const BULLET = /^([•·▪■◦●○\-–—*]|\(?\d{1,3}[.)]|\(?[a-zçğıöşü][.)]|[IVX]{1,4}[.)])$/u;

  function groupParagraphs(lines, left, right) {
    const paras = [];
    let cur = null;
    const width = right - left;
    lines.forEach((line, i) => {
      const prev = lines[i - 1];
      let start = !cur;
      if (cur && prev) {
        const gap = line.baseline - prev.baseline;
        const lead = cur.lines.length > 1 ? cur.lead : prev.size * 1.25;
        const sizeChange = Math.abs(line.size - prev.size) > Math.max(prev.size, line.size) * 0.15;
        const bigGap = gap > lead * 1.35 || gap > prev.size * 2.2;
        const prevShort = prev.x1 < right - width * 0.12 && !/[-‐]$/.test(prev.words[prev.words.length - 1].text);
        const bullet = BULLET.test(line.words[0].text) && line.words.length > 1;
        const indented = line.x0 - cur.lines[0].x0 > prev.size * 1.2 && cur.lines.length > 1 && line.x0 > cur.minX + prev.size;
        start = bigGap || sizeChange || bullet || (prevShort && cur.lines.length >= 1 && !cur.centered) || indented;
      }
      if (start) {
        cur = { lines: [line], minX: line.x0, lead: line.size * 1.2 };
        paras.push(cur);
      } else {
        cur.lines.push(line);
        cur.minX = Math.min(cur.minX, line.x0);
        const gaps = cur.lines.slice(1).map((l, k) => l.baseline - cur.lines[k].baseline);
        cur.lead = median(gaps, cur.lead);
      }
      // Ortalanmış satır dizileri tek paragrafta kalabilir.
      const lg = line.x0 - left;
      const rg = right - line.x1;
      cur.centered = cur.lines.every((l) => Math.abs((l.x0 - left) - (right - l.x1)) < Math.max(6, width * 0.04)) && lg > width * 0.08 && rg > width * 0.08;
    });
    return paras;
  }

  function alignmentOf(para, left, right) {
    const width = right - left;
    const tol = Math.max(4, width * 0.03);
    const ls = para.lines;
    const centered = ls.every((l) => Math.abs((l.x0 - left) - (right - l.x1)) < tol) && ls[0].x0 - left > width * 0.06;
    if (centered) return 'center';
    const rightAligned = ls.every((l) => right - l.x1 < tol) && ls.some((l) => l.x0 - left > width * 0.15);
    if (rightAligned) return 'right';
    if (ls.length >= 2 && ls.slice(0, -1).every((l) => right - l.x1 < tol && l.x0 - para.minX < tol + 30)) return 'justify';
    return 'left';
  }

  // noTabs: iki yana yaslı paragrafta geniş boşluklar sekme değil, gerilmiş kelime aralığıdır.
  function runsForLine(line, left, right, tabs, noTabs) {
    const runs = [];
    line.words.forEach((wd, i) => {
      const prev = line.words[i - 1];
      if (prev) {
        const gap = wd.x0 - prev.x1;
        if (!noTabs && gap > Math.max(prev.size * 1.6, 14)) {
          const atRight = i === line.words.length - 1 && right - wd.x1 < 3;
          const pos = atRight ? wd.x1 - left : wd.x0 - left;
          tabs.push({ pos, type: atRight ? 'right' : 'left' });
          runs.push({ tab: true });
        } else if (prev.spaceAfter || gap > prev.size * 0.18) {
          runs.push({ text: ' ', size: prev.size, font: prev.font });
        }
      }
      runs.push(wordRun(wd));
    });
    return runs;
  }

  function wordRun(wd) {
    const r = { text: wd.text, size: Math.round(wd.size * 2) / 2, font: wd.font, bold: wd.bold, italic: wd.italic, color: wd.color };
    if (wd.mark) {
      r.highlight = wd.mark;
      const parts = [];
      if (wd.mark === 'unreadable') parts.push(`OCR bu kelimeden emin değil (güven %${wd.conf}). En olası okuma: "${wd.text}".`);
      else if (wd.original) parts.push(`OCR "${wd.original}" okudu, "${wd.text}" olarak düzeltildi (güven %${wd.conf}).`);
      else parts.push(`OCR tahmini (güven %${wd.conf}).`);
      if (wd.alts && wd.alts.length) parts.push(`Diğer olasılıklar: ${wd.alts.join(', ')}.`);
      r.comment = parts.join(' ');
    }
    return r;
  }

  // Aynı biçimli ardışık run'ları birleştirir (yorumlu ve sekmeli olanlar hariç).
  function mergeRuns(runs) {
    const out = [];
    const same = (a, b) => !a.tab && !b.tab && !a.br && !b.br && !a.comment && !b.comment && a.bold === b.bold
      && a.italic === b.italic && a.size === b.size && a.font === b.font && a.color === b.color && a.highlight === b.highlight;
    for (const r of runs) {
      const last = out[out.length - 1];
      if (r.text === ' ' && last && !last.tab && !last.highlight) { last.text += ' '; continue; }
      if (last && same(last, r)) last.text += r.text;
      else out.push({ ...r });
    }
    return out;
  }

  function paragraphBlock(para, ctx, opts) {
    // textRight: sütun hücresinde metnin asıl sağ kenarı (hücre sınırı sütun aralığının ortasındadır).
    const align = alignmentOf(para, ctx.left, ctx.textRight || ctx.right);
    const noTabs = align === 'justify';
    const tabs = [];
    let runs = [];
    // Madde işaretli paragraf: işaret + sekme, metin asılı girintiyle hizalanır.
    const head = para.lines[0].words;
    const symbol = /^[•·▪■◦●○\-–—*]$/u.test(head[0].text);
    const hanging = head.length > 1 && BULLET.test(head[0].text) && head[1].x0 - head[0].x1 > head[0].size * (symbol ? 0.4 : 0.9);
    para.lines.forEach((line, i) => {
      if (i === 0 && hanging) {
        runs.push(wordRun(head[0]), { tab: true });
        runs = runs.concat(runsForLine({ ...line, words: head.slice(1) }, ctx.left, ctx.right, tabs, noTabs));
        return;
      }
      if (i > 0) {
        const prevWords = para.lines[i - 1].words;
        const lastRun = runs[runs.length - 1];
        const prevText = prevWords[prevWords.length - 1].text;
        // Satır sonu tirelemesini kaldır ("geliş-" + "tirme" → "geliştirme").
        if (!opts.keepLines && /\p{Ll}[-‐]$/u.test(prevText) && /^\p{Ll}/u.test(line.words[0].text) && lastRun && lastRun.text) {
          lastRun.text = lastRun.text.replace(/[-‐]$/, '');
        } else if (opts.keepLines || align === 'center' || align === 'right') {
          runs.push({ br: true });
        } else {
          runs.push({ text: ' ' });
        }
      }
      runs = runs.concat(runsForLine(line, ctx.left, ctx.right, tabs, noTabs));
    });
    const size = median(para.lines.map((l) => l.size), opts.size);
    const first = para.lines[0];
    const rest = para.lines.slice(1);
    const indLeftX = hanging ? head[1].x0 : rest.length ? Math.min(...rest.map((l) => l.x0)) : first.x0;
    const lead = para.lines.length > 1 ? para.lead : size * 1.2;
    const block = {
      type: 'p',
      runs: mergeRuns(runs),
      align,
      line: Math.max(lead, size * 1.02),
      lineRule: 'exact',
      tabs: dedupeTabs(tabs),
      top: first.baseline - size * 0.85,
      nLines: para.lines.length,
      firstBaseline: first.baseline,
      lastBaseline: para.lines[para.lines.length - 1].baseline,
      bottom: para.lines[para.lines.length - 1].baseline + size * 0.3,
    };
    if (align === 'left' || align === 'justify') {
      block.indLeft = Math.max(0, indLeftX - ctx.left);
      block.indFirst = first.x0 - indLeftX;
      if (hanging) block.tabs = dedupeTabs([...block.tabs, { pos: block.indLeft, type: 'left' }]);
      if (para.lines.length > 1) block.indRight = Math.max(0, ctx.right - Math.max(...para.lines.map((l) => l.x1)) - 1);
    } else if (align === 'right') {
      block.indRight = Math.max(0, ctx.right - Math.max(...para.lines.map((l) => l.x1)));
    }
    return block;
  }

  function dedupeTabs(tabs) {
    const out = [];
    for (const t of tabs.sort((a, b) => a.pos - b.pos)) {
      if (!out.some((o) => Math.abs(o.pos - t.pos) < 4)) out.push(t);
    }
    return out;
  }

  function leafBlocks(atoms, ctx, opts, page) {
    const out = [];
    const words = atoms.filter((a) => a.kind === 'word');
    const others = atoms.filter((a) => a.kind !== 'word').sort((a, b) => a.y0 - b.y0);
    const lines = groupLines(words);
    const paras = groupParagraphs(lines, ctx.left, ctx.textRight || ctx.right);
    const items = [
      ...paras.map((p) => ({ y: p.lines[0].y0, para: p })),
      ...others.map((o) => ({ y: o.y0, atom: o })),
    ].sort((a, b) => a.y - b.y);
    for (const it of items) {
      if (it.para) out.push(paragraphBlock(it.para, ctx, opts));
      else if (it.atom.kind === 'table') out.push(tableBlock(it.atom, ctx, opts));
      else out.push(imageBlock(it.atom, ctx, page));
    }
    return out;
  }

  function imageBlock(fig, ctx) {
    const maxW = ctx.right - ctx.left;
    const s = Math.min(1, maxW / (fig.x1 - fig.x0));
    return {
      type: 'image', bytes: fig.bytes, mime: fig.mime,
      width: (fig.x1 - fig.x0) * s, height: (fig.y1 - fig.y0) * s,
      indLeft: Math.max(0, Math.min(maxW - (fig.x1 - fig.x0) * s, fig.x0 - ctx.left)),
      top: fig.y0, bottom: fig.y1,
    };
  }

  // Hücre içeriği satır yüksekliğini aşmasın: önce boşluklar, sonra satır aralığı daraltılır.
  // Aksi hâlde Word satırı büyütür ve tablonun altındaki her şey aşağı kayar.
  function fitCell(blocks, height) {
    if (!blocks.length || blocks.some((b) => b.type !== 'p')) return;
    const avail = height - 1;
    const lines = () => blocks.reduce((a, b) => a + b.nLines * b.line, 0);
    let total = lines() + blocks.reduce((a, b) => a + (b.before || 0), 0);
    if (total <= avail) return;
    for (const b of blocks) b.before = 0;
    total = lines();
    if (total <= avail) return;
    const k = avail / total;
    for (const b of blocks) {
      const size = Math.max(...b.runs.filter((r) => r.size).map((r) => r.size), 1);
      b.line = Math.max(size * 1.0, b.line * k);
    }
  }

  function tableBlock(t, ctx, opts) {
    const nr = t.ys.length - 1;
    const nc = t.xs.length - 1;
    const widths = t.xs.slice(1).map((x, i) => x - t.xs[i]);
    const at = (r, c) => t.cells.find((cl) => r >= cl.r0 && r <= cl.r1 && c >= cl.c0 && c <= cl.c1);
    const rows = [];
    for (let r = 0; r < nr; r++) {
      const cells = [];
      for (let c = 0; c < nc; c++) {
        const cl = at(r, c);
        if (!cl || cl.c0 !== c) continue;
        const span = cl.c1 - cl.c0 + 1;
        if (cl.r0 !== r) { cells.push({ span, vmerge: 'continue' }); continue; }
        const left = t.xs[cl.c0] + 2.85;
        const right = t.xs[cl.c1 + 1] - 2.85;
        const top = t.ys[cl.r0];
        const bottom = t.ys[cl.r1 + 1];
        const inner = { left, right, top };
        const blocks = layoutFlow(cl.words.map((w) => ({ ...w, kind: 'word' })), inner, opts, null, true);
        let valign;
        if (cl.words.length) {
          const b = bbox(cl.words);
          const gt = b.y0 - top;
          const gb = bottom - b.y1;
          if (Math.abs(gt - gb) < Math.max(3, (bottom - top) * 0.12) && gt > 4) valign = 'center';
          else if (gb < gt * 0.5 && gt > 8) valign = 'bottom';
        }
        // Dikey ortalama ile çakışmasın diye hücredeki ilk boşluk sıfırlanır.
        if (valign && blocks[0]) blocks[0].before = 0;
        fitCell(blocks, bottom - top);
        cells.push({ span, vmerge: cl.r1 > cl.r0 ? 'restart' : null, blocks, valign });
      }
      rows.push({ height: t.ys[r + 1] - t.ys[r], cells });
    }
    return { type: 'table', widths, indent: t.x0 - ctx.left, borders: true, rows, top: t.y0, bottom: t.y1 };
  }

  // Düzen ağacından blok listesi; bloklar arası dikey boşluklar "before" olarak korunur.
  function emitNode(node, ctx, opts, page) {
    if (node.type === 'leaf') return leafBlocks(node.atoms, ctx, opts, page);
    if (node.type === 'stack') return node.parts.flatMap((p) => emitNode(p, ctx, opts, page));
    // Sütunlar: tek satırlık ve hizalı ise sekmeli paragraf, değilse kenarlıksız düzen tablosu.
    const all = collectAtoms(node);
    if (all.every((x) => x.kind === 'word') && groupLines(all).length === 1) return leafBlocks(all, ctx, opts, page);
    const boxes = node.parts.map((p) => bbox(collectAtoms(p)));
    const bounds = [ctx.left];
    for (let i = 1; i < boxes.length; i++) bounds.push((boxes[i - 1].x1 + boxes[i].x0) / 2);
    bounds.push(ctx.right);
    const box = bbox(boxes);
    // Tüm hücreler satırın üstünden başlar; geç başlayan sütun kendi boşluğunu korur.
    const cells = node.parts.map((p, i) => {
      const inner = { left: bounds[i] + (i ? 2 : 0), right: bounds[i + 1] - (i < boxes.length - 1 ? 2 : 0), top: box.y0, textRight: boxes[i].x1 };
      return { blocks: spacedBlocks(emitNode(p, inner, opts, page), inner.top, false) };
    });
    return [{
      type: 'table', borders: false, indent: 0,
      widths: bounds.slice(1).map((b, i) => b - bounds[i]),
      rows: [{ cells }],
      top: box.y0, bottom: box.y1,
    }];
  }

  function collectAtoms(node) {
    return node.type === 'leaf' ? node.atoms : node.parts.flatMap(collectAtoms);
  }

  // Ardışık bloklar arasındaki dikey boşluğu "before" boşluğuna çevirir.
  function spacedBlocks(blocks, startY, inCell) {
    let cursor = startY;
    let prevBaseline = null;
    for (const b of blocks) {
      let before;
      if (b.type === 'p') {
        before = prevBaseline !== null && b.firstBaseline !== undefined
          ? b.firstBaseline - prevBaseline - b.line
          : (b.firstBaseline - cursor) - b.line * 0.8;
      } else {
        before = b.top - cursor;
      }
      b.before = Math.max(0, Math.round((before || 0) * 2) / 2);
      if (inCell && b === blocks[0]) b.before = Math.min(b.before, 6);
      cursor = b.bottom !== undefined ? b.bottom : cursor;
      prevBaseline = b.type === 'p' ? b.lastBaseline : null;
    }
    return blocks;
  }

  function layoutFlow(atoms, ctx, opts, page, inCell) {
    if (!atoms.length) return [];
    const words = atoms.filter((a) => a.kind === 'word');
    const size = median(words.map((w) => w.size), opts.size || 11);
    const lineH = median(words.map((w) => w.y1 - w.y0), size * 1.2);
    const metrics = { size, lineH, colGap: Math.max(size * 1.8, 14), bandGap: lineH * 0.9 };
    const tree = inCell ? { type: 'leaf', atoms } : xyCut(atoms, metrics);
    return spacedBlocks(emitNode(tree, ctx, { ...opts, size }, page), ctx.top, inCell);
  }

  /* ---------- Sayfa ve belge ---------- */

  // Tarama gürültüsünü (tek tük siyah noktalar) temizler: harf parçası olamayacak kadar küçük,
  // yalıtılmış mürekkep bileşenleri beyaza boyanır. gray ve img yerinde değiştirilir.
  function despeckle(gray, img, w, h, scale) {
    const maxArea = Math.max(3, Math.round(scale * scale * 0.8));
    const maxDim = Math.max(2, Math.round(scale));
    const seen = new Uint8Array(w * h);
    const stack = new Int32Array(maxArea * 8 + 16);
    const comp = new Int32Array(maxArea + 1);
    let removed = 0;
    for (let start = 0; start < gray.length; start++) {
      if (seen[start] || gray[start] >= 160) continue;
      let sp = 0;
      let n = 0;
      let big = false;
      stack[sp++] = start;
      seen[start] = 1;
      let minX = w, maxX = 0, minY = h, maxY = 0;
      while (sp) {
        const k = stack[--sp];
        if (n <= maxArea) comp[n] = k;
        n++;
        const x = k % w;
        const y = (k - x) / w;
        if (x < minX) minX = x; if (x > maxX) maxX = x; if (y < minY) minY = y; if (y > maxY) maxY = y;
        if (n > maxArea || maxX - minX >= maxDim || maxY - minY >= maxDim) big = true;
        for (let dy = -1; dy <= 1; dy++) {
          const yy = y + dy;
          if (yy < 0 || yy >= h) continue;
          for (let dx = -1; dx <= 1; dx++) {
            const xx = x + dx;
            if (xx < 0 || xx >= w) continue;
            const j = yy * w + xx;
            if (seen[j] || gray[j] >= 160) continue;
            seen[j] = 1;
            // Büyük bileşenler yalnızca işaretlenir; yığın taşmasın diye takip edilmeye devam edilir.
            if (sp < stack.length) stack[sp++] = j; else big = true;
          }
        }
      }
      if (big) continue;
      removed++;
      // Bileşenin kendisi ve açık tonlu hâlesi silinir; komşu çizgi/harf gövdesine dokunulmaz.
      for (let i = 0; i < n; i++) {
        const k = comp[i];
        const x = k % w;
        const y = (k - x) / w;
        for (let yy = Math.max(0, y - 1); yy <= Math.min(h - 1, y + 1); yy++) {
          for (let xx = Math.max(0, x - 1); xx <= Math.min(w - 1, x + 1); xx++) {
            const j = yy * w + xx;
            if (j !== k && gray[j] < 160) continue;
            gray[j] = 255;
            img.data[j * 4] = img.data[j * 4 + 1] = img.data[j * 4 + 2] = 255;
          }
        }
      }
    }
    return removed;
  }

  function canvasFrom(img) {
    const c = document.createElement('canvas');
    c.width = img.width;
    c.height = img.height;
    c.getContext('2d', { alpha: false }).putImageData(img, 0, 0);
    return c;
  }

  // Tablo hücrelerini ayrı ayrı tanır: çizgiler ve komşu hücreler OCR'yi şaşırtmaz.
  async function ocrCells(engine, source, scale, table) {
    const words = [];
    const inset = Math.max(2, 1.6 * scale);
    const pad = 14;
    const g = source.getContext('2d');
    for (const cell of table.cells) {
      const x0 = Math.round(table.xs[cell.c0] * scale + inset);
      const x1 = Math.round(table.xs[cell.c1 + 1] * scale - inset);
      const y0 = Math.round(table.ys[cell.r0] * scale + inset);
      const y1 = Math.round(table.ys[cell.r1 + 1] * scale - inset);
      if (x1 - x0 < 6 || y1 - y0 < 6) continue;
      const data = g.getImageData(x0, y0, x1 - x0, y1 - y0).data;
      let ink = 0;
      for (let i = 0; i < data.length; i += 4) if (data[i] < 140) ink++;
      if (ink < 12) continue;
      const c = document.createElement('canvas');
      c.width = x1 - x0 + pad * 2;
      c.height = y1 - y0 + pad * 2;
      const cg = c.getContext('2d', { alpha: false });
      cg.fillStyle = '#fff';
      cg.fillRect(0, 0, c.width, c.height);
      cg.drawImage(source, x0, y0, x1 - x0, y1 - y0, pad, pad, x1 - x0, y1 - y0);
      const json = await engine.recognize(await global.PdfRender.canvasBytes(c, 'image/png'), 6);
      for (const w of ocrWords(json, scale)) {
        const dx = (x0 - pad) / scale;
        const dy = (y0 - pad) / scale;
        w.x0 += dx; w.x1 += dx; w.y0 += dy; w.y1 += dy; w.baseline += dy;
        words.push(w);
      }
    }
    return words;
  }

  async function analyzePage(pdf, index, opts, onStep) {
    const page = await pdf.getPage(index + 1);
    const viewport = page.getViewport({ scale: 1 });
    const W = viewport.width;
    const H = viewport.height;
    let canvas = document.createElement('canvas');
    await global.PdfRender.renderPage(page, canvas, ANALYSIS_DPI, 40e6);
    let scale = canvas.width / W;
    const tc = await page.getTextContent();
    let words = textLayerWords(page, tc, viewport, opts.font);
    const quality = textQuality(words);
    const useOcr = opts.ocr === 'always' || (opts.ocr !== 'never' && !quality.good);
    let skew = 0;
    let img;
    let gray;
    let rulings = { H: [], V: [] };
    let tables = [];
    if (useOcr) {
      onStep('OCR için hazırlanıyor');
      await global.PdfRender.renderPage(page, canvas, OCR_DPI, 60e6);
      scale = canvas.width / W;
      skew = estimateSkew(grayOf(canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height)), canvas.width, canvas.height);
      if (skew) canvas = rotateCanvas(canvas, skew);
      img = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height);
      gray = grayOf(img);
      despeckle(gray, img, canvas.width, canvas.height, scale);
      // Taramada çizgiler bulanık ve gridir; daha açık tonlar da çizgi sayılır.
      if (opts.tables) rulings = detectRulings(gray, canvas.width, canvas.height, scale, 10, 190);
      tables = buildTables(rulings, W, H);
      const clean = canvasFrom(img);
      const engine = global.PdfOcr.engine(opts.lang);
      words = [];
      for (let t = 0; t < tables.length; t++) {
        onStep(`Tablo ${t + 1} hücreleri tanınıyor (OCR)`);
        words.push(...await ocrCells(engine, clean, scale, tables[t]));
      }
      // Sayfa OCR'sinde tablolar ve çizgiler beyazlatılır; metin akışını bozmasınlar.
      const cg = clean.getContext('2d');
      cg.fillStyle = '#fff';
      for (const t of tables) cg.fillRect(t.x0 * scale - 3, t.y0 * scale - 3, (t.x1 - t.x0) * scale + 6, (t.y1 - t.y0) * scale + 6);
      for (const l of rulings.H.filter((x) => x.x1 - x.x0 > 72)) cg.fillRect(l.x0 * scale - 2, l.y * scale - 3 * scale, (l.x1 - l.x0) * scale + 4, 6 * scale);
      for (const l of rulings.V.filter((x) => x.y1 - x.y0 > 48)) cg.fillRect(l.x * scale - 3 * scale, l.y0 * scale - 2, 6 * scale, (l.y1 - l.y0) * scale + 4);
      onStep('Metin tanınıyor (OCR)');
      const json = await engine.recognize(await global.PdfRender.canvasBytes(clean, 'image/png'), 3);
      clean.width = clean.height = 0;
      words.push(...ocrWords(json, scale));
      for (const w of words) w.font = opts.font;
      snapSizes(words);
      markBold(words, gray, canvas.width, scale);
      fitSizes(words, opts.font);
    } else {
      img = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height);
      gray = grayOf(img);
      const textH = median(words.map((w) => w.y1 - w.y0), 10);
      if (opts.tables) rulings = detectRulings(gray, canvas.width, canvas.height, scale, textH);
      tables = buildTables(rulings, W, H);
    }
    for (const w of words) w.color = sampleColor(img, scale, w);

    onStep('Resimler aranıyor');
    // Düşük güvenli OCR "kelimeleri" çoğu zaman resim içindeki desenlerdir; resim aramasını engellemesinler.
    const solid = words.filter((w) => !w.ocr || w.conf >= 60);
    let figures = opts.images ? detectFigures(gray, canvas.width, canvas.height, scale, solid, tables, rulings) : [];
    // Büyük kısmı (düşük güvenli de olsa) tanınmış kelimelerle kaplı bölge resim değil, bozuk metindir.
    figures = figures.filter((f) => {
      const area = (f.x1 - f.x0) * (f.y1 - f.y0);
      let covered = 0;
      for (const w of words) {
        const ix = Math.min(f.x1, w.x1) - Math.max(f.x0, w.x0);
        const iy = Math.min(f.y1, w.y1) - Math.max(f.y0, w.y0);
        if (ix > 0 && iy > 0) covered += ix * iy;
      }
      if (covered >= area * 0.5) return false;
      // Bir metin satırı yüksekliğindeki, kelimelere değen bölge bozuk/lekeli metindir.
      const lineH = median(words.map((w) => w.y1 - w.y0), 12);
      return f.y1 - f.y0 >= lineH * 1.8 || !words.some((w) => w.x0 < f.x1 && w.x1 > f.x0 && w.y0 < f.y1 && w.y1 > f.y0);
    });
    // Metni olmayan (OCR kapalı taranmış) sayfa parça parça değil, tek resim olarak aktarılır.
    if (opts.images && !words.length && !tables.length && figures.length) figures = [bbox(figures)].map((f) => ({ kind: 'image', ...f }));

    // Kelimeleri tablo hücrelerine ve resimlere dağıt.
    const inside = (w, b) => {
      const cx = (w.x0 + w.x1) / 2;
      const cy = (w.y0 + w.y1) / 2;
      return cx >= b.x0 && cx <= b.x1 && cy >= b.y0 && cy <= b.y1;
    };
    const free = [];
    for (const w of words) {
      const t = tables.find((tb) => inside(w, tb));
      if (t) {
        const cx = (w.x0 + w.x1) / 2;
        const cy = (w.y0 + w.y1) / 2;
        const c = t.xs.findIndex((x, i) => i < t.xs.length - 1 && cx >= x && cx <= t.xs[i + 1]);
        const r = t.ys.findIndex((y, i) => i < t.ys.length - 1 && cy >= y && cy <= t.ys[i + 1]);
        const cell = t.cells.find((cl) => r >= cl.r0 && r <= cl.r1 && c >= cl.c0 && c <= cl.c1);
        if (cell) { cell.words.push(w); continue; }
      }
      free.push(w);
    }
    // Çok metin içeren büyük "resim" alanı arka plandır (ör. antetli kâğıt); resim sayılmaz.
    figures = figures.filter((f) => {
      const chars = free.filter((w) => inside(w, f)).reduce((a, w) => a + w.text.length, 0);
      return !(chars > 40 && (f.x1 - f.x0) * (f.y1 - f.y0) > W * H * 0.2);
    });
    const textWords = free.filter((w) => !figures.some((f) => inside(w, f)));
    if (figures.length) {
      // Taramada temizlenmiş görüntüden, dijital sayfada daha yüksek çözünürlükten kesilir.
      let source;
      if (useOcr) source = canvasFrom(img);
      else {
        source = document.createElement('canvas');
        await global.PdfRender.renderPage(page, source, FIGURE_DPI, 60e6);
      }
      const fscale = source.width / W;
      for (const f of figures) Object.assign(f, await cropImage(source, fscale, f));
      source.width = source.height = 0;
    }
    page.cleanup();
    canvas.width = canvas.height = 0;
    const kept = [...tables.flatMap((t) => t.cells.flatMap((c) => c.words)), ...textWords];
    return { W, H, words: kept, textWords, tables, figures, ocr: useOcr, skew };
  }

  function pageSection(model, opts) {
    const atoms = [
      ...model.textWords.map((w) => ({ ...w, kind: 'word' })),
      ...model.tables,
      ...model.figures,
    ];
    const box = atoms.length ? bbox(atoms) : { x0: 72, y0: 72, x1: model.W - 72, y1: model.H - 72 };
    const margins = {
      left: Math.max(14, Math.min(box.x0 - 1, model.W / 3)),
      right: Math.max(14, Math.min(model.W - box.x1 - 1, model.W / 3)),
      top: Math.max(14, Math.min(box.y0 - 2, model.H / 3)),
      bottom: Math.max(10, Math.min((model.H - box.y1) * 0.5, model.H / 4)),
    };
    const ctx = { left: margins.left, right: model.W - margins.right, top: margins.top };
    const blocks = layoutFlow(atoms, ctx, opts, model, false);
    return { width: model.W, height: model.H, margins, blocks };
  }

  async function convert(bytes, opts = {}) {
    // keepLines: satır sonları orijinaldeki gibi korunur (birebir düzen); false ise metin akar.
    opts = { ocr: 'auto', lang: 'tur', font: 'Times New Roman', comments: true, tables: true, images: true, size: 11, keepLines: true, ...opts };
    const progress = opts.onProgress || (() => {});
    await global.PdfCompressor.loadUnencrypted(bytes);
    const pdf = await global.PdfRender.open(bytes);
    const report = { pages: 0, ocrPages: 0, words: 0, guessed: 0, unreadable: 0, tables: 0, images: 0, skewed: 0 };
    const sections = [];
    try {
      const pages = global.PdfTools.parseRanges(opts.range, pdf.numPages);
      for (let k = 0; k < pages.length; k++) {
        const label = `Sayfa ${k + 1}/${pages.length}`;
        progress(k / pages.length, label);
        const model = await analyzePage(pdf, pages[k], opts, (step) => progress((k + 0.3) / pages.length, `${label}: ${step}`));
        report.pages++;
        if (model.ocr) report.ocrPages++;
        if (model.skew) report.skewed++;
        report.words += model.words.length;
        report.guessed += model.words.filter((w) => w.mark === 'guess').length;
        report.unreadable += model.words.filter((w) => w.mark === 'unreadable').length;
        report.tables += model.tables.length;
        report.images += model.figures.length;
        if (!opts.comments) for (const w of model.words) { delete w.alts; w.noComment = true; }
        const section = pageSection(model, opts);
        if (!opts.comments) stripComments(section.blocks);
        sections.push(section);
      }
    } finally {
      await pdf.destroy();
    }
    progress(0.98, 'Word dosyası yazılıyor');
    const docx = global.PdfDocx.build({ font: opts.font, size: opts.size, sections });
    progress(1, 'Tamamlandı');
    return { bytes: docx, report };
  }

  function stripComments(blocks) {
    for (const b of blocks) {
      if (b.runs) for (const r of b.runs) delete r.comment;
      if (b.rows) for (const row of b.rows) for (const c of row.cells) if (c.blocks) stripComments(c.blocks);
    }
  }

  global.PdfToDocx = { convert, guessText };
})(typeof window !== 'undefined' ? window : globalThis);
