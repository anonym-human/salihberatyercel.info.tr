#!/usr/bin/env python3
"""Salih Berat YERCEL — Tek Tık Tam Otomatik Yayın Hattı (Derleme + Sunucu + Cloudflare + GitHub).

Yalnızca Python standart kütüphanesini kullanır (harici paket bağımlılığı yoktur).
Sorumlulukları (Tek Sorumluluk / Single Responsibility):
1. `.env` ve süreç ortam değişkenlerinden sunucu dağıtım kanallarını (`ssh_rsync`,
   `http_agent`, `local_copy`) sızıntısız biçimde okur ve doğrular.
2. Üretilen Zero-JS statik site çıktısını sunucuya atomik/silme-senkronlu biçimde
   yükler (bağlantı, zaman aşımı ve yetki hatalarını net Türkçe mesajlarla yakalar).
3. Bekleyen `DEGISIKLIKLER.md` kaydı yoksa gerçek dosya farkından ve sayfa `<h1>`
   başlıklarından otomatik semantik sürüm numarası (`VX.Y.Z`) ve anlamlı Türkçe
   değişiklik özeti üretir; 4 SSoT sürüm çapasını + `DEGISIKLIKLER.md` dosyasını
   günceller ve GitHub push başarısız olursa atomik geri alma (rollback) yapar.
4. Tek çağrıda `Derleme (son-hal/) -> Sunucu -> Cloudflare Purge -> GitHub (VX.Y.Z)`
   hattını yarış koşulu kilidi altında yürütür.
"""

import argparse
import base64
from datetime import datetime, timezone
import fcntl
import inspect
import json
import os
import re
import shlex
import shutil
import stat
import subprocess
import sys
import threading
import time
from urllib.error import HTTPError, URLError
from urllib.parse import urlparse
from urllib.request import Request, urlopen

from automation_config import (
    LOCAL_CONFIG_FILENAME,
    PUBLIC_CONFIG_FILENAME,
    build_flat_env_overlay,
    collect_runtime_secret_values,
    get_automation_config_status,
    redact_secrets,
    sync_public_config_from_local,
)
from changelog_manager import (
    DEFAULT_ACTIVE_FILENAME,
    DEFAULT_ARCHIVE_REL_DIR,
    MAX_ACTIVE_CHANGELOG_BYTES,
    append_changelog_entry,
)
from cloudflare_purge import (
    get_cloudflare_status,
    load_cloudflare_config,
    purge_everything as cf_purge_everything,
)
from github_repo_bridge import sanitize_git_output, sync_github_repo_metadata
from github_sync import (
    CORE_PAGE_LABELS,
    DEFAULT_ENV_FILES,
    EXIT_PARTIAL,
    _acquire_lock as _acquire_github_file_lock,
    detect_project_version,
    extract_h1_title,
    get_github_sync_status,
    load_github_sync_config,
    preflight_github_sync,
    read_env_file,
    sync_to_github,
)
from sync_security import (
    SON_HAL_BINARY_EXTS,
    audit_workspace_security,
    audit_zero_js_content,
    compute_git_blob_oid,
    is_placeholder_value,
    scan_text_for_secrets,
    validate_son_hal_bundle,
)


ROOT_DIR = os.path.dirname(os.path.abspath(__file__))
SEMVER_RE = re.compile(r'^V(\d+)\.(\d+)\.(\d+)$')
SSH_USER_RE = re.compile(r'^[A-Za-z0-9._-]{1,64}$')
HOST_RE = re.compile(r'^[A-Za-z0-9.\-:\[\]]{1,253}$')
SAFE_WEB_ROOT_RE = re.compile(r'^/[A-Za-z0-9._/-]{1,240}$')
FORBIDDEN_WEB_ROOTS = {'', '/', '/etc', '/usr', '/bin', '/sbin', '/var', '/var/www', '/home', '/root'}

_PUBLISH_EXEC_LOCK = threading.Lock()
_LAST_PUBLISH_LOCK = threading.Lock()
_LAST_PUBLISH_RESULT = None


def _now_iso_utc():
    return datetime.now(timezone.utc).strftime('%Y-%m-%dT%H:%M:%SZ')


def _strip_ctrl(val):
    return re.sub(r'[\r\n\x00-\x1f\x7f]+', '', str(val or '')).strip()


def _parse_int(val, default, min_val, max_val):
    try:
        num = int(str(val or '').strip())
        return max(min_val, min(max_val, num))
    except (TypeError, ValueError):
        return default


def get_last_publish_result():
    with _LAST_PUBLISH_LOCK:
        return dict(_LAST_PUBLISH_RESULT) if isinstance(_LAST_PUBLISH_RESULT, dict) else None


def _set_last_publish_result(payload):
    global _LAST_PUBLISH_RESULT
    if isinstance(payload, dict):
        with _LAST_PUBLISH_LOCK:
            _LAST_PUBLISH_RESULT = dict(payload)


def bump_patch_version(version_str):
    """`V9.6.0` biçimindeki semantik sürümün yama (patch) numarasını bir artırır."""
    m = SEMVER_RE.match(str(version_str or '').strip())
    if not m:
        return 'V1.0.1'
    major, minor, patch = int(m.group(1)), int(m.group(2)), int(m.group(3))
    return f'V{major}.{minor}.{patch + 1}'


def _atomic_write_text(filepath, content_str):
    abs_p = os.path.abspath(filepath)
    if os.path.islink(abs_p):
        raise OSError(f'Sembolik bağlantı hedefe yazılamaz: {abs_p}')
    tmp_p = f'{abs_p}.{os.getpid()}.{threading.get_ident()}.tmp'
    if os.path.islink(tmp_p):
        raise OSError('Geçici dosya güvenliği ihlali.')
    raw = content_str.encode('utf-8')
    try:
        with open(tmp_p, 'wb') as f:
            f.write(raw)
            f.flush()
            os.fsync(f.fileno())
        os.replace(tmp_p, abs_p)
    except OSError:
        if os.path.exists(tmp_p):
            try:
                os.unlink(tmp_p)
            except OSError:
                pass
        raise


def sync_project_version_anchors(root_dir, new_version):
    """5 bağlayıcı SSoT sürüm çapasını (`Editör.html`, `namespace.js`, `defaults.js`, `contract.md`, `README.md`) günceller.

    Dönüş: Geri alma (rollback) için önceki dosya içerikleri sözlüğü `{abs_path: old_text}`.
    """
    if not SEMVER_RE.match(str(new_version or '').strip()):
        raise ValueError(f'Geçersiz semantik sürüm biçimi: {new_version}')

    old_version = detect_project_version(root_dir)
    snapshots = {}
    targets = (
        os.path.join(root_dir, 'Editör.html'),
        os.path.join(root_dir, 'js', 'core', 'namespace.js'),
        os.path.join(root_dir, 'js', 'core', 'defaults.js'),
        os.path.join(root_dir, 'contract.md'),
        os.path.join(root_dir, 'README.md'),
    )
    for path in targets:
        if os.path.isfile(path) and not os.path.islink(path):
            with open(path, 'r', encoding='utf-8') as f:
                snapshots[path] = f.read()

    try:
        # 1. Editör.html (<title>, #editorVersionBadge, üst yönerge AKTİF sürüm)
        ed_path = targets[0]
        if ed_path in snapshots:
            ed_txt = snapshots[ed_path]
            ed_txt = re.sub(
                r'(<title>[^<]*?\()V\d+\.\d+\.\d+(\)</title>)',
                rf'\g<1>{new_version}\g<2>',
                ed_txt,
                count=1,
            )
            ed_txt = re.sub(
                r'(id="editorVersionBadge">[^<]*?•\s*)V\d+\.\d+\.\d+(</span>)',
                rf'\g<1>{new_version}\g<2>',
                ed_txt,
                count=1,
            )
            ed_txt = re.sub(
                r'(ÖNCEKİ:\s*)V\d+\.\d+\.\d+(\s*->\s*AKTİF:\s*)V\d+\.\d+\.\d+',
                rf'\g<1>{old_version}\g<2>{new_version}',
                ed_txt,
                count=1,
            )
            ed_txt = re.sub(
                r'(YÜKSEK ÖNCELİKLİ SİSTEM YÖNERGESİ \()V\d+\.\d+\.\d+(\))',
                rf'\g<1>{new_version}\g<2>',
                ed_txt,
                count=1,
            )
            ed_txt = re.sub(
                r'(SALİH BERAT YERCEL EDİTÖR )V\d+\.\d+\.\d+(\))',
                rf'\g<1>{new_version}\g<2>',
                ed_txt,
                count=1,
            )
            if ed_txt != snapshots[ed_path]:
                _atomic_write_text(ed_path, ed_txt)

        # 2. js/core/namespace.js (EDITOR_VERSION + üst yönerge)
        ns_path = targets[1]
        if ns_path in snapshots:
            ns_txt = snapshots[ns_path]
            ns_txt = re.sub(
                r"(EDITOR_VERSION:\s*')V\d+\.\d+\.\d+(')",
                rf'\g<1>{new_version}\g<2>',
                ns_txt,
                count=1,
            )
            ns_txt = re.sub(
                r'(YÜKSEK ÖNCELİKLİ SİSTEM YÖNERGESİ \()V\d+\.\d+\.\d+(\))',
                rf'\g<1>{new_version}\g<2>',
                ns_txt,
                count=1,
            )
            ns_txt = re.sub(
                r'(Önceki Sürüm:\s*)V\d+\.\d+\.\d+(\s*\|\s*Aktif Sürüm:\s*)V\d+\.\d+\.\d+',
                rf'\g<1>{old_version}\g<2>{new_version}',
                ns_txt,
                count=1,
            )
            if ns_txt != snapshots[ns_path]:
                _atomic_write_text(ns_path, ns_txt)

        # 3. js/core/defaults.js (__editorMeta.version)
        def_path = targets[2]
        if def_path in snapshots:
            def_txt = snapshots[def_path]
            def_txt = re.sub(
                r"(__editorMeta:\s*\{\s*version:\s*')V\d+\.\d+\.\d+(')",
                rf'\g<1>{new_version}\g<2>',
                def_txt,
                count=1,
            )
            if def_txt != snapshots[def_path]:
                _atomic_write_text(def_path, def_txt)

        # 4. contract.md (başlık sürümü + kök şema örneği)
        con_path = targets[3]
        if con_path in snapshots:
            con_txt = snapshots[con_path]
            con_txt = re.sub(
                r'(-\s*\*\*Sürüm:\*\*\s*`)V\d+\.\d+\.\d+(`)',
                rf'\g<1>{new_version}\g<2>',
                con_txt,
                count=1,
            )
            con_txt = re.sub(
                r'("version":\s*")V\d+\.\d+\.\d+(")',
                rf'\g<1>{new_version}\g<2>',
                con_txt,
                count=1,
            )
            if con_txt != snapshots[con_path]:
                _atomic_write_text(con_path, con_txt)

        # 5. README.md (depo ana sayfasında görünen canlı sürüm satırı)
        rm_path = targets[4]
        if rm_path in snapshots:
            rm_txt = snapshots[rm_path]
            rm_txt = re.sub(
                r'(-\s*\*\*Sürüm:\*\*\s*`)V\d+\.\d+\.\d+(`)',
                rf'\g<1>{new_version}\g<2>',
                rm_txt,
                count=1,
            )
            if rm_txt != snapshots[rm_path]:
                _atomic_write_text(rm_path, rm_txt)
    except Exception:
        _restore_file_snapshots(snapshots)
        raise

    return snapshots


