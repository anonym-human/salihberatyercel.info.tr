#!/usr/bin/env python3
"""Salih Berat YERCEL — Güvenli Otomasyon Yapılandırma ve Arındırılmış Senkronizasyon Modülü (V1.0.0).

Yalnızca Python standart kütüphanesini kullanır (harici paket bağımlılığı yoktur).
Sorumlulukları (Tek Sorumluluk / Single Responsibility):
1. GitHub'da takip edilen kamusal yapılandırma (`otomasyon-ayarlari.json`) ile
   `.gitignore` + `0600` izinli yerel hassas yapılandırma (`otomasyon-ayarlari.yerel.json`),
   geriye dönük uyumlu `.env` ve süreç ortam değişkenlerini deterministik öncelikle birleştirir.
2. Hassas (`sensitive`) ve hassas olmayan (`public`) alanları şema düzeyinde kesin olarak ayırır.
3. Fail-closed güvenlik garantisi:
   - Takip edilen `otomasyon-ayarlari.json` dosyasındaki `sensitive` bölümünde boş (`""`) dışında
     herhangi bir değer varsa işlemi derhal `secret_blocked` ile durdurur.
   - `otomasyon-ayarlari.yerel.json` içindeki `public` değişikliklerini yalnızca beyaz listeli
     alanlardan alıp sır taramasından geçirerek atomik biçimde `otomasyon-ayarlari.json`
     dosyasına senkronize eder; `sensitive` alanlarını daima boş (`""`) yazar.
4. Editörün "Hassas Bilgiler" sayfasından gelen hassas değerleri biçim doğrulamasından geçirerek
   yalnızca `.gitignore` + `0600` korumalı `otomasyon-ayarlari.yerel.json` dosyasına mevcut
   `public` ve dokunulmamış ayarları bozmadan atomik olarak enjekte eder (`inject_local_sensitive_values`).
5. Aktif hassas değerlerin çalışma zamanı parmak izlerini (`collect_runtime_secret_values`)
   üretir ve tüm hata/log çıktılarında gizli verileri `***` ile maskeler (`redact_secrets`).
6. Editör arayüzü ve CLI için sır sızdırmayan hazırlık durumu ve vatandaş dostu Türkçe
   eksik alan yönlendirmeleri döndürür.
"""

import argparse
import copy
import json
import os
import re
import stat
import sys
import threading
from urllib.parse import urlparse

from sync_security import is_placeholder_value, scan_text_for_secrets


ROOT_DIR = os.path.dirname(os.path.abspath(__file__))
SCHEMA_VERSION = 'sby-automation-config/v1'
PUBLIC_CONFIG_FILENAME = 'otomasyon-ayarlari.json'
LOCAL_CONFIG_FILENAME = 'otomasyon-ayarlari.yerel.json'
LEGACY_ENV_FILES = ('.env', '.env.cloudflare', '.env.github-sync')

ENV_KEY_RE = re.compile(r'^[A-Za-z_][A-Za-z0-9_]*$')
FALSE_STRINGS = {'0', 'false', 'no', 'hayir', 'hayır', 'off', 'kapali', 'kapalı'}
TRUE_STRINGS = {'1', 'true', 'yes', 'evet', 'on', 'acik', 'açık'}

ALLOWED_DEPLOY_METHODS = {'auto', 'ssh_rsync', 'http_agent', 'local_copy', 'none'}
ALLOWED_SYNC_MODES = {'project', 'static-site'}
DEFAULT_EDITOR_REQUEST_MB = 32
MAX_EDITOR_REQUEST_MB_CAP = 100

SENSITIVE_HOST_RE = re.compile(r'^[A-Za-z0-9.\-:\[\]]{1,253}$')
SAFE_SSH_USER_RE = re.compile(r'^[A-Za-z0-9._-]{1,64}$')
SAFE_WEB_ROOT_RE = re.compile(r'^/[A-Za-z0-9._/-]{1,240}$')
SAFE_BRANCH_RE = re.compile(r'^[A-Za-z0-9._/-]{1,64}$')
SSH_SCP_REMOTE_RE = re.compile(r'^[A-Za-z0-9._-]+@[A-Za-z0-9.-]+:[A-Za-z0-9._/@~-]+$')
CLOUDFLARE_ZONE_RE = re.compile(r'^[A-Za-z0-9]{16,64}$')
SHELL_META_RE = re.compile(r'[;&|`$<>\\"\'\r\n\x00-\x1f\x7f]')
FORBIDDEN_LOCAL_WEB_ROOTS = {
    '/', '/etc', '/usr', '/bin', '/sbin', '/var', '/var/www', '/home', '/root',
}
PUBLIC_EDITABLE_FIELDS = {
    'site': ('domain', 'title', 'publicUrl', 'outputDir', 'editorMaxRequestMb'),
    'serverDeploy': ('method', 'sshUser', 'sshPort', 'webRoot'),
    'cloudflare': ('autoPurgeOnExport', 'purgeOnPublish'),
    'githubSync': (
        'enabled',
        'mode',
        'autoSyncOnExport',
        'remoteTrigger',
        'serviceUnit',
        'remoteUrl',
        'publicRepoUrl',
        'branch',
        'gitAuthorName',
        'gitAuthorEmail',
        'autoTagReleases',
        'includeReadme',
        'repoDescriptionTemplate',
    ),
    'publishOptions': (
        'syncPublicConfigOnPublish',
        'requireSecretGuard',
        'autoBumpPatchIfNoChangelog',
        'syncRepoProtectionOnPublish',
        'syncRepoMetadataOnPublish',
    ),
}
SENSITIVE_ALLOWED_FIELDS = {
    'serverDeploy': (
        'sshHost',
        'sshKeyPath',
        'sshKnownHosts',
        'agentUrl',
        'deployToken',
        'localWebRoot',
    ),
    'cloudflare': (
        'zoneId',
        'apiToken',
    ),
    'githubSync': (
        'token',
        'sshKeyPath',
        'sshKnownHosts',
    ),
}
_LOCAL_CONFIG_WRITE_LOCK = threading.Lock()

PUBLIC_SCHEMA_TEMPLATE = {
    '_schema': SCHEMA_VERSION,
    '_aciklama': (
        'Salih Berat YERCEL (salihberatyercel.info.tr) statik site yayınlama otomasyonunun '
        'GitHub ile senkronize edilen ana yapılandırma dosyasıdır. Hassas olmayan tüm ayarlar '
        '\'public\' bölümünde açıkça tutulur; gizli anahtar, erişim belirteci (PAT) ve sunucu '
        'kimlik bilgileri bu dosyaya ASLA yazılmaz.'
    ),
    '_guvenlikNotu': (
        'Gerçek gizli bilgileri (GitHub token, Cloudflare Zone ID/API Token, sunucu IP/SSH anahtarı, '
        'deploy belirteci) yalnızca \'.gitignore\' ve 0600 izinle korunan '
        '\'otomasyon-ayarlari.yerel.json\' dosyasına yazıp kaydedin. \'Yayınla\' düğmesine '
        'bastığınızda \'public\' ayarlarınız otomatik arındırılarak bu dosyaya senkronize edilir; '
        '\'sensitive\' bölümü GitHub\'da daima boş kalır.'
    ),
    'public': {
        '_aciklama': 'HASSAS OLMAYAN AYARLAR — GitHub açık kaynak deposuyla güvenle senkronize edilir.',
        'site': {
            '_aciklama': 'Salih Berat YERCEL (veya çatallanan kişisel platform) alan adı, yayın URL\'si, çıktı dizini ve yerel sunucu sınırları.',
            'domain': 'salihberatyercel.info.tr',
            'title': 'Salih Berat YERCEL',
            'publicUrl': 'https://salihberatyercel.info.tr',
            'outputDir': 'son-hal',
            'editorMaxRequestMb': DEFAULT_EDITOR_REQUEST_MB,
        },
        'serverDeploy': {
            '_aciklama': 'Canlı sunucu aktarım yöntemi ve hassas olmayan hedef ayarları (sunucu IP, anahtar yolu ve belirteçler yerel dosyada tutulur).',
            'method': 'auto',
            'sshUser': 'yayinci',
            'sshPort': 22,
            'webRoot': '/var/www/salihberatyercel.info.tr/html',
        },
        'cloudflare': {
            '_aciklama': 'Cloudflare kenar önbelleği (Purge Everything) otomasyon tercihleri (Zone ID ve API Token yerel dosyada tutulur). Varsayılan olarak yalnız tam \'Yayınla\' sonrası çalışır; \'Son Hal Test\' yerel kalır.',
            'autoPurgeOnExport': False,
            'purgeOnPublish': True,
        },
        'githubSync': {
            '_aciklama': 'Herkese açık GitHub deposu, dal, commit yazarı ve değişiklik günlüğü rotasyon ayarları. Yerel editör \'main\' dalının tek yazıcısıdır; \'Son Hal Test\' varsayılan olarak uzak push yapmaz.',
            'enabled': True,
            'mode': 'project',
            'autoSyncOnExport': False,
            'remoteTrigger': False,
            'serviceUnit': 'site-github-sync@salihberatyercel.info.tr.service',
            'remoteUrl': 'https://github.com/salihberatyercel/salihberatyercel.info.tr.git',
            'publicRepoUrl': 'https://github.com/salihberatyercel/salihberatyercel.info.tr',
            'branch': 'main',
            'gitAuthorName': 'Salih Berat YERCEL',
            'gitAuthorEmail': 'iletisim@salihberatyercel.info.tr',
            'autoTagReleases': True,
            'changelogFile': 'DEGISIKLIKLER.md',
            'changelogArchiveDir': 'Arşiv/Değişiklikler',
            'changelogMaxBytes': 102400,
            'lockTimeoutSeconds': 60,
            'includeReadme': False,
            'repoDescriptionTemplate': '',
        },
        'publishOptions': {
            '_aciklama': 'Editör \'Yayınla\' düğmesinin güvenlik kapısı, otomatik sürüm artışı, depo koruma kontrolü ve senkronizasyon davranışları.',
            'syncPublicConfigOnPublish': True,
            'requireSecretGuard': True,
            'autoBumpPatchIfNoChangelog': True,
            'syncRepoProtectionOnPublish': False,
            'syncRepoMetadataOnPublish': True,
        },
    },
    'sensitive': {
        '_aciklama': 'HASSAS ALANLAR ŞEMASI — BU DOSYADA DAİMA BOŞ ("") KALMALIDIR. Gerçek değerleri yalnızca \'otomasyon-ayarlari.yerel.json\' dosyasına yazın.',
        'serverDeploy': {
            '_aciklama': 'Sunucu IP/alan adı, proje dışı 0600 SSH özel anahtarı, özel HTTP deploy uç noktası/belirteci veya yerel sunucu web kökü.',
            'sshHost': '',
            'sshKeyPath': '',
            'sshKnownHosts': '',
            'agentUrl': '',
            'deployToken': '',
            'localWebRoot': '',
        },
        'cloudflare': {
            '_aciklama': 'Cloudflare Zone ID ve en az ayrıcalıklı (Zone > Cache Purge > Purge) API Token.',
            'zoneId': '',
            'apiToken': '',
        },
        'githubSync': {
            '_aciklama': 'HTTPS push için en az ayrıcalıklı Fine-Grained PAT veya SSH push için proje dışı 0600 Deploy Key yolu.',
            'token': '',
            'sshKeyPath': '',
            'sshKnownHosts': '',
        },
    },
}

# Yerel gizli dosya şablonu — kullanıcı gerçek kimlik bilgilerini buraya yazar (0600 + .gitignore).
LOCAL_FILE_DESCRIPTIONS = {
    '_aciklama': (
        'YEREL GİZLİ OTOMASYON YAPILANDIRMASI — Bu dosya .gitignore ve sızıntı güvenlik kapısı '
        'tarafından korunur; ASLA GitHub\'a gönderilmez. Hassas bilgilerinizi \'sensitive\' '
        'bölümüne, hassas olmayan ayar değişikliklerinizi \'public\' bölümüne yazıp kaydedin; '
        'ardından editörde \'Yayınla\' düğmesine basın.'
    ),
    '_guvenlikNotu': (
        'Bu dosya yalnızca sizin bilgisayarınızda kalır (önerilen izin: chmod 600). '
        '\'Yayınla\' çalıştığında \'public\' ayarlarınız otomatik arındırılarak '
        '\'otomasyon-ayarlari.json\' dosyasına aktarılır; \'sensitive\' değerleriniz asla '
        'Git\'e, statik siteye (son-hal/) veya tarayıcıya aktarılmaz.'
    ),
    'sensitive_aciklama': (
        'HASSAS BİLGİLER (YALNIZCA YEREL) — GitHub token, Cloudflare anahtarları ve sunucu '
        'kimlik bilgilerinizi buraya yazıp kaydedin. Boş bıraktığınız kanallar güvenle atlanır.'
    ),
}

