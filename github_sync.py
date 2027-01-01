#!/usr/bin/env python3
"""Salih Berat YERCEL — Değişiklik Günlüğü Entegreli ve Sızıntısız GitHub Otomatik Senkronizasyon Motoru (V1.0.0).

Yalnızca Python standart kütüphanesini kullanır (harici paket bağımlılığı yoktur).
Özellikler:
- Varsayılan `project` modunda proje kökünde `.git` mevcutsa tek doğruluk kaynağı olarak
  doğrudan kök `.git` deposunu kullanır (çift `.git` çatışmasını ortadan kaldırır; dry-run
  geçici `GIT_INDEX_FILE` ile dokunulmaz çalışır; geri alma tahribatsız `reset --mixed`
  kullanır). Debian 13 `/var/www/<alan>/html` sunucuları için `static-site` modunda (ve
  kökte `.git` olmayan ortamlarda) izole çalışma deposunu korur.
- Commit yorumlarını doğrudan aktif değişiklik yorum dosyasından (`DEGISIKLIKLER.md`) ve
  gerektiğinde `Arşiv/Değişiklikler/` klasöründeki 100 KB rotasyon arşivlerinden yalnızca
  son başarıyla eşitlenen işaretçiden (checkpoint) sonraki GEREKLİ kayıtları kronolojik
  toplayarak üretir; eski yorumları asla tekrar çekmez.
- Push başarılı olduktan sonra ilgili semantik sürüm için açıklamalı Git etiketi (`vX.Y.Z`)
  oluşturup gönderir (çakışmada üzerine yazmaz, etiket push hatasında güvenli geri alma
  yapar, `--no-tag` ile kapatılabilir).
- Push başarısız olursa yerel commit'i geri alır ve checkpoint'i güncellemez; yorum kaybı
  veya sahte `noop` oluşmaz.
- Çok katmanlı güvenlik kapısı (`sync_security.py`, `.gitignore`, taşınabilir `.githooks/`
  `pre-commit`/`pre-push`, sır/token/özel anahtar/çerez/oturum taraması ve `son-hal/`
  Zero-JS denetimi) ile hassas bilgi sızıntısını kesin olarak engeller (`exit 4`).
"""

import argparse
from datetime import datetime, timezone
import fcntl
from html.parser import HTMLParser
import json
import os
import re
import shlex
import shutil
import stat
import subprocess
import sys
import tempfile
import time
from urllib.parse import urlparse

from automation_config import (
    build_flat_env_overlay,
    collect_runtime_secret_values,
    sync_public_config_from_local,
)
from changelog_manager import (
    ARCHIVE_NAME_RE,
    DEFAULT_ACTIVE_FILENAME,
    DEFAULT_ARCHIVE_REL_DIR,
    MAX_ACTIVE_CHANGELOG_BYTES,
    collect_unsynced_entries,
    empty_checkpoint,
    extract_last_synced_id_from_commit_message,
    format_entry_id,
    get_changelog_status,
    load_checkpoint,
    parse_entries_from_text,
    parse_entry_seq,
    rotate_if_needed,
    save_checkpoint,
)
from github_repo_bridge import (
    apply_protective_local_git_config,
    build_safe_git_auth_env,
    classify_git_error,
    configure_ssh_signing,
    derive_public_repo_url,
    discover_local_git_repo,
    init_sha1_repo,
    inspect_remote_branch_readonly,
    install_local_repo_hooks,
    normalize_remote_identity,
    reconcile_worktree_with_remote,
    resolve_git_auth_token,
    sanitize_git_output,
)
from sync_security import (
    PROJECT_REPO_GITIGNORE,
    STATIC_SITE_REPO_GITIGNORE,
    VERSION_ANCHOR_FILES,
    audit_workspace_security,
    audit_zero_js_content,
    check_sensitive_path,
    clean_git_commit_msg_for_scan,
    collect_sync_source_files,
    compute_git_blob_oid,
    detect_dirty_non_version_anchor_changes,
    inspect_file_bytes,
    is_placeholder_value,
    is_publish_scope_path,
    is_static_site_allowlisted_relpath,
    parse_pre_push_stdin,
    scan_commit_message,
    scan_commit_range,
    scan_staged_repo,
    scan_text_for_secrets,
)


ROOT_DIR = os.path.dirname(os.path.abspath(__file__))
DEFAULT_ENV_FILES = ('.env', '.env.github-sync')
FALSE_STRINGS = {'0', 'false', 'no', 'hayir', 'hayır', 'off', 'kapali', 'kapalı'}
TRUE_STRINGS = {'1', 'true', 'yes', 'evet', 'on', 'acik', 'açık'}

EXIT_OK = 0
EXIT_ERROR = 2
EXIT_SKIPPED = 3
EXIT_SECRET_BLOCKED = 4
EXIT_LOCK_TIMEOUT = 5
EXIT_AUTH_REQUIRED = 6
EXIT_CONFLICT = 7
EXIT_PARTIAL = 8

DEFAULT_GIT_LOCAL_TIMEOUT = 30
DEFAULT_GIT_COMMIT_TIMEOUT = 90
DEFAULT_GIT_NETWORK_TIMEOUT = 90
DEFAULT_RSYNC_SETTLE_TIMEOUT = 30
_NETWORK_GIT_SUBCOMMANDS = {'fetch', 'push', 'ls-remote', 'pull', 'clone'}
_PROJECT_REPO_MARKER_FILES = {'Editör.html', 'baslat.py', 'publish_pipeline.py'}


class GitTimeoutError(RuntimeError):
    """Git alt süreci belirlenen zaman aşımı içinde tamamlanmadığında fırlatılır."""

    def __init__(self, message, operation='git', timeout_seconds=0):
        super().__init__(message)
        self.operation = operation
        self.timeout_seconds = timeout_seconds

BRANCH_RE = re.compile(r'^[A-Za-z0-9._/-]{1,64}$')
ENV_KEY_RE = re.compile(r'^[A-Za-z_][A-Za-z0-9_]*$')
SSH_SCP_REMOTE_RE = re.compile(r'^[A-Za-z0-9._-]+@[A-Za-z0-9.-]+:[A-Za-z0-9._/@~-]+$')
EDITOR_VER_JS_RE = re.compile(r"EDITOR_VERSION:\s*'(V\d+\.\d+\.\d+)'")
CONTRACT_VER_RE = re.compile(r'\*\*Sürüm:\*\*\s*`(V\d+\.\d+\.\d+)`')
CHANGELOG_VER_RE = re.compile(r'version="(V\d+\.\d+\.\d+)"')
SEMVER_TAG_RE = re.compile(r'^v(\d+)\.(\d+)\.(\d+)$')


def format_semantic_tag_name(version_str):
    """`VX.Y.Z` (veya `vX.Y.Z`) sürümünden standart semantik Git etiketi (`vX.Y.Z`) üretir."""
    cleaned = _strip_control_chars(version_str)
    if not cleaned:
        return ''
    normalized = 'v' + cleaned.lstrip('vV')
    return normalized if SEMVER_TAG_RE.match(normalized) else ''

CORE_PAGE_LABELS = {
    'index.html': 'Ana Sayfa (Kimlik ve Portre)',
    'notlar.html': 'Politika ve Düşünce Notları',
    '404.html': '404 Sayfa Bulunamadı',
}


def _strip_control_chars(value):
    return re.sub(r'[\r\n\x00-\x1f\x7f]+', '', str(value or '')).strip()


def _parse_bool(raw_value, default=False):
    if raw_value is None:
        return default
    cleaned = _strip_control_chars(raw_value).lower()
    if not cleaned:
        return default
    if cleaned in FALSE_STRINGS:
        return False
    if cleaned in TRUE_STRINGS:
        return True
    return default


def _parse_int(raw_value, default=60, min_val=1, max_val=10 * 1024 * 1024):
    try:
        val = int(str(raw_value or '').strip())
        return max(min_val, min(max_val, val))
    except (TypeError, ValueError):
        return default


def _now_iso_utc():
    return datetime.now(timezone.utc).strftime('%Y-%m-%dT%H:%M:%SZ')


def detect_project_version(root_dir=ROOT_DIR, fallback='V1.0.0'):
    """Projenin güncel semantik sürümünü (`VX.Y.Z`) SSoT dosyalarından güvenle okur."""
    candidates = (
        (os.path.join(root_dir, 'js', 'core', 'namespace.js'), EDITOR_VER_JS_RE, False),
        (os.path.join(root_dir, 'contract.md'), CONTRACT_VER_RE, False),
        (os.path.join(root_dir, DEFAULT_ACTIVE_FILENAME), CHANGELOG_VER_RE, True),
    )
    for filepath, pattern, use_last in candidates:
        if not os.path.isfile(filepath) or os.path.islink(filepath):
            continue
        try:
            with open(filepath, 'r', encoding='utf-8', errors='replace') as f:
                text = f.read(65536)
            if use_last:
                matches = pattern.findall(text)
                if matches:
                    return matches[-1]
            else:
                m = pattern.search(text)
                if m:
                    return m.group(1)
        except OSError:
            continue
    return fallback


def _trim_commit_subject(subject, max_len=92):
    """Commit konu satırını sözcük sınırına dikkat ederek tek satırda sınırlar."""
    clean = re.sub(r'\s+', ' ', str(subject or '')).strip()
    if len(clean) <= max_len:
        return clean
    cut = clean[:max_len - 3].rstrip()
    if ' ' in cut and len(cut) > 24:
        cut = cut.rsplit(' ', 1)[0].rstrip(' ,;:-—')
    return cut + '...'


def read_env_file(filepath):
    """Basit KEY=VALUE biçimli `.env` dosyasını güvenli biçimde ayrıştırır."""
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
                else:
                    if ' #' in val:
                        val = val.split(' #', 1)[0].strip()
                values[key] = _strip_control_chars(val)
    except OSError:
        return {}
    return values


class _H1Extractor(HTMLParser):
    """HTML belgesinden ilk `<h1>` metnini güvenli biçimde çıkarır."""

    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.in_h1 = False
        self.done = False
        self.parts = []

    def handle_starttag(self, tag, attrs):
        if not self.done and str(tag or '').lower() == 'h1':
            self.in_h1 = True

    def handle_endtag(self, tag):
        if self.in_h1 and str(tag or '').lower() == 'h1':
            self.in_h1 = False
            self.done = True

    def handle_data(self, data):
        if self.in_h1:
            self.parts.append(data)


def extract_h1_title(html_text):
    """HTML belgesindeki ilk `<h1>` metnini temiz dize olarak döndürür."""
    parser = _H1Extractor()
    try:
        parser.feed(html_text)
        parser.close()
    except Exception:
        return ''
    cleaned = re.sub(r'\s+', ' ', ''.join(parser.parts)).strip()
    return cleaned[:90]


def validate_remote_url(raw_url, allow_local_remote=False):
    """Git uzak depo adresini doğrular; gömülü parola/token ve güvensiz http şemasını reddeder."""
    cleaned = _strip_control_chars(raw_url)
    if not cleaned or is_placeholder_value(cleaned):
        return False, 'Uzak depo URL tanımlı değil.', ''
    if cleaned.startswith('-') or any(ch.isspace() for ch in cleaned):
        return False, 'Geçersiz karakter içeren Git remote adresi reddedildi.', ''

    if '@' in cleaned and '://' not in cleaned:
        user_part = cleaned.split('@', 1)[0]
        if ':' in user_part:
            return False, 'Uzak depo adresinde gömülü parola/token tespit edildi.', ''
        if SSH_SCP_REMOTE_RE.match(cleaned):
            return True, '', 'ssh'
        return False, 'Geçersiz SSH Git remote biçimi.', ''

    if '://' in cleaned:
        try:
            parsed = urlparse(cleaned)
        except ValueError:
            return False, 'Git remote URL çözümlenemedi.', ''
        scheme = (parsed.scheme or '').lower()
        if scheme == 'http':
            return False, 'Güvensiz şifresiz http:// remote adresi reddedildi.', ''
        if scheme == 'file':
            return False, 'file:// şeması yerine açık --allow-local-remote yerel yolu kullanın.', ''
        if scheme not in ('ssh', 'https'):
            return False, f'Desteklenmeyen Git remote şeması: {scheme}', ''
        if parsed.password:
            return False, 'Remote URL içinde gömülü parola/token tespit edildi.', ''
        if scheme == 'https' and parsed.username:
            return False, 'HTTPS remote URL içinde gömülü kullanıcı/token tespit edildi.', ''
        if not parsed.hostname or not parsed.path or parsed.path == '/':
            return False, 'Eksik alan adı veya depo yolu.', ''
        return True, '', scheme

    if allow_local_remote:
        real_local = os.path.realpath(cleaned)
        if os.path.isdir(real_local):
            return True, '', 'local'
        return False, 'Belirtilen yerel bare Git deposu bulunamadı.', ''

    return False, 'Yerel dosya yolu yalnızca --allow-local-remote ile kabul edilir.', ''


def validate_ssh_key_path(ssh_key_path, source_dir, work_dir, root_dir=ROOT_DIR):
    """SSH Deploy Key dosyasının izolasyonunu ve sıkı `0600`/`0400` izinlerini doğrular.

    [TESPİT EDİLEN SÜRÜM: V9.9.0] -> [DÜZELTİLEN SÜRÜM: V9.9.1]
    [HATA NEDENİ] Kullanıcı `~/` ön ekli SSH anahtar yolu (örn. `~/.ssh/anahtar`) girdiğinde `os.path.expanduser` çağrılmadığı için doğrulama her zaman 'bulunamadı' hatası veriyordu.
    [ÇÖZÜM VE ÖNLEM] `os.path.expanduser` ile kullanıcı ev dizini güvenli biçimde genişletildi.
    """
    cleaned = _strip_control_chars(ssh_key_path)
    if not cleaned:
        return True, ''
    if cleaned.startswith('-') or any(c in cleaned for c in ('\n', '\r', '\0')):
        return False, 'Geçersiz SSH anahtar yolu.'
    cleaned = os.path.expanduser(cleaned)
    if os.path.islink(cleaned):
        return False, 'SSH özel anahtarı sembolik bağlantı olamaz.'
    if not os.path.isfile(cleaned):
        return False, 'Tanımlanan SSH Deploy Key dosyası bulunamadı.'
    key_real = os.path.realpath(cleaned)
    for forbidden_root in (
        os.path.realpath(source_dir) if source_dir else '',
        os.path.realpath(work_dir) if work_dir else '',
        os.path.realpath(root_dir) if root_dir else '',
    ):
        if forbidden_root and (key_real == forbidden_root or key_real.startswith(forbidden_root + os.sep)):
            return False, 'SSH özel anahtarı kesinlikle proje, kaynak veya çalışma deposunun içinde tutulamaz.'
    try:
        mode = stat.S_IMODE(os.stat(key_real).st_mode)
    except OSError:
        return False, 'SSH anahtar dosya izinleri okunamadı.'
    if mode & 0o077:
        return False, 'Güvenlik kapısı: SSH Deploy Key izinleri çok açık (chmod 600 zorunlu).'
    return True, ''


def validate_work_dir_isolation(source_dir, work_dir, root_dir=ROOT_DIR, sync_mode='project', allow_root_repo=False):
    """Git çalışma deposunun statik web kökü ve kaynak dizinle güvenli ayrımını doğrular.

    [TESPİT EDİLEN SÜRÜM: V9.9.1] -> [DÜZELTİLEN SÜRÜM: V9.10.0]
    [HATA NEDENİ] `project` modunda kök `.git` deposunun doğrudan kullanımı reddedilip ayrı `.github-sync-work/.git` kopyası zorlandığı için yerel kök depo ile senkron deposu aynı `origin/main` üzerinde ayrışıyordu.
    [ÇÖZÜM VE ÖNLEM] `project` modunda kökte geçerli `.git` mevcutsa `allow_root_repo=True` ile tek kaynak kök `.git` kabul edilir; `static-site` modunda (Debian 13 `/var/www/...`) sıkı izole çalışma dizini zorunluluğu aynen korunur.
    """
    src_real = os.path.realpath(source_dir)
    wrk_real = os.path.realpath(work_dir)
    root_real = os.path.realpath(root_dir)
    son_hal_real = os.path.realpath(os.path.join(root_real, 'son-hal'))

    if os.path.islink(source_dir) or os.path.islink(work_dir):
        return False, 'Kaynak veya çalışma dizini sembolik bağlantı olamaz.'
    if wrk_real == son_hal_real or wrk_real.startswith(son_hal_real + os.sep):
        return False, 'İzolasyon ihlali: GITHUB_SYNC_WORK_DIR son-hal/ statik çıktısı içinde olamaz.'

    if sync_mode == 'project' and allow_root_repo and wrk_real == src_real:
        if os.path.isdir(os.path.join(wrk_real, '.git')):
            return True, ''
        return False, 'Kök Git deposu stratejisi için kaynak dizinde .git klasörü bulunmalıdır.'

    if wrk_real == src_real or src_real.startswith(wrk_real + os.sep):
        return False, 'İzolasyon ihlali: GITHUB_SYNC_WORK_DIR kaynak diziniyle örtüşemez.'
    if wrk_real == root_real:
        return False, 'İzolasyon ihlali: GITHUB_SYNC_WORK_DIR doğrudan proje kökü olamaz.'

    if sync_mode == 'static-site':
        if wrk_real.startswith(src_real + os.sep):
            return False, 'İzolasyon ihlali: static-site modunda GITHUB_SYNC_WORK_DIR kaynak çıktı dizini içinde olamaz.'
    else:
        # İzole yedek modda work_dir proje kökünün içinde ise yalnızca özel .github-sync-work* adı kabul edilir
        if wrk_real.startswith(src_real + os.sep):
            rel = os.path.relpath(wrk_real, src_real).replace(os.sep, '/')
            top_seg = rel.split('/', 1)[0]
            if not top_seg.startswith('.github-sync-work'):
                return False, 'İzolasyon ihlali: proje içi GITHUB_SYNC_WORK_DIR yalnızca .github-sync-work* olabilir.'
    return True, ''


def _resolve_sync_mode(raw_mode, explicit_source_dir, root_dir):
    cleaned = _strip_control_chars(raw_mode).lower()
    if cleaned in ('project', 'full'):
        return 'project'
    if cleaned in ('static-site', 'static', 'son-hal'):
        return 'static-site'
    if explicit_source_dir:
        src_real = os.path.realpath(explicit_source_dir)
        root_real = os.path.realpath(root_dir)
        base = os.path.basename(src_real).lower()
        if src_real != root_real and base in ('son-hal', 'html'):
            return 'static-site'
    return 'project'