def verify_project_version_anchors(root_dir=ROOT_DIR):
    """5 SSoT sürüm çapasının (`Editör.html`, `js/core/namespace.js`, `js/core/defaults.js`, `contract.md`, `README.md`) aynı semantik sürümü taşıdığını doğrular."""
    anchor_specs = (
        ('Editör.html', 'title', re.compile(r'<title>[^<]*?\((V\d+\.\d+\.\d+)\)</title>')),
        ('Editör.html', 'badge', re.compile(r'id="editorVersionBadge">[^<]*?•\s*(V\d+\.\d+\.\d+)</span>')),
        ('Editör.html', 'header_directive', re.compile(r'YÜKSEK ÖNCELİKLİ SİSTEM YÖNERGESİ \((V\d+\.\d+\.\d+)\)')),
        ('Editör.html', 'active_protocol', re.compile(r'AKTİF:\s*(V\d+\.\d+\.\d+)')),
        ('js/core/namespace.js', 'EDITOR_VERSION', re.compile(r"EDITOR_VERSION:\s*'(V\d+\.\d+\.\d+)'")),
        ('js/core/namespace.js', 'header_directive', re.compile(r'YÜKSEK ÖNCELİKLİ SİSTEM YÖNERGESİ \((V\d+\.\d+\.\d+)\)')),
        ('js/core/namespace.js', 'active_comment', re.compile(r'Aktif Sürüm:\s*(V\d+\.\d+\.\d+)')),
        ('js/core/defaults.js', '__editorMeta.version', re.compile(r"__editorMeta:\s*\{\s*version:\s*'(V\d+\.\d+\.\d+)'")),
        ('contract.md', 'header_version', re.compile(r'-\s*\*\*Sürüm:\*\*\s*`(V\d+\.\d+\.\d+)`')),
        ('contract.md', 'schema_version', re.compile(r'"version":\s*"(V\d+\.\d+\.\d+)"')),
        ('README.md', 'header_version', re.compile(r'-\s*\*\*Sürüm:\*\*\s*`(V\d+\.\d+\.\d+)`')),
    )

    file_cache = {}
    anchors = {}
    mismatches = []
    versions_found = set()

    for rel_path, slot, pattern in anchor_specs:
        key = f'{rel_path}::{slot}'
        if rel_path not in file_cache:
            abs_p = os.path.join(root_dir, *rel_path.split('/'))
            if os.path.isfile(abs_p) and not os.path.islink(abs_p):
                try:
                    with open(abs_p, 'r', encoding='utf-8') as f:
                        file_cache[rel_path] = f.read()
                except OSError:
                    file_cache[rel_path] = None
            else:
                file_cache[rel_path] = None

        text = file_cache[rel_path]
        if text is None:
            anchors[key] = ''
            mismatches.append(f'{key}: dosya bulunamadı veya okunamadı')
            continue

        m = pattern.search(text)
        if not m:
            anchors[key] = ''
            mismatches.append(f'{key}: sürüm çapası eşleşmedi')
            continue

        ver = m.group(1)
        anchors[key] = ver
        versions_found.add(ver)

    if len(versions_found) > 1:
        canonical = detect_project_version(root_dir)
        for key, ver in anchors.items():
            if ver and ver != canonical:
                mismatches.append(f'{key}: beklenen {canonical}, bulunan {ver}')
    elif len(versions_found) == 0:
        mismatches.append('Hiçbir SSoT sürüm çapası tespit edilemedi.')

    canonical_ver = next(iter(versions_found)) if len(versions_found) == 1 else detect_project_version(root_dir)
    return {
        'ok': len(mismatches) == 0 and len(versions_found) == 1,
        'version': canonical_ver,
        'anchorsCount': len(anchor_specs),
        'anchors': anchors,
        'mismatches': mismatches,
    }


def _restore_file_snapshots(snapshots, created_paths=()):
    """Push veya güvenlik kapısı başarısızlığında otomatik sürüm/günlük yazımlarını geri alır."""
    for abs_p, old_txt in (snapshots or {}).items():
        try:
            if old_txt is None:
                if os.path.isfile(abs_p):
                    os.unlink(abs_p)
            else:
                _atomic_write_text(abs_p, old_txt)
        except OSError:
            pass
    for extra_p in (created_paths or ()):
        try:
            if extra_p and os.path.isfile(extra_p) and not os.path.islink(extra_p):
                os.unlink(extra_p)
        except OSError:
            pass


def _is_safe_http_deploy_url(raw_url):
    cleaned = _strip_ctrl(raw_url)
    if not cleaned or is_placeholder_value(cleaned):
        return False, ''
    try:
        parsed = urlparse(cleaned)
    except ValueError:
        return False, ''
    scheme = (parsed.scheme or '').lower()
    host = (parsed.hostname or '').lower()
    if not host or parsed.username or parsed.password:
        return False, ''
    if scheme == 'https':
        return True, cleaned
    if scheme == 'http' and host in ('127.0.0.1', 'localhost', '::1', '[::1]'):
        return True, cleaned
    return False, ''


def _validate_ssh_key(key_path, root_dir):
    # [TESPİT EDİLEN SÜRÜM: V9.9.0] -> [DÜZELTİLEN SÜRÜM: V9.9.1]
    # [HATA NEDENİ] `~/` ön ekli SSH anahtar yolları genişletilmediği için doğrulama 'dosya bulunamadı' hatası veriyordu.
    # [ÇÖZÜM VE ÖNLEM] `os.path.expanduser` ile kullanıcı ev dizini güvenli biçimde genişletildi.
    cleaned = _strip_ctrl(key_path)
    if not cleaned:
        return True, ''
    cleaned = os.path.expanduser(cleaned)
    if os.path.islink(cleaned) or not os.path.isfile(cleaned):
        return False, 'DEPLOY_SSH_KEY_PATH dosyası bulunamadı veya sembolik bağlantı.'
    key_real = os.path.realpath(cleaned)
    root_real = os.path.realpath(root_dir)
    if key_real == root_real or key_real.startswith(root_real + os.sep):
        return False, 'DEPLOY_SSH_KEY_PATH proje dizini içinde tutulamaz.'
    try:
        mode = stat.S_IMODE(os.stat(key_real).st_mode)
    except OSError:
        return False, 'DEPLOY_SSH_KEY_PATH dosya izinleri okunamadı.'
    if mode & 0o077:
        return False, 'DEPLOY_SSH_KEY_PATH izinleri çok açık (chmod 600 zorunlu).'
    return True, ''


def _validate_local_web_root(target_dir, root_dir):
    cleaned = _strip_ctrl(target_dir)
    if not cleaned:
        return False, ''
    if not os.path.isabs(cleaned) or '..' in cleaned.split(os.sep):
        return False, 'DEPLOY_LOCAL_WEB_ROOT geçerli bir mutlak dizin yolu olmalıdır.'
    if os.path.islink(cleaned):
        return False, 'DEPLOY_LOCAL_WEB_ROOT sembolik bağlantı olamaz.'
    target_real = os.path.realpath(cleaned)
    root_real = os.path.realpath(root_dir)
    forbidden = {'/', '/etc', '/usr', '/bin', '/sbin', '/var', '/var/www', '/home', '/root', root_real}
    if target_real in forbidden:
        return False, 'DEPLOY_LOCAL_WEB_ROOT korumalı sistem veya proje kök dizini olamaz.'
    if target_real.startswith(root_real + os.sep) or root_real.startswith(target_real + os.sep):
        return False, 'DEPLOY_LOCAL_WEB_ROOT proje diziniyle örtüşemez.'
    return True, ''


def load_server_deploy_config(root_dir=ROOT_DIR, env_file=None):
    """Sunucu dağıtım yapılandırmasını otomasyon yapılandırması (`otomasyon-ayarlari.yerel.json` /
    `otomasyon-ayarlari.json`), geriye dönük uyumlu `.env` ve ortam değişkenlerinden sızıntısız okur."""
    file_env, auto_cfg = build_flat_env_overlay(root_dir=root_dir, env_file=env_file)
    config_source = auto_cfg.get('configSourceLabel') or 'none'

    def get_val(key, default=''):
        env_v = os.environ.get(key)
        if env_v is not None and _strip_ctrl(env_v) != '':
            return _strip_ctrl(env_v)
        if key in file_env and _strip_ctrl(file_env[key]) != '':
            return _strip_ctrl(file_env[key])
        return default

    site_domain = get_val('SITE_DOMAIN', get_val('GITHUB_SYNC_SITE_DOMAIN', 'salihberatyercel.info.tr'))
    preferred_method = get_val('DEPLOY_METHOD', 'auto').lower()
    if preferred_method not in ('auto', 'ssh_rsync', 'http_agent', 'local_copy', 'none'):
        preferred_method = 'auto'
    ssh_host = get_val('DEPLOY_SSH_HOST', '')
    if is_placeholder_value(ssh_host):
        ssh_host = ''
    ssh_user = get_val('DEPLOY_SSH_USER', 'yayinci') or 'yayinci'
    ssh_port = _parse_int(get_val('DEPLOY_SSH_PORT', '22'), 22, 1, 65535)
    raw_ssh_key_path = get_val('DEPLOY_SSH_KEY_PATH', '')
    ssh_key_path = os.path.expanduser(raw_ssh_key_path) if raw_ssh_key_path else ''
    raw_ssh_known_hosts = get_val('DEPLOY_SSH_KNOWN_HOSTS', '')
    ssh_known_hosts = os.path.expanduser(raw_ssh_known_hosts) if raw_ssh_known_hosts else ''
    web_root = get_val('DEPLOY_WEB_ROOT', f'/var/www/{site_domain}/html')
    agent_url = get_val('DEPLOY_AGENT_URL', '')
    agent_cred = get_val('DEPLOY_TOKEN', '')
    if is_placeholder_value(agent_cred):
        agent_cred = ''
    local_web_root = get_val('DEPLOY_LOCAL_WEB_ROOT', '')
    if is_placeholder_value(local_web_root):
        local_web_root = ''

    mode = 'none'
    configured = False
    config_error = ''
    target_hint = ''

    def _select_ssh():
        nonlocal mode, configured, config_error, target_hint
        mode = 'ssh_rsync'
        key_ok, key_err = _validate_ssh_key(ssh_key_path, root_dir)
        if not SSH_USER_RE.match(ssh_user):
            config_error = f'{PUBLIC_CONFIG_FILENAME} -> public.serverDeploy.sshUser geçersiz karakter içeriyor.'
        elif not HOST_RE.match(ssh_host) or ssh_host.startswith('-'):
            config_error = f'{LOCAL_CONFIG_FILENAME} -> sensitive.serverDeploy.sshHost geçersiz.'
        # [TESPİT EDİLEN SÜRÜM: V9.9.0] -> [DÜZELTİLEN SÜRÜM: V9.9.1]
        # [HATA NEDENİ] `webRoot` yalnızca baştaki `/` ve `..` için kontrol edildiğinden kabuk metakarakterleri (`;`, `$()`, boşluk, tırnak) rsync/SSH hedefine sızabiliyordu.
        # [ÇÖZÜM VE ÖNLEM] `SAFE_WEB_ROOT_RE` beyaz listesi ve `FORBIDDEN_WEB_ROOTS` kontrolü eklendi.
        elif (
            not SAFE_WEB_ROOT_RE.match(web_root)
            or '..' in web_root.split('/')
            or (web_root.rstrip('/') or '/') in FORBIDDEN_WEB_ROOTS
        ):
            config_error = f'{PUBLIC_CONFIG_FILENAME} -> public.serverDeploy.webRoot güvenli bir site dizini olmalıdır.'
        elif not key_ok:
            config_error = key_err
        else:
            configured = True
            target_hint = f'{ssh_user}@{site_domain} (rsync/SSH)'

    def _select_http():
        nonlocal mode, configured, config_error, target_hint, agent_url
        mode = 'http_agent'
        url_ok, safe_url = _is_safe_http_deploy_url(agent_url)
        if not url_ok:
            config_error = f'{LOCAL_CONFIG_FILENAME} -> sensitive.serverDeploy.agentUrl yalnızca https:// (veya yerel loopback http://) olabilir.'
        else:
            configured = True
            parsed = urlparse(safe_url)
            target_hint = f'{parsed.scheme}://{parsed.netloc}{parsed.path}'
            agent_url = safe_url

    def _select_local():
        nonlocal mode, configured, config_error, target_hint
        mode = 'local_copy'
        loc_ok, loc_err = _validate_local_web_root(local_web_root, root_dir)
        if not loc_ok:
            config_error = loc_err
        else:
            configured = True
            target_hint = os.path.basename(local_web_root.rstrip('/')) or 'yerel-web-koku'

    if preferred_method == 'none':
        mode = 'none'
    elif preferred_method == 'ssh_rsync':
        if ssh_host:
            _select_ssh()
        else:
            mode = 'ssh_rsync'
            config_error = f'{LOCAL_CONFIG_FILENAME} dosyasında sensitive.serverDeploy.sshHost alanı boş.'
    elif preferred_method == 'http_agent':
        if agent_url:
            _select_http()
        else:
            mode = 'http_agent'
            config_error = f'{LOCAL_CONFIG_FILENAME} dosyasında sensitive.serverDeploy.agentUrl alanı boş.'
    elif preferred_method == 'local_copy':
        if local_web_root:
            _select_local()
        else:
            mode = 'local_copy'
            config_error = f'{LOCAL_CONFIG_FILENAME} dosyasında sensitive.serverDeploy.localWebRoot alanı boş.'
    else:
        if ssh_host:
            _select_ssh()
        elif agent_url:
            _select_http()
        elif local_web_root:
            _select_local()

    return {
        'mode': mode,
        'preferredMethod': preferred_method,
        'configured': configured,
        'configSource': config_source,
        'configError': config_error,
        'targetHint': target_hint,
        'siteDomain': site_domain,
        'sshHost': ssh_host,
        'sshUser': ssh_user,
        'sshPort': ssh_port,
        'sshKeyPath': ssh_key_path,
        'sshKnownHosts': ssh_known_hosts,
        'webRoot': web_root,
        'agentUrl': agent_url,
        '_agentCred': agent_cred,
        'localWebRoot': local_web_root,
    }


