#!/usr/bin/env bash
# Zero-JS Statik Site — Son Hal Test -> rsync + Cloudflare Purge + Sızıntısız GitHub Senkron Betiği (V1.0.0)
# Kullanım:
#   ./yayinla.sh                                    (.env veya ortam değişkenlerindeki hedefi kullanır)
#   ./yayinla.sh --env-file .env.ornek-alan      (çoklu alan adı için özel env dosyası yükler)
#   ./yayinla.sh -n                                 (rsync deneme modu; sunucuyu değiştirmez, purge/sync yapmaz)
#   ./yayinla.sh --no-github-sync                   (bu çalıştırmada GitHub senkronizasyonunu atlar)
#   ./yayinla.sh user@host:/var/www/<alan>/html

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$SCRIPT_DIR"

ENV_FILE="$SCRIPT_DIR/.env"
DRY_RUN=0
NO_GITHUB_SYNC=0
FORCE_GITHUB_SYNC=0
NO_TAG=0
CUSTOM_TARGET=""

while [[ $# -gt 0 ]]; do
  case "$1" in
    --env-file)
      [[ $# -ge 2 ]] || { echo "HATA: --env-file için dosya yolu belirtin." >&2; exit 1; }
      ENV_FILE="$2"
      shift 2
      ;;
    --env-file=*)
      ENV_FILE="${1#*=}"
      shift
      ;;
    -n|--dry-run)
      DRY_RUN=1
      shift
      ;;
    --no-github-sync)
      NO_GITHUB_SYNC=1
      shift
      ;;
    --sync-github)
      FORCE_GITHUB_SYNC=1
      shift
      ;;
    --no-tag)
      NO_TAG=1
      shift
      ;;
    -h|--help)
      echo "Kullanım: ./yayinla.sh [--env-file .env.alan] [-n|--dry-run] [--no-github-sync|--sync-github] [--no-tag] [kullanici@sunucu:/var/www/<alan>/html]"
      exit 0
      ;;
    *)
      CUSTOM_TARGET="$1"
      shift
      ;;
  esac
done