# Ortam değişkeni / .env <-> birleşik JSON yapılandırma eşleme haritası
PUBLIC_ENV_MAPPING = (
    (('site', 'domain'), ('SITE_DOMAIN', 'GITHUB_SYNC_SITE_DOMAIN'), 'str'),
    (('site', 'title'), ('GITHUB_SYNC_SITE_TITLE',), 'str'),
    (('site', 'publicUrl'), ('SITE_PUBLIC_URL',), 'str'),
    (('site', 'outputDir'), ('SITE_OUTPUT_DIR',), 'str'),
    (('site', 'editorMaxRequestMb'), ('EDITOR_MAX_REQUEST_MB',), 'int'),
    (('serverDeploy', 'method'), ('DEPLOY_METHOD',), 'str'),
    (('serverDeploy', 'sshUser'), ('DEPLOY_SSH_USER',), 'str'),
    (('serverDeploy', 'sshPort'), ('DEPLOY_SSH_PORT',), 'int'),
    (('serverDeploy', 'webRoot'), ('DEPLOY_WEB_ROOT',), 'str'),
    (('cloudflare', 'autoPurgeOnExport'), ('CLOUDFLARE_AUTO_PURGE_ON_EXPORT',), 'bool'),
    (('cloudflare', 'purgeOnPublish'), ('CLOUDFLARE_PURGE_ON_PUBLISH',), 'bool'),
    (('githubSync', 'enabled'), ('GITHUB_SYNC_ENABLED',), 'bool'),
    (('githubSync', 'mode'), ('GITHUB_SYNC_MODE',), 'str'),
    (('githubSync', 'autoSyncOnExport'), ('GITHUB_SYNC_AUTO_ON_EXPORT',), 'bool'),
    (('githubSync', 'remoteTrigger'), ('GITHUB_SYNC_REMOTE_TRIGGER',), 'bool'),
    (('githubSync', 'serviceUnit'), ('GITHUB_SYNC_SERVICE',), 'str'),
    (('githubSync', 'remoteUrl'), ('GITHUB_SYNC_REMOTE_URL',), 'str'),
    (('githubSync', 'publicRepoUrl'), ('GITHUB_PUBLIC_REPO_URL',), 'str'),
    (('githubSync', 'branch'), ('GITHUB_SYNC_BRANCH',), 'str'),
    (('githubSync', 'gitAuthorName'), ('GITHUB_SYNC_GIT_AUTHOR_NAME',), 'str'),
    (('githubSync', 'gitAuthorEmail'), ('GITHUB_SYNC_GIT_AUTHOR_EMAIL',), 'str'),
    (('githubSync', 'autoTagReleases'), ('GITHUB_SYNC_AUTO_TAG',), 'bool'),
    (('githubSync', 'changelogFile'), ('GITHUB_SYNC_CHANGELOG_FILE',), 'str'),
    (('githubSync', 'changelogArchiveDir'), ('GITHUB_SYNC_CHANGELOG_ARCHIVE_DIR',), 'str'),
    (('githubSync', 'changelogMaxBytes'), ('GITHUB_SYNC_CHANGELOG_MAX_BYTES',), 'int'),
    (('githubSync', 'lockTimeoutSeconds'), ('GITHUB_SYNC_LOCK_TIMEOUT',), 'int'),
    (('githubSync', 'includeReadme'), ('GITHUB_SYNC_INCLUDE_README',), 'bool'),
    (('githubSync', 'repoDescriptionTemplate'), ('GITHUB_REPO_DESCRIPTION_TEMPLATE',), 'str'),
    (('publishOptions', 'syncPublicConfigOnPublish'), ('PUBLISH_SYNC_PUBLIC_CONFIG',), 'bool'),
    (('publishOptions', 'requireSecretGuard'), ('PUBLISH_REQUIRE_SECRET_GUARD',), 'bool'),
    (('publishOptions', 'autoBumpPatchIfNoChangelog'), ('PUBLISH_AUTO_BUMP_PATCH',), 'bool'),
    (('publishOptions', 'syncRepoProtectionOnPublish'), ('PUBLISH_SYNC_REPO_PROTECTION',), 'bool'),
    (('publishOptions', 'syncRepoMetadataOnPublish'), ('PUBLISH_SYNC_REPO_METADATA',), 'bool'),
)

SENSITIVE_ENV_MAPPING = (
    (('serverDeploy', 'sshHost'), ('DEPLOY_SSH_HOST',)),
    (('serverDeploy', 'sshKeyPath'), ('DEPLOY_SSH_KEY_PATH',)),
    (('serverDeploy', 'sshKnownHosts'), ('DEPLOY_SSH_KNOWN_HOSTS',)),
    (('serverDeploy', 'agentUrl'), ('DEPLOY_AGENT_URL',)),
    (('serverDeploy', 'deployToken'), ('DEPLOY_TOKEN',)),
    (('serverDeploy', 'localWebRoot'), ('DEPLOY_LOCAL_WEB_ROOT',)),
    (('cloudflare', 'zoneId'), ('CLOUDFLARE_ZONE_ID',)),
    (('cloudflare', 'apiToken'), ('CLOUDFLARE_API_TOKEN',)),
    (('githubSync', 'token'), ('GITHUB_SYNC_TOKEN', 'GITHUB_TOKEN', 'GH_TOKEN')),
    (('githubSync', 'sshKeyPath'), ('GITHUB_SYNC_SSH_KEY_PATH',)),
    (('githubSync', 'sshKnownHosts'), ('GITHUB_SYNC_SSH_KNOWN_HOSTS',)),
)

# Sızıntı parmak izi kapsamına giren hassas alanlar (yalnız gerçek gizli kimlik değerleri).
SECRET_CREDENTIAL_FINGERPRINT_PATHS = (
    ('serverDeploy', 'deployToken'),
    ('cloudflare', 'zoneId'),
    ('cloudflare', 'apiToken'),
    ('githubSync', 'token'),
)
NON_SECRET_HOST_DEFAULTS = {
    'localhost',
    '127.0.0.1',
    '::1',
    'salihberatyercel.info.tr',
    'www.salihberatyercel.info.tr',
}

ENV_SECRET_FINGERPRINT_KEYS = (
    'DEPLOY_TOKEN',
    'CLOUDFLARE_ZONE_ID',
    'CLOUDFLARE_API_TOKEN',
    'GITHUB_SYNC_TOKEN',
    'GITHUB_TOKEN',
    'GH_TOKEN',
)


def _strip_ctrl(value):
    return re.sub(r'[\r\n\x00-\x1f\x7f]+', '', str(value or '')).strip()


def _parse_bool(raw_val, default=False):
    if isinstance(raw_val, bool):
        return raw_val
    if raw_val is None:
        return default
    cleaned = _strip_ctrl(raw_val).lower()
    if not cleaned:
        return default
    if cleaned in FALSE_STRINGS:
        return False
    if cleaned in TRUE_STRINGS:
        return True
    return default


def _parse_int(raw_val, default, min_val, max_val):
    if isinstance(raw_val, bool):
        return default
    try:
        num = int(str(raw_val).strip())
        return max(min_val, min(max_val, num))
    except (TypeError, ValueError):
        return default


def get_public_config_path(root_dir=ROOT_DIR):
    return os.path.join(os.path.abspath(root_dir), PUBLIC_CONFIG_FILENAME)


def get_local_config_path(root_dir=ROOT_DIR):
    return os.path.join(os.path.abspath(root_dir), LOCAL_CONFIG_FILENAME)


def read_legacy_env_file(filepath):
    """Geriye dönük uyumlu KEY=VALUE `.env` dosyasını güvenli biçimde okur."""
    values = {}
    if not filepath or not os.path.isfile(filepath) or os.path.islink(filepath):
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
                elif ' #' in val:
                    val = val.split(' #', 1)[0].strip()
                values[key] = _strip_ctrl(val)
    except OSError:
        return {}
    return values


def _read_json_file_safe(filepath):
    """Sembolik bağlantı olmayan bir JSON yapılandırma dosyasını okur.

    Dönüş: (data_or_none, error_message)
    """
    if not filepath or not os.path.exists(filepath):
        return None, ''
    if os.path.islink(filepath):
        return None, f'Güvenlik hatası: {os.path.basename(filepath)} sembolik bağlantı olamaz.'
    if not os.path.isfile(filepath):
        return None, f'{os.path.basename(filepath)} geçerli bir dosya değil.'
    try:
        with open(filepath, 'r', encoding='utf-8') as f:
            data = json.load(f)
    except (OSError, UnicodeDecodeError, ValueError) as exc:
        return None, f'{os.path.basename(filepath)} geçerli UTF-8 JSON biçiminde okunamadı ({type(exc).__name__}).'
    if not isinstance(data, dict):
        return None, f'{os.path.basename(filepath)} kök yapısı JSON nesnesi olmalıdır.'
    return data, ''


def _atomic_write_json(filepath, payload, file_mode=None):
    abs_p = os.path.abspath(filepath)
    if os.path.islink(abs_p):
        raise OSError(f'Sembolik bağlantı hedefe yazılamaz: {os.path.basename(abs_p)}')
    parent = os.path.dirname(abs_p)
    if parent:
        os.makedirs(parent, exist_ok=True)
    tmp_p = f'{abs_p}.{os.getpid()}.{threading.get_ident()}.tmp'
    if os.path.islink(tmp_p):
        raise OSError('Geçici dosya güvenliği ihlali.')
    serialized = (json.dumps(payload, ensure_ascii=False, indent=2) + '\n').encode('utf-8')
    try:
        flags = os.O_WRONLY | os.O_CREAT | os.O_TRUNC
        mode = file_mode if file_mode is not None else 0o644
        fd = os.open(tmp_p, flags, mode)
        try:
            with os.fdopen(fd, 'wb') as f:
                f.write(serialized)
                f.flush()
                os.fsync(f.fileno())
        except Exception:
            try:
                os.close(fd)
            except OSError:
                pass
            raise
        if file_mode is not None:
            os.chmod(tmp_p, file_mode)
        os.replace(tmp_p, abs_p)
    except OSError:
        if os.path.exists(tmp_p):
            try:
                os.unlink(tmp_p)
            except OSError:
                pass
        raise


def _walk_sensitive_leaves(node, prefix='sensitive'):
    """`sensitive` alt ağacındaki `_` ile başlamayan tüm yaprak `(path, value)` çiftlerini üretir."""
    if not isinstance(node, dict):
        return
    for key, val in node.items():
        if str(key).startswith('_'):
            continue
        cur_path = f'{prefix}.{key}'
        if isinstance(val, dict):
            yield from _walk_sensitive_leaves(val, cur_path)
        else:
            yield cur_path, val


def inspect_tracked_public_config_for_secrets(raw_data, relpath=PUBLIC_CONFIG_FILENAME):
    """GitHub'da takip edilen `otomasyon-ayarlari.json` içinde doldurulmuş hassas alan var mı denetler.

    Fail-closed kuralı: `sensitive` altındaki her alan mutlaka boş (`""`) olmalıdır.
    """
    findings = []
    if not isinstance(raw_data, dict):
        return findings
    sens_block = raw_data.get('sensitive')
    if isinstance(sens_block, dict):
        for field_path, val in _walk_sensitive_leaves(sens_block, 'sensitive'):
            if val is None:
                continue
            if isinstance(val, str):
                if val.strip() != '':
                    findings.append({
                        'path': relpath,
                        'field': field_path,
                        'line': 0,
                        'rule': 'RULE_TRACKED_CONFIG_SECRET',
                        'message': (
                            f'Güvenlik engeli: {relpath} içindeki {field_path} alanı boş bırakılmalıdır '
                            f'(tespit edilen değer gizlendi: ***). Gizli bilgileri yalnızca '
                            f'{LOCAL_CONFIG_FILENAME} dosyasına yazın.'
                        ),
                    })
            else:
                findings.append({
                    'path': relpath,
                    'field': field_path,
                    'line': 0,
                    'rule': 'RULE_TRACKED_CONFIG_SECRET',
                    'message': (
                        f'Güvenlik engeli: {relpath} içindeki {field_path} alanı boş metin ("") '
                        f'olmalıdır (tespit edilen değer gizlendi: ***).'
                    ),
                })
    return findings