def classify_ssh_rsync_error(err_text, returncode=1, cfg=None):
    """SSH/rsync dağıtım hatalarını adım adım eyleme geçirilebilir Türkçe yönlendirmelere dönüştürür.

    [TESPİT EDİLEN SÜRÜM: V9.11.0] -> [DÜZELTİLEN SÜRÜM: V9.12.0]
    [HATA NEDENİ] SSH hata sınıflandırıcısı `Host key verification failed` ve parolalı SSH anahtarı (`passphrase`) durumlarını tanımıyor, kullanıcıya genel hata kodu gösteriyordu.
    [ÇÖZÜM VE ÖNLEM] `known_hosts` uyuşmazlığı ve parolalı anahtar durumları için adım adım Türkçe çözüm yönlendirmeleri eklendi.
    """
    low = str(err_text or '').lower()
    ssh_port = (cfg or {}).get('sshPort', 22)
    ssh_key_hint = os.path.basename((cfg or {}).get('sshKeyPath', '') or '') or '~/.ssh/id_ed25519'

    if (
        'host key verification failed' in low
        or 'remote host identification has changed' in low
        or 'offending ed25519 key' in low
        or 'offending rsa key' in low
        or 'offending ecdsa key' in low
    ):
        return (
            'host_key_failed',
            'Sunucu kimlik doğrulaması başarısız oldu (Host key verification failed). '
            '1) Sunucuda yeni kurulum veya SSH anahtar yenilemesi yapıldığını doğrulayın (araya girme riskine karşı). '
            f'2) Eski kaydı `ssh-keygen -R <sunucu-adresi>` ile temizleyin ve `ssh-keyscan -p {ssh_port} <sunucu-adresi>` '
            'çıktısını known_hosts dosyanıza ekleyip yeniden yayınlayın.',
        )

    if (
        'enter passphrase' in low
        or 'incorrect passphrase' in low
        or 'bad passphrase' in low
        or 'passphrase' in low
        or 'agent refused operation' in low
        or 'error in libcrypto' in low
    ):
        return (
            'ssh_passphrase_required',
            f'SSH özel anahtarı ({ssh_key_hint}) parola korumalı olduğundan etkileşimsiz (BatchMode=yes) yayında açılamadı. '
            f'1) Mevcut oturumda `eval "$(ssh-agent -s)" && ssh-add <anahtar-yolu>` çalıştırıp parolayı bir kez yükleyin. '
            f'2) Ya da yalnızca bu sunucu için parolasız, `chmod 600` izinli bir `ed25519` dağıtım anahtarı oluşturup '
            f'"Hassas Bilgiler" sekmesinden ({LOCAL_CONFIG_FILENAME}) tanımlayın.',
        )

    if 'permission denied' in low or 'publickey' in low:
        return (
            'ssh_auth_failed',
            f'Sunucu SSH kimlik doğrulaması reddedildi. 1) {LOCAL_CONFIG_FILENAME} içindeki '
            '`sensitive.serverDeploy.sshKeyPath` yolunun ve `chmod 600` izninin doğru olduğunu kontrol edin. '
            '2) Anahtarınız parola korumalıysa `ssh-add` ile ajana yükleyin ve ortak anahtarın (.pub) sunucudaki '
            '`~/.ssh/authorized_keys` dosyasında yer aldığını doğrulayın.',
        )

    if (
        'could not resolve' in low
        or 'no route' in low
        or 'connection timed out' in low
        or 'connection refused' in low
        or 'network is unreachable' in low
    ):
        return (
            'ssh_network_error',
            f'Hedef sunucuya ağ bağlantısı kurulamadı. {LOCAL_CONFIG_FILENAME} içindeki '
            '`sensitive.serverDeploy.sshHost` adresini, SSH portunu ve sunucu güvenlik duvarı erişimini doğrulayın.',
        )

    return (
        'rsync_error',
        f'Sunucuya rsync aktarımı başarısız (kod {returncode}): {err_text or "bilinmeyen hata"}',
    )


def _deploy_via_ssh_rsync(son_hal_dir, cfg):
    if not shutil.which('rsync'):
        return {
            'ok': False,
            'status': 'error',
            'mode': 'ssh_rsync',
            'message': 'Sistemde rsync aracı bulunamadı; lütfen rsync paketini kurun.',
        }
    # [TESPİT EDİLEN SÜRÜM: V9.9.0] -> [DÜZELTİLEN SÜRÜM: V9.9.1]
    # [HATA NEDENİ] `rsync` `--protect-args` bayrağı kullanmadığı ve `~/` yolları `shlex.quote` öncesinde genişletilmediği için uzak kabuk yorumlama riski ve `~/` anahtar hatası oluşuyordu.
    # [ÇÖZÜM VE ÖNLEM] `webRoot` savunma kontrolü, `os.path.expanduser` ve `rsync --protect-args` eklendi.
    # [TESPİT EDİLEN SÜRÜM: V9.11.0] -> [DÜZELTİLEN SÜRÜM: V9.12.0]
    # [HATA NEDENİ] `rsync` aktarım ortasında eski HTML / yeni CSS karışmasını azaltan `--delay-updates` bayrağını ve kopuk bağlantıda beklemeyi kesen `ServerAliveInterval`/`ServerAliveCountMax` parametrelerini kullanmıyordu.
    # [ÇÖZÜM VE ÖNLEM] `--delay-updates` (`nginx-site.conf.template` `location ~ /\.` ile uyumlu) ve OpenSSH canlılık zaman aşımı seçenekleri eklendi.
    web_root = _strip_ctrl(cfg.get('webRoot', ''))
    if (
        not SAFE_WEB_ROOT_RE.match(web_root)
        or '..' in web_root.split('/')
        or (web_root.rstrip('/') or '/') in FORBIDDEN_WEB_ROOTS
    ):
        return {
            'ok': False,
            'status': 'error',
            'mode': 'ssh_rsync',
            'message': 'Güvenlik engeli: webRoot yolu yalnızca güvenli POSIX dizin karakterleri içerebilir.',
        }
    ssh_key = os.path.expanduser(cfg['sshKeyPath']) if cfg.get('sshKeyPath') else ''
    ssh_known = os.path.expanduser(cfg['sshKnownHosts']) if cfg.get('sshKnownHosts') else ''
    ssh_parts = [
        'ssh',
        '-p', str(cfg['sshPort']),
        '-o', 'BatchMode=yes',
        '-o', 'ConnectTimeout=15',
        '-o', 'ServerAliveInterval=15',
        '-o', 'ServerAliveCountMax=3',
    ]
    if ssh_key:
        ssh_parts.extend(['-i', shlex.quote(ssh_key), '-o', 'IdentitiesOnly=yes'])
    if ssh_known and os.path.isfile(ssh_known) and not os.path.islink(ssh_known):
        ssh_parts.extend([
            '-o', 'StrictHostKeyChecking=yes',
            '-o', 'UserKnownHostsFile=' + shlex.quote(ssh_known),
        ])
    else:
        ssh_parts.extend(['-o', 'StrictHostKeyChecking=accept-new'])

    target = f"{cfg['sshUser']}@{cfg['sshHost']}:{web_root.rstrip('/')}/"
    cmd = [
        'rsync', '-az', '--delay-updates', '--protect-args', '--delete', '--chmod=D755,F644',
        '-e', ' '.join(ssh_parts),
        os.path.realpath(son_hal_dir) + os.sep,
        target,
    ]
    try:
        proc = subprocess.run(
            cmd,
            capture_output=True,
            text=True,
            timeout=120,
            check=False,
        )
    except subprocess.TimeoutExpired:
        return {
            'ok': False,
            'status': 'error',
            'errorCode': 'timeout',
            'mode': 'ssh_rsync',
            'message': 'Sunucu aktarımı zaman aşımına uğradı (120 sn). Ağ bağlantısını ve SSH erişimini kontrol edin.',
        }
    except OSError as exc:
        return {
            'ok': False,
            'status': 'error',
            'errorCode': 'exec_error',
            'mode': 'ssh_rsync',
            'message': f'Sunucu rsync komutu başlatılamadı: {sanitize_git_output(str(exc))}',
        }

    if proc.returncode != 0:
        err_text = sanitize_git_output(
            proc.stderr or proc.stdout,
            secret_values=(cfg.get('sshHost', ''),),
        )
        err_code, msg = classify_ssh_rsync_error(err_text, returncode=proc.returncode, cfg=cfg)
        return {
            'ok': False,
            'status': 'error',
            'errorCode': err_code,
            'mode': 'ssh_rsync',
            'message': msg,
        }

    return {
        'ok': True,
        'status': 'deployed',
        'mode': 'ssh_rsync',
        'targetHint': cfg['targetHint'],
        'message': 'Zero-JS statik site sunucuya (rsync/SSH --delay-updates) başarıyla yüklendi; eski yetim dosyalar temizlendi.',
    }


def _deploy_via_http_agent(files_list, target_url, bearer_cred):
    url_ok, safe_url = _is_safe_http_deploy_url(target_url)
    if not url_ok:
        return {
            'ok': False,
            'status': 'error',
            'mode': 'http_agent',
            'message': 'Deploy uç noktası geçersiz; uzak sunucular için yalnızca https:// kabul edilir.',
        }

    pages = {}
    for item in (files_list or []):
        if isinstance(item, dict) and str(item.get('path', '')).endswith('.html'):
            pages[item['path']] = item.get('content', '')

    payload = {
        'html': pages.get('index.html', ''),
        'pages': pages,
        'files': files_list or [],
    }
    raw_body = json.dumps(payload, ensure_ascii=False, separators=(',', ':')).encode('utf-8')
    headers = {
        'Content-Type': 'application/json; charset=utf-8',
        'User-Agent': 'SalihBeratYercel-Editor-Publisher/1.0',
    }
    clean_cred = _strip_ctrl(bearer_cred)
    if clean_cred:
        headers['Authorization'] = f'Bearer {clean_cred}'

    req = Request(safe_url, data=raw_body, headers=headers, method='POST')
    secret_vals = (clean_cred,) if clean_cred else ()
    try:
        with urlopen(req, timeout=60) as resp:
            status_code = getattr(resp, 'status', 200)
            _ = resp.read(4096)
            return {
                'ok': True,
                'status': 'deployed',
                'mode': 'http_agent',
                'httpStatus': status_code,
                'message': f'Statik site paketi deploy sunucusuna başarıyla yüklendi (HTTP {status_code}).',
            }
    except HTTPError as exc:
        body_snip = ''
        try:
            body_snip = sanitize_git_output(exc.read(512).decode('utf-8', errors='replace'), secret_values=secret_vals)
        except Exception:
            pass
        return {
            'ok': False,
            'status': 'error',
            'mode': 'http_agent',
            'httpStatus': exc.code,
            'message': f'Deploy sunucusu HTTP {exc.code} hatası döndürdü' + (f': {body_snip}' if body_snip else '.'),
        }
    except (URLError, TimeoutError, OSError) as exc:
        err_safe = sanitize_git_output(str(exc), secret_values=secret_vals)
        return {
            'ok': False,
            'status': 'error',
            'mode': 'http_agent',
            'message': f'Deploy sunucusuna bağlanılamadı: {err_safe}',
        }