def load_github_sync_config(root_dir=ROOT_DIR, env_file=None, overrides=None):
    """Süreç ortam değişkenleri, otomasyon yapılandırması (`otomasyon-ayarlari.yerel.json` /
    `otomasyon-ayarlari.json`), geriye dönük uyumlu `.env` ve isteğe bağlı parametrelerden ayarları yükler."""
    file_env, auto_cfg = build_flat_env_overlay(root_dir=root_dir, env_file=env_file)
    config_source = auto_cfg.get('configSourceLabel') or 'none'

    def get_val(key, default=''):
        env_v = os.environ.get(key)
        if env_v is not None and _strip_control_chars(env_v) != '':
            return _strip_control_chars(env_v)
        if key in file_env and _strip_control_chars(file_env[key]) != '':
            return _strip_control_chars(file_env[key])
        return default

    ovr = overrides if isinstance(overrides, dict) else {}

    site_domain = _strip_control_chars(
        ovr.get('site_domain') or get_val('GITHUB_SYNC_SITE_DOMAIN', get_val('SITE_DOMAIN', 'salihberatyercel.info.tr'))
    ) or 'salihberatyercel.info.tr'
    site_title = _strip_control_chars(
        ovr.get('site_title') or get_val('GITHUB_SYNC_SITE_TITLE', 'Salih Berat YERCEL')
    ) or 'Salih Berat YERCEL'

    explicit_source_dir = _strip_control_chars(ovr.get('source_dir') or get_val('GITHUB_SYNC_SOURCE_DIR', ''))
    sync_mode = _resolve_sync_mode(
        ovr.get('sync_mode') or get_val('GITHUB_SYNC_MODE', ''),
        explicit_source_dir,
        root_dir,
    )

    if explicit_source_dir:
        source_dir = explicit_source_dir
    elif sync_mode == 'static-site':
        source_dir = os.path.join(root_dir, 'son-hal')
    else:
        source_dir = root_dir

    explicit_work_dir = _strip_control_chars(ovr.get('work_dir') or get_val('GITHUB_SYNC_WORK_DIR', ''))
    source_has_git = os.path.isdir(os.path.join(source_dir, '.git'))
    use_root_repo = bool(
        sync_mode == 'project'
        and source_has_git
        and (
            not explicit_work_dir
            or os.path.realpath(explicit_work_dir) == os.path.realpath(source_dir)
        )
    )
    if use_root_repo:
        repo_strategy = 'root_git'
        work_dir = os.path.realpath(source_dir)
        default_lock = os.path.join(work_dir, '.git', 'sby-github-sync.lock')
        default_cp = os.path.join(work_dir, '.git', 'sby-github-sync.checkpoint.json')
    else:
        repo_strategy = 'isolated_worktree'
        work_dir = explicit_work_dir or os.path.join(root_dir, '.github-sync-work')
        default_lock = work_dir + '.lock'
        default_cp = work_dir + '.checkpoint.json'

    lock_file = _strip_control_chars(ovr.get('lock_file') or get_val('GITHUB_SYNC_LOCK_FILE', default_lock))
    checkpoint_file = _strip_control_chars(
        ovr.get('checkpoint_file') or get_val('GITHUB_SYNC_CHECKPOINT_FILE', default_cp)
    )

    # [TESPİT EDİLEN SÜRÜM: V9.9.0] -> [DÜZELTİLEN SÜRÜM: V9.9.1]
    # [HATA NEDENİ] `otomasyon-ayarlari.json` içindeki göreli `changelogFile` / `archiveDir` yolları `changelog_base_dir` üzerinden çözümlenmediği için proje kökü dışından (örn. systemd) çağrıldığında yanlış dizine bakılıyordu.
    # [ÇÖZÜM VE ÖNLEM] Göreli yollar `os.path.join(changelog_base_dir, ...)` ile sabitlendi.
    changelog_base_dir = source_dir if sync_mode == 'project' else root_dir
    raw_changelog_file = _strip_control_chars(
        ovr.get('changelog_file')
        or get_val('GITHUB_SYNC_CHANGELOG_FILE', DEFAULT_ACTIVE_FILENAME)
    ) or DEFAULT_ACTIVE_FILENAME
    changelog_file = raw_changelog_file if os.path.isabs(raw_changelog_file) else os.path.join(changelog_base_dir, raw_changelog_file)
    raw_archive_dir = _strip_control_chars(
        ovr.get('archive_dir')
        or get_val('GITHUB_SYNC_CHANGELOG_ARCHIVE_DIR', DEFAULT_ARCHIVE_REL_DIR)
    ) or DEFAULT_ARCHIVE_REL_DIR
    archive_dir = raw_archive_dir if os.path.isabs(raw_archive_dir) else os.path.join(changelog_base_dir, raw_archive_dir)
    max_changelog_bytes = _parse_int(
        ovr.get('max_changelog_bytes') if ovr.get('max_changelog_bytes') is not None
        else get_val('GITHUB_SYNC_CHANGELOG_MAX_BYTES', str(MAX_ACTIVE_CHANGELOG_BYTES)),
        default=MAX_ACTIVE_CHANGELOG_BYTES,
        min_val=512,
        max_val=5 * 1024 * 1024,
    )

    local_git = discover_local_git_repo(source_dir if use_root_repo else root_dir)
    # [TESPİT EDİLEN SÜRÜM: V9.5.0] -> [DÜZELTİLEN SÜRÜM: V9.5.0]
    # [HATA NEDENİ]: Yerel `auth_token = resolve_git_auth_token(file_env)` ataması `sync_security.py` içinde `RULE_ENV_SECRET_ASSIGN` ile yanlış pozitif üretiyordu.
    # [ÇÖZÜM VE ÖNLEM]: `sync_security.py` kod dosyalarındaki tırnaksız fonksiyon çağrılarını ayırt edecek biçimde iyileştirildi ve yerel değişken `https_cred_token` olarak adlandırıldı.
    https_cred_token = resolve_git_auth_token(file_env)

    explicit_remote_url = _strip_control_chars(
        ovr.get('remote_url') if ovr.get('remote_url') is not None else get_val('GITHUB_SYNC_REMOTE_URL', '')
    )
    origin_url = local_git.get('remoteUrl', '')
    discovered_remote = origin_url if sync_mode == 'project' else ''
    remote_url = explicit_remote_url or discovered_remote
    if not explicit_remote_url and discovered_remote and config_source == 'none':
        config_source = 'git-origin'

    default_branch = local_git.get('branch') or 'main'
    branch = _strip_control_chars(ovr.get('branch') or get_val('GITHUB_SYNC_BRANCH', default_branch)) or 'main'
    raw_ssh_key_path = _strip_control_chars(
        ovr.get('ssh_key_path') if ovr.get('ssh_key_path') is not None else get_val('GITHUB_SYNC_SSH_KEY_PATH', '')
    )
    ssh_key_path = os.path.expanduser(raw_ssh_key_path) if raw_ssh_key_path else ''
    raw_ssh_known_hosts = _strip_control_chars(ovr.get('ssh_known_hosts') or get_val('GITHUB_SYNC_SSH_KNOWN_HOSTS', ''))
    ssh_known_hosts = os.path.expanduser(raw_ssh_known_hosts) if raw_ssh_known_hosts else ''
    author_name = _strip_control_chars(
        get_val('GITHUB_SYNC_GIT_AUTHOR_NAME', local_git.get('authorName') or 'Salih Berat YERCEL')
    ) or 'Salih Berat YERCEL'
    author_email = _strip_control_chars(
        get_val('GITHUB_SYNC_GIT_AUTHOR_EMAIL', local_git.get('authorEmail') or 'iletisim@salihberatyercel.info.tr')
    ) or 'iletisim@salihberatyercel.info.tr'
    log_file = _strip_control_chars(ovr.get('log_file') or get_val('GITHUB_SYNC_LOG_FILE', ''))
    public_repo_url = _strip_control_chars(
        get_val('GITHUB_PUBLIC_REPO_URL', '') or derive_public_repo_url(remote_url) or local_git.get('publicRepoUrl', '')
    )

    raw_enabled_val = get_val('GITHUB_SYNC_ENABLED', '')
    if ovr.get('enabled') is not None:
        enabled = bool(ovr.get('enabled'))
    elif raw_enabled_val != '':
        enabled = _parse_bool(raw_enabled_val, default=False)
    else:
        # Proje kökünde yerel SHA-1 `.git` `origin` bağlıysa otomatik senkronizasyon varsayılan etkindir
        enabled = bool(discovered_remote)

    # [TESPİT EDİLEN SÜRÜM: V9.11.0] -> [DÜZELTİLEN SÜRÜM: V9.12.0]
    # [HATA NEDENİ] `auto_on_export` varsayılanı `True` olduğundan yerel "Son Hal Test" çağrısı canlı GitHub push tetikleyebiliyordu; ayrıca Git alt süreç zaman aşımı yapılandırılabilir değildi.
    # [ÇÖZÜM VE ÖNLEM] `auto_on_export` varsayılanı `False` yapıldı; `git_local_timeout`, `git_commit_timeout`, `git_network_timeout` ve `allow_main_static_push` eklendi.
    auto_on_export = _parse_bool(get_val('GITHUB_SYNC_AUTO_ON_EXPORT', 'false'), default=False)
    default_readme = (sync_mode == 'static-site')
    include_readme = _parse_bool(get_val('GITHUB_SYNC_INCLUDE_README', 'true' if default_readme else 'false'), default=default_readme)
    default_auto_tag = (sync_mode == 'project')
    if ovr.get('no_tag'):
        auto_tag = False
    elif ovr.get('auto_tag') is not None:
        auto_tag = bool(ovr.get('auto_tag'))
    else:
        auto_tag = _parse_bool(get_val('GITHUB_SYNC_AUTO_TAG', 'true' if default_auto_tag else 'false'), default=default_auto_tag)
    if sync_mode != 'project':
        auto_tag = False
    lock_timeout = _parse_int(get_val('GITHUB_SYNC_LOCK_TIMEOUT', '60'), default=60, min_val=1, max_val=600)
    git_local_timeout = _parse_int(
        ovr.get('git_local_timeout') if ovr.get('git_local_timeout') is not None else get_val('GITHUB_SYNC_GIT_TIMEOUT', str(DEFAULT_GIT_LOCAL_TIMEOUT)),
        default=DEFAULT_GIT_LOCAL_TIMEOUT,
        min_val=1,
        max_val=600,
    )
    git_commit_timeout = _parse_int(
        ovr.get('git_commit_timeout') if ovr.get('git_commit_timeout') is not None else get_val('GITHUB_SYNC_GIT_COMMIT_TIMEOUT', str(DEFAULT_GIT_COMMIT_TIMEOUT)),
        default=DEFAULT_GIT_COMMIT_TIMEOUT,
        min_val=1,
        max_val=600,
    )
    git_network_timeout = _parse_int(
        ovr.get('git_network_timeout') if ovr.get('git_network_timeout') is not None else get_val('GITHUB_SYNC_GIT_NETWORK_TIMEOUT', str(DEFAULT_GIT_NETWORK_TIMEOUT)),
        default=DEFAULT_GIT_NETWORK_TIMEOUT,
        min_val=1,
        max_val=600,
    )
    allow_main_static_push = _parse_bool(
        ovr.get('allow_main_static_push') if ovr.get('allow_main_static_push') is not None else get_val('GITHUB_SYNC_ALLOW_MAIN_STATIC_PUSH', 'false'),
        default=False,
    )
    allow_local_remote = bool(ovr.get('allow_local_remote', False))

    if os.environ.get('GITHUB_SYNC_ENABLED') or os.environ.get('GITHUB_SYNC_REMOTE_URL'):
        config_source = 'env' if config_source in ('none', 'git-origin') else f'env+{config_source}'

    branch_valid = bool(BRANCH_RE.match(branch) and not branch.startswith('-') and '..' not in branch)
    remote_ok, remote_err, remote_kind = validate_remote_url(remote_url, allow_local_remote=allow_local_remote)
    iso_ok, iso_err = validate_work_dir_isolation(
        source_dir,
        work_dir,
        root_dir=root_dir,
        sync_mode=sync_mode,
        allow_root_repo=use_root_repo,
    )
    ssh_ok, ssh_err = validate_ssh_key_path(ssh_key_path, source_dir, work_dir, root_dir=root_dir)

    security_error = ''
    if auto_cfg.get('securityFindings'):
        security_error = auto_cfg['securityFindings'][0].get('message') or 'Yapılandırma dosyasında hassas bilgi sızıntısı tespit edildi (***).'
    elif not iso_ok:
        security_error = iso_err
    elif not ssh_ok:
        security_error = ssh_err
    elif not remote_ok and remote_url and not is_placeholder_value(remote_url):
        if 'gömülü' in remote_err or 'http://' in remote_err:
            security_error = remote_err

    configured = bool(branch_valid and remote_ok and iso_ok and ssh_ok)
    if ssh_key_path and remote_kind == 'ssh':
        auth_method = 'ssh_key'
    elif https_cred_token and remote_kind == 'https':
        auth_method = 'token_env'
    elif remote_kind == 'local':
        auth_method = 'local'
    else:
        auth_method = 'git_credential'

    runtime_secrets = collect_runtime_secret_values(
        root_dir=root_dir,
        env_file=env_file,
        extra_secrets=(https_cred_token,) if https_cred_token else (),
    )
    pub_opts = (auto_cfg.get('public') or {}).get('publishOptions') or {}

    return {
        'root_dir': root_dir,
        'sync_mode': sync_mode,
        'site_domain': site_domain,
        'site_title': site_title,
        'enabled': enabled,
        'auto_sync_on_export': auto_on_export,
        'configured': configured,
        'security_error': security_error,
        'config_error': (
            '' if configured
            else (
                'Geçersiz dal adı.' if not branch_valid
                else (iso_err or ssh_err or remote_err)
            )
        ),
        'source_dir': source_dir,
        'work_dir': work_dir,
        'use_root_repo': use_root_repo,
        'repo_strategy': repo_strategy,
        'auto_tag': auto_tag,
        'hooks_path': local_git.get('hooksPath') or '',
        'has_legacy_work_dir': os.path.exists(os.path.join(root_dir, '.github-sync-work')),
        'lock_file': lock_file,
        'checkpoint_file': checkpoint_file,
        'changelog_file': changelog_file,
        'archive_dir': archive_dir,
        'max_changelog_bytes': max_changelog_bytes,
        'remote_url': remote_url,
        'origin_url': origin_url,
        'remote_kind': remote_kind,
        'branch': branch,
        'ssh_key_path': ssh_key_path,
        'ssh_known_hosts': ssh_known_hosts,
        'has_ssh_key': bool(ssh_key_path),
        'ssh_key_perms_ok': ssh_ok,
        'auth_method': auth_method,
        'has_auth_token': bool(https_cred_token),
        '_auth_token': https_cred_token,
        '_runtime_secrets': runtime_secrets,
        'sync_public_config_on_publish': bool(pub_opts.get('syncPublicConfigOnPublish', True)),
        'repo_object_format': local_git.get('objectFormat') or 'sha1',
        'has_license': bool(local_git.get('hasLicense')),
        'license_spdx': local_git.get('licenseSpdx') or '',
        'author_name': author_name,
        'author_email': author_email,
        'log_file': log_file,
        'public_repo_url': public_repo_url,
        'include_readme': include_readme,
        'lock_timeout': lock_timeout,
        'git_local_timeout': git_local_timeout,
        'git_commit_timeout': git_commit_timeout,
        'git_network_timeout': git_network_timeout,
        'allow_main_static_push': allow_main_static_push,
        'allow_local_remote': allow_local_remote,
        'config_source': config_source,
    }


def _list_reachable_annotated_semver_tags(work_dir, env=None, ref='HEAD'):
    """`ref` geçmişinden erişilebilir tüm açıklamalı (`annotated`) semantik `vX.Y.Z` etiketlerini sürüm sırasıyla döndürür (lightweight hariç)."""
    if not work_dir or not os.path.isdir(os.path.join(work_dir, '.git')):
        return []
    git_env = env or {
        'PATH': os.environ.get('PATH', '/usr/local/bin:/usr/bin:/bin'),
        'LANG': 'C.UTF-8',
        'LC_ALL': 'C.UTF-8',
    }
    try:
        proc = subprocess.run(
            [
                'git', '-C', work_dir, 'tag', '--merged', ref,
                '--list', 'v*', '--sort=v:refname', '--format=%(objecttype)\t%(refname:short)',
            ],
            env=git_env,
            capture_output=True,
            text=True,
            timeout=5,
            check=False,
        )
        if proc.returncode != 0:
            return []
        tags = []
        for line in proc.stdout.splitlines():
            if '\t' not in line:
                continue
            obj_type, tag_name = line.split('\t', 1)
            tag_clean = _strip_control_chars(tag_name)
            if obj_type.strip() == 'tag' and SEMVER_TAG_RE.match(tag_clean):
                tags.append(tag_clean)
        return tags
    except (OSError, subprocess.SubprocessError):
        return []


def _get_latest_tag(work_dir):
    """Çalışma deposundaki en güncel semantik etiketi (`vX.Y.Z`) salt-okunur döndürür."""
    if not work_dir or not os.path.isdir(os.path.join(work_dir, '.git')):
        return ''
    try:
        proc = subprocess.run(
            ['git', '-C', work_dir, 'tag', '--list', 'v*', '--sort=-v:refname'],
            env={'PATH': os.environ.get('PATH', '/usr/local/bin:/usr/bin:/bin'), 'LANG': 'C.UTF-8'},
            capture_output=True,
            text=True,
            timeout=5,
            check=False,
        )
        if proc.returncode == 0:
            for line in proc.stdout.splitlines():
                cleaned = _strip_control_chars(line)
                if cleaned:
                    return cleaned
    except (OSError, subprocess.SubprocessError):
        pass
    return ''


def _resolve_remote_tracking_ref(work_dir, branch, env=None, remote_target='origin'):
    """GitHub uzak takip referansını (`refs/sby-sync-remote/<branch>` veya `refs/remotes/origin/<branch>`) çözümler."""
    if not work_dir or not os.path.isdir(os.path.join(work_dir, '.git')):
        return ''
    git_env = env or {
        'PATH': os.environ.get('PATH', '/usr/local/bin:/usr/bin:/bin'),
        'LANG': 'C.UTF-8',
        'LC_ALL': 'C.UTF-8',
    }
    candidates = []
    if remote_target and remote_target != 'origin':
        candidates.append(f'refs/sby-sync-remote/{branch}')
    candidates.append(f'refs/remotes/origin/{branch}')
    try:
        up_proc = subprocess.run(
            ['git', '-C', work_dir, 'rev-parse', '--verify', '--symbolic-full-name', f'{branch}@{{upstream}}'],
            env=git_env,
            capture_output=True,
            text=True,
            timeout=5,
            check=False,
        )
        if up_proc.returncode == 0 and up_proc.stdout.strip():
            up_ref = up_proc.stdout.strip()
            if up_ref not in candidates:
                candidates.append(up_ref)
    except (OSError, subprocess.SubprocessError):
        pass

    for ref in candidates:
        try:
            chk = subprocess.run(
                ['git', '-C', work_dir, 'rev-parse', '--verify', '--quiet', ref],
                env=git_env,
                capture_output=True,
                text=True,
                timeout=5,
                check=False,
            )
            if chk.returncode == 0 and chk.stdout.strip():
                return ref
        except (OSError, subprocess.SubprocessError):
            continue
    return ''


def resolve_effective_remote_target(cfg, dry_run=False):
    """`root_git` modunda yapılandırılan `remoteUrl` ile `.git/config` `origin` adresini karşılaştırır;
    hedef uzak argümanını, fiili URL'yi ve protokolü (`https`/`ssh`/`local`) deterministik belirler.

    [TESPİT EDİLEN SÜRÜM: V9.12.0] -> [DÜZELTİLEN SÜRÜM: V9.13.0]
    [HATA NEDENİ] `root_git` modunda `remote_target` her zaman `'origin'` sabitlendiği için `cfg['remote_url']` / `--remote-url` ile `.git/config` `origin` farklı depo veya farklı protokol (SSH vs HTTPS) taşıdığında yanlış depoya push veya kimlik/protokol çatışması oluşuyordu.
    [ÇÖZÜM VE ÖNLEM] Normalize `(host, repo_path)` ve protokol karşılaştırması eklendi: farklı depolarda fail-closed `remote_url_mismatch`, aynı deponun farklı protokolünde doğrudan doğrulanmış `cfg['remote_url']` hedefi ve ona uyumlu kimlik ortamı seçilir.
    """
    is_root_repo = bool(cfg.get('use_root_repo'))
    cfg_url = _strip_control_chars(cfg.get('remote_url', ''))
    cfg_kind = cfg.get('remote_kind', '')
    origin_url = _strip_control_chars(cfg.get('origin_url', ''))

    if not is_root_repo:
        eff_target = cfg_url if dry_run else 'origin'
        return {
            'ok': True,
            'remoteTarget': eff_target,
            'effectiveUrl': cfg_url,
            'effectiveKind': cfg_kind,
            'usesOriginAlias': not dry_run,
        }

    if not origin_url:
        eff_kind, _, _ = normalize_remote_identity(cfg_url)
        return {
            'ok': True,
            'remoteTarget': cfg_url,
            'effectiveUrl': cfg_url,
            'effectiveKind': eff_kind or cfg_kind,
            'usesOriginAlias': False,
        }

    cfg_norm_kind, cfg_host, cfg_path = normalize_remote_identity(cfg_url)
    orig_norm_kind, orig_host, orig_path = normalize_remote_identity(origin_url)

    # Aynı depo mu kontrol et (ör. https://github.com/a/b.git <-> git@github.com:a/b.git)
    same_repo = bool(
        cfg_host and orig_host and cfg_host == orig_host and cfg_path and cfg_path == orig_path
    ) or (cfg_norm_kind == 'local' and orig_norm_kind == 'local' and cfg_path == orig_path)

    if not same_repo:
        safe_orig = derive_public_repo_url(origin_url) or sanitize_git_output(origin_url)
        safe_cfg = derive_public_repo_url(cfg_url) or sanitize_git_output(cfg_url)
        return {
            'ok': False,
            'status': 'conflict',
            'errorCode': 'remote_url_mismatch',
            'originUrl': safe_orig,
            'configuredUrl': safe_cfg,
            'message': (
                f"Uzak depo uyuşmazlığı: Yerel .git 'origin' adresi ({safe_orig}) ile yapılandırılan "
                f"remoteUrl ({safe_cfg}) farklı depolara işaret ediyor. Yanlış depoya push yapılmasını önlemek için "
                "işlem durduruldu. Kendi çatalınızı (fork) kullanıyorsanız 'otomasyon-ayarlari.json' -> "
                "public.githubSync.remoteUrl ayarını veya `git remote set-url origin <adres>` değerini eşitleyin."
            ),
        }

    if cfg_norm_kind == orig_norm_kind:
        return {
            'ok': True,
            'remoteTarget': 'origin',
            'effectiveUrl': origin_url,
            'effectiveKind': orig_norm_kind or cfg_kind,
            'usesOriginAlias': True,
        }

    # Aynı depo, farklı protokol (örn. origin HTTPS, kullanıcı ayarı SSH Deploy Key veya tersi):
    # .git/config'i bozmadan doğrudan kullanıcının seçtiği protokol URL'sini hedefle ve kimlik ortamını buna göre kur.
    return {
        'ok': True,
        'remoteTarget': cfg_url,
        'effectiveUrl': cfg_url,
        'effectiveKind': cfg_norm_kind or cfg_kind,
        'usesOriginAlias': False,
    }


