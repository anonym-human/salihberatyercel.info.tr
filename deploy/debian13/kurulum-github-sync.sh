#!/usr/bin/env bash
# Debian 13 (Trixie) / Rock Pi S D4 — Çoklu Alan Adı GitHub Otomatik Senkronizasyon Kurulumu (V7.0.0)
# Kullanım:
#   sudo bash deploy/debian13/kurulum-github-sync.sh salihberatyercel.info.tr yayinci
#   sudo bash deploy/debian13/kurulum-github-sync.sh diger-mahalle.org.tr yayinci
set -euo pipefail

if [[ "${EUID:-$(id -u)}" -ne 0 ]]; then
  echo "HATA: Bu kurulum betiği root/sudo yetkisiyle çalıştırılmalıdır." >&2
  exit 1
fi

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/../.." && pwd)"
DOMAIN="${1:-salihberatyercel.info.tr}"
SYNC_USER="${2:-yayinci}"
SYNC_GROUP="www-data"
SITE_TITLE="${3:-$DOMAIN}"

if [[ ! "$DOMAIN" =~ ^[a-z0-9.-]+$ || "$DOMAIN" == *..* ]]; then
  echo "HATA: Geçersiz alan adı '$DOMAIN' (yalnızca küçük harf, rakam, nokta ve tire kabul edilir)." >&2
  exit 1
fi

if [[ ! "$SYNC_USER" =~ ^[a-z_][a-z0-9_-]*\$?$ ]] || ! id "$SYNC_USER" >/dev/null 2>&1; then
  echo "HATA: '$SYNC_USER' sistem kullanıcısı geçersiz veya bulunamadı." >&2
  exit 1
fi

for cmd in git python3 ssh-keygen ssh-keyscan systemctl; do
  if ! command -v "$cmd" >/dev/null 2>&1; then
    echo "HATA: Gerekli araç eksik: $cmd (apt install -y git python3 openssh-client)" >&2
    exit 1
  fi
done

ETC_DIR="/etc/static-sites/$DOMAIN"
LIB_DIR="/var/lib/static-sites-sync/$DOMAIN"
LOG_DIR="/var/log/static-sites/$DOMAIN"
ENV_PATH="$ETC_DIR/github-sync.env"
KEY_PATH="$ETC_DIR/github_deploy_ed25519"
KNOWN_HOSTS_PATH="$ETC_DIR/github_known_hosts"

echo "==> [1/5] '$DOMAIN' için izole dizinler oluşturuluyor..."
install -d -m 0755 /opt/static-site-sync
install -d -m 0750 -o root -g "$SYNC_GROUP" /etc/static-sites "$ETC_DIR"
install -d -m 0750 -o "$SYNC_USER" -g "$SYNC_GROUP" /var/lib/static-sites-sync "$LIB_DIR"
install -d -m 0750 -o "$SYNC_USER" -g "$SYNC_GROUP" /var/log/static-sites "$LOG_DIR"

# [TESPİT EDİLEN SÜRÜM: V9.9.0] -> [DÜZELTİLEN SÜRÜM: V9.9.1]
# [HATA NEDENİ] Kurulum betiği `github_sync.py` tarafından içe aktarılan `automation_config.py` modülünü `/opt/static-site-sync/` içine kopyalamıyordu ve `sed` komutu `SITE_TITLE` içinde `|`/`&`/`\` karakterleri varsa bozuluyordu.
# [ÇÖZÜM VE ÖNLEM] `automation_config.py` kopyalama listesine eklendi ve şablon doldurma Python ile karakter-güvenli biçimde yapıldı.
echo "==> [2/5] github_sync.py, automation_config.py, github_repo_bridge.py, changelog_manager.py ve sync_security.py yükleniyor..."
install -m 0755 "$REPO_ROOT/github_sync.py" /opt/static-site-sync/github_sync.py
install -m 0755 "$REPO_ROOT/automation_config.py" /opt/static-site-sync/automation_config.py
install -m 0755 "$REPO_ROOT/github_repo_bridge.py" /opt/static-site-sync/github_repo_bridge.py
install -m 0755 "$REPO_ROOT/changelog_manager.py" /opt/static-site-sync/changelog_manager.py
install -m 0755 "$REPO_ROOT/sync_security.py" /opt/static-site-sync/sync_security.py

echo "==> [3/5] 0600 izinli SSH Deploy Key ve known_hosts hazırlanıyor..."
if [[ ! -f "$KEY_PATH" ]]; then
  ssh-keygen -t ed25519 -N "" -C "${DOMAIN}-debian13-deploy" -f "$KEY_PATH"
fi
chown "$SYNC_USER:$SYNC_GROUP" "$KEY_PATH" "${KEY_PATH}.pub"
chmod 0600 "$KEY_PATH"
chmod 0644 "${KEY_PATH}.pub"

# [TESPİT EDİLEN SÜRÜM: V9.12.0] -> [DÜZELTİLEN SÜRÜM: V9.13.0]
# [HATA NEDENİ] `ssh-keyscan ... || true` parmak izi doğrulaması olmadan çalışıp hata durumunda boş known_hosts bırakabiliyordu; ayrıca paylaşılan `site-github-sync@.service` dosyası `sed -i` ile değiştirilince çoklu alan adlarında önceki alan adının kullanıcısı eziliyordu.
# [ÇÖZÜM VE ÖNLEM] GitHub'ın resmi SHA256 SSH sunucu anahtarı parmak izleri (ed25519/ecdsa/rsa) fail-closed doğrulandı ve alan adına özel systemd drop-in (`site-github-sync@${DOMAIN}.service.d/override.conf`) kullanıldı.
TMP_KH="$(mktemp)"
VERIFIED_KH="$(mktemp)"
cleanup_tmp_kh() {
  rm -f "$TMP_KH" "$VERIFIED_KH"
}
trap cleanup_tmp_kh EXIT

