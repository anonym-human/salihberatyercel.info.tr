#!/usr/bin/env python3
"""salihberatyercel.info.tr — Cloudflare Otomatik Purge Everything Modülü (V1.0.0).

Yalnızca Python standart kütüphanesini kullanır (harici paket bağımlılığı yoktur).
Kimlik bilgilerini süreç ortam değişkenlerinden veya proje kökündeki `.gitignore`
kapsamındaki `.env` / `.env.cloudflare` dosyasından okur; Cloudflare API v4
üzerinden `POST /zones/{zone_id}/purge_cache` (`{"purge_everything": true}`)
çağrısını gerçekleştirir.

Önemli güvenlik sınırları:
- Gerçek API Token veya Zone ID değeri hiçbir zaman kaynak koda, statik çıktıya,
  hata mesajlarına veya HTTP API yanıtlarına yazılmaz.
- Kimlik bilgileri eksikse yerel yayın/aktarım akışını kilitlemez; `skipped`
  durumu ile şeffaf biçimde bildirir.
"""

import argparse
from datetime import datetime, timezone
import json
import os
import re
import sys
from urllib.error import HTTPError, URLError
from urllib.parse import urlparse
from urllib.request import Request, urlopen

from automation_config import (
    LOCAL_CONFIG_FILENAME,
    build_flat_env_overlay,
    redact_secrets,
)
from sync_security import is_placeholder_value


ROOT_DIR = os.path.dirname(os.path.abspath(__file__))
DEFAULT_ENV_FILES = ('.env', '.env.cloudflare')
DEFAULT_CF_API_BASE = 'https://api.cloudflare.com/client/v4'
ZONE_ID_RE = re.compile(r'^[A-Za-z0-9]{16,64}$')
ENV_KEY_RE = re.compile(r'^[A-Za-z_][A-Za-z0-9_]*$')
FALSE_STRINGS = {'0', 'false', 'no', 'hayir', 'hayır', 'off', 'kapali', 'kapalı'}


def _strip_control_chars(value):
    """HTTP başlık enjeksiyonunu önlemek için kontrol karakterlerini temizler."""
    return re.sub(r'[\r\n\x00-\x1f\x7f]+', '', str(value or '')).strip()


def _parse_bool_flag(raw_value, default=True):
    if raw_value is None:
        return default
    cleaned = _strip_control_chars(raw_value).lower()
    if not cleaned:
        return default
    return cleaned not in FALSE_STRINGS


def _is_valid_api_base(raw_base):
    """Cloudflare API taban adresini doğrular (SSRF koruması: yalnızca resmi Cloudflare veya loopback test)."""
    cleaned = _strip_control_chars(raw_base).rstrip('/')
    if not cleaned:
        return False
    try:
        parsed = urlparse(cleaned)
    except ValueError:
        return False
    scheme = (parsed.scheme or '').lower()
    host = (parsed.hostname or '').lower()
    if scheme == 'https' and host == 'api.cloudflare.com':
        return True
    if scheme in ('http', 'https') and host in ('127.0.0.1', 'localhost', '::1'):
        return True
    return False


def resolve_api_base(override_base=None):
    """Kullanılacak Cloudflare API taban URL'sini güvenli biçimde çözümler."""
    candidate = override_base or os.environ.get('CLOUDFLARE_API_BASE', '')
    if candidate:
        cleaned = _strip_control_chars(candidate).rstrip('/')
        if not _is_valid_api_base(cleaned):
            raise ValueError('Geçersiz CLOUDFLARE_API_BASE adresi (yalnızca api.cloudflare.com veya loopback kabul edilir).')
        return cleaned
    return DEFAULT_CF_API_BASE


def read_env_file(filepath):
    """Basit KEY=VALUE biçimli `.env` dosyasını güvenli biçimde ayrıştırır."""
    values = {}
    if not os.path.isfile(filepath) or os.path.islink(filepath):
        return values
    try:
        with open(filepath, 'r', encoding='utf-8') as f:
            for raw_line in f:
                line = raw_line.strip()
                if not line or line.startswith('#'):
                    continue
                if line.startswith('export '):
                    line = line[len('export '):].strip()
                if '=' not in line:
                    continue
                key, val = line.split('=', 1)
                key = key.strip()
                if not ENV_KEY_RE.match(key):
                    continue
                val = val.strip()
                if len(val) >= 2 and val[0] == val[-1] and val[0] in ('"', "'"):
                    val = val[1:-1]
                else:
                    # Tırnaksız satırlarda satır sonu # yorumunu ayır
                    if ' #' in val:
                        val = val.split(' #', 1)[0].strip()
                values[key] = _strip_control_chars(val)
    except OSError:
        return {}
    return values


