/*
 * OCR worker'ı. Bu dosya, gömülü Tesseract çekirdeğinin (TesseractCore) arkasına eklenerek
 * blob: URL'sinden çalıştırılır. Ağ erişimi yoktur; wasm ve dil verisi mesajla gelir.
 */
let api = null;
let core = null;

self.onmessage = async (event) => {
  const { id, type } = event.data;
  try {
    if (type === 'init') {
      core = await TesseractCore({ wasmBinary: event.data.wasm, print() {}, printErr() {} });
      for (const [lang, data] of Object.entries(event.data.langs)) core.FS.writeFile(`/${lang}.traineddata`, data);
      api = new core.TessBaseAPI();
      // 1 = yalnızca LSTM motoru (best_int modelleri bunu içerir).
      if (api.Init(null, event.data.lang, 1) === -1) throw new Error('OCR dil verisi yüklenemedi.');
      api.SetVariable('preserve_interword_spaces', '1');
      // Her karakter için alternatif tahminleri üret (anlaşılmayan yerlerde öneri için).
      api.SetVariable('lstm_choice_mode', '2');
      self.postMessage({ id, ok: true });
    } else if (type === 'recognize') {
      core.FS.writeFile('/input', event.data.png);
      api.SetVariable('tessedit_pageseg_mode', String(event.data.psm || 3));
      if (api.SetImageFile(1, 0) === 1) throw new Error('Görüntü okunamadı.');
      api.Recognize(null);
      const json = api.GetJSONText();
      api.Clear();
      self.postMessage({ id, ok: true, json });
    }
  } catch (err) {
    self.postMessage({ id, ok: false, error: (err && err.message) || String(err) });
  }
};