def _sanitize_public_section(raw_public, base_public=None):
    """Yalnızca beyaz listeli `public` alanlarını şema tiplerine göre arındırarak üretir."""
    template = copy.deepcopy(base_public if isinstance(base_public, dict) else PUBLIC_SCHEMA_TEMPLATE['public'])
    src = raw_public if isinstance(raw_public, dict) else {}

    def _get(section, key):
        sec_obj = src.get(section)
        if isinstance(sec_obj, dict) and key in sec_obj:
            return sec_obj[key]
        return None

    # site
    site_t = template['site']
    dom = _get('site', 'domain')
    if isinstance(dom, str) and _strip_ctrl(dom):
        site_t['domain'] = _strip_ctrl(dom)
    ttl = _get('site', 'title')
    if isinstance(ttl, str) and _strip_ctrl(ttl):
        site_t['title'] = _strip_ctrl(ttl)
    purl = _get('site', 'publicUrl')
    if isinstance(purl, str) and _strip_ctrl(purl):
        site_t['publicUrl'] = _strip_ctrl(purl)
    elif site_t['domain']:
        site_t['publicUrl'] = f"https://{site_t['domain']}"
    out_dir = _get('site', 'outputDir')
    if isinstance(out_dir, str) and _strip_ctrl(out_dir):
        clean_out = _strip_ctrl(out_dir).strip('/')
        if clean_out and '..' not in clean_out and '/' not in clean_out:
            site_t['outputDir'] = clean_out
    max_mb = _get('site', 'editorMaxRequestMb')
    if max_mb is not None:
        site_t['editorMaxRequestMb'] = _parse_int(max_mb, site_t['editorMaxRequestMb'], 1, MAX_EDITOR_REQUEST_MB_CAP)

    # serverDeploy
    srv_t = template['serverDeploy']
    method = _get('serverDeploy', 'method')
    if isinstance(method, str) and _strip_ctrl(method).lower() in ALLOWED_DEPLOY_METHODS:
        srv_t['method'] = _strip_ctrl(method).lower()
    # [TESPİT EDİLEN SÜRÜM: V9.9.0] -> [DÜZELTİLEN SÜRÜM: V9.9.1]
    # [HATA NEDENİ] `serverDeploy.webRoot` ve `serverDeploy.sshUser` alanları kabuk metakarakterlerine (`;`, `&&`, `$()`, boşluk, tırnak) karşı filtrelenmediği için `rsync`/SSH hedefinde uzak komut enjeksiyonu riski oluşuyordu.
    # [ÇÖZÜM VE ÖNLEM] `SAFE_SSH_USER_RE` ve `SAFE_WEB_ROOT_RE` beyaz listeleri ile `..` ve korumalı sistem kökü reddi eklendi.
    ssh_u = _get('serverDeploy', 'sshUser')
    if isinstance(ssh_u, str):
        clean_ssh_u = _strip_ctrl(ssh_u)
        if clean_ssh_u and SAFE_SSH_USER_RE.match(clean_ssh_u):
            srv_t['sshUser'] = clean_ssh_u
    ssh_p = _get('serverDeploy', 'sshPort')
    if ssh_p is not None:
        srv_t['sshPort'] = _parse_int(ssh_p, srv_t['sshPort'], 1, 65535)
    web_r = _get('serverDeploy', 'webRoot')
    if isinstance(web_r, str):
        clean_web_r = _strip_ctrl(web_r)
        if (
            clean_web_r
            and SAFE_WEB_ROOT_RE.match(clean_web_r)
            and '..' not in clean_web_r.split('/')
            and (clean_web_r.rstrip('/') or '/') not in FORBIDDEN_LOCAL_WEB_ROOTS
        ):
            srv_t['webRoot'] = clean_web_r

    # cloudflare
    cf_t = template['cloudflare']
    auto_p = _get('cloudflare', 'autoPurgeOnExport')
    if auto_p is not None:
        cf_t['autoPurgeOnExport'] = _parse_bool(auto_p, cf_t['autoPurgeOnExport'])
    pub_p = _get('cloudflare', 'purgeOnPublish')
    if pub_p is not None:
        cf_t['purgeOnPublish'] = _parse_bool(pub_p, cf_t['purgeOnPublish'])

    # githubSync
    gh_t = template['githubSync']
    gh_en = _get('githubSync', 'enabled')
    if gh_en is not None:
        gh_t['enabled'] = _parse_bool(gh_en, gh_t['enabled'])
    gh_mode = _get('githubSync', 'mode')
    if isinstance(gh_mode, str) and _strip_ctrl(gh_mode).lower() in ALLOWED_SYNC_MODES:
        gh_t['mode'] = _strip_ctrl(gh_mode).lower()
    gh_auto = _get('githubSync', 'autoSyncOnExport')
    if gh_auto is not None:
        gh_t['autoSyncOnExport'] = _parse_bool(gh_auto, gh_t['autoSyncOnExport'])
    gh_rem_trig = _get('githubSync', 'remoteTrigger')
    if gh_rem_trig is not None:
        gh_t['remoteTrigger'] = _parse_bool(gh_rem_trig, gh_t['remoteTrigger'])
    for str_key in (
        'serviceUnit',
        'remoteUrl',
        'publicRepoUrl',
        'branch',
        'gitAuthorName',
        'gitAuthorEmail',
        'changelogFile',
        'changelogArchiveDir',
    ):
        val = _get('githubSync', str_key)
        if isinstance(val, str) and _strip_ctrl(val):
            gh_t[str_key] = _strip_ctrl(val)
    max_b = _get('githubSync', 'changelogMaxBytes')
    if max_b is not None:
        gh_t['changelogMaxBytes'] = _parse_int(max_b, gh_t['changelogMaxBytes'], 512, 5 * 1024 * 1024)
    lock_t = _get('githubSync', 'lockTimeoutSeconds')
    if lock_t is not None:
        gh_t['lockTimeoutSeconds'] = _parse_int(lock_t, gh_t['lockTimeoutSeconds'], 1, 600)
    inc_r = _get('githubSync', 'includeReadme')
    if inc_r is not None:
        gh_t['includeReadme'] = _parse_bool(inc_r, gh_t['includeReadme'])
    auto_tag = _get('githubSync', 'autoTagReleases')
    if auto_tag is not None:
        gh_t['autoTagReleases'] = _parse_bool(auto_tag, gh_t['autoTagReleases'])
    desc_tpl = _get('githubSync', 'repoDescriptionTemplate')
    if isinstance(desc_tpl, str):
        gh_t['repoDescriptionTemplate'] = _strip_ctrl(desc_tpl)[:350]

    # publishOptions
    po_t = template['publishOptions']
    for bkey in (
        'syncPublicConfigOnPublish',
        'requireSecretGuard',
        'autoBumpPatchIfNoChangelog',
        'syncRepoProtectionOnPublish',
        'syncRepoMetadataOnPublish',
    ):
        bval = _get('publishOptions', bkey)
        if bval is not None:
            po_t[bkey] = _parse_bool(bval, po_t[bkey])

    return template


def build_tracked_public_document(public_section=None):
    """GitHub'da takip edilecek arındırılmış `otomasyon-ayarlari.json` belgesini üretir.

    `sensitive` bölümü şema düzeyinde daima boş (`""`) sabitlenir.
    """
    doc = copy.deepcopy(PUBLIC_SCHEMA_TEMPLATE)
    if isinstance(public_section, dict):
        doc['public'] = _sanitize_public_section(public_section, doc['public'])
    return doc


def build_local_config_document(public_section=None, sensitive_section=None):
    """Yerel `.gitignore` + `0600` korumalı `otomasyon-ayarlari.yerel.json` şablonunu üretir."""
    doc = build_tracked_public_document(public_section)
    doc['_aciklama'] = LOCAL_FILE_DESCRIPTIONS['_aciklama']
    doc['_guvenlikNotu'] = LOCAL_FILE_DESCRIPTIONS['_guvenlikNotu']
    doc['sensitive']['_aciklama'] = LOCAL_FILE_DESCRIPTIONS['sensitive_aciklama']
    if isinstance(sensitive_section, dict):
        for sec_name in ('serverDeploy', 'cloudflare', 'githubSync'):
            src_sec = sensitive_section.get(sec_name)
            if not isinstance(src_sec, dict):
                continue
            for key in list(doc['sensitive'][sec_name].keys()):
                if key.startswith('_'):
                    continue
                if key in src_sec and isinstance(src_sec[key], str):
                    doc['sensitive'][sec_name][key] = _strip_ctrl(src_sec[key])
    return doc


def _extract_clean_sensitive_section(raw_data):
    """Bir JSON yapılandırma nesnesinden yalnızca beyaz listeli `sensitive` yapraklarını çeker."""
    out = {
        'serverDeploy': {
            'sshHost': '',
            'sshKeyPath': '',
            'sshKnownHosts': '',
            'agentUrl': '',
            'deployToken': '',
            'localWebRoot': '',
        },
        'cloudflare': {
            'zoneId': '',
            'apiToken': '',
        },
        'githubSync': {
            'token': '',
            'sshKeyPath': '',
            'sshKnownHosts': '',
        },
    }
    if not isinstance(raw_data, dict):
        return out
    sens = raw_data.get('sensitive')
    if not isinstance(sens, dict):
        return out
    for sec_name, fields in out.items():
        src_sec = sens.get(sec_name)
        if not isinstance(src_sec, dict):
            continue
        for key in list(fields.keys()):
            val = src_sec.get(key)
            if isinstance(val, str):
                cleaned = _strip_ctrl(val)
                if cleaned and not is_placeholder_value(cleaned):
                    fields[key] = cleaned
    return out


def collect_runtime_secret_values(root_dir=ROOT_DIR, env_file=None, extra_secrets=()):
    """Aktif gizli değerlerin çalışma zamanı parmak izlerini sızıntı denetimi için bellek içinde toplar.

    Dönen değerler ASLA loglanmaz veya kullanıcıya gösterilmez; yalnızca `sync_security` ve
    `redact_secrets` içinde tam eşleşme engellemesi için kullanılır.
    """
    secrets = []
    seen = set()

    def _add(val):
        cleaned = _strip_ctrl(val)
        if not cleaned or len(cleaned) < 4 or is_placeholder_value(cleaned):
            return
        if cleaned not in seen:
            seen.add(cleaned)
            secrets.append(cleaned)

    for item in (extra_secrets or ()):
        _add(item)

    # 1. Yerel otomasyon yapılandırma dosyasındaki tüm doldurulmuş hassas değerler
    local_path = get_local_config_path(root_dir)
    local_data, _ = _read_json_file_safe(local_path)
    if isinstance(local_data, dict):
        sens = _extract_clean_sensitive_section(local_data)
        for sec_name, key in SECRET_CREDENTIAL_FINGERPRINT_PATHS:
            _add(sens.get(sec_name, {}).get(key, ''))
        ssh_host = sens.get('serverDeploy', {}).get('sshHost', '')
        if ssh_host and ssh_host.lower() not in NON_SECRET_HOST_DEFAULTS:
            _add(ssh_host)
        agent_url = sens.get('serverDeploy', {}).get('agentUrl', '')
        if agent_url and not any(h in agent_url.lower() for h in ('127.0.0.1', 'localhost', '[::1]')):
            _add(agent_url)

    # 2. Geriye dönük uyumlu .env dosyalarındaki sır değerleri
    env_candidates = [env_file] if env_file else [os.path.join(root_dir, f) for f in LEGACY_ENV_FILES]
    for path in env_candidates:
        if not path:
            continue
        parsed = read_legacy_env_file(path)
        for env_key in ENV_SECRET_FINGERPRINT_KEYS:
            if env_key in parsed:
                _add(parsed[env_key])

    # 3. Süreç ortam değişkenlerindeki sır değerleri
    for env_key in ENV_SECRET_FINGERPRINT_KEYS:
        env_val = os.environ.get(env_key, '')
        if env_val:
            _add(env_val)

    return tuple(secrets)


def redact_secrets(text, secret_values=()):
    """Metindeki bilinen tüm hassas değerleri güvenli `***` maskesiyle değiştirir."""
    out = str(text or '')
    if not out:
        return ''
    for sec in sorted((str(s or '').strip() for s in (secret_values or ())), key=len, reverse=True):
        if len(sec) >= 4:
            out = out.replace(sec, '***')
    return out


def ensure_local_config_file(root_dir=ROOT_DIR, overwrite=False):
    """Yerel `otomasyon-ayarlari.yerel.json` dosyasını yoksa `0600` izinle oluşturur."""
    public_path = get_public_config_path(root_dir)
    local_path = get_local_config_path(root_dir)

    if os.path.exists(local_path) and not overwrite:
        if os.path.islink(local_path):
            return {
                'ok': False,
                'created': False,
                'path': LOCAL_CONFIG_FILENAME,
                'message': f'Güvenlik hatası: {LOCAL_CONFIG_FILENAME} sembolik bağlantı olamaz.',
            }
        try:
            mode = stat.S_IMODE(os.stat(local_path).st_mode)
            if mode & 0o077:
                os.chmod(local_path, 0o600)
        except OSError:
            pass
        return {
            'ok': True,
            'created': False,
            'path': LOCAL_CONFIG_FILENAME,
            'message': f'{LOCAL_CONFIG_FILENAME} zaten mevcut (0600 koruma doğrulandı).',
        }

    pub_data, pub_err = _read_json_file_safe(public_path)
    base_pub = pub_data.get('public') if (isinstance(pub_data, dict) and not pub_err) else None
    local_doc = build_local_config_document(public_section=base_pub)
    _atomic_write_json(local_path, local_doc, file_mode=0o600)
    return {
        'ok': True,
        'created': True,
        'path': LOCAL_CONFIG_FILENAME,
        'message': f'{LOCAL_CONFIG_FILENAME} oluşturuldu (chmod 600, .gitignore korumalı).',
    }


