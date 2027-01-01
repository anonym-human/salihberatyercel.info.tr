# Salih Berat YERCEL — Aktif Değişiklik Yorum Günlüğü

Bu dosya, `salihberatyercel.info.tr` açık kaynak deposunda yapılan her değişikliğin yapay zeka ajanı ve geliştiriciler tarafından kaydedildiği aktif değişiklik yorum günlüğüdür.
Dosya boyutu **100 KB (`102400` bayt)** sınırına ulaştığında veya yeni kayıtla aşacak duruma geldiğinde atomik olarak `Arşiv/Değişiklikler/` klasörüne taşınır ve temiz yeni bir aktif dosya açılır.

<!-- SBY-CHANGELOG-FORMAT: v1 -->

<!-- SBY-ENTRY-START id="CHG-000001" seq="1" version="V1.0.0" timestamp="2027-01-01T12:35:53Z" kind="FEATURE" author="Yapay Zeka Ajanı" -->
## [CHG-000001] V1.0.0 — 2027-01-01T12:35:53Z (FEATURE)
- **Özet:** salihberatyercel.info.tr Zero-JS kişisel düşünce platformu ve editör stüdyosu kuruldu
- **Yazar:** Yapay Zeka Ajanı
- **Etkilenen Dosyalar:** `Editör.html`, `contract.md`, `baslat.py`, `js/`, `css/`, `tests/`
- **Açıklama:**
  Sıfır bağımlılıklı Zero-JS Açık-Matbaa statik site derleyicisi, 6 sekmeli karanlık editör stüdyosu, tekil portre fotoğrafı yuvası, CSS3 :has() kategori süzgeçli notlar arşivi, 11 alanlı izole Hassas Bilgiler enjeksiyonu ve fail-closed Python yayın boru hattı V1.0.0 olarak oluşturuldu.
<!-- SBY-ENTRY-END id="CHG-000001" -->

<!-- SBY-ENTRY-START id="CHG-000002" seq="2" version="V1.1.0" timestamp="2027-01-01T14:43:51Z" kind="HYBRID" author="Yapay Zeka Ajanı" -->
## [CHG-000002] V1.1.0 — 2027-01-01T14:43:51Z (HYBRID)
- **Özet:** SBY monogramı tasfiye edildi, YENİ Parti üyelik bloğu ve V1.1.0 metin/şema göçü uygulandı
- **Yazar:** Yapay Zeka Ajanı
- **Etkilenen Dosyalar:** `Editör.html`, `contract.md`, `js/core/namespace.js`, `js/core/defaults.js`, `js/core/utils.js`, `js/core/state.js`, `js/assets/brand-media.js`, `js/generator/slug-resolver.js`, `js/generator/live-site-shell.js`, `js/generator/live-site-pages.js`, `js/generator/compiler.js`, `js/tabs/tab-profile.js`, `css/studio-shell.css`, `css/components.css`, `assets/`, `tests/test_publish_pipeline.py`
- **Açıklama:**
  SBY monogram logosu editör üst çubuğu, ziyaretçi başlığı, og-card.svg, portre yer tutucu ve ikili varlıklardan kaldırıldı; favicon ailesi nötr editoryal simgelere dönüştürüldü. Eski çalışma biçimi bloğu kaldırılıp yerine resmî yeni-parti.org.tr/logo-ana.png (420x245) logosu, 'YENİ Parti'ye üyeyim. Sende üye ol!' başlığı ve https://uyelik.yeni-parti.org.tr çağrısı (editörden yönetilebilir, PNG/JPG/WebP/SVG destekli) eklendi. Hero butonu 'Politika ve Düşünce Notlarım →' olarak güncellendi, notlar.html alt açıklaması silindi, footerNote V1.1.0 metnine idempotent göçle yükseltildi.
<!-- SBY-ENTRY-END id="CHG-000002" -->

<!-- SBY-ENTRY-START id="CHG-000003" seq="3" version="V1.1.1" timestamp="2027-01-01T14:55:33Z" kind="HYBRID" author="Yapay Zeka Ajanı" -->
## [CHG-000003] V1.1.1 — 2027-01-01T14:55:33Z (HYBRID)
- **Özet:** Ana sayfa title 'Salih Berat YERCEL' yapıldı ve ziyaretçi sitesi favicon'u kaldırıldı
- **Yazar:** Yapay Zeka Ajanı
- **Etkilenen Dosyalar:** `Editör.html`, `contract.md`, `js/core/namespace.js`, `js/core/defaults.js`, `js/generator/seo-builder.js`, `js/generator/live-site-shell.js`, `js/generator/compiler.js`, `tests/test_publish_pipeline.py`
- **Açıklama:**
  Ana sayfa (index.html) HTML <title> (ve buna bağlı OG/Twitter başlıkları) 'Salih Berat YERCEL' olarak sadeleştirildi. Nötr editoryal favicon dosyaları Editör.html ve kök assets/ altında korunurken ziyaretçi sitesi çıktısındaki (son-hal/ / .zip) tüm <link rel='icon'>, <link rel='apple-touch-icon'> etiketleri ve favicon ikili dosyaları kaldırıldı. 4 SSoT sürüm çapası V1.1.1 olarak güncellendi.
