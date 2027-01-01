# `salihberatyercel.info.tr` — Sıfır-JS Kişisel Düşünce ve Politika Notları Platformu

**Salih Berat YERCEL**'in seküler ve demokrat sosyal liberal bakışla politika üretimi ve kamu düşüncesi notlarını yayınladığı; sıfır harici paket bağımlılıklı, fail-closed güvenlik kapılı ve **%100 Zero-JS (HTML5 + CSS3)** statik site üretici editörüdür.

- **Sürüm:** `V1.0.0`
- **Lisans:** GNU GPL v3.0 ([LICENSE](LICENSE))
- **Mimari Sözleşme (SSoT):** [contract.md](contract.md)

## Hızlı Başlangıç

```bash
# Yerel editör ve yayın sunucusunu başlat (varsayılan port: 8767)
python3 baslat.py --port 8767
```

Tarayıcıda `http://127.0.0.1:8767/Edit%C3%B6r.html` adresini açın. Ziyaretçi sitesinin yerel statik çıktısı `son-hal/` altında üretilir (`http://127.0.0.1:8767/son-hal/index.html`).

## Temel Özellikler

- **%100 Zero-JS Statik Site (`son-hal/`):** Sıfır `.js` dosyası, sıfır `<script>` (JSON-LD dâhil), sıfır `on*` özniteliği, sıfır harici font/CDN.
- **Açık-Matbaa Aydınlık Ziyaretçi Teması:** `color-scheme: light`, WCAG AA/AAA kontrast, sistem serif/sans tipografi ve baskı (`@media print`) uyumu.
- **Tekil Portre Fotoğrafı (`index.html`):** Editörden yüklenebilir içerik-hash'li portre veya yerel SVG yer tutucusu (`CLS = 0`).
- **Zero-JS CSS3 `:has()` Kategori Süzgeci (`notlar.html`):** Radyo filtreleri ve dinamik CSS sayacı ile sıfır JavaScript filtreleme, her aktif not için bağımsız `<not-slug>.html` okuma sayfası.
- **İzole Karanlık Editör Stüdyosu (6 Sekme):** `Kimlik & Portre`, `Notlar`, `Görünüm`, `Yedek & Arşiv`, `Çıktı & Yayın`, `Hassas Bilgiler`.
- **Fail-Closed Güvenlik ve Otomasyon:** `otomasyon-ayarlari.json` (`sensitive` daima `""`), `0600` + `.gitignore` korumalı `otomasyon-ayarlari.yerel.json`, SSE canlı yayın akışı ve taşınabilir `.githooks/`.

## Doğrulama ve Test Komutları

```bash
git config --local core.hooksPath .githooks
python3 -m unittest discover -s tests -v
python3 publish_pipeline.py --verify-versions
python3 automation_config.py --validate
python3 github_sync.py --audit-security
python3 publish_pipeline.py --dry-run
python3 changelog_manager.py verify
```