def _inspect_remote_changelog_state(work_dir, remote_ref, cfg, env):
    """Uzak takip referansındaki `DEGISIKLIKLER.md`, `Arşiv/Değişiklikler/` ve `Sync-Last-Entry-Id:` altbilgisini okuyarak
    uzakta zaten yayınlanmış en yüksek `CHG-` sırasını ve kayıt kimlik kümesini deterministik çıkarır."""
    result = {
        'remoteSeq': 0,
        'remoteEntryIds': set(),
        'commitHash': '',
        'source': 'remote_tracking_ref',
    }
    if not work_dir or not remote_ref or not os.path.isdir(os.path.join(work_dir, '.git')):
        return result

    base_dir = cfg.get('source_dir') if cfg.get('sync_mode') == 'project' else cfg.get('root_dir', ROOT_DIR)
    try:
        ch_rel = os.path.relpath(cfg['changelog_file'], base_dir).replace(os.sep, '/')
    except ValueError:
        ch_rel = DEFAULT_ACTIVE_FILENAME
    try:
        arch_rel = os.path.relpath(cfg['archive_dir'], base_dir).replace(os.sep, '/')
    except ValueError:
        arch_rel = DEFAULT_ARCHIVE_REL_DIR.replace(os.sep, '/')

    remote_max_seq = 0
    remote_ids = set()
    source_label = 'remote_tracking_ref'

    # 1. git show <remote_ref>:DEGISIKLIKLER.md içeriğinden mevcut CHG- kayıtlarını ayrıştır
    try:
        show_p = subprocess.run(
            ['git', '-C', work_dir, 'show', f'{remote_ref}:{ch_rel}'],
            env=env,
            capture_output=True,
            text=True,
            timeout=5,
            check=False,
        )
        if show_p.returncode == 0 and show_p.stdout:
            remote_entries = parse_entries_from_text(show_p.stdout, source_file=ch_rel)
            for entry in remote_entries:
                remote_ids.add(entry['id'])
                if entry['seq'] > remote_max_seq:
                    remote_max_seq = entry['seq']
                    source_label = 'remote_changelog_diff'
    except (OSError, subprocess.SubprocessError):
        pass

    # 2. Uzakta 100 KB rotasyon yaşanmışsa Arşiv/Değişiklikler/ dosya adlarından üst CHG- sırasını oku
    try:
        ls_arch = subprocess.run(
            ['git', '-C', work_dir, 'ls-tree', '--name-only', remote_ref, arch_rel + '/'],
            env=env,
            capture_output=True,
            text=True,
            timeout=5,
            check=False,
        )
        if ls_arch.returncode == 0 and ls_arch.stdout:
            for line in ls_arch.stdout.splitlines():
                fname = os.path.basename(line.strip())
                m = ARCHIVE_NAME_RE.match(fname)
                if m:
                    arch_last_seq = int(m.group(4))
                    if arch_last_seq > remote_max_seq:
                        remote_max_seq = arch_last_seq
                        source_label = 'remote_changelog_diff'
    except (OSError, subprocess.SubprocessError):
        pass

    # 3. Sync-Last-Entry-Id altbilgisi (uzak takip referansı son senkron commit'i)
    short_hash = ''
    try:
        msg_proc = subprocess.run(
            ['git', '-C', work_dir, 'log', '-n', '1', '--grep=^Sync-Last-Entry-Id:', '--format=%h%x1f%B', remote_ref],
            env=env,
            capture_output=True,
            text=True,
            timeout=5,
            check=False,
        )
        if msg_proc.returncode == 0 and '\x1f' in msg_proc.stdout:
            short_hash_raw, msg_body = msg_proc.stdout.split('\x1f', 1)
            short_hash = short_hash_raw.strip()
            recovered_id = extract_last_synced_id_from_commit_message(msg_body)
            recovered_seq = parse_entry_seq(recovered_id)
            if recovered_seq > remote_max_seq:
                remote_max_seq = recovered_seq
                source_label = 'remote_tracking_ref'
    except (OSError, subprocess.SubprocessError):
        pass

    result['remoteSeq'] = remote_max_seq
    result['remoteEntryIds'] = remote_ids
    result['commitHash'] = short_hash
    result['source'] = source_label
    return result


def resolve_effective_checkpoint(cfg, env=None, remote_target='origin'):
    """`--status` ve `sync_to_github()` için ortak, çoklu makine / birleştirilmiş PR duyarlı checkpoint çözümleyicisi.

    [TESPİT EDİLEN SÜRÜM: V9.10.0] -> [DÜZELTİLEN SÜRÜM: V9.11.0]
    [HATA NEDENİ] `get_github_sync_status` yalnızca JSON dosyasını okuyor, `sync_to_github` ise yerel `HEAD` commit mesajından trailer kurtararak push edilmemiş kayıtları eşitlenmiş sayabiliyordu.
    [ÇÖZÜM VE ÖNLEM] Her iki akış tek çözümleyicide birleştirildi; checkpoint dosyası yoksa trailer kurtarma yalnızca etkin uzak takip referansı (`origin/<branch>` / `refs/sby-sync-remote/<branch>`) üzerinden yapılır.
    [TESPİT EDİLEN SÜRÜM: V9.12.0] -> [DÜZELTİLEN SÜRÜM: V9.13.0]
    [HATA NEDENİ] Yerel checkpoint dosyasında `lastSyncedSeq > 0` görüldüğünde `origin/<branch>` durumuna hiç bakılmadan dönüldüğü için başka makineden veya birleştirilmiş PR'dan gelen `CHG-` kayıtları sonraki commit mesajında yineleniyordu.
    [ÇÖZÜM VE ÖNLEM] Yerel checkpoint ile `git show <remote_ref>:DEGISIKLIKLER.md` / uzak arşiv / uzak trailer birlikte değerlendirilir; `max(local_checkpoint, remote_state)` ve uzak kayıt kimlik farkı uygulanarak yinelenen `CHG-` üretimi kesin engellenir.
    """
    local_cp = load_checkpoint(cfg['checkpoint_file'])
    local_source = 'checkpoint_file' if local_cp['lastSyncedSeq'] > 0 else 'none'

    if local_cp['lastSyncedSeq'] <= 0:
        legacy_cp_path = os.path.join(cfg['root_dir'], '.github-sync-work.checkpoint.json')
        if legacy_cp_path != cfg['checkpoint_file'] and os.path.isfile(legacy_cp_path):
            legacy_cp = load_checkpoint(legacy_cp_path)
            if legacy_cp['lastSyncedSeq'] > 0:
                local_cp = legacy_cp
                local_source = 'legacy_checkpoint'

    work_dir = cfg.get('work_dir', '')
    if not work_dir or not os.path.isdir(os.path.join(work_dir, '.git')):
        return local_cp, local_source

    git_env = env or {
        'PATH': os.environ.get('PATH', '/usr/local/bin:/usr/bin:/bin'),
        'LANG': 'C.UTF-8',
        'LC_ALL': 'C.UTF-8',
    }
    remote_ref = _resolve_remote_tracking_ref(work_dir, cfg['branch'], env=git_env, remote_target=remote_target)
    if not remote_ref:
        return local_cp, local_source

    remote_info = _inspect_remote_changelog_state(work_dir, remote_ref, cfg, git_env)
    remote_seq = int(remote_info.get('remoteSeq') or 0)
    remote_ids = sorted(remote_info.get('remoteEntryIds') or ())

    if remote_seq > local_cp['lastSyncedSeq']:
        recovered = empty_checkpoint()
        recovered['lastSyncedSeq'] = remote_seq
        recovered['lastSyncedId'] = format_entry_id(remote_seq)
        recovered['lastCommitHash'] = remote_info.get('commitHash', '')
        recovered['remoteEntryIds'] = remote_ids
        return recovered, remote_info.get('source', 'remote_changelog_diff')

    if local_cp['lastSyncedSeq'] > 0:
        merged = dict(local_cp)
        merged['remoteEntryIds'] = remote_ids
        return merged, local_source

    out = empty_checkpoint()
    out['remoteEntryIds'] = remote_ids
    return out, 'remote_tracking_ref'


def _inspect_local_remote_sync_state(cfg, env=None, remote_target='origin'):
    """GitHub'a eşitlenmiş uzak referans ile yerelde commit'lenmiş / push bekleyen commit ve etiket durumunu salt-okunur ayırır."""
    work_dir = cfg.get('work_dir', '')
    result = {
        'remoteTrackingRef': '',
        'hasRemoteTrackingRef': False,
        'unpushedCommitsCount': 0,
        'unpushedTags': [],
        'localHeadLastEntryId': '',
        'localHeadHash': '',
    }
    if not work_dir or not os.path.isdir(os.path.join(work_dir, '.git')):
        return result

    git_env = env or {
        'PATH': os.environ.get('PATH', '/usr/local/bin:/usr/bin:/bin'),
        'LANG': 'C.UTF-8',
        'LC_ALL': 'C.UTF-8',
    }
    try:
        head_p = subprocess.run(
            ['git', '-C', work_dir, 'rev-parse', '--short', '--verify', 'HEAD'],
            env=git_env,
            capture_output=True,
            text=True,
            timeout=5,
            check=False,
        )
    except (OSError, subprocess.SubprocessError):
        return result
    if head_p.returncode != 0 or not head_p.stdout.strip():
        return result
    result['localHeadHash'] = head_p.stdout.strip()

    remote_ref = _resolve_remote_tracking_ref(work_dir, cfg['branch'], env=git_env, remote_target=remote_target)
    if remote_ref:
        result['hasRemoteTrackingRef'] = True
        if remote_ref.startswith('refs/remotes/'):
            result['remoteTrackingRef'] = remote_ref[len('refs/remotes/'):]
        else:
            result['remoteTrackingRef'] = remote_ref
        try:
            cnt_p = subprocess.run(
                ['git', '-C', work_dir, 'rev-list', '--count', f'{remote_ref}..HEAD'],
                env=git_env,
                capture_output=True,
                text=True,
                timeout=5,
                check=False,
            )
            if cnt_p.returncode == 0 and cnt_p.stdout.strip().isdigit():
                result['unpushedCommitsCount'] = int(cnt_p.stdout.strip())
        except (OSError, subprocess.SubprocessError):
            pass
        remote_tags = set(_list_reachable_annotated_semver_tags(work_dir, env=git_env, ref=remote_ref))
    else:
        try:
            cnt_p = subprocess.run(
                ['git', '-C', work_dir, 'rev-list', '--count', 'HEAD'],
                env=git_env,
                capture_output=True,
                text=True,
                timeout=5,
                check=False,
            )
            if cnt_p.returncode == 0 and cnt_p.stdout.strip().isdigit():
                result['unpushedCommitsCount'] = int(cnt_p.stdout.strip())
        except (OSError, subprocess.SubprocessError):
            pass
        remote_tags = set()

    local_tags = _list_reachable_annotated_semver_tags(work_dir, env=git_env, ref='HEAD')
    result['unpushedTags'] = [t for t in local_tags if t not in remote_tags]

    try:
        head_trailer_p = subprocess.run(
            ['git', '-C', work_dir, 'log', '-n', '1', '--grep=^Sync-Last-Entry-Id:', '--format=%B', 'HEAD'],
            env=git_env,
            capture_output=True,
            text=True,
            timeout=5,
            check=False,
        )
        if head_trailer_p.returncode == 0 and head_trailer_p.stdout:
            result['localHeadLastEntryId'] = extract_last_synced_id_from_commit_message(head_trailer_p.stdout)
    except (OSError, subprocess.SubprocessError):
        pass
    return result


def get_github_sync_status(root_dir=ROOT_DIR, env_file=None):
    """Arayüz ve CLI için sır sızdırmayan güvenli GitHub senkronizasyon ve değişiklik günlüğü durumu döndürür."""
    cfg = load_github_sync_config(root_dir=root_dir, env_file=env_file)
    effective_cp, cp_source = resolve_effective_checkpoint(cfg)
    sync_state = _inspect_local_remote_sync_state(cfg)
    local_git = discover_local_git_repo(cfg['work_dir']) if cfg.get('use_root_repo') else discover_local_git_repo(root_dir)
    ssh_signing = configure_ssh_signing(cfg['work_dir'], cfg=None, read_only=True, probe=False) if cfg.get('use_root_repo') else {
        'active': False, 'status': 'isolated_worktree', 'keyName': '', 'probed': False, 'message': '',
    }
    ch_status = get_changelog_status(
        root_dir=cfg['source_dir'] if cfg['sync_mode'] == 'project' else root_dir,
        active_path=cfg['changelog_file'],
        archive_dir=cfg['archive_dir'],
        checkpoint_file=cfg['checkpoint_file'],
        max_bytes=cfg['max_changelog_bytes'],
        checkpoint=effective_cp,
    )
    ch_status['checkpointSource'] = cp_source
    ch_status['localHeadLastEntryId'] = sync_state['localHeadLastEntryId']
    return {
        'enabled': cfg['enabled'],
        'configured': cfg['configured'],
        'syncMode': cfg['sync_mode'],
        'repoStrategy': cfg['repo_strategy'],
        'autoTagReleases': cfg['auto_tag'],
        'hooksPath': cfg['hooks_path'],
        'latestTag': _get_latest_tag(cfg['work_dir']),
        'hasLegacyWorkDir': cfg['has_legacy_work_dir'],
        'siteDomain': cfg['site_domain'],
        'autoSyncOnExport': cfg['auto_sync_on_export'],
        'branch': cfg['branch'],
        'publicRepoUrl': cfg['public_repo_url'],
        'repoObjectFormat': cfg['repo_object_format'],
        'hasLicense': cfg['has_license'],
        'licenseSpdx': cfg['license_spdx'],
        'hasSshKey': cfg['has_ssh_key'],
        'sshKeyPermsOk': cfg['ssh_key_perms_ok'],
        'hasAuthToken': cfg['has_auth_token'],
        'authMethod': cfg['auth_method'],
        'configSource': cfg['config_source'],
        'configError': '' if (not cfg['enabled'] or cfg['configured']) else cfg['config_error'],
        'checkpointSource': cp_source,
        'remoteTrackingRef': sync_state['remoteTrackingRef'],
        'unpushedCommitsCount': sync_state['unpushedCommitsCount'],
        'unpushedTags': sync_state['unpushedTags'],
        'localHeadHash': sync_state['localHeadHash'],
        'protectiveConfigOk': bool(local_git.get('protectiveConfigOk')),
        'sshSigning': ssh_signing,
        'changelog': ch_status,
    }


def _append_safe_log(log_file, event_name, payload):
    if not log_file or os.path.islink(log_file):
        return
    try:
        parent = os.path.dirname(os.path.abspath(log_file))
        os.makedirs(parent, exist_ok=True)
        entry = {
            'timestamp': _now_iso_utc(),
            'event': event_name,
            **payload,
        }
        with open(log_file, 'a', encoding='utf-8') as f:
            f.write(json.dumps(entry, ensure_ascii=False) + '\n')
    except OSError:
        pass


def _build_git_local_env(cfg):
    """Yerel Git komutları ve kancalar için kimlik belirteci içermeyen en az ayrıcalıklı ortam kurar."""
    base_env = {
        'PATH': os.environ.get('PATH', '/usr/local/bin:/usr/bin:/bin'),
        'LANG': 'C.UTF-8',
        'LC_ALL': 'C.UTF-8',
        'GIT_TERMINAL_PROMPT': '0',
        'GIT_AUTHOR_NAME': cfg['author_name'],
        'GIT_AUTHOR_EMAIL': cfg['author_email'],
        'GIT_COMMITTER_NAME': cfg['author_name'],
        'GIT_COMMITTER_EMAIL': cfg['author_email'],
    }
    return build_safe_git_auth_env(base_env, cfg, auth_token='', include_network_auth=False)


def _build_git_network_env(cfg, target_url=None):
    """Yalnızca Git ağ komutları (`fetch`/`push`/`ls-remote`) için fiili hedef URL'ye göre kimlik ortamı kurar."""
    base_env = {
        'PATH': os.environ.get('PATH', '/usr/local/bin:/usr/bin:/bin'),
        'LANG': 'C.UTF-8',
        'LC_ALL': 'C.UTF-8',
        'GIT_TERMINAL_PROMPT': '0',
        'GIT_AUTHOR_NAME': cfg['author_name'],
        'GIT_AUTHOR_EMAIL': cfg['author_email'],
        'GIT_COMMITTER_NAME': cfg['author_name'],
        'GIT_COMMITTER_EMAIL': cfg['author_email'],
    }
    return build_safe_git_auth_env(
        base_env,
        cfg,
        auth_token=cfg.get('_auth_token', ''),
        include_network_auth=True,
        target_url=target_url or cfg.get('remote_url', ''),
    )


def _build_git_env(cfg, include_network_auth=True, target_url=None):
    """Geriye dönük uyumlu ortam kurucu."""
    if not include_network_auth:
        return _build_git_local_env(cfg)
    return _build_git_network_env(cfg, target_url=target_url)


def _detect_git_subcommand(args):
    """`['-c', 'k=v', 'push', ...]` gibi argüman listesinde gerçek Git alt komutunu bulur."""
    skip_next = False
    for tok in (args or ()):
        s = str(tok)
        if skip_next:
            skip_next = False
            continue
        if s in ('-c', '-C', '--git-dir', '--work-tree'):
            skip_next = True
            continue
        if s.startswith('-'):
            continue
        return s.lower()
    return 'git'


def _resolve_git_timeout(args, timeout=None, local_timeout=DEFAULT_GIT_LOCAL_TIMEOUT, commit_timeout=DEFAULT_GIT_COMMIT_TIMEOUT, network_timeout=DEFAULT_GIT_NETWORK_TIMEOUT):
    if timeout is not None:
        return max(1, int(timeout))
    subcmd = _detect_git_subcommand(args)
    if subcmd in _NETWORK_GIT_SUBCOMMANDS:
        return max(1, int(network_timeout))
    if subcmd == 'commit':
        return max(1, int(commit_timeout))
    return max(1, int(local_timeout))


# [TESPİT EDİLEN SÜRÜM: V9.11.0] -> [DÜZELTİLEN SÜRÜM: V9.12.0]
# [HATA NEDENİ] `_run_git` `subprocess.run` çağrısına `timeout` vermediğinden kopuk ağ, askıda kalan SSH veya kilitli Git sürecinde yayın hattı ve sunucu slotları süresiz donabiliyordu.
# [ÇÖZÜM VE ÖNLEM] İşlem türüne göre yapılandırılabilir `timeout` (yerel 30 sn, commit 90 sn, ağ 120 sn) ve `TimeoutExpired` -> `GitTimeoutError` dönüşümü eklendi.
def _run_git(work_dir, args, env, check=True, secret_values=(), timeout=None):
    cmd = ['git', '-C', work_dir] + list(args)
    subcmd = _detect_git_subcommand(args)
    eff_timeout = _resolve_git_timeout(args, timeout=timeout)
    try:
        proc = subprocess.run(
            cmd,
            env=env,
            capture_output=True,
            text=True,
            timeout=eff_timeout,
            start_new_session=True,
            check=False,
        )
    except subprocess.TimeoutExpired as exc:
        raise GitTimeoutError(
            f"Git '{subcmd}' işlemi zaman aşımına uğradı ({eff_timeout} sn). "
            "Ağ bağlantısını, SSH/kimlik erişimini veya uzak depo yanıtını kontrol edip yeniden deneyin.",
            operation=subcmd,
            timeout_seconds=eff_timeout,
        ) from exc
    if check and proc.returncode != 0:
        err = sanitize_git_output(proc.stderr or proc.stdout, secret_values=secret_values)
        raise RuntimeError(f"git {' '.join(args[:2])} hatası: {err or proc.returncode}")
    return proc


def _get_head_hash(work_dir, env):
    proc = _run_git(work_dir, ['rev-parse', '--verify', 'HEAD'], env, check=False)
    return proc.stdout.strip() if proc.returncode == 0 else ''


def _has_head_commit(work_dir, env):
    return bool(_get_head_hash(work_dir, env))


def _reset_worktree_safely(work_dir, env, is_root_repo=False):
    """Güvenlik kapısı veya dry-run sonrası izole çalışma ağacını temizler; kök `.git` modunda geliştiricinin `.git/index` ve çalışma dosyalarına ASLA dokunmaz.

    [TESPİT EDİLEN SÜRÜM: V9.10.0] -> [DÜZELTİLEN SÜRÜM: V9.11.0]
    [HATA NEDENİ] Kök `.git` modunda `git reset --mixed HEAD` çalıştırılması geliştiricinin önceden `git add` ile sahnelediği index durumunu sıfırlıyordu.
    [ÇÖZÜM VE ÖNLEM] Kök `.git` modunda tüm sahneleme geçici `GIT_INDEX_FILE` üzerinde yürütüldüğünden gerçek `.git/index` üzerinde `reset --mixed` tamamen kaldırıldı.
    """
    if is_root_repo:
        # Kök .git modunda gerçek .git/index hiçbir zaman kirletilmez; geçici GIT_INDEX_FILE temizliği yeterlidir.
        return

    if _has_head_commit(work_dir, env):
        _run_git(work_dir, ['reset', '--hard', 'HEAD'], env, check=False)
        _run_git(work_dir, ['clean', '-fd'], env, check=False)
    else:
        _run_git(work_dir, ['rm', '-rf', '--cached', '--ignore-unmatch', '.'], env, check=False)
        for entry in os.listdir(work_dir):
            if entry == '.git':
                continue
            full_p = os.path.join(work_dir, entry)
            if os.path.islink(full_p) or os.path.isfile(full_p):
                os.unlink(full_p)
            elif os.path.isdir(full_p):
                shutil.rmtree(full_p, ignore_errors=True)


