# Taşınabilir PDF Araç Kutusu

Kurulum gerektirmeyen, internete hiç bağlanmayan, tek dosyalık PDF araçları: birleştirme, bölme,
sayfa düzenleme, OCR'li PDF'den Word dönüştürme, filigran, sayfa numarası ve sıkıştırma. PDFsam'in
temel modüllerini örnek alır.

## Kullanım

1. `portable/PDF-Arac-Kutusu.html` dosyasını USB belleğe ya da istediğiniz klasöre kopyalayın.
2. Çift tıklayın; Chrome, Edge, Firefox veya Safari'nin güncel bir sürümünde açılır.
3. Bir araç seçin, dosyaları sürükleyip bırakın, ayarları yapın ve **Başlat**'a tıklayın.

Windows, macOS ve Linux'ta aynı dosya çalışır. Yönetici yetkisi, Python, Java veya başka bir program gerekmez.

## Araçlar

| Grup | Araç | Seçenekler |
| --- | --- | --- |
| Düzenle | Birleştir | Dosya sırası, her dosya için sayfa aralığı. Yer imleri: dosya adıyla, mevcutları koruyarak, ikisi birden veya hiç. Tek sayılı dosyalardan sonra boş sayfa. Sayfa genişliklerini eşitleme. |
| | Böl | Her N sayfada bir, belirli sayfalardan sonra, aralıklara göre, tek/çift, yer imi seviyesine göre veya dosya boyutuna (MB) göre. Parçalarda ilgili yer imleri korunur. Çıktılar tek tek veya ZIP olarak indirilir. |
| | Sayfa düzenleyici | Küçük resimlerle sürükle-bırak sıralama, döndürme, silme, boş sayfa ekleme, ters çevirme. Birden fazla PDF eklenerek görsel birleştirme yapılabilir. |
| | Sayfa çıkar / sil | Sayfa aralığıyla (`1-3, 5, 8-son`, ters sıra için `9-5`). |
| | Döndür | 90°, 180° veya 270°; tüm sayfalar, tek sayfalar, çift sayfalar ya da seçilenler. Birden fazla dosyaya aynı anda uygulanır. |
| | Karıştır | Dosyalardan sırayla sayfa alır; ikinci dosyayı ters sırada alma seçeneği vardır. Ön ve arka yüzleri ayrı taranmış belgeler için uygundur. |
| Dönüştür | Görüntüden PDF | JPG, PNG, WebP, GIF, BMP. Sayfa boyutu (görüntü boyutu, A3, A4, A5, Letter, Legal), yön ve kenar boşluğu seçilebilir. |
| | PDF'den görüntü | JPG veya PNG; 36–600 DPI; sayfa aralığı seçilebilir. |
| | PDF'den Word | Düzenlenebilir DOCX. OCR (otomatik / her sayfada / kapalı), Türkçe, İngilizce veya ikisi. Birebir düzen (satır sonları korunur) veya akan metin. Ayrıntılar aşağıda. |
| Ekle | Filigran | Metin, boyut, saydamlık, açı, renk, sayfa aralığı. Türkçe dahil her dilde çalışır. |
| | Sayfa numarası / Bates | `{n}`, `{total}`, `{bates}`, `{file}` alanları; altı konum; başlangıç numarası; Bates öneki, soneki ve basamak sayısı. Bates numarası birden fazla dosyada kesintisiz devam eder. |
| Optimize | Sıkıştır | Kayıpsız, Yüksek kalite, Güçlü, Çok güçlü ve Ultra. Fotoğraflar sayfada basıldıkları boyuta göre küçültülür. Ultra gerekirse sayfaları görüntüye çevirir. İsteğe bağlı olarak meta veri ve JavaScript temizlenir. |
| | Sayfa boyutu | Tüm sayfaları A3, A4, A5, Letter veya Legal boyutuna oranlı sığdırır ve ortalar. |
| | Belge bilgileri | Başlık, yazar, konu, anahtar kelimeler, oluşturan ve üretici alanlarını düzenler veya tüm meta veriyi siler. |

Döndürülmüş sayfalarda da filigran ve numaralar sayfanın görünen yönüne göre yerleştirilir.

### PDF'den Word

Her sayfa ayrı incelenir ve aynı boyutta bir Word bölümüne yazılır.

- **Metin:** PDF'in metin katmanı varsa doğrudan kullanılır. Yazı tipi, boyut, kalın/italik ve renk
  korunur. Metin katmanı yoksa veya bozuksa (taranmış sayfa) sayfa 300 DPI'da işlenir:
  - eğiklik düzeltilir,
  - tarama gürültüsü temizlenir,
  - Tesseract ile OCR yapılır.

  Yazı boyutu harf ölçülerinden hesaplanır ve satırların asıl genişliğine sığacak şekilde ayarlanır.
  Kalın yazı, harf kalınlığından anlaşılır.
- **Tablolar:** Çizgilerden ızgara çıkarılır. Birleştirilmiş hücreler, hücre içi hizalama, satır
  yükseklikleri ve sütun genişlikleri korunur. Taranmış tablolarda her hücre ayrı tanınır;
  böylece çizgiler ve komşu hücreler OCR'yi şaşırtmaz.