def _deploy_via_local_copy(son_hal_dir, target_dir):
    # [TESPİT EDİLEN SÜRÜM: V9.9.0] -> [DÜZELTİLEN SÜRÜM: V9.9.1]
    # [HATA NEDENİ] Yerel kopyalama hedef alt dizinlerde, hedef dosyada veya geçici dosyada sembolik bağlantı kontrolü yapmıyordu.
    # [ÇÖZÜM VE ÖNLEM] Her ara dizin, hedef dosya ve geçici dosya için `os.path.islink` ve `dst_real` sınır denetimi eklendi.
    # [TESPİT EDİLEN SÜRÜM: V9.11.0] -> [DÜZELTİLEN SÜRÜM: V9.12.0]
    # [HATA NEDENİ] `_deploy_via_local_copy` yetki/disk/symlink hatalarında yakalanmamış `OSError` fırlatarak HTTP işleyicisini çökertebiliyor ve yarım kalan `.tmp` dosyalarını temizlemiyordu.
    # [ÇÖZÜM VE ÖNLEM] Tüm dosya/dizin işlemleri `try/except OSError` ile sarılıp temiz JSON hata yanıtına dönüştürüldü; oluşturulan `.tmp` geçici dosyalarının `finally` içinde kesin silinmesi sağlandı.
    active_tmp = None
    try:
        if os.path.islink(target_dir):
            raise OSError('Hedef yerel web kökü sembolik bağlantı olamaz.')
        src_real = os.path.realpath(son_hal_dir)
        os.makedirs(target_dir, exist_ok=True)
        dst_real = os.path.realpath(target_dir)
        keep_rel = set()
        copied_count = 0

        for dirpath, dirnames, filenames in os.walk(src_real, followlinks=False):
            for fname in sorted(filenames):
                src_f = os.path.join(dirpath, fname)
                if os.path.islink(src_f):
                    continue
                rel = os.path.relpath(src_f, src_real).replace(os.sep, '/')
                parts = rel.split('/')
                cur_dir = dst_real
                for seg in parts[:-1]:
                    cur_dir = os.path.join(cur_dir, seg)
                    if os.path.islink(cur_dir):
                        raise OSError('Hedef alt dizin sembolik bağlantı olamaz.')
                    os.makedirs(cur_dir, exist_ok=True)
                dst_f = os.path.join(dst_real, *parts)
                if os.path.islink(dst_f):
                    raise OSError('Hedef dosya sembolik bağlantı olamaz.')
                dst_f_real = os.path.realpath(dst_f)
                if not dst_f_real.startswith(dst_real + os.sep):
                    raise OSError('Hedef dosya yolu web kökü dışına çıkamaz.')
                tmp_f = f'{dst_f_real}.{os.getpid()}.{threading.get_ident()}.tmp'
                if os.path.islink(tmp_f):
                    raise OSError('Geçici dosya yolu güvenliği ihlali.')
                active_tmp = tmp_f
                shutil.copyfile(src_f, tmp_f)
                os.chmod(tmp_f, 0o644)
                os.replace(tmp_f, dst_f_real)
                active_tmp = None
                keep_rel.add(rel)
                copied_count += 1

        removed_count = 0
        for dirpath, dirnames, filenames in os.walk(dst_real, topdown=False):
            for fname in filenames:
                full_f = os.path.join(dirpath, fname)
                rel_f = os.path.relpath(full_f, dst_real).replace(os.sep, '/')
                if os.path.islink(full_f) or rel_f not in keep_rel:
                    os.unlink(full_f)
                    removed_count += 1
            for dname in dirnames:
                full_d = os.path.join(dirpath, dname)
                if os.path.islink(full_d):
                    os.unlink(full_d)
                else:
                    try:
                        os.rmdir(full_d)
                    except OSError:
                        pass

        return {
            'ok': True,
            'status': 'deployed',
            'mode': 'local_copy',
            'fileCount': copied_count,
            'removedCount': removed_count,
            'message': f'Statik site hedef sunucu dizinine atomik olarak eşitlendi ({copied_count} dosya'
                       + (f', {removed_count} eski dosya temizlendi).' if removed_count else ').'),
        }
    except OSError as exc:
        safe_detail = sanitize_git_output(str(exc), secret_values=(str(target_dir or ''),))
        return {
            'ok': False,
            'status': 'error',
            'errorCode': 'local_copy_io_error',
            'mode': 'local_copy',
            'message': (
                f'Yerel web köküne dosya kopyalama başarısız oldu ({safe_detail or "disk veya erişim izni hatası"}). '
                'Hedef dizin yazma izinlerini ve disk alanını kontrol edin.'
            ),
        }
    finally:
        if active_tmp and os.path.exists(active_tmp) and not os.path.islink(active_tmp):
            try:
                os.unlink(active_tmp)
            except OSError:
                pass


def _build_auto_change_summary(root_dir, staged_changes, publish_note=''):
    """Gerçek dosya farkından ve sayfa `<h1>` başlıklarından okunabilir Türkçe özet ve açıklama üretir."""
    added = list(staged_changes.get('added') or [])
    modified = list(staged_changes.get('modified') or [])
    deleted = list(staged_changes.get('deleted') or [])
    all_changed = sorted(set(added + modified + deleted))

    def _strip_son_hal(p):
        return p[len('son-hal/'):] if p.startswith('son-hal/') else p

    def _read_page_title(rel_path):
        full_p = os.path.join(root_dir, *rel_path.split('/'))
        if os.path.isfile(full_p) and not os.path.islink(full_p):
            try:
                with open(full_p, 'r', encoding='utf-8', errors='replace') as f:
                    h1 = extract_h1_title(f.read(65536))
                if h1:
                    return h1
            except OSError:
                pass
        return _strip_son_hal(rel_path)

    clean_note = _strip_ctrl(publish_note)[:120]
    added_dyn = [p for p in added if p.startswith('son-hal/') and p.endswith('.html') and _strip_son_hal(p) not in CORE_PAGE_LABELS]
    mod_dyn = [p for p in modified if p.startswith('son-hal/') and p.endswith('.html') and _strip_son_hal(p) not in CORE_PAGE_LABELS]
    del_dyn = [p for p in deleted if p.startswith('son-hal/') and p.endswith('.html') and _strip_son_hal(p) not in CORE_PAGE_LABELS]
    mod_core = [_strip_son_hal(p) for p in (added + modified) if p.startswith('son-hal/') and _strip_son_hal(p) in CORE_PAGE_LABELS]
    code_changed = [p for p in all_changed if not p.startswith('son-hal/') and p != 'DEGISIKLIKLER.md']

    if clean_note:
        summary = clean_note
    elif added_dyn and not del_dyn:
        if len(added_dyn) == 1:
            summary = f"{_read_page_title(added_dyn[0])[:52]} eklendi"
        else:
            summary = f"{len(added_dyn)} yeni sayfa/dosya eklendi"
    elif del_dyn and not added_dyn:
        summary = f"{len(del_dyn)} sayfa kaldırıldı, site arşivi güncellendi"
    elif mod_dyn:
        if len(mod_dyn) == 1:
            summary = f"{_read_page_title(mod_dyn[0])[:52]} güncellendi"
        else:
            summary = f"{len(mod_dyn)} kent dosyası/içerik sayfası güncellendi"
    elif mod_core:
        if len(mod_core) == 1:
            summary = f"{CORE_PAGE_LABELS[mod_core[0]]} güncellendi"
        else:
            summary = f"{len(mod_core)} temel site sayfası güncellendi"
    elif code_changed:
        summary = f"Proje kaynakları güncellendi ({len(code_changed)} dosya)"
    else:
        summary = f"Site çıktısı güncellendi (+{len(added)} / ~{len(modified)} / -{len(deleted)} dosya)"

    kind = 'CONTENT' if not code_changed else 'HYBRID'

    desc_parts = [f"Editörden tek tık otomatik yayın ile {len(all_changed)} dosya güncellendi (+{len(added)} eklendi, ~{len(modified)} güncellendi, -{len(deleted)} silindi)."]
    if clean_note:
        desc_parts.append(f"Yayın notu: {clean_note}")
    highlights = []
    for p in added_dyn[:5]:
        highlights.append(f"Eklendi: {_read_page_title(p)} ({_strip_son_hal(p)})")
    for p in mod_dyn[:5]:
        highlights.append(f"Güncellendi: {_read_page_title(p)} ({_strip_son_hal(p)})")
    for p in del_dyn[:5]:
        highlights.append(f"Kaldırıldı: {_strip_son_hal(p)}")
    for c in mod_core[:6]:
        highlights.append(f"Sayfa: {CORE_PAGE_LABELS[c]} ({c})")
    if highlights:
        desc_parts.append('Öne çıkan değişiklikler: ' + '; '.join(highlights) + '.')

    return {
        'kind': kind,
        'summary': summary,
        'description': '\n'.join(desc_parts),
        'files': all_changed[:30],
    }


def get_publish_pipeline_status(root_dir=ROOT_DIR, env_file=None):
    """Editör arayüzü için sır sızdırmayan birleşik yayın hazırlık durumunu döndürür."""
    current_ver = detect_project_version(root_dir)
    auto_status = get_automation_config_status(root_dir=root_dir, env_file=env_file)
    server_cfg = load_server_deploy_config(root_dir=root_dir, env_file=env_file)
    cf_status = get_cloudflare_status(root_dir=root_dir, env_file=env_file)
    gh_status = get_github_sync_status(root_dir=root_dir, env_file=env_file)
    pending_count = int((gh_status.get('changelog') or {}).get('pendingCount') or 0)
    allow_auto_bump = bool((auto_status.get('publicSummary') or {}).get('autoBumpPatchIfNoChangelog', True))
    will_bump = bool(pending_count == 0 and allow_auto_bump)
    next_ver = bump_patch_version(current_ver) if will_bump else current_ver

    return {
        'ok': True,
        'currentVersion': current_ver,
        'nextPublishVersion': next_ver,
        'willAutoBumpPatch': will_bump,
        'autoBumpPatchIfNoChangelog': allow_auto_bump,
        'automationConfig': auto_status,
        'serverDeploy': {
            'configured': server_cfg['configured'],
            'mode': server_cfg['mode'],
            'preferredMethod': server_cfg.get('preferredMethod', 'auto'),
            'targetHint': server_cfg['targetHint'],
            'configSource': server_cfg['configSource'],
            'configError': server_cfg['configError'],
        },
        'cloudflare': cf_status,
        'github': gh_status,
        'lastPublish': get_last_publish_result(),
    }


def _load_son_hal_files_from_disk(son_hal_dir):
    """CLI `http_agent` ve `deployOverride` dağıtımı için mevcut `son-hal/` dizininden güvenli dosya paketi listesi okur."""
    if not son_hal_dir or os.path.islink(son_hal_dir) or not os.path.isdir(son_hal_dir):
        raise OSError('son-hal/ çıktı dizini bulunamadı veya geçersiz.')
    base_real = os.path.realpath(son_hal_dir)
    out = []
    for dp, _, fns in os.walk(base_real, followlinks=False):
        for fn in sorted(fns):
            fp = os.path.join(dp, fn)
            if os.path.islink(fp):
                continue
            rel = os.path.relpath(fp, base_real).replace(os.sep, '/')
            _, ext = os.path.splitext(rel)
            if ext.lower() in SON_HAL_BINARY_EXTS:
                with open(fp, 'rb') as f:
                    b64 = base64.b64encode(f.read()).decode('ascii')
                out.append({'path': rel, 'content': b64, 'encoding': 'base64'})
            else:
                with open(fp, 'r', encoding='utf-8') as f:
                    out.append({'path': rel, 'content': f.read()})
    return out


def _prepare_http_agent_files(files_list, son_hal_dir, runtime_secrets=()):
    """`http_agent` ve `deployOverride` dağıtımı için dosya paketini hazırlar.

    [TESPİT EDİLEN SÜRÜM: V9.11.0] -> [DÜZELTİLEN SÜRÜM: V9.12.0]
    [HATA NEDENİ] `deployOverride` verilip `files_list=None` geldiğinde `_deploy_via_http_agent` fonksiyonuna `None` iletilerek boş dağıtım paketi gönderiliyordu.
    [ÇÖZÜM VE ÖNLEM] `files_list` `None` olduğunda `son-hal/` dizini diskten okunup `validate_son_hal_bundle` (Zero-JS + magic-byte + sıfır-sır) doğrulamasından geçirilir; boş/eksik veya ihlalli durumda kontrollü hata döner.
    """
    if files_list is not None:
        return files_list, None
    try:
        disk_files = _load_son_hal_files_from_disk(son_hal_dir)
    except (OSError, UnicodeDecodeError) as exc:
        safe_err = redact_secrets(str(exc), runtime_secrets)
        return None, {
            'ok': False,
            'status': 'error',
            'mode': 'http_agent',
            'configured': True,
            'message': f'Dağıtım paketi son-hal/ dizininden okunamadı: {safe_err}',
        }
    if not disk_files:
        return None, {
            'ok': False,
            'status': 'error',
            'mode': 'http_agent',
            'configured': True,
            'message': 'son-hal/ çıktı dizini boş; sunucuya boş dağıtım paketi gönderilmedi.',
        }
    try:
        validate_son_hal_bundle(disk_files, runtime_secrets=runtime_secrets)
    except ValueError as exc:
        safe_exc = redact_secrets(str(exc), runtime_secrets)
        is_sec = ('Güvenlik engeli' in safe_exc) or ('Zero-JS' in safe_exc) or ('RULE_' in safe_exc)
        return None, {
            'ok': False,
            'status': 'secret_blocked' if is_sec else 'error',
            'mode': 'http_agent',
            'configured': True,
            'message': f'Diskteki son-hal/ paketi doğrulamadan geçemedi: {safe_exc}',
        }
    return disk_files, None


