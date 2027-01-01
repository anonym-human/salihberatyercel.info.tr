# Mimari Sözleşme (`contract.md`) — `salihberatyercel.info.tr`

- **Sürüm:** `V1.2.7` | **Lisans:** GNU GPL v3.0 (`LICENSE`) | **Açık Kaynak Depo:** `https://github.com/salihberatyercel/salihberatyercel.info.tr` (SHA-1, `main`)
- **Odak:** Politika üretmeye ve düşünmeye odaklanan, **Seküler ve Demokrat Sosyal Liberal** birey **Salih Berat YERCEL** için **Çok Sayfalı %100 Sıfır-JS (HTML5 + CSS3) Kişisel Düşünce ve Politika Notları Platformu ile Statik Site Üretici Editörü**.
- **Rol:** Bu belge projenin tek doğruluk kaynağıdır (SSoT). Her kural mevcut kaynak kodla birebir doğrulanmıştır; uygulama değişikliği yapan ajanlar bu sözleşmeyi eşzamanlı güncel tutmak zorundadır.

---

## 1. Proje Kimliği, Düşünsel Eksen ve Değişmez Değerler

1. **Seküler ve Demokrat Sosyal Liberal Kimlik (`index.html`):**
   - Laik hukuk devleti, bireysel özgürlükler, çoğulcu denetlenebilir demokrasi, fırsat eşitliği temelli sosyal liberalizm ve kanıta dayalı kamu politikası üretimi.
   - **Tekil Portre Fotoğrafı Slot'u:** `index.html` üzerinde tam **1 adet** portre fotoğrafı bulunur (`portraitPhoto`). Editörden yüklenebilir (`data:image/*` → içerik-hash'li `assets/salih-berat-yercel-<hash8>.<ext>`); fotoğraf henüz yüklenmemişse kırık görsel yerine yerel yüksek kontrastlı `assets/salih-berat-yercel-portre.svg` yer tutucusu üretilir. Açık `width`/`height` + `aspect-ratio: 4 / 5` ile `CLS = 0` garanti edilir.
   - **YENİ Parti Üyelik Bloğu (`#yeni-parti-uyelik`):** `index.html` üzerinde `#kimlik` ile `#ilkeler` arasında eski çalışma biçimi panelinin yerine yer alır (`partyMembership`). Yerelleştirilmiş resmî `assets/yeni-parti-logo.png` (`https://yeni-parti.org.tr/logo-ana.png`, `420×245`, `CLS = 0`, harici hotlink YOK), `"YENİ Parti'ye üyeyim. Sende üye ol!"` başlığı, isteğe bağlı kısa açıklama ve `https://uyelik.yeni-parti.org.tr` (`sanitizeExternalUrl`, `target="_blank" rel="noopener noreferrer"`) bağlantılı yüksek kontrastlı kırmızı **"Üye Ol ↗"** eylem düğmesi içerir. Editördeki **Kimlik & Portre** sekmesinden yönetilebilir (özel `PNG/JPG/WebP/SVG` logo yüklenebilir; SVG statik çıktıda metin `assets/yeni-parti-logo-<hash8>.svg` olarak Zero-JS denetiminden geçer).
   - **SBY Monogram Tasfiyesi ve Favicon Ayrımı (`V1.1.0` → `V1.1.1`):** Editör üst çubuğu, ziyaretçi sitesi üst bilgisi, `assets/og-card.svg`, portre yer tutucu geri dönüş metni ve `assets/logo.{png,webp}` ikili varlıklarından SBY monogramı tamamen kaldırılmıştır. Harf/monogram içermeyen nötr editoryal `favicon.*` dosyaları **yalnızca `Editör.html`** katmanında korunur; ziyaretçi sitesi (`son-hal/` / `.zip`) `<link rel="icon">` veya favicon dosyası içermez. Ana sayfa (`index.html`) `<title>` etiketi yalın `site.title` (`Salih Berat YERCEL`) olarak üretilir.
   - **Yönettiğim Web Siteleri (`#yonettigim-siteler`):** `index.html` üzerinde seçili notlar ile iletişim şeridi arasında yer alır (`managedSites`). Editörün **Kimlik & Portre** sekmesinden göster/gizle, başlık ve site kartları (`title`, `role`, `url`, `description`) yönetilebilir; varsayılan olarak `https://karapurcekmahallesi.org.tr` kaydını içerir (`sanitizeExternalUrl`, `target="_blank" rel="noopener noreferrer"`, Schema.org `ItemList` Microdata).