def _validate_safe_external_path(cleaned, root_dir, allow_tilde=True, reject_system_roots=False):
    """SSH anahtarı, known_hosts veya yerel web kökü yollarını yol geçişi ve proje içi sızıntıya karşı doğrular."""
    if len(cleaned) > 512:
        return False, 'Dosya veya dizin yolu 512 karakteri aşamaz.'
    if SHELL_META_RE.search(cleaned):
        return False, 'Dosya veya dizin yolu kontrol/kabuk karakteri içeremez.'
    if allow_tilde:
        if not (cleaned.startswith('/') or cleaned.startswith('~/')):
            return False, 'Yol mutlak (/...) veya ev dizini (~/...) biçiminde olmalıdır.'
    elif not cleaned.startswith('/'):
        return False, 'Dizin yolu mutlaka / ile başlayan mutlak yol olmalıdır.'

    expanded = os.path.expanduser(cleaned) if allow_tilde else cleaned
    parts = [seg for seg in expanded.split('/') if seg]
    if '..' in parts or '.' in parts:
        return False, 'Yol içinde üst dizin geçişi (..) kullanılamaz.'

    target_real = os.path.realpath(expanded)
    root_real = os.path.realpath(root_dir)
    if target_real == root_real or target_real.startswith(root_real + os.sep):
        return False, 'Güvenlik gereği bu yol açık kaynak proje klasörünün içinde olamaz.'
    if reject_system_roots:
        if target_real in FORBIDDEN_LOCAL_WEB_ROOTS or root_real.startswith(target_real + os.sep):
            return False, 'Korumalı sistem kök dizini veya proje klasörünü kapsayan yol kullanılamaz.'
    return True, ''


def validate_sensitive_field_value(section, key, raw_value, root_dir=ROOT_DIR):
    """Tek bir hassas alan değerini biçim, güvenlik ve kaçış kurallarına göre doğrular.

    Dönüş: `(is_valid, cleaned_value, error_message)` — hata iletileri ham gizli değeri asla içermez.
    """
    if section not in SENSITIVE_ALLOWED_FIELDS or key not in SENSITIVE_ALLOWED_FIELDS[section]:
        return False, '', 'Desteklenmeyen hassas yapılandırma alanı.'
    if not isinstance(raw_value, str):
        return False, '', 'Alan değeri metin biçiminde olmalıdır.'
    if any(ch in raw_value for ch in ('\r', '\n', '\x00')):
        return False, '', 'Değer satır sonu veya kontrol karakteri içeremez.'

    cleaned = _strip_ctrl(raw_value)
    if not cleaned:
        return True, '', ''
    if len(cleaned) > 512:
        return False, '', 'Değer en fazla 512 karakter olabilir.'
    if is_placeholder_value(cleaned):
        return False, '', 'Örnek yer tutucu yerine gerçek yapılandırma değerini girin.'

    if section == 'serverDeploy' and key == 'sshHost':
        if cleaned.startswith('-') or not SENSITIVE_HOST_RE.match(cleaned):
            return False, '', 'Sunucu adresi yalnızca geçerli IP adresi veya alan adı olmalıdır (tire ile başlayamaz, boşluk içeremez).'
        return True, cleaned, ''

    if section == 'serverDeploy' and key in ('sshKeyPath', 'sshKnownHosts'):
        ok, err = _validate_safe_external_path(cleaned, root_dir, allow_tilde=True, reject_system_roots=False)
        return (True, cleaned, '') if ok else (False, '', err)

    if section == 'serverDeploy' and key == 'agentUrl':
        if any(ch.isspace() for ch in cleaned):
            return False, '', 'Deploy uç nokta adresi boşluk içeremez.'
        try:
            parsed = urlparse(cleaned)
        except ValueError:
            return False, '', 'Geçerli bir URL biçimi girin (ör. https://sunucu.ornek.org/deploy).'
        scheme = (parsed.scheme or '').lower()
        host = (parsed.hostname or '').lower()
        if not host or parsed.username or parsed.password:
            return False, '', 'URL içinde kullanıcı adı veya parola bulunmamalıdır.'
        if scheme == 'https':
            return True, cleaned, ''
        if scheme == 'http' and host in ('127.0.0.1', 'localhost', '::1', '[::1]'):
            return True, cleaned, ''
        return False, '', 'Uzak sunucu uç noktası https:// ile başlamalıdır (http:// yalnız localhost/127.0.0.1 içindir).'

    if section == 'serverDeploy' and key == 'deployToken':
        if any(ch.isspace() for ch in cleaned) or len(cleaned) < 6:
            return False, '', 'Deploy güvenlik belirteci boşluksuz en az 6 karakter olmalıdır.'
        return True, cleaned, ''

    if section == 'serverDeploy' and key == 'localWebRoot':
        ok, err = _validate_safe_external_path(cleaned, root_dir, allow_tilde=False, reject_system_roots=True)
        return (True, cleaned, '') if ok else (False, '', err)

    if section == 'cloudflare' and key == 'zoneId':
        if not CLOUDFLARE_ZONE_RE.match(cleaned):
            return False, '', 'Cloudflare Zone ID yalnızca 16–64 karakterlik harf ve rakamlardan (genellikle 32 hex karakter) oluşmalıdır.'
        return True, cleaned, ''

    if section == 'cloudflare' and key == 'apiToken':
        if any(ch.isspace() for ch in cleaned) or len(cleaned) < 16:
            return False, '', 'Cloudflare API Token boşluksuz en az 16 karakter olmalıdır.'
        return True, cleaned, ''

    if section == 'githubSync' and key == 'token':
        if any(ch.isspace() for ch in cleaned) or len(cleaned) < 12:
            return False, '', 'GitHub erişim belirteci (PAT) boşluksuz en az 12 karakter olmalıdır.'
        return True, cleaned, ''

    if section == 'githubSync' and key in ('sshKeyPath', 'sshKnownHosts'):
        ok, err = _validate_safe_external_path(cleaned, root_dir, allow_tilde=True, reject_system_roots=False)
        return (True, cleaned, '') if ok else (False, '', err)

    return False, '', 'Alan doğrulanamadı.'


def inject_local_sensitive_values(root_dir=ROOT_DIR, updates=None, clear_fields=None):
    """Doğrulanan hassas bilgileri mevcut ayarları bozmadan yalnızca yerel `0600` korumalı
    `otomasyon-ayarlari.yerel.json` dosyasına atomik olarak enjekte eder.

    Garantiler:
    - Yalnızca `<root_dir>/otomasyon-ayarlari.yerel.json` hedeflenir (yol geçişi ve sembolik bağlantı reddedilir).
    - Takip edilen `otomasyon-ayarlari.json` dosyasına asla dokunulmaz.
    - Mevcut `public` ayarları, açıklamalar, ilgisiz anahtarlar ve formda boş bırakılan diğer
      hassas alanlar eksiksiz korunur; yalnızca gönderilen dolu alanlar güncellenir veya
      `clear_fields` ile açıkça istenen alanlar boşaltılır.
    - Tüm değerler standart JSON kaçışıyla (`json.dumps`) yazılır ve dosya izinleri `0600` kilitlenir.
    - Yanıt sözlüğü hiçbir ham gizli değer içermez.
    """
    abs_root = os.path.realpath(os.path.abspath(root_dir))
    local_path = os.path.join(abs_root, LOCAL_CONFIG_FILENAME)
    public_path = os.path.join(abs_root, PUBLIC_CONFIG_FILENAME)

    if os.path.realpath(os.path.dirname(local_path)) != abs_root:
        return {
            'ok': False,
            'status': 'security_error',
            'message': 'Hedef yapılandırma yolu güvenlik sınırını aşıyor.',
            'fieldErrors': [],
        }

    if updates is not None and not isinstance(updates, dict):
        return {
            'ok': False,
            'status': 'validation_error',
            'message': 'Hassas bilgi yükü geçerli bir JSON nesnesi olmalıdır.',
            'fieldErrors': [],
        }
    if clear_fields is not None and not isinstance(clear_fields, list):
        return {
            'ok': False,
            'status': 'validation_error',
            'message': 'Temizlenecek alan listesi geçerli bir dizi olmalıdır.',
            'fieldErrors': [],
        }

    field_errors = []
    validated_updates = []
    validated_clears = []

    raw_updates = updates if isinstance(updates, dict) else {}
    for sec_name, sec_payload in raw_updates.items():
        if sec_name not in SENSITIVE_ALLOWED_FIELDS:
            field_errors.append({
                'field': str(sec_name),
                'message': 'Bilinmeyen hassas bilgi bölümü reddedildi.',
            })
            continue
        if not isinstance(sec_payload, dict):
            field_errors.append({
                'field': sec_name,
                'message': 'Bölüm verisi nesne biçiminde olmalıdır.',
            })
            continue
        for key_name, raw_val in sec_payload.items():
            dot_field = f'{sec_name}.{key_name}'
            if key_name not in SENSITIVE_ALLOWED_FIELDS[sec_name]:
                field_errors.append({
                    'field': dot_field,
                    'message': 'Desteklenmeyen alan adı reddedildi.',
                })
                continue
            if raw_val is None or (isinstance(raw_val, str) and raw_val.strip() == ''):
                continue
            is_ok, cleaned_val, err_msg = validate_sensitive_field_value(
                sec_name, key_name, raw_val, root_dir=abs_root
            )
            if not is_ok:
                field_errors.append({'field': dot_field, 'message': err_msg})
            elif cleaned_val:
                validated_updates.append((sec_name, key_name, cleaned_val))

    seen_clears = set()
    update_field_set = {f'{s}.{k}' for s, k, _ in validated_updates}
    for raw_clear in (clear_fields or []):
        token = str(raw_clear or '').strip()
        if not token or token in seen_clears:
            continue
        parts = token.split('.')
        if len(parts) != 2 or parts[0] not in SENSITIVE_ALLOWED_FIELDS or parts[1] not in SENSITIVE_ALLOWED_FIELDS[parts[0]]:
            field_errors.append({
                'field': token,
                'message': 'Temizlenecek alan adı beyaz listede bulunamadı.',
            })
            continue
        if token in update_field_set:
            continue
        seen_clears.add(token)
        validated_clears.append((parts[0], parts[1]))

    if field_errors:
        return {
            'ok': False,
            'status': 'validation_error',
            'message': 'Bazı alanlarda biçim veya güvenlik doğrulaması başarısız oldu; hedef dosya değiştirilmedi.',
            'fieldErrors': field_errors,
        }

    if not validated_updates and not validated_clears:
        return {
            'ok': False,
            'status': 'empty',
            'message': 'Enjekte edilecek en az bir hassas bilgi alanı doldurun veya temizlenecek kayıtlı alan seçin.',
            'fieldErrors': [],
        }

    with _LOCAL_CONFIG_WRITE_LOCK:
        if os.path.islink(local_path):
            return {
                'ok': False,
                'status': 'security_error',
                'message': f'Güvenlik hatası: {LOCAL_CONFIG_FILENAME} sembolik bağlantı olamaz.',
                'fieldErrors': [],
            }

        existing_local, local_err = _read_json_file_safe(local_path)
        if local_err:
            return {
                'ok': False,
                'status': 'error',
                'message': local_err,
                'fieldErrors': [],
            }

        if isinstance(existing_local, dict):
            target_doc = copy.deepcopy(existing_local)
        else:
            pub_data, pub_err = _read_json_file_safe(public_path)
            base_pub = pub_data.get('public') if (isinstance(pub_data, dict) and not pub_err) else None
            target_doc = build_local_config_document(public_section=base_pub)

        if not isinstance(target_doc.get('sensitive'), dict):
            target_doc['sensitive'] = copy.deepcopy(PUBLIC_SCHEMA_TEMPLATE['sensitive'])
            target_doc['sensitive']['_aciklama'] = LOCAL_FILE_DESCRIPTIONS['sensitive_aciklama']

        for sec_name, allowed_keys in SENSITIVE_ALLOWED_FIELDS.items():
            if not isinstance(target_doc['sensitive'].get(sec_name), dict):
                target_doc['sensitive'][sec_name] = copy.deepcopy(PUBLIC_SCHEMA_TEMPLATE['sensitive'][sec_name])
            for k in allowed_keys:
                target_doc['sensitive'][sec_name].setdefault(k, '')

        updated_paths = []
        for sec_name, key_name, cleaned_val in validated_updates:
            target_doc['sensitive'][sec_name][key_name] = cleaned_val
            updated_paths.append(f'sensitive.{sec_name}.{key_name}')

        cleared_paths = []
        for sec_name, key_name in validated_clears:
            target_doc['sensitive'][sec_name][key_name] = ''
            cleared_paths.append(f'sensitive.{sec_name}.{key_name}')

        try:
            _atomic_write_json(local_path, target_doc, file_mode=0o600)
        except OSError:
            return {
                'ok': False,
                'status': 'error',
                'message': f'{LOCAL_CONFIG_FILENAME} dosyasına güvenli yazım yapılamadı.',
                'fieldErrors': [],
            }

    parts_msg = []
    if updated_paths:
        parts_msg.append(f'{len(updated_paths)} hassas alan güvenli biçimde enjekte edildi')
    if cleared_paths:
        parts_msg.append(f'{len(cleared_paths)} kayıtlı alan temizlendi')
    summary_msg = (
        f"{LOCAL_CONFIG_FILENAME} (chmod 600, .gitignore korumalı) güncellendi: "
        + ' ve '.join(parts_msg)
        + '.'
    )

    return {
        'ok': True,
        'status': 'injected',
        'targetFile': LOCAL_CONFIG_FILENAME,
        'fileMode': '0600',
        'updatedFields': updated_paths,
        'clearedFields': cleared_paths,
        'message': summary_msg,
        'fieldErrors': [],
        'configStatus': get_automation_config_status(root_dir=abs_root),
    }