def _rollback_unpushed_commit(work_dir, pre_commit_head, env, is_root_repo=False):
    """`git push` başarısız olduğunda yerel commit'i geri alır; kök `.git` modunda `reset --soft` ile geliştiricinin önceden sahnelediği `.git/index` korunur."""
    if is_root_repo:
        if pre_commit_head:
            _run_git(work_dir, ['reset', '--soft', pre_commit_head], env, check=False)
        else:
            _run_git(work_dir, ['update-ref', '-d', 'HEAD'], env, check=False)
        return

    if pre_commit_head:
        _run_git(work_dir, ['reset', '--hard', pre_commit_head], env, check=False)
        _run_git(work_dir, ['clean', '-fd'], env, check=False)
    else:
        _run_git(work_dir, ['update-ref', '-d', 'HEAD'], env, check=False)
        _reset_worktree_safely(work_dir, env, is_root_repo=False)


def _build_managed_readme(public_repo_url='', site_domain='salihberatyercel.info.tr', site_title='Salih Berat YERCEL'):
    clean_domain = (site_domain or '').strip() or 'salihberatyercel.info.tr'
    clean_title = (site_title or '').strip() or clean_domain
    lines = [
        f'# {clean_domain} — Açık Kaynak Statik Site Çıktısı',
        '',
        f'Bu depo, **{clean_title}** kişisel düşünce ve politika notları platformunun',
        '**%100 Zero-JS (saf HTML5 + CSS3)** herkese açık statik site çıktısını barındırır.',
        '',
        f'- **Canlı Adres:** https://{clean_domain}',
        '- **Mimari:** Zero-JS HTML5 + CSS3 + HTML5 Microdata (izleyicisiz, CDN bağımlılığı yok)',
        '- **Güvenlik:** Hassas bilgi, `.env` ve özel anahtarlar bu depoya asla aktarılmaz.',
        '',
    ]
    if public_repo_url:
        lines.append(f'- **Herkese Açık Depo:** {public_repo_url}')
        lines.append('')
    return '\n'.join(lines)


def _install_worktree_hooks(work_dir, sync_mode='project'):
    hooks_dir = os.path.join(work_dir, '.git', 'hooks')
    os.makedirs(hooks_dir, exist_ok=True)
    script_abs = os.path.abspath(__file__)
    work_abs = os.path.realpath(work_dir)
    for hook_name, flag in (('pre-commit', '--scan-staged'), ('pre-push', '--scan-push')):
        hook_path = os.path.join(hooks_dir, hook_name)
        content = (
            '#!/usr/bin/env bash\n'
            'set -euo pipefail\n'
            f'exec python3 {shlex.quote(script_abs)} {flag} --mode {shlex.quote(sync_mode)} --work-dir {shlex.quote(work_abs)}\n'
        )
        with open(hook_path, 'w', encoding='utf-8') as f:
            f.write(content)
        os.chmod(hook_path, 0o755)
    cmsg_path = os.path.join(hooks_dir, 'commit-msg')
    cmsg_content = (
        '#!/usr/bin/env sh\n'
        'set -eu\n'
        f'exec python3 {shlex.quote(script_abs)} --scan-commit-msg "$1" --work-dir {shlex.quote(work_abs)}\n'
    )
    with open(cmsg_path, 'w', encoding='utf-8') as f:
        f.write(cmsg_content)
    os.chmod(cmsg_path, 0o755)


def _ensure_git_repo_initialized(cfg, env):
    work_dir = cfg['work_dir']
    is_root_repo = bool(cfg.get('use_root_repo'))

    if is_root_repo:
        if not os.path.isdir(os.path.join(work_dir, '.git')):
            raise RuntimeError('Kök dizinde .git deposu bulunamadı.')
        # Yerel yazar kimliği tanımlı değilse otomasyon yapılandırmasından tamamla (mevcut --local kimliği ezme)
        existing_name = _run_git(work_dir, ['config', '--local', '--get', 'user.name'], env, check=False)
        if existing_name.returncode != 0 or not existing_name.stdout.strip():
            _run_git(work_dir, ['config', '--local', 'user.name', cfg['author_name']], env)
        existing_email = _run_git(work_dir, ['config', '--local', '--get', 'user.email'], env, check=False)
        if existing_email.returncode != 0 or not existing_email.stdout.strip():
            _run_git(work_dir, ['config', '--local', 'user.email', cfg['author_email']], env)

        apply_protective_local_git_config(work_dir, env=env, include_low_ram=True)

        if not cfg.get('allow_local_remote'):
            remotes_proc = _run_git(work_dir, ['remote'], env, check=False)
            remotes = set(remotes_proc.stdout.split())
            if 'origin' not in remotes:
                _run_git(work_dir, ['remote', 'add', 'origin', cfg['remote_url']], env)

        if os.path.isdir(os.path.join(work_dir, '.githooks')):
            install_local_repo_hooks(work_dir, os.path.abspath(__file__), sync_mode=cfg['sync_mode'], cfg=None)
        return configure_ssh_signing(work_dir, cfg=None, env=env, read_only=True, probe=True)

    os.makedirs(work_dir, exist_ok=True)
    git_dir = os.path.join(work_dir, '.git')
    if not os.path.isdir(git_dir):
        init_sha1_repo(work_dir, cfg['branch'], env, _run_git)

    _run_git(work_dir, ['config', 'user.name', cfg['author_name']], env)
    _run_git(work_dir, ['config', 'user.email', cfg['author_email']], env)
    _run_git(work_dir, ['config', 'commit.gpgsign', 'false'], env)
    apply_protective_local_git_config(work_dir, env=env, include_low_ram=True)

    remotes_proc = _run_git(work_dir, ['remote'], env, check=False)
    remotes = set(remotes_proc.stdout.split())
    if 'origin' in remotes:
        _run_git(work_dir, ['remote', 'set-url', 'origin', cfg['remote_url']], env)
    else:
        _run_git(work_dir, ['remote', 'add', 'origin', cfg['remote_url']], env)

    _install_worktree_hooks(work_dir, sync_mode=cfg['sync_mode'])
    return {'active': False, 'status': 'isolated_worktree', 'keyName': '', 'message': ''}


def _detect_non_publish_dirty_files(work_dir, env, include_version_anchors=True):
    """Kök `.git` çalışma ağacında ve gerçek `.git/index`'te yayın kapsamı dışındaki kirli geliştirme dosyalarını listeler."""
    proc = _run_git(work_dir, ['status', '--porcelain', '-z', '-uall'], env, check=False)
    if proc.returncode != 0 or not proc.stdout:
        return []
    tokens = proc.stdout.split('\x00')
    dirty_non_publish = []
    seen = set()
    idx = 0
    while idx < len(tokens):
        tok = tokens[idx]
        idx += 1
        if len(tok) < 4:
            continue
        xy = tok[:2]
        path_a = tok[3:]
        paths = [path_a]
        if ('R' in xy or 'C' in xy) and idx < len(tokens):
            paths.append(tokens[idx])
            idx += 1
        for p in paths:
            norm = p.replace('\\', '/').lstrip('./')
            if norm and not is_publish_scope_path(norm, include_version_anchors=include_version_anchors) and norm not in seen:
                seen.add(norm)
                dirty_non_publish.append(norm)
    return sorted(dirty_non_publish)


def _stage_root_repo_files(
    work_dir,
    included_map,
    env,
    sync_scope='publish',
    has_head=True,
    include_version_anchors=True,
):
    """Kök `.git` deposunda geçici `GIT_INDEX_FILE` üzerine yalnızca hedef kapsamdaki dosyaları sahneler.

    `.gitignore` kurallarını aşmak için asla `-f` kullanmaz ve diskteki yerel/hassas/geliştirme dosyalarını asla silmez.
    """
    restrict_publish = (sync_scope == 'publish' and has_head)
    target_map = (
        {
            k: v for k, v in included_map.items()
            if is_publish_scope_path(k, include_version_anchors=include_version_anchors)
        }
        if restrict_publish
        else dict(included_map)
    )

    ls_proc = _run_git(work_dir, ['ls-files', '-z'], env, check=False)
    tracked_paths = [p for p in ls_proc.stdout.split('\x00') if p] if ls_proc.returncode == 0 else []
    if restrict_publish:
        tracked_in_scope = [
            p for p in tracked_paths
            if is_publish_scope_path(p, include_version_anchors=include_version_anchors)
        ]
    else:
        tracked_in_scope = tracked_paths
    removed_paths = [p for p in tracked_in_scope if p not in target_map]

    chunk_size = 200
    for idx in range(0, len(removed_paths), chunk_size):
        chunk = removed_paths[idx:idx + chunk_size]
        _run_git(work_dir, ['rm', '--cached', '--ignore-unmatch', '--'] + chunk, env, check=True)

    add_paths = sorted(target_map.keys())
    for idx in range(0, len(add_paths), chunk_size):
        chunk = add_paths[idx:idx + chunk_size]
        _run_git(work_dir, ['add', '--'] + chunk, env, check=True)


def _sync_published_paths_in_real_index(work_dir, staged_changes, env):
    """Push başarısından sonra gerçek `.git/index` içinde YALNIZCA yayınlanan yolları yeni `HEAD` ile eşitler; önceden sahnelenen geliştirme dosyalarını korur."""
    pub_paths = sorted(set(
        list(staged_changes.get('added') or [])
        + list(staged_changes.get('modified') or [])
        + list(staged_changes.get('deleted') or [])
    ))
    if not pub_paths:
        return
    clean_env = dict(env)
    clean_env.pop('GIT_INDEX_FILE', None)
    chunk_size = 200
    for idx in range(0, len(pub_paths), chunk_size):
        chunk = pub_paths[idx:idx + chunk_size]
        _run_git(work_dir, ['reset', '-q', 'HEAD', '--'] + chunk, clean_env, check=False)
    _run_git(work_dir, ['update-index', '--refresh', '-q'], clean_env, check=False)


def _fetch_remote_semver_tags(work_dir, remote_target, env, secret_values=()):
    """Uzak depoda mevcut `v*` etiket adlarını tek `ls-remote` çağrısıyla toplar."""
    ls_rem_proc = _run_git(
        work_dir, ['ls-remote', '--tags', remote_target, 'refs/tags/v*'],
        env, check=False, secret_values=secret_values,
    )
    if ls_rem_proc.returncode != 0:
        return None
    tags = set()
    for line in ls_rem_proc.stdout.splitlines():
        parts = line.strip().split('\t', 1)
        if len(parts) != 2:
            continue
        ref = parts[1].strip()
        if ref.endswith('^{}'):
            continue
        if ref.startswith('refs/tags/'):
            tags.add(ref[len('refs/tags/'):])
    return tags


def _sync_and_push_semantic_tags(
    work_dir,
    remote_target,
    version_str,
    commit_subject,
    env,
    secret_values=(),
    runtime_secrets=(),
    signing_active=True,
    create_current_if_missing=True,
    local_env=None,
):
    """Güncel `vX.Y.Z` etiketiyle birlikte geçmişten erişilebilir ve uzakta eksik olan TÜM önceki açıklamalı semantik etiketleri sıfır `--force` ile gönderir.

    [TESPİT EDİLEN SÜRÜM: V9.10.0] -> [DÜZELTİLEN SÜRÜM: V9.11.0]
    [HATA NEDENİ] Eski akış yalnızca en son `project_version` etiketini gönderdiğinden yerelde önceki commit'lerde kalmış açıklamalı semantik etiketler (örn. `v9.9.1`) uzak depoda eksik kalıyordu.
    [ÇÖZÜM VE ÖNLEM] `git tag --merged HEAD --format=%(objecttype)` ile yalnızca erişilebilir açıklamalı (`tag`) `vX.Y.Z` etiketleri seçilir, lightweight etiketler dışlanır ve uzakta eksik olan tümü tek hamlede sıfır `--force` ile gönderilir.
    """
    loc_env = local_env or env
    tag_name = format_semantic_tag_name(version_str)
    remote_tags = _fetch_remote_semver_tags(work_dir, remote_target, env, secret_values=secret_values)
    if remote_tags is None:
        remote_tags = set()

    local_exists = bool(
        tag_name
        and _run_git(work_dir, ['rev-parse', '--verify', '--quiet', f'refs/tags/{tag_name}'], loc_env, check=False).returncode == 0
    )
    remote_exists = bool(tag_name and tag_name in remote_tags)

    created_locally = False
    if create_current_if_missing and tag_name and not local_exists and not remote_exists:
        clean_subj = _strip_control_chars(commit_subject) or f'{version_str} sürüm yayını'
        tag_msg = f'{clean_subj}\n\nSemantik sürüm etiketi: {tag_name}\n'
        if scan_commit_message(tag_msg, runtime_secrets=runtime_secrets):
            tag_msg = f'{version_str} sürüm yayını ({tag_name})\n'
        tag_cmd = (['-c', 'tag.gpgsign=false'] if not signing_active else []) + ['tag', '-a', tag_name, '-m', tag_msg, 'HEAD']
        tag_proc = _run_git(
            work_dir, tag_cmd, loc_env, check=False, secret_values=secret_values
        )
        if tag_proc.returncode != 0:
            safe_err = sanitize_git_output(tag_proc.stderr or tag_proc.stdout, secret_values=secret_values)
            return {
                'tagName': tag_name,
                'tagStatus': 'error',
                'tagOk': False,
                'pushedTags': [],
                'tagMessage': f'Açıklamalı etiket ({tag_name}) oluşturulamadı: {safe_err}',
            }
        created_locally = True

    reachable_annotated = _list_reachable_annotated_semver_tags(work_dir, env=loc_env, ref='HEAD')
    missing_remote_tags = [t for t in reachable_annotated if t not in remote_tags]

    if not missing_remote_tags:
        if not tag_name:
            return {
                'tagName': '',
                'tagStatus': 'skipped',
                'tagOk': True,
                'pushedTags': [],
                'tagMessage': 'Geçerli semantik sürüm etiketi üretilemedi; etiketleme atlandı.',
            }
        if local_exists and remote_exists:
            return {
                'tagName': tag_name,
                'tagStatus': 'exists',
                'tagOk': True,
                'pushedTags': [],
                'tagMessage': f'Semantik sürüm etiketi {tag_name} ve erişilebilir önceki etiketler uzak depoda zaten mevcut.',
            }
        if remote_exists and not local_exists:
            return {
                'tagName': tag_name,
                'tagStatus': 'exists_remote',
                'tagOk': True,
                'pushedTags': [],
                'tagMessage': f'Semantik sürüm etiketi {tag_name} uzak depoda zaten mevcut; üzerine yazılmadı.',
            }
        return {
            'tagName': tag_name,
            'tagStatus': 'skipped',
            'tagOk': True,
            'pushedTags': [],
            'tagMessage': 'Gönderilecek yeni açıklamalı semantik etiket bulunmuyor.',
        }

    refspecs = [f'refs/tags/{t}' for t in missing_remote_tags]
    push_tag_proc = _run_git(
        work_dir, ['push', remote_target] + refspecs, env, check=False, secret_values=secret_values
    )
    if push_tag_proc.returncode != 0:
        if created_locally and tag_name:
            _run_git(work_dir, ['tag', '-d', tag_name], loc_env, check=False)
        err_status, _, friendly = classify_git_error(
            push_tag_proc.stderr or push_tag_proc.stdout,
            secret_values=secret_values,
        )
        return {
            'tagName': tag_name or missing_remote_tags[-1],
            'tagStatus': 'conflict' if err_status == 'conflict' else 'error',
            'tagOk': False,
            'pushedTags': [],
            'tagMessage': f"Etiketler ({', '.join(missing_remote_tags)}) gönderilemedi: {friendly}",
        }

    primary_tag = tag_name if (tag_name in missing_remote_tags) else missing_remote_tags[-1]
    tags_lbl = ', '.join(missing_remote_tags)
    return {
        'tagName': primary_tag,
        'tagStatus': 'pushed',
        'tagOk': True,
        'pushedTags': missing_remote_tags,
        'tagMessage': f'Açıklamalı semantik etiketler uzak depoya gönderildi: {tags_lbl}.',
    }


def _create_and_push_semantic_tag(
    work_dir,
    remote_target,
    version_str,
    commit_subject,
    env,
    secret_values=(),
    runtime_secrets=(),
    signing_active=True,
):
    """Geriye dönük uyumlu sarmalayıcı: `_sync_and_push_semantic_tags` çağırır."""
    return _sync_and_push_semantic_tags(
        work_dir=work_dir,
        remote_target=remote_target,
        version_str=version_str,
        commit_subject=commit_subject,
        env=env,
        secret_values=secret_values,
        runtime_secrets=runtime_secrets,
        signing_active=signing_active,
        create_current_if_missing=True,
    )


def _sync_files_to_worktree(included_map, cfg):
    work_dir = cfg['work_dir']
    sync_mode = cfg['sync_mode']
    keep_paths = set(included_map.keys()) | {'.gitignore'}

    # Uzak depodaki mevcut GNU GPL v3.0 LICENSE dosyasını static-site modunda da koru
    existing_license = os.path.join(work_dir, 'LICENSE')
    if 'LICENSE' not in included_map and os.path.isfile(existing_license) and not os.path.islink(existing_license):
        keep_paths.add('LICENSE')

    existing_readme = os.path.join(work_dir, 'README.md')
    has_existing_readme = os.path.isfile(existing_readme) and not os.path.islink(existing_readme)
    write_managed_readme = bool(cfg.get('include_readme')) and ('README.md' not in included_map) and (not has_existing_readme)
    if write_managed_readme or (has_existing_readme and 'README.md' not in included_map and sync_mode == 'static-site'):
        keep_paths.add('README.md')

    for rel, src_file in included_map.items():
        dst_file = os.path.join(work_dir, *rel.split('/'))
        os.makedirs(os.path.dirname(dst_file), exist_ok=True)
        shutil.copyfile(src_file, dst_file)
        try:
            src_mode = stat.S_IMODE(os.stat(src_file).st_mode)
            if src_mode & 0o111:
                os.chmod(dst_file, 0o755)
            else:
                os.chmod(dst_file, 0o644)
        except OSError:
            pass

    if sync_mode == 'static-site' or '.gitignore' not in included_map:
        gitignore_path = os.path.join(work_dir, '.gitignore')
        with open(gitignore_path, 'w', encoding='utf-8') as f:
            f.write(STATIC_SITE_REPO_GITIGNORE if sync_mode == 'static-site' else PROJECT_REPO_GITIGNORE)

    if write_managed_readme:
        readme_path = os.path.join(work_dir, 'README.md')
        with open(readme_path, 'w', encoding='utf-8') as f:
            f.write(_build_managed_readme(
                cfg.get('public_repo_url', ''),
                site_domain=cfg.get('site_domain', 'salihberatyercel.info.tr'),
                site_title=cfg.get('site_title', 'Salih Berat YERCEL'),
            ))

    for dirpath, dirnames, filenames in os.walk(work_dir, topdown=False):
        if '.git' in dirnames:
            dirnames.remove('.git')
        rel_dir = os.path.relpath(dirpath, work_dir)
        if rel_dir == '.git' or rel_dir.startswith('.git' + os.sep):
            continue
        for fname in filenames:
            full_p = os.path.join(dirpath, fname)
            rel_p = os.path.relpath(full_p, work_dir).replace(os.sep, '/')
            if os.path.islink(full_p) or rel_p not in keep_paths:
                os.unlink(full_p)
        for dname in dirnames:
            full_d = os.path.join(dirpath, dname)
            if os.path.islink(full_d):
                os.unlink(full_d)
            else:
                try:
                    os.rmdir(full_d)
                except OSError:
                    pass


def _collect_staged_changes(work_dir, env):
    """Staging alanındaki eklenen/güncellenen/silinen dosya listesini çıkarır."""
    changes = {'added': [], 'modified': [], 'deleted': []}
    if _has_head_commit(work_dir, env):
        proc = _run_git(work_dir, ['diff', '--cached', '--name-status', '-z'], env)
        tokens = [t for t in proc.stdout.split('\x00') if t != '']
        idx = 0
        while idx + 1 < len(tokens):
            status_code = tokens[idx]
            code_char = status_code[0].upper()
            if code_char in ('R', 'C') and idx + 2 < len(tokens):
                old_p = tokens[idx + 1]
                new_p = tokens[idx + 2]
                changes['deleted'].append(old_p)
                changes['added'].append(new_p)
                idx += 3
                continue
            path_p = tokens[idx + 1]
            if code_char == 'A':
                changes['added'].append(path_p)
            elif code_char == 'D':
                changes['deleted'].append(path_p)
            else:
                changes['modified'].append(path_p)
            idx += 2
    else:
        proc = _run_git(work_dir, ['ls-files', '-z', '--cached'], env)
        for path_p in proc.stdout.split('\x00'):
            if path_p:
                changes['added'].append(path_p)
    return changes


def _load_effective_checkpoint(cfg, env, remote_target='origin'):
    """Ortak efektif checkpoint çözümleyicisine delege eder (geriye dönük uyumlu sarmalayıcı)."""
    cp, _ = resolve_effective_checkpoint(cfg, env=env, remote_target=remote_target)
    return cp