2. **Sıfır-JS Statik Politika Notları (`notlar.html` & `<not-slug>.html`):**
   - `notlar.html` yalın başlıkla (`Politika ve Düşünce Notları`, alt açıklama paragrafı kaldırılmış) açılır; tek kelimelik konu etiketleri saf HTML5 `<input type="radio">` + CSS3 `:has()` ve dinamik CSS sayacı (`counter-reset: sby-note-count`) ile sıfır JavaScript kullanarak filtrelenir.
   - Her aktif (`suspended !== true`) not bağımsız `<not-slug>.html` okuma odasına (`62ch–68ch` okuma ölçüsü, `<time datetime="YYYY-MM-DD">`, okuma süresi, yıldızlı kalın metin `**...**`/`*...*`, ortam-bağımsız iç/dış bağlantılar, isteğe bağlı `#görsel-ismi#` figürler ve kaynakça) derlenir.
3. **Hava Kilitli Tema Ayrımı:**
   - **Ziyaretçi Sitesi (`son-hal/`):** Yalnızca tek aydınlık **Açık-Matbaa (Editorial Paper)** teması (`<meta name="color-scheme" content="light">`, Dark Reader engelleyici `only light`/`forced-color-adjust: none` YASAK, harici font/CDN YASAK).
   - **Editör Stüdyosu (`Editör.html`, `css/*`, `js/*`):** Yalnızca editör katmanında yaşayan izole karanlık tema (`color-scheme: dark`).

---

## 2. Kırmızı Çizgiler ve Fail-Closed Güvenlik Kuralları

| Alan | Kural |
|---|---|
| **%100 Zero-JS Statik Çıktı** | `son-hal/` ve `.zip` çıktısında `.js`, `<script>` (JSON-LD dâhil), `<object>`/`<embed>`/`<applet>`/`<foreignObject>`, inline `on*`, `srcdoc`, kötücül `<meta http-equiv="refresh">` ve `javascript:`/`vbscript:`/çalıştırılabilir `data:` URI **KESİNLİKLE YASAK** (tek SSoT denetçi: `sync_security.py`). |
| **Sır İzolasyonu** | API anahtarı, PAT, Zone ID, `DEPLOY_TOKEN` veya SSH özel anahtarı asla `SBS.state`, `localStorage`, `sessionStorage`, `IndexedDB`, `kayıtlar/*.json`, `son-hal/`, `.zip` veya takip edilen `otomasyon-ayarlari.json` (`sensitive` daima `""`) içine yazılamaz. Gerçek sırlar yalnızca `.gitignore` + `0600` korumalı `otomasyon-ayarlari.yerel.json` (`POST /api/automation-config/inject`) veya ortam değişkeninde kalır; tüm API/log çıktıları `***` ile maskelenir. |
| **5 SSoT Sürüm Çapası** | `Editör.html`, `js/core/namespace.js` (`EDITOR_VERSION`), `js/core/defaults.js` (`__editorMeta.version`), `contract.md` ve `README.md` daima aynı semantik sürümü taşır (`python3 publish_pipeline.py --verify-versions`). |
| **5 Profilli FSM Disiplini** | `[ORCHESTRATE] ──► [ARCHITECT] ──► [CODE] ──► [DEBUG (Canlı Tarayıcı Zorunlu)] ──► [PRESENTER]`. `DEBUG` kapısı geçmeden `PRESENTER` kilitlidir. |

---

## 3. Dizin Yapısı ve `Editör.html` Kesin Yükleme Sırası

### 3.1. Proje Dizin Haritası