<!-- SBY-ENTRY-END id="CHG-000003" -->

<!-- SBY-ENTRY-START id="CHG-000004" seq="4" version="V1.2.0" timestamp="2027-01-01T15:00:59Z" kind="FEATURE" author="Yapay Zeka Ajanı" -->
## [CHG-000004] V1.2.0 — 2027-01-01T15:00:59Z (FEATURE)
- **Özet:** Ana sayfaya 'Yönettiğim Web Siteleri' alanı eklendi (karapurcekmahallesi.org.tr)
- **Yazar:** Yapay Zeka Ajanı
- **Etkilenen Dosyalar:** `Editör.html`, `contract.md`, `js/core/namespace.js`, `js/core/defaults.js`, `js/core/state.js`, `js/generator/live-site-shell.js`, `js/generator/live-site-pages.js`, `js/tabs/tab-profile.js`, `tests/test_publish_pipeline.py`, `tests/test_sync_security.py`
- **Açıklama:**
  Ana sayfada seçili notlar ile iletişim şeridi arasına Zero-JS ve Schema.org ItemList uyumlu 'Yönettiğim Web Siteleri' (#yonettigim-siteler) bölümü eklendi. Varsayılan olarak https://karapurcekmahallesi.org.tr kartı tanımlandı; editördeki Kimlik & Portre sekmesinden göster/gizle, başlık, site ekleme/düzenleme/silme kontrolleri sağlandı. Geriye uyumlu state.js göçü ve 4 SSoT V1.2.0 güncellemesi tamamlandı.
<!-- SBY-ENTRY-END id="CHG-000004" -->

<!-- SBY-ENTRY-START id="CHG-000005" seq="5" version="V1.2.1" timestamp="2027-01-01T15:42:01Z" kind="HYBRID" author="Salih Berat YERCEL Editör (Otomatik Yayın)" -->
## [CHG-000005] V1.2.1 — 2027-01-01T15:42:01Z (HYBRID)
- **Özet:** Proje kaynakları güncellendi (9 dosya)
- **Yazar:** Salih Berat YERCEL Editör (Otomatik Yayın)
- **Etkilenen Dosyalar:** `Editör.html`, `README.md`, `css/publish-guide.css`, `deploy/debian13/kurulum-github-sync.sh`, `js/guides/publish-guide-content.js`, `js/guides/publish-guide-ui.js`, `js/guides/secrets-guide-content.js`, `js/tabs/tab-publish.js`, `tests/test_debian13_and_ci.py`
- **Açıklama:**
  Editörden tek tık otomatik yayın ile 9 dosya güncellendi (+0 eklendi, ~9 güncellendi, -0 silindi).
<!-- SBY-ENTRY-END id="CHG-000005" -->

<!-- SBY-ENTRY-START id="CHG-000006" seq="6" version="V1.2.2" timestamp="2027-01-01T15:54:37Z" kind="HYBRID" author="Salih Berat YERCEL Editör (Otomatik Yayın)" -->
## [CHG-000006] V1.2.2 — 2027-01-01T15:54:37Z (HYBRID)
- **Özet:** Proje kaynakları güncellendi (2 dosya)
- **Yazar:** Salih Berat YERCEL Editör (Otomatik Yayın)
- **Etkilenen Dosyalar:** `js/guides/publish-guide-content.js`, `tests/test_debian13_and_ci.py`
- **Açıklama:**
  Editörden tek tık otomatik yayın ile 2 dosya güncellendi (+0 eklendi, ~2 güncellendi, -0 silindi).
<!-- SBY-ENTRY-END id="CHG-000006" -->

<!-- SBY-ENTRY-START id="CHG-000007" seq="7" version="V1.2.3" timestamp="2027-01-01T16:03:23Z" kind="HYBRID" author="Salih Berat YERCEL Editör (Otomatik Yayın)" -->
## [CHG-000007] V1.2.3 — 2027-01-01T16:03:23Z (HYBRID)
- **Özet:** 3 temel site sayfası güncellendi
- **Yazar:** Salih Berat YERCEL Editör (Otomatik Yayın)
- **Etkilenen Dosyalar:** `js/generator/live-site-shell.js`, `son-hal/404.html`, `son-hal/index.html`, `son-hal/notlar.html`
- **Açıklama:**
  Editörden tek tık otomatik yayın ile 4 dosya güncellendi (+0 eklendi, ~4 güncellendi, -0 silindi).
  Öne çıkan değişiklikler: Sayfa: 404 Sayfa Bulunamadı (404.html); Sayfa: Ana Sayfa (Kimlik ve Portre) (index.html); Sayfa: Politika ve Düşünce Notları (notlar.html).
<!-- SBY-ENTRY-END id="CHG-000007" -->

<!-- SBY-ENTRY-START id="CHG-000008" seq="8" version="V1.2.4" timestamp="2027-01-01T17:08:30Z" kind="CONTENT" author="Salih Berat YERCEL Editör (Otomatik Yayın)" -->
## [CHG-000008] V1.2.4 — 2027-01-01T17:08:30Z (CONTENT)
- **Özet:** Ana Sayfa (Kimlik ve Portre) güncellendi
- **Yazar:** Salih Berat YERCEL Editör (Otomatik Yayın)
- **Etkilenen Dosyalar:** `son-hal/index.html`
- **Açıklama:**
  Editörden tek tık otomatik yayın ile 1 dosya güncellendi (+0 eklendi, ~1 güncellendi, -0 silindi).
  Öne çıkan değişiklikler: Sayfa: Ana Sayfa (Kimlik ve Portre) (index.html).
<!-- SBY-ENTRY-END id="CHG-000008" -->

<!-- SBY-ENTRY-START id="CHG-000009" seq="9" version="V1.2.5" timestamp="2027-01-01T17:19:42Z" kind="HYBRID" author="Salih Berat YERCEL Editör (Otomatik Yayın)" -->
## [CHG-000009] V1.2.5 — 2027-01-01T17:19:42Z (HYBRID)
- **Özet:** Proje kaynakları güncellendi (1 dosya)
- **Yazar:** Salih Berat YERCEL Editör (Otomatik Yayın)
- **Etkilenen Dosyalar:** `tests/test_publish_pipeline.py`
- **Açıklama:**
  Editörden tek tık otomatik yayın ile 1 dosya güncellendi (+0 eklendi, ~1 güncellendi, -0 silindi).
<!-- SBY-ENTRY-END id="CHG-000009" -->

<!-- SBY-ENTRY-START id="CHG-000010" seq="10" version="V1.2.6" timestamp="2027-01-01T17:37:01Z" kind="HYBRID" author="Salih Berat YERCEL Editör (Otomatik Yayın)" -->
## [CHG-000010] V1.2.6 — 2027-01-01T17:37:01Z (HYBRID)
- **Özet:** Proje kaynakları güncellendi (16 dosya)
- **Yazar:** Salih Berat YERCEL Editör (Otomatik Yayın)
- **Etkilenen Dosyalar:** `.github/pull_request_template.md`, `.github/workflows/ci.yml`, `CONTRIBUTING.md`, `Editör.html`, `README.md`, `automation_config.py`, `contract.md`, `github_repo_bridge.py`, `github_sync.py`, `js/core/namespace.js`, `js/guides/publish-guide-content.js`, `js/storage/deploy.js`, `js/tabs/tab-publish.js`, `publish_pipeline.py`, `sync_security.py`, `tests/test_publish_pipeline.py`
- **Açıklama:**
  Editörden tek tık otomatik yayın ile 16 dosya güncellendi (+0 eklendi, ~16 güncellendi, -0 silindi).
<!-- SBY-ENTRY-END id="CHG-000010" -->

<!-- SBY-ENTRY-START id="CHG-000011" seq="11" version="V1.2.7" timestamp="2027-01-01T21:07:38Z" kind="CONTENT" author="Salih Berat YERCEL Editör (Otomatik Yayın)" -->
## [CHG-000011] V1.2.7 — 2027-01-01T21:07:38Z (CONTENT)
- **Özet:** Seküler, Cumhuriyetçi ve Demokratik Sosyal Liberalizm. Cumhuriyetçilik ilkesini ekledim.
- **Yazar:** Salih Berat YERCEL Editör (Otomatik Yayın)
- **Etkilenen Dosyalar:** `son-hal/index.html`, `son-hal/sitemap.xml`
- **Açıklama:**
  Editörden tek tık otomatik yayın ile 2 dosya güncellendi (+0 eklendi, ~2 güncellendi, -0 silindi).
  Yayın notu: Seküler, Cumhuriyetçi ve Demokratik Sosyal Liberalizm. Cumhuriyetçilik ilkesini ekledim.
  Öne çıkan değişiklikler: Sayfa: Ana Sayfa (Kimlik ve Portre) (index.html).
<!-- SBY-ENTRY-END id="CHG-000011" -->