def _scan_public_payload_for_leaks(public_section, runtime_secrets=()):
    """Arındırılacak `public` verisinin içinde yanlışlıkla yazılmış sır olup olmadığını tarar."""
    serialized = json.dumps(public_section, ensure_ascii=False, indent=2)
    findings = scan_text_for_secrets(
        serialized,
        relpath=PUBLIC_CONFIG_FILENAME,
        runtime_secrets=runtime_secrets,
    )
    return findings


def sync_public_config_from_local(root_dir=ROOT_DIR, force=False, dry_run=False):
    """Yerel `otomasyon-ayarlari.yerel.json` içindeki hassas olmayan (`public`) ayarları
    deterministik ve sızıntısız biçimde GitHub'da takip edilen `otomasyon-ayarlari.json`
    dosyasına eşitler.

    Fail-closed garantisi:
    - Takip edilen `otomasyon-ayarlari.json` içinde dolu `sensitive` alan varsa DERHAL engeller.
    - Yerel `public` alanında herhangi bir sır kalıbı veya aktif gizli değer saptanırsa DERHAL engeller.
    - Takip edilen dosyaya `sensitive` bölümü daima boş (`""`) olarak yazılır.
    """
    public_path = get_public_config_path(root_dir)
    local_path = get_local_config_path(root_dir)

    tracked_data, tracked_err = _read_json_file_safe(public_path)
    if tracked_err:
        return {
            'ok': False,
            'status': 'error',
            'synced': False,
            'direction': 'none',
            'message': tracked_err,
            'findings': [],
        }

    # 1. Fail-closed kontrol: GitHub'da takip edilen dosyada kesinlikle dolu sensitive değer olamaz
    tracked_secret_findings = inspect_tracked_public_config_for_secrets(tracked_data, PUBLIC_CONFIG_FILENAME)
    if tracked_secret_findings:
        return {
            'ok': False,
            'status': 'secret_blocked',
            'synced': False,
            'direction': 'blocked',
            'message': tracked_secret_findings[0]['message'],
            'findings': tracked_secret_findings,
        }

    local_data, local_err = _read_json_file_safe(local_path)
    if local_err:
        return {
            'ok': False,
            'status': 'error',
            'synced': False,
            'direction': 'none',
            'message': local_err,
            'findings': [],
        }

    runtime_secrets = collect_runtime_secret_values(root_dir=root_dir)

    # Takip edilen dosya henüz yoksa varsayılan şemayla oluştur
    if tracked_data is None:
        seed_pub = local_data.get('public') if isinstance(local_data, dict) else None
        candidate_doc = build_tracked_public_document(seed_pub)
        leak_findings = _scan_public_payload_for_leaks(candidate_doc['public'], runtime_secrets=runtime_secrets)
        if leak_findings:
            return {
                'ok': False,
                'status': 'secret_blocked',
                'synced': False,
                'direction': 'blocked',
                'message': (
                    f'Güvenlik engeli: {PUBLIC_CONFIG_FILENAME} dosyasına yazılacak hassas olmayan '
                    f'alanda gizli bilgi tespit edildi (değer gizlendi: ***). İşlem durduruldu.'
                ),
                'findings': leak_findings,
            }
        if not dry_run:
            _atomic_write_json(public_path, candidate_doc, file_mode=0o644)
        return {
            'ok': True,
            'status': 'dry_run' if dry_run else 'synced',
            'synced': not dry_run,
            'wouldSync': True,
            'direction': 'init_public',
            'message': f'{PUBLIC_CONFIG_FILENAME} arındırılmış şema ile hazırlandı (hassas alanlar boş).',
            'findings': [],
        }

    # Takip edilen dosyanın `public` bölümünde yanlışlıkla yazılmış sır varsa engelle
    tracked_pub_leaks = _scan_public_payload_for_leaks(tracked_data.get('public', {}), runtime_secrets=runtime_secrets)
    if tracked_pub_leaks:
        return {
            'ok': False,
            'status': 'secret_blocked',
            'synced': False,
            'direction': 'blocked',
            'message': (
                f'Güvenlik engeli: {PUBLIC_CONFIG_FILENAME} içindeki public bölümünde hassas '
                f'bilgi tespit edildi (değer gizlendi: ***). Lütfen gizli değeri {LOCAL_CONFIG_FILENAME} '
                f'dosyasının sensitive bölümüne taşıyın.'
            ),
            'findings': tracked_pub_leaks,
        }

    if local_data is None or not isinstance(local_data.get('public'), dict) or not local_data.get('public'):
        return {
            'ok': True,
            'status': 'noop',
            'synced': False,
            'wouldSync': False,
            'direction': 'none',
            'message': f'{PUBLIC_CONFIG_FILENAME} güncel; yerel public farkı yok.',
            'findings': [],
        }

    tracked_doc_norm = build_tracked_public_document(tracked_data.get('public'))
    local_merged_pub = _sanitize_public_section(local_data.get('public'), tracked_doc_norm['public'])
    candidate_doc = build_tracked_public_document(local_merged_pub)

    if candidate_doc['public'] == tracked_doc_norm['public']:
        return {
            'ok': True,
            'status': 'noop',
            'synced': False,
            'wouldSync': False,
            'direction': 'none',
            'message': f'{PUBLIC_CONFIG_FILENAME} zaten güncel (hassas alanlar boş ve korumalı).',
            'findings': [],
        }

    # Çift yönlü zaman damgası koruması: yerel dosya daha yeni veya force=True ise local -> tracked
    tracked_mtime = os.stat(public_path).st_mtime_ns
    local_mtime = os.stat(local_path).st_mtime_ns

    if force or local_mtime >= tracked_mtime:
        leak_findings = _scan_public_payload_for_leaks(candidate_doc['public'], runtime_secrets=runtime_secrets)
        if leak_findings:
            return {
                'ok': False,
                'status': 'secret_blocked',
                'synced': False,
                'direction': 'blocked',
                'message': (
                    f'Güvenlik engeli: {LOCAL_CONFIG_FILENAME} dosyasının \'public\' bölümünde '
                    f'hassas bilgi/belirteç tespit edildi (değer gizlendi: ***). '
                    f'Gizli bilgileri yalnızca \'sensitive\' bölümüne yazın; GitHub senkronu durduruldu.'
                ),
                'findings': leak_findings,
            }
        if not dry_run:
            _atomic_write_json(public_path, candidate_doc, file_mode=0o644)
        return {
            'ok': True,
            'status': 'dry_run' if dry_run else 'synced',
            'synced': not dry_run,
            'wouldSync': True,
            'direction': 'local_to_public',
            'message': (
                f'Hassas olmayan ayarlar {LOCAL_CONFIG_FILENAME} -> {PUBLIC_CONFIG_FILENAME} '
                f'dosyasına arındırılarak ' + ('senkronize edilecek (deneme).' if dry_run else 'senkronize edildi (sensitive alanı boş korundu).')
            ),
            'findings': [],
        }

    # Takip edilen dosya (örn. git pull veya doğrudan düzenleme) yerel dosyadan daha yeniyse
    # takip edilen `public` korunur ve yerel dosyanın `public` görünümü güncellenir (sensitive korunur).
    if not dry_run:
        refreshed_local = build_local_config_document(
            public_section=tracked_doc_norm['public'],
            sensitive_section=local_data.get('sensitive'),
        )
        _atomic_write_json(local_path, refreshed_local, file_mode=0o600)
    return {
        'ok': True,
        'status': 'dry_run' if dry_run else 'synced',
        'synced': not dry_run,
        'wouldSync': True,
        'direction': 'public_to_local',
        'message': (
            f'Güncel kamusal ayarlar {PUBLIC_CONFIG_FILENAME} -> {LOCAL_CONFIG_FILENAME} '
            f'yerel görünümüne yansıtıldı (yerel hassas alanlar korundu).'
        ),
        'findings': [],
    }


def load_effective_automation_config(root_dir=ROOT_DIR, env_file=None):
    """Tüm katmanları birleştirerek otomasyonun aktif çalışma yapılandırmasını döndürür.

    Öncelik (yüksekten düşüğe):
    1. Süreç ortam değişkenleri (`os.environ`)
    2. Yerel gizli yapılandırma (`otomasyon-ayarlari.yerel.json`)
    3. Geriye dönük uyumlu `.env` / `--env-file`
    4. GitHub'da takip edilen kamusal yapılandırma (`otomasyon-ayarlari.json`)
    5. Şema varsayılanları
    """
    public_path = get_public_config_path(root_dir)
    local_path = get_local_config_path(root_dir)

    tracked_data, tracked_err = _read_json_file_safe(public_path)
    local_data, local_err = _read_json_file_safe(local_path)

    security_findings = []
    if isinstance(tracked_data, dict):
        security_findings.extend(inspect_tracked_public_config_for_secrets(tracked_data, PUBLIC_CONFIG_FILENAME))

    # Geriye dönük uyumlu .env yükleme
    legacy_env = {}
    legacy_env_source = ''
    env_candidates = [env_file] if env_file else [os.path.join(root_dir, f) for f in LEGACY_ENV_FILES]
    for path in env_candidates:
        if not path:
            continue
        parsed = read_legacy_env_file(path)
        if parsed:
            for k, v in parsed.items():
                if k not in legacy_env and v != '':
                    legacy_env[k] = v
            if not legacy_env_source:
                legacy_env_source = os.path.basename(path)

    # 1. Public katmanı birleştir: varsayılan -> tracked -> legacy .env -> local (eğer daha yeni) -> os.environ
    effective_public = copy.deepcopy(PUBLIC_SCHEMA_TEMPLATE['public'])
    sources = []

    if isinstance(tracked_data, dict) and isinstance(tracked_data.get('public'), dict):
        effective_public = _sanitize_public_section(tracked_data['public'], effective_public)
        sources.append(PUBLIC_CONFIG_FILENAME)

    # Legacy .env (varsa)
    if legacy_env:
        sources.append(legacy_env_source)
        for (sec, key), env_keys, val_type in PUBLIC_ENV_MAPPING:
            for ek in env_keys:
                if ek in legacy_env and legacy_env[ek] != '':
                    raw_v = legacy_env[ek]
                    if val_type == 'bool':
                        effective_public[sec][key] = _parse_bool(raw_v, effective_public[sec][key])
                    elif val_type == 'int':
                        min_v, max_v = (1, MAX_EDITOR_REQUEST_MB_CAP) if key == 'editorMaxRequestMb' else ((1, 65535) if key == 'sshPort' else (1, 5 * 1024 * 1024))
                        effective_public[sec][key] = _parse_int(raw_v, effective_public[sec][key], min_v, max_v)
                    else:
                        effective_public[sec][key] = _strip_ctrl(raw_v)
                    break

    # Local public (eğer local dosyada tanımlı ve tracked dosyadan eski değilse)
    local_has_file = os.path.isfile(local_path) and not os.path.islink(local_path)
    local_perms_ok = True
    if local_has_file:
        try:
            mode = stat.S_IMODE(os.stat(local_path).st_mode)
            local_perms_ok = (mode & 0o077) == 0
        except OSError:
            local_perms_ok = False

    if isinstance(local_data, dict):
        sources.append(LOCAL_CONFIG_FILENAME)
        if isinstance(local_data.get('public'), dict) and local_data.get('public'):
            use_local_public = True
            if os.path.isfile(public_path) and os.path.isfile(local_path):
                try:
                    use_local_public = os.stat(local_path).st_mtime_ns >= os.stat(public_path).st_mtime_ns
                except OSError:
                    use_local_public = True
            if use_local_public:
                effective_public = _sanitize_public_section(local_data['public'], effective_public)

    # Süreç ortam değişkenleri en yüksek öncelik (CI / systemd / izole testler)
    env_used = False
    for (sec, key), env_keys, val_type in PUBLIC_ENV_MAPPING:
        for ek in env_keys:
            env_v = os.environ.get(ek)
            if env_v is not None and _strip_ctrl(env_v) != '':
                env_used = True
                if val_type == 'bool':
                    effective_public[sec][key] = _parse_bool(env_v, effective_public[sec][key])
                elif val_type == 'int':
                    min_v, max_v = (1, MAX_EDITOR_REQUEST_MB_CAP) if key == 'editorMaxRequestMb' else ((1, 65535) if key == 'sshPort' else (1, 5 * 1024 * 1024))
                    effective_public[sec][key] = _parse_int(env_v, effective_public[sec][key], min_v, max_v)
                else:
                    effective_public[sec][key] = _strip_ctrl(env_v)
                break

    # 2. Sensitive katmanı birleştir: legacy .env -> local -> os.environ (ASLA tracked dosyadan okunmaz!)
    effective_sensitive = {
        'serverDeploy': {
            'sshHost': '',
            'sshKeyPath': '',
            'sshKnownHosts': '',
            'agentUrl': '',
            'deployToken': '',
            'localWebRoot': '',
        },
        'cloudflare': {
            'zoneId': '',
            'apiToken': '',
        },
        'githubSync': {
            'token': '',
            'sshKeyPath': '',
            'sshKnownHosts': '',
        },
    }

    # Legacy .env sırları
    for (sec, key), env_keys in SENSITIVE_ENV_MAPPING:
        for ek in env_keys:
            raw_v = _strip_ctrl(legacy_env.get(ek, ''))
            if raw_v and not is_placeholder_value(raw_v):
                effective_sensitive[sec][key] = raw_v
                break

    # Yerel otomasyon-ayarlari.yerel.json sırları (öncelikli dosya kaynağı)
    if isinstance(local_data, dict):
        local_sens = _extract_clean_sensitive_section(local_data)
        for sec, fields in local_sens.items():
            for key, val in fields.items():
                if val:
                    effective_sensitive[sec][key] = val

    # Süreç ortam değişkenleri en yüksek öncelik
    for (sec, key), env_keys in SENSITIVE_ENV_MAPPING:
        for ek in env_keys:
            raw_v = _strip_ctrl(os.environ.get(ek, ''))
            if raw_v and not is_placeholder_value(raw_v):
                effective_sensitive[sec][key] = raw_v
                env_used = True
                break

    if env_used:
        sources.insert(0, 'env')

    # Çalışma zamanı sır parmak izleri (yalnız sızıntı engelleme ve maskeleme için)
    runtime_secrets = collect_runtime_secret_values(root_dir=root_dir, env_file=env_file)

    # Takip edilen `public` alanında da sır sızıntısı varsa fail-closed bildir
    if isinstance(tracked_data, dict):
        pub_leaks = _scan_public_payload_for_leaks(tracked_data.get('public', {}), runtime_secrets=runtime_secrets)
        for item in pub_leaks:
            security_findings.append({
                'path': PUBLIC_CONFIG_FILENAME,
                'field': 'public',
                'line': item.get('line', 0),
                'rule': item.get('rule', 'RULE_RUNTIME_SECRET_LEAK'),
                'message': (
                    f'Güvenlik engeli: {PUBLIC_CONFIG_FILENAME} içindeki public bölümünde gizli değer '
                    f'tespit edildi (kural: {item.get("rule")}, değer gizlendi: ***).'
                ),
            })

    config_errors = []
    if tracked_err:
        config_errors.append(tracked_err)
    if local_err:
        config_errors.append(local_err)

    return {
        'ok': (not security_findings) and (not config_errors),
        'schema': SCHEMA_VERSION,
        'rootDir': os.path.abspath(root_dir),
        'publicConfigFile': PUBLIC_CONFIG_FILENAME,
        'localConfigFile': LOCAL_CONFIG_FILENAME,
        'hasPublicConfigFile': os.path.isfile(public_path) and not os.path.islink(public_path),
        'hasLocalConfigFile': local_has_file,
        'localConfigPermsOk': local_perms_ok,
        'configSources': sources,
        'configSourceLabel': '+'.join(sources) if sources else 'defaults',
        'configErrors': config_errors,
        'securityFindings': security_findings,
        'public': effective_public,
        'sensitive': effective_sensitive,
        'runtimeSecrets': runtime_secrets,
    }