```text
salihberatyercel.info.tr/
├── Editör.html                  # Karanlık stüdyo kabuğu (logosuz yalın başlık, editör faviconlu), 6 sekme, önizleme çubuğu, modallar, 34 defer betik
├── contract.md                  # Bağlayıcı mimari sözleşme (SSoT)
├── DEGISIKLIKLER.md             # Aktif değişiklik yorum günlüğü (`SBY-ENTRY-START`/`END`, 100 KB rotasyon)
├── Arşiv/Değişiklikler/.gitkeep # 100 KB aşımında oluşan kronolojik arşiv dizini
├── LICENSE                      # GNU GPL v3.0
├── README.md / SECURITY.md / CONTRIBUTING.md
├── .gitattributes / .gitignore / .env.example
├── .githooks/                   # Taşınabilir Git kancaları (`pre-commit`, `commit-msg`, `pre-push`, `0755`)
├── .github/                     # `pull_request_template.md`, `workflows/{ci,release}.yml`
├── otomasyon-ayarlari.json      # Kamusal otomasyon katmanı (`sby-automation-config/v1`; `sensitive` daima `""`)
├── baslat.py                    # Yerel HTTP sunucusu (127.0.0.1:8767, 8767..8787 taraması, tüm /api/* ve /son-hal/)
├── automation_config.py         # Fail-closed yapılandırma birleştirici, 11 alanlı 0600 enjeksiyon, `***` maskeleme
├── publish_pipeline.py          # Tek tık tam otomatik yayın hattı (SSE, preflight, rollback, `--verify-versions`, `--dry-run`)
├── github_sync.py               # Değişiklik günlüğü entegreli ve sızıntısız Git senkron motoru
├── github_repo_bridge.py        # SHA-1 .git algılama, host-kapsamlı kimlik ortamı, tarihçe uzlaştırma, `sync_github_repo_metadata` (`PATCH /repos/{owner}/{repo}`)
├── sync_security.py             # Sır taraması, `.gitignore` motoru, Zero-JS `validate_son_hal_bundle` SSoT denetçisi
├── changelog_manager.py         # `DEGISIKLIKLER.md` yazıcı, 100 KB rotasyon, checkpoint ve release-notes üreticisi
├── cloudflare_purge.py          # Cloudflare API v4 Purge Everything modülü ve CLI
├── yayinla.sh                   # CLI rsync + Cloudflare + GitHub yayın betiği
├── deploy/debian13/             # 512 MB RAM Debian 13 Nginx + cloudflared + systemd şablonları
├── assets/                      # Resmî YENİ Parti logosu (`yeni-parti-logo.png`) ve nötr editoryal favicon ikili ailesi
├── css/                         # Yalnız editör karanlık tema stilleri (6 dosya)
├── js/                          # Yalnız editör JS modülleri (`window.SalihBeratStudio` / `SBS`, 34 klasik defer betik)
├── son-hal/                     # %100 Zero-JS statik site çıktısı (`index.html`, `notlar.html`, `<not-slug>.html`, `404.html`, `assets/*`, `sitemap.xml`, `robots.txt`)
└── tests/                       # Saf Python stdlib `unittest` doğrulama paketi
```

### 3.2. `Editör.html` Kesin `<script defer>` Yükleme Sırası (34 Modül)

1. **Çekirdek & Varlık (5):** `core/namespace.js` → `core/utils.js` → `assets/brand-media.js` → `core/defaults.js` → `core/state.js`
2. **Zero-JS Derleyici (8):** `generator/slug-resolver.js` → `generator/page-ref-resolver.js` → `generator/inline-image-resolver.js` → `generator/seo-builder.js` → `generator/sitemap-builder.js` → `generator/live-site-shell.js` → `generator/live-site-pages.js` → `generator/compiler.js`
3. **Kalıcılık, Dışa Aktarım & Güvenli Enjeksiyon (9):** `storage/indexeddb.js` → `storage/autosave.js` → `storage/saves-manager.js` → `storage/zip-builder.js` → `storage/portable.js` → `storage/son-hal-export.js` → `storage/deploy.js` → `storage/secrets-injector.js` → `storage/public-config-editor.js`
4. **Kılavuzlar (3):** `guides/publish-guide-content.js` → `guides/publish-guide-ui.js` → `guides/secrets-guide-content.js`
5. **Sekmeler & Başlatma (9):** `tabs/collection-controls.js` → `tabs/page-ref-picker.js` → `tabs/tab-profile.js` → `tabs/tab-notes.js` → `tabs/tab-appearance.js` → `tabs/tab-archive.js` → `tabs/tab-publish.js` → `tabs/tab-secrets.js` → `tabs/tab-router.js` → `app.js`

---

## 4. `SBS.state` Kök Veri Şeması, Sekme Eşlemesi ve Microdata

```json
{
  "site": { "domain": "salihberatyercel.info.tr", "title": "Salih Berat YERCEL", "footerNote": "Özgür akıl, hukuk devleti ve fırsat eşitliği ekseninde bağımsız politika ve düşünce notları." },
  "profile": { "fullName": "Salih Berat YERCEL", "roleTitle": "...", "manifestoParagraphs": [] },
  "partyMembership": { "enabled": true, "heading": "YENİ Parti'ye üyeyim. Sende üye ol!", "description": "", "ctaLabel": "Üye Ol", "ctaUrl": "https://uyelik.yeni-parti.org.tr", "logoSrc": "", "logoAlt": "YENİ Parti logosu", "logoWidth": 420, "logoHeight": 245 },
  "portraitPhoto": { "src": "", "alt": "Salih Berat YERCEL portre fotoğrafı", "caption": "Salih Berat YERCEL", "width": 480, "height": 600 },
  "principles": [{ "id": "prin-...", "title": "...", "description": "..." }],
  "notes": [{ "id": "note-...", "slug": "...", "title": "...", "category": "Politika", "publishedDate": "YYYY-MM-DD", "updatedDate": "YYYY-MM-DD", "summary": "...", "body": "...", "featured": true, "suspended": false, "sources": [], "inlineImages": [] }],
  "managedSites": { "enabled": true, "heading": "Yönettiğim Web Siteleri", "items": [{ "id": "site-karapurcek", "title": "karapurcekmahallesi.org.tr", "url": "https://karapurcekmahallesi.org.tr", "role": "Kurucu & Yönetici", "description": "..." }] },
  "contact": { "enabled": true, "heading": "İletişim ve Bağlantılar", "email": "iletisim@salihberatyercel.info.tr", "links": [] },
  "appearance": { "accentPalette": "republic-navy", "fontScale": "normal", "portraitStyle": "editorial-frame" },
  "deployConfig": { "url": "http://127.0.0.1:8765/deploy", "token": "" },
  "__editorMeta": { "version": "V1.2.7", "revision": 1, "savedAt": 0, "activeTab": "tab-profile", "currentPreviewPage": "ana-sayfa", "currentPreviewAnchor": "", "viewport": "desktop" }
}
```

- **6 Editör Sekmesi (`TAB_PAGE_MAP`):**
  - `tab-profile` (`Kimlik & Portre`) → `ana-sayfa` (`index.html`)
  - `tab-notes` (`Notlar`) → `notlar` (`notlar.html` / `note:<slug>`)
  - `tab-appearance` (`Görünüm`) → `null`
  - `tab-archive` (`Yedek & Arşiv`) → `null`
  - `tab-publish` (`Çıktı & Yayın`) → `null`
  - `tab-secrets` (`Hassas Bilgiler`) → `null` (sekmeden çıkarken `scrubSensitiveFormMemory(false)`)
- **HTML5 Microdata Haritası (Sıfır `<script>`):**
  - `index.html`: `ProfilePage` + `WebSite` + `Person` + `ImageObject` (tekil portre) + `ItemList`
  - `notlar.html`: `CollectionPage` + `BreadcrumbList` + `ItemList`
  - `<not-slug>.html`: `WebPage` + `BlogPosting` + `Person` + `BreadcrumbList` + `ImageObject`
  - `404.html`: `WebPage` (`noindex, follow`, `sitemap.xml` dışı)

---

## 5. Yerel Sunucu (`baslat.py`) API Sözleşmesi

- Varsayılan port: **`8767`** (`127.0.0.1`, `8767..8787` taraması).
- Statik izin beyaz listesi: yalnızca `Editör.html`, `css/*.css`, `js/**/*.js`, `assets/*` ve `/son-hal/*`.
- API uç noktaları (loopback `Host` + aynı-köken `Origin`/`Referer`/`Sec-Fetch-Site` + `***` maskeleme):
  - `GET/POST /api/preview/site.css`
  - `GET/POST /api/saves`, `GET/DELETE /api/saves/<file>.json`
  - `GET/POST /api/export-son-hal`, `POST /api/son-hal/stage`
  - `GET /api/automation-config/status`, `POST /api/automation-config/{init,sync,public,inject}`
  - `GET /api/publish/status`, `POST /api/publish`, `POST /api/publish/stream` (SSE)
  - `GET /api/cloudflare/status`, `POST /api/cloudflare/purge`
  - `GET /api/github-sync/status`, `POST /api/github-sync/{run,repo-protection}`