def _format_changelog_commit_message(
    unsynced_entries,
    staged_changes,
    used_archives,
    sync_mode='project',
    current_version='',
    publish_note='',
):
    """Değişiklik günlüğünden toplanan 1 veya daha fazla kronolojik kayıttan sürüm numaralı commit mesajı kurar."""
    added = staged_changes.get('added', [])
    modified = staged_changes.get('modified', [])
    deleted = staged_changes.get('deleted', [])

    first_e = unsynced_entries[0]
    last_e = unsynced_entries[-1]
    clean_note = _strip_control_chars(publish_note)[:120]

    if len(unsynced_entries) == 1:
        ver = first_e.get('version') or current_version or 'V1.0.0'
        base_summary = clean_note or first_e['summary']
        subject = _trim_commit_subject(f"{ver} — {base_summary}")
    else:
        latest_ver = last_e.get('version') or current_version or 'V1.0.0'
        base_summary = clean_note or last_e['summary']
        extra_count = len(unsynced_entries) - 1
        subject = _trim_commit_subject(f"{latest_ver} — {base_summary} (+{extra_count} kayıt)")

    now_utc = datetime.now(timezone.utc).strftime('%Y-%m-%d %H:%M UTC')
    body_lines = [
        f'Otomatik senkronizasyon özeti ({now_utc})',
        f'Senkronizasyon modu: {sync_mode} | Aktarılan değişiklik yorumu: {len(unsynced_entries)}',
        f'Dosya değişiklikleri: +{len(added)} eklendi, ~{len(modified)} güncellendi, -{len(deleted)} silindi',
    ]
    if clean_note:
        body_lines.append(f'Yayın notu: {clean_note}')
    if used_archives:
        body_lines.append(f"Seçici arşiv okuma: {', '.join(used_archives)}")
    body_lines.extend(['', 'Değişiklik Yorumları (Kronolojik):'])

    for idx, entry in enumerate(unsynced_entries, start=1):
        body_lines.append(
            f"{idx}. [{entry['id']}] {entry['version']} | {entry['timestamp']} | {entry['kind']}"
        )
        body_lines.append(f"   Özet: {entry['summary']}")
        if entry.get('files'):
            body_lines.append(f"   Dosyalar: {', '.join(entry['files'])}")
        if entry.get('description'):
            for dline in entry['description'].splitlines():
                body_lines.append(f'   {dline}' if dline.strip() else '')

    body_lines.extend(['', 'Değişen Dosyalar:'])
    file_entries = []
    for rel in sorted(added):
        file_entries.append(f'- [eklendi] {rel}')
    for rel in sorted(modified):
        file_entries.append(f'- [güncellendi] {rel}')
    for rel in sorted(deleted):
        file_entries.append(f'- [silindi] {rel}')

    max_files = 30
    body_lines.extend(file_entries[:max_files])
    if len(file_entries) > max_files:
        body_lines.append(f'- ... ve {len(file_entries) - max_files} ek dosya değişikliği')

    range_str = first_e['id'] if len(unsynced_entries) == 1 else f"{first_e['id']}..{last_e['id']}"
    body_lines.extend([
        '',
        f'Sync-Mode: {sync_mode}',
        f'Sync-Version: {last_e.get("version") or current_version or "V1.0.0"}',
        f'Sync-Changelog-Count: {len(unsynced_entries)}',
        f'Sync-Changelog-Range: {range_str}',
        f"Sync-Last-Entry-Id: {last_e['id']}",
    ])

    return subject + '\n\n' + '\n'.join(body_lines) + '\n'


def build_commit_message(
    work_dir,
    staged_changes,
    included_map,
    is_initial=False,
    unsynced_entries=None,
    used_archives=None,
    sync_mode='project',
    current_version='',
    publish_note='',
    root_dir=None,
):
    """Değişiklik günlüğü kayıtlarından (veya kayıt yoksa dosya farkından) her zaman sürüm numaralı Türkçe commit mesajı üretir."""
    active_ver = _strip_control_chars(current_version) or detect_project_version(root_dir or work_dir or ROOT_DIR)
    if unsynced_entries:
        return _format_changelog_commit_message(
            unsynced_entries,
            staged_changes,
            used_archives or [],
            sync_mode=sync_mode,
            current_version=active_ver,
            publish_note=publish_note,
        )

    added = staged_changes.get('added', [])
    modified = staged_changes.get('modified', [])
    deleted = staged_changes.get('deleted', [])
    all_changed = sorted(set(added + modified + deleted))
    clean_note = _strip_control_chars(publish_note)[:120]

    def _strip_son_hal_prefix(p):
        return p[len('son-hal/'):] if p.startswith('son-hal/') else p

    html_pages = [
        p for p in included_map
        if p.endswith('.html') and (sync_mode == 'static-site' or p.startswith('son-hal/'))
    ]
    dossier_pages = [p for p in html_pages if _strip_son_hal_prefix(p) not in CORE_PAGE_LABELS]

    added_notes = [
        p for p in added
        if p.endswith('.html')
        and (sync_mode == 'static-site' or p.startswith('son-hal/'))
        and _strip_son_hal_prefix(p) not in CORE_PAGE_LABELS
    ]
    mod_notes = [
        p for p in modified
        if p.endswith('.html')
        and (sync_mode == 'static-site' or p.startswith('son-hal/'))
        and _strip_son_hal_prefix(p) not in CORE_PAGE_LABELS
    ]
    del_notes = [
        p for p in deleted
        if p.endswith('.html')
        and (sync_mode == 'static-site' or p.startswith('son-hal/'))
        and _strip_son_hal_prefix(p) not in CORE_PAGE_LABELS
    ]
    mod_core = [
        _strip_son_hal_prefix(p) for p in (added + modified)
        if _strip_son_hal_prefix(p) in CORE_PAGE_LABELS
        and (sync_mode == 'static-site' or p.startswith('son-hal/'))
    ]
    asset_changes = [p for p in all_changed if p.startswith(('assets/', 'son-hal/assets/', 'css/'))]

    if clean_note:
        change_desc = clean_note
    elif is_initial:
        if sync_mode == 'project':
            change_desc = f'İlk açık kaynak proje yayını ({len(included_map)} dosya)'
        else:
            change_desc = f'İlk açık kaynak statik yayın ({len(html_pages)} sayfa, {len(dossier_pages)} kent dosyası)'
    elif added_notes and not del_notes:
        if len(added_notes) == 1:
            h1 = ''
            fpath = os.path.join(work_dir, *added_notes[0].split('/'))
            if os.path.isfile(fpath):
                with open(fpath, 'r', encoding='utf-8', errors='replace') as f:
                    h1 = extract_h1_title(f.read(65536))
            label = h1 or _strip_son_hal_prefix(added_notes[0])
            change_desc = f'{label[:48]} eklendi'
        else:
            change_desc = f'{len(added_notes)} yeni politika/düşünce notu eklendi'
    elif mod_core == ['notlar.html'] and len(all_changed) <= 3:
        change_desc = 'Notlar dizini güncellendi'
    elif mod_core == ['index.html'] and len(all_changed) <= 3:
        change_desc = 'Ana sayfa kimlik ve portre içeriği güncellendi'
    elif len(mod_core) == 1 and not added_notes and not mod_notes and len(all_changed) <= 4:
        change_desc = f'{CORE_PAGE_LABELS[mod_core[0]]} güncellendi'
    elif mod_notes and not added_notes and len(all_changed) <= len(mod_notes) + 3:
        if len(mod_notes) == 1:
            h1 = ''
            fpath = os.path.join(work_dir, *mod_notes[0].split('/'))
            if os.path.isfile(fpath):
                with open(fpath, 'r', encoding='utf-8', errors='replace') as f:
                    h1 = extract_h1_title(f.read(65536))
            change_desc = f'{(h1 or _strip_son_hal_prefix(mod_notes[0]))[:48]} güncellendi'
        else:
            change_desc = f'{len(mod_notes)} düşünce/politika notu güncellendi'
    elif asset_changes and len(asset_changes) == len(all_changed):
        change_desc = f'Stil ve görsel varlıklar güncellendi ({len(asset_changes)} dosya)'
    elif del_notes:
        change_desc = f'{len(del_notes)} sayfa kaldırıldı, {len(modified)} dosya güncellendi'
    else:
        change_desc = f'Site ve proje güncellendi (+{len(added)} / ~{len(modified)} / -{len(deleted)} dosya)'

    subject = _trim_commit_subject(f'{active_ver} — {change_desc}')

    now_utc = datetime.now(timezone.utc).strftime('%Y-%m-%d %H:%M UTC')
    body_lines = [
        f'Otomatik senkronizasyon özeti ({now_utc})',
        f'Sürüm: {active_ver} | Senkronizasyon modu: {sync_mode} | Toplam dosya: {len(included_map)} | Statik sayfa: {len(html_pages)}',
        f'Değişiklik dağılımı: +{len(added)} eklendi, ~{len(modified)} güncellendi, -{len(deleted)} silindi',
        '',
    ]
    if clean_note:
        body_lines.insert(3, f'Yayın notu: {clean_note}')

    def format_entry(prefix, rel):
        core_key = _strip_son_hal_prefix(rel)
        if core_key in CORE_PAGE_LABELS and (sync_mode == 'static-site' or rel.startswith('son-hal/')):
            return f'- {prefix} {rel} ({CORE_PAGE_LABELS[core_key]})'
        if rel.endswith('.html') and prefix != '[silindi]' and (sync_mode == 'static-site' or rel.startswith('son-hal/')):
            fpath = os.path.join(work_dir, *rel.split('/'))
            if os.path.isfile(fpath):
                with open(fpath, 'r', encoding='utf-8', errors='replace') as f:
                    h1 = extract_h1_title(f.read(65536))
                if h1:
                    return f'- {prefix} {rel} ({h1})'
        return f'- {prefix} {rel}'

    entries = []
    for rel in sorted(added):
        entries.append(format_entry('[eklendi]', rel))
    for rel in sorted(modified):
        entries.append(format_entry('[güncellendi]', rel))
    for rel in sorted(deleted):
        entries.append(format_entry('[silindi]', rel))

    max_entries = 30
    body_lines.extend(entries[:max_entries])
    if len(entries) > max_entries:
        body_lines.append(f'- ... ve {len(entries) - max_entries} ek dosya değişikliği')

    body_lines.extend(['', f'Sync-Mode: {sync_mode}', f'Sync-Version: {active_ver}'])
    return subject + '\n\n' + '\n'.join(body_lines) + '\n'


def _acquire_lock(lock_file, timeout_sec):
    parent = os.path.dirname(os.path.abspath(lock_file))
    os.makedirs(parent, exist_ok=True)
    fd = os.open(lock_file, os.O_CREAT | os.O_RDWR, 0o600)
    deadline = time.monotonic() + timeout_sec
    while True:
        try:
            fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
            return fd
        except BlockingIOError:
            if time.monotonic() >= deadline:
                os.close(fd)
                return None
            time.sleep(0.15)


def _format_preserved_files_note(preserved_files):
    if not preserved_files:
        return ''
    sample = ', '.join(preserved_files[:3])
    extra = f' (+{len(preserved_files) - 3})' if len(preserved_files) > 3 else ''
    return f' [korunan yerel geliştirme dosyaları: {len(preserved_files)} dosya — {sample}{extra}]'


def _check_static_site_main_conflict(work_dir, cfg, env, git_exec_fn):
    """`static-site` modunun tam proje deposunun `main` dalını ezmesini fail-closed engeller."""
    if cfg.get('sync_mode') != 'static-site' or cfg.get('branch') != 'main' or cfg.get('allow_main_static_push'):
        return None
    if not _has_head_commit(work_dir, env):
        return None
    ls_proc = git_exec_fn(work_dir, ['ls-tree', '--name-only', 'HEAD'], env, check=False)
    if ls_proc.returncode != 0:
        return None
    top_names = {line.strip() for line in ls_proc.stdout.splitlines() if line.strip()}
    matched_markers = sorted(_PROJECT_REPO_MARKER_FILES & top_names)
    if not matched_markers:
        return None
    return (
        f"Tek-yazıcı dal koruması: Hedef 'main' dalı tam proje kaynaklarını ({', '.join(matched_markers)}) "
        "barındırıyor; sunucu 'static-site' izleyicisi yerel editörün 'main' dalıyla çakışmamak için durduruldu. "
        "Debian 13 /etc/static-sites/<alan>/github-sync.env dosyasında GITHUB_SYNC_BRANCH=static-site "
        "(veya ayrı bir statik yansı deposu) tanımlayın."
    )


def _wait_for_rsync_delay_updates(source_dir, timeout_sec=DEFAULT_RSYNC_SETTLE_TIMEOUT):
    """`static-site` modunda devam eden `rsync --delay-updates` aktarımının `.~tmp~` dizinleri temizlenene kadar bekler."""
    if not source_dir or not os.path.isdir(source_dir):
        return True
    candidates = (
        os.path.join(source_dir, '.~tmp~'),
        os.path.join(source_dir, 'assets', '.~tmp~'),
    )
    deadline = time.monotonic() + max(0.0, float(timeout_sec or 0))
    while True:
        if not any(os.path.exists(p) for p in candidates):
            return True
        if time.monotonic() >= deadline:
            return False
        time.sleep(0.25)


def _compute_isolated_worktree_dry_run_changes(
    work_dir,
    included_map,
    local_env,
    git_exec_fn,
    cfg,
    runtime_secrets=(),
    verified_oids=None,
):
    """`isolated_worktree` modunda `dry_run=True` iken `work_dir` dizinine SIFIR YAZMA ile dosya farkı ve güvenlik taraması üretir."""
    use_cache = isinstance(verified_oids, set)
    findings = []
    source_oids = {}
    for rel, abs_path in sorted(included_map.items()):
        try:
            with open(abs_path, 'rb') as f:
                raw_bytes = f.read()
        except OSError:
            findings.append({'path': rel, 'line': 0, 'rule': 'RULE_FILE_READ_ERROR'})
            continue
        blob_oid = compute_git_blob_oid(raw_bytes)
        source_oids[rel] = blob_oid
        if use_cache and (blob_oid, rel) in verified_oids:
            continue
        hits = inspect_file_bytes(
            rel,
            raw_bytes,
            sync_mode=cfg['sync_mode'],
            runtime_secrets=runtime_secrets,
        )
        if hits:
            findings.extend(hits)
        elif use_cache:
            verified_oids.add((blob_oid, rel))

    changes = {'added': [], 'modified': [], 'deleted': []}
    has_work_git = bool(work_dir and os.path.isdir(os.path.join(work_dir, '.git')))
    head_oids = {}
    if has_work_git and _has_head_commit(work_dir, local_env):
        ls_proc = git_exec_fn(work_dir, ['ls-tree', '-r', '-z', 'HEAD'], local_env, check=False)
        if ls_proc.returncode == 0 and ls_proc.stdout:
            for rec in ls_proc.stdout.split('\x00'):
                if not rec or '\t' not in rec:
                    continue
                meta, rel = rec.split('\t', 1)
                parts = meta.split()
                if len(parts) >= 3 and parts[1] == 'blob':
                    head_oids[rel.replace('\\', '/').lstrip('./')] = parts[2]

    if not head_oids:
        changes['added'] = sorted(source_oids.keys())
        return changes, findings

    preserved_meta = {'.gitignore', 'LICENSE', 'README.md'}
    for rel, oid in sorted(source_oids.items()):
        if rel not in head_oids:
            changes['added'].append(rel)
        elif head_oids[rel] != oid:
            changes['modified'].append(rel)
    for rel in sorted(head_oids.keys()):
        if rel not in source_oids and rel not in preserved_meta:
            changes['deleted'].append(rel)
    return changes, findings


def preflight_github_sync(
    root_dir=ROOT_DIR,
    env_file=None,
    overrides=None,
    sync_scope=None,
    include_version_anchors=True,
    dry_run=False,
):
    """Canlı sunucu dağıtımı ve Cloudflare önbellek temizliğinden ÖNCE çalışan %100 salt-okunur GitHub ön kontrolü.

    [TESPİT EDİLEN SÜRÜM: V9.12.0] -> [DÜZELTİLEN SÜRÜM: V9.13.0]
    [HATA NEDENİ] Yayın hattı canlı sunucuya aktarım yapıp Cloudflare önbelleğini temizledikten sonra GitHub dal/çakışma/yetki/uzak-URL hatalarını fark ediyordu.
    [ÇÖZÜM VE ÖNLEM] Disk, `.git/config`, `HEAD` ve çalışma ağacına sıfır yazma yapan salt-okunur `preflight_github_sync` eklendi; ön kontrol başarısızsa canlı sunucu ve Cloudflare'e dokunulmaz.
    """
    eff_overrides = dict(overrides) if isinstance(overrides, dict) else {}
    cfg = load_github_sync_config(root_dir=root_dir, env_file=env_file, overrides=eff_overrides)
    ts = _now_iso_utc()
    is_root_repo = bool(cfg.get('use_root_repo'))
    repo_strategy = cfg.get('repo_strategy') or ('root_git' if is_root_repo else 'isolated_worktree')
    raw_scope = _strip_control_chars(sync_scope or eff_overrides.get('sync_scope') or '').lower()
    if raw_scope in ('publish', 'all'):
        effective_scope = raw_scope
    else:
        effective_scope = 'publish' if (is_root_repo and cfg['sync_mode'] == 'project') else 'all'

    if cfg.get('security_error'):
        return {
            'ok': False,
            'status': 'secret_blocked',
            'errorCode': 'config_security_blocked',
            'configured': False,
            'branch': cfg['branch'],
            'timestamp': ts,
            'message': f"Güvenlik kapısı yapılandırmayı reddetti: {cfg['security_error']}",
        }
    if not cfg['enabled'] or not cfg['configured']:
        return {
            'ok': True,
            'status': 'skipped',
            'configured': cfg['configured'],
            'branch': cfg['branch'],
            'timestamp': ts,
            'message': cfg['config_error'] or 'GitHub otomatik senkronizasyonu devre dışı veya yapılandırılmadı.',
        }

    remote_res = resolve_effective_remote_target(cfg, dry_run=True)
    if not remote_res.get('ok'):
        return {
            'ok': False,
            'status': remote_res.get('status', 'conflict'),
            'errorCode': remote_res.get('errorCode', 'remote_url_mismatch'),
            'configured': True,
            'syncMode': cfg['sync_mode'],
            'repoStrategy': repo_strategy,
            'syncScope': effective_scope,
            'branch': cfg['branch'],
            'timestamp': ts,
            'message': remote_res.get('message', 'Uzak depo URL uyuşmazlığı tespit edildi.'),
        }

    remote_target = remote_res['remoteTarget']
    eff_remote_url = remote_res['effectiveUrl']
    local_env = _build_git_local_env(cfg)
    network_env = _build_git_network_env(cfg, target_url=eff_remote_url)
    runtime_secrets = tuple(cfg.get('_runtime_secrets') or ())
    secret_vals = runtime_secrets or ((cfg.get('_auth_token', ''),) if cfg.get('_auth_token') else ())

    def _git_exec(wdir, gargs, genv, check=True, secret_values=(), timeout=None):
        subcmd = _detect_git_subcommand(gargs)
        chosen_env = network_env if subcmd in _NETWORK_GIT_SUBCOMMANDS else (genv or local_env)
        eff_t = _resolve_git_timeout(
            gargs,
            timeout=timeout,
            local_timeout=cfg.get('git_local_timeout', DEFAULT_GIT_LOCAL_TIMEOUT),
            commit_timeout=cfg.get('git_commit_timeout', DEFAULT_GIT_COMMIT_TIMEOUT),
            network_timeout=cfg.get('git_network_timeout', DEFAULT_GIT_NETWORK_TIMEOUT),
        )
        return _run_git(wdir, gargs, chosen_env, check=check, secret_values=secret_values, timeout=eff_t)

    if is_root_repo and effective_scope == 'publish' and include_version_anchors:
        dirty_anchor_files = detect_dirty_non_version_anchor_changes(cfg['work_dir'], env=local_env)
        if dirty_anchor_files:
            return {
                'ok': False,
                'status': 'conflict',
                'errorCode': 'dirty_source_publish_blocked',
                'dirtySourceFiles': dirty_anchor_files,
                'configured': True,
                'syncMode': cfg['sync_mode'],
                'repoStrategy': repo_strategy,
                'syncScope': effective_scope,
                'branch': cfg['branch'],
                'timestamp': ts,
                'message': (
                    f"Yarım sürüm commit'i ve erken etiket engellendi: {', '.join(dirty_anchor_files)} "
                    "dosyalarında sürüm satırı dışında commit edilmemiş geliştirme değişikliği var. "
                    "Editörün \"Çıktı & Yayın\" sekmesinde Senkronizasyon Kapsamını \"Tam Kapsam (syncScope: 'all')\" "
                    "olarak seçip yeniden yayınlayın ya da yalnızca site içeriği için 'Yalnızca İçerik Yayını' kipini kullanın."
                ),
            }

    try:
        rec = inspect_remote_branch_readonly(
            cfg['work_dir'],
            cfg['branch'],
            local_env,
            network_env,
            _git_exec,
            secret_values=secret_vals,
            is_root_repo=is_root_repo,
            remote_target=remote_target,
        )
    except (GitTimeoutError, subprocess.TimeoutExpired) as exc:
        return {
            'ok': False,
            'status': 'error',
            'errorCode': 'timeout',
            'configured': True,
            'branch': cfg['branch'],
            'timestamp': ts,
            'message': sanitize_git_output(str(exc), secret_values=secret_vals) or 'GitHub ön kontrolü zaman aşımına uğradı.',
        }

    if not rec.get('ok'):
        if dry_run and is_root_repo and rec.get('errorCode') == 'network_error':
            return {
                'ok': True,
                'status': 'ok',
                'offlineCached': True,
                'configured': True,
                'branch': cfg['branch'],
                'timestamp': ts,
                'message': 'GitHub ön kontrolü çevrimdışı deneme modunda yerel origin önbelleğiyle geçti.',
            }
        return {
            'ok': False,
            'status': rec.get('status') or 'error',
            'errorCode': rec.get('errorCode') or 'preflight_failed',
            'configured': True,
            'syncMode': cfg['sync_mode'],
            'repoStrategy': repo_strategy,
            'syncScope': effective_scope,
            'branch': cfg['branch'],
            'timestamp': ts,
            'message': rec.get('message') or 'GitHub yayın ön kontrolü başarısız oldu.',
        }

    branch_conflict_msg = _check_static_site_main_conflict(cfg['work_dir'], cfg, local_env, _git_exec)
    if branch_conflict_msg:
        return {
            'ok': False,
            'status': 'conflict',
            'errorCode': 'mode_branch_conflict',
            'configured': True,
            'syncMode': cfg['sync_mode'],
            'repoStrategy': repo_strategy,
            'syncScope': effective_scope,
            'branch': cfg['branch'],
            'timestamp': ts,
            'message': branch_conflict_msg,
        }

    return {
        'ok': True,
        'status': 'ok',
        'configured': True,
        'syncMode': cfg['sync_mode'],
        'repoStrategy': repo_strategy,
        'syncScope': effective_scope,
        'branch': cfg['branch'],
        'remoteTarget': remote_target,
        'remoteAction': rec.get('action', ''),
        'aheadCount': int(rec.get('aheadCount') or 0),
        'timestamp': ts,
        'message': f"GitHub yayın ön kontrolü geçti ({cfg['branch']} dalı ve yetki doğrulandı).",
    }