# 1. Yerel .env (veya --env-file) yapilandirmasini (varsa) guvenli bicimde yukle
if [[ -f "$ENV_FILE" && ! -L "$ENV_FILE" ]]; then
  while IFS= read -r raw_line || [[ -n "$raw_line" ]]; do
    line="${raw_line#"${raw_line%%[![:space:]]*}"}"
    [[ -z "$line" || "${line:0:1}" == "#" ]] && continue
    [[ "$line" == export\ * ]] && line="${line#export }"
    [[ "$line" != *=* ]] && continue
    key="${line%%=*}"
    val="${line#*=}"
    key="${key%"${key##*[![:space:]]}"}"
    [[ "$key" =~ ^[A-Za-z_][A-Za-z0-9_]*$ ]] || continue
    # Süreç ortam değişkenleri zaten tanımlıysa .env ile ezme
    [[ -n "${!key:-}" ]] && continue
    val="${val#"${val%%[![:space:]]*}"}"
    val="${val%"${val##*[![:space:]]}"}"
    if [[ ${#val} -ge 2 && ( ( "${val:0:1}" == '"' && "${val: -1}" == '"' ) || ( "${val:0:1}" == "'" && "${val: -1}" == "'" ) ) ]]; then
      val="${val:1:${#val}-2}"
    fi
    export "$key=$val"
  done < "$ENV_FILE"
fi

PY_ENV_ARGS=()
if [[ "$ENV_FILE" != "$SCRIPT_DIR/.env" && -f "$ENV_FILE" ]]; then
  PY_ENV_ARGS=(--env-file "$ENV_FILE")
fi

# 1b. Merkezi otomasyon yapılandırması (`otomasyon-ayarlari.json` + `otomasyon-ayarlari.yerel.json`)
# Fail-closed güvenlik kapısı doğrulaması ve eksik dağıtım parametrelerinin güvenli yüklenmesi
if [[ -f "$SCRIPT_DIR/automation_config.py" ]]; then
  set +e
  python3 "$SCRIPT_DIR/automation_config.py" --validate "${PY_ENV_ARGS[@]}" >/dev/null
  AC_EXIT=$?
  set -e
  if [[ "$AC_EXIT" -eq 4 ]]; then
    echo "HATA: Otomasyon yapılandırma sızıntı güvenlik kapısı yayını durdurdu (çıkış kodu: 4)." >&2
    python3 "$SCRIPT_DIR/automation_config.py" --validate "${PY_ENV_ARGS[@]}" >/dev/null || true
    exit 4
  fi

  for cfg_key in SITE_DOMAIN DEPLOY_SSH_USER DEPLOY_SSH_HOST DEPLOY_SSH_PORT DEPLOY_SSH_KEY_PATH DEPLOY_SSH_KNOWN_HOSTS DEPLOY_WEB_ROOT GITHUB_SYNC_ENABLED GITHUB_SYNC_REMOTE_TRIGGER GITHUB_SYNC_SERVICE; do
    if [[ -z "${!cfg_key:-}" ]]; then
      cfg_val="$(python3 "$SCRIPT_DIR/automation_config.py" --get-deploy-param "$cfg_key" "${PY_ENV_ARGS[@]}" 2>/dev/null || true)"
      if [[ -n "$cfg_val" ]]; then
        export "$cfg_key=$cfg_val"
      fi
    fi
  done
fi

TARGET_DOMAIN="${SITE_DOMAIN:-${GITHUB_SYNC_SITE_DOMAIN:-salihberatyercel.info.tr}}"
SYNC_UNIT="${GITHUB_SYNC_SERVICE:-site-github-sync@${TARGET_DOMAIN}.service}"

# 2. son-hal/ cikti ve Zero-JS dogrulamasi
if [[ ! -f "$SCRIPT_DIR/son-hal/index.html" ]]; then
  echo "HATA: son-hal/index.html bulunamadı. Önce editörde 'Son Hal Test' düğmesine basın." >&2
  exit 1
fi

JS_FILES_COUNT="$(find "$SCRIPT_DIR/son-hal" -type f -name '*.js' | wc -l | tr -d ' ')"
if [[ "$JS_FILES_COUNT" != "0" ]]; then
  echo "HATA: son-hal/ içinde .js dosyası tespit edildi (Zero-JS ihlali)." >&2
  exit 1
fi

# [TESPİT EDİLEN SÜRÜM: V9.9.0] -> [DÜZELTİLEN SÜRÜM: V9.9.1]
# [HATA NEDENİ] Zero-JS kontrolü yalnızca `<script` metnine bakıyor; `WEB_ROOT`/`SSH_PORT` kabuk karakterlerine karşı doğrulanmıyor, `~/` SSH anahtar yolu genişletilmiyor, `rsync` `--protect-args` kullanmıyor ve uzak `ssh` çağrısı port/anahtar parametrelerini atlıyordu.
# [ÇÖZÜM VE ÖNLEM] `sync_security.audit_zero_js_content` denetimi, sıkı `WEB_ROOT`/`SSH_PORT` doğrulaması, `~/` genişletmesi, `rsync --protect-args` ve güvenli uzak `ssh` parametreleri eklendi.
python3 - "$SCRIPT_DIR" <<'PY'
import os, sys
root = sys.argv[1]
sys.path.insert(0, root)
from sync_security import audit_zero_js_content
son_hal = os.path.join(root, 'son-hal')
for dp, _, fns in os.walk(son_hal):
    for fn in fns:
        if fn.lower().endswith(('.html', '.svg')):
            fp = os.path.join(dp, fn)
            with open(fp, 'r', encoding='utf-8', errors='replace') as f:
                hits = audit_zero_js_content(f.read())
            if hits:
                rel = os.path.relpath(fp, son_hal)
                print(f"HATA: son-hal/{rel} içinde Zero-JS ihlali tespit edildi: {', '.join(hits)}", file=sys.stderr)
                sys.exit(1)
PY

# 3. rsync hedefini belirle
RSYNC_TARGET="$CUSTOM_TARGET"
if [[ -z "$RSYNC_TARGET" ]]; then
  SSH_USER="${DEPLOY_SSH_USER:-yayinci}"
  SSH_HOST="${DEPLOY_SSH_HOST:-}"
  WEB_ROOT="${DEPLOY_WEB_ROOT:-/var/www/${TARGET_DOMAIN}/html}"
  if [[ -z "$SSH_HOST" ]]; then
    echo "HATA: Hedef sunucu belirtilmedi. otomasyon-ayarlari.yerel.json (sensitive.serverDeploy.sshHost) veya .env (DEPLOY_SSH_HOST) tanımlayın ya da argüman verin:" >&2
    echo "  ./yayinla.sh yayinci@SUNUCU_IP:/var/www/${TARGET_DOMAIN}/html" >&2
    exit 1
  fi
  if [[ ! "$SSH_USER" =~ ^[A-Za-z0-9._-]+$ ]]; then
    echo "HATA: Geçersiz DEPLOY_SSH_USER değeri." >&2
    exit 1
  fi
  if [[ ! "$SSH_HOST" =~ ^[A-Za-z0-9.\-:\[\]]+$ || "$SSH_HOST" == -* ]]; then
    echo "HATA: Geçersiz DEPLOY_SSH_HOST değeri." >&2
    exit 1
  fi
  if [[ ! "$WEB_ROOT" =~ ^/[A-Za-z0-9._/-]+$ || "$WEB_ROOT" == *..* || "$WEB_ROOT" == "/" || "$WEB_ROOT" == "/var/www" || "$WEB_ROOT" == "/etc" ]]; then
    echo "HATA: Geçersiz veya güvensiz DEPLOY_WEB_ROOT değeri ($WEB_ROOT)." >&2
    exit 1
  fi
  RSYNC_TARGET="${SSH_USER}@${SSH_HOST}:${WEB_ROOT}"
fi
RSYNC_TARGET="${RSYNC_TARGET%/}/"

SSH_PORT="${DEPLOY_SSH_PORT:-22}"
if [[ ! "$SSH_PORT" =~ ^[0-9]+$ ]] || (( SSH_PORT < 1 || SSH_PORT > 65535 )); then
  echo "HATA: Geçersiz DEPLOY_SSH_PORT değeri (1..65535 arası sayı olmalıdır)." >&2
  exit 1
fi
SSH_KEY_RESOLVED="${DEPLOY_SSH_KEY_PATH:-}"
if [[ "$SSH_KEY_RESOLVED" == "~/"* ]]; then
  SSH_KEY_RESOLVED="${HOME}/${SSH_KEY_RESOLVED#\~/}"
fi
SSH_KNOWN_RESOLVED="${DEPLOY_SSH_KNOWN_HOSTS:-}"
if [[ "$SSH_KNOWN_RESOLVED" == "~/"* ]]; then
  SSH_KNOWN_RESOLVED="${HOME}/${SSH_KNOWN_RESOLVED#\~/}"
fi

SSH_ARGS=(-p "$SSH_PORT" -o BatchMode=yes -o ConnectTimeout=15 -o ServerAliveInterval=15 -o ServerAliveCountMax=3)
SSH_CMD="ssh -p ${SSH_PORT} -o BatchMode=yes -o ConnectTimeout=15 -o ServerAliveInterval=15 -o ServerAliveCountMax=3"
if [[ -n "$SSH_KEY_RESOLVED" ]]; then
  SSH_ARGS+=(-i "$SSH_KEY_RESOLVED" -o IdentitiesOnly=yes)
  SSH_CMD="${SSH_CMD} -i $(printf '%q' "$SSH_KEY_RESOLVED") -o IdentitiesOnly=yes"
fi
if [[ -n "$SSH_KNOWN_RESOLVED" && -f "$SSH_KNOWN_RESOLVED" && ! -L "$SSH_KNOWN_RESOLVED" ]]; then
  SSH_ARGS+=(-o StrictHostKeyChecking=yes -o "UserKnownHostsFile=${SSH_KNOWN_RESOLVED}")
  SSH_CMD="${SSH_CMD} -o StrictHostKeyChecking=yes -o UserKnownHostsFile=$(printf '%q' "$SSH_KNOWN_RESOLVED")"
else
  SSH_ARGS+=(-o StrictHostKeyChecking=accept-new)
  SSH_CMD="${SSH_CMD} -o StrictHostKeyChecking=accept-new"
fi

echo "==> [1/3] Zero-JS ve güvenlik kapısı doğrulandı. rsync aktarımı başlatılıyor: ./son-hal/ -> $RSYNC_TARGET"
if [[ "$DRY_RUN" -eq 1 ]]; then
  rsync -avzn --protect-args --delay-updates --delete --chmod=D755,F644 -e "$SSH_CMD" "$SCRIPT_DIR/son-hal/" "$RSYNC_TARGET"
  echo "==> Deneme modu (-n) tamamlandı; gerçek aktarım, Cloudflare Purge ve GitHub senkronu yapılmadı."
  exit 0
fi

rsync -avz --protect-args --delay-updates --delete --chmod=D755,F644 -e "$SSH_CMD" "$SCRIPT_DIR/son-hal/" "$RSYNC_TARGET"
echo "==> [1/3] rsync aktarımı tamamlandı."

# 4. Otomatik Cloudflare Purge Everything
FINAL_EXIT=0
echo "==> [2/3] Cloudflare otomatik önbellek temizleme (Purge Everything) çalıştırılıyor..."
set +e
python3 "$SCRIPT_DIR/cloudflare_purge.py" "${PY_ENV_ARGS[@]}"
PURGE_EXIT=$?
set -e

if [[ "$PURGE_EXIT" -eq 0 ]]; then
  echo "==> [2/3] Cloudflare önbellek temizliği başarıyla tamamlandı."
elif [[ "$PURGE_EXIT" -eq 3 ]]; then
  echo "UYARI: Dosyalar sunucuya aktarıldı ancak Cloudflare kimlik bilgileri (.env) tanımlı olmadığı için önbellek otomatik temizlenmedi." >&2
  echo "Yedek kontrol: Cloudflare panelinde Caching > Configuration > Purge Cache > Purge Everything yapabilir veya .env ayarlayabilirsiniz." >&2
else
  echo "HATA: Dosyalar sunucuya aktarıldı ancak Cloudflare Purge Everything başarısız oldu (çıkış kodu: $PURGE_EXIT)." >&2
  echo "Yedek kontrol: Cloudflare panelinde Caching > Configuration > Purge Cache > Purge Everything ile manuel temizleyin." >&2
  FINAL_EXIT="$PURGE_EXIT"
fi

# 5. Debian 13 (Rock Pi S D4) / Yerel Sızıntısız GitHub Otomatik Senkronizasyon
if [[ "$NO_GITHUB_SYNC" -eq 1 ]]; then
  echo "==> [3/3] --no-github-sync nedeniyle GitHub senkronizasyonu atlandı."
elif [[ "${GITHUB_SYNC_REMOTE_TRIGGER:-false}" == "true" && -n "${SSH_HOST:-}" ]]; then
  echo "==> [3/3] Debian 13 sunucudaki GitHub senkron servisi ($SYNC_UNIT) tetikleniyor..."
  set +e
  ssh "${SSH_ARGS[@]}" "${SSH_USER}@${SSH_HOST}" "sudo systemctl start $(printf '%q' "$SYNC_UNIT")"
  GH_EXIT=$?
  set -e
  if [[ "$GH_EXIT" -ne 0 ]]; then
    echo "UYARI: Canlı sunucu güncellendi ancak sunucu üzerindeki $SYNC_UNIT tetiklenemedi (çıkış kodu: $GH_EXIT)." >&2
  else
    echo "==> [3/3] Debian 13 -> GitHub senkron servisi tetiklendi."
  fi
elif [[ "${GITHUB_SYNC_ENABLED:-}" == "false" && "$FORCE_GITHUB_SYNC" -ne 1 ]]; then
  echo "==> [3/3] GitHub senkronizasyonu .env içinde GITHUB_SYNC_ENABLED=false olduğu için atlandı."
else
  echo "==> [3/3] Sürüm numaralı ve sızıntısız GitHub senkronizasyonu (publish_pipeline.py) çalıştırılıyor..."
  GH_EXTRA_ARGS=()
  if [[ "$NO_TAG" -eq 1 ]]; then
    GH_EXTRA_ARGS=(--no-tag)
  fi
  set +e
  python3 "$SCRIPT_DIR/publish_pipeline.py" --github-only "${PY_ENV_ARGS[@]}" "${GH_EXTRA_ARGS[@]}"
  GH_EXIT=$?
  set -e
  if [[ "$GH_EXIT" -eq 0 ]]; then
    echo "==> [3/3] GitHub senkronizasyonu başarıyla tamamlandı."
  elif [[ "$GH_EXIT" -eq 3 ]]; then
    echo "UYARI: GitHub senkronizasyonu yapılandırılmadığı için atlandı." >&2
  elif [[ "$GH_EXIT" -eq 4 ]]; then
    echo "HATA: GitHub sızıntı veya Zero-JS güvenlik kapısı gönderimi durdurdu (çıkış kodu: 4)." >&2
    exit 4
  elif [[ "$GH_EXIT" -eq 6 ]]; then
    echo "UYARI: Canlı sunucu güncellendi ancak GitHub kimlik doğrulaması eksik/geçersiz olduğu için push tamamlanamadı (SSH anahtarı veya .env içinde GITHUB_SYNC_TOKEN ayarlayın)." >&2
  elif [[ "$GH_EXIT" -eq 7 ]]; then
    echo "UYARI: Canlı sunucu güncellendi ancak uzak GitHub deposunda geçmiş çakışması tespit edildi; veri kaybını önlemek için zorla push yapılmadı." >&2
  else
    echo "UYARI: Canlı sunucu güncellendi ancak GitHub senkronizasyonu tamamlanamadı (çıkış kodu: $GH_EXIT)." >&2
  fi
fi

exit "$FINAL_EXIT"