- **Düzen:** Sütunlar kenarlıksız tabloyla, sekmeli satırlar sekme duraklarıyla korunur.
  Hizalama (sola, ortaya, sağa, iki yana), girintiler, asılı madde işaretleri, paragraf ve satır
  aralıkları da korunur. Sayfa kenar boşlukları içerikten hesaplanır.
- **Resimler:** Metin ve tablo dışındaki çizim ve fotoğraflar kesilip yerine konur
  (fotoğraf JPEG, çizim PNG).
- **Belirsiz kelimeler:**

  | Vurgu | Anlamı |
  | --- | --- |
  | Sarı | OCR tahmin etti veya düzeltti. Örnekler: rakam içinde O→0, l→1; `9026,7` → `%26,7`; madde işareti olarak okunan `e` → `•`. |
  | Kırmızı | Okunamadı. En olası okuma yazılır. |

  İsteğe bağlı Word yorumu her vurgunun yanına şunları yazar:
  - OCR'nin ilk okuduğu metin,
  - güven yüzdesi,
  - diğer olasılıklar.

Testlerde Word belgesi LibreOffice ile yeniden PDF'e çevrilip kelime konumları ölçülür:

| Kaynak | Sonuç |
| --- | --- |
| Dijital PDF | Kelimelerin %100'ü bulunur; %90'ı 2 pt'den az kayar. |
| Gürültülü ve eğik tarama | Kelimelerin %99'u doğru okunur; %90'ı 2 pt'den az kayar. |
| İki sütunlu sayfa | Kelimelerin %90'ı 2,5 pt'den az kayar. |

## Gizlilik

- Bütün işlem tarayıcının içinde, bilgisayarınızda yapılır. Dosya hiçbir sunucuya yüklenmez.
- Sayfadaki `Content-Security-Policy` her türlü ağ isteğini (`fetch`, resim, font, form, iframe) engeller.
  Kod dışarıya veri göndermeye çalışsa bile tarayıcı buna izin vermez. Testler bunu doğrular.
- Harici kütüphane indirilmez. Dosyanın içine gömülü olanlar:
  - pdf-lib, pako ve pdf.js,
  - Tesseract OCR motoru (WebAssembly),
  - Türkçe ve İngilizce dil verileri.

  OCR, sayfanın içinden oluşturulan bir Web Worker'da çalışır.

## Sınırlamalar

- Parola korumalı PDF'ler işlenmez. Parola koyma veya kaldırma henüz yoktur.
- Birleştirmede form alanlarının görünümü kopyalanır ancak doldurulabilir form yapısı birleştirilmez.
- PDF içinde metin düzenleme, Excel dönüştürme ve dijital imza yoktur.
- PDF'den Word:
  - Çizgisiz tablolar tablo olarak değil, sekmeli metin veya sütun olarak aktarılır.
  - El yazısı, dikey metin ve çok düşük çözünürlüklü (150 DPI altı) taramalar zayıf tanınır.
  - Kalın dışındaki biçimler (italik, renkli zemin) taramalarda tanınmaz.
  - OCR çıktısı varsayılan yazı tipiyle yazılır.
  - Sayfa başına OCR süresi birkaç saniyedir.
  - Belgede bulunmayan yazı tipleri Word'de benzerleriyle değiştirilir; birebir düzende bu,
    satır taşmasına yol açabilir.
- Sıkıştırmada font alt kümeleme yapılmaz. Ultra dışındaki düzeylerde CMYK, Indexed ve
  JBIG2/JPEG2000 görüntüler yalnızca kayıpsız adımlardan geçer.
- Çok büyük dosyalar tarayıcı belleğiyle sınırlıdır.

## Geliştirme

```sh
npm ci
npm run build   # portable/PDF-Arac-Kutusu.html dosyasını üretir
npm test        # derler; Chromium + poppler (+ PDF→Word için python-docx ve LibreOffice) ile test eder
```

`src/` kaynak dosyalarını içerir:

| Dosya | İçerik |
| --- | --- |
| `compressor.js` | Sıkıştırma motoru |
| `render.js` | pdf.js ile sayfa render etme |
| `tools.js` | Sayfa araçları |
| `zip.js` | ZIP yazıcısı |
| `pdf2docx.js` | PDF → Word sayfa analizi (metin, OCR düzeltme, tablo, resim, düzen) |
| `docx.js` | DOCX yazıcısı |
| `ocr.js`, `ocr-worker.js` | Gömülü Tesseract köprüsü ve worker'ı |
| `app.js` | Arayüz |

`assets/logo.svg` uygulama logosudur. Derlemede sayfa başlığına ve sekme simgesine gömülür.

`portable/PDF-Arac-Kutusu.html` derlenmiş, dağıtıma hazır dosyadır.

Testler gerçek Chromium'da çalışır ve şunları doğrular:

- Her aracın sayfa sırası ve döndürme sonuçları
- Yer imleri
- Filigran ve numara konumları (poppler render'ında piksel konumu ölçülerek)
- ZIP bütünlüğü
- PDF'den Word için:
  - metin doğruluğu,
  - tablo yapısı,
  - vurgular ve yorumlar,
  - LibreOffice'te yeniden render edilen kelime konumları.
- Arayüz akışları
- Sayfanın hiçbir dış ağ isteği yapmaması

Lisanslar: pdf-lib (MIT), pako (MIT ve Zlib), pdf.js (Apache 2.0), tesseract.js-core ve dil
verileri (Apache 2.0).