def sync_to_github(
    root_dir=ROOT_DIR,
    env_file=None,
    dry_run=False,
    overrides=None,
    publish_note='',
    no_tag=False,
    sync_scope=None,
    skip_public_config_sync=False,
    before_commit_hook=None,
    lock_held=False,
    verified_oids=None,
    include_version_anchors=True,
):
    """Kapsam Toplama -> 100 KB Rotasyon -> Seçici Yorum Okuma -> Güvenlik Kapısı -> İzole Geçici-İndeksli Commit, Push ve Semantik Etiketleme hattını yürütür.

    [TESPİT EDİLEN SÜRÜM: V9.11.0] -> [DÜZELTİLEN SÜRÜM: V9.12.0]
    [HATA NEDENİ] `publish_pipeline.py` Stage 4'te önce `dry_run=True`, hemen ardından `dry_run=False` çağırarak iki kez `git fetch`, iki kez geçici indeks ve iki kez tarama yapıyor; `commit_proc` ve `_run_git` zaman aşımı içermiyor ve `static-site` modu `main` proje dalını ezebiliyordu.
    [ÇÖZÜM VE ÖNLEM] Tek-geçişli `before_commit_hook` + `skip_public_config_sync`, yapılandırılabilir Git alt süreç zaman aşımları (`TimeoutExpired` -> temiz maskeli JSON + kesin kilit serbest bırakma) ve `static-site` vs `project` `main` dal çakışma koruması eklendi.
    [TESPİT EDİLEN SÜRÜM: V9.12.0] -> [DÜZELTİLEN SÜRÜM: V9.13.0]
    [HATA NEDENİ] `root_git` modunda `remoteUrl`↔`origin` uyumsuzluğu, `dry_run=True` sırasında `.git/config`/`.githooks/`/`fetch`/`merge` mutasyonları, `isolated_worktree` yarım push sonrası `noop`, `PUBLISH_SCOPE_EXACT` kirli kaynak commit'i, yerel komutlara `GITHUB_SYNC_AUTH_TOKEN` sızması ve `tagOk=False` durumunun `synced` olarak yutulması tespit edildi.
    [ÇÖZÜM VE ÖNLEM] `resolve_effective_remote_target`, %100 salt-okunur `dry_run` + `inspect_remote_branch_readonly`, `local_env`/`network_env` ayrımı, `detect_dirty_non_version_anchor_changes`, her iki stratejide `ahead_count > 0` kurtarması, uzak-fark checkpoint birleştirmesi, `partial` etiket hata durumu ve `lock_held`/`verified_oids` paylaşımı uygulandı.
    """
    eff_overrides = dict(overrides) if isinstance(overrides, dict) else {}
    if no_tag:
        eff_overrides['no_tag'] = True
    cfg = load_github_sync_config(root_dir=root_dir, env_file=env_file, overrides=eff_overrides)
    ts = _now_iso_utc()
    is_root_repo = bool(cfg.get('use_root_repo'))
    repo_strategy = cfg.get('repo_strategy') or ('root_git' if is_root_repo else 'isolated_worktree')
    raw_scope = _strip_control_chars(sync_scope or eff_overrides.get('sync_scope') or '').lower()
    if raw_scope in ('publish', 'all'):
        effective_scope = raw_scope
    else:
        effective_scope = 'publish' if (is_root_repo and cfg['sync_mode'] == 'project') else 'all'

    if cfg.get('security_error'):
        _append_safe_log(cfg['log_file'], 'config_security_blocked', {'reason': cfg['security_error']})
        return {
            'ok': False,
            'status': 'secret_blocked',
            'configured': False,
            'syncMode': cfg['sync_mode'],
            'repoStrategy': repo_strategy,
            'branch': cfg['branch'],
            'timestamp': ts,
            'commitHash': '',
            'commitSubject': '',
            'excludedCount': 0,
            'message': f"Güvenlik kapısı yapılandırmayı reddetti: {cfg['security_error']}",
        }

    if not cfg['enabled']:
        return {
            'ok': False,
            'status': 'skipped',
            'configured': cfg['configured'],
            'syncMode': cfg['sync_mode'],
            'repoStrategy': repo_strategy,
            'branch': cfg['branch'],
            'timestamp': ts,
            'commitHash': '',
            'commitSubject': '',
            'excludedCount': 0,
            'message': 'GitHub otomatik senkronizasyonu devre dışı (GITHUB_SYNC_ENABLED=true ile etkinleştirilir).',
        }

    if not cfg['configured']:
        return {
            'ok': False,
            'status': 'skipped',
            'configured': False,
            'syncMode': cfg['sync_mode'],
            'repoStrategy': repo_strategy,
            'branch': cfg['branch'],
            'timestamp': ts,
            'commitHash': '',
            'commitSubject': '',
            'excludedCount': 0,
            'message': f"GitHub senkronizasyonu atlandı: {cfg['config_error']}",
        }

    remote_res = resolve_effective_remote_target(cfg, dry_run=dry_run)
    if not remote_res.get('ok'):
        _append_safe_log(cfg['log_file'], 'remote_url_mismatch', {'branch': cfg['branch']})
        return {
            'ok': False,
            'status': remote_res.get('status', 'conflict'),
            'errorCode': remote_res.get('errorCode', 'remote_url_mismatch'),
            'configured': True,
            'syncMode': cfg['sync_mode'],
            'repoStrategy': repo_strategy,
            'syncScope': effective_scope,
            'branch': cfg['branch'],
            'timestamp': ts,
            'commitHash': '',
            'commitSubject': '',
            'excludedCount': 0,
            'message': remote_res.get('message', 'Uzak depo URL uyuşmazlığı tespit edildi.'),
        }

    remote_target = remote_res['remoteTarget']
    eff_remote_url = remote_res['effectiveUrl']

    lock_fd = None
    if not dry_run and not lock_held:
        lock_fd = _acquire_lock(cfg['lock_file'], cfg['lock_timeout'])
        if lock_fd is None:
            _append_safe_log(cfg['log_file'], 'lock_timeout', {'branch': cfg['branch']})
            return {
                'ok': False,
                'status': 'lock_timeout',
                'configured': True,
                'syncMode': cfg['sync_mode'],
                'repoStrategy': repo_strategy,
                'branch': cfg['branch'],
                'timestamp': ts,
                'commitHash': '',
                'commitSubject': '',
                'excludedCount': 0,
                'message': 'Eşzamanlı başka bir GitHub senkronizasyonu tamamlanamadığı için kilit zaman aşımına uğradı.',
            }

    local_env = _build_git_local_env(cfg)
    network_env = _build_git_network_env(cfg, target_url=eff_remote_url)
    runtime_secrets = tuple(cfg.get('_runtime_secrets') or ())
    secret_vals = runtime_secrets or ((cfg.get('_auth_token', ''),) if cfg.get('_auth_token') else ())
    tmp_index_dir = None

    def _git_exec(wdir, gargs, genv, check=True, secret_values=(), timeout=None):
        subcmd = _detect_git_subcommand(gargs)
        if subcmd in _NETWORK_GIT_SUBCOMMANDS:
            chosen_env = network_env
        else:
            chosen_env = genv if genv is not None else local_env
        eff_t = _resolve_git_timeout(
            gargs,
            timeout=timeout,
            local_timeout=cfg.get('git_local_timeout', DEFAULT_GIT_LOCAL_TIMEOUT),
            commit_timeout=cfg.get('git_commit_timeout', DEFAULT_GIT_COMMIT_TIMEOUT),
            network_timeout=cfg.get('git_network_timeout', DEFAULT_GIT_NETWORK_TIMEOUT),
        )
        return _run_git(wdir, gargs, chosen_env, check=check, secret_values=secret_values, timeout=eff_t)

    try:
        # Proje modunda yerel hassas olmayan ayarları deterministik biçimde arındırıp tracked dosyaya eşitle
        if not skip_public_config_sync and cfg['sync_mode'] == 'project' and cfg.get('sync_public_config_on_publish', True):
            pub_sync = sync_public_config_from_local(root_dir=cfg['source_dir'], dry_run=dry_run)
            if not pub_sync.get('ok'):
                is_sec = pub_sync.get('status') == 'secret_blocked'
                _append_safe_log(cfg['log_file'], 'config_sync_blocked' if is_sec else 'config_sync_error', {
                    'direction': pub_sync.get('direction', ''),
                })
                return {
                    'ok': False,
                    'status': 'secret_blocked' if is_sec else 'error',
                    'configured': True,
                    'syncMode': cfg['sync_mode'],
                    'repoStrategy': repo_strategy,
                    'branch': cfg['branch'],
                    'timestamp': ts,
                    'commitHash': '',
                    'commitSubject': '',
                    'excludedCount': 0,
                    'findingsCount': len(pub_sync.get('findings') or []),
                    'message': pub_sync.get('message') or 'Yapılandırma güvenlik kapısı gönderimi durdurdu (***).',
                }

        # Debian 13 static-site modunda aktif rsync --delay-updates (. ~tmp~) aktarımının bitmesini bekle
        if not dry_run and cfg['sync_mode'] == 'static-site':
            if not _wait_for_rsync_delay_updates(cfg['source_dir']):
                _append_safe_log(cfg['log_file'], 'rsync_in_progress_timeout', {'sourceDir': os.path.basename(cfg['source_dir'])})
                return {
                    'ok': False,
                    'status': 'lock_timeout',
                    'errorCode': 'rsync_in_progress',
                    'configured': True,
                    'syncMode': cfg['sync_mode'],
                    'repoStrategy': repo_strategy,
                    'syncScope': effective_scope,
                    'branch': cfg['branch'],
                    'timestamp': ts,
                    'commitHash': '',
                    'commitSubject': '',
                    'excludedCount': 0,
                    'message': 'Devam eden rsync --delay-updates (. ~tmp~) aktarımı tamamlanamadığı için yarım çıktı commit edilmedi.',
                }

        # Elle düzenleme sonucu aktif dosya 100 KB sınırını aşmışsa senkronizasyon öncesi atomik rotasyon yap
        rotated_on_sync = False
        if not dry_run and os.path.isfile(cfg['changelog_file']):
            rot_res = rotate_if_needed(
                cfg['changelog_file'],
                cfg['archive_dir'],
                max_bytes=cfg['max_changelog_bytes'],
                root_dir=cfg['source_dir'] if cfg['sync_mode'] == 'project' else root_dir,
            )
            rotated_on_sync = bool(rot_res.get('rotated'))

        exclude_reals = [
            cfg['lock_file'],
            cfg['checkpoint_file'],
            cfg['log_file'],
        ]
        if not is_root_repo:
            exclude_reals.insert(0, cfg['work_dir'])
        included_map, excluded_sensitive, excluded_runtime = collect_sync_source_files(
            cfg['source_dir'],
            sync_mode=cfg['sync_mode'],
            exclude_realpaths=exclude_reals,
        )
        total_excluded = len(excluded_sensitive) + len(excluded_runtime)

        # PUBLISH_SCOPE_EXACT kirli kaynak koruması: 5 SSoT aktif kaynak dosyasında sürüm satırı dışında
        # commit edilmemiş geliştirme farkı varken yarım sürüm commit'ini ve erken vX.Y.Z etiketini engelle
        if is_root_repo and effective_scope == 'publish' and include_version_anchors:
            dirty_anchor_files = detect_dirty_non_version_anchor_changes(cfg['work_dir'], env=local_env)
            if dirty_anchor_files:
                _append_safe_log(cfg['log_file'], 'dirty_source_publish_blocked', {'files': dirty_anchor_files})
                return {
                    'ok': False,
                    'status': 'conflict',
                    'errorCode': 'dirty_source_publish_blocked',
                    'dirtySourceFiles': dirty_anchor_files,
                    'configured': True,
                    'syncMode': cfg['sync_mode'],
                    'repoStrategy': repo_strategy,
                    'syncScope': effective_scope,
                    'branch': cfg['branch'],
                    'timestamp': ts,
                    'commitHash': '',
                    'commitSubject': '',
                    'includedCount': len(included_map),
                    'excludedCount': total_excluded,
                    'excludedSensitiveCount': len(excluded_sensitive),
                    'message': (
                        f"Yarım sürüm commit'i ve erken etiket engellendi: {', '.join(dirty_anchor_files)} "
                        "dosyalarında sürüm satırı dışında commit edilmemiş geliştirme değişikliği var. "
                        "Editörün \"Çıktı & Yayın\" sekmesinde Senkronizasyon Kapsamını \"Tam Kapsam (syncScope: 'all')\" "
                        "olarak seçip yeniden yayınlayın ya da yalnızca site içeriği için 'Yalnızca İçerik Yayını' kipini kullanın."
                    ),
                }

        if dry_run:
            signing_info = (
                configure_ssh_signing(cfg['work_dir'], cfg=None, env=local_env, read_only=True, probe=False)
                if is_root_repo
                else {'active': False, 'status': 'isolated_worktree', 'keyName': '', 'probed': False, 'message': ''}
            )
            signing_active = bool(isinstance(signing_info, dict) and signing_info.get('active'))
            rec = inspect_remote_branch_readonly(
                cfg['work_dir'],
                cfg['branch'],
                local_env,
                network_env,
                _git_exec,
                secret_values=secret_vals,
                is_root_repo=is_root_repo,
                remote_target=remote_target,
            )
        else:
            signing_info = _ensure_git_repo_initialized(cfg, local_env)
            signing_active = bool(isinstance(signing_info, dict) and signing_info.get('active'))
            rec = reconcile_worktree_with_remote(
                cfg['work_dir'],
                cfg['branch'],
                local_env,
                _git_exec,
                secret_values=secret_vals,
                is_root_repo=is_root_repo,
                remote_target=remote_target,
            )

        offline_dry_run_note = ''
        is_offline_dry_run = False
        if not rec.get('ok'):
            rec_status = rec.get('status') or 'error'
            rec_code = rec.get('errorCode') or 'git_error'
            rec_msg = rec.get('message') or 'Uzak depo geçmişi eşitlenemedi.'
            # Kök .git dry-run modunda çevrimdışı ortamda yerel origin/<branch> önbelleğiyle güvenli doğrulamaya devam et
            if dry_run and is_root_repo and rec_code == 'network_error':
                cached_ref = _resolve_remote_tracking_ref(cfg['work_dir'], cfg['branch'], env=local_env, remote_target=remote_target)
                ahead_cached = 0
                if cached_ref and _has_head_commit(cfg['work_dir'], local_env):
                    cnt_p = _git_exec(cfg['work_dir'], ['rev-list', '--count', f'{cached_ref}..HEAD'], local_env, check=False)
                    if cnt_p.returncode == 0 and cnt_p.stdout.strip().isdigit():
                        ahead_cached = int(cnt_p.stdout.strip())
                rec = {'ok': True, 'remoteExists': bool(cached_ref), 'action': 'offline_cached', 'aheadCount': ahead_cached}
                offline_dry_run_note = ' (çevrimdışı yerel origin önbelleğiyle doğrulandı)'
                is_offline_dry_run = True
            else:
                if not dry_run:
                    _append_safe_log(cfg['log_file'], rec_code, {'stage': 'reconcile', 'branch': cfg['branch']})
                return {
                    'ok': False,
                    'status': rec_status,
                    'errorCode': rec_code,
                    'configured': True,
                    'syncMode': cfg['sync_mode'],
                    'repoStrategy': repo_strategy,
                    'syncScope': effective_scope,
                    'branch': cfg['branch'],
                    'timestamp': ts,
                    'commitHash': '',
                    'commitSubject': '',
                    'includedCount': len(included_map),
                    'excludedCount': total_excluded,
                    'excludedSensitiveCount': len(excluded_sensitive),
                    'message': rec_msg,
                }

        # Tek-yazıcı dal koruması: Debian 13 `static-site` izleyicisi tam proje `main` dalını asla ezemez
        branch_conflict_msg = _check_static_site_main_conflict(cfg['work_dir'], cfg, local_env, _git_exec)
        if branch_conflict_msg:
            if not dry_run:
                _append_safe_log(cfg['log_file'], 'mode_branch_conflict', {'branch': cfg['branch'], 'mode': cfg['sync_mode']})
            return {
                'ok': False,
                'status': 'conflict',
                'errorCode': 'mode_branch_conflict',
                'configured': True,
                'syncMode': cfg['sync_mode'],
                'repoStrategy': repo_strategy,
                'syncScope': effective_scope,
                'branch': cfg['branch'],
                'timestamp': ts,
                'commitHash': '',
                'commitSubject': '',
                'includedCount': len(included_map),
                'excludedCount': total_excluded,
                'excludedSensitiveCount': len(excluded_sensitive),
                'message': branch_conflict_msg,
            }

        # [TESPİT EDİLEN SÜRÜM: V9.12.0] -> [DÜZELTİLEN SÜRÜM: V9.13.0]
        # [HATA NEDENİ] `root_git` modunda `reconcile_worktree_with_remote` başka makineden/PR'dan gelen yeni dosyaları (ör. `Arşiv/Değişiklikler/*.md`) fast-forward ile çalışma ağacına çektiğinde, önceden toplanan `included_map` eski kaldığı için `_stage_root_repo_files` yeni gelen dosyaları `git rm --cached` ile silebiliyordu.
        # [ÇÖZÜM VE ÖNLEM] Fast-forward veya uzak dal checkout sonrası `included_map` taze disk durumundan yeniden toplanır.
        # [TESPİT EDİLEN SÜRÜM: V9.14.0] -> [DÜZELTİLEN SÜRÜM: V9.14.0]
        # [HATA NEDENİ] Fast-forward sonrası yeniden toplama çağrısında `exclude_realpaths=exclude_reals` eksik olduğu için `source_dir` içi hariç tutulan yollar (`log_file`, `lock_file`, `checkpoint_file`) geri dahil olabiliyordu.
        # [ÇÖZÜM VE ÖNLEM] Yeniden toplama çağrısına `exclude_realpaths=exclude_reals` eklendi.
        if is_root_repo and not dry_run and rec.get('action') in ('fast_forwarded', 'checked_out_remote'):
            included_map, excluded_sensitive, excluded_other = collect_sync_source_files(
                cfg['source_dir'],
                sync_mode=cfg['sync_mode'],
                exclude_realpaths=exclude_reals,
            )
            total_excluded = len(excluded_sensitive) + len(excluded_other)

        ahead_count = int(rec.get('aheadCount') or 0)
        checkpoint, cp_source = resolve_effective_checkpoint(cfg, env=local_env, remote_target=remote_target)
        remote_entry_ids = set(checkpoint.get('remoteEntryIds') or ())
        collected_changelog = collect_unsynced_entries(
            cfg['changelog_file'],
            cfg['archive_dir'],
            checkpoint,
            root_dir=cfg['source_dir'] if cfg['sync_mode'] == 'project' else root_dir,
        )
        unsynced_entries = [e for e in collected_changelog['entries'] if e['id'] not in remote_entry_ids]
        used_archives = collected_changelog['usedArchives']
        skipped_archives = collected_changelog['skippedArchives']

        has_work_git = bool(os.path.isdir(os.path.join(cfg['work_dir'], '.git')))
        has_head = _has_head_commit(cfg['work_dir'], local_env) if has_work_git else False
        preserved_local_files = (
            _detect_non_publish_dirty_files(cfg['work_dir'], local_env, include_version_anchors=include_version_anchors)
            if (is_root_repo and effective_scope == 'publish' and has_head)
            else []
        )
        preserved_note = _format_preserved_files_note(preserved_local_files)

        stage_env = local_env
        dry_isolated_findings = None
        if is_root_repo:
            # Kök .git modunda HEM dry-run HEM gerçek yayın geçici GIT_INDEX_FILE (HEAD tabanlı, token'sız) ile yürür;
            # geliştiricinin gerçek .git/index sahnelemesi ve yayın-dışı kirli dosyaları asla bozulmaz.
            tmp_index_dir = tempfile.mkdtemp(prefix='sby-sync-idx-')
            tmp_index_file = os.path.join(tmp_index_dir, 'index')
            stage_env = dict(local_env)
            stage_env['GIT_INDEX_FILE'] = tmp_index_file
            if has_head:
                _git_exec(cfg['work_dir'], ['read-tree', 'HEAD'], stage_env, check=True)
            _stage_root_repo_files(
                cfg['work_dir'],
                included_map,
                stage_env,
                sync_scope=effective_scope,
                has_head=has_head,
                include_version_anchors=include_version_anchors,
            )
            staged_changes = _collect_staged_changes(cfg['work_dir'], stage_env)
        elif dry_run:
            # İzole çalışma ağacında dry-run: work_dir dizinine SIFIR YAZMA
            staged_changes, dry_isolated_findings = _compute_isolated_worktree_dry_run_changes(
                cfg['work_dir'],
                included_map,
                local_env,
                _git_exec,
                cfg,
                runtime_secrets=runtime_secrets,
                verified_oids=verified_oids,
            )
        else:
            _sync_files_to_worktree(included_map, cfg)
            _git_exec(cfg['work_dir'], ['add', '-A'], stage_env)
            staged_changes = _collect_staged_changes(cfg['work_dir'], stage_env)

        total_changes = (
            len(staged_changes['added'])
            + len(staged_changes['modified'])
            + len(staged_changes['deleted'])
        )
        # Hem root_git hem isolated_worktree stratejilerinde commit-sonrası yarım kalmış push'ları kurtar
        has_unpushed_commits = bool(ahead_count > 0)

        # Dal zaten güncel olsa dahi erişilebilir ve uzakta eksik açıklamalı semantik etiket varsa yakala
        missing_tags_only = []
        if total_changes == 0 and not has_unpushed_commits and cfg.get('auto_tag') and has_head and not is_offline_dry_run:
            rem_tags_check = _fetch_remote_semver_tags(cfg['work_dir'], remote_target, network_env, secret_values=secret_vals)
            if rem_tags_check is not None:
                reach_tags = _list_reachable_annotated_semver_tags(cfg['work_dir'], env=local_env, ref='HEAD')
                missing_tags_only = [t for t in reach_tags if t not in rem_tags_check]

        if total_changes == 0 and not has_unpushed_commits and not missing_tags_only:
            if not dry_run:
                _append_safe_log(cfg['log_file'], 'noop', {
                    'excludedCount': total_excluded,
                    'preservedLocalCount': len(preserved_local_files),
                })
            return {
                'ok': True,
                'status': 'noop',
                'configured': True,
                'syncMode': cfg['sync_mode'],
                'repoStrategy': repo_strategy,
                'syncScope': effective_scope,
                'checkpointSource': cp_source,
                'branch': cfg['branch'],
                'timestamp': ts,
                'commitHash': '',
                'commitSubject': '',
                'tagName': '',
                'tagStatus': 'skipped',
                'pushedTags': [],
                'unpushedCommitsCount': 0,
                'includedCount': len(included_map),
                'excludedCount': total_excluded,
                'excludedSensitiveCount': len(excluded_sensitive),
                'preservedLocalCount': len(preserved_local_files),
                'preservedLocalFiles': preserved_local_files[:20],
                'sshSigning': signing_info,
                'changelogEntriesCount': 0,
                'changelogIds': [],
                'usedArchives': [],
                'skippedArchives': skipped_archives,
                'message': f'GitHub deposu zaten güncel; yeni değişiklik bulunmuyor{offline_dry_run_note}{preserved_note}.',
            }

        # Tek-geçişli yayın optimizasyonu: publish_pipeline otomatik yama sürümü + günlük kaydı gerektiriyorsa
        # ikinci git fetch/indeks kurulumu olmadan aynı geçici indeks üzerine artımlı ekler
        if not dry_run and callable(before_commit_hook) and total_changes > 0:
            hook_res = before_commit_hook({
                'cfg': cfg,
                'stagedChanges': staged_changes,
                'unsyncedEntries': unsynced_entries,
                'totalChanges': total_changes,
                'publishNote': publish_note,
            })
            if isinstance(hook_res, dict):
                if hook_res.get('ok') is False:
                    if not is_root_repo:
                        _reset_worktree_safely(cfg['work_dir'], local_env, is_root_repo=False)
                    return {
                        'ok': False,
                        'status': hook_res.get('status') or 'error',
                        'errorCode': hook_res.get('errorCode') or 'pre_commit_hook_error',
                        'configured': True,
                        'syncMode': cfg['sync_mode'],
                        'repoStrategy': repo_strategy,
                        'syncScope': effective_scope,
                        'branch': cfg['branch'],
                        'timestamp': ts,
                        'commitHash': '',
                        'commitSubject': '',
                        'includedCount': len(included_map),
                        'excludedCount': total_excluded,
                        'excludedSensitiveCount': len(excluded_sensitive),
                        'preservedLocalCount': len(preserved_local_files),
                        'preservedLocalFiles': preserved_local_files[:20],
                        'sshSigning': signing_info,
                        'message': hook_res.get('message') or 'Sürüm veya değişiklik günlüğü hazırlığı tamamlanamadı.',
                    }
                updated_rel_paths = [
                    p.replace('\\', '/').lstrip('./')
                    for p in (hook_res.get('updatedPaths') or [])
                    if isinstance(p, str) and p.strip()
                ]
                if updated_rel_paths:
                    if is_root_repo:
                        existing_to_add = []
                        for rel_p in updated_rel_paths:
                            abs_p = os.path.join(cfg['work_dir'], *rel_p.split('/'))
                            if os.path.isfile(abs_p) and not os.path.islink(abs_p):
                                included_map[rel_p] = os.path.realpath(abs_p)
                                existing_to_add.append(rel_p)
                        if existing_to_add:
                            _git_exec(cfg['work_dir'], ['add', '--'] + existing_to_add, stage_env, check=True)
                    else:
                        for rel_p in updated_rel_paths:
                            src_p = os.path.join(cfg['source_dir'], *rel_p.split('/'))
                            if os.path.isfile(src_p) and not os.path.islink(src_p):
                                included_map[rel_p] = os.path.realpath(src_p)
                                dst_p = os.path.join(cfg['work_dir'], *rel_p.split('/'))
                                os.makedirs(os.path.dirname(dst_p), exist_ok=True)
                                shutil.copyfile(src_p, dst_p)
                        _git_exec(cfg['work_dir'], ['add', '-A'], stage_env, check=True)

                    staged_changes = _collect_staged_changes(cfg['work_dir'], stage_env)
                    total_changes = (
                        len(staged_changes['added'])
                        + len(staged_changes['modified'])
                        + len(staged_changes['deleted'])
                    )
                    collected_changelog = collect_unsynced_entries(
                        cfg['changelog_file'],
                        cfg['archive_dir'],
                        checkpoint,
                        root_dir=cfg['source_dir'] if cfg['sync_mode'] == 'project' else root_dir,
                    )
                    unsynced_entries = [e for e in collected_changelog['entries'] if e['id'] not in remote_entry_ids]
                    used_archives = collected_changelog['usedArchives']
                    skipped_archives = collected_changelog['skippedArchives']

        # Katman 2 & 3: Hassas Dosya/İçerik + Çalışma Zamanı Sır Parmak İzi Tarayıcısı ve son-hal/ Zero-JS Kapısı
        if dry_isolated_findings is not None:
            findings = dry_isolated_findings
        else:
            findings = scan_staged_repo(
                cfg['work_dir'],
                sync_mode=cfg['sync_mode'],
                env=stage_env,
                runtime_secrets=runtime_secrets,
                incremental=bool(is_root_repo and has_head),
                verified_oids=verified_oids,
            )
        if findings:
            if not dry_run and not is_root_repo:
                _reset_worktree_safely(cfg['work_dir'], local_env, is_root_repo=False)
            rules_summary = sorted({f['rule'] for f in findings})
            if not dry_run:
                _append_safe_log(cfg['log_file'], 'secret_blocked', {
                    'count': len(findings),
                    'rules': rules_summary,
                    'paths': sorted({f['path'] for f in findings})[:10],
                })
            return {
                'ok': False,
                'status': 'secret_blocked',
                'configured': True,
                'syncMode': cfg['sync_mode'],
                'repoStrategy': repo_strategy,
                'syncScope': effective_scope,
                'branch': cfg['branch'],
                'timestamp': ts,
                'commitHash': '',
                'commitSubject': '',
                'includedCount': len(included_map),
                'excludedCount': total_excluded,
                'excludedSensitiveCount': len(excluded_sensitive),
                'preservedLocalCount': len(preserved_local_files),
                'preservedLocalFiles': preserved_local_files[:20],
                'findingsCount': len(findings),
                'rules': rules_summary,
                'paths': sorted({f['path'] for f in findings})[:10],
                'message': f"Güvenlik kapısı commit/push işlemini durdurdu ({', '.join(rules_summary)} — değer gizlendi: ***). Hassas bilgi veya Zero-JS ihlali temizlenmeden gönderim yapılmaz.",
            }

        is_initial = not has_head
        project_version = detect_project_version(root_dir)
        planned_tag = format_semantic_tag_name(project_version) if cfg.get('auto_tag') else ''
        planned_tag_exists = bool(
            planned_tag
            and has_work_git
            and _git_exec(cfg['work_dir'], ['rev-parse', '--verify', '--quiet', f'refs/tags/{planned_tag}'], local_env, check=False).returncode == 0
        )

        if total_changes > 0:
            commit_msg = build_commit_message(
                cfg['work_dir'] if has_work_git else cfg['source_dir'],
                staged_changes,
                included_map,
                is_initial=is_initial,
                unsynced_entries=unsynced_entries,
                used_archives=used_archives,
                sync_mode=cfg['sync_mode'],
                current_version=project_version,
                publish_note=publish_note,
                root_dir=root_dir,
            )
            msg_findings = scan_commit_message(commit_msg, runtime_secrets=runtime_secrets)
            if msg_findings:
                if not dry_run and not is_root_repo:
                    _reset_worktree_safely(cfg['work_dir'], local_env, is_root_repo=False)
                rules_summary = sorted({f['rule'] for f in msg_findings})
                if not dry_run:
                    _append_safe_log(cfg['log_file'], 'commit_msg_blocked', {'rules': rules_summary})
                return {
                    'ok': False,
                    'status': 'secret_blocked',
                    'configured': True,
                    'syncMode': cfg['sync_mode'],
                    'repoStrategy': repo_strategy,
                    'syncScope': effective_scope,
                    'branch': cfg['branch'],
                    'timestamp': ts,
                    'commitHash': '',
                    'commitSubject': '',
                    'includedCount': len(included_map),
                    'excludedCount': total_excluded,
                    'excludedSensitiveCount': len(excluded_sensitive),
                    'preservedLocalCount': len(preserved_local_files),
                    'preservedLocalFiles': preserved_local_files[:20],
                    'findingsCount': len(msg_findings),
                    'rules': rules_summary,
                    'message': f"Commit mesajı güvenlik kapısı tarafından engellendi ({', '.join(rules_summary)}).",
                }
            subject_line = commit_msg.splitlines()[0]
        else:
            commit_msg = ''
            head_subj_proc = _git_exec(cfg['work_dir'], ['log', '-n', '1', '--format=%s', 'HEAD'], local_env, check=False)
            subject_line = _strip_control_chars(head_subj_proc.stdout) or f'{project_version} — {ahead_count} yerel commit gönderime hazır'

        changelog_ids = [e['id'] for e in unsynced_entries]

        if dry_run:
            if total_changes == 0 and has_unpushed_commits:
                dry_summary_note = (
                    f'Deneme modu tamamlandı; güvenlik kapısı temiz ({ahead_count} yerel commit gönderime hazır)'
                    f'{offline_dry_run_note}{preserved_note}.'
                )
            elif total_changes == 0 and missing_tags_only:
                dry_summary_note = (
                    f"Deneme modu tamamlandı; güvenlik kapısı temiz (eksik etiketler gönderime hazır: {', '.join(missing_tags_only)})"
                    f'{offline_dry_run_note}{preserved_note}.'
                )
            else:
                dry_summary_note = (
                    f'Deneme modu tamamlandı; güvenlik kapısı temiz{offline_dry_run_note}. '
                    f'Commit özeti: {subject_line}{preserved_note}'
                )
            return {
                'ok': True,
                'status': 'dry_run',
                'configured': True,
                'syncMode': cfg['sync_mode'],
                'repoStrategy': repo_strategy,
                'syncScope': effective_scope,
                'checkpointSource': cp_source,
                'branch': cfg['branch'],
                'timestamp': ts,
                'commitHash': '',
                'commitSubject': subject_line,
                'commitMessage': commit_msg,
                'tagName': planned_tag,
                'wouldCreateTag': bool(planned_tag and not planned_tag_exists),
                'missingTags': missing_tags_only,
                'unpushedCommitsCount': ahead_count,
                'includedCount': len(included_map),
                'excludedCount': total_excluded,
                'excludedSensitiveCount': len(excluded_sensitive),
                'excludedSensitive': excluded_sensitive,
                'preservedLocalCount': len(preserved_local_files),
                'preservedLocalFiles': preserved_local_files[:20],
                'sshSigning': signing_info,
                'changelogEntriesCount': len(unsynced_entries),
                'changelogIds': changelog_ids,
                'usedArchives': used_archives,
                'skippedArchives': skipped_archives,
                'changes': staged_changes,
                'message': dry_summary_note,
            }

        pre_commit_head = _get_head_hash(cfg['work_dir'], local_env)
        created_new_commit = False
        if total_changes > 0:
            commit_cmd = ['git', '-C', cfg['work_dir']]
            if not signing_active:
                commit_cmd.extend(['-c', 'commit.gpgsign=false'])
            commit_cmd.extend(['commit', '-F', '-'])
            commit_timeout = cfg.get('git_commit_timeout', DEFAULT_GIT_COMMIT_TIMEOUT)
            try:
                commit_proc = subprocess.run(
                    commit_cmd,
                    input=commit_msg,
                    env=stage_env,
                    capture_output=True,
                    text=True,
                    timeout=commit_timeout,
                    start_new_session=True,
                    check=False,
                )
            except subprocess.TimeoutExpired:
                if not is_root_repo:
                    _reset_worktree_safely(cfg['work_dir'], local_env, is_root_repo=False)
                _append_safe_log(cfg['log_file'], 'commit_timeout', {'timeoutSeconds': commit_timeout})
                return {
                    'ok': False,
                    'status': 'error',
                    'errorCode': 'timeout',
                    'configured': True,
                    'syncMode': cfg['sync_mode'],
                    'repoStrategy': repo_strategy,
                    'syncScope': effective_scope,
                    'branch': cfg['branch'],
                    'timestamp': ts,
                    'commitHash': '',
                    'commitSubject': '',
                    'includedCount': len(included_map),
                    'excludedCount': total_excluded,
                    'excludedSensitiveCount': len(excluded_sensitive),
                    'preservedLocalCount': len(preserved_local_files),
                    'preservedLocalFiles': preserved_local_files[:20],
                    'sshSigning': signing_info,
                    'message': (
                        f'Git commit işlemi zaman aşımına uğradı ({commit_timeout} sn). '
                        'SSH imzalama veya kanca sürecini kontrol edip yeniden deneyin; kilitler serbest bırakıldı.'
                    ),
                }
            if commit_proc.returncode != 0:
                err_msg = sanitize_git_output(commit_proc.stderr or commit_proc.stdout, secret_values=secret_vals)
                if not is_root_repo:
                    _reset_worktree_safely(cfg['work_dir'], local_env, is_root_repo=False)
                is_gate = ('secret_blocked' in err_msg) or ('RULE_' in err_msg) or ('GÜVENLİK KAPISI' in err_msg)
                return {
                    'ok': False,
                    'status': 'secret_blocked' if is_gate else 'error',
                    'configured': True,
                    'syncMode': cfg['sync_mode'],
                    'repoStrategy': repo_strategy,
                    'syncScope': effective_scope,
                    'branch': cfg['branch'],
                    'timestamp': ts,
                    'commitHash': '',
                    'commitSubject': '',
                    'includedCount': len(included_map),
                    'excludedCount': total_excluded,
                    'excludedSensitiveCount': len(excluded_sensitive),
                    'preservedLocalCount': len(preserved_local_files),
                    'preservedLocalFiles': preserved_local_files[:20],
                    'sshSigning': signing_info,
                    'message': f'Git commit başarısız: {err_msg}',
                }
            created_new_commit = True

        rev_proc = _git_exec(cfg['work_dir'], ['rev-parse', '--short', 'HEAD'], local_env)
        commit_hash = rev_proc.stdout.strip()

        commit_pushed = False
        if created_new_commit or has_unpushed_commits:
            try:
                push_proc = _git_exec(
                    cfg['work_dir'],
                    ['push', remote_target, f"HEAD:refs/heads/{cfg['branch']}"],
                    network_env,
                    check=False,
                    secret_values=secret_vals,
                )
            except (GitTimeoutError, subprocess.TimeoutExpired) as exc:
                if created_new_commit:
                    _rollback_unpushed_commit(cfg['work_dir'], pre_commit_head, local_env, is_root_repo=is_root_repo)
                safe_to_msg = sanitize_git_output(str(exc), secret_values=secret_vals)
                _append_safe_log(cfg['log_file'], 'push_timeout', {'rolledBackCommit': commit_hash if created_new_commit else ''})
                return {
                    'ok': False,
                    'status': 'error',
                    'errorCode': 'timeout',
                    'configured': True,
                    'syncMode': cfg['sync_mode'],
                    'repoStrategy': repo_strategy,
                    'syncScope': effective_scope,
                    'branch': cfg['branch'],
                    'timestamp': ts,
                    'commitHash': '',
                    'commitSubject': subject_line,
                    'includedCount': len(included_map),
                    'excludedCount': total_excluded,
                    'excludedSensitiveCount': len(excluded_sensitive),
                    'preservedLocalCount': len(preserved_local_files),
                    'preservedLocalFiles': preserved_local_files[:20],
                    'sshSigning': signing_info,
                    'changelogEntriesCount': len(unsynced_entries),
                    'changelogIds': changelog_ids,
                    'message': safe_to_msg or 'GitHub push işlemi zaman aşımına uğradı; yerel commit geri alındı ve kilitler serbest bırakıldı.',
                }
            if push_proc.returncode != 0:
                raw_push_err = push_proc.stderr or push_proc.stdout
                is_push_gate = ('GÜVENLİK KAPISI' in raw_push_err) or ('RULE_' in raw_push_err)
                if is_push_gate:
                    err_status = 'secret_blocked'
                    err_code = 'secret_blocked'
                    friendly_msg = sanitize_git_output(raw_push_err, secret_values=secret_vals)
                else:
                    err_status, err_code, friendly_msg = classify_git_error(
                        raw_push_err,
                        secret_values=secret_vals,
                    )
                # Push başarısız olduğunda yalnızca bu adımda oluşturulan yerel commit'i `reset --soft` ile geri al;
                # geliştiricinin önceden sahnelediği .git/index korunur ve checkpoint GÜNCELLENMEZ.
                if created_new_commit:
                    _rollback_unpushed_commit(cfg['work_dir'], pre_commit_head, local_env, is_root_repo=is_root_repo)
                _append_safe_log(cfg['log_file'], err_code, {'rolledBackCommit': commit_hash if created_new_commit else ''})
                return {
                    'ok': False,
                    'status': err_status,
                    'errorCode': err_code,
                    'configured': True,
                    'syncMode': cfg['sync_mode'],
                    'repoStrategy': repo_strategy,
                    'syncScope': effective_scope,
                    'branch': cfg['branch'],
                    'timestamp': ts,
                    'commitHash': '',
                    'commitSubject': subject_line,
                    'includedCount': len(included_map),
                    'excludedCount': total_excluded,
                    'excludedSensitiveCount': len(excluded_sensitive),
                    'preservedLocalCount': len(preserved_local_files),
                    'preservedLocalFiles': preserved_local_files[:20],
                    'sshSigning': signing_info,
                    'changelogEntriesCount': len(unsynced_entries),
                    'changelogIds': changelog_ids,
                    'message': friendly_msg,
                }
            commit_pushed = True

        # Kök .git modunda push başarıyla tamamlandı: gerçek .git/index'te YALNIZCA yayınlanan yolları HEAD ile eşitle
        if is_root_repo and created_new_commit:
            _sync_published_paths_in_real_index(cfg['work_dir'], staged_changes, local_env)

        # Push başarıyla tamamlandı: güncel + erişilebilir eksik tüm açıklamalı semantik etiketleri gönder (--no-tag değilse)
        if cfg.get('auto_tag'):
            tag_res = _sync_and_push_semantic_tags(
                cfg['work_dir'],
                remote_target,
                project_version,
                subject_line,
                network_env,
                secret_values=secret_vals,
                runtime_secrets=runtime_secrets,
                signing_active=signing_active,
                create_current_if_missing=bool(created_new_commit or has_unpushed_commits),
                local_env=local_env,
            )
        else:
            tag_res = {
                'tagName': '',
                'tagStatus': 'disabled',
                'tagOk': True,
                'pushedTags': [],
                'tagMessage': 'Otomatik etiketleme devre dışı (--no-tag).',
            }

        # İşaretçiyi YALNIZCA commit push başarıyla tamamlandıktan sonra atomik güncelle
        if unsynced_entries:
            save_checkpoint(cfg['checkpoint_file'], unsynced_entries[-1], commit_hash=commit_hash)
        elif checkpoint.get('lastSyncedSeq', 0) > 0 and not os.path.isfile(cfg['checkpoint_file']):
            save_checkpoint(
                cfg['checkpoint_file'],
                {
                    'seq': checkpoint['lastSyncedSeq'],
                    'id': checkpoint.get('lastSyncedId') or format_entry_id(checkpoint['lastSyncedSeq']),
                    'timestamp': checkpoint.get('lastSyncedTimestamp') or '',
                    'source_file': checkpoint.get('lastSyncedSourceFile') or DEFAULT_ACTIVE_FILENAME,
                },
                commit_hash=commit_hash,
            )

        pushed_tags = list(tag_res.get('pushedTags') or [])
        tag_ok = bool(tag_res.get('tagOk', True))
        final_status = 'synced' if tag_ok else 'partial'
        _append_safe_log(cfg['log_file'], final_status, {
            'syncMode': cfg['sync_mode'],
            'repoStrategy': repo_strategy,
            'syncScope': effective_scope,
            'commitHash': commit_hash,
            'commitSubject': subject_line,
            'tagName': tag_res.get('tagName', ''),
            'tagStatus': tag_res.get('tagStatus', ''),
            'tagOk': tag_ok,
            'pushedTags': pushed_tags,
            'sshSigningStatus': signing_info.get('status', '') if isinstance(signing_info, dict) else '',
            'added': len(staged_changes['added']),
            'modified': len(staged_changes['modified']),
            'deleted': len(staged_changes['deleted']),
            'includedCount': len(included_map),
            'excludedCount': total_excluded,
            'excludedSensitiveCount': len(excluded_sensitive),
            'preservedLocalCount': len(preserved_local_files),
            'changelogEntriesCount': len(unsynced_entries),
            'changelogIds': changelog_ids[:20],
            'usedArchives': used_archives,
            'rotatedOnSync': rotated_on_sync,
        })

        if not tag_ok:
            tag_err_detail = tag_res.get('tagMessage') or f"Etiket ({tag_res.get('tagName', '')}) gönderilemedi."
            return {
                'ok': False,
                'status': 'partial',
                'errorCode': 'tag_push_failed',
                'commitPushed': commit_pushed,
                'configured': True,
                'syncMode': cfg['sync_mode'],
                'repoStrategy': repo_strategy,
                'syncScope': effective_scope,
                'checkpointSource': cp_source,
                'branch': cfg['branch'],
                'timestamp': ts,
                'commitHash': commit_hash,
                'commitSubject': subject_line,
                'tagName': tag_res.get('tagName', ''),
                'tagStatus': tag_res.get('tagStatus', 'error'),
                'pushedTags': pushed_tags,
                'tagOk': False,
                'tagMessage': tag_err_detail,
                'unpushedCommitsCount': ahead_count,
                'includedCount': len(included_map),
                'excludedCount': total_excluded,
                'excludedSensitiveCount': len(excluded_sensitive),
                'preservedLocalCount': len(preserved_local_files),
                'preservedLocalFiles': preserved_local_files[:20],
                'sshSigning': signing_info,
                'changelogEntriesCount': len(unsynced_entries),
                'changelogIds': changelog_ids,
                'usedArchives': used_archives,
                'skippedArchives': skipped_archives,
                'rotatedOnSync': rotated_on_sync,
                'message': (
                    f'GitHub commit gönderildi ({subject_line}) ancak sürüm etiketi gönderilemedi: '
                    f'{tag_err_detail}{preserved_note}'
                ),
            }

        tag_suffix = ''
        if pushed_tags:
            tag_suffix = f" [etiketler: {', '.join(pushed_tags)}]" if len(pushed_tags) > 1 else f" [etiket: {pushed_tags[0]}]"
        return {
            'ok': True,
            'status': 'synced',
            'commitPushed': commit_pushed,
            'configured': True,
            'syncMode': cfg['sync_mode'],
            'repoStrategy': repo_strategy,
            'syncScope': effective_scope,
            'checkpointSource': cp_source,
            'branch': cfg['branch'],
            'timestamp': ts,
            'commitHash': commit_hash,
            'commitSubject': subject_line,
            'tagName': tag_res.get('tagName', ''),
            'tagStatus': tag_res.get('tagStatus', ''),
            'pushedTags': pushed_tags,
            'tagOk': True,
            'tagMessage': tag_res.get('tagMessage', ''),
            'unpushedCommitsCount': ahead_count,
            'includedCount': len(included_map),
            'excludedCount': total_excluded,
            'excludedSensitiveCount': len(excluded_sensitive),
            'preservedLocalCount': len(preserved_local_files),
            'preservedLocalFiles': preserved_local_files[:20],
            'sshSigning': signing_info,
            'changelogEntriesCount': len(unsynced_entries),
            'changelogIds': changelog_ids,
            'usedArchives': used_archives,
            'skippedArchives': skipped_archives,
            'rotatedOnSync': rotated_on_sync,
            'message': f'GitHub deposu güncellendi ({subject_line}){tag_suffix}{preserved_note}.',
        }
    except (GitTimeoutError, subprocess.TimeoutExpired) as exc:
        safe_err = sanitize_git_output(str(exc), secret_values=secret_vals)
        if not dry_run:
            _append_safe_log(cfg['log_file'], 'timeout', {'error': safe_err})
        return {
            'ok': False,
            'status': 'error',
            'errorCode': 'timeout',
            'configured': cfg['configured'],
            'syncMode': cfg['sync_mode'],
            'repoStrategy': repo_strategy,
            'branch': cfg['branch'],
            'timestamp': ts,
            'commitHash': '',
            'commitSubject': '',
            'excludedCount': 0,
            'message': safe_err or 'GitHub senkronizasyonu zaman aşımına uğradı; kilitler serbest bırakıldı.',
        }
    except (OSError, ValueError, RuntimeError) as exc:
        safe_err = sanitize_git_output(str(exc), secret_values=secret_vals)
        if not dry_run:
            _append_safe_log(cfg['log_file'], 'error', {'error': safe_err})
        return {
            'ok': False,
            'status': 'error',
            'errorCode': 'runtime_error',
            'configured': cfg['configured'],
            'syncMode': cfg['sync_mode'],
            'repoStrategy': repo_strategy,
            'branch': cfg['branch'],
            'timestamp': ts,
            'commitHash': '',
            'commitSubject': '',
            'excludedCount': 0,
            'message': f'GitHub senkronizasyon hatası: {safe_err}',
        }
    finally:
        if tmp_index_dir and os.path.isdir(tmp_index_dir):
            shutil.rmtree(tmp_index_dir, ignore_errors=True)
        if lock_fd is not None:
            try:
                fcntl.flock(lock_fd, fcntl.LOCK_UN)
            except OSError:
                pass
            try:
                os.close(lock_fd)
            except OSError:
                pass


