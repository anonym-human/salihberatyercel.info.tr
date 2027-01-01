# Katkı Rehberi (`CONTRIBUTING.md`) — `salihberatyercel.info.tr`

Bu proje **GNU GPL v3.0** lisanslıdır ve sıfır harici paket bağımlılığı ilkesiyle geliştirilir.

## Geliştirme Kurulumu

```bash
git config --local core.hooksPath .githooks
python3 -m unittest discover -s tests -v
```

## Zorunlu Kurallar

1. **5 SSoT Sürüm Çapası:** Kod veya şema değişikliğinde `Editör.html`, `js/core/namespace.js`, `js/core/defaults.js`, `contract.md` ve `README.md` aynı semantik sürümü taşımalıdır (`python3 publish_pipeline.py --verify-versions`).
2. **Değişiklik Günlüğü:** Her anlamlı değişiklik `python3 changelog_manager.py add ...` ile `DEGISIKLIKLER.md` dosyasına kaydedilir.
3. **Sıfır-JS & Sızıntısızlık:** `python3 automation_config.py --validate`, `python3 github_sync.py --audit-security` ve `python3 -m unittest discover -s tests -v` komutlarının tamamı hatasız geçmelidir.
