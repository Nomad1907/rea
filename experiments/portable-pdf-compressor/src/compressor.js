/*
 * PDF sıkıştırma motoru. Tamamen tarayıcı içinde çalışır; ağ erişimi yoktur.
 * Bağımlılıklar (sayfaya gömülü): PDFLib (pdf-lib), pako, pdfjsLib (yalnızca Ultra mod).
 */
(function (global) {
  'use strict';

  const { PDFDocument, PDFName, PDFDict, PDFArray, PDFRef, PDFRawStream, PDFStream, PDFNumber } = global.PDFLib;
  const pako = global.pako;
  const N = (s) => PDFName.of(s);

  // Kayıplı seçenekler yalnızca fotoğraf benzeri görüntülere uygulanır.
  // dpi: görüntünün sayfada basıldığı boyuta göre izin verilen en yüksek çözünürlük.
  // flateToJpegRatio: kayıpsız (Flate) bir görüntü, JPEG hali bu oranın altına
  // inmiyorsa dokunulmaz; ekran görüntüsü ve metin taramaları böylece korunur.
  // rasterDpi: Ultra modda sayfaların görüntüye dönüştürüldüğü çözünürlük.
  const PRESETS = {
    lossless: { lossy: false },
    high: { lossy: true, quality: 0.85, dpi: 300, flateToJpegRatio: 0.5 },
    balanced: { lossy: true, quality: 0.72, dpi: 170, flateToJpegRatio: 0.65 },
    small: { lossy: true, quality: 0.6, dpi: 120, flateToJpegRatio: 0.8 },
    ultra: { lossy: true, quality: 0.55, dpi: 100, flateToJpegRatio: 0.85, rasterDpi: 110, rasterQuality: 0.6 },
  };

  // Ultra modda sayfa görüntüleri ancak bu oranda daha küçükse seçilir; aksi halde
  // metni seçilebilir kalan nesne tabanlı sonuç tercih edilir.
  const RASTER_MIN_GAIN = 0.85;
  const MAX_RASTER_PIXELS = 16e6;
  const MAX_LOSSY_PIXELS = 60e6;

  const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

  class EncryptedPdfError extends Error {}

  function lookup(ctx, obj) {
    return obj === undefined ? undefined : ctx.lookup(obj);
  }

  function num(ctx, obj) {
    const v = lookup(ctx, obj);
    return v instanceof PDFNumber ? v.asNumber() : undefined;
  }

  function filtersOf(ctx, dict) {
    const f = lookup(ctx, dict.get(N('Filter')));
    if (f === undefined) return [];
    if (f instanceof PDFName) return [f];
    if (f instanceof PDFArray) return f.asArray().map((x) => lookup(ctx, x));
    return null;
  }

  function decodeParmsOf(ctx, dict) {
    let p = lookup(ctx, dict.get(N('DecodeParms')));
    if (p instanceof PDFArray) p = p.size() === 1 ? lookup(ctx, p.get(0)) : null;
    return p;
  }

  // Desteklenen renk uzayları için bileşen sayısı; diğerleri için undefined.
  function colorComponents(ctx, csObj) {
    const cs = lookup(ctx, csObj);
    if (cs === N('DeviceRGB')) return 3;
    if (cs === N('DeviceGray')) return 1;
    if (cs instanceof PDFArray && cs.size() >= 1) {
      const family = lookup(ctx, cs.get(0));
      if (family === N('CalRGB')) return 3;
      if (family === N('CalGray')) return 1;
      if (family === N('ICCBased')) {
        const icc = lookup(ctx, cs.get(1));
        const n = icc instanceof PDFStream ? num(ctx, icc.dict.get(N('N'))) : undefined;
        return n === 1 || n === 3 ? n : undefined;
      }
    }
    return undefined;
  }

  function fnv1a(bytes) {
    let h = 0x811c9dc5;
    for (let i = 0; i < bytes.length; i++) {
      h ^= bytes[i];
      h = Math.imul(h, 0x01000193);
    }
    return (h >>> 0).toString(16);
  }

  function sameBytes(a, b) {
    if (a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
    return true;
  }

  // Doğrudan nesneler içindeki referansları (iç içe) ziyaret eder.
  function forEachChild(obj, fn) {
    if (obj instanceof PDFStream) obj = obj.dict;
    if (obj instanceof PDFDict) {
      for (const [, v] of obj.entries()) fn(v);
    } else if (obj instanceof PDFArray) {
      for (let i = 0; i < obj.size(); i++) fn(obj.get(i));
    }
  }

  function forEachDict(ctx, fn) {
    const seen = new Set();
    const walk = (obj) => {
      if (obj instanceof PDFStream) obj = obj.dict;
      if (obj instanceof PDFDict) {
        if (seen.has(obj)) return;
        seen.add(obj);
        fn(obj);
        for (const [, v] of obj.entries()) if (!(v instanceof PDFRef)) walk(v);
      } else if (obj instanceof PDFArray) {
        for (let i = 0; i < obj.size(); i++) {
          const v = obj.get(i);
          if (!(v instanceof PDFRef)) walk(v);
        }
      }
    };
    for (const [, obj] of ctx.enumerateIndirectObjects()) walk(obj);
  }

  /* ---------- Yapısal temizlik ---------- */

  function removeUnreachable(ctx) {
    const reachable = new Set();
    const stack = [];
    const t = ctx.trailerInfo;
    for (const root of [t.Root, t.Info, t.Encrypt]) if (root) stack.push(root);
    while (stack.length) {
      const obj = stack.pop();
      if (obj instanceof PDFRef) {
        const key = obj.toString();
        if (reachable.has(key)) continue;
        reachable.add(key);
        const target = ctx.lookup(obj);
        if (target !== undefined) stack.push(target);
      } else {
        forEachChild(obj, (child) => stack.push(child));
      }
    }
    let removed = 0;
    for (const [ref] of ctx.enumerateIndirectObjects()) {
      if (!reachable.has(ref.toString())) {
        ctx.delete(ref);
        removed++;
      }
    }
    return removed;
  }

  function replaceRefs(ctx, remap) {
    const rewrite = (obj) => {
      if (obj instanceof PDFRef) return remap.get(obj.toString()) || obj;
      const target = obj instanceof PDFStream ? obj.dict : obj;
      if (target instanceof PDFDict) {
        for (const [k, v] of target.entries()) {
          const nv = rewrite(v);
          if (nv !== v) target.set(k, nv);
        }
      } else if (target instanceof PDFArray) {
        for (let i = 0; i < target.size(); i++) {
          const v = target.get(i);
          const nv = rewrite(v);
          if (nv !== v) target.set(i, nv);
        }
      }
      return obj;
    };
    for (const [, obj] of ctx.enumerateIndirectObjects()) rewrite(obj);
    const t = ctx.trailerInfo;
    for (const k of ['Root', 'Info']) if (t[k] instanceof PDFRef) t[k] = rewrite(t[k]);
  }

  // Bayt bayt aynı akışları (yinelenen görüntü, font vb.) tek nesnede birleştirir.
  function mergeDuplicateStreams(ctx) {
    let merged = 0;
    for (let pass = 0; pass < 4; pass++) {
      const groups = new Map();
      const remap = new Map();
      for (const [ref, obj] of ctx.enumerateIndirectObjects()) {
        if (!(obj instanceof PDFRawStream)) continue;
        const key = `${obj.dict.toString()}|${obj.contents.length}|${fnv1a(obj.contents)}`;
        const list = groups.get(key);
        if (!list) {
          groups.set(key, [[ref, obj]]);
          continue;
        }
        const twin = list.find(([, o]) => sameBytes(o.contents, obj.contents));
        if (twin) remap.set(ref.toString(), twin[0]);
        else list.push([ref, obj]);
      }
      if (remap.size === 0) break;
      replaceRefs(ctx, remap);
      merged += remap.size;
      removeUnreachable(ctx);
    }
    return merged;
  }

  /* ---------- Gizlilik ---------- */

  function stripPrivateData(ctx) {
    let removed = 0;
    if (ctx.trailerInfo.Info) {
      ctx.trailerInfo.Info = undefined;
      removed++;
    }
    // XMP meta verisi, uygulamaya özel veri (ör. Illustrator/Photoshop) ve küçük resimler.
    const keys = ['Metadata', 'PieceInfo', 'LastModified', 'Thumb'];
    forEachDict(ctx, (dict) => {
      for (const k of keys) {
        if (dict.has(N(k))) {
          dict.delete(N(k));
          removed++;
        }
      }
    });
    return removed;
  }

  function stripJavaScript(ctx) {
    let removed = 0;
    const isScriptAction = (obj) => {
      const action = lookup(ctx, obj);
      if (!(action instanceof PDFDict)) return false;
      const s = lookup(ctx, action.get(N('S')));
      return s === N('JavaScript') || s === N('Launch');
    };
    forEachDict(ctx, (dict) => {
      if (dict.has(N('AA'))) {
        dict.delete(N('AA'));
        removed++;
      }
      for (const k of ['A', 'OpenAction', 'Next']) {
        if (dict.has(N(k)) && isScriptAction(dict.get(N(k)))) {
          dict.delete(N(k));
          removed++;
        }
      }
    });
    const catalog = lookup(ctx, ctx.trailerInfo.Root);
    const names = catalog instanceof PDFDict ? lookup(ctx, catalog.get(N('Names'))) : undefined;
    if (names instanceof PDFDict && names.has(N('JavaScript'))) {
      names.delete(N('JavaScript'));
      removed++;
    }
    return removed;
  }

  /* ---------- Akış sıkıştırma ---------- */

  function inflate(bytes) {
    try {
      const out = pako.inflate(bytes);
      return out instanceof Uint8Array ? out : null;
    } catch (_) {
      return null;
    }
  }

  function deflate(bytes) {
    return pako.deflate(bytes, { level: 9, memLevel: 9 });
  }

  // Filtresiz veya Flate akışları, en yüksek seviyede yeniden sıkıştırır (kayıpsız).
  function recompressStreamLossless(ctx, ref, stream) {
    const dict = stream.dict;
    const type = lookup(ctx, dict.get(N('Type')));
    if (type === N('XRef') || type === N('ObjStm')) return false;
    const filters = filtersOf(ctx, dict);
    if (filters === null) return false;
    let raw;
    if (filters.length === 0) {
      if (dict.has(N('DecodeParms'))) return false;
      raw = stream.contents;
    } else if (filters.length === 1 && filters[0] === N('FlateDecode')) {
      raw = inflate(stream.contents);
      if (!raw) return false;
    } else {
      return false;
    }
    const packed = deflate(raw);
    if (packed.length + (filters.length === 0 ? 24 : 0) >= stream.contents.length) return false;
    const nd = dict.clone(ctx);
    nd.set(N('Filter'), N('FlateDecode'));
    ctx.assign(ref, PDFRawStream.of(nd, packed));
    return true;
  }

  function pngUnpredict(data, colors, columns) {
    const bpp = colors;
    const rowLen = colors * columns;
    const rows = Math.floor(data.length / (rowLen + 1));
    const out = new Uint8Array(rows * rowLen);
    for (let r = 0; r < rows; r++) {
      const type = data[r * (rowLen + 1)];
      const src = r * (rowLen + 1) + 1;
      const dst = r * rowLen;
      const prev = dst - rowLen;
      for (let i = 0; i < rowLen; i++) {
        const x = data[src + i];
        const left = i >= bpp ? out[dst + i - bpp] : 0;
        const up = r > 0 ? out[prev + i] : 0;
        const upLeft = r > 0 && i >= bpp ? out[prev + i - bpp] : 0;
        let v;
        switch (type) {
          case 0: v = x; break;
          case 1: v = x + left; break;
          case 2: v = x + up; break;
          case 3: v = x + ((left + up) >> 1); break;
          case 4: {
            const p = left + up - upLeft;
            const pa = Math.abs(p - left), pb = Math.abs(p - up), pc = Math.abs(p - upLeft);
            v = x + (pa <= pb && pa <= pc ? left : pb <= pc ? up : upLeft);
            break;
          }
          default: return null;
        }
        out[dst + i] = v & 0xff;
      }
    }
    return out;
  }

  // Ekran görüntüsü, çizim, metin taraması gibi keskin görüntüleri tanır: bunlarda
  // komşu piksellerin çoğu birebir aynıdır ve JPEG kenarlarda bozulma yaratır.
  function isGraphic(data, comps, width, height) {
    const rowStep = Math.max(1, Math.floor(height / 200));
    let same = 0;
    let total = 0;
    for (let y = 0; y < height; y += rowStep) {
      const row = y * width * comps;
      for (let x = 1; x < width; x++) {
        const a = row + (x - 1) * comps;
        const b = a + comps;
        let eq = data[a] === data[b];
        for (let c = 1; eq && c < comps; c++) eq = data[a + c] === data[b + c];
        if (eq) same++;
        total++;
      }
    }
    return total > 0 && same / total > 0.4;
  }

  function flatePixelsToImageData(ctx, stream, comps, width, height) {
    let data = inflate(stream.contents);
    if (!data) return null;
    const parms = decodeParmsOf(ctx, stream.dict);
    if (parms === null) return null;
    if (parms instanceof PDFDict) {
      const predictor = num(ctx, parms.get(N('Predictor'))) || 1;
      if (predictor >= 10) {
        const colors = num(ctx, parms.get(N('Colors'))) || 1;
        const bpc = num(ctx, parms.get(N('BitsPerComponent'))) || 8;
        const columns = num(ctx, parms.get(N('Columns'))) || 1;
        if (colors !== comps || bpc !== 8 || columns !== width) return null;
        data = pngUnpredict(data, colors, columns);
        if (!data) return null;
      } else if (predictor !== 1) {
        return null;
      }
    }
    const pixels = width * height;
    if (data.length < pixels * comps) return null;
    if (isGraphic(data, comps, width, height)) return null;
    const rgba = new Uint8ClampedArray(pixels * 4);
    for (let i = 0, s = 0, d = 0; i < pixels; i++, d += 4) {
      if (comps === 3) {
        rgba[d] = data[s++];
        rgba[d + 1] = data[s++];
        rgba[d + 2] = data[s++];
      } else {
        rgba[d] = rgba[d + 1] = rgba[d + 2] = data[s++];
      }
      rgba[d + 3] = 255;
    }
    return new ImageData(rgba, width, height);
  }

  async function encodeJpeg(source, width, height, quality) {
    const canvas = new OffscreenCanvas(width, height);
    const g = canvas.getContext('2d', { alpha: false });
    g.fillStyle = '#fff';
    g.fillRect(0, 0, width, height);
    g.imageSmoothingEnabled = true;
    g.imageSmoothingQuality = 'high';
    g.drawImage(source, 0, 0, width, height);
    const blob = await canvas.convertToBlob({ type: 'image/jpeg', quality });
    return new Uint8Array(await blob.arrayBuffer());
  }

  // placedScale: görüntünün sayfadaki gerçek basım boyutundan hesaplanan ölçek;
  // bilinmiyorsa sayfanın en uzun kenarına göre temkinli sınır uygulanır.
  async function recompressImageLossy(ctx, ref, stream, preset, placedScale, maxLongSide) {
    const dict = stream.dict;
    if (lookup(ctx, dict.get(N('ImageMask')))?.asBoolean?.()) return false;
    if (dict.has(N('Decode'))) return false;
    if (lookup(ctx, dict.get(N('Mask'))) instanceof PDFArray) return false; // renk anahtarı maskesi
    const width = num(ctx, dict.get(N('Width')));
    const height = num(ctx, dict.get(N('Height')));
    const bpc = num(ctx, dict.get(N('BitsPerComponent')));
    if (!width || !height || bpc !== 8 || width * height > MAX_LOSSY_PIXELS) return false;
    const comps = colorComponents(ctx, dict.get(N('ColorSpace')));
    if (comps === undefined) return false;
    const filters = filtersOf(ctx, dict);
    if (!filters || filters.length !== 1) return false;

    const scale = Math.min(1, placedScale !== undefined ? placedScale : maxLongSide / Math.max(width, height));
    const outW = Math.max(Math.min(width, 16), Math.round(width * scale));
    const outH = Math.max(Math.min(height, 16), Math.round(height * scale));

    let source;
    let threshold;
    try {
      if (filters[0] === N('DCTDecode')) {
        if (dict.has(N('DecodeParms'))) return false;
        const blob = new Blob([stream.contents], { type: 'image/jpeg' });
        source = await createImageBitmap(blob, { colorSpaceConversion: 'none', premultiplyAlpha: 'none' });
        if (source.width !== width || source.height !== height) return false;
        // Yeniden kodlanan JPEG en az %10 küçülmüyorsa orijinal korunur.
        threshold = 0.9;
      } else if (filters[0] === N('FlateDecode')) {
        const imageData = flatePixelsToImageData(ctx, stream, comps, width, height);
        if (!imageData) return false;
        source = await createImageBitmap(imageData, { colorSpaceConversion: 'none', premultiplyAlpha: 'none' });
        threshold = preset.flateToJpegRatio;
      } else {
        return false;
      }
      const jpeg = await encodeJpeg(source, outW, outH, preset.quality);
      if (jpeg.length >= stream.contents.length * threshold) return false;

      const nd = dict.clone(ctx);
      nd.set(N('Filter'), N('DCTDecode'));
      nd.delete(N('DecodeParms'));
      nd.set(N('Width'), PDFNumber.of(outW));
      nd.set(N('Height'), PDFNumber.of(outH));
      nd.set(N('BitsPerComponent'), PDFNumber.of(8));
      if (comps === 1) nd.set(N('ColorSpace'), N('DeviceRGB'));
      ctx.assign(ref, PDFRawStream.of(nd, jpeg));
      return true;
    } catch (_) {
      return false;
    } finally {
      if (source && source.close) source.close();
    }
  }

  function collectMaskRefs(ctx) {
    const masks = new Set();
    for (const [, obj] of ctx.enumerateIndirectObjects()) {
      if (!(obj instanceof PDFStream)) continue;
      for (const k of ['SMask', 'Mask']) {
        const v = obj.dict.get(N(k));
        if (v instanceof PDFRef) masks.add(v.toString());
      }
    }
    return masks;
  }

  function largestPageSideInches(doc) {
    let max = 0;
    for (const page of doc.getPages()) {
      const { width, height } = page.getSize();
      max = Math.max(max, Math.abs(width), Math.abs(height));
    }
    return (max || 842) / 72;
  }

  /* ---------- Görüntülerin sayfadaki gerçek boyutu ---------- */

  const isNum = (v) => typeof v === 'number';

  function mul(m, n) {
    return [
      m[0] * n[0] + m[1] * n[2], m[0] * n[1] + m[1] * n[3],
      m[2] * n[0] + m[3] * n[2], m[2] * n[1] + m[3] * n[3],
      m[4] * n[0] + m[5] * n[2] + n[4], m[4] * n[1] + m[5] * n[3] + n[5],
    ];
  }

  function numbersOf(ctx, obj, count) {
    const arr = lookup(ctx, obj);
    if (!(arr instanceof PDFArray) || arr.size() !== count) return undefined;
    const out = arr.asArray().map((x) => num(ctx, x));
    return out.every(isNum) ? out : undefined;
  }

  // Yalnızca filtresiz veya Flate içerik akışları çözülebilir.
  function streamData(ctx, stream) {
    const filters = filtersOf(ctx, stream.dict);
    if (filters === null || filters.length > 1) return null;
    if (filters.length === 0) return stream.contents;
    if (filters[0] !== N('FlateDecode') || decodeParmsOf(ctx, stream.dict)) return null;
    return inflate(stream.contents);
  }

  const latin1 = (bytes, from, to) => {
    let s = '';
    for (let i = from; i < to; i++) s += String.fromCharCode(bytes[i]);
    return s;
  };
  const isWS = (c) => c === 0 || c === 9 || c === 10 || c === 12 || c === 13 || c === 32;
  const isDelim = (c) => c === 40 || c === 41 || c === 60 || c === 62 || c === 91 || c === 93
    || c === 123 || c === 125 || c === 47 || c === 37;
  const NUMBER = /^[+-]?(\d+\.?\d*|\.\d+)$/;
  const OTHER = {};

  // İçerik akışını operatörlere ayırır. Yalnızca sayılar ve adlar değer taşır.
  // Çözümlenemeyen bir yapıda false döner.
  function scanContent(bytes, onOp) {
    const n = bytes.length;
    const operands = [];
    let i = 0;
    while (i < n) {
      const c = bytes[i];
      if (isWS(c)) { i++; continue; }
      if (c === 37) { // yorum
        while (i < n && bytes[i] !== 10 && bytes[i] !== 13) i++;
        continue;
      }
      if (c === 47) { // ad
        let j = i + 1;
        while (j < n && !isWS(bytes[j]) && !isDelim(bytes[j])) j++;
        const raw = latin1(bytes, i + 1, j);
        operands.push({ name: raw.replace(/#([0-9a-fA-F]{2})/g, (_, h) => String.fromCharCode(parseInt(h, 16))) });
        i = j;
        continue;
      }
      if (c === 40) { // metin dizesi, iç içe parantezli
        let depth = 1;
        i++;
        while (i < n && depth > 0) {
          const d = bytes[i];
          if (d === 92) i += 2;
          else { if (d === 40) depth++; else if (d === 41) depth--; i++; }
        }
        if (depth > 0) return false;
        operands.push(OTHER);
        continue;
      }
      if (c === 60) {
        if (bytes[i + 1] === 60) { i += 2; operands.push(OTHER); continue; }
        while (i < n && bytes[i] !== 62) i++;
        if (i >= n) return false;
        i++;
        operands.push(OTHER);
        continue;
      }
      if (c === 62 || c === 41) { i += c === 62 && bytes[i + 1] === 62 ? 2 : 1; continue; }
      if (c === 91 || c === 93 || c === 123 || c === 125) { i++; operands.push(OTHER); continue; }
      let j = i;
      while (j < n && !isWS(bytes[j]) && !isDelim(bytes[j])) j++;
      const word = latin1(bytes, i, j);
      i = j;
      if (NUMBER.test(word)) { operands.push(parseFloat(word)); continue; }
      if (word === 'true' || word === 'false' || word === 'null') { operands.push(OTHER); continue; }
      if (word === 'BI') {
        i = skipInlineImage(bytes, i);
        if (i < 0) return false;
        operands.length = 0;
        continue;
      }
      onOp(word, operands);
      operands.length = 0;
    }
    return true;
  }

  // BI ... ID <ikili veri> EI bloğunu atlar.
  function skipInlineImage(bytes, i) {
    const n = bytes.length;
    let id = -1;
    for (let k = i; k + 2 < n; k++) {
      if (bytes[k] === 73 && bytes[k + 1] === 68 && isWS(bytes[k - 1]) && isWS(bytes[k + 2])) { id = k + 3; break; }
    }
    if (id < 0) return -1;
    for (let k = id; k + 1 < n; k++) {
      if (bytes[k] === 69 && bytes[k + 1] === 73 && isWS(bytes[k - 1]) && (k + 2 >= n || isWS(bytes[k + 2]))) return k + 2;
    }
    return -1;
  }

  function inheritedResources(ctx, node) {
    for (let d = node, depth = 0; d instanceof PDFDict && depth < 64; d = lookup(ctx, d.get(N('Parent'))), depth++) {
      const r = lookup(ctx, d.get(N('Resources')));
      if (r instanceof PDFDict) return r;
    }
    return undefined;
  }

  // Her görüntü için hedef DPI'a ulaşmak üzere gereken ölçeği (piksel oranı) bulur.
  // Görüntünün kullanıldığı her yer çözümlenemezse o görüntü "bilinmiyor" sayılır.
  function analyzePlacement(ctx, doc, dpi) {
    const need = new Map();
    const parsedXObjectDicts = new Set();
    let reliable = true;

    function run(bytes, resources, ctm, chain) {
      if (chain.length > 16) { reliable = false; return; }
      const xobjects = resources instanceof PDFDict ? lookup(ctx, resources.get(N('XObject'))) : undefined;
      if (xobjects instanceof PDFDict) parsedXObjectDicts.add(xobjects);
      const saved = [];
      let cur = ctm;
      const ok = scanContent(bytes, (op, args) => {
        if (op === 'q') saved.push(cur);
        else if (op === 'Q') { if (saved.length) cur = saved.pop(); }
        else if (op === 'cm') {
          const m = args.slice(-6);
          if (m.length === 6 && m.every(isNum)) cur = mul(m, cur);
          else reliable = false;
        } else if (op === 'Do') {
          const name = args[args.length - 1];
          const ref = name && name.name !== undefined && xobjects instanceof PDFDict ? xobjects.get(N(name.name)) : undefined;
          const obj = lookup(ctx, ref);
          if (!(obj instanceof PDFStream) || !(ref instanceof PDFRef)) { reliable = false; return; }
          const subtype = lookup(ctx, obj.dict.get(N('Subtype')));
          if (subtype === N('Image')) {
            const w = num(ctx, obj.dict.get(N('Width')));
            const h = num(ctx, obj.dict.get(N('Height')));
            if (!w || !h) return;
            const wIn = Math.hypot(cur[0], cur[1]) / 72;
            const hIn = Math.hypot(cur[2], cur[3]) / 72;
            const key = ref.toString();
            need.set(key, Math.max(need.get(key) || 0, (wIn * dpi) / w, (hIn * dpi) / h));
          } else if (subtype === N('Form')) {
            if (chain.includes(obj)) return;
            const data = streamData(ctx, obj);
            if (!data) { reliable = false; return; }
            const m = numbersOf(ctx, obj.dict.get(N('Matrix')), 6) || [1, 0, 0, 1, 0, 0];
            const res = lookup(ctx, obj.dict.get(N('Resources'))) || resources;
            run(data, res, mul(m, cur), [...chain, obj]);
          }
        }
      });
      if (!ok) reliable = false;
    }

    function contentsOf(node) {
      const c = lookup(ctx, node.get(N('Contents')));
      const list = c instanceof PDFArray ? c.asArray().map((x) => lookup(ctx, x)) : c ? [c] : [];
      const parts = [];
      for (const s of list) {
        if (!(s instanceof PDFStream)) return null;
        const d = streamData(ctx, s);
        if (!d) return null;
        parts.push(d, new Uint8Array([10]));
      }
      const out = new Uint8Array(parts.reduce((a, p) => a + p.length, 0));
      let o = 0;
      for (const p of parts) { out.set(p, o); o += p.length; }
      return out;
    }

    for (const page of doc.getPages()) {
      const node = page.node;
      const unit = num(ctx, node.get(N('UserUnit'))) || 1;
      const base = [unit, 0, 0, unit, 0, 0];
      const resources = inheritedResources(ctx, node);
      const data = contentsOf(node);
      if (!data) { reliable = false; continue; }
      run(data, resources, base, []);

      // Açıklama (form alanı, damga vb.) görünümleri: BBox, Rect'e eşlenir.
      const annots = lookup(ctx, node.get(N('Annots')));
      if (!(annots instanceof PDFArray)) continue;
      for (const a of annots.asArray()) {
        const annot = lookup(ctx, a);
        if (!(annot instanceof PDFDict)) continue;
        const ap = lookup(ctx, annot.get(N('AP')));
        if (!(ap instanceof PDFDict)) continue;
        const rect = numbersOf(ctx, annot.get(N('Rect')), 4);
        for (const [, v] of ap.entries()) {
          const entry = lookup(ctx, v);
          const forms = entry instanceof PDFStream ? [entry]
            : entry instanceof PDFDict ? entry.values().map((x) => lookup(ctx, x)).filter((x) => x instanceof PDFStream) : [];
          for (const form of forms) {
            const bbox = numbersOf(ctx, form.dict.get(N('BBox')), 4);
            const data2 = streamData(ctx, form);
            if (!rect || !bbox || !data2) { reliable = false; continue; }
            const m = numbersOf(ctx, form.dict.get(N('Matrix')), 6) || [1, 0, 0, 1, 0, 0];
            const xs = [], ys = [];
            for (const [x, y] of [[bbox[0], bbox[1]], [bbox[2], bbox[1]], [bbox[0], bbox[3]], [bbox[2], bbox[3]]]) {
              xs.push(m[0] * x + m[2] * y + m[4]);
              ys.push(m[1] * x + m[3] * y + m[5]);
            }
            const bw = Math.max(...xs) - Math.min(...xs) || 1;
            const bh = Math.max(...ys) - Math.min(...ys) || 1;
            const sx = Math.abs(rect[2] - rect[0]) / bw;
            const sy = Math.abs(rect[3] - rect[1]) / bh;
            const fit = [sx, 0, 0, sy, Math.min(rect[0], rect[2]) - Math.min(...xs) * sx, Math.min(rect[1], rect[3]) - Math.min(...ys) * sy];
            const res = lookup(ctx, form.dict.get(N('Resources'))) || resources;
            run(data2, res, mul(mul(m, fit), base), [form]);
          }
        }
      }
    }

    // Desen ve Type3 fontlarının içindeki görüntüler izlenmez; varsa temkinli davran.
    const images = new Set();
    for (const [ref, obj] of ctx.enumerateIndirectObjects()) {
      const dict = obj instanceof PDFStream ? obj.dict : obj instanceof PDFDict ? obj : undefined;
      if (!dict) continue;
      if (lookup(ctx, dict.get(N('Subtype'))) === N('Image')) images.add(ref.toString());
      const res = lookup(ctx, dict.get(N('Resources')));
      const hasXObjects = res instanceof PDFDict && res.has(N('XObject'));
      if (hasXObjects && (num(ctx, dict.get(N('PatternType'))) === 1 || lookup(ctx, dict.get(N('Subtype'))) === N('Type3'))) {
        reliable = false;
      }
    }

    // Çözümlenmiş içerik dışında bir yerden başvurulan görüntüler bilinmiyor sayılır.
    const unknown = new Set();
    const scan = (container, owner) => {
      const check = (v) => {
        if (v instanceof PDFRef) {
          const key = v.toString();
          if (images.has(key) && !parsedXObjectDicts.has(container) && !owner) unknown.add(key);
        } else if (v instanceof PDFDict || v instanceof PDFArray) {
          scan(v, owner);
        }
      };
      if (container instanceof PDFDict) for (const [, v] of container.entries()) check(v);
      else if (container instanceof PDFArray) for (const v of container.asArray()) check(v);
    };
    for (const [ref, obj] of ctx.enumerateIndirectObjects()) {
      // Bir görüntünün kendi sözlüğündeki SMask/Mask başvuruları maske ilişkisidir.
      const isImage = images.has(ref.toString());
      scan(obj instanceof PDFStream ? obj.dict : obj, isImage);
    }

    return (key) => {
      if (!reliable || unknown.has(key) || !need.has(key)) return undefined;
      return need.get(key);
    };
  }

  /* ---------- Ultra: sayfaları görüntüye dönüştürme ---------- */

  async function rasterize(bytes, preset, progress) {
    const out = await PDFDocument.create({ updateMetadata: false });
    await global.PdfRender.forEachPage(bytes, preset.rasterDpi, MAX_RASTER_PIXELS, async (canvas, base, p, total) => {
      progress(0.55 + 0.35 * ((p - 1) / total), `Ultra: sayfa ${p}/${total}`);
      const jpg = await out.embedJpg(await global.PdfRender.canvasBytes(canvas, 'image/jpeg', preset.rasterQuality));
      const target = out.addPage([base.width, base.height]);
      target.drawImage(jpg, { x: 0, y: 0, width: base.width, height: base.height });
    });
    return out.save({ useObjectStreams: true, addDefaultPage: false });
  }

  /* ---------- Ana işlem ---------- */

  async function loadUnencrypted(bytes) {
    const doc = await PDFDocument.load(bytes, {
      updateMetadata: false, throwOnInvalidObject: false, ignoreEncryption: true,
    });
    if (doc.isEncrypted) {
      throw new EncryptedPdfError('Bu PDF parola/şifre korumalı. Önce korumayı kaldırıp tekrar deneyin.');
    }
    return doc;
  }

  async function compressObjects(bytes, preset, privacy, removeScripts, progress) {
    const doc = await loadUnencrypted(bytes);
    const ctx = doc.context;
    const pageCount = doc.getPageCount();
    const stats = {
      originalSize: bytes.length,
      pages: pageCount,
      images: 0,
      imagesRecompressed: 0,
      streamsRecompressed: 0,
      duplicatesMerged: 0,
      unusedRemoved: 0,
      privateEntriesRemoved: 0,
      scriptsRemoved: 0,
    };

    progress(0.02, 'Yapı inceleniyor');
    if (privacy) stats.privateEntriesRemoved = stripPrivateData(ctx);
    if (removeScripts) stats.scriptsRemoved = stripJavaScript(ctx);
    stats.unusedRemoved = removeUnreachable(ctx);
    stats.duplicatesMerged = mergeDuplicateStreams(ctx);

    const maxLongSide = preset.lossy ? Math.ceil(largestPageSideInches(doc) * preset.dpi) : Infinity;
    const placedScale = preset.lossy ? analyzePlacement(ctx, doc, preset.dpi) : () => undefined;
    const masks = collectMaskRefs(ctx);
    const streams = [];
    for (const [ref, obj] of ctx.enumerateIndirectObjects()) {
      if (obj instanceof PDFRawStream) streams.push(ref);
    }

    for (let i = 0; i < streams.length; i++) {
      const ref = streams[i];
      const stream = ctx.lookup(ref);
      const isImage = lookup(ctx, stream.dict.get(N('Subtype'))) === N('Image');
      if (isImage) {
        stats.images++;
        progress(0.05 + 0.85 * (i / streams.length), `Görüntüler işleniyor (${stats.images})`);
        await tick();
        if (preset.lossy && !masks.has(ref.toString())
            && await recompressImageLossy(ctx, ref, stream, preset, placedScale(ref.toString()), maxLongSide)) {
          stats.imagesRecompressed++;
          continue;
        }
      } else if (i % 25 === 0) {
        progress(0.05 + 0.85 * (i / streams.length), 'Akışlar sıkıştırılıyor');
        await tick();
      }
      if (recompressStreamLossless(ctx, ref, stream)) stats.streamsRecompressed++;
    }

    progress(0.92, 'Kaydediliyor');
    const out = await doc.save({ useObjectStreams: true, addDefaultPage: false, updateFieldAppearances: false });

    progress(0.97, 'Doğrulanıyor');
    const check = await PDFDocument.load(out, { updateMetadata: false });
    if (check.getPageCount() !== pageCount) {
      throw new Error('Doğrulama başarısız: sayfa sayısı değişti. Orijinal dosya korunmalı.');
    }
    return { out, stats };
  }

  async function compressPdf(input, options = {}) {
    const preset = PRESETS[options.preset || 'balanced'];
    if (!preset) throw new Error(`Bilinmeyen ayar: ${options.preset}`);
    const privacy = options.privacy !== false;
    const removeScripts = options.removeScripts !== false;
    const report = options.onProgress || (() => {});
    const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
    const share = preset.rasterDpi ? 0.55 : 1;

    let { out, stats } = await compressObjects(bytes, preset, privacy, removeScripts,
      (p, label) => report(p * share, label));

    stats.rasterized = false;
    if (preset.rasterDpi) {
      try {
        const raster = await rasterize(bytes, preset, report);
        if (raster.length < out.length * RASTER_MIN_GAIN) {
          out = raster;
          stats.rasterized = true;
        }
      } catch (err) {
        stats.rasterError = (err && err.message) || String(err);
      }
    }

    // Gizlilik temizliği istenmediyse ve kazanç yoksa orijinal dosya döndürülür.
    const keepOriginal = out.length >= bytes.length && !privacy && !removeScripts;
    const result = keepOriginal ? bytes : out;
    stats.newSize = result.length;
    stats.keptOriginal = keepOriginal;
    report(1, 'Tamamlandı');
    return { bytes: result, stats };
  }

  global.PdfCompressor = { compressPdf, loadUnencrypted, PRESETS, EncryptedPdfError };
})(typeof window !== 'undefined' ? window : globalThis);