def _is_placeholder_secret(value):
    return is_placeholder_value(value)


def load_cloudflare_config(root_dir=ROOT_DIR, env_file=None):
    """Ortam değişkenleri, otomasyon yapılandırması (`otomasyon-ayarlari.yerel.json` /
    `otomasyon-ayarlari.json`) ve geriye dönük uyumlu `.env` dosyasından Cloudflare ayarlarını yükler."""
    overlay, auto_cfg = build_flat_env_overlay(root_dir=root_dir, env_file=env_file)
    config_source = auto_cfg.get('configSourceLabel') or 'none'

    env_zone = _strip_control_chars(os.environ.get('CLOUDFLARE_ZONE_ID', ''))
    env_token = _strip_control_chars(os.environ.get('CLOUDFLARE_API_TOKEN', ''))
    zone_id = env_zone or _strip_control_chars(overlay.get('CLOUDFLARE_ZONE_ID', ''))
    cf_cred = env_token or _strip_control_chars(overlay.get('CLOUDFLARE_API_TOKEN', ''))

    # [TESPİT EDİLEN SÜRÜM: V9.11.0] -> [DÜZELTİLEN SÜRÜM: V9.12.0]
    # [HATA NEDENİ] `auto_purge_on_export` varsayılanı `True` olduğundan yerel "Son Hal Test" düğmesi canlı Cloudflare önbelleğini gereksiz temizleyebiliyordu.
    # [ÇÖZÜM VE ÖNLEM] Güvenli varsayılan `False` yapıldı; canlı temizleme yalnızca tam "Yayınla" (veya kullanıcı açıkça açarsa) çalışır.
    auto_raw = os.environ.get('CLOUDFLARE_AUTO_PURGE_ON_EXPORT')
    if auto_raw is None:
        auto_raw = overlay.get('CLOUDFLARE_AUTO_PURGE_ON_EXPORT')
    auto_purge_on_export = _parse_bool_flag(auto_raw, default=False)

    pub_raw = os.environ.get('CLOUDFLARE_PURGE_ON_PUBLISH')
    if pub_raw is None:
        pub_raw = overlay.get('CLOUDFLARE_PURGE_ON_PUBLISH')
    purge_on_publish = _parse_bool_flag(pub_raw, default=True)

    valid_zone = bool(zone_id and not _is_placeholder_secret(zone_id) and ZONE_ID_RE.match(zone_id))
    valid_token = bool(cf_cred and not _is_placeholder_secret(cf_cred) and len(cf_cred) >= 10)

    return {
        'zone_id': zone_id if valid_zone else '',
        'api_token': cf_cred if valid_token else '',
        'has_zone_id': valid_zone,
        'has_api_token': valid_token,
        'configured': valid_zone and valid_token,
        'auto_purge_on_export': auto_purge_on_export,
        'purge_on_publish': purge_on_publish,
        'config_source': config_source,
    }


def mask_zone_id(zone_id):
    """Zone ID'yi yalnızca başı ve sonu görünecek biçimde maskeler."""
    clean = _strip_control_chars(zone_id)
    if len(clean) <= 8:
        return '****' if clean else ''
    return f'{clean[:4]}...{clean[-4:]}'


def get_cloudflare_status(root_dir=ROOT_DIR, env_file=None):
    """Gizli anahtar sızdırmadan arayüz/CLI için güvenli durum özeti döndürür."""
    cfg = load_cloudflare_config(root_dir=root_dir, env_file=env_file)
    return {
        'configured': cfg['configured'],
        'hasZoneId': cfg['has_zone_id'],
        'hasApiToken': cfg['has_api_token'],
        'zoneHint': mask_zone_id(cfg['zone_id']) if cfg['has_zone_id'] else '',
        'autoPurgeOnExport': cfg['auto_purge_on_export'],
        'configSource': cfg['config_source'],
    }