def _collect_hook_runtime_secrets(work_dir):
    """Kanca (`pre-commit`/`pre-push`) ve güvenlik denetiminde çalışma ve proje kökündeki aktif sır parmak izlerini toplar."""
    combined = []
    seen = set()
    for base_dir in (work_dir, ROOT_DIR):
        if not base_dir or not os.path.isdir(base_dir):
            continue
        for sec in collect_runtime_secret_values(root_dir=base_dir):
            if sec not in seen:
                seen.add(sec)
                combined.append(sec)
    return tuple(combined)


def _run_hook_scan(work_dir, hook_kind, sync_mode='project', raw_stdin=None, rev_range=None):
    runtime_secrets = _collect_hook_runtime_secrets(work_dir)
    if hook_kind == 'pre-commit':
        findings = scan_staged_repo(
            work_dir,
            sync_mode=sync_mode,
            runtime_secrets=runtime_secrets,
            incremental=True,
        )
    elif hook_kind == 'range':
        findings = scan_commit_range(
            work_dir,
            rev_ranges=[rev_range] if rev_range else [],
            sync_mode=sync_mode,
            runtime_secrets=runtime_secrets,
        )
    else:
        # pre-push: stdin üzerinden gelen <local_ref> <local_sha> <remote_ref> <remote_sha> aralıklarını tara;
        # stdin boşsa (elle --scan-push çağrısı) tam indeks taramasına güvenli fallback yap.
        if raw_stdin is None:
            raw_stdin = '' if sys.stdin.isatty() else sys.stdin.read()
        ref_updates = parse_pre_push_stdin(raw_stdin)
        if ref_updates:
            findings = scan_commit_range(
                work_dir,
                ref_updates=ref_updates,
                sync_mode=sync_mode,
                runtime_secrets=runtime_secrets,
            )
        else:
            findings = scan_staged_repo(
                work_dir,
                sync_mode=sync_mode,
                runtime_secrets=runtime_secrets,
                incremental=False,
            )

    if findings:
        rules = sorted({f['rule'] for f in findings})
        paths = sorted({f['path'] for f in findings})[:8]
        print(
            f"GÜVENLİK KAPISI ({hook_kind}): {len(findings)} ihlal tespit edildi "
            f"({', '.join(rules)} | hedefler: {', '.join(paths)} | gizli değerler maskelendi: ***). İşlem durduruldu.",
            file=sys.stderr,
        )
        return EXIT_SECRET_BLOCKED
    return EXIT_OK