def build_flat_env_overlay(root_dir=ROOT_DIR, env_file=None):
    """Mevcut modüllerin (`publish_pipeline.py`, `cloudflare_purge.py`, `github_sync.py`)
    tek doğruluk kaynağı üzerinden okuyabilmesi için birleşik `KEY -> VALUE` sözlüğü üretir.

    Öncelik: `otomasyon-ayarlari.yerel.json` > legacy `.env` > `otomasyon-ayarlari.json`.
    (Çağıran modüller `os.environ` önceliğini ayrıca korur.)
    """
    cfg = load_effective_automation_config(root_dir=root_dir, env_file=env_file)
    pub = cfg['public']
    sens = cfg['sensitive']

    def _b(val):
        return 'true' if bool(val) else 'false'

    overlay = {
        'SITE_DOMAIN': str(pub['site']['domain']),
        'SITE_PUBLIC_URL': str(pub['site']['publicUrl']),
        'SITE_OUTPUT_DIR': str(pub['site']['outputDir']),
        'EDITOR_MAX_REQUEST_MB': str(pub['site']['editorMaxRequestMb']),
        'DEPLOY_METHOD': str(pub['serverDeploy']['method']),
        'DEPLOY_SSH_USER': str(pub['serverDeploy']['sshUser']),
        'DEPLOY_SSH_PORT': str(pub['serverDeploy']['sshPort']),
        'DEPLOY_WEB_ROOT': str(pub['serverDeploy']['webRoot']),
        'DEPLOY_SSH_HOST': str(sens['serverDeploy']['sshHost']),
        'DEPLOY_SSH_KEY_PATH': str(sens['serverDeploy']['sshKeyPath']),
        'DEPLOY_SSH_KNOWN_HOSTS': str(sens['serverDeploy']['sshKnownHosts']),
        'DEPLOY_AGENT_URL': str(sens['serverDeploy']['agentUrl']),
        'DEPLOY_TOKEN': str(sens['serverDeploy']['deployToken']),
        'DEPLOY_LOCAL_WEB_ROOT': str(sens['serverDeploy']['localWebRoot']),
        'CLOUDFLARE_ZONE_ID': str(sens['cloudflare']['zoneId']),
        'CLOUDFLARE_API_TOKEN': str(sens['cloudflare']['apiToken']),
        'CLOUDFLARE_AUTO_PURGE_ON_EXPORT': _b(pub['cloudflare']['autoPurgeOnExport']),
        'CLOUDFLARE_PURGE_ON_PUBLISH': _b(pub['cloudflare']['purgeOnPublish']),
        'GITHUB_SYNC_ENABLED': _b(pub['githubSync']['enabled']),
        'GITHUB_SYNC_MODE': str(pub['githubSync']['mode']),
        'GITHUB_SYNC_AUTO_ON_EXPORT': _b(pub['githubSync']['autoSyncOnExport']),
        'GITHUB_SYNC_REMOTE_TRIGGER': _b(pub['githubSync']['remoteTrigger']),
        'GITHUB_SYNC_SERVICE': str(pub['githubSync']['serviceUnit']),
        'GITHUB_SYNC_SITE_DOMAIN': str(pub['site']['domain']),
        'GITHUB_SYNC_SITE_TITLE': str(pub['site']['title']),
        'GITHUB_SYNC_REMOTE_URL': str(pub['githubSync']['remoteUrl']),
        'GITHUB_PUBLIC_REPO_URL': str(pub['githubSync']['publicRepoUrl']),
        'GITHUB_SYNC_BRANCH': str(pub['githubSync']['branch']),
        'GITHUB_SYNC_TOKEN': str(sens['githubSync']['token']),
        'GITHUB_SYNC_SSH_KEY_PATH': str(sens['githubSync']['sshKeyPath']),
        'GITHUB_SYNC_SSH_KNOWN_HOSTS': str(sens['githubSync']['sshKnownHosts']),
        'GITHUB_SYNC_GIT_AUTHOR_NAME': str(pub['githubSync']['gitAuthorName']),
        'GITHUB_SYNC_GIT_AUTHOR_EMAIL': str(pub['githubSync']['gitAuthorEmail']),
        'GITHUB_SYNC_AUTO_TAG': _b(pub['githubSync'].get('autoTagReleases', True)),
        'GITHUB_SYNC_CHANGELOG_FILE': str(pub['githubSync']['changelogFile']),
        'GITHUB_SYNC_CHANGELOG_ARCHIVE_DIR': str(pub['githubSync']['changelogArchiveDir']),
        'GITHUB_SYNC_CHANGELOG_MAX_BYTES': str(pub['githubSync']['changelogMaxBytes']),
        'GITHUB_SYNC_LOCK_TIMEOUT': str(pub['githubSync']['lockTimeoutSeconds']),
        'GITHUB_SYNC_INCLUDE_README': _b(pub['githubSync']['includeReadme']),
        'GITHUB_REPO_DESCRIPTION_TEMPLATE': str(pub['githubSync'].get('repoDescriptionTemplate', '')),
        'PUBLISH_SYNC_PUBLIC_CONFIG': _b(pub['publishOptions'].get('syncPublicConfigOnPublish', True)),
        'PUBLISH_REQUIRE_SECRET_GUARD': _b(pub['publishOptions'].get('requireSecretGuard', True)),
        'PUBLISH_AUTO_BUMP_PATCH': _b(pub['publishOptions'].get('autoBumpPatchIfNoChangelog', True)),
        'PUBLISH_SYNC_REPO_PROTECTION': _b(pub['publishOptions'].get('syncRepoProtectionOnPublish', False)),
        'PUBLISH_SYNC_REPO_METADATA': _b(pub['publishOptions'].get('syncRepoMetadataOnPublish', True)),
    }
    return overlay, cfg


def _validate_public_remote_url(raw_val):
    cleaned = _strip_ctrl(raw_val)
    if not cleaned:
        return False, '', 'Uzak depo adresi boş olamaz.'
    if len(cleaned) > 300 or any(ch.isspace() for ch in cleaned) or cleaned.startswith('-'):
        return False, '', 'Uzak depo adresi boşluk, kontrol karakteri veya tire öneki içeremez.'
    if '@' in cleaned and '://' not in cleaned:
        user_part = cleaned.split('@', 1)[0]
        if ':' in user_part:
            return False, '', 'Güvenlik engeli: Uzak depo adresinde gömülü parola/token bulunamaz.'
        if not SSH_SCP_REMOTE_RE.match(cleaned):
            return False, '', 'Geçerli bir SSH uzak depo adresi girin (ör. git@github.com:sahip/depo.git).'
        return True, cleaned, ''
    try:
        parsed = urlparse(cleaned)
    except ValueError:
        return False, '', 'Uzak depo URL biçimi geçersiz.'
    scheme = (parsed.scheme or '').lower()
    if scheme not in ('https', 'ssh'):
        return False, '', 'Uzak depo adresi yalnızca https:// veya ssh:// (ya da git@...) biçiminde olabilir.'
    if parsed.password or (scheme == 'https' and parsed.username):
        return False, '', 'Güvenlik engeli: Uzak depo URL içinde kullanıcı adı/parola/token yer alamaz.'
    if not parsed.hostname or not parsed.path or parsed.path == '/':
        return False, '', 'Uzak depo adresi geçerli alan adı ve depo yolu içermelidir.'
    return True, cleaned, ''