def _now_iso_utc():
    return datetime.now(timezone.utc).strftime('%Y-%m-%dT%H:%M:%SZ')


def _extract_cf_errors(payload):
    """Cloudflare API JSON yanıtından güvenli kısa hata mesajları çıkarır."""
    if not isinstance(payload, dict):
        return []
    raw_errors = payload.get('errors')
    if not isinstance(raw_errors, list):
        return []
    out = []
    for err in raw_errors[:5]:
        if isinstance(err, dict):
            code = err.get('code')
            msg = _strip_control_chars(err.get('message', ''))[:160]
            if code is not None and msg:
                out.append(f'[{code}] {msg}')
            elif msg:
                out.append(msg)
        elif isinstance(err, str) and err.strip():
            out.append(_strip_control_chars(err)[:160])
    return out


def purge_everything(root_dir=ROOT_DIR, api_base=None, timeout=15, env_file=None):
    """Cloudflare API v4 ile `{"purge_everything": true}` önbellek temizliği yapar.

    Args:
        root_dir: `.env` aranacak proje kök dizini.
        api_base: Testler için isteğe bağlı taban URL (`127.0.0.1` / `localhost` / `api.cloudflare.com`).
        timeout: HTTP zaman aşımı (saniye).
        env_file: Çoklu alan adı için isteğe bağlı `.env` dosya yolu.

    Returns:
        dict: `{ ok, status, configured, httpStatus, cfRay, timestamp, errors, message }`
    """
    cfg = load_cloudflare_config(root_dir=root_dir, env_file=env_file)
    ts = _now_iso_utc()

    if not cfg['configured']:
        missing = []
        if not cfg['has_zone_id']:
            missing.append('sensitive.cloudflare.zoneId (CLOUDFLARE_ZONE_ID)')
        if not cfg['has_api_token']:
            missing.append('sensitive.cloudflare.apiToken (CLOUDFLARE_API_TOKEN)')
        missing_text = ', '.join(missing)
        return {
            'ok': False,
            'status': 'skipped',
            'configured': False,
            'httpStatus': None,
            'cfRay': '',
            'timestamp': ts,
            'errors': [],
            'message': (
                f'Cloudflare önbellek temizleme atlandı: {missing_text} eksik veya geçersiz. '
                f'Otomatik temizleme için {LOCAL_CONFIG_FILENAME} dosyasına Zone ID ve API Token ekleyin.'
            ),
        }

    try:
        base_url = resolve_api_base(api_base)
    except ValueError as exc:
        return {
            'ok': False,
            'status': 'error',
            'configured': True,
            'httpStatus': None,
            'cfRay': '',
            'timestamp': ts,
            'errors': [str(exc)],
            'message': str(exc),
        }

    endpoint = f"{base_url}/zones/{cfg['zone_id']}/purge_cache"
    payload_bytes = json.dumps({'purge_everything': True}).encode('utf-8')
    req = Request(
        endpoint,
        data=payload_bytes,
        method='POST',
        headers={
            'Authorization': f"Bearer {cfg['api_token']}",
            'Content-Type': 'application/json',
            'Accept': 'application/json',
            'User-Agent': 'sby-static-publisher/1.0',
        },
    )

    try:
        with urlopen(req, timeout=timeout) as resp:
            http_status = getattr(resp, 'status', 200)
            cf_ray = _strip_control_chars(resp.headers.get('CF-RAY', ''))
            raw_body = resp.read(65536).decode('utf-8', errors='replace')
            parsed = json.loads(raw_body) if raw_body.strip() else {}
            errors = _extract_cf_errors(parsed)
            if 200 <= http_status < 300 and parsed.get('success') is True:
                return {
                    'ok': True,
                    'status': 'purged',
                    'configured': True,
                    'httpStatus': http_status,
                    'cfRay': cf_ray,
                    'timestamp': ts,
                    'errors': [],
                    'message': 'Cloudflare kenar önbelleği (Purge Everything) otomatik olarak temizlendi.',
                }
            detail = '; '.join(errors) if errors else f'HTTP {http_status} (success=false)'
            return {
                'ok': False,
                'status': 'error',
                'configured': True,
                'httpStatus': http_status,
                'cfRay': cf_ray,
                'timestamp': ts,
                'errors': errors,
                'message': f'Cloudflare API temizlemeyi onaylamadı: {detail}',
            }
    except HTTPError as exc:
        http_status = getattr(exc, 'code', None)
        cf_ray = _strip_control_chars(exc.headers.get('CF-RAY', '')) if exc.headers else ''
        raw_err = ''
        try:
            raw_err = exc.read(65536).decode('utf-8', errors='replace')
        except OSError:
            raw_err = ''
        parsed_err = {}
        try:
            parsed_err = json.loads(raw_err) if raw_err.strip() else {}
        except ValueError:
            parsed_err = {}
        errors = [
            redact_secrets(err, (cfg.get('zone_id', ''), cfg.get('api_token', '')))
            for err in _extract_cf_errors(parsed_err)
        ]
        detail = '; '.join(errors) if errors else f'HTTP {http_status}'
        return {
            'ok': False,
            'status': 'error',
            'configured': True,
            'httpStatus': http_status,
            'cfRay': cf_ray,
            'timestamp': ts,
            'errors': errors,
            'message': (
                f'Cloudflare önbellek temizleme başarısız ({detail}). '
                'Yedek olarak Cloudflare panelinde Caching > Configuration > Purge Cache üzerinden kontrol edin.'
            ),
        }
    except (URLError, TimeoutError, OSError, ValueError) as exc:
        reason = getattr(exc, 'reason', exc)
        safe_reason = redact_secrets(
            _strip_control_chars(str(reason)),
            (cfg.get('zone_id', ''), cfg.get('api_token', '')),
        )[:180]
        return {
            'ok': False,
            'status': 'error',
            'configured': True,
            'httpStatus': None,
            'cfRay': '',
            'timestamp': ts,
            'errors': [safe_reason] if safe_reason else [],
            'message': (
                f'Cloudflare API bağlantısı kurulamadı ({safe_reason or "ağ hatası"}). '
                'Yedek olarak Cloudflare panelinde Caching > Configuration > Purge Cache bölümünü kullanın.'
            ),
        }