def _run_commit_msg_hook_scan(work_dir, msg_file_path):
    """Manuel `git commit` mesajını yorum/makas diff satırlarını ayıklayarak sır, dahili IP ve yerel yol sızıntısına karşı denetler."""
    if not msg_file_path or not os.path.isfile(msg_file_path):
        print('GÜVENLİK KAPISI (commit-msg): Commit mesaj dosyası okunamadı.', file=sys.stderr)
        return EXIT_ERROR
    try:
        with open(msg_file_path, 'r', encoding='utf-8', errors='replace') as f:
            raw_msg = f.read(1024 * 1024)
    except OSError:
        print('GÜVENLİK KAPISI (commit-msg): Commit mesaj dosyası açılamadı.', file=sys.stderr)
        return EXIT_ERROR

    cleaned_msg = clean_git_commit_msg_for_scan(raw_msg)
    if not cleaned_msg:
        return EXIT_OK

    runtime_secrets = _collect_hook_runtime_secrets(work_dir)
    findings = scan_commit_message(cleaned_msg, runtime_secrets=runtime_secrets)
    if findings:
        rules = sorted({f['rule'] for f in findings})
        lines = sorted({int(f.get('line') or 0) for f in findings if f.get('line')})
        line_note = f" | satırlar: {', '.join(str(n) for n in lines[:6])}" if lines else ''
        print(
            f"GÜVENLİK KAPISI (commit-msg): Commit mesajında hassas bilgi, dahili IP veya yerel sunucu yolu tespit edildi "
            f"({', '.join(rules)}{line_note} | değer gizlendi: ***). Mesajı temizleyip yeniden deneyin.",
            file=sys.stderr,
        )
        return EXIT_SECRET_BLOCKED
    return EXIT_OK


def main(argv=None):
    parser = argparse.ArgumentParser(
        description='Salih Berat YERCEL — Değişiklik Günlüğü Entegreli ve Sızıntısız GitHub Senkronizasyon Aracı.'
    )
    parser.add_argument('--env-file', default=None, help='Özel .env yapılandırma dosyası yolu.')
    parser.add_argument('--mode', choices=('project', 'static-site'), default=None, help='Senkronizasyon modu (varsayılan: project).')
    parser.add_argument('--scope', choices=('publish', 'all'), default=None, help='Kök .git yayın kapsamı (varsayılan: publish; tam proje için all).')
    parser.add_argument('--site-domain', default=None, help='Hedef site alan adı (örn. salihberatyercel.info.tr).')
    parser.add_argument('--site-title', default=None, help='README ve commit yazarı için platform/mahalle başlığı.')
    parser.add_argument('--source-dir', default=None, help='Senkronize edilecek kaynak dizin (project modunda proje kökü).')
    parser.add_argument('--work-dir', default=None, help='İzole Git çalışma dizini.')
    parser.add_argument('--changelog-file', default=None, help='Aktif değişiklik yorum dosyası yolu (varsayılan: DEGISIKLIKLER.md).')
    parser.add_argument('--archive-dir', default=None, help='100 KB rotasyon arşiv klasörü (varsayılan: Arşiv/Değişiklikler).')
    parser.add_argument('--checkpoint-file', default=None, help='Son eşitlenen kayıt işaretçi dosyası yolu.')
    parser.add_argument('--max-changelog-bytes', type=int, default=None, help='Aktif değişiklik dosyası boyut eşiği (varsayılan: 102400).')
    parser.add_argument('--remote-url', default=None, help='Hedef Git remote adresi (SSH veya testte yerel bare).')
    parser.add_argument('--branch', default=None, help='Hedef Git dalı (varsayılan: main).')
    parser.add_argument('--ssh-key', default=None, help='0600 izinli SSH Deploy Key dosya yolu.')
    parser.add_argument('--ssh-known-hosts', default=None, help='Sabit GitHub SSH known_hosts dosyası.')
    parser.add_argument('--allow-local-remote', action='store_true', help='Yerel test bare Git deposunu kabul eder.')
    parser.add_argument('--no-tag', action='store_true', help='Bu senkronizasyonda otomatik semantik Git etiketi (vX.Y.Z) oluşturmaz.')
    parser.add_argument('--dry-run', action='store_true', help='Commit ve push yapmadan güvenlik/değişiklik kontrolü yürütür.')
    parser.add_argument('--status', action='store_true', help='Gizli bilgi sızdırmadan senkronizasyon ve değişiklik günlüğü durumunu gösterir.')
    parser.add_argument('--audit-security', action='store_true', help='Çalışma dizininde hassas bilgi sızıntısı ve kapsam denetimi yürütür.')
    parser.add_argument('--json', action='store_true', help='Çıktıyı JSON biçiminde yazdırır.')
    parser.add_argument('--scan-staged', action='store_true', help='Git pre-commit kancası için artımlı staged içeriği tarar.')
    parser.add_argument('--scan-push', action='store_true', help='Git pre-push kancası için stdin commit aralığını (veya boş stdin ile tam indeksi) tarar.')
    parser.add_argument('--scan-commit-msg', default=None, metavar='MSG_FILE', help='Git commit-msg kancası için commit mesaj dosyasını tarar.')
    parser.add_argument('--scan-range', default=None, metavar='REV_RANGE', help='CI/yerel denetim için belirtilen commit aralığındaki tüm blob ve mesajları tarar.')
    args = parser.parse_args(argv)

    if args.scan_commit_msg:
        target_work = os.path.realpath(args.work_dir or ROOT_DIR)
        return _run_commit_msg_hook_scan(target_work, args.scan_commit_msg)

    if args.scan_range:
        target_work = os.path.realpath(args.work_dir or ROOT_DIR)
        return _run_hook_scan(
            target_work,
            'range',
            sync_mode=args.mode or 'project',
            rev_range=args.scan_range,
        )

    if args.scan_staged or args.scan_push:
        target_work = os.path.realpath(args.work_dir or ROOT_DIR)
        return _run_hook_scan(
            target_work,
            'pre-push' if args.scan_push else 'pre-commit',
            sync_mode=args.mode or 'project',
        )

    if args.audit_security:
        audit_mode = args.mode or 'project'
        target_src = os.path.abspath(args.source_dir or (ROOT_DIR if audit_mode == 'project' else os.path.join(ROOT_DIR, 'son-hal')))
        runtime_secrets = _collect_hook_runtime_secrets(target_src)
        audit_res = audit_workspace_security(
            target_src,
            sync_mode=audit_mode,
            runtime_secrets=runtime_secrets,
        )
        if args.json:
            print(json.dumps(audit_res, ensure_ascii=False, indent=2))
        else:
            print(
                f"Güvenlik Denetimi ({audit_mode}): {'TEMİZ' if audit_res['ok'] else 'İHLAL'} | "
                f"Kapsam: {audit_res['includedCount']} dosya | Dışlanan Hassas: {audit_res['excludedSensitiveCount']}"
            )
            for f in audit_res['contentFindings'] + audit_res['gitIndexFindings']:
                print(f"  - [{f['rule']}] {f['path']}:{f['line']}", file=sys.stderr)
        return EXIT_OK if audit_res['ok'] else EXIT_SECRET_BLOCKED

    if args.status:
        status = get_github_sync_status(env_file=args.env_file)
        if args.json:
            print(json.dumps(status, ensure_ascii=False, indent=2))
        else:
            state_lbl = 'Etkin ve Hazır' if (status['enabled'] and status['configured']) else 'Yapılandırılmadı / Devre Dışı'
            ch = status.get('changelog') or {}
            ssh_sig = status.get('sshSigning') or {}
            ssh_lbl = (
                f"Etkin ({ssh_sig.get('keyName')})"
                if ssh_sig.get('active')
                else f"Pasif ({ssh_sig.get('status') or 'yok'})"
            )
            unpushed_tags = status.get('unpushedTags') or []
            print(
                f"GitHub Senkron Durumu: {state_lbl} "
                f"(mod: {status['syncMode']}, strateji: {status.get('repoStrategy', '-')}, "
                f"dal: {status['branch']}, hash: {status.get('repoObjectFormat', 'sha1')}, "
                f"etiket: {status.get('latestTag') or 'yok'}, kanca: {status.get('hooksPath') or '-'}, "
                f"koruyucu ayar: {'tamam' if status.get('protectiveConfigOk') else 'eksik'}, "
                f"SSH imza: {ssh_lbl}, lisans: {status.get('licenseSpdx') or '-'}, kaynak: {status['configSource']})"
            )
            if status.get('publicRepoUrl'):
                print(f"Açık Kaynak Depo: {status['publicRepoUrl']}")
            print(
                f"Uzak/Yerel Ayrımı ({status.get('remoteTrackingRef') or 'uzak ref yok'}): "
                f"GitHub'a son eşitlenen kayıt: {ch.get('lastSyncedId') or 'yok'} ({status.get('checkpointSource') or 'none'}) | "
                f"Push bekleyen yerel commit: {status.get('unpushedCommitsCount', 0)} | "
                f"Push bekleyen etiket: {', '.join(unpushed_tags) if unpushed_tags else 'yok'}"
            )
            print(
                f"Değişiklik Günlüğü: {ch.get('activeFile', DEFAULT_ACTIVE_FILENAME)} "
                f"({ch.get('activeBytes', 0)} / {ch.get('maxBytes', MAX_ACTIVE_CHANGELOG_BYTES)} bayt, "
                f"arşiv: {ch.get('archiveCount', 0)}, bekleyen yorum: {ch.get('pendingCount', 0)}, "
                f"yerel HEAD kaydı: {ch.get('localHeadLastEntryId') or 'yok'})"
            )
            if status['configError']:
                print(f"Not: {status['configError']}")
        return EXIT_OK

    overrides = {}
    if args.mode is not None:
        overrides['sync_mode'] = args.mode
    if args.scope is not None:
        overrides['sync_scope'] = args.scope
    if args.site_domain is not None:
        overrides['site_domain'] = args.site_domain
    if args.site_title is not None:
        overrides['site_title'] = args.site_title
    if args.source_dir is not None:
        overrides['source_dir'] = args.source_dir
    if args.work_dir is not None:
        overrides['work_dir'] = args.work_dir
    if args.changelog_file is not None:
        overrides['changelog_file'] = args.changelog_file
    if args.archive_dir is not None:
        overrides['archive_dir'] = args.archive_dir
    if args.checkpoint_file is not None:
        overrides['checkpoint_file'] = args.checkpoint_file
    if args.max_changelog_bytes is not None:
        overrides['max_changelog_bytes'] = args.max_changelog_bytes
    if args.remote_url is not None:
        overrides['remote_url'] = args.remote_url
        overrides['enabled'] = True
    if args.branch is not None:
        overrides['branch'] = args.branch
    if args.ssh_key is not None:
        overrides['ssh_key_path'] = args.ssh_key
    if args.ssh_known_hosts is not None:
        overrides['ssh_known_hosts'] = args.ssh_known_hosts
    if args.allow_local_remote:
        overrides['allow_local_remote'] = True
    if args.no_tag:
        overrides['no_tag'] = True

    result = sync_to_github(
        root_dir=ROOT_DIR,
        env_file=args.env_file,
        dry_run=args.dry_run,
        overrides=overrides,
        no_tag=bool(args.no_tag),
        sync_scope=args.scope,
    )

    if args.json:
        print(json.dumps(result, ensure_ascii=False, indent=2))
    else:
        print(f"[{result['timestamp']}] {result['message']}")
        if result.get('commitHash'):
            print(f"Commit: {result['commitHash']} — {result.get('commitSubject', '')}")
        if result.get('pushedTags'):
            print(f"Etiketler: {', '.join(result['pushedTags'])} ({result.get('tagStatus', 'pushed')})")
        elif result.get('tagName') and result.get('tagStatus') in ('pushed', 'exists'):
            print(f"Etiket: {result['tagName']} ({result['tagStatus']})")

    status_val = result.get('status')
    if status_val in ('synced', 'noop', 'dry_run'):
        return EXIT_OK
    if status_val == 'partial':
        return EXIT_PARTIAL
    if status_val == 'skipped':
        return EXIT_SKIPPED
    if status_val == 'secret_blocked':
        return EXIT_SECRET_BLOCKED
    if status_val == 'lock_timeout':
        return EXIT_LOCK_TIMEOUT
    if status_val == 'auth_required':
        return EXIT_AUTH_REQUIRED
    if status_val == 'conflict':
        return EXIT_CONFLICT
    return EXIT_ERROR


if __name__ == '__main__':
    sys.exit(main())