if ! ssh-keyscan -T 15 -t ed25519,ecdsa,rsa github.com > "$TMP_KH" 2>/dev/null || [[ ! -s "$TMP_KH" ]]; then
  echo "HATA: github.com SSH sunucu anahtarları alınamadı; fail-closed olarak kurulum durduruldu." >&2
  exit 1
fi

GITHUB_OFFICIAL_FINGERPRINTS=(
  "SHA256:+DiY3wvvV6TuJJhbpZisF/zLDA0zPMSvHdkr4UvCOqU"
  "SHA256:p2QAMXNIC1TJYWeIOttrVc98/R1BUFWu3/LiyKgUfQM"
  "SHA256:uNiVztksCsDhcc0u9e8BujQXVUpKZIDTMczCvj3tD2s"
)

VERIFIED_COUNT=0
while IFS= read -r key_line; do
  [[ -z "$key_line" || "$key_line" == \#* ]] && continue
  fp_out="$(printf '%s\n' "$key_line" | ssh-keygen -lf - -E sha256 2>/dev/null || true)"
  fp=""
  read -r _ fp _ <<< "$fp_out"
  matched=0
  for expected_fp in "${GITHUB_OFFICIAL_FINGERPRINTS[@]}"; do
    if [[ "$fp" == "$expected_fp" ]]; then
      matched=1
      break
    fi
  done
  if [[ "$matched" -ne 1 ]]; then
    echo "HATA: github.com için doğrulanmayan SSH sunucu parmak izi tespit edildi ($fp); MITM riski nedeniyle kurulum durduruldu." >&2
    exit 1
  fi
  printf '%s\n' "$key_line" >> "$VERIFIED_KH"
  VERIFIED_COUNT=$((VERIFIED_COUNT + 1))
done < "$TMP_KH"

if [[ "$VERIFIED_COUNT" -lt 1 ]]; then
  echo "HATA: github.com için hiçbir resmi SSH sunucu anahtarı doğrulanamadı; kurulum durduruldu." >&2
  exit 1
fi

install -m 0644 -o "$SYNC_USER" -g "$SYNC_GROUP" "$VERIFIED_KH" "$KNOWN_HOSTS_PATH"
echo "    github.com resmi SSH parmak izi doğrulandı ($VERIFIED_COUNT anahtar -> $KNOWN_HOSTS_PATH)."

echo "==> [4/5] Ortam şablonu ($ENV_PATH) hazırlanıyor..."
if [[ ! -f "$ENV_PATH" ]]; then
  python3 - "$SCRIPT_DIR/github-sync.env.example" "$ENV_PATH" "$DOMAIN" "$SITE_TITLE" <<'PY'
import sys
src, dst, dom, title = sys.argv[1:5]
with open(src, 'r', encoding='utf-8') as f:
    txt = f.read()
txt = txt.replace('__DOMAIN__', dom).replace('__SITE_TITLE__', title)
with open(dst, 'w', encoding='utf-8') as f:
    f.write(txt)
PY
fi
chown "$SYNC_USER:$SYNC_GROUP" "$ENV_PATH"
chmod 0600 "$ENV_PATH"

echo "==> [5/5] Şablonlu systemd birimleri ve alan adına özel drop-in (site-github-sync@${DOMAIN}.service.d/override.conf) etkinleştiriliyor..."
install -m 0644 "$SCRIPT_DIR/site-github-sync@.service" /etc/systemd/system/site-github-sync@.service
install -m 0644 "$SCRIPT_DIR/site-github-sync@.path" /etc/systemd/system/site-github-sync@.path
DROPIN_DIR="/etc/systemd/system/site-github-sync@${DOMAIN}.service.d"
install -d -m 0755 "$DROPIN_DIR"
cat > "$DROPIN_DIR/override.conf" <<EOF
[Service]
User=${SYNC_USER}
EOF
chmod 0644 "$DROPIN_DIR/override.conf"
systemctl daemon-reload
systemctl enable --now "site-github-sync@${DOMAIN}.path"

echo ""
echo "Kurulum tamamlandı ($DOMAIN)! Tek seferlik kalan adımlar:"
echo "1) Aşağıdaki açık anahtarı GitHub deponuzda Settings -> Deploy keys -> Add deploy key (Allow write access) ile ekleyin:"
cat "${KEY_PATH}.pub"
echo ""
echo "2) $ENV_PATH dosyasını düzenleyip GITHUB_SYNC_ENABLED=true ve GITHUB_SYNC_REMOTE_URL=git@github.com:<kullanici>/<depo>.git yazın."
echo "   ÖNEMLİ (Tek Yazıcı Kuralı): Yerel editör ana deponun 'main' dalını yönetir. Bu sunucu izleyicisi"
echo "   varsayılan olarak ayrı 'static-site' dalına (GITHUB_SYNC_BRANCH=static-site) ayarlıdır; çakışmayı önlemek için"
echo "   yerel editörle aynı depo + 'main' dalını birlikte kullanmayın."
echo "3) Test edin: sudo -u $SYNC_USER python3 /opt/static-site-sync/github_sync.py --env-file $ENV_PATH --status"
