(function () {
  'use strict';

  const $ = (id) => document.getElementById(id);
  const T = window.PdfTools;
  const fmt = (n) => {
    if (n < 1024) return `${n} B`;
    if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
    return `${(n / 1024 / 1024).toFixed(2)} MB`;
  };
  const base = (name) => name.replace(/\.[^.]+$/, '');
  const isPdf = (f) => /\.pdf$/i.test(f.name) || f.type === 'application/pdf';
  const isImage = (f) => /^image\//.test(f.type) || /\.(jpe?g|png|webp|gif|bmp)$/i.test(f.name);

  function el(tag, attrs = {}, ...children) {
    const e = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) {
      if (k === 'class') e.className = v;
      else if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
      else if (v !== false && v !== undefined) e.setAttribute(k, v === true ? '' : v);
    }
    for (const c of children) if (c !== null && c !== undefined) e.append(c);
    return e;
  }

  const RANGE_HINT = 'Sayfa aralığı örnekleri: 1-3, 5, 8-son, 10-1 (ters). Boş bırakılırsa tümü.';

  /* ---------- Araç tanımları ---------- */

  const TOOLS = [
    {
      id: 'merge', group: 'Düzenle', icon: '⧉', title: 'Birleştir',
      desc: 'Birden fazla PDF\'i tek dosyada birleştirin; sırayı ve her dosyadan alınacak sayfaları seçin.',
      accept: 'pdf', multi: true, range: true,
      options: `
        <b>Yer imleri</b>
        <div class="choice">
          <label><input type="radio" name="bookmarks" value="both" checked> Dosya adı + mevcut<small>Her dosya için bir yer imi, altında orijinal yer imleri</small></label>
          <label><input type="radio" name="bookmarks" value="file"> Yalnızca dosya adları<small>Her dosya için bir yer imi</small></label>
          <label><input type="radio" name="bookmarks" value="keep"> Yalnızca mevcutlar<small>Orijinal yer imlerini koru</small></label>
          <label><input type="radio" name="bookmarks" value="none"> Hiçbiri<small>Yer imi ekleme</small></label>
        </div>
        <label><input type="checkbox" name="blankIfOdd"> Tek sayfalı dosyalardan sonra boş sayfa ekle <small>(çift taraflı baskıda her dosya yeni sayfada başlar)</small></label>
        <label><input type="checkbox" name="normalize"> Sayfa genişliklerini ilk sayfaya eşitle</label>`,
      async run(files, o) {
        const bytes = await T.merge(files.map((f) => ({ bytes: f.bytes, name: f.name, range: f.range })), o);
        return [{ name: `${base(files[0].name)}-birlesik.pdf`, bytes }];
      },
    },
    {
      id: 'split', group: 'Düzenle', icon: '✂', title: 'Böl',
      desc: 'PDF\'i sayfa sayısına, sayfa numaralarına, aralıklara, yer imlerine veya dosya boyutuna göre parçalara ayırın.',
      accept: 'pdf', multi: false,
      options: `
        <div class="choice">
          <label><input type="radio" name="mode" value="every" checked> Her N sayfada bir<small>N = 1: her sayfa ayrı dosya</small></label>
          <label><input type="radio" name="mode" value="after"> Belirli sayfalardan sonra<small>Ör. 3, 7 → 1-3, 4-7, 8-son</small></label>
          <label><input type="radio" name="mode" value="ranges"> Aralıklara göre<small>Ör. 1-3; 5-9; 12</small></label>
          <label><input type="radio" name="mode" value="oddeven"> Tek / çift sayfalar<small>İki dosya</small></label>
          <label><input type="radio" name="mode" value="bookmarks"> Yer imlerine göre<small>Her bölüm ayrı dosya</small></label>
          <label><input type="radio" name="mode" value="size"> Dosya boyutuna göre<small>Ör. e-posta için 10 MB</small></label>
        </div>
        <div class="row">
          <label>N: <input type="number" name="n" value="1" min="1" style="width:80px"></label>
          <label>Sayfalar: <input type="text" name="pages" placeholder="3, 7"></label>
          <label>Aralıklar: <input type="text" name="ranges" placeholder="1-3; 5-9"></label>
          <label>Yer imi seviyesi: <input type="number" name="level" value="1" min="1" style="width:70px"></label>
          <label>En büyük boyut (MB): <input type="number" name="sizeMb" value="10" min="0.1" step="0.1" style="width:90px"></label>
        </div>
        <label><input type="checkbox" name="keepBookmarks" checked> Her parçada ilgili yer imlerini koru</label>`,
      async run(files, o) { return T.split(files[0].bytes, files[0].name, o); },
    },
    {
      id: 'organize', group: 'Düzenle', icon: '▦', title: 'Sayfa düzenleyici',
      desc: 'Küçük resimlerle sürükle-bırak sıralama, döndürme, silme, boş sayfa ekleme ve görsel birleştirme.',
      special: true,
    },
    {
      id: 'extract', group: 'Düzenle', icon: '⇱', title: 'Sayfa çıkar',
      desc: 'Seçtiğiniz sayfalardan yeni bir PDF oluşturun.', accept: 'pdf', multi: false,
      options: `<label>Sayfalar: <input type="text" name="range" placeholder="1-3, 5" required></label><small>${RANGE_HINT}</small>`,
      async run(files, o) {
        if (!o.range.trim()) throw new Error('Çıkarılacak sayfaları girin.');
        return [{ name: `${base(files[0].name)}-sayfalar.pdf`, bytes: await T.extract(files[0].bytes, o.range) }];
      },
    },
    {
      id: 'delete', group: 'Düzenle', icon: '⌫', title: 'Sayfa sil',
      desc: 'İstemediğiniz sayfaları kaldırın.', accept: 'pdf', multi: false,
      options: `<label>Silinecek sayfalar: <input type="text" name="range" placeholder="2, 4-6"></label><small>${RANGE_HINT}</small>`,
      async run(files, o) {
        if (!o.range.trim()) throw new Error('Silinecek sayfaları girin.');
        return [{ name: `${base(files[0].name)}-duzenli.pdf`, bytes: await T.removePages(files[0].bytes, o.range) }];
      },
    },
    {
      id: 'rotate', group: 'Düzenle', icon: '⟳', title: 'Döndür',
      desc: 'Tüm sayfaları, tek/çift sayfaları veya seçtiklerinizi döndürün. Birden fazla dosya seçilebilir.',
      accept: 'pdf', multi: true,
      options: `
        <div class="choice">
          <label><input type="radio" name="angle" value="90" checked> 90° sağa</label>
          <label><input type="radio" name="angle" value="180"> 180°</label>
          <label><input type="radio" name="angle" value="270"> 90° sola</label>
        </div>
        <div class="row">
          <label>Sayfalar: <select name="which"><option value="all">Tümü</option><option value="odd">Tek sayfalar</option><option value="even">Çift sayfalar</option><option value="custom">Seçilenler</option></select></label>
          <label>Seçilenler: <input type="text" name="custom" placeholder="1, 3-5"></label>
        </div>`,
      async run(files, o) {
        const which = o.which === 'custom' ? o.custom : o.which;
        const out = [];
        for (const f of files) out.push({ name: `${base(f.name)}-dondurulmus.pdf`, bytes: await T.rotate(f.bytes, which, o.angle) });
        return out;
      },
    },
    {
      id: 'mix', group: 'Düzenle', icon: '⇄', title: 'Karıştır (alternatif birleştir)',
      desc: 'Dosyalardan sırayla sayfa alarak birleştirin. Ön yüzleri ve arka yüzleri ayrı taranmış belgeler için idealdir.',
      accept: 'pdf', multi: true, range: true,
      options: `
        <label><input type="checkbox" name="reverseSecond" checked> İkinci dosyanın sayfalarını ters sırada al <small>(arka yüzler sondan başa tarandıysa)</small></label>
        <label>Her seferde alınacak sayfa: <input type="number" name="step" value="1" min="1" style="width:80px"></label>`,
      async run(files, o) {
        return [{ name: `${base(files[0].name)}-karisik.pdf`, bytes: await T.mix(files.map((f) => ({ bytes: f.bytes, range: f.range })), o) }];
      },
    },
    {
      id: 'img2pdf', group: 'Dönüştür', icon: '🖼', title: 'Görüntüden PDF',
      desc: 'JPG, PNG, WebP, GIF veya BMP görüntülerini tek bir PDF\'e çevirin.', accept: 'image', multi: true,
      options: `
        <div class="row">
          <label>Sayfa boyutu: <select name="pageSize"><option value="fit">Görüntü boyutu</option><option value="A4" selected>A4</option><option value="A5">A5</option><option value="A3">A3</option><option value="Letter">Letter</option><option value="Legal">Legal</option></select></label>
          <label>Yön: <select name="orientation"><option value="auto">Otomatik</option><option value="portrait">Dikey</option><option value="landscape">Yatay</option></select></label>
          <label>Kenar boşluğu (pt): <input type="number" name="margin" value="0" min="0" style="width:80px"></label>
        </div>`,
      async run(files, o) {
        return [{ name: `${base(files[0].name)}.pdf`, bytes: await T.imagesToPdf(files, o) }];
      },
    },
    {
      id: 'pdf2img', group: 'Dönüştür', icon: '🗎', title: 'PDF\'den görüntü',
      desc: 'Her sayfayı JPG veya PNG görüntüsüne çevirin.', accept: 'pdf', multi: false,
      options: `
        <div class="row">
          <label>Biçim: <select name="format"><option value="jpg">JPG</option><option value="png">PNG</option></select></label>
          <label>Çözünürlük (DPI): <input type="number" name="dpi" value="150" min="36" max="600" style="width:90px"></label>
          <label>Sayfalar: <input type="text" name="range" placeholder="Tümü"></label>
        </div>`,
      async run(files, o, ui) {
        return T.pdfToImages(files[0].bytes, files[0].name, { ...o, onPage: (k, n) => ui.progress(k / n, `Sayfa ${k}/${n}`) });
      },
    },
    {
      id: 'pdf2word', group: 'Dönüştür', icon: 'W', title: 'PDF\'den Word',
      desc: 'PDF\'i düzenlenebilir Word (DOCX) belgesine çevirin. Taranmış sayfalarda OCR çalışır; tablolar, birleştirilmiş hücreler, sütunlar, girintiler ve resimler korunur. Emin olunamayan kelimeler vurgulanır.',
      accept: 'pdf', multi: false,
      options: `
        <div class="row">
          <label>OCR: <select name="ocr"><option value="auto" selected>Otomatik (metin katmanı yoksa)</option><option value="always">Her sayfada (taranmış belge)</option><option value="never">Kapalı</option></select></label>
          <label>Dil: <select name="lang"><option value="tur" selected>Türkçe</option><option value="eng">İngilizce</option><option value="tur+eng">Türkçe + İngilizce</option></select></label>
        </div>
        <div class="row">
          <label>OCR yazı tipi: <select name="font"><option>Times New Roman</option><option>Arial</option><option>Calibri</option><option>Cambria</option><option>Courier New</option></select></label>
          <label>Sayfalar: <input type="text" name="range" placeholder="Tümü"></label>
        </div>
        <label>Düzen: <select name="layout"><option value="exact" selected>Birebir — satır sonları orijinaldeki gibi</option><option value="flow">Akan metin — düzenlemesi kolay</option></select></label>
        <label><input type="checkbox" name="comments" checked> Vurgulanan kelimelere Word yorumu ekle <small>(OCR'nin okuduğu, düzelttiği ve diğer olasılıklar)</small></label>
        <label><input type="checkbox" name="tables" checked> Tabloları algıla</label>
        <label><input type="checkbox" name="images" checked> Resimleri aktar</label>
        <p class="legend"><mark class="hl-guess">sarı</mark> = OCR tahmin etti / düzeltti, kontrol edin · <mark class="hl-bad">kırmızı</mark> = okunamadı, en olası okuma yazıldı</p>`,
      async run(files, o, ui) {
        const { bytes, report: r } = await window.PdfToDocx.convert(files[0].bytes, { ...o, keepLines: o.layout !== 'flow', onProgress: ui.progress });
        const parts = [`${r.pages} sayfa`];
        if (r.ocrPages) parts.push(`${r.ocrPages} sayfada OCR`);
        if (r.tables) parts.push(`${r.tables} tablo`);
        if (r.images) parts.push(`${r.images} resim`);
        if (r.ocrPages) parts.push(`${r.guessed} tahmin (sarı)`, `${r.unreadable} okunamayan (kırmızı)`);
        if (r.skewed) parts.push(`${r.skewed} eğik sayfa düzeltildi`);
        return [{ name: `${base(files[0].name)}.docx`, bytes, note: `${fmt(bytes.length)} · ${parts.join(' · ')}` }];
      },
    },
    {
      id: 'watermark', group: 'Ekle', icon: '◈', title: 'Filigran',
      desc: 'Sayfalara yarı saydam metin filigranı ekleyin (ör. GİZLİ, TASLAK).', accept: 'pdf', multi: true,
      options: `
        <label>Metin: <input type="text" name="text" value="GİZLİ" style="width:260px"></label>
        <div class="row">
          <label>Boyut (sayfa genişliğinin %'si): <input type="number" name="sizePct" value="60" min="5" max="150" style="width:80px"></label>
          <label>Saydamlık (%): <input type="number" name="opacityPct" value="25" min="2" max="100" style="width:80px"></label>
          <label>Açı: <input type="number" name="angle" value="45" min="-180" max="180" style="width:80px"></label>
          <label>Renk: <input type="color" name="color" value="#c00000"></label>
          <label>Sayfalar: <input type="text" name="range" placeholder="Tümü"></label>
        </div>`,
      async run(files, o) {
        const out = [];
        for (const f of files) out.push({ name: `${base(f.name)}-filigranli.pdf`, bytes: await T.watermark(f.bytes, { ...o, opacity: o.opacityPct / 100 }) });
        return out;
      },
    },
    {
      id: 'numbers', group: 'Ekle', icon: '#', title: 'Sayfa numarası / Bates',
      desc: 'Sayfa numarası, üst/alt bilgi metni veya hukuki belgeler için Bates numarası ekleyin.', accept: 'pdf', multi: true,
      options: `
        <label>Biçim: <input type="text" name="format" value="Sayfa {n} / {total}" style="width:260px"></label>
        <small>Kullanılabilir alanlar: {n} sayfa no, {total} son numara, {bates} Bates numarası, {file} dosya adı</small>
        <div class="row">
          <label>Konum: <select name="position">
            <option value="bottom-center">Alt orta</option><option value="bottom-right">Alt sağ</option><option value="bottom-left">Alt sol</option>
            <option value="top-center">Üst orta</option><option value="top-right">Üst sağ</option><option value="top-left">Üst sol</option></select></label>
          <label>Başlangıç: <input type="number" name="start" value="1" style="width:80px"></label>
          <label>Yazı boyutu (pt): <input type="number" name="fontSize" value="10" min="4" style="width:70px"></label>
          <label>Kenar boşluğu (pt): <input type="number" name="margin" value="24" min="0" style="width:70px"></label>
          <label>Renk: <input type="color" name="color" value="#000000"></label>
        </div>
        <div class="row">
          <label>Bates öneki: <input type="text" name="prefix" placeholder="ABC" style="width:100px"></label>
          <label>Bates soneki: <input type="text" name="suffix" style="width:100px"></label>
          <label>Basamak: <input type="number" name="digits" value="6" min="1" max="12" style="width:70px"></label>
          <label>Sayfalar: <input type="text" name="range" placeholder="Tümü"></label>
        </div>`,
      async run(files, o) {
        const out = [];
        let start = Number(o.start);
        for (const f of files) {
          const bytes = await T.pageNumbers(f.bytes, f.name, { ...o, start });
          // Bates numarası birden fazla dosyada kesintisiz devam eder.
          const info = await T.info(bytes);
          if (o.format.includes('{bates}')) start += o.range.trim() ? T.parseRanges(o.range, info.pages).length : info.pages;
          out.push({ name: `${base(f.name)}-numarali.pdf`, bytes });
        }
        return out;
      },
    },
    {
      id: 'compress', group: 'Optimize', icon: '⇲', title: 'Sıkıştır',
      desc: 'Dosya boyutunu küçültün. Fotoğraflar sayfada basıldıkları boyuta göre optimize edilir; Ultra sayfaları görüntüye çevirebilir.',
      accept: 'pdf', multi: true,
      options: `
        <div class="choice">
          <label><input type="radio" name="preset" value="lossless"> Kayıpsız<small>Piksel bile değişmez</small></label>
          <label><input type="radio" name="preset" value="high"> Yüksek kalite<small>300 DPI, JPEG %85</small></label>
          <label><input type="radio" name="preset" value="balanced" checked> Güçlü<small>170 DPI, JPEG %72</small></label>
          <label><input type="radio" name="preset" value="small"> Çok güçlü<small>120 DPI, JPEG %60</small></label>
          <label><input type="radio" name="preset" value="ultra"> Ultra<small>En küçük; gerekirse metin seçilemez</small></label>
        </div>
        <label><input type="checkbox" name="privacy" checked> Kişisel bilgileri temizle <small>(yazar, program, tarihler, XMP, küçük resimler)</small></label>
        <label><input type="checkbox" name="removeScripts" checked> Gömülü JavaScript ve otomatik eylemleri kaldır</label>`,
      async run(files, o, ui) {
        const out = [];
        for (let i = 0; i < files.length; i++) {
          const f = files[i];
          const { bytes, stats } = await window.PdfCompressor.compressPdf(f.bytes, {
            ...o, onProgress: (p, label) => ui.progress((i + p) / files.length, `${f.name}: ${label}`),
          });
          const pct = (1 - stats.newSize / stats.originalSize) * 100;
          const notes = [`${fmt(stats.originalSize)} → ${fmt(stats.newSize)}`];
          if (stats.rasterized) notes.push('sayfalar görüntüye çevrildi');
          else if (stats.imagesRecompressed) notes.push(`${stats.imagesRecompressed}/${stats.images} görüntü küçültüldü`);
          out.push({ name: `${base(f.name)}-kucuk.pdf`, bytes, note: notes.join(' · '), gain: pct > 0 ? pct : 0 });
        }
        return out;
      },
    },
    {
      id: 'resize', group: 'Optimize', icon: '⤢', title: 'Sayfa boyutu',
      desc: 'Tüm sayfaları A4, A5, Letter gibi tek bir kâğıt boyutuna oranlı sığdırın.', accept: 'pdf', multi: true,
      options: `
        <div class="row">
          <label>Hedef: <select name="size"><option>A4</option><option>A5</option><option>A3</option><option>Letter</option><option>Legal</option></select></label>
          <label>Sayfalar: <input type="text" name="range" placeholder="Tümü"></label>
        </div>`,
      async run(files, o) {
        const out = [];
        for (const f of files) out.push({ name: `${base(f.name)}-${o.size}.pdf`, bytes: await T.resize(f.bytes, o.size, o.range) });
        return out;
      },
    },
    {
      id: 'metadata', group: 'Optimize', icon: 'ⓘ', title: 'Belge bilgileri',
      desc: 'Başlık, yazar, konu ve anahtar kelimeleri düzenleyin veya tüm meta veriyi silin.', accept: 'pdf', multi: false,
      options: `
        <div class="row">
          <label>Başlık: <input type="text" name="title"></label>
          <label>Yazar: <input type="text" name="author"></label>
          <label>Konu: <input type="text" name="subject"></label>
          <label>Anahtar kelimeler: <input type="text" name="keywords"></label>
          <label>Oluşturan: <input type="text" name="creator"></label>
          <label>Üretici: <input type="text" name="producer"></label>
        </div>
        <label><input type="checkbox" name="clear"> Önce tüm mevcut meta veriyi sil</label>`,
      async onFiles(files, form) {
        if (!files.length) return;
        const { metadata } = await T.info(files[0].bytes);
        for (const [k, v] of Object.entries(metadata)) if (form.elements[k]) form.elements[k].value = v;
      },
      async run(files, o) {
        return [{ name: `${base(files[0].name)}-bilgi.pdf`, bytes: await T.setMetadata(files[0].bytes, o, o.clear) }];
      },
    },
  ];

  /* ---------- Ana ekran ---------- */

  function showSection(id) {
    for (const s of ['home', 'toolView', 'orgView']) $(s).classList.toggle('hidden', s !== id);
    window.scrollTo(0, 0);
  }

  const groups = $('toolGroups');
  for (const name of [...new Set(TOOLS.map((t) => t.group))]) {
    groups.append(el('h3', {}, name));
    const grid = el('div', { class: 'grid' });
    for (const t of TOOLS.filter((x) => x.group === name)) {
      grid.append(el('button', { class: 'tool', type: 'button', 'data-tool': t.id, onclick: () => openTool(t) },
        el('span', { class: 'ic' }, t.icon), el('span', {}, el('b', {}, t.title), el('small', {}, t.desc))));
    }
    groups.append(grid);
  }
  document.querySelectorAll('[data-back]').forEach((b) => b.addEventListener('click', () => showSection('home')));

  /* ---------- Genel araç ekranı ---------- */

  let current = null;
  let files = [];
  let outputs = [];
  const urls = [];

  function revokeAll() { urls.splice(0).forEach((u) => URL.revokeObjectURL(u)); }

  function openTool(tool) {
    if (tool.special) return openOrganizer();
    current = tool;
    files = [];
    outputs = [];
    revokeAll();
    $('toolTitle').textContent = tool.title;
    $('toolDesc').textContent = tool.desc;
    $('dropTitle').textContent = tool.accept === 'image'
      ? 'Görüntüleri buraya sürükleyin' : tool.multi ? 'PDF dosyalarını buraya sürükleyin' : 'PDF dosyasını buraya sürükleyin';
    $('dropHint').textContent = 'veya seçmek için tıklayın' + (tool.multi ? ' (birden fazla seçilebilir)' : '');
    $('picker').accept = tool.accept === 'image' ? 'image/*' : 'application/pdf,.pdf';
    $('picker').multiple = !!tool.multi;
    $('toolOptions').innerHTML = tool.options || '';
    $('toolOptions').classList.toggle('hidden', !tool.options);
    $('results').classList.add('hidden');
    $('progress').classList.add('hidden');
    setStatus('');
    renderFiles();
    showSection('toolView');
  }

  function setStatus(text, err) {
    $('status').textContent = text;
    $('status').classList.toggle('err', !!err);
  }

  async function addFiles(list) {
    const ok = [...list].filter(current.accept === 'image' ? isImage : isPdf);
    if (!ok.length) return setStatus(current.accept === 'image' ? 'Lütfen görüntü dosyası seçin.' : 'Lütfen PDF dosyası seçin.', true);
    if (!current.multi) files = [];
    for (const f of current.multi ? ok : ok.slice(0, 1)) {
      const entry = { name: f.name, type: f.type, size: f.size, bytes: new Uint8Array(await f.arrayBuffer()), range: '' };
      if (current.accept === 'pdf') {
        try { entry.pages = (await T.info(entry.bytes)).pages; } catch (e) { setStatus(`${f.name}: ${e.message}`, true); continue; }
      }
      files.push(entry);
    }
    renderFiles();
    if (current.onFiles) current.onFiles(files, $('toolOptions')).catch((e) => setStatus(e.message, true));
  }

  function renderFiles() {
    const ul = $('fileList');
    ul.replaceChildren();
    files.forEach((f, i) => {
      const li = el('li', {},
        el('span', { class: 'fname' }, f.name, ' ', el('small', {}, `${fmt(f.size)}${f.pages ? ` · ${f.pages} sayfa` : ''}`)));
      if (current.range) {
        const input = el('input', { type: 'text', class: 'range', placeholder: 'Sayfalar: tümü', title: RANGE_HINT, value: f.range });
        input.addEventListener('input', () => { f.range = input.value; });
        li.append(input);
      }
      if (current.multi) {
        li.append(
          el('button', { class: 'icon-btn', type: 'button', title: 'Yukarı', onclick: () => move(i, -1) }, '↑'),
          el('button', { class: 'icon-btn', type: 'button', title: 'Aşağı', onclick: () => move(i, 1) }, '↓'));
      }
      li.append(el('button', { class: 'icon-btn', type: 'button', title: 'Kaldır', onclick: () => { files.splice(i, 1); renderFiles(); } }, '✕'));
      ul.append(li);
    });
    $('runBtn').disabled = !files.length;
  }

  function move(i, d) {
    const j = i + d;
    if (j < 0 || j >= files.length) return;
    [files[i], files[j]] = [files[j], files[i]];
    renderFiles();
  }

  function readOptions(form) {
    const o = {};
    for (const e of form.elements) {
      if (!e.name) continue;
      if (e.type === 'checkbox') o[e.name] = e.checked;
      else if (e.type === 'radio') { if (e.checked) o[e.name] = e.value; }
      else o[e.name] = e.value;
    }
    return o;
  }

  function download(name, bytes, type) {
    const url = URL.createObjectURL(new Blob([bytes], { type }));
    urls.push(url);
    return el('a', { class: 'btn', href: url, download: name }, 'İndir');
  }

  const mimeOf = (name) => (/\.png$/i.test(name) ? 'image/png' : /\.jpe?g$/i.test(name) ? 'image/jpeg'
    : /\.docx$/i.test(name) ? 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' : 'application/pdf');

  $('runBtn').addEventListener('click', async () => {
    if (!files.length) return;
    const tool = current;
    const bar = $('progress');
    $('runBtn').disabled = true;
    $('results').classList.add('hidden');
    bar.classList.remove('hidden');
    bar.removeAttribute('value');
    setStatus('İşleniyor…');
    const ui = { progress: (p, label) => { bar.value = p; if (label) setStatus(label); } };
    try {
      outputs = await tool.run(files, readOptions($('toolOptions')), ui);
      if (current !== tool) return;
      revokeAll();
      const ul = $('outList');
      ul.replaceChildren();
      for (const o of outputs) {
        const meta = el('span', { class: 'meta' }, o.name,
          el('small', {}, o.note || `${fmt(o.bytes.length)}${o.pages ? ` · ${o.pages} sayfa` : ''}`));
        if (o.gain) meta.querySelector('small').append(' ', el('span', { class: 'gain' }, `(−%${o.gain.toFixed(1)})`));
        ul.append(el('li', {}, meta, download(o.name, o.bytes, mimeOf(o.name))));
      }
      $('zipBtn').classList.toggle('hidden', outputs.length < 2);
      $('results').classList.remove('hidden');
      setStatus(`Tamamlandı: ${outputs.length} dosya hazır.`);
    } catch (e) {
      setStatus(`Hata: ${(e && e.message) || e}`, true);
    } finally {
      bar.classList.add('hidden');
      $('runBtn').disabled = !files.length;
    }
  });

  $('zipBtn').addEventListener('click', () => {
    const zip = window.PdfZip.createZip(outputs);
    const a = download(`${base(files[0] ? files[0].name : 'pdf')}.zip`, zip, 'application/zip');
    a.click();
  });

  function wireDrop(zone, picker, onFiles) {
    zone.addEventListener('click', () => picker.click());
    zone.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); picker.click(); } });
    picker.addEventListener('change', () => { onFiles(picker.files); picker.value = ''; });
    ['dragenter', 'dragover'].forEach((t) => zone.addEventListener(t, (e) => { e.preventDefault(); zone.classList.add('over'); }));
    ['dragleave', 'drop'].forEach((t) => zone.addEventListener(t, () => zone.classList.remove('over')));
    zone.addEventListener('drop', (e) => { e.preventDefault(); if (e.dataTransfer.files.length) onFiles(e.dataTransfer.files); });
  }
  wireDrop($('drop'), $('picker'), (l) => addFiles(l).catch((e) => setStatus(e.message, true)));
  $('toolOptions').addEventListener('submit', (e) => e.preventDefault());
  // Sayfanın dışına bırakılan dosyanın tarayıcıda açılmasını engelle.
  window.addEventListener('dragover', (e) => e.preventDefault());
  window.addEventListener('drop', (e) => e.preventDefault());

  /* ---------- Görsel sayfa düzenleyici ---------- */

  const org = { sources: [], names: [], pages: [], selected: new Set(), thumbs: [] };
  let dragIndex = -1;

  function openOrganizer() {
    showSection('orgView');
    renderPages();
  }

  async function orgAdd(list) {
    $('orgStatus').textContent = '';
    for (const f of [...list].filter(isPdf)) {
      const bytes = new Uint8Array(await f.arrayBuffer());
      let count;
      try { count = (await T.info(bytes)).pages; } catch (e) { $('orgStatus').textContent = `${f.name}: ${e.message}`; continue; }
      const src = org.sources.push(bytes) - 1;
      org.names.push(f.name);
      const items = [];
      for (let i = 0; i < count; i++) items.push({ id: `${src}:${i}`, src, page: i, rotate: 0, thumb: null });
      org.pages.push(...items);
      renderPages();
      await window.PdfRender.thumbnails(bytes, 200, (i, url) => {
        items[i].thumb = url;
        org.thumbs.push(url);
        const img = document.querySelector(`.pg[data-id="${items[i].id}"] img`);
        if (img) img.src = url;
      });
    }
  }

  function renderPages() {
    const grid = $('pages');
    grid.replaceChildren();
    org.pages.forEach((p, i) => {
      const visual = p.blank ? el('div', { class: 'blank' }) : el('img', { alt: `Sayfa ${i + 1}`, src: p.thumb || false });
      // Yan döndürülen sayfa kutuya sığsın diye küçültülür.
      visual.style.transform = `rotate(${p.rotate}deg)${p.rotate % 180 ? ' scale(0.72)' : ''}`;
      const card = el('div', { class: `pg${org.selected.has(p.id) ? ' sel' : ''}`, draggable: 'true', 'data-id': p.id, tabindex: '0' },
        el('div', { class: 'im' }, visual),
        el('div', { class: 'no' }, p.blank ? `${i + 1} · boş` : `${i + 1} · ${org.names[p.src].replace(/\.pdf$/i, '')} s.${p.page + 1}`),
        el('div', { class: 'tools' },
          el('button', { type: 'button', title: 'Sola döndür', onclick: (e) => { e.stopPropagation(); p.rotate = (p.rotate + 270) % 360; renderPages(); } }, '⟲'),
          el('button', { type: 'button', title: 'Sağa döndür', onclick: (e) => { e.stopPropagation(); p.rotate = (p.rotate + 90) % 360; renderPages(); } }, '⟳'),
          el('button', { type: 'button', title: 'Sil', onclick: (e) => { e.stopPropagation(); org.pages.splice(i, 1); renderPages(); } }, '✕')));
      card.addEventListener('click', (e) => {
        if (!(e.ctrlKey || e.metaKey || e.shiftKey)) org.selected.clear();
        if (org.selected.has(p.id)) org.selected.delete(p.id); else org.selected.add(p.id);
        renderPages();
      });
      card.addEventListener('dragstart', (e) => { dragIndex = i; card.classList.add('drag'); e.dataTransfer.effectAllowed = 'move'; });
      card.addEventListener('dragend', () => card.classList.remove('drag'));
      card.addEventListener('dragover', (e) => { e.preventDefault(); e.stopPropagation(); });
      card.addEventListener('drop', (e) => {
        e.preventDefault();
        e.stopPropagation();
        if (dragIndex < 0 || dragIndex === i) return;
        const [moved] = org.pages.splice(dragIndex, 1);
        org.pages.splice(i, 0, moved);
        dragIndex = -1;
        renderPages();
      });
      grid.append(card);
    });
    $('orgInfo').textContent = org.pages.length ? `${org.pages.length} sayfa · ${org.selected.size} seçili` : 'Henüz sayfa yok';
    $('orgSave').disabled = !org.pages.length;
  }

  let blankCount = 0;
  document.querySelectorAll('[data-org]').forEach((b) => b.addEventListener('click', () => {
    const sel = (p) => org.selected.has(p.id);
    const target = org.selected.size ? org.pages.filter(sel) : org.pages;
    switch (b.dataset.org) {
      case 'all':
        if (org.selected.size === org.pages.length) org.selected.clear();
        else org.pages.forEach((p) => org.selected.add(p.id));
        break;
      case 'left': target.forEach((p) => { p.rotate = (p.rotate + 270) % 360; }); break;
      case 'right': target.forEach((p) => { p.rotate = (p.rotate + 90) % 360; }); break;
      case 'delete':
        if (!org.selected.size) { $('orgStatus').textContent = 'Silmek için önce sayfa seçin.'; return; }
        org.pages = org.pages.filter((p) => !sel(p));
        org.selected.clear();
        break;
      case 'blank': {
        const last = org.pages.reduce((a, p, i) => (sel(p) ? i : a), org.pages.length - 1);
        org.pages.splice(last + 1, 0, { id: `blank${blankCount++}`, blank: true, rotate: 0 });
        break;
      }
      case 'reverse': {
        const idx = org.pages.map((p, i) => i).filter((i) => !org.selected.size || sel(org.pages[i]));
        const items = idx.map((i) => org.pages[i]).reverse();
        idx.forEach((i, k) => { org.pages[i] = items[k]; });
        break;
      }
    }
    $('orgStatus').textContent = '';
    renderPages();
  }));

  const orgUrls = [];
  $('orgSave').addEventListener('click', async () => {
    $('orgSave').disabled = true;
    $('orgStatus').textContent = 'Kaydediliyor…';
    try {
      const order = org.pages.map((p) => (p.blank ? { blank: true, rotate: p.rotate } : { src: p.src, page: p.page, rotate: p.rotate }));
      const bytes = await T.organize(org.sources, order);
      orgUrls.splice(0).forEach((u) => URL.revokeObjectURL(u));
      const url = URL.createObjectURL(new Blob([bytes], { type: 'application/pdf' }));
      orgUrls.push(url);
      const name = `${base(org.names[0] || 'belge')}-duzenlenmis.pdf`;
      $('orgOut').replaceChildren(el('li', {}, el('span', { class: 'meta' }, name, el('small', {}, `${fmt(bytes.length)} · ${order.length} sayfa`)),
        el('a', { class: 'btn', href: url, download: name }, 'İndir')));
      $('orgStatus').textContent = 'Hazır.';
    } catch (e) {
      $('orgStatus').textContent = `Hata: ${(e && e.message) || e}`;
    } finally {
      $('orgSave').disabled = !org.pages.length;
    }
  });
  wireDrop($('orgDrop'), $('orgPicker'), (l) => orgAdd(l).catch((e) => { $('orgStatus').textContent = e.message; }));

  window.PdfApp = { TOOLS, openTool };
})();