def main(argv=None):
    parser = argparse.ArgumentParser(
        description='Zero-JS Statik Site Cloudflare Purge Everything CLI aracı (çoklu alan adı destekli).'
    )
    parser.add_argument(
        '--env-file',
        default=None,
        help='Çoklu alan adı için özel .env yapılandırma dosyası yolu.',
    )
    parser.add_argument(
        '--status',
        action='store_true',
        help='Kimlik bilgisini sızdırmadan yapılandırma durumunu gösterir.',
    )
    parser.add_argument(
        '--json',
        action='store_true',
        help='Çıktıyı JSON biçiminde yazdırır.',
    )
    parser.add_argument(
        '--allow-unconfigured',
        action='store_true',
        help='Kimlik bilgisi eksikse çıkış kodunu 0 döndürür (skipped uyarısı ile).',
    )
    args = parser.parse_args(argv)

    if args.status:
        status = get_cloudflare_status(env_file=args.env_file)
        if args.json:
            print(json.dumps(status, ensure_ascii=False, indent=2))
        else:
            state_label = 'Yapılandırıldı' if status['configured'] else 'Yapılandırılmadı'
            print(f'Cloudflare Purge Durumu: {state_label} (kaynak: {status["configSource"]})')
            if status['zoneHint']:
                print(f'Zone ID (maskeli): {status["zoneHint"]}')
            print(f'Son Hal Test otomatik purge: {"Açık" if status["autoPurgeOnExport"] else "Kapalı"}')
        return 0

    result = purge_everything(env_file=args.env_file)
    if args.json:
        print(json.dumps(result, ensure_ascii=False, indent=2))
    else:
        print(f"[{result['timestamp']}] {result['message']}")
        if result.get('cfRay'):
            print(f"CF-RAY: {result['cfRay']}")

    if result['ok']:
        return 0
    if result['status'] == 'skipped' and args.allow_unconfigured:
        return 0
    return 3 if result['status'] == 'skipped' else 2


if __name__ == '__main__':
    sys.exit(main())
