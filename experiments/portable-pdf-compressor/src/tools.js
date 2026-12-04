/*
 * Sayfa düzenleme araçları: birleştirme, bölme, çıkarma, silme, döndürme, karıştırma,
 * görsel düzenleme, görüntü ↔ PDF, filigran, sayfa numarası, meta veri, boyutlandırma.
 * Hepsi Uint8Array alır ve Uint8Array (veya [{ name, bytes }]) döndürür.
 */
(function (global) {
  'use strict';

  const { PDFDocument, PDFName, PDFDict, PDFArray, PDFRef, PDFString, PDFHexString, PDFNull, degrees } = global.PDFLib;
  const { loadUnencrypted } = global.PdfCompressor;
  const N = (s) => PDFName.of(s);

  const baseName = (name) => (name || 'belge').replace(/\.[^.]+$/, '');
  const safeName = (s) => s.replace(/[\\/:*?"<>|\u0000-\u001f]+/g, '_').trim().slice(0, 80) || 'bolum';

  /* ---------- Sayfa aralıkları ---------- */

  // "1-3, 5, 8-son", "9-5" (ters), "-3", "4-" biçimlerini 0 tabanlı dizinlere çevirir.
  function parseRanges(spec, total) {
    const text = String(spec || '').trim().toLowerCase();
    if (!text || text === 'tümü' || text === 'hepsi') return Array.from({ length: total }, (_, i) => i);
    const out = [];
    const value = (s, fallback) => {
      if (s === '') return fallback;
      if (s === 'son' || s === 'last') return total;
      const n = Number(s);
      if (!Number.isInteger(n) || n < 1 || n > total) {
        throw new Error(`Geçersiz sayfa: "${s}" (belgede ${total} sayfa var).`);
      }
      return n;
    };
    for (const part of text.split(/[,;\s]+/).filter(Boolean)) {
      const m = part.match(/^([^-]*)-([^-]*)$/);
      if (m) {
        const a = value(m[1].trim(), 1);
        const b = value(m[2].trim(), total);
        const step = a <= b ? 1 : -1;
        for (let i = a; i !== b + step; i += step) out.push(i - 1);
      } else {
        out.push(value(part, 1) - 1);
      }
    }
    return out;
  }

  /* ---------- Yer imleri (anahat) ---------- */

  function decodeText(obj) {
    return obj instanceof PDFString || obj instanceof PDFHexString ? obj.decodeText() : '';
  }

  function nameTreeLookup(ctx, node, key, depth = 0) {
    node = ctx.lookup(node);
    if (!(node instanceof PDFDict) || depth > 32) return undefined;
    const names = ctx.lookup(node.get(N('Names')));
    if (names instanceof PDFArray) {
      for (let i = 0; i + 1 < names.size(); i += 2) {
        if (decodeText(ctx.lookup(names.get(i))) === key) return names.get(i + 1);
      }
    }
    const kids = ctx.lookup(node.get(N('Kids')));
    if (kids instanceof PDFArray) {
      for (const kid of kids.asArray()) {
        const found = nameTreeLookup(ctx, kid, key, depth + 1);
        if (found !== undefined) return found;
      }
    }
    return undefined;
  }

  function destPageIndex(doc, dest, pageIndex) {
    const ctx = doc.context;
    let d = ctx.lookup(dest);
    if (d instanceof PDFName || d instanceof PDFString || d instanceof PDFHexString) {
      const key = d instanceof PDFName ? d.decodeText() : d.decodeText();
      const catalog = doc.catalog;
      const oldDests = ctx.lookup(catalog.get(N('Dests')));
      let target = oldDests instanceof PDFDict ? oldDests.get(N(key)) : undefined;
      if (target === undefined) {
        const names = ctx.lookup(catalog.get(N('Names')));
        if (names instanceof PDFDict) target = nameTreeLookup(ctx, names.get(N('Dests')), key);
      }
      d = ctx.lookup(target);
      if (d instanceof PDFDict) d = ctx.lookup(d.get(N('D')));
    }
    if (d instanceof PDFArray && d.size() > 0) {
      const page = d.get(0);
      if (page instanceof PDFRef) return pageIndex.get(page.toString()) ?? -1;
    }
    return -1;
  }

  // [{ title, page (0 tabanlı, bilinmiyorsa -1), children }]
  function readOutline(doc) {
    const ctx = doc.context;
    const pageIndex = new Map(doc.getPages().map((p, i) => [p.ref.toString(), i]));
    const outlines = ctx.lookup(doc.catalog.get(N('Outlines')));
    const seen = new Set();
    const walk = (first, depth) => {
      const items = [];
      for (let ref = first; ref && items.length < 10000; ) {
        const key = ref instanceof PDFRef ? ref.toString() : null;
        if (key && seen.has(key)) break;
        if (key) seen.add(key);
        const item = ctx.lookup(ref);
        if (!(item instanceof PDFDict)) break;
        let dest = item.get(N('Dest'));
        if (dest === undefined) {
          const action = ctx.lookup(item.get(N('A')));
          if (action instanceof PDFDict && ctx.lookup(action.get(N('S'))) === N('GoTo')) dest = action.get(N('D'));
        }
        items.push({
          title: decodeText(ctx.lookup(item.get(N('Title')))),
          page: dest === undefined ? -1 : destPageIndex(doc, dest, pageIndex),
          children: depth < 32 ? walk(item.get(N('First')), depth + 1) : [],
        });
        ref = item.get(N('Next'));
      }
      return items;
    };
    return outlines instanceof PDFDict ? walk(outlines.get(N('First')), 0) : [];
  }

  // Yer imlerini yeni sayfa numaralarına taşır; seçilmeyen sayfalara giden yer imleri
  // atılır ama alt öğeleri korunur.
  function remapOutline(items, map) {
    const out = [];
    for (const it of items) {
      const children = remapOutline(it.children, map);
      if (map.has(it.page)) out.push({ title: it.title, page: map.get(it.page), children });
      else out.push(...children);
    }
    return out;
  }

  function writeOutline(doc, items) {
    const ctx = doc.context;
    doc.catalog.delete(N('Outlines'));
    if (!items.length) return;
    const pages = doc.getPages();
    const build = (list, parent) => {
      const refs = list.map(() => ctx.nextRef());
      let count = 0;
      list.forEach((it, i) => {
        const d = ctx.obj({});
        d.set(N('Title'), PDFHexString.fromText(it.title || '—'));
        d.set(N('Parent'), parent);
        if (i > 0) d.set(N('Prev'), refs[i - 1]);
        if (i < refs.length - 1) d.set(N('Next'), refs[i + 1]);
        if (it.page >= 0 && it.page < pages.length) {
          d.set(N('Dest'), ctx.obj([pages[it.page].ref, N('XYZ'), PDFNull, PDFNull, PDFNull]));
        }
        count++;
        if (it.children && it.children.length) {
          const sub = build(it.children, refs[i]);
          d.set(N('First'), sub.first);
          d.set(N('Last'), sub.last);
          d.set(N('Count'), ctx.obj(-sub.count)); // alt yer imleri kapalı başlar
        }
        ctx.assign(refs[i], d);
      });
      return { first: refs[0], last: refs[refs.length - 1], count };
    };
    const root = ctx.nextRef();
    const top = build(items, root);
    ctx.assign(root, ctx.obj({ Type: 'Outlines', First: top.first, Last: top.last, Count: top.count }));
    doc.catalog.set(N('Outlines'), root);
  }

  /* ---------- Ortak yardımcılar ---------- */

  async function newDoc() {
    return PDFDocument.create({ updateMetadata: false });
  }

  async function save(doc) {
    return doc.save({ useObjectStreams: true, addDefaultPage: false, updateFieldAppearances: false });
  }

  // Kaynak belgeden seçilen sayfalarla yeni bir belge; isteğe bağlı yer imleriyle.
  async function subset(src, indices, keepOutline, outline) {
    const out = await newDoc();
    const copied = await out.copyPages(src, indices);
    copied.forEach((p) => out.addPage(p));
    if (keepOutline) {
      const map = new Map();
      indices.forEach((src, i) => { if (!map.has(src)) map.set(src, i); });
      writeOutline(out, remapOutline(outline || readOutline(src), map));
    }
    return save(out);
  }

  const rotationOf = (page) => ((page.getRotation().angle % 360) + 360) % 360;

  function visualSize(page) {
    const box = page.getCropBox();
    return rotationOf(page) % 180 ? { width: box.height, height: box.width } : { width: box.width, height: box.height };
  }

  // Görünen (döndürülmüş) sayfa koordinatını sayfanın kendi koordinatına çevirir.
  function visualToUser(page, vx, vy) {
    const { x, y, width: W, height: H } = page.getCropBox();
    switch (rotationOf(page)) {
      case 90: return [x + W - vy, y + vx];
      case 180: return [x + W - vx, y + H - vy];
      case 270: return [x + vy, y + H - vx];
      default: return [x + vx, y + vy];
    }
  }

  // Mevcut içeriği q/Q ile sarar; böylece eklenen damga eski grafik durumundan etkilenmez.
  const isolated = new WeakSet();
  function isolate(doc, page) {
    if (isolated.has(page)) return;
    isolated.add(page);
    page.node.normalize();
    const ctx = doc.context;
    page.node.wrapContentStreams(ctx.register(ctx.stream('q\n')), ctx.register(ctx.stream('\nQ')));
  }

  // Görünen sayfada (vx, vy) köşesine, görünür açıyla bir görüntü çizer.
  function drawVisual(doc, page, image, vx, vy, w, h, angle, opacity) {
    isolate(doc, page);
    const [x, y] = visualToUser(page, vx, vy);
    page.drawImage(image, { x, y, width: w, height: h, rotate: degrees(rotationOf(page) + angle), opacity });
  }

  // Metni (her dilde, Türkçe karakterler dahil) yüksek çözünürlüklü PNG'ye çevirir.
  async function textImage(text, color, bold) {
    const px = 160;
    const font = `${bold ? '700' : '500'} ${px}px system-ui, -apple-system, "Segoe UI", Roboto, Arial, sans-serif`;
    const canvas = document.createElement('canvas');
    let g = canvas.getContext('2d');
    g.font = font;
    const w = Math.max(1, Math.ceil(g.measureText(text).width) + px * 0.2);
    canvas.width = w;
    canvas.height = Math.ceil(px * 1.3);
    g = canvas.getContext('2d');
    g.font = font;
    g.fillStyle = color;
    g.textBaseline = 'middle';
    g.fillText(text, px * 0.1, canvas.height / 2);
    const bytes = await global.PdfRender.canvasBytes(canvas, 'image/png');
    return { bytes, aspect: canvas.width / canvas.height };
  }

  /* ---------- Araçlar ---------- */

  // items: [{ bytes, name, range }]
  // bookmarks: 'none' | 'file' (her dosya için bir yer imi) | 'keep' (mevcutları koru) | 'both'
  async function merge(items, opts = {}) {
    if (!items.length) throw new Error('Birleştirmek için en az bir PDF seçin.');
    const out = await newDoc();
    const outline = [];
    let targetWidth;
    for (const item of items) {
      const src = await loadUnencrypted(item.bytes);
      const indices = parseRanges(item.range, src.getPageCount());
      const start = out.getPageCount();
      const copied = await out.copyPages(src, indices);
      for (const p of copied) {
        out.addPage(p);
        if (opts.normalize) {
          const { width } = visualSize(p);
          if (targetWidth === undefined) targetWidth = width;
          else if (Math.abs(width - targetWidth) > 0.5) p.scale(targetWidth / width, targetWidth / width);
        }
      }
      let kept = [];
      if (opts.bookmarks === 'keep' || opts.bookmarks === 'both') {
        const map = new Map();
        indices.forEach((s, i) => { if (!map.has(s)) map.set(s, start + i); });
        kept = remapOutline(readOutline(src), map);
      }
      if (opts.bookmarks === 'file' || opts.bookmarks === 'both') {
        outline.push({ title: baseName(item.name), page: start, children: kept });
      } else {
        outline.push(...kept);
      }
      if (opts.blankIfOdd && copied.length % 2 === 1) {
        const last = copied[copied.length - 1];
        const blank = out.addPage([last.getWidth(), last.getHeight()]);
        blank.setRotation(last.getRotation());
      }
    }
    writeOutline(out, outline);
    return save(out);
  }

  // mode: 'every' (n sayfada bir), 'after' (verilen sayfalardan sonra), 'ranges' (her aralık
  // bir dosya), 'oddeven', 'bookmarks' (seviye), 'size' (MB)
  async function split(bytes, name, opts = {}) {
    const src = await loadUnencrypted(bytes);
    const total = src.getPageCount();
    const base = baseName(name);
    const all = Array.from({ length: total }, (_, i) => i);
    const keep = opts.keepBookmarks !== false;
    const outline = readOutline(src);
    const groups = []; // [{ label, pages }]

    if (opts.mode === 'every') {
      const n = Math.max(1, Math.floor(Number(opts.n) || 1));
      for (let i = 0; i < total; i += n) groups.push({ pages: all.slice(i, i + n) });
    } else if (opts.mode === 'after') {
      const cuts = [...new Set(parseRanges(opts.pages, total))].sort((a, b) => a - b);
      let start = 0;
      for (const c of [...cuts, total - 1]) {
        if (c >= start) groups.push({ pages: all.slice(start, c + 1) });
        start = c + 1;
      }
    } else if (opts.mode === 'ranges') {
      const parts = String(opts.ranges || '').split(/[;\n]+/).map((s) => s.trim()).filter(Boolean);
      if (!parts.length) throw new Error('En az bir aralık girin (ör. 1-3; 4-10).');
      for (const p of parts) groups.push({ label: p.replace(/\s+/g, ''), pages: parseRanges(p, total) });
    } else if (opts.mode === 'oddeven') {
      groups.push({ label: 'tek', pages: all.filter((i) => i % 2 === 0) });
      groups.push({ label: 'cift', pages: all.filter((i) => i % 2 === 1) });
    } else if (opts.mode === 'bookmarks') {
      const level = Math.max(1, Math.floor(Number(opts.level) || 1));
      const marks = [];
      const collect = (items, depth) => {
        for (const it of items) {
          if (depth === level && it.page >= 0) marks.push(it);
          if (depth < level) collect(it.children, depth + 1);
        }
      };
      collect(outline, 1);
      marks.sort((a, b) => a.page - b.page);
      const starts = marks.filter((m, i) => i === 0 || m.page !== marks[i - 1].page);
      if (!starts.length) throw new Error(`Bu belgede ${level}. seviyede yer imi yok.`);
      if (starts[0].page > 0) groups.push({ label: 'baslangic', pages: all.slice(0, starts[0].page) });
      starts.forEach((m, i) => {
        const end = i + 1 < starts.length ? starts[i + 1].page : total;
        groups.push({ label: m.title, pages: all.slice(m.page, end) });
      });
    } else if (opts.mode === 'size') {
      const limit = Number(opts.sizeMb) * 1024 * 1024;
      if (!(limit > 0)) throw new Error('Geçerli bir boyut girin.');
      const sizeOf = async (a, b) => (await subset(src, all.slice(a, b + 1), false)).length;
      let start = 0;
      while (start < total) {
        // Sınırı aşmayan en uzun aralığı katlayarak ve ikili aramayla bul.
        let good = start;
        let step = 1;
        let bad = total;
        while (good + step < total && (await sizeOf(start, good + step)) <= limit) { good += step; step *= 2; }
        bad = Math.min(total, good + step);
        while (bad - good > 1) {
          const mid = (good + bad) >> 1;
          if ((await sizeOf(start, mid)) <= limit) good = mid; else bad = mid;
        }
        groups.push({ pages: all.slice(start, good + 1) });
        start = good + 1;
      }
    } else {
      throw new Error('Bilinmeyen bölme yöntemi.');
    }

    const width = String(groups.length).length;
    const results = [];
    for (let i = 0; i < groups.length; i++) {
      const g = groups[i];
      if (!g.pages.length) continue;
      const seq = String(i + 1).padStart(width, '0');
      const label = g.label ? `_${safeName(g.label)}` : '';
      results.push({ name: `${base}_${seq}${label}.pdf`, bytes: await subset(src, g.pages, keep, outline), pages: g.pages.length });
    }
    return results;
  }

  async function extract(bytes, range, keepBookmarks = true) {
    const src = await loadUnencrypted(bytes);
    return subset(src, parseRanges(range, src.getPageCount()), keepBookmarks);
  }

  async function removePages(bytes, range) {
    const src = await loadUnencrypted(bytes);
    const total = src.getPageCount();
    const drop = new Set(parseRanges(range, total));
    const keep = Array.from({ length: total }, (_, i) => i).filter((i) => !drop.has(i));
    if (!keep.length) throw new Error('Tüm sayfalar silinemez.');
    return subset(src, keep, true);
  }

  // which: 'all' | 'odd' | 'even' | aralık metni; angle: 90 | 180 | 270 (saat yönünde)
  async function rotate(bytes, which, angle) {
    const doc = await loadUnencrypted(bytes);
    const total = doc.getPageCount();
    const pages = which === 'odd' ? [...Array(total).keys()].filter((i) => i % 2 === 0)
      : which === 'even' ? [...Array(total).keys()].filter((i) => i % 2 === 1)
      : parseRanges(which === 'all' ? '' : which, total);
    for (const i of new Set(pages)) {
      const p = doc.getPage(i);
      p.setRotation(degrees((rotationOf(p) + Number(angle)) % 360));
    }
    return save(doc);
  }

  // Dosyalardan sırayla sayfa alarak birleştirir (çift taraflı tarama için ideal).
  async function mix(items, opts = {}) {
    if (items.length < 2) throw new Error('Karıştırmak için en az iki PDF seçin.');
    const out = await newDoc();
    const step = Math.max(1, Math.floor(Number(opts.step) || 1));
    const sources = [];
    for (let k = 0; k < items.length; k++) {
      const src = await loadUnencrypted(items[k].bytes);
      let idx = parseRanges(items[k].range, src.getPageCount());
      if (opts.reverseSecond && k === 1) idx = idx.reverse();
      sources.push({ src, idx, pos: 0 });
    }
    while (sources.some((s) => s.pos < s.idx.length)) {
      for (const s of sources) {
        const take = s.idx.slice(s.pos, s.pos + step);
        s.pos += take.length;
        if (take.length) (await out.copyPages(s.src, take)).forEach((p) => out.addPage(p));
      }
    }
    return save(out);
  }

  // Görsel düzenleyici çıktısı. sources: [Uint8Array]
  // order: [{ src, page, rotate }] veya boş sayfa için [{ blank: true, width, height }]
  async function organize(sources, order) {
    if (!order.length) throw new Error('Belgede hiç sayfa kalmadı.');
    const docs = [];
    for (const b of sources) docs.push(await loadUnencrypted(b));
    const out = await newDoc();
    for (const item of order) {
      if (item.blank) {
        out.addPage([item.width || 595.28, item.height || 841.89]);
        continue;
      }
      const [p] = await out.copyPages(docs[item.src], [item.page]);
      out.addPage(p);
      if (item.rotate) p.setRotation(degrees((rotationOf(p) + item.rotate + 360) % 360));
    }
    return save(out);
  }

  const PAGE_SIZES = { A4: [595.28, 841.89], A3: [841.89, 1190.55], A5: [419.53, 595.28], Letter: [612, 792], Legal: [612, 1008] };

  // files: [{ bytes, name, type }]; pageSize: 'fit' | 'A4' | ...; margin: pt
  async function imagesToPdf(files, opts = {}) {
    if (!files.length) throw new Error('En az bir görüntü seçin.');
    const out = await newDoc();
    for (const f of files) {
      let img;
      const isJpeg = /jpe?g$/i.test(f.type) || /\.jpe?g$/i.test(f.name);
      const isPng = /png$/i.test(f.type) || /\.png$/i.test(f.name);
      try {
        if (isJpeg) img = await out.embedJpg(f.bytes);
        else if (isPng) img = await out.embedPng(f.bytes);
      } catch (_) { img = undefined; }
      if (!img) {
        // Diğer biçimler (WebP, GIF, BMP...) veya okunamayan dosyalar tarayıcıyla çözülür.
        const bitmap = await createImageBitmap(new Blob([f.bytes], { type: f.type || 'image/*' }));
        const canvas = document.createElement('canvas');
        canvas.width = bitmap.width;
        canvas.height = bitmap.height;
        canvas.getContext('2d').drawImage(bitmap, 0, 0);
        bitmap.close();
        img = await out.embedJpg(await global.PdfRender.canvasBytes(canvas, 'image/jpeg', 0.92));
      }
      const margin = Math.max(0, Number(opts.margin) || 0);
      let [pw, ph] = opts.pageSize && PAGE_SIZES[opts.pageSize] ? PAGE_SIZES[opts.pageSize] : [img.width * 0.75 + 2 * margin, img.height * 0.75 + 2 * margin];
      const landscape = opts.orientation === 'landscape' || (opts.orientation !== 'portrait' && img.width > img.height);
      if (PAGE_SIZES[opts.pageSize] && landscape !== pw > ph) [pw, ph] = [ph, pw];
      const s = Math.min((pw - 2 * margin) / img.width, (ph - 2 * margin) / img.height);
      const w = img.width * s;
      const h = img.height * s;
      out.addPage([pw, ph]).drawImage(img, { x: (pw - w) / 2, y: (ph - h) / 2, width: w, height: h });
    }
    return save(out);
  }

  async function pdfToImages(bytes, name, opts = {}) {
    const doc = await loadUnencrypted(bytes);
    const pages = parseRanges(opts.range, doc.getPageCount());
    const type = opts.format === 'png' ? 'image/png' : 'image/jpeg';
    const ext = opts.format === 'png' ? 'png' : 'jpg';
    const dpi = Math.min(600, Math.max(36, Number(opts.dpi) || 150));
    const results = [];
    const width = String(doc.getPageCount()).length;
    await global.PdfRender.forEachPage(bytes, dpi, 60e6, async (canvas, _base, _k, _n, index) => {
      results.push({
        name: `${baseName(name)}_sayfa_${String(index + 1).padStart(width, '0')}.${ext}`,
        bytes: await global.PdfRender.canvasBytes(canvas, type, 0.9),
      });
      if (opts.onPage) opts.onPage(results.length, pages.length);
    }, pages);
    return results;
  }

  // text, sizePct (sayfa genişliğine oranla), opacity 0-1, angle (derece), color, range
  async function watermark(bytes, opts = {}) {
    const text = String(opts.text || '').trim();
    if (!text) throw new Error('Filigran metni girin.');
    const doc = await loadUnencrypted(bytes);
    const stamp = await textImage(text, opts.color || '#c00000', true);
    const img = await doc.embedPng(stamp.bytes);
    const angle = Number(opts.angle) || 0;
    const rad = (angle * Math.PI) / 180;
    for (const i of new Set(parseRanges(opts.range, doc.getPageCount()))) {
      const page = doc.getPage(i);
      const vs = visualSize(page);
      const w = vs.width * Math.min(1.5, Math.max(0.05, (Number(opts.sizePct) || 60) / 100));
      const h = w / stamp.aspect;
      // Görüntü sol alt köşesi etrafında döner; merkezi sayfa merkezine getir.
      const cx = vs.width / 2 - (Math.cos(rad) * w / 2 - Math.sin(rad) * h / 2);
      const cy = vs.height / 2 - (Math.sin(rad) * w / 2 + Math.cos(rad) * h / 2);
      drawVisual(doc, page, img, cx, cy, w, h, angle, Math.min(1, Math.max(0.02, Number(opts.opacity) || 0.3)));
    }
    return save(doc);
  }

  // format: "{n}", "Sayfa {n} / {total}", "{bates}"; position: 'bottom-center' vb.
  async function pageNumbers(bytes, name, opts = {}) {
    const doc = await loadUnencrypted(bytes);
    const total = doc.getPageCount();
    const pages = [...new Set(parseRanges(opts.range, total))].sort((a, b) => a - b);
    const start = Number.isFinite(Number(opts.start)) ? Number(opts.start) : 1;
    const digits = Math.max(1, Math.min(12, Number(opts.digits) || 6));
    const size = Math.max(4, Number(opts.fontSize) || 10);
    const margin = Math.max(0, Number(opts.margin) || 24);
    const [vpos, hpos] = String(opts.position || 'bottom-center').split('-');
    const format = String(opts.format || '{n}');
    for (let k = 0; k < pages.length; k++) {
      const n = start + k;
      const text = format
        .replaceAll('{n}', String(n))
        .replaceAll('{total}', String(start + pages.length - 1))
        .replaceAll('{bates}', `${opts.prefix || ''}${String(n).padStart(digits, '0')}${opts.suffix || ''}`)
        .replaceAll('{file}', baseName(name));
      const stamp = await textImage(text, opts.color || '#000000', false);
      const img = await doc.embedPng(stamp.bytes);
      const page = doc.getPage(pages[k]);
      const vs = visualSize(page);
      const h = size * 1.3;
      const w = h * stamp.aspect;
      const x = hpos === 'left' ? margin : hpos === 'right' ? vs.width - margin - w : (vs.width - w) / 2;
      const y = vpos === 'top' ? vs.height - margin - h : margin;
      drawVisual(doc, page, img, x, y, w, h, 0, 1);
    }
    return save(doc);
  }

  // fields: { title, author, subject, keywords, creator, producer }; clear: tümünü sil
  async function setMetadata(bytes, fields = {}, clear = false) {
    const doc = await loadUnencrypted(bytes);
    if (clear) {
      doc.context.trailerInfo.Info = undefined;
      doc.catalog.delete(N('Metadata'));
    }
    const set = (v, fn) => { if (v !== undefined && v !== '') fn(String(v)); };
    set(fields.title, (v) => doc.setTitle(v));
    set(fields.author, (v) => doc.setAuthor(v));
    set(fields.subject, (v) => doc.setSubject(v));
    set(fields.keywords, (v) => doc.setKeywords(v.split(/\s*[,;]\s*/).filter(Boolean)));
    set(fields.creator, (v) => doc.setCreator(v));
    set(fields.producer, (v) => doc.setProducer(v));
    return save(doc);
  }

  function getMetadata(doc) {
    return {
      title: doc.getTitle() || '', author: doc.getAuthor() || '', subject: doc.getSubject() || '',
      keywords: doc.getKeywords() || '', creator: doc.getCreator() || '', producer: doc.getProducer() || '',
    };
  }

  // Tüm sayfaları hedef kâğıt boyutuna oranlı sığdırır ve ortalar.
  async function resize(bytes, size, range) {
    const target = PAGE_SIZES[size];
    if (!target) throw new Error('Bilinmeyen kâğıt boyutu.');
    const doc = await loadUnencrypted(bytes);
    for (const i of new Set(parseRanges(range, doc.getPageCount()))) {
      const page = doc.getPage(i);
      const box = page.getCropBox();
      // Sayfa döndürülmüşse hedefi de aynı yönde düşün.
      const visualLandscape = visualSize(page).width > visualSize(page).height;
      let [tw, th] = target;
      if (visualLandscape) [tw, th] = [th, tw];
      if (rotationOf(page) % 180) [tw, th] = [th, tw];
      const s = Math.min(tw / box.width, th / box.height);
      page.scaleContent(s, s);
      page.scaleAnnotations(s, s);
      const x = box.x * s - (tw - box.width * s) / 2;
      const y = box.y * s - (th - box.height * s) / 2;
      page.setMediaBox(x, y, tw, th);
      page.setCropBox(x, y, tw, th);
      for (const k of ['TrimBox', 'BleedBox', 'ArtBox']) page.node.delete(N(k));
    }
    return save(doc);
  }

  async function info(bytes) {
    const doc = await loadUnencrypted(bytes);
    return { pages: doc.getPageCount(), metadata: getMetadata(doc), outline: readOutline(doc) };
  }

  global.PdfTools = {
    parseRanges, readOutline, merge, split, extract, removePages, rotate, mix, organize,
    imagesToPdf, pdfToImages, watermark, pageNumbers, setMetadata, resize, info, PAGE_SIZES,
  };
})(typeof window !== 'undefined' ? window : globalThis);
