# Güvenlik Politikası (`SECURITY.md`) — `salihberatyercel.info.tr`

## Güvenlik Mimarisi Özeti

1. **%100 Zero-JS Statik Çıktı:** `son-hal/` içinde `.js`, `<script>`, `<object>`, `<embed>`, `<applet>`, `<foreignObject>`, inline `on*`, `srcdoc` ve tehlikeli URI şemaları `sync_security.py` tarafından fail-closed engellenir.
2. **Sır İzolasyonu:** Tüm API belirteçleri, SSH özel anahtar yolları ve sunucu kimlik bilgileri yalnızca `.gitignore` + `chmod 600` korumalı `otomasyon-ayarlari.yerel.json` veya süreç ortam değişkenlerinde tutulur; takip edilen `otomasyon-ayarlari.json` içindeki `sensitive` bölümü daima `""` kalır.
3. **Maskeleme ve Kancalar:** `baslat.py` API yanıtları ve logları bilinen tüm sırları `***` ile maskeler. Taşınabilir `.githooks/` (`pre-commit`, `commit-msg`, `pre-push`) kancaları `git config --local core.hooksPath .githooks` ile etkinleştirilir.

## Güvenlik Açığı Bildirimi

Bir güvenlik açığı veya sızıntı riski fark ederseniz herkese açık issue açmak yerine doğrudan `iletisim@salihberatyercel.info.tr` adresine sorumlu bildirimde bulunun.