def validate_public_field_value(section, key, raw_value):
    """Tek bir kamusal otomasyon alanını doğrular (hassas alanlar kabul edilmez)."""
    if section not in PUBLIC_EDITABLE_FIELDS or key not in PUBLIC_EDITABLE_FIELDS[section]:
        return False, None, 'Desteklenmeyen kamusal yapılandırma alanı.'

    bool_fields = {
        ('cloudflare', 'autoPurgeOnExport'),
        ('cloudflare', 'purgeOnPublish'),
        ('githubSync', 'enabled'),
        ('githubSync', 'autoSyncOnExport'),
        ('githubSync', 'remoteTrigger'),
        ('githubSync', 'autoTagReleases'),
        ('githubSync', 'includeReadme'),
        ('publishOptions', 'syncPublicConfigOnPublish'),
        ('publishOptions', 'requireSecretGuard'),
        ('publishOptions', 'autoBumpPatchIfNoChangelog'),
        ('publishOptions', 'syncRepoProtectionOnPublish'),
        ('publishOptions', 'syncRepoMetadataOnPublish'),
    }
    if (section, key) in bool_fields:
        if isinstance(raw_value, bool):
            return True, raw_value, ''
        if isinstance(raw_value, str) and _strip_ctrl(raw_value).lower() in (TRUE_STRINGS | FALSE_STRINGS):
            return True, _parse_bool(raw_value, False), ''
        return False, None, 'Bu alan yalnızca açık (true) veya kapalı (false) değeri alabilir.'

    if (section, key) == ('site', 'editorMaxRequestMb'):
        if isinstance(raw_value, bool):
            return False, None, 'Maksimum istek boyutu tam sayı olmalıdır.'
        try:
            num = int(str(raw_value).strip())
        except (TypeError, ValueError):
            return False, None, 'Maksimum istek boyutu tam sayı (1–100 MB) olmalıdır.'
        if num < 1 or num > MAX_EDITOR_REQUEST_MB_CAP:
            return False, None, f'Maksimum istek boyutu 1 ile {MAX_EDITOR_REQUEST_MB_CAP} MB arasında olmalıdır.'
        return True, num, ''

    if (section, key) == ('serverDeploy', 'sshPort'):
        if isinstance(raw_value, bool):
            return False, None, 'SSH portu tam sayı olmalıdır.'
        try:
            port_num = int(str(raw_value).strip())
        except (TypeError, ValueError):
            return False, None, 'SSH portu 1–65535 arası tam sayı olmalıdır.'
        if port_num < 1 or port_num > 65535:
            return False, None, 'SSH portu 1 ile 65535 arasında olmalıdır.'
        return True, port_num, ''

    if not isinstance(raw_value, str):
        return False, None, 'Alan değeri metin biçiminde olmalıdır.'
    if any(ch in raw_value for ch in ('\r', '\n', '\x00')):
        return False, None, 'Değer satır sonu veya kontrol karakteri içeremez.'
    cleaned = _strip_ctrl(raw_value)
    if len(cleaned) > 300:
        return False, None, 'Değer en fazla 300 karakter olabilir.'

    if (section, key) == ('serverDeploy', 'method'):
        low = cleaned.lower()
        if low not in ALLOWED_DEPLOY_METHODS:
            return False, None, 'Sunucu dağıtım yöntemi yalnızca auto, ssh_rsync, http_agent, local_copy veya none olabilir.'
        return True, low, ''

    if (section, key) == ('serverDeploy', 'sshUser'):
        if not cleaned or not SAFE_SSH_USER_RE.match(cleaned):
            return False, None, 'SSH kullanıcı adı yalnızca harf, rakam, nokta, alt çizgi ve tire içerebilir (1–64 karakter).'
        return True, cleaned, ''

    if (section, key) == ('serverDeploy', 'webRoot'):
        if (
            not cleaned
            or not SAFE_WEB_ROOT_RE.match(cleaned)
            or '..' in cleaned.split('/')
            or (cleaned.rstrip('/') or '/') in FORBIDDEN_LOCAL_WEB_ROOTS
        ):
            return False, None, 'Sunucu web kökü /var/www/... gibi güvenli bir mutlak POSIX dizin yolu olmalıdır.'
        return True, cleaned, ''

    if (section, key) == ('githubSync', 'mode'):
        low = cleaned.lower()
        if low not in ALLOWED_SYNC_MODES:
            return False, None, 'GitHub senkron modu yalnızca project veya static-site olabilir.'
        return True, low, ''

    if (section, key) == ('githubSync', 'remoteUrl'):
        return _validate_public_remote_url(cleaned)

    if (section, key) == ('githubSync', 'publicRepoUrl'):
        if not cleaned:
            return True, '', ''
        ok_u, clean_u, err_u = _validate_public_remote_url(cleaned)
        if not ok_u or not clean_u.startswith('https://'):
            return False, None, err_u or 'Herkese açık depo URL adresi https:// ile başlamalıdır.'
        return True, clean_u, ''

    if (section, key) == ('githubSync', 'branch'):
        if not cleaned or cleaned.startswith('-') or '..' in cleaned or not SAFE_BRANCH_RE.match(cleaned):
            return False, None, 'Git dal adı geçersiz karakter içeriyor (ör. main veya static-site).'
        return True, cleaned, ''

    if (section, key) == ('site', 'outputDir'):
        clean_out = cleaned.strip('/')
        if not clean_out or '..' in clean_out or '/' in clean_out or SHELL_META_RE.search(clean_out):
            return False, None, 'Çıktı dizini yalnızca tek katmanlı güvenli bir klasör adı olabilir (ör. son-hal).'
        return True, clean_out, ''

    if (section, key) == ('site', 'publicUrl'):
        if not cleaned.startswith('https://') or any(ch.isspace() for ch in cleaned):
            return False, None, 'Kamusal site URL adresi https:// ile başlamalıdır.'
        return True, cleaned, ''

    if (section, key) == ('site', 'domain'):
        if not cleaned or not re.match(r'^[a-zA-Z0-9.-]{3,180}$', cleaned) or '..' in cleaned:
            return False, None, 'Geçerli bir alan adı girin (ör. salihberatyercel.info.tr).'
        return True, cleaned.lower(), ''

    if (section, key) == ('githubSync', 'repoDescriptionTemplate'):
        return True, cleaned[:350], ''

    if not cleaned:
        return False, None, 'Bu alan boş bırakılamaz.'
    return True, cleaned, ''


def update_public_automation_config(root_dir=ROOT_DIR, updates=None):
    """Yalnızca kamusal (`public`) otomasyon ayarlarını doğrulayıp sızıntı kapısından geçirerek
    `otomasyon-ayarlari.json` dosyasına atomik olarak yazar (`sensitive` bölümü ASLA yazılamaz).

    Varsa yerel `otomasyon-ayarlari.yerel.json` dosyasının yalnızca `public` aynasını
    (mevcut `sensitive` değerlerini ve `0600` izinlerini koruyarak) eşzamanlı günceller.
    """
    abs_root = os.path.realpath(os.path.abspath(root_dir))
    public_path = os.path.join(abs_root, PUBLIC_CONFIG_FILENAME)
    local_path = os.path.join(abs_root, LOCAL_CONFIG_FILENAME)

    if not isinstance(updates, dict) or not updates:
        return {
            'ok': False,
            'status': 'validation_error',
            'message': 'Güncellenecek kamusal ayar nesnesi boş veya geçersiz.',
            'fieldErrors': [],
        }

    if 'sensitive' in updates:
        return {
            'ok': False,
            'status': 'security_error',
            'message': (
                f'Güvenlik engeli: Hassas alanlar {PUBLIC_CONFIG_FILENAME} dosyasına yazılamaz. '
                'Gizli anahtar ve belirteçler için yalnızca "Hassas Bilgiler" sayfasını kullanın.'
            ),
            'fieldErrors': [{'field': 'sensitive', 'message': 'Hassas alan kamusal ayar uç noktasında reddedildi.'}],
        }

    # İsteğe bağlı olarak `{ "public": { ... } }` veya doğrudan `{ "serverDeploy": { ... } }` kabul et
    src_updates = updates.get('public') if (len(updates) == 1 and isinstance(updates.get('public'), dict)) else updates

    field_errors = []
    validated_changes = []
    for sec_name, sec_payload in src_updates.items():
        if sec_name not in PUBLIC_EDITABLE_FIELDS:
            field_errors.append({
                'field': str(sec_name),
                'message': 'Bilinmeyen veya yalnızca yerel/hassas olan bölüm reddedildi.',
            })
            continue
        if not isinstance(sec_payload, dict):
            field_errors.append({'field': sec_name, 'message': 'Bölüm verisi JSON nesnesi olmalıdır.'})
            continue
        for key_name, raw_val in sec_payload.items():
            dot_field = f'{sec_name}.{key_name}'
            if key_name not in PUBLIC_EDITABLE_FIELDS[sec_name]:
                field_errors.append({'field': dot_field, 'message': 'Desteklenmeyen kamusal ayar alanı reddedildi.'})
                continue
            ok_v, clean_v, err_v = validate_public_field_value(sec_name, key_name, raw_val)
            if not ok_v:
                field_errors.append({'field': dot_field, 'message': err_v})
            else:
                validated_changes.append((sec_name, key_name, clean_v))

    if field_errors:
        return {
            'ok': False,
            'status': 'validation_error',
            'message': 'Bazı kamusal ayar alanlarında doğrulama hatası var; dosya değiştirilmedi.',
            'fieldErrors': field_errors,
        }

    if not validated_changes:
        return {
            'ok': False,
            'status': 'empty',
            'message': 'Güncellenecek en az bir kamusal ayar alanı gönderin.',
            'fieldErrors': [],
        }

    with _LOCAL_CONFIG_WRITE_LOCK:
        if os.path.islink(public_path):
            return {
                'ok': False,
                'status': 'security_error',
                'message': f'Güvenlik hatası: {PUBLIC_CONFIG_FILENAME} sembolik bağlantı olamaz.',
                'fieldErrors': [],
            }
        tracked_data, tracked_err = _read_json_file_safe(public_path)
        if tracked_err:
            return {
                'ok': False,
                'status': 'error',
                'message': tracked_err,
                'fieldErrors': [],
            }
        if isinstance(tracked_data, dict):
            existing_sec_hits = inspect_tracked_public_config_for_secrets(tracked_data, PUBLIC_CONFIG_FILENAME)
            if existing_sec_hits:
                return {
                    'ok': False,
                    'status': 'secret_blocked',
                    'message': existing_sec_hits[0]['message'],
                    'fieldErrors': [],
                }

        base_pub = tracked_data.get('public') if isinstance(tracked_data, dict) else None
        candidate_doc = build_tracked_public_document(base_pub)
        updated_paths = []
        for sec_name, key_name, clean_v in validated_changes:
            candidate_doc['public'][sec_name][key_name] = clean_v
            updated_paths.append(f'public.{sec_name}.{key_name}')

        # Fail-closed sır taraması: kamusal alana yanlışlıkla yapıştırılan token/IP/anahtarları engelle
        runtime_secrets = collect_runtime_secret_values(root_dir=abs_root)
        leak_findings = _scan_public_payload_for_leaks(candidate_doc['public'], runtime_secrets=runtime_secrets)
        if leak_findings:
            return {
                'ok': False,
                'status': 'secret_blocked',
                'message': (
                    f'Güvenlik engeli: Kamusal ayar alanlarına gizli bilgi, token veya özel ağ IP adresi '
                    f'yazılamaz (değer gizlendi: ***). Gizli bilgileri yalnızca "Hassas Bilgiler" sayfasına girin.'
                ),
                'fieldErrors': [],
            }

        try:
            _atomic_write_json(public_path, candidate_doc, file_mode=0o644)
            # Yerel gizli dosya varsa yalnız public görünümünü eşitle; sensitive alanları ve 0600 iznini koru
            if os.path.isfile(local_path) and not os.path.islink(local_path):
                local_data, local_err = _read_json_file_safe(local_path)
                if isinstance(local_data, dict) and not local_err:
                    refreshed_local = build_local_config_document(
                        public_section=candidate_doc['public'],
                        sensitive_section=local_data.get('sensitive'),
                    )
                    _atomic_write_json(local_path, refreshed_local, file_mode=0o600)
        except OSError:
            return {
                'ok': False,
                'status': 'error',
                'message': f'{PUBLIC_CONFIG_FILENAME} dosyasına güvenli yazım yapılamadı.',
                'fieldErrors': [],
            }

    return {
        'ok': True,
        'status': 'updated',
        'targetFile': PUBLIC_CONFIG_FILENAME,
        'updatedFields': updated_paths,
        'message': (
            f'{PUBLIC_CONFIG_FILENAME} güvenli biçimde güncellendi ({len(updated_paths)} kamusal alan; '
            'hassas bölüm boş korundu).'
        ),
        'fieldErrors': [],
        'configStatus': get_automation_config_status(root_dir=abs_root),
    }


