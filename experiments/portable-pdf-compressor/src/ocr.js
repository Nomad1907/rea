/*
 * Tesseract OCR köprüsü. Çekirdek, wasm ve dil verileri sayfaya gömülüdür; worker bunlardan
 * blob: URL'si ile oluşturulur. Hiçbir dosya veya ağ isteği gerekmez.
 */
(function (global) {
  'use strict';

  const embedded = (id) => {
    const el = document.getElementById(id);
    if (!el) throw new Error('OCR bileşeni bu dosyada yok.');
    return el.textContent.trim();
  };

  const fromBase64 = (s) => {
    const bin = atob(s);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  };

  const LANGS = { tur: 'tess-tur', eng: 'tess-eng' };
  const engines = new Map();

  function createEngine(lang) {
    const source = `${embedded('tess-core')}\n${embedded('tess-worker')}`;
    const url = URL.createObjectURL(new Blob([source], { type: 'text/javascript' }));
    const worker = new Worker(url);
    URL.revokeObjectURL(url);
    let seq = 0;
    const pending = new Map();
    worker.onmessage = (e) => {
      const p = pending.get(e.data.id);
      if (!p) return;
      pending.delete(e.data.id);
      if (e.data.ok) p.resolve(e.data); else p.reject(new Error(e.data.error));
    };
    worker.onerror = (e) => {
      for (const p of pending.values()) p.reject(new Error(e.message || 'OCR worker hatası.'));
      pending.clear();
    };
    const call = (msg, transfer) => new Promise((resolve, reject) => {
      const id = ++seq;
      pending.set(id, { resolve, reject });
      worker.postMessage({ ...msg, id }, transfer || []);
    });
    const langs = {};
    for (const code of lang.split('+')) langs[code] = global.pako.ungzip(fromBase64(embedded(LANGS[code])));
    const wasm = fromBase64(embedded('tess-wasm'));
    const ready = call({ type: 'init', wasm, langs, lang }, [wasm.buffer, ...Object.values(langs).map((d) => d.buffer)]);
    return {
      ready,
      async recognize(png, psm) {
        await ready;
        const { json } = await call({ type: 'recognize', png, psm }, [png.buffer]);
        return JSON.parse(json);
      },
      terminate() { worker.terminate(); },
    };
  }

  // lang: 'tur', 'eng' veya 'tur+eng'
  function engine(lang) {
    if (!engines.has(lang)) engines.set(lang, createEngine(lang));
    return engines.get(lang);
  }

  function reset() {
    for (const e of engines.values()) e.terminate();
    engines.clear();
  }

  global.PdfOcr = { engine, reset };
})(typeof window !== 'undefined' ? window : globalThis);