def _validate_bundle_in_memory(files_list, runtime_secrets=(), verified_oids=None):
    """`files_list` paketinin yol, uzantı, magic-byte, Zero-JS ve sıfır-sır uyumunu tekil SSoT olarak denetler
    ve doğrulanmış `(blob_oid, 'son-hal/<rel>')` parmak izlerini paylaşılabilir tarama önbelleğine ekler."""
    validated = validate_son_hal_bundle(files_list, runtime_secrets=runtime_secrets)
    if isinstance(verified_oids, set):
        for rel, raw_bytes in validated:
            verified_oids.add((compute_git_blob_oid(raw_bytes), f'son-hal/{rel}'))
    return validated


def _call_write_son_hal(write_son_hal_fn, files_list, validated_bundle=None):
    """`write_son_hal_fn` ön-doğrulanmış (`prevalidated`) paket destekliyorsa mükerrer taramayı atlayarak yazar."""
    if validated_bundle is not None:
        try:
            sig = inspect.signature(write_son_hal_fn)
            if 'prevalidated' in sig.parameters:
                return write_son_hal_fn(files_list, prevalidated=validated_bundle)
        except (TypeError, ValueError):
            pass
    return write_son_hal_fn(files_list)


def run_full_publish_pipeline(
    *,
    root_dir=ROOT_DIR,
    son_hal_dir=None,
    files_list=None,
    write_son_hal_fn=None,
    publish_note='',
    env_file=None,
    deploy_override=None,
    skip_server_deploy=False,
    skip_cloudflare_purge=False,
    skip_github_sync=False,
    dry_run=False,
    no_tag=False,
    publish_mode='release',
    sync_scope='all',
    github_overrides=None,
    github_api_base='https://api.github.com',
    progress_callback=None,
):
    """Tek tıkla uçtan uca otomatik yayın: Tekil Kilit + Güvenlik Kapısı -> Derleme -> Salt-Okunur GitHub Ön Kontrol -> Sunucu -> Cloudflare -> Sürüm Numaralı GitHub.

    [TESPİT EDİLEN SÜRÜM: V9.12.0] -> [DÜZELTİLEN SÜRÜM: V9.13.0]
    [HATA NEDENİ] Süreçler arası tek dosya kilidi yalnızca Stage 4'te alınıyor (TOCTOU), canlı sunucu/Cloudflare aşamaları GitHub ön kontrolünden önce çalışıyor, aynı dosya/sır taraması bir yayında 4–6 kez tekrarlanıyor, `sync_github_repo_protection` rutin yayın yolunda duruyor ve `tagOk=False` `overallStatus: 'success'` olarak yutuluyordu.
    [ÇÖZÜM VE ÖNLEM] Tek süreç+dosya kilidi altında birleşik akış, canlı sunucu öncesi salt-okunur `preflight_github_sync`, paylaşılabilir `verified_oids` tekil tarama önbelleği, rutin yayından `sync_github_repo_protection` kaldırılması ve `tagOk=False` -> `partial` yukarı taşıması eklendi.
    """
    if not _PUBLISH_EXEC_LOCK.acquire(blocking=False):
        return {
            'ok': False,
            'busy': True,
            'overallStatus': 'error',
            'timestamp': _now_iso_utc(),
            'message': 'Başka bir yayınlama işlemi şu an çalışıyor; tamamlanmasını bekleyin.',
        }

    ts = _now_iso_utc()
    son_hal_target = son_hal_dir or os.path.join(root_dir, 'son-hal')
    raw_mode = str(publish_mode or 'release').strip().lower()
    eff_publish_mode = 'content_only' if raw_mode in ('content_only', 'content-only', 'content') else 'release'
    raw_scope = str(sync_scope or 'all').strip().lower()
    eff_sync_scope = raw_scope if raw_scope in ('publish', 'all') else 'all'
    eff_no_tag = bool(no_tag or eff_publish_mode == 'content_only')
    include_version_anchors = (eff_publish_mode != 'content_only')
    eff_gh_overrides = dict(github_overrides) if isinstance(github_overrides, dict) else {}
    if eff_no_tag:
        eff_gh_overrides['no_tag'] = True
    pipeline_file_lock_fd = None
    verified_oids = set()

    live_stages = {
        'config': {'ok': False, 'status': 'pending', 'message': 'Bekliyor...'},
        'build': {'ok': False, 'status': 'pending', 'message': 'Bekliyor...'},
        'server': {'ok': False, 'status': 'pending', 'message': 'Bekliyor...'},
        'cloudflare': {'ok': False, 'status': 'pending', 'message': 'Bekliyor...'},
        'github': {'ok': False, 'status': 'pending', 'message': 'Bekliyor...'},
    }

    def _emit_progress(stage_name, stage_state, summary_msg=''):
        if stage_name in live_stages and isinstance(stage_state, dict):
            live_stages[stage_name] = dict(stage_state)
        if callable(progress_callback):
            try:
                progress_callback({
                    'type': 'stage',
                    'stage': stage_name,
                    'stageState': dict(stage_state) if isinstance(stage_state, dict) else {},
                    'stages': {k: dict(v) for k, v in live_stages.items()},
                    'message': summary_msg or (stage_state.get('message', '') if isinstance(stage_state, dict) else ''),
                    'dryRun': bool(dry_run),
                    'publishMode': eff_publish_mode,
                    'syncScope': eff_sync_scope,
                    'timestamp': _now_iso_utc(),
                })
            except Exception:
                pass

    try:
        # Süreçler arası tek dosya kilidi (TOCTOU boşluğunu kapatır; dry_run=True iken disk/kilit yazılmaz)
        gh_cfg = load_github_sync_config(root_dir=root_dir, env_file=env_file, overrides=eff_gh_overrides)
        if not dry_run and gh_cfg.get('lock_file'):
            pipeline_file_lock_fd = _acquire_github_file_lock(
                gh_cfg['lock_file'],
                min(int(gh_cfg.get('lock_timeout') or 60), 15),
            )
            if pipeline_file_lock_fd is None:
                return {
                    'ok': False,
                    'busy': True,
                    'overallStatus': 'error',
                    'errorCode': 'lock_timeout',
                    'dryRun': False,
                    'publishMode': eff_publish_mode,
                    'syncScope': eff_sync_scope,
                    'timestamp': ts,
                    'version': detect_project_version(root_dir),
                    'stages': live_stages,
                    'message': 'Başka bir süreçte aktif GitHub/yayın kilidi bulunuyor; tamamlanmasını bekleyin.',
                }

        # AŞAMA 0: Yapılandırma Doğrulama, Arındırılmış Kamusal Senkronizasyon ve Fail-Closed Sızıntı Kapısı
        _emit_progress('config', {'ok': False, 'status': 'running', 'message': 'Yapılandırma ve sızıntı güvenlik kapısı kontrol ediliyor...'})
        auto_status = get_automation_config_status(root_dir=root_dir, env_file=env_file)
        runtime_secrets = collect_runtime_secret_values(root_dir=root_dir, env_file=env_file)
        if isinstance(deploy_override, dict) and deploy_override.get('token'):
            runtime_secrets = collect_runtime_secret_values(
                root_dir=root_dir,
                env_file=env_file,
                extra_secrets=(deploy_override.get('token', ''),),
            )

        if not auto_status['secretGuardOk'] or auto_status['configErrors']:
            is_sec = not auto_status['secretGuardOk']
            first_msg = (
                auto_status['securityFindings'][0]['message']
                if auto_status['securityFindings']
                else auto_status['configErrors'][0]
            )
            cfg_fail = {'ok': False, 'status': 'secret_blocked' if is_sec else 'error', 'message': first_msg}
            _emit_progress('config', cfg_fail, first_msg)
            blocked_res = {
                'ok': False,
                'overallStatus': 'secret_blocked' if is_sec else 'error',
                'dryRun': bool(dry_run),
                'publishMode': eff_publish_mode,
                'syncScope': eff_sync_scope,
                'timestamp': ts,
                'version': detect_project_version(root_dir),
                'autoBumpedVersion': False,
                'missingFields': auto_status.get('missingFields') or [],
                'stages': {
                    'config': cfg_fail,
                    'build': {'ok': False, 'status': 'skipped', 'message': 'Güvenlik kapısı nedeniyle başlatılmadı.'},
                    'server': {'ok': False, 'status': 'skipped', 'message': 'Atlandı.'},
                    'cloudflare': {'ok': False, 'status': 'skipped', 'message': 'Atlandı.'},
                    'github': {'ok': False, 'status': 'skipped', 'message': 'Atlandı.'},
                },
                'message': f'Yayın durduruldu (yapılandırma güvenlik kapısı): {first_msg}',
            }
            if not dry_run:
                _set_last_publish_result(blocked_res)
            return blocked_res

        pub_summary = auto_status.get('publicSummary') or {}
        pub_sync_res = {'ok': True, 'status': 'noop', 'synced': False, 'message': f'{PUBLIC_CONFIG_FILENAME} güncel.'}
        if pub_summary.get('syncPublicConfigOnPublish', True):
            try:
                pub_sync_res = sync_public_config_from_local(root_dir=root_dir, dry_run=dry_run)
            except OSError as exc:
                pub_sync_res = {
                    'ok': False,
                    'status': 'error',
                    'message': f'{PUBLIC_CONFIG_FILENAME} güncellenemedi: {redact_secrets(str(exc), runtime_secrets)}',
                }
            if not pub_sync_res.get('ok'):
                is_sec = pub_sync_res.get('status') == 'secret_blocked'
                sync_msg = pub_sync_res.get('message') or 'Kamusal yapılandırma senkronizasyonu güvenlik kapısınca durduruldu (***).'
                cfg_fail = {'ok': False, 'status': 'secret_blocked' if is_sec else 'error', 'message': sync_msg}
                _emit_progress('config', cfg_fail, sync_msg)
                blocked_res = {
                    'ok': False,
                    'overallStatus': 'secret_blocked' if is_sec else 'error',
                    'dryRun': bool(dry_run),
                    'publishMode': eff_publish_mode,
                    'syncScope': eff_sync_scope,
                    'timestamp': ts,
                    'version': detect_project_version(root_dir),
                    'autoBumpedVersion': False,
                    'missingFields': auto_status.get('missingFields') or [],
                    'stages': {
                        'config': cfg_fail,
                        'build': {'ok': False, 'status': 'skipped', 'message': 'Güvenlik kapısı nedeniyle başlatılmadı.'},
                        'server': {'ok': False, 'status': 'skipped', 'message': 'Atlandı.'},
                        'cloudflare': {'ok': False, 'status': 'skipped', 'message': 'Atlandı.'},
                        'github': {'ok': False, 'status': 'skipped', 'message': 'Atlandı.'},
                    },
                    'message': f'Yayın durduruldu: {sync_msg}',
                }
                if not dry_run:
                    _set_last_publish_result(blocked_res)
                return blocked_res

        # Çalışma dizini + Git indeksi tekil ön sızıntı taraması (fail-closed; verified_oids Stage 4 ile paylaşılır)
        if pub_summary.get('requireSecretGuard', True):
            ws_audit = audit_workspace_security(
                root_dir,
                sync_mode='project',
                runtime_secrets=runtime_secrets,
                verified_oids=verified_oids,
                exclude_rel_prefixes=('son-hal/',) if (files_list is not None and callable(write_son_hal_fn)) else (),
            )
            if not ws_audit.get('ok'):
                all_hits = (ws_audit.get('contentFindings') or []) + (ws_audit.get('gitIndexFindings') or [])
                rules_txt = ', '.join(sorted({h['rule'] for h in all_hits}))
                paths_txt = ', '.join(sorted({h['path'] for h in all_hits})[:6])
                guard_msg = (
                    f'Sızıntı tarama kapısı yayını durdurdu ({rules_txt} | dosyalar: {paths_txt} | '
                    f'tespit edilen hassas değer gizlendi: ***). Gizli bilgileri yalnızca '
                    f'{LOCAL_CONFIG_FILENAME} dosyasına taşıyın.'
                )
                cfg_fail = {
                    'ok': False,
                    'status': 'secret_blocked',
                    'rules': sorted({h['rule'] for h in all_hits}),
                    'paths': sorted({h['path'] for h in all_hits})[:10],
                    'message': guard_msg,
                }
                _emit_progress('config', cfg_fail, guard_msg)
                blocked_res = {
                    'ok': False,
                    'overallStatus': 'secret_blocked',
                    'dryRun': bool(dry_run),
                    'publishMode': eff_publish_mode,
                    'syncScope': eff_sync_scope,
                    'timestamp': ts,
                    'version': detect_project_version(root_dir),
                    'autoBumpedVersion': False,
                    'missingFields': auto_status.get('missingFields') or [],
                    'stages': {
                        'config': cfg_fail,
                        'build': {'ok': False, 'status': 'skipped', 'message': 'Sızıntı engeli nedeniyle durduruldu.'},
                        'server': {'ok': False, 'status': 'skipped', 'message': 'Atlandı.'},
                        'cloudflare': {'ok': False, 'status': 'skipped', 'message': 'Atlandı.'},
                        'github': {'ok': False, 'status': 'skipped', 'message': 'Atlandı.'},
                    },
                    'message': guard_msg,
                }
                if not dry_run:
                    _set_last_publish_result(blocked_res)
                return blocked_res

        config_stage = {
            'ok': True,
            'status': 'dry_run' if dry_run else ('synced' if pub_sync_res.get('synced') else 'ok'),
            'publicSynced': bool(pub_sync_res.get('synced')),
            'wouldSyncPublic': bool(pub_sync_res.get('wouldSync')),
            'configSource': auto_status.get('configSource', 'defaults'),
            'message': (
                f'Güvenlik kapısı temiz (0 sızıntı). {pub_sync_res.get("message", "")}'.strip()
            ),
        }
        _emit_progress('config', config_stage)

        # AŞAMA 1: Tekil Zero-JS + Sıfır-Sır Doğrulama ve son-hal/ Atomik Derleme
        _emit_progress('build', {'ok': False, 'status': 'running', 'message': 'Zero-JS statik site doğrulanıyor ve derleniyor...'})
        if files_list is not None and callable(write_son_hal_fn):
            try:
                validated_bundle = _validate_bundle_in_memory(
                    files_list,
                    runtime_secrets=runtime_secrets,
                    verified_oids=verified_oids,
                )
                if dry_run:
                    build_stage = {
                        'ok': True,
                        'status': 'dry_run',
                        'fileCount': len(validated_bundle),
                        'indexPath': 'son-hal/index.html',
                        'previewUrl': '/son-hal/index.html',
                        'message': f'Deneme doğrulaması geçti: Zero-JS ve sıfır-sır statik site paketi temiz ({len(validated_bundle)} dosya; diske yazılmadı).',
                    }
                else:
                    written_files = _call_write_son_hal(write_son_hal_fn, files_list, validated_bundle=validated_bundle)
                    build_stage = {
                        'ok': True,
                        'status': 'ok',
                        'fileCount': len(written_files),
                        'indexPath': 'son-hal/index.html',
                        'previewUrl': '/son-hal/index.html',
                        'message': f'Zero-JS ve sıfır-sır statik site doğrulandı ve son-hal/ klasörüne yazıldı ({len(written_files)} dosya).',
                    }
            except (ValueError, OSError) as exc:
                safe_exc = redact_secrets(str(exc), runtime_secrets)
                is_sec_exc = ('Güvenlik engeli' in safe_exc) or ('RULE_' in safe_exc) or ('sızıntı' in safe_exc.lower())
                build_fail = {'ok': False, 'status': 'secret_blocked' if is_sec_exc else 'error', 'message': safe_exc}
                _emit_progress('build', build_fail, safe_exc)
                err_res = {
                    'ok': False,
                    'overallStatus': 'secret_blocked' if is_sec_exc else 'error',
                    'dryRun': bool(dry_run),
                    'publishMode': eff_publish_mode,
                    'syncScope': eff_sync_scope,
                    'timestamp': ts,
                    'version': detect_project_version(root_dir),
                    'autoBumpedVersion': False,
                    'missingFields': auto_status.get('missingFields') or [],
                    'stages': {
                        'config': config_stage,
                        'build': build_fail,
                        'server': {'ok': False, 'status': 'skipped', 'message': 'Derleme başarısız olduğu için sunucu yüklemesi başlatılmadı.'},
                        'cloudflare': {'ok': False, 'status': 'skipped', 'message': 'Atlandı.'},
                        'github': {'ok': False, 'status': 'skipped', 'message': 'Atlandı.'},
                    },
                    'message': f'Yayın durduruldu (derleme/Zero-JS/sızıntı doğrulama hatası): {safe_exc}',
                }
                if not dry_run:
                    _set_last_publish_result(err_res)
                return err_res
        else:
            if not os.path.isfile(os.path.join(son_hal_target, 'index.html')):
                build_fail = {'ok': False, 'status': 'error', 'message': 'son-hal/index.html bulunamadı.'}
                _emit_progress('build', build_fail)
                err_res = {
                    'ok': False,
                    'overallStatus': 'error',
                    'dryRun': bool(dry_run),
                    'publishMode': eff_publish_mode,
                    'syncScope': eff_sync_scope,
                    'timestamp': ts,
                    'version': detect_project_version(root_dir),
                    'autoBumpedVersion': False,
                    'missingFields': auto_status.get('missingFields') or [],
                    'stages': {
                        'config': config_stage,
                        'build': build_fail,
                        'server': {'ok': False, 'status': 'skipped', 'message': 'Atlandı.'},
                        'cloudflare': {'ok': False, 'status': 'skipped', 'message': 'Atlandı.'},
                        'github': {'ok': False, 'status': 'skipped', 'message': 'Atlandı.'},
                    },
                    'message': 'son-hal/index.html bulunamadı; önce statik site çıktısını üretin.',
                }
                if not dry_run:
                    _set_last_publish_result(err_res)
                return err_res
            son_hal_audit = audit_workspace_security(
                son_hal_target,
                sync_mode='static-site',
                runtime_secrets=runtime_secrets,
                verified_oids=verified_oids,
                skip_git_index=True,
            )
            if not son_hal_audit.get('ok'):
                hits = son_hal_audit.get('contentFindings') or []
                rules_txt = ', '.join(sorted({h['rule'] for h in hits}))
                err_msg = f'Güvenlik engeli: son-hal/ statik çıktısında Zero-JS veya sızıntı ihlali bulundu ({rules_txt} | ***).'
                build_fail = {'ok': False, 'status': 'secret_blocked', 'message': err_msg}
                _emit_progress('build', build_fail, err_msg)
                err_res = {
                    'ok': False,
                    'overallStatus': 'secret_blocked',
                    'dryRun': bool(dry_run),
                    'publishMode': eff_publish_mode,
                    'syncScope': eff_sync_scope,
                    'timestamp': ts,
                    'version': detect_project_version(root_dir),
                    'autoBumpedVersion': False,
                    'missingFields': auto_status.get('missingFields') or [],
                    'stages': {
                        'config': config_stage,
                        'build': build_fail,
                        'server': {'ok': False, 'status': 'skipped', 'message': 'Atlandı.'},
                        'cloudflare': {'ok': False, 'status': 'skipped', 'message': 'Atlandı.'},
                        'github': {'ok': False, 'status': 'skipped', 'message': 'Atlandı.'},
                    },
                    'message': err_msg,
                }
                if not dry_run:
                    _set_last_publish_result(err_res)
                return err_res
            build_stage = {
                'ok': True,
                'status': 'dry_run' if dry_run else 'ok',
                'fileCount': son_hal_audit.get('includedCount', 0),
                'indexPath': 'son-hal/index.html',
                'previewUrl': '/son-hal/index.html',
                'message': f"Mevcut son-hal/ çıktısı Zero-JS ve sıfır-sır açısından doğrulandı ({son_hal_audit.get('includedCount', 0)} dosya).",
            }
        _emit_progress('build', build_stage)

        # AŞAMA 1.5 (Canlı Yayında Sunucu/Cloudflare ÖNCESİ): Salt-Okunur GitHub Ön Kontrolü
        # Dal/çakışma/yetki/uzak-URL/kirli-kaynak sorunu varsa canlı sunucuya ve Cloudflare'e dokunmadan erken dur.
        if (
            not dry_run
            and not skip_github_sync
            and gh_cfg.get('enabled')
            and gh_cfg.get('configured')
        ):
            _emit_progress('github', {'ok': False, 'status': 'running', 'message': 'Canlı sunucu öncesi GitHub dal, yetki ve uzak depo ön kontrolü yapılıyor...'})
            gh_preflight = preflight_github_sync(
                root_dir=root_dir,
                env_file=env_file,
                overrides=eff_gh_overrides,
                sync_scope=eff_sync_scope,
                include_version_anchors=include_version_anchors,
                dry_run=False,
            )
            if not gh_preflight.get('ok'):
                pf_status = gh_preflight.get('status') or 'error'
                pf_msg = gh_preflight.get('message') or 'GitHub yayın ön kontrolü başarısız oldu.'
                srv_blocked = {
                    'ok': False,
                    'status': 'skipped',
                    'blockedBy': 'github_preflight',
                    'configured': True,
                    'message': 'GitHub yayın ön kontrolü başarısız olduğu için canlı sunucuya aktarım başlatılmadı.',
                }
                cf_blocked = {
                    'ok': False,
                    'status': 'skipped',
                    'blockedBy': 'github_preflight',
                    'configured': True,
                    'message': 'GitHub yayın ön kontrolü başarısız olduğu için Cloudflare önbelleği temizlenmedi.',
                }
                gh_fail = dict(gh_preflight)
                gh_fail['preflightBlocked'] = True
                gh_fail['version'] = detect_project_version(root_dir)
                _emit_progress('server', srv_blocked)
                _emit_progress('cloudflare', cf_blocked)
                _emit_progress('github', gh_fail, pf_msg)
                pf_overall = 'secret_blocked' if pf_status == 'secret_blocked' else 'error'
                pf_res = {
                    'ok': False,
                    'overallStatus': pf_overall,
                    'errorCode': gh_preflight.get('errorCode', 'github_preflight_failed'),
                    'dryRun': False,
                    'publishMode': eff_publish_mode,
                    'syncScope': eff_sync_scope,
                    'timestamp': ts,
                    'publishedAt': int(time.time() * 1000),
                    'version': detect_project_version(root_dir),
                    'autoBumpedVersion': False,
                    'commitHash': '',
                    'commitSubject': '',
                    'tagName': '',
                    'tagStatus': 'skipped',
                    'pushedTags': [],
                    'preservedLocalCount': 0,
                    'preservedLocalFiles': [],
                    'indexPath': build_stage.get('indexPath', 'son-hal/index.html'),
                    'previewUrl': build_stage.get('previewUrl', '/son-hal/index.html'),
                    'fileCount': build_stage.get('fileCount', 0),
                    'missingFields': auto_status.get('missingFields') or [],
                    'stages': {
                        'config': config_stage,
                        'build': build_stage,
                        'server': srv_blocked,
                        'cloudflare': cf_blocked,
                        'github': gh_fail,
                    },
                    'message': f'Yayın ön kontrolünde durduruldu (canlı sunucu ve Cloudflare değiştirilmedi): {pf_msg}',
                }
                _set_last_publish_result(pf_res)
                return pf_res
            _emit_progress('github', {'ok': False, 'status': 'pending', 'message': 'Ön kontrol geçti; sunucu aktarımı bekleniyor...'})

        # AŞAMA 2: Otomatik Sunucu Dağıtımı
        _emit_progress('server', {'ok': False, 'status': 'running', 'message': 'Sunucu dağıtım hedefi işleniyor...'})
        server_cfg = load_server_deploy_config(root_dir=root_dir, env_file=env_file)
        if skip_server_deploy:
            server_stage = {
                'ok': True,
                'status': 'skipped',
                'mode': server_cfg['mode'],
                'configured': server_cfg['configured'],
                'message': 'Bu işlem için sunucu yüklemesi atlandı.',
            }
        elif dry_run:
            if isinstance(deploy_override, dict) and deploy_override.get('url'):
                url_ok, safe_u = _is_safe_http_deploy_url(deploy_override.get('url', ''))
                server_stage = {
                    'ok': url_ok,
                    'status': 'dry_run' if url_ok else 'error',
                    'mode': 'http_agent',
                    'configured': url_ok,
                    'message': (
                        f'Deneme modu: özel deploy uç noktası hazır ({safe_u}); gerçek gönderim yapılmadı.'
                        if url_ok
                        else 'Özel deploy uç noktası geçersiz (uzak sunucu için https:// zorunludur).'
                    ),
                }
            elif server_cfg['configured']:
                server_stage = {
                    'ok': True,
                    'status': 'dry_run',
                    'mode': server_cfg['mode'],
                    'configured': True,
                    'targetHint': server_cfg['targetHint'],
                    'message': f"Deneme modu: sunucu dağıtım hedefi doğrulandı ({server_cfg['targetHint']}); gerçek yükleme yapılmadı.",
                }
            else:
                server_stage = {
                    'ok': False,
                    'status': 'skipped',
                    'mode': server_cfg['mode'],
                    'configured': False,
                    'message': server_cfg['configError'] or (
                        f'Sunucu yükleme hedefi henüz tanımlanmadı ({LOCAL_CONFIG_FILENAME} içinde '
                        'sensitive.serverDeploy.sshHost, agentUrl veya localWebRoot doldurun).'
                    ),
                }
        elif isinstance(deploy_override, dict) and deploy_override.get('url'):
            agent_files, prep_err = _prepare_http_agent_files(files_list, son_hal_target, runtime_secrets=runtime_secrets)
            if prep_err is not None:
                server_stage = prep_err
            else:
                server_stage = _deploy_via_http_agent(
                    agent_files,
                    deploy_override.get('url', ''),
                    deploy_override.get('token', ''),
                )
                server_stage['configured'] = True
        elif not server_cfg['configured']:
            server_stage = {
                'ok': False,
                'status': 'skipped',
                'mode': server_cfg['mode'],
                'configured': False,
                'message': server_cfg['configError'] or (
                    f'Sunucu yükleme hedefi henüz tanımlanmadı ({LOCAL_CONFIG_FILENAME} içinde '
                    'sensitive.serverDeploy.sshHost, agentUrl veya localWebRoot doldurun).'
                ),
            }
        elif server_cfg['mode'] == 'ssh_rsync':
            server_stage = _deploy_via_ssh_rsync(son_hal_target, server_cfg)
            server_stage['configured'] = True
        elif server_cfg['mode'] == 'http_agent':
            agent_files, prep_err = _prepare_http_agent_files(files_list, son_hal_target, runtime_secrets=runtime_secrets)
            if prep_err is not None:
                server_stage = prep_err
            else:
                server_stage = _deploy_via_http_agent(agent_files, server_cfg['agentUrl'], server_cfg['_agentCred'])
                server_stage['configured'] = True
        elif server_cfg['mode'] == 'local_copy':
            server_stage = _deploy_via_local_copy(son_hal_target, server_cfg['localWebRoot'])
            server_stage['configured'] = True
        else:
            server_stage = {
                'ok': False,
                'status': 'skipped',
                'mode': 'none',
                'configured': False,
                'message': f'Sunucu hedefi yapılandırılmadı ({LOCAL_CONFIG_FILENAME}).',
            }
        _emit_progress('server', server_stage)

        # AŞAMA 3: Otomatik Cloudflare Purge Everything
        # [TESPİT EDİLEN SÜRÜM: V9.11.0] -> [DÜZELTİLEN SÜRÜM: V9.12.0]
        # [HATA NEDENİ] Sunucu dağıtımı başarısız (`error`) veya atlanmış (`skipped`) iken Cloudflare Purge Everything yine de çağrılıyordu.
        # [ÇÖZÜM VE ÖNLEM] Canlı modda yalnızca `server_stage['status'] == 'deployed'` olduğunda önbellek temizliği çalıştırılır; aksi halde gerekçeli `skipped` döner.
        _emit_progress('cloudflare', {'ok': False, 'status': 'running', 'message': 'Cloudflare önbellek aşaması değerlendiriliyor...'})
        cf_cfg = load_cloudflare_config(root_dir=root_dir, env_file=env_file)
        if skip_cloudflare_purge or not cf_cfg.get('purge_on_publish', True):
            cf_stage = {
                'ok': True if dry_run else False,
                'status': 'skipped',
                'configured': cf_cfg['configured'],
                'message': 'Bu işlem için Cloudflare önbellek temizliği atlandı.',
            }
        elif not dry_run and server_stage.get('status') != 'deployed':
            reason_lbl = (
                'Sunucu dağıtımı başarısız olduğu için'
                if server_stage.get('status') in ('error', 'secret_blocked')
                else 'Sunucu dağıtımı çalıştırılmadığı/atlandığı için'
            )
            cf_stage = {
                'ok': False,
                'status': 'skipped',
                'blockedBy': 'server_not_deployed',
                'configured': cf_cfg['configured'],
                'message': f'{reason_lbl} Cloudflare kenar önbelleği temizliği atlandı.',
            }
        elif not cf_cfg['configured']:
            cf_stage = {
                'ok': False,
                'status': 'skipped',
                'configured': False,
                'message': f'Cloudflare önbellek temizleme ({LOCAL_CONFIG_FILENAME}) yapılandırılmadı; atlandı.',
            }
        elif dry_run:
            cf_stage = {
                'ok': True,
                'status': 'dry_run',
                'configured': True,
                'message': 'Deneme modu: Cloudflare Zone ID ve API Token doğrulandı; gerçek Purge yalnızca başarılı sunucu yüklemesinden sonra çalışır.',
            }
        else:
            cf_stage = cf_purge_everything(root_dir=root_dir, env_file=env_file)
        _emit_progress('cloudflare', cf_stage)

        # AŞAMA 4: Otomatik Sürüm Numaralı, Semantik Etiketli & Değişiklik Yorumlu GitHub Senkronizasyonu
        _emit_progress('github', {'ok': False, 'status': 'running', 'message': 'GitHub senkronizasyonu hazırlanıyor...'})
        active_version = detect_project_version(root_dir)
        auto_bumped = False
        allow_auto_bump = bool(pub_summary.get('autoBumpPatchIfNoChangelog', True)) and (eff_publish_mode != 'content_only')

        # [TESPİT EDİLEN SÜRÜM: V9.11.0] -> [DÜZELTİLEN SÜRÜM: V9.12.0]
        # [HATA NEDENİ] Sunucu dağıtımı `error` durumuna düştüğünde GitHub otomatik sürüm artışı, push ve etiketleme/Release yine de çalışarak canlı site ile GitHub deposunu ayrıştırıyordu; ayrıca `append_changelog_entry` hatasında 4 SSoT sürüm çapası geri alınmıyordu.
        # [ÇÖZÜM VE ÖNLEM] Sunucu dağıtımı `error`/`secret_blocked` iken GitHub sürüm artışı, gönderimi ve etiketleme/Release fail-closed durduruldu; tek-geçişli `before_commit_hook` içinde `append_changelog_entry` hatasında kesin `_restore_file_snapshots` geri alması eklendi.
        if skip_github_sync:
            gh_stage = {
                'ok': False,
                'status': 'skipped',
                'configured': gh_cfg['configured'],
                'version': active_version,
                'commitHash': '',
                'commitSubject': '',
                'tagName': '',
                'tagStatus': 'skipped',
                'message': 'Bu işlem için GitHub yüklemesi atlandı.',
            }
        elif not dry_run and server_stage.get('status') in ('error', 'secret_blocked'):
            gh_stage = {
                'ok': False,
                'status': 'skipped',
                'blockedBy': 'server_error',
                'configured': gh_cfg['configured'],
                'version': active_version,
                'commitHash': '',
                'commitSubject': '',
                'tagName': '',
                'tagStatus': 'skipped',
                'message': (
                    'Sunucu dağıtımı başarısız olduğu için canlı site ile GitHub deposunun ayrışmasını önlemek '
                    'amacıyla otomatik sürüm artışı, GitHub gönderimi ve sürüm etiketi/Release adımı durduruldu. '
                    'Sunucu hatasını giderip yeniden yayınlayın.'
                ),
            }
        elif not gh_cfg['enabled'] or not gh_cfg['configured']:
            gh_stage = {
                'ok': False,
                'status': 'skipped',
                'configured': gh_cfg['configured'],
                'version': active_version,
                'commitHash': '',
                'commitSubject': '',
                'tagName': '',
                'tagStatus': 'skipped',
                'message': gh_cfg['config_error'] or 'GitHub otomatik senkronizasyonu yapılandırılmadı.',
            }
        elif dry_run:
            gh_stage = sync_to_github(
                root_dir=root_dir,
                env_file=env_file,
                dry_run=True,
                overrides=eff_gh_overrides,
                publish_note=_strip_ctrl(publish_note)[:120],
                no_tag=eff_no_tag,
                sync_scope=eff_sync_scope,
                skip_public_config_sync=True,
                verified_oids=verified_oids,
                include_version_anchors=include_version_anchors,
            )
            gh_stage['version'] = active_version
        else:
            rollback_snapshots = {}
            created_archives = []
            clean_note = _strip_ctrl(publish_note)[:120]

            def _auto_bump_before_commit(hook_ctx):
                nonlocal rollback_snapshots, created_archives, active_version, auto_bumped
                staged_changes = hook_ctx.get('stagedChanges') or {}
                unsynced_entries = hook_ctx.get('unsyncedEntries') or []
                total_staged_diff = int(hook_ctx.get('totalChanges') or 0)
                if not (
                    gh_cfg['sync_mode'] == 'project'
                    and total_staged_diff > 0
                    and len(unsynced_entries) == 0
                    and allow_auto_bump
                ):
                    return {'ok': True, 'updatedPaths': []}

                next_ver = bump_patch_version(active_version)
                auto_meta = _build_auto_change_summary(root_dir, staged_changes, publish_note=clean_note)
                changelog_path = gh_cfg['changelog_file']
                old_changelog_text = None
                try:
                    if os.path.isfile(changelog_path) and not os.path.islink(changelog_path):
                        with open(changelog_path, 'r', encoding='utf-8') as f:
                            old_changelog_text = f.read()

                    rollback_snapshots = sync_project_version_anchors(root_dir, next_ver)
                    rollback_snapshots[changelog_path] = old_changelog_text

                    if len(rollback_snapshots) >= 6:
                        ver_chk = verify_project_version_anchors(root_dir=root_dir)
                        if not ver_chk.get('ok'):
                            raise RuntimeError(
                                'Sürüm çapası doğrulaması başarısız: ' + '; '.join(ver_chk.get('mismatches') or [])
                            )

                    append_res = append_changelog_entry(
                        changelog_path,
                        gh_cfg['archive_dir'],
                        version=next_ver,
                        kind=auto_meta['kind'],
                        author='Salih Berat YERCEL Editör (Otomatik Yayın)',
                        summary=auto_meta['summary'],
                        files=auto_meta['files'],
                        description=auto_meta['description'],
                        max_bytes=gh_cfg['max_changelog_bytes'],
                        root_dir=root_dir,
                    )
                    if append_res.get('rotated') and append_res.get('archivePath'):
                        created_archives.append(append_res['archivePath'])
                    active_version = next_ver
                    auto_bumped = True

                    updated_rel_paths = [
                        'Editör.html',
                        'js/core/namespace.js',
                        'js/core/defaults.js',
                        'contract.md',
                        'README.md',
                    ]
                    try:
                        updated_rel_paths.append(os.path.relpath(changelog_path, root_dir).replace(os.sep, '/'))
                    except ValueError:
                        updated_rel_paths.append(DEFAULT_ACTIVE_FILENAME)
                    for arch_p in created_archives:
                        try:
                            updated_rel_paths.append(os.path.relpath(arch_p, root_dir).replace(os.sep, '/'))
                        except ValueError:
                            pass
                    return {'ok': True, 'updatedPaths': updated_rel_paths}
                except (OSError, TimeoutError, ValueError, RuntimeError) as exc:
                    _restore_file_snapshots(rollback_snapshots, created_paths=created_archives)
                    rollback_snapshots = {}
                    created_archives = []
                    active_version = detect_project_version(root_dir)
                    auto_bumped = False
                    safe_exc = redact_secrets(str(exc), runtime_secrets)
                    return {
                        'ok': False,
                        'status': 'lock_timeout' if isinstance(exc, TimeoutError) else 'error',
                        'errorCode': 'changelog_lock_timeout' if isinstance(exc, TimeoutError) else 'changelog_write_error',
                        'message': (
                            f'Otomatik sürüm veya DEGISIKLIKLER.md yazımı tamamlanamadı ({safe_exc}); '
                            '5 sürüm dosyası atomik olarak önceki haline geri alındı.'
                        ),
                    }

            gh_stage = sync_to_github(
                root_dir=root_dir,
                env_file=env_file,
                dry_run=False,
                overrides=eff_gh_overrides,
                publish_note=clean_note,
                no_tag=eff_no_tag,
                sync_scope=eff_sync_scope,
                skip_public_config_sync=True,
                before_commit_hook=_auto_bump_before_commit,
                lock_held=(pipeline_file_lock_fd is not None),
                verified_oids=verified_oids,
                include_version_anchors=include_version_anchors,
            )
            gh_stage['version'] = active_version
            # Commit push başarısız olduysa 5 sürüm dosyasını ve günlüğü geri al;
            # commit gönderilip yalnız etiket push başarısız olduysa (`partial`) geri alma yapma!
            if (
                auto_bumped
                and not gh_stage.get('ok')
                and gh_stage.get('status') != 'partial'
                and not gh_stage.get('commitPushed')
            ):
                _restore_file_snapshots(rollback_snapshots, created_paths=created_archives)
                active_version = detect_project_version(root_dir)
                auto_bumped = False
                gh_stage['version'] = active_version

        # AŞAMA 4b: GitHub Depo Meta Veri (About / Description) Eşitlemesi (non-blocking, idempotent)
        repo_meta_res = None
        if (
            not skip_github_sync
            and gh_cfg.get('enabled')
            and pub_summary.get('syncRepoMetadataOnPublish', True)
            and gh_stage.get('blockedBy') != 'server_error'
            and gh_stage.get('status') in ('synced', 'noop', 'dry_run', 'partial')
        ):
            repo_meta_res = sync_github_repo_metadata(
                root_dir=root_dir,
                version=active_version,
                description_template=pub_summary.get('repoDescriptionTemplate', ''),
                env_file=env_file,
                dry_run=bool(dry_run),
                api_base=github_api_base,
                remote_url_override=gh_cfg.get('remote_url', ''),
            )
            gh_stage['repoMetadata'] = repo_meta_res
            if repo_meta_res.get('status') in ('updated', 'insufficient_permission', 'offline', 'error', 'dry_run'):
                if repo_meta_res.get('message'):
                    cur_gh_msg = str(gh_stage.get('message') or '').strip()
                    gh_stage['message'] = (cur_gh_msg + ' ' + repo_meta_res['message']).strip()
        _emit_progress('github', gh_stage)

        server_warn = server_stage.get('status') in ('error', 'secret_blocked')
        cf_warn = cf_stage.get('status') == 'error'
        gh_status_val = gh_stage.get('status')
        gh_tag_failed = (gh_stage.get('tagOk') is False)
        gh_warn = (
            gh_status_val in ('partial', 'error', 'auth_required', 'conflict', 'secret_blocked', 'lock_timeout', 'timeout')
            or gh_tag_failed
        )
        server_unconfigured = (server_stage.get('status') == 'skipped' and not skip_server_deploy and not server_stage.get('configured'))

        if gh_status_val == 'secret_blocked' or server_stage.get('status') == 'secret_blocked':
            overall = 'secret_blocked'
        elif server_warn or cf_warn or gh_warn or server_unconfigured:
            overall = 'partial'
        else:
            overall = 'success'

        prefix_lbl = 'DENEME DOĞRULAMASI: ' if dry_run else ''
        mode_lbl = ' (İçerik Yayını)' if eff_publish_mode == 'content_only' else ''
        scope_lbl = " • Kapsam: Tam Kapsam (syncScope: all)" if eff_sync_scope == 'all' else ' • Kapsam: Çıktı Paketi (publish)'
        summary_parts = [f"{prefix_lbl}Güvenlik kapısı temiz{mode_lbl}{scope_lbl}", f"Derleme hazır ({build_stage.get('fileCount', '') or 'son-hal/'})"]
        if server_stage.get('status') == 'deployed':
            summary_parts.append('Sunucu güncellendi')
        elif server_stage.get('status') == 'dry_run':
            summary_parts.append('Sunucu hedefi hazır (deneme)')
        elif server_stage.get('status') in ('error', 'secret_blocked'):
            summary_parts.append('Sunucu HATASI')
        elif server_unconfigured:
            summary_parts.append(f'Sunucu hedefi eksik ({LOCAL_CONFIG_FILENAME})')
        if cf_stage.get('status') == 'purged':
            summary_parts.append('Cloudflare temizlendi')
        elif cf_stage.get('status') == 'dry_run':
            summary_parts.append('Cloudflare hazır (deneme)')
        elif cf_warn:
            summary_parts.append('Cloudflare UYARI')
        if gh_status_val == 'synced':
            pushed_tags = gh_stage.get('pushedTags') or []
            if pushed_tags:
                tag_lbl = f" ({', '.join(pushed_tags)})"
            elif gh_stage.get('tagName') and gh_stage.get('tagStatus') == 'pushed':
                tag_lbl = f" ({gh_stage['tagName']})"
            else:
                tag_lbl = ''
            summary_parts.append(f"GitHub {active_version}{tag_lbl} güncellendi")
        elif gh_status_val == 'partial' or gh_tag_failed:
            summary_parts.append(f"GitHub {active_version} KISMİ UYARI (etiket gönderilemedi)")
        elif gh_status_val == 'dry_run':
            summary_parts.append(f"GitHub {active_version} deneme temiz")
        elif gh_status_val == 'noop':
            summary_parts.append(f"GitHub ({active_version}) zaten güncel")
        elif gh_stage.get('blockedBy') == 'server_error':
            summary_parts.append('GitHub sunucu hatası nedeniyle durduruldu')
        elif gh_warn:
            summary_parts.append(f"GitHub UYARI ({gh_status_val})")

        if isinstance(repo_meta_res, dict):
            rm_st = repo_meta_res.get('status')
            if rm_st == 'updated':
                summary_parts.append('GitHub depo açıklaması güncellendi')
            elif rm_st == 'dry_run' and repo_meta_res.get('wouldUpdate'):
                summary_parts.append('GitHub depo açıklaması güncellenecek (deneme)')
            elif rm_st in ('insufficient_permission', 'offline', 'error'):
                summary_parts.append(f'GitHub açıklama UYARI ({rm_st})')

        preserved_files = list(gh_stage.get('preservedLocalFiles') or [])
        if preserved_files:
            summary_parts.append(f"Korunan yerel geliştirme dosyaları: {len(preserved_files)} dosya")

        result = {
            'ok': overall != 'secret_blocked',
            'overallStatus': overall,
            'dryRun': bool(dry_run),
            'publishMode': eff_publish_mode,
            'syncScope': eff_sync_scope,
            'timestamp': ts,
            'publishedAt': int(time.time() * 1000),
            'version': active_version,
            'autoBumpedVersion': auto_bumped,
            'commitHash': gh_stage.get('commitHash', ''),
            'commitSubject': gh_stage.get('commitSubject', ''),
            'tagName': gh_stage.get('tagName', ''),
            'tagStatus': gh_stage.get('tagStatus', ''),
            'tagOk': bool(gh_stage.get('tagOk', True)),
            'pushedTags': list(gh_stage.get('pushedTags') or []),
            'preservedLocalCount': len(preserved_files),
            'preservedLocalFiles': preserved_files,
            'indexPath': build_stage.get('indexPath', 'son-hal/index.html'),
            'previewUrl': build_stage.get('previewUrl', '/son-hal/index.html'),
            'fileCount': build_stage.get('fileCount', 0),
            'missingFields': auto_status.get('missingFields') or [],
            'stages': {
                'config': config_stage,
                'build': build_stage,
                'server': server_stage,
                'cloudflare': cf_stage,
                'github': gh_stage,
            },
            'message': ' • '.join(summary_parts) + '.',
        }
        if not dry_run:
            _set_last_publish_result(result)
        return result
    finally:
        if pipeline_file_lock_fd is not None:
            try:
                fcntl.flock(pipeline_file_lock_fd, fcntl.LOCK_UN)
            except OSError:
                pass
            try:
                os.close(pipeline_file_lock_fd)
            except OSError:
                pass
        _PUBLISH_EXEC_LOCK.release()