def get_automation_config_status(root_dir=ROOT_DIR, env_file=None):
    """Tarayıcı arayüzü ve CLI için SIFIR GİZLİ DEĞER içeren güvenli yapılandırma durumu döndürür."""
    cfg = load_effective_automation_config(root_dir=root_dir, env_file=env_file)
    pub = cfg['public']
    sens = cfg['sensitive']

    has_ssh_host = bool(sens['serverDeploy']['sshHost'])
    has_ssh_key = bool(sens['serverDeploy']['sshKeyPath'])
    has_ssh_known_hosts = bool(sens['serverDeploy']['sshKnownHosts'])
    has_agent_url = bool(sens['serverDeploy']['agentUrl'])
    has_deploy_cred = bool(sens['serverDeploy']['deployToken'])
    has_local_web_root = bool(sens['serverDeploy']['localWebRoot'])
    has_server_target = has_ssh_host or has_agent_url or has_local_web_root

    has_cf_zone = bool(sens['cloudflare']['zoneId'])
    has_cf_cred = bool(sens['cloudflare']['apiToken'])
    has_cf_complete = has_cf_zone and has_cf_cred

    has_gh_cred = bool(sens['githubSync']['token'])
    has_gh_ssh_key = bool(sens['githubSync']['sshKeyPath'])
    has_gh_known_hosts = bool(sens['githubSync']['sshKnownHosts'])
    has_gh_auth = has_gh_cred or has_gh_ssh_key

    # Her alanın sır değerini açığa çıkarmadan yalnızca kaynak bilgisini (local / env / legacy_env) belirle
    local_data_for_src, _ = _read_json_file_safe(get_local_config_path(root_dir))
    local_sens_for_src = _extract_clean_sensitive_section(local_data_for_src) if isinstance(local_data_for_src, dict) else {}
    sensitive_field_sources = {}
    for (sec_name, key_name), env_keys in SENSITIVE_ENV_MAPPING:
        dot_id = f'{sec_name}.{key_name}'
        src_label = ''
        if any(_strip_ctrl(os.environ.get(ek, '')) and not is_placeholder_value(os.environ.get(ek, '')) for ek in env_keys):
            src_label = 'env'
        elif local_sens_for_src.get(sec_name, {}).get(key_name):
            src_label = 'local'
        elif sens.get(sec_name, {}).get(key_name):
            src_label = 'legacy_env'
        sensitive_field_sources[dot_id] = src_label

    missing_fields = []
    if not cfg['hasLocalConfigFile']:
        missing_fields.append({
            'file': LOCAL_CONFIG_FILENAME,
            'field': '(dosya)',
            'severity': 'info',
            'guidance': (
                f'Yerel gizli dosya ({LOCAL_CONFIG_FILENAME}) henüz oluşturulmamış. '
                'Editör başlangıcında veya "Yerel Dosyayı Oluştur" / `python3 automation_config.py --init` ile oluşturulur.'
            ),
        })
    elif not cfg['localConfigPermsOk']:
        missing_fields.append({
            'file': LOCAL_CONFIG_FILENAME,
            'field': 'dosya izni (chmod 600)',
            'severity': 'warning',
            'guidance': f'{LOCAL_CONFIG_FILENAME} dosya izinleri sıkılaştırılmalıdır (`chmod 600 {LOCAL_CONFIG_FILENAME}`).',
        })

    if not has_server_target:
        missing_fields.append({
            'file': LOCAL_CONFIG_FILENAME,
            'field': 'sensitive.serverDeploy.sshHost (veya agentUrl / localWebRoot)',
            'severity': 'warning',
            'guidance': (
                f'Canlı sunucuya otomatik aktarım için {LOCAL_CONFIG_FILENAME} dosyasında '
                'sunucu IP/alan adını (`sensitive.serverDeploy.sshHost`), özel deploy uç noktasını (`agentUrl`) '
                'veya yerel web kökünü (`localWebRoot`) doldurun.'
            ),
        })

    if not has_cf_complete:
        cf_missing = []
        if not has_cf_zone:
            cf_missing.append('sensitive.cloudflare.zoneId')
        if not has_cf_cred:
            cf_missing.append('sensitive.cloudflare.apiToken')
        missing_fields.append({
            'file': LOCAL_CONFIG_FILENAME,
            'field': ', '.join(cf_missing),
            'severity': 'info',
            'guidance': (
                f'Cloudflare kenar önbelleğini otomatik temizlemek için {LOCAL_CONFIG_FILENAME} dosyasında '
                f"{', '.join(cf_missing)} alanlarını doldurun (isteğe bağlı)."
            ),
        })

    if pub['githubSync']['enabled'] and not has_gh_auth:
        missing_fields.append({
            'file': LOCAL_CONFIG_FILENAME,
            'field': 'sensitive.githubSync.token (veya sshKeyPath)',
            'severity': 'warning',
            'guidance': (
                f'GitHub\'a otomatik yükleme için {LOCAL_CONFIG_FILENAME} dosyasında '
                'Fine-Grained PAT belirtecinizi (`sensitive.githubSync.token`) veya proje dışı '
                '0600 SSH Deploy Key yolunuzu (`sensitive.githubSync.sshKeyPath`) girip kaydedin.'
            ),
        })

    if (
        pub['githubSync']['enabled']
        and pub['githubSync'].get('remoteTrigger')
        and pub['githubSync'].get('mode') == 'project'
        and pub['githubSync'].get('branch') == 'main'
    ):
        missing_fields.append({
            'file': PUBLIC_CONFIG_FILENAME,
            'field': 'public.githubSync.remoteTrigger / branch',
            'severity': 'warning',
            'guidance': (
                'Tek-yazıcı kuralı uyarısı: Yerel editör `project` modunda `main` dalına yazarken '
                'sunucudaki `site-github-sync@.path` (`static-site`) izleyicisi de aynı depo ve `main` dalını '
                'hedeflerse geçmiş çakışması oluşur. Sunucu tarafında ayrı bir dal (`GITHUB_SYNC_BRANCH=static-site`) '
                'veya ayrı bir statik yansı deposu kullanın.'
            ),
        })

    # [TESPİT EDİLEN SÜRÜM: V9.11.0] -> [DÜZELTİLEN SÜRÜM: V9.12.0]
    # [HATA NEDENİ] `publicSummary` içinde `autoBumpPatchIfNoChangelog`, `autoSyncOnExport`, `editorMaxRequestMb`, `githubRemoteUrl` ve `syncRepoProtectionOnPublish` alanları yer almadığından `publish_pipeline.py` `autoBumpPatchIfNoChangelog=false` ayarını okuyamıyordu.
    # [ÇÖZÜM VE ÖNLEM] Tüm ilgili kamusal alanlar `publicSummary` sözlüğüne uçtan uca eklendi.
    return {
        'ok': cfg['ok'],
        'schema': cfg['schema'],
        'publicConfigFile': cfg['publicConfigFile'],
        'localConfigFile': cfg['localConfigFile'],
        'hasPublicConfigFile': cfg['hasPublicConfigFile'],
        'hasLocalConfigFile': cfg['hasLocalConfigFile'],
        'localConfigPermsOk': cfg['localConfigPermsOk'],
        'configSource': cfg['configSourceLabel'],
        'configErrors': cfg['configErrors'],
        'secretGuardOk': len(cfg['securityFindings']) == 0,
        'securityFindings': [
            {
                'path': f.get('path', ''),
                'field': f.get('field', ''),
                'rule': f.get('rule', ''),
                'message': f.get('message', ''),
            }
            for f in cfg['securityFindings']
        ],
        'publicSummary': {
            'domain': pub['site']['domain'],
            'title': pub['site']['title'],
            'publicUrl': pub['site']['publicUrl'],
            'outputDir': pub['site']['outputDir'],
            'editorMaxRequestMb': int(pub['site'].get('editorMaxRequestMb', DEFAULT_EDITOR_REQUEST_MB)),
            'deployMethod': pub['serverDeploy']['method'],
            'sshUser': pub['serverDeploy']['sshUser'],
            'sshPort': pub['serverDeploy']['sshPort'],
            'webRoot': pub['serverDeploy']['webRoot'],
            'githubEnabled': pub['githubSync']['enabled'],
            'githubMode': pub['githubSync']['mode'],
            'githubBranch': pub['githubSync']['branch'],
            'githubRemoteUrl': pub['githubSync']['remoteUrl'],
            'githubRepoUrl': pub['githubSync']['publicRepoUrl'],
            'autoSyncOnExport': bool(pub['githubSync'].get('autoSyncOnExport', False)),
            'remoteTrigger': bool(pub['githubSync'].get('remoteTrigger', False)),
            'gitAuthorName': pub['githubSync']['gitAuthorName'],
            'gitAuthorEmail': pub['githubSync']['gitAuthorEmail'],
            'autoTagReleases': bool(pub['githubSync'].get('autoTagReleases', True)),
            'autoPurgeOnExport': bool(pub['cloudflare'].get('autoPurgeOnExport', False)),
            'purgeOnPublish': bool(pub['cloudflare'].get('purgeOnPublish', True)),
            'syncPublicConfigOnPublish': bool(pub['publishOptions'].get('syncPublicConfigOnPublish', True)),
            'requireSecretGuard': bool(pub['publishOptions'].get('requireSecretGuard', True)),
            'autoBumpPatchIfNoChangelog': bool(pub['publishOptions'].get('autoBumpPatchIfNoChangelog', True)),
            'syncRepoProtectionOnPublish': bool(pub['publishOptions'].get('syncRepoProtectionOnPublish', False)),
            'syncRepoMetadataOnPublish': bool(pub['publishOptions'].get('syncRepoMetadataOnPublish', True)),
            'repoDescriptionTemplate': str(pub['githubSync'].get('repoDescriptionTemplate', '')),
        },
        'sensitivePresence': {
            'serverConfigured': has_server_target,
            'hasSshHost': has_ssh_host,
            'hasSshKeyPath': has_ssh_key,
            'hasSshKnownHosts': has_ssh_known_hosts,
            'hasAgentUrl': has_agent_url,
            'hasDeployToken': has_deploy_cred,
            'hasLocalWebRoot': has_local_web_root,
            'cloudflareConfigured': has_cf_complete,
            'hasCloudflareZoneId': has_cf_zone,
            'hasCloudflareApiToken': has_cf_cred,
            'githubAuthConfigured': has_gh_auth,
            'hasGithubToken': has_gh_cred,
            'hasGithubSshKeyPath': has_gh_ssh_key,
            'hasGithubSshKnownHosts': has_gh_known_hosts,
        },
        'sensitiveFieldSources': sensitive_field_sources,
        'missingFields': missing_fields,
    }


def main(argv=None):
    parser = argparse.ArgumentParser(
        description='Salih Berat YERCEL — Güvenli Otomasyon Yapılandırma ve Sızıntısız Senkron Aracı.'
    )
    parser.add_argument('--root-dir', default=ROOT_DIR, help='Proje kök dizini.')
    parser.add_argument('--env-file', default=None, help='İsteğe bağlı geriye dönük uyumlu .env dosyası.')
    parser.add_argument('--init', action='store_true', help='Yerel gizli dosyayı (otomasyon-ayarlari.yerel.json, 0600) yoksa oluşturur.')
    parser.add_argument('--sync-public', action='store_true', help='Yerel hassas olmayan ayarları arındırarak otomasyon-ayarlari.json dosyasına senkronize eder.')
    parser.add_argument('--force', action='store_true', help='--sync-public ile yerel public değerlerini zorla aktarır.')
    parser.add_argument('--dry-run', action='store_true', help='Dosya yazmadan deneme doğrulaması yürütür.')
    parser.add_argument('--validate', action='store_true', help='Yapılandırma bütünlüğünü ve fail-closed sızıntı kapısını doğrular.')
    parser.add_argument('--status', action='store_true', help='Sır sızdırmadan yapılandırma durum özetini gösterir.')
    parser.add_argument('--get-deploy-param', default=None, help='yayinla.sh için yalnızca izinli dağıtım hedef parametresini döndürür (token/API anahtarı döndürmez).')
    parser.add_argument('--json', action='store_true', help='Çıktıyı JSON biçiminde yazdırır.')
    args = parser.parse_args(argv)

    root_dir = os.path.abspath(args.root_dir)

    if args.get_deploy_param:
        allowed_shell_keys = {
            'SITE_DOMAIN',
            'DEPLOY_SSH_USER',
            'DEPLOY_SSH_HOST',
            'DEPLOY_SSH_PORT',
            'DEPLOY_SSH_KEY_PATH',
            'DEPLOY_SSH_KNOWN_HOSTS',
            'DEPLOY_WEB_ROOT',
            'GITHUB_SYNC_ENABLED',
            'GITHUB_SYNC_REMOTE_TRIGGER',
            'GITHUB_SYNC_SERVICE',
        }
        key = str(args.get_deploy_param).strip()
        if key not in allowed_shell_keys:
            print('HATA: Yalnızca izinli dağıtım anahtarları okunabilir.', file=sys.stderr)
            return 2
        overlay, _ = build_flat_env_overlay(root_dir=root_dir, env_file=args.env_file)
        print(overlay.get(key, ''))
        return 0

    if args.init:
        res = ensure_local_config_file(root_dir=root_dir)
        if args.json:
            print(json.dumps(res, ensure_ascii=False, indent=2))
        else:
            print(res['message'])
        return 0 if res['ok'] else 2

    if args.sync_public:
        res = sync_public_config_from_local(root_dir=root_dir, force=args.force, dry_run=args.dry_run)
        if args.json:
            print(json.dumps(res, ensure_ascii=False, indent=2))
        else:
            print(res['message'])
        if res['ok']:
            return 0
        return 4 if res.get('status') == 'secret_blocked' else 2

    st = get_automation_config_status(root_dir=root_dir, env_file=args.env_file)
    if args.json:
        print(json.dumps(st, ensure_ascii=False, indent=2))
    else:
        print(
            f"Otomasyon Yapılandırması ({st['schema']}): "
            f"{'TEMİZ' if st['ok'] else 'UYARI/ENGEL'} | "
            f"Kamusal: {st['publicConfigFile']} | "
            f"Yerel Gizli: {st['localConfigFile']} ({'Hazır' if st['hasLocalConfigFile'] else 'Yok'}) | "
            f"Kaynak: {st['configSource']}"
        )
        for finding in st['securityFindings']:
            print(f"  [ENGEL] {finding['message']}", file=sys.stderr)
        for err in st['configErrors']:
            print(f"  [HATA] {err}", file=sys.stderr)
        for item in st['missingFields']:
            print(f"  - [{item['severity']}] {item['file']} -> {item['field']}: {item['guidance']}")

    if args.validate:
        if not st['secretGuardOk']:
            return 4
        return 0 if st['ok'] else 2
    return 0 if st['ok'] else (4 if not st['secretGuardOk'] else 2)


if __name__ == '__main__':
    sys.exit(main())
