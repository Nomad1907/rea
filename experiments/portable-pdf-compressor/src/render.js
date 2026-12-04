/*
 * Gömülü pdf.js ile sayfa render etme. pdf.js "sahte worker" kipinde çalışır;
 * worker kodu sayfaya gömülü olduğundan hiçbir dosya veya ağ isteği gerekmez.
 */
(function (global) {
  'use strict';

  function pdfjs() {
    const lib = global.pdfjsLib;
    if (!lib || typeof document === 'undefined') throw new Error('PDF görüntüleyici yüklenemedi.');
    return lib;
  }

  async function open(bytes) {
    return pdfjs().getDocument({
      data: bytes.slice(),
      isEvalSupported: false,
      enableXfa: false,
      stopAtErrors: true,
      useSystemFonts: true,
      verbosity: 0,
    }).promise;
  }

  async function renderPage(page, canvas, dpi, maxPixels) {
    const base = page.getViewport({ scale: 1 });
    let scale = dpi / 72;
    const px = base.width * base.height * scale * scale;
    if (px > maxPixels) scale *= Math.sqrt(maxPixels / px);
    const viewport = page.getViewport({ scale });
    canvas.width = Math.max(1, Math.ceil(viewport.width));
    canvas.height = Math.max(1, Math.ceil(viewport.height));
    const g = canvas.getContext('2d', { alpha: false });
    g.fillStyle = '#fff';
    g.fillRect(0, 0, canvas.width, canvas.height);
    await page.render({ canvasContext: g, viewport, background: '#ffffff' }).promise;
    return base;
  }

  // Her sayfayı sırayla render edip geri çağırır. pages: 0 tabanlı dizinler (isteğe bağlı).
  async function forEachPage(bytes, dpi, maxPixels, fn, pages) {
    const src = await open(bytes);
    const canvas = document.createElement('canvas');
    try {
      const list = pages || Array.from({ length: src.numPages }, (_, i) => i);
      for (let k = 0; k < list.length; k++) {
        const page = await src.getPage(list[k] + 1);
        const base = await renderPage(page, canvas, dpi, maxPixels);
        await fn(canvas, base, k + 1, list.length, list[k]);
        page.cleanup();
      }
    } finally {
      canvas.width = canvas.height = 0;
      await src.destroy();
    }
  }

  async function canvasBytes(canvas, type, quality) {
    const blob = await new Promise((resolve) => canvas.toBlob(resolve, type, quality));
    if (!blob) throw new Error('Görüntü oluşturulamadı.');
    return new Uint8Array(await blob.arrayBuffer());
  }

  // Küçük resimler: her sayfa için bir blob URL'si döner.
  async function thumbnails(bytes, width, onThumb) {
    const src = await open(bytes);
    const canvas = document.createElement('canvas');
    try {
      for (let i = 0; i < src.numPages; i++) {
        const page = await src.getPage(i + 1);
        const base = page.getViewport({ scale: 1 });
        await renderPage(page, canvas, (width / base.width) * 72, 4e6);
        const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.7));
        onThumb(i, URL.createObjectURL(blob));
        page.cleanup();
      }
    } finally {
      canvas.width = canvas.height = 0;
      await src.destroy();
    }
  }

  global.PdfRender = { open, renderPage, forEachPage, canvasBytes, thumbnails };
})(typeof window !== 'undefined' ? window : globalThis);
