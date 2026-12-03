# Taşınabilir PDF Araç Kutusu

Kurulum gerektirmeyen, internete hiç bağlanmayan, tek dosyalık PDF araçları: birleştirme, bölme,
sayfa düzenleme, dönüştürme, filigran, sayfa numarası ve sıkıştırma. PDFsam'in temel modüllerini
örnek alır.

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
| Ekle | Filigran | Metin, boyut, saydamlık, açı, renk, sayfa aralığı. Türkçe dahil her dilde çalışır. |
| | Sayfa numarası / Bates | `{n}`, `{total}`, `{bates}`, `{file}` alanları; altı konum; başlangıç numarası; Bates öneki, soneki ve basamak sayısı. Bates numarası birden fazla dosyada kesintisiz devam eder. |
| Optimize | Sıkıştır | Kayıpsız, Yüksek kalite, Güçlü, Çok güçlü ve Ultra. Fotoğraflar sayfada basıldıkları boyuta göre küçültülür. Ultra gerekirse sayfaları görüntüye çevirir. İsteğe bağlı olarak meta veri ve JavaScript temizlenir. |
| | Sayfa boyutu | Tüm sayfaları A3, A4, A5, Letter veya Legal boyutuna oranlı sığdırır ve ortalar. |
| | Belge bilgileri | Başlık, yazar, konu, anahtar kelimeler, oluşturan ve üretici alanlarını düzenler veya tüm meta veriyi siler. |

Döndürülmüş sayfalarda da filigran ve numaralar sayfanın görünen yönüne göre yerleştirilir.

## Gizlilik

- Bütün işlem tarayıcının içinde, bilgisayarınızda yapılır. Dosya hiçbir sunucuya yüklenmez.
- Sayfadaki `Content-Security-Policy` her türlü ağ isteğini (`fetch`, resim, font, form, iframe) engeller.
  Kod dışarıya veri göndermeye çalışsa bile tarayıcı buna izin vermez. Testler bunu doğrular.
- Harici kütüphane indirilmez; pdf-lib, pako ve pdf.js dosyanın içine gömülüdür.

## Sınırlamalar

- Parola korumalı PDF'ler işlenmez. Parola koyma veya kaldırma henüz yoktur.
- Birleştirmede form alanlarının görünümü kopyalanır ancak doldurulabilir form yapısı birleştirilmez.
- Metin düzenleme, OCR, Word/Excel dönüştürme ve dijital imza yoktur.
- Sıkıştırmada font alt kümeleme yapılmaz. Ultra dışındaki düzeylerde CMYK, Indexed ve
  JBIG2/JPEG2000 görüntüler yalnızca kayıpsız adımlardan geçer.
- Çok büyük dosyalar tarayıcı belleğiyle sınırlıdır.

## Geliştirme

```sh
npm ci
npm run build   # portable/PDF-Arac-Kutusu.html dosyasını üretir
npm test        # derler; Chromium + poppler ile uçtan uca test eder
```

`src/` kaynak dosyalarını içerir:

| Dosya | İçerik |
| --- | --- |
| `compressor.js` | Sıkıştırma motoru |
| `render.js` | pdf.js ile sayfa render etme |
| `tools.js` | Sayfa araçları |
| `zip.js` | ZIP yazıcısı |
| `app.js` | Arayüz |

`portable/PDF-Arac-Kutusu.html` derlenmiş, dağıtıma hazır dosyadır.

Testler gerçek Chromium'da çalışır ve şunları doğrular:

- Her aracın sayfa sırası ve döndürme sonuçları
- Yer imleri
- Filigran ve numara konumları (poppler render'ında piksel konumu ölçülerek)
- ZIP bütünlüğü
- Arayüz akışları
- Sayfanın hiçbir dış ağ isteği yapmaması

Lisanslar: pdf-lib (MIT), pako (MIT ve Zlib), pdf.js (Apache 2.0).