def main(argv=None):
    parser = argparse.ArgumentParser(
        description='Salih Berat YERCEL — Tek Tık Tam Otomatik Yayın Hattı (CLI).'
    )
    parser.add_argument('--env-file', default=None, help='Özel .env yapılandırma dosyası yolu.')
    parser.add_argument('--status', action='store_true', help='Sır sızdırmadan yayın hazırlık durumunu gösterir.')
    parser.add_argument('--verify-versions', action='store_true', help='5 SSoT sürüm çapasının (Editör.html, namespace.js, defaults.js, contract.md, README.md) birebir eşitliğini doğrular.')
    parser.add_argument('--dry-run', action='store_true', help='Uzak sunucu/GitHub değiştirmeden uçtan uca doğrulama ve sızıntı kontrolü yürütür.')
    parser.add_argument('--github-only', action='store_true', help='Yalnızca sürüm numaralı otomatik GitHub senkronunu çalıştırır.')
    parser.add_argument('--no-tag', action='store_true', help='GitHub senkronizasyonunda otomatik semantik Git etiketi (vX.Y.Z) oluşturmaz.')
    parser.add_argument('--content-only', action='store_true', help='Yalnızca içerik yayını: sürüm numarası artırmaz ve yeni GitHub Release etiketi açmaz.')
    parser.add_argument('--scope', choices=('publish', 'all'), default='all', help='Kök .git yayın kapsamı (varsayılan: all; yalnızca çıktı paketi için publish).')
    parser.add_argument('--note', default='', help='İsteğe bağlı kısa yayın güncelleme notu.')
    parser.add_argument('--json', action='store_true', help='Çıktıyı JSON biçiminde yazdırır.')
    args = parser.parse_args(argv)

    if args.verify_versions:
        ver_res = verify_project_version_anchors(root_dir=ROOT_DIR)
        if args.json:
            print(json.dumps(ver_res, ensure_ascii=False, indent=2))
        else:
            if ver_res['ok']:
                print(f"5 SSoT sürüm çapası doğrulandı: {ver_res['version']} ({ver_res['anchorsCount']} eşleşme).")
            else:
                print(f"HATA: SSoT sürüm çapası uyumsuzluğu tespit edildi (beklenen: {ver_res['version']}):", file=sys.stderr)
                for mm in ver_res['mismatches']:
                    print(f"  - {mm}", file=sys.stderr)
        return 0 if ver_res['ok'] else 1

    if args.status:
        st = get_publish_pipeline_status(root_dir=ROOT_DIR, env_file=args.env_file)
        if args.json:
            print(json.dumps(st, ensure_ascii=False, indent=2))
        else:
            srv = st['serverDeploy']
            gh = st['github']
            ac = st.get('automationConfig') or {}
            print(
                f"Sürüm: {st['currentVersion']} (sonraki otomatik: {st['nextPublishVersion']}) | "
                f"Yapılandırma: {'Temiz' if ac.get('ok') else 'Uyarı/Engel'} ({ac.get('configSource', '-')}) | "
                f"Sunucu: {'Hazır (' + srv['mode'] + ')' if srv['configured'] else 'Yapılandırılmadı'} | "
                f"GitHub: {'Hazır (' + gh['branch'] + ', ' + gh.get('repoStrategy', '-') + ')' if (gh['enabled'] and gh['configured']) else 'Devre Dışı'}"
            )
        return 0

    res = run_full_publish_pipeline(
        root_dir=ROOT_DIR,
        publish_note=args.note,
        env_file=args.env_file,
        skip_server_deploy=bool(args.github_only),
        skip_cloudflare_purge=bool(args.github_only),
        dry_run=bool(args.dry_run),
        no_tag=bool(args.no_tag),
        publish_mode='content_only' if args.content_only else 'release',
        sync_scope=args.scope,
    )
    if args.json:
        print(json.dumps(res, ensure_ascii=False, indent=2))
    else:
        print(f"[{res.get('timestamp', '')}] {res.get('message', '')}")
        if res.get('commitHash'):
            print(f"GitHub Commit: {res['commitHash']} — {res.get('commitSubject', '')}")
        if res.get('tagName') and res.get('tagStatus') in ('pushed', 'exists'):
            print(f"Git Etiketi: {res['tagName']} ({res['tagStatus']})")

    if res.get('overallStatus') == 'secret_blocked':
        return 4
    gh_st = ((res.get('stages') or {}).get('github') or {}).get('status', 'error')
    if args.github_only:
        code_map = {
            'synced': 0,
            'noop': 0,
            'dry_run': 0,
            'skipped': 3,
            'secret_blocked': 4,
            'lock_timeout': 5,
            'auth_required': 6,
            'conflict': 7,
            'partial': EXIT_PARTIAL,
        }
        return code_map.get(gh_st, 2)
    if not res.get('ok'):
        return 2
    if res.get('overallStatus') == 'partial' and (gh_st == 'partial' or res.get('tagOk') is False):
        return EXIT_PARTIAL
    return 0


if __name__ == '__main__':
    sys.exit(main())

