#!/usr/bin/env python3
"""Salih Berat YERCEL — GitHub Açık Kaynak Depo Köprüsü ve Tarihçe Uzlaştırma Modülü (V1.0.0).

GNU General Public License v3.0 (GPL-3.0) kapsamında yalnızca Python standart
kütüphanesi ile geliştirilmiştir; üçüncü taraf kapalı kaynak bağımlılığı içermez.

Sorumlulukları (Tek Sorumluluk / Single Responsibility):
1. Proje kökündeki yerel SHA-1 `.git` deposunu, `origin` uzak adresini, dal adını,
   `LICENSE` (GNU GPL v3.0) ve `README.md` bütünlüğünü sızıntısız biçimde algılar.
2. İzole çalışma deposunu SHA-1 nesne biçimiyle (`--object-format=sha1`) başlatır ve
   uzak depodaki mevcut başlangıç geçmişini (`LICENSE`, `README.md` vb.) bozmadan
   `origin/<branch>` ile güvenli biçimde uzlaştırır (asla `--force` kullanmaz).
3. SSH Deploy Key (`0600`), yerel SSH ajanı veya HTTPS erişim belirteci (`GITHUB_SYNC_TOKEN`
   / `GITHUB_TOKEN` / `GH_TOKEN`) için gizli bilgiyi uzak URL'ye, `.git/config` dosyasına,
   komut satırı argümanlarına veya günlüklere sızdırmayan alt süreç ortamı kurar.
4. Git çıktılarını gizli verilerden arındırır (`sanitize_git_output`) ve yetki, ağ veya
   uzak çakışma hatalarını vatandaş/yönetici dostu sade Türkçe durum kodlarına ayırır.
"""

import argparse
import json
import os
import re
import shlex
import shutil
import subprocess
import sys
from urllib.error import HTTPError, URLError
from urllib.parse import urlparse
from urllib.request import ProxyHandler, Request, build_opener, urlopen

from sync_security import is_placeholder_value


PROTECTIVE_LOCAL_GIT_CONFIG = (
    ('pull.ff', 'only'),
    ('fetch.prune', 'true'),
    ('transfer.fsckObjects', 'true'),
    ('fetch.fsckObjects', 'true'),
    ('diff.algorithm', 'histogram'),
)

LOW_RAM_LOCAL_GIT_CONFIG = (
    ('core.quotepath', 'false'),
    ('pack.threads', '1'),
    ('pack.windowMemory', '16m'),
    ('pack.packSizeLimit', '16m'),
    ('core.bigFileThreshold', '4m'),
    ('gc.auto', '64'),
)

SSH_ED25519_PUB_PREFIX = 'ssh-ed25519 '
REQUIRED_CI_CHECK_CONTEXT = 'verify'
TAG_RULESET_NAME = 'sby-semantic-tags-protection'
SSH_CONNECT_TIMEOUT = 15
SSH_SERVER_ALIVE_INTERVAL = 15
SSH_SERVER_ALIVE_COUNT_MAX = 3


DEFAULT_GITHUB_OWNER = 'salihberatyercel'
DEFAULT_GITHUB_REPO = 'salihberatyercel.info.tr'
DEFAULT_PUBLIC_REPO_URL = f'https://github.com/{DEFAULT_GITHUB_OWNER}/{DEFAULT_GITHUB_REPO}'
DEFAULT_REMOTE_URL = f'{DEFAULT_PUBLIC_REPO_URL}.git'

TOKEN_ENV_KEYS = ('GITHUB_SYNC_TOKEN', 'GITHUB_TOKEN', 'GH_TOKEN')
REDACT_TOKEN_RE = re.compile(
    r'(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{10,}|github_pat_[A-Za-z0-9_]{10,}'
)
REDACT_CRED_URL_RE = re.compile(r'(https?://)([^/\s:@]+):([^/\s@]+)@')
SSH_GITHUB_RE = re.compile(r'^git@([^:]+):(.+?)(?:\.git)?$')


def _strip_ctrl(value):
    return re.sub(r'[\r\n\x00-\x1f\x7f]+', '', str(value or '')).strip()


def normalize_remote_identity(remote_url):
    """Git uzak depo adresini `(scheme_kind, host, repo_path)` üçlüsüne normalize eder.

    Aynı deponun HTTPS ve SSH adresleri aynı `(host, repo_path)` kimliğini verir;
    farklı depolar veya farklı sunucular kesin olarak ayrışır.
    """
    cleaned = _strip_ctrl(remote_url)
    if not cleaned:
        return '', '', ''
    m = SSH_GITHUB_RE.match(cleaned)
    if m:
        host = m.group(1).strip().lower()
        path = m.group(2).strip().strip('/')
        if path.endswith('.git'):
            path = path[:-4]
        return 'ssh', host, path.lower()
    if '://' in cleaned:
        try:
            parsed = urlparse(cleaned)
        except ValueError:
            return '', '', ''
        scheme = (parsed.scheme or '').lower()
        if scheme not in ('https', 'ssh', 'http', 'file'):
            return '', '', ''
        host = (parsed.hostname or '').strip().lower()
        path = (parsed.path or '').strip().strip('/')
        if path.endswith('.git'):
            path = path[:-4]
        if scheme == 'file':
            return 'local', '', os.path.realpath(parsed.path or '')
        return scheme, host, path.lower()
    return 'local', '', os.path.realpath(cleaned)


def extract_https_credential_scope(remote_url):
    """HTTPS uzak depo URL'sinden host-kapsamlı Git credential scope (`https://host[:port]`) türetir."""
    cleaned = _strip_ctrl(remote_url)
    if '://' in cleaned:
        try:
            parsed = urlparse(cleaned)
            if (parsed.scheme or '').lower() == 'https' and parsed.hostname:
                host = parsed.hostname.lower()
                port = f':{parsed.port}' if parsed.port else ''
                return f'https://{host}{port}'
        except ValueError:
            pass
    return 'https://github.com'


def derive_public_repo_url(remote_url):
    """Git uzak depo adresinden kimlik bilgisiz herkese açık HTTPS depo URL'sini türetir."""
    cleaned = _strip_ctrl(remote_url)
    if not cleaned:
        return ''
    m = SSH_GITHUB_RE.match(cleaned)
    if m:
        host = m.group(1).strip().lower()
        path = m.group(2).strip().lstrip('/')
        if host and path:
            return f'https://{host}/{path}'
        return ''
    if '://' in cleaned:
        try:
            parsed = urlparse(cleaned)
        except ValueError:
            return ''
        scheme = (parsed.scheme or '').lower()
        if scheme not in ('https', 'ssh'):
            return ''
        host = (parsed.hostname or '').strip().lower()
        path = (parsed.path or '').strip().lstrip('/')
        if path.endswith('.git'):
            path = path[:-4]
        if host and path:
            return f'https://{host}/{path}'
    return ''


def _detect_license_spdx(root_dir):
    """Proje kökündeki `LICENSE` dosyasının varlığını ve GNU GPL v3.0 uyumunu denetler."""
    lic_path = os.path.join(root_dir, 'LICENSE')
    if not os.path.isfile(lic_path) or os.path.islink(lic_path):
        return False, ''
    try:
        with open(lic_path, 'r', encoding='utf-8', errors='replace') as f:
            head = f.read(2048)
    except OSError:
        return True, ''
    if 'GNU GENERAL PUBLIC LICENSE' in head.upper() and 'VERSION 3' in head.upper():
        return True, 'GPL-3.0'
    return True, 'CUSTOM'


def discover_local_git_repo(root_dir):
    """Proje kökündeki yerel `.git` deposunun SHA-1, `origin` ve GPL-3.0 durumunu algılar."""
    git_dir = os.path.join(root_dir, '.git')
    has_license, license_spdx = _detect_license_spdx(root_dir)
    has_readme = os.path.isfile(os.path.join(root_dir, 'README.md')) and not os.path.islink(
        os.path.join(root_dir, 'README.md')
    )
    info = {
        'hasGitDir': os.path.isdir(git_dir),
        'remoteName': '',
        'remoteUrl': '',
        'publicRepoUrl': '',
        'branch': '',
        'objectFormat': '',
        'hooksPath': '',
        'authorName': '',
        'authorEmail': '',
        'hasLicense': has_license,
        'licenseSpdx': license_spdx,
        'hasReadme': has_readme,
        'protectiveConfigOk': False,
        'protectiveConfigMissing': [],
        'sshSigningFormat': '',
        'sshSigningEnabled': False,
        'sshSigningKeyName': '',
    }
    if not info['hasGitDir']:
        return info

    base_env = {
        'PATH': os.environ.get('PATH', '/usr/local/bin:/usr/bin:/bin'),
        'LANG': 'C.UTF-8',
        'LC_ALL': 'C.UTF-8',
    }

    def _query(args):
        try:
            proc = subprocess.run(
                ['git', '-C', root_dir] + args,
                env=base_env,
                capture_output=True,
                text=True,
                timeout=5,
                check=False,
            )
            return proc.stdout.strip() if proc.returncode == 0 else ''
        except (OSError, subprocess.SubprocessError):
            return ''

    origin_url = _query(['remote', 'get-url', 'origin'])
    if origin_url:
        # Gömülü kimlik bilgisi taşıyan URL'yi asla otomatik devralma
        if not REDACT_CRED_URL_RE.search(origin_url):
            info['remoteName'] = 'origin'
            info['remoteUrl'] = _strip_ctrl(origin_url)
            info['publicRepoUrl'] = derive_public_repo_url(origin_url)

    branch_name = _query(['symbolic-ref', '--short', 'HEAD']) or _query(['rev-parse', '--abbrev-ref', 'HEAD'])
    if branch_name and branch_name != 'HEAD':
        info['branch'] = _strip_ctrl(branch_name)

    obj_fmt = _query(['rev-parse', '--show-object-format'])
    if obj_fmt:
        info['objectFormat'] = _strip_ctrl(obj_fmt).lower()

    hooks_path = _query(['config', '--local', '--get', 'core.hooksPath'])
    if hooks_path:
        info['hooksPath'] = _strip_ctrl(hooks_path)

    author_name = _query(['config', '--local', '--get', 'user.name'])
    if author_name:
        info['authorName'] = _strip_ctrl(author_name)

    author_email = _query(['config', '--local', '--get', 'user.email'])
    if author_email:
        info['authorEmail'] = _strip_ctrl(author_email)

    local_cfg_raw = _query(['config', '--local', '--list'])
    local_cfg_map = {}
    for line in local_cfg_raw.splitlines():
        if '=' in line:
            k, v = line.split('=', 1)
            local_cfg_map[k.strip().lower()] = v.strip()

    missing_prot = [
        key for key, expected in PROTECTIVE_LOCAL_GIT_CONFIG
        if local_cfg_map.get(key.lower(), '').lower() != expected.lower()
    ]
    info['protectiveConfigMissing'] = missing_prot
    info['protectiveConfigOk'] = len(missing_prot) == 0
    info['sshSigningFormat'] = local_cfg_map.get('gpg.format', '')
    info['sshSigningEnabled'] = (
        info['sshSigningFormat'].lower() == 'ssh'
        and local_cfg_map.get('commit.gpgsign', '').lower() == 'true'
        and local_cfg_map.get('tag.gpgsign', '').lower() == 'true'
        and bool(local_cfg_map.get('user.signingkey', ''))
    )
    raw_sign_key = local_cfg_map.get('user.signingkey', '')
    if raw_sign_key:
        info['sshSigningKeyName'] = os.path.basename(os.path.expanduser(raw_sign_key))

    return info


def resolve_git_auth_token(file_env=None):
    """HTTPS kimlik doğrulaması için yalnızca bellek içi kullanılacak GitHub belirtecini okur."""
    fenv = file_env if isinstance(file_env, dict) else {}
    for key in TOKEN_ENV_KEYS:
        env_val = _strip_ctrl(os.environ.get(key, ''))
        if env_val and not is_placeholder_value(env_val):
            return env_val
    for key in TOKEN_ENV_KEYS:
        file_val = _strip_ctrl(fenv.get(key, ''))
        if file_val and not is_placeholder_value(file_val):
            return file_val
    return ''


def build_safe_git_auth_env(
    base_env,
    cfg,
    auth_token='',
    include_network_auth=True,
    target_url=None,
):
    """Git alt süreçleri için en az ayrıcalıklı, etkileşimsiz kimlik doğrulama ortamı kurar.

    [TESPİT EDİLEN SÜRÜM: V9.12.0] -> [DÜZELTİLEN SÜRÜM: V9.13.0]
    [HATA NEDENİ] `GITHUB_SYNC_AUTH_TOKEN` ve küresel `credential.helper` yerel Git komutlarına ve kancalara kadar geçiriliyordu; ayrıca protokol hedef uzak URL yerine yalnızca `cfg['remote_kind']` üzerinden alınıyordu.
    [ÇÖZÜM VE ÖNLEM] `include_network_auth=False` ile yerel Git komutlarına hiçbir ağ kimlik bilgisi geçirilmez; ağ komutlarında protokol ve host-kapsamlı `credential.https://<host>.helper` daima fiilen hedeflenen uzak URL'den türetilir.
    """
    env = dict(base_env)
    # Etkileşimsiz süreç güvenliği: parola/TTY istemi asla açılmaz
    for sign_inherit in ('HOME', 'USER', 'SSH_AUTH_SOCK'):
        if sign_inherit not in env:
            val = os.environ.get(sign_inherit)
            if val:
                env[sign_inherit] = val
    env['SSH_ASKPASS'] = ''
    env['SSH_ASKPASS_REQUIRE'] = 'never'
    env['DISPLAY'] = ''

    # Yerel Git komutlarında ve kancalarda belirteç veya SSH ağ komutları kesinlikle taşınmaz
    if not include_network_auth:
        env.pop('GITHUB_SYNC_AUTH_TOKEN', None)
        env.pop('GIT_SSH_COMMAND', None)
        return env

    eff_url = _strip_ctrl(target_url or cfg.get('effective_remote_url') or cfg.get('remote_url', ''))
    derived_kind, _, _ = normalize_remote_identity(eff_url) if eff_url else ('', '', '')
    remote_kind = derived_kind or cfg.get('remote_kind', '')
    # [TESPİT EDİLEN SÜRÜM: V9.9.0] -> [DÜZELTİLEN SÜRÜM: V9.9.1]
    # [HATA NEDENİ] `~/` ön ekli SSH anahtar ve `known_hosts` yolları `shlex.quote` ile tırnaklandığında kabuk `~` genişletmesi yapmadığı için SSH bağlantısı başarısız oluyordu.
    # [ÇÖZÜM VE ÖNLEM] `os.path.expanduser` ile yollar `shlex.quote` öncesinde genişletildi.
    ssh_key_path = os.path.expanduser(cfg.get('ssh_key_path', '')) if cfg.get('ssh_key_path') else ''

    # [TESPİT EDİLEN SÜRÜM: V9.11.0] -> [DÜZELTİLEN SÜRÜM: V9.12.0]
    # [HATA NEDENİ] `GIT_SSH_COMMAND` içinde `ConnectTimeout`, `ServerAliveInterval` ve `ServerAliveCountMax` bulunmadığından kopuk ağ/TCP durumlarında SSH alt süreci süresiz askıda kalabiliyordu.
    # [ÇÖZÜM VE ÖNLEM] Tüm SSH komutlarına `BatchMode=yes` ile birlikte standart OpenSSH bağlantı ve canlılık zaman aşımı parametreleri eklendi.
    ssh_timeout_opts = [
        '-o', 'BatchMode=yes',
        '-o', f'ConnectTimeout={SSH_CONNECT_TIMEOUT}',
        '-o', f'ServerAliveInterval={SSH_SERVER_ALIVE_INTERVAL}',
        '-o', f'ServerAliveCountMax={SSH_SERVER_ALIVE_COUNT_MAX}',
    ]

    if ssh_key_path and remote_kind == 'ssh':
        parts = [
            'ssh',
            '-i', shlex.quote(ssh_key_path),
            '-o', 'IdentitiesOnly=yes',
        ] + ssh_timeout_opts
        known_hosts = os.path.expanduser(cfg.get('ssh_known_hosts', '')) if cfg.get('ssh_known_hosts') else ''
        if known_hosts and os.path.isfile(known_hosts) and not os.path.islink(known_hosts):
            parts.extend([
                '-o', 'StrictHostKeyChecking=yes',
                '-o', 'UserKnownHostsFile=' + shlex.quote(known_hosts),
            ])
        else:
            parts.extend(['-o', 'StrictHostKeyChecking=accept-new'])
        env['GIT_SSH_COMMAND'] = ' '.join(parts)
        return env

    if remote_kind == 'ssh':
        for inherit_key in ('HOME', 'USER', 'SSH_AUTH_SOCK'):
            val = os.environ.get(inherit_key)
            if val:
                env[inherit_key] = val
        env['GIT_SSH_COMMAND'] = ' '.join(
            ['ssh'] + ssh_timeout_opts + ['-o', 'StrictHostKeyChecking=accept-new']
        )
        return env

    if remote_kind == 'https':
        if auth_token:
            cred_scope = extract_https_credential_scope(eff_url)
            scoped_key = f'credential.{cred_scope}.helper'
            env['GITHUB_SYNC_AUTH_TOKEN'] = auth_token
            env['GIT_CONFIG_COUNT'] = '2'
            env['GIT_CONFIG_KEY_0'] = scoped_key
            env['GIT_CONFIG_VALUE_0'] = ''
            env['GIT_CONFIG_KEY_1'] = scoped_key
            env['GIT_CONFIG_VALUE_1'] = (
                '!f() { test "$1" = get && printf "username=x-access-token\\npassword=%s\\n" '
                '"$GITHUB_SYNC_AUTH_TOKEN"; }; f'
            )
            return env
        for inherit_key in ('HOME', 'USER', 'XDG_CONFIG_HOME'):
            val = os.environ.get(inherit_key)
            if val:
                env[inherit_key] = val
        return env

    return env


def sanitize_git_output(raw_text, secret_values=()):
    """Git hata/durum metninden kontrol karakterlerini ve olası gizli belirteçleri `***` ile maskeler."""
    text = _strip_ctrl(raw_text)
    if not text:
        return ''
    for secret in sorted((str(s or '').strip() for s in (secret_values or ())), key=len, reverse=True):
        if len(secret) >= 4:
            text = text.replace(secret, '***')
    text = REDACT_TOKEN_RE.sub('***', text)
    text = REDACT_CRED_URL_RE.sub(r'\1***@', text)
    return text[:240]


def classify_git_error(raw_text, secret_values=()):
    """Git ağ/yetki/çakışma hatalarını jargonsuz Türkçe mesaj ve durum koduna dönüştürür.

    Dönüş: (status, error_code, message)
    """
    safe = sanitize_git_output(raw_text, secret_values=secret_values)
    low = safe.lower()

    # [TESPİT EDİLEN SÜRÜM: V9.11.0] -> [DÜZELTİLEN SÜRÜM: V9.12.0]
    # [HATA NEDENİ] `classify_git_error` SSH `Host key verification failed`, parolalı anahtar (`passphrase`) ve zaman aşımı hatalarını genel hata olarak gösterip adım adım çözüm önerisi sunmuyordu.
    # [ÇÖZÜM VE ÖNLEM] `known_hosts` uyuşmazlığı, parolalı SSH anahtarı ve işlem zaman aşımı için sade Türkçe adım adım yönlendirmeler eklendi.
    host_key_markers = (
        'host key verification failed',
        'remote host identification has changed',
        'offending ed25519 key',
        'offending rsa key',
        'offending ecdsa key',
    )
    if any(marker in low for marker in host_key_markers):
        return (
            'error',
            'host_key_failed',
            'GitHub SSH sunucu kimlik doğrulaması (Host key verification failed) başarısız oldu. '
            '1) Bağlanılan adresin gerçekten github.com olduğunu doğrulayın. '
            '2) Bilinen sunucu dosyanızı güncelleyin: ssh-keyscan -t ed25519 github.com >> ~/.ssh/known_hosts '
            '(veya özel known_hosts dosyanızı yenileyip) yeniden deneyin.',
        )

    passphrase_markers = (
        'enter passphrase',
        'incorrect passphrase',
        'bad passphrase',
        'passphrase',
        'agent refused operation',
        'error in libcrypto',
    )
    if any(marker in low for marker in passphrase_markers):
        return (
            'auth_required',
            'ssh_passphrase_required',
            'SSH özel anahtarı parola (passphrase) ile kilitli olduğundan etkileşimsiz (BatchMode=yes) GitHub gönderiminde açılamadı. '
            '1) Terminalde `eval "$(ssh-agent -s)" && ssh-add <anahtar-yolu>` ile anahtarınızı oturuma ekleyin. '
            '2) Veya yalnızca bu depo için parolasız, `chmod 600` izinli bir Deploy Key oluşturup Hassas Bilgiler sekmesinden tanımlayın.',
        )

    auth_markers = (
        'could not read username',
        'terminal prompts disabled',
        'authentication failed',
        'invalid username or token',
        'invalid username or password',
        'permission denied (publickey)',
        'permission denied',
        'returned error: 403',
        'returned error: 401',
        'write access to repository not granted',
        'http basic: access denied',
        'password authentication is not available',
    )
    if any(marker in low for marker in auth_markers):
        return (
            'auth_required',
            'auth_required',
            'GitHub kimlik doğrulaması eksik veya geçersiz (otomasyon-ayarlari.yerel.json içinde sensitive.githubSync.token veya sshKeyPath tanımlayın). Sunucu güncellemesi etkilenmedi.',
        )

    conflict_markers = (
        'non-fast-forward',
        'fetch first',
        '[rejected]',
        'updates were rejected',
        'failed to push some refs',
    )
    if any(marker in low for marker in conflict_markers):
        return (
            'conflict',
            'remote_conflict',
            'Uzak GitHub deposunda yerel geçmişle çakışan değişiklikler bulundu. Veri kaybını önlemek için zorla gönderim yapılmadı; uzak depo geçmişi incelenmelidir.',
        )

    network_markers = (
        'could not resolve host',
        'failed to connect',
        'connection timed out',
        'operation timed out',
        'network is unreachable',
        'temporary failure in name resolution',
        'couldn\'t connect to server',
        'connection refused',
        'could not read from remote repository',
    )
    if any(marker in low for marker in network_markers):
        if 'publickey' in low or 'permission denied' in low:
            return (
                'auth_required',
                'auth_required',
                'GitHub SSH kimlik doğrulaması başarısız oldu. Sunucu güncellemesi etkilenmedi; SSH Deploy Key ayarını kontrol edin.',
            )
        return (
            'error',
            'network_error',
            'GitHub sunucusuna ağ bağlantısı kurulamadı. Sunucu güncellemesi etkilenmedi; bağlantı düzeldiğinde yeniden eşitlenebilir.',
        )

    detail = safe or 'bilinmeyen hata'
    return (
        'error',
        'git_error',
        f'GitHub senkronizasyonu tamamlanamadı ({detail}). Sunucu güncellemesi etkilenmedi.',
    )


def init_sha1_repo(work_dir, branch, env, run_git_fn):
    """Çalışma deposunu açıkça SHA-1 nesne biçimiyle (`--object-format=sha1`) başlatır."""
    proc = run_git_fn(work_dir, ['init', '--object-format=sha1', '-b', branch], env, check=False)
    if proc.returncode != 0:
        # Daha eski Git sürümleri için güvenli yedek başlatma (varsayılan SHA-1)
        run_git_fn(work_dir, ['init', '-b', branch], env, check=True)
    fmt_proc = run_git_fn(work_dir, ['rev-parse', '--show-object-format'], env, check=False)
    fmt = fmt_proc.stdout.strip().lower() if fmt_proc.returncode == 0 else 'sha1'
    if fmt and fmt != 'sha1':
        raise RuntimeError(f'Desteklenmeyen Git nesne hash algoritması ({fmt}); SHA-1 zorunludur.')
    return 'sha1'


def reconcile_worktree_with_remote(
    work_dir,
    branch,
    env,
    run_git_fn,
    secret_values=(),
    is_root_repo=False,
    remote_target='origin',
):
    """Uzak depodaki başlangıç (`LICENSE`, `README.md`) ve mevcut geçmişi koruyarak eşitler.

    [TESPİT EDİLEN SÜRÜM: V9.9.1] -> [DÜZELTİLEN SÜRÜM: V9.10.0]
    [HATA NEDENİ] `project` modunda izole `.github-sync-work/.git` deposu kök `.git` ile aynı uzak depoyu paylaştığından geçmiş ayrışmasına yol açıyordu; kök `.git` üzerinde `checkout -B` ise yerel çalışma ağacını tehlikeye atardı.
    [ÇÖZÜM VE ÖNLEM] `is_root_repo=True` modunda mevcut dal doğrulaması, tahribatsız `merge --ff-only` ve yerel ileri commit sayımı (`aheadCount`) eklendi; `--force` kesinlikle yasak kaldı.

    - Uzak dal henüz yoksa (boş depo) ilk commit akışına izin verir.
    - `is_root_repo=True` iken yerel çalışma ağacı korunur: aktif dal `branch` değilse fail-closed durur,
      gerideyse yalnızca tahribatsız `merge --ff-only` dener, ilerideyse `aheadCount` ile devam eder.
    - `is_root_repo=False` (izole `static-site` / yedek çalışma deposu) iken `checkout -B` ile uzlaştırır.
    - İki geçmiş ayrışmışsa asla `--force` yapmadan `conflict` döndürür.
    """
    target_remote = _strip_ctrl(remote_target) or 'origin'
    if is_root_repo:
        cur_branch_proc = run_git_fn(work_dir, ['symbolic-ref', '--short', 'HEAD'], env, check=False)
        cur_branch = cur_branch_proc.stdout.strip() if cur_branch_proc.returncode == 0 else ''
        if not cur_branch:
            return {
                'ok': False,
                'status': 'conflict',
                'errorCode': 'detached_head',
                'message': (
                    f"Yerel Git deposu ayrık HEAD (detached HEAD) durumunda. Otomatik yayın için '{branch}' dalına geçin."
                ),
            }
        if cur_branch != branch:
            return {
                'ok': False,
                'status': 'conflict',
                'errorCode': 'wrong_branch',
                'message': (
                    f"Aktif yerel dal '{cur_branch}', ancak otomatik yayın dalı '{branch}' olarak ayarlı. "
                    f"Çalışma dalını '{branch}' dalına birleştirip geçtikten sonra yeniden yayınlayın."
                ),
            }

    def _empty_remote_result():
        ahead_local = 0
        cnt_p = run_git_fn(work_dir, ['rev-list', '--count', 'HEAD'], env, check=False)
        if cnt_p.returncode == 0 and cnt_p.stdout.strip().isdigit():
            ahead_local = int(cnt_p.stdout.strip())
        return {
            'ok': True,
            'remoteExists': False,
            'reconciled': False,
            'action': 'empty_remote',
            'aheadCount': ahead_local,
        }

    remote_ref = (
        f'refs/remotes/origin/{branch}'
        if target_remote == 'origin'
        else f'refs/sby-sync-remote/{branch}'
    )
    fetch_proc = run_git_fn(
        work_dir,
        ['fetch', '--no-tags', target_remote, f'refs/heads/{branch}:{remote_ref}'],
        env,
        check=False,
    )
    if fetch_proc.returncode != 0:
        raw_err = (fetch_proc.stderr or fetch_proc.stdout or '').strip()
        low_err = raw_err.lower()
        if "couldn't find remote ref" in low_err or ('does not appear to be a git repository' in low_err and 'empty' in low_err):
            return _empty_remote_result()
        if 'remote ref' in low_err and 'not found' in low_err:
            return _empty_remote_result()
        status, err_code, friendly = classify_git_error(raw_err, secret_values=secret_values)
        return {
            'ok': False,
            'status': status,
            'errorCode': err_code,
            'message': friendly,
        }

    remote_rev_proc = run_git_fn(work_dir, ['rev-parse', '--verify', remote_ref], env, check=False)
    if remote_rev_proc.returncode != 0:
        return _empty_remote_result()
    remote_hash = remote_rev_proc.stdout.strip()

    local_rev_proc = run_git_fn(work_dir, ['rev-parse', '--verify', 'HEAD'], env, check=False)
    if local_rev_proc.returncode != 0:
        if is_root_repo:
            return {
                'ok': False,
                'status': 'conflict',
                'errorCode': 'empty_local_head',
                'message': 'Yerel kök Git deposunda henüz başlangıç commit bulunmuyor.',
            }
        run_git_fn(work_dir, ['checkout', '-B', branch, remote_ref], env, check=True)
        return {
            'ok': True,
            'remoteExists': True,
            'reconciled': True,
            'action': 'checked_out_remote',
            'remoteHash': remote_hash,
            'aheadCount': 0,
        }

    local_hash = local_rev_proc.stdout.strip()
    if local_hash == remote_hash:
        return {
            'ok': True,
            'remoteExists': True,
            'reconciled': False,
            'action': 'up_to_date',
            'remoteHash': remote_hash,
            'aheadCount': 0,
        }

    # Yerel HEAD uzak dalın atasıysa güvenle fast-forward yap
    is_behind = run_git_fn(
        work_dir, ['merge-base', '--is-ancestor', local_hash, remote_hash], env, check=False
    ).returncode == 0
    if is_behind:
        if is_root_repo:
            ff_proc = run_git_fn(work_dir, ['merge', '--ff-only', remote_ref], env, check=False)
            if ff_proc.returncode != 0:
                return {
                    'ok': False,
                    'status': 'conflict',
                    'errorCode': 'remote_conflict',
                    'message': (
                        'Uzak GitHub deposunda yeni commit\'ler var ve yerel düzenlemelerle çakıştığı için '
                        'otomatik fast-forward yapılamadı. Yerel dosyalarınız korundu.'
                    ),
                }
        else:
            run_git_fn(work_dir, ['checkout', '-B', branch, remote_ref], env, check=True)
        return {
            'ok': True,
            'remoteExists': True,
            'reconciled': True,
            'action': 'fast_forwarded',
            'remoteHash': remote_hash,
            'aheadCount': 0,
        }

    # Uzak dal yerel HEAD'in atasıysa yerel ileridedir, güvenle devam et
    is_ahead = run_git_fn(
        work_dir, ['merge-base', '--is-ancestor', remote_hash, local_hash], env, check=False
    ).returncode == 0
    if is_ahead:
        cnt_proc = run_git_fn(work_dir, ['rev-list', '--count', f'{remote_ref}..HEAD'], env, check=False)
        ahead_count = int(cnt_proc.stdout.strip()) if (cnt_proc.returncode == 0 and cnt_proc.stdout.strip().isdigit()) else 1
        return {
            'ok': True,
            'remoteExists': True,
            'reconciled': False,
            'action': 'local_ahead',
            'remoteHash': remote_hash,
            'aheadCount': ahead_count,
        }

    return {
        'ok': False,
        'status': 'conflict',
        'errorCode': 'remote_conflict',
        'message': (
            'Uzak GitHub deposu ile yerel senkronizasyon geçmişi ayrışmış (çakışma). '
            'Veri kaybını önlemek için otomatik zorla gönderim yapılmadı.'
        ),
    }


def inspect_remote_branch_readonly(
    work_dir,
    branch,
    local_env,
    network_env,
    run_git_fn,
    secret_values=(),
    is_root_repo=False,
    remote_target='origin',
):
    """`dry-run` ve yayın öncesi preflight için `.git/config`, `HEAD`, `index` ve çalışma ağacına
    KESİNLİKLE SIFIR YAZMA ile uzak dal, yetki ve çakışma denetimi yürütür.

    [TESPİT EDİLEN SÜRÜM: V9.12.0] -> [DÜZELTİLEN SÜRÜM: V9.13.0]
    [HATA NEDENİ] `dry_run=True` akışı `reconcile_worktree_with_remote` çağırarak `git fetch`, `merge --ff-only` ve `checkout -B` ile çalışma ağacını ve `.git` referanslarını değiştirebiliyordu.
    [ÇÖZÜM VE ÖNLEM] Yalnızca salt-okunur `git ls-remote` ve yerel nesne/referans sorgularıyla çalışan sıfır-yazma denetim yolu eklendi.
    """
    target_remote = _strip_ctrl(remote_target) or 'origin'
    has_git = bool(work_dir and os.path.isdir(os.path.join(work_dir, '.git')))

    if is_root_repo:
        if not has_git:
            return {
                'ok': False,
                'status': 'error',
                'errorCode': 'no_git_repo',
                'message': 'Kök dizinde .git deposu bulunamadı.',
            }
        cur_branch_proc = run_git_fn(work_dir, ['symbolic-ref', '--short', 'HEAD'], local_env, check=False)
        cur_branch = cur_branch_proc.stdout.strip() if cur_branch_proc.returncode == 0 else ''
        if not cur_branch:
            return {
                'ok': False,
                'status': 'conflict',
                'errorCode': 'detached_head',
                'message': (
                    f"Yerel Git deposu ayrık HEAD (detached HEAD) durumunda. Otomatik yayın için '{branch}' dalına geçin."
                ),
            }
        if cur_branch != branch:
            return {
                'ok': False,
                'status': 'conflict',
                'errorCode': 'wrong_branch',
                'message': (
                    f"Aktif yerel dal '{cur_branch}', ancak otomatik yayın dalı '{branch}' olarak ayarlı. "
                    f"Çalışma dalını '{branch}' dalına birleştirip geçtikten sonra yeniden yayınlayın."
                ),
            }

    ls_work = work_dir if has_git else (os.path.dirname(os.path.abspath(work_dir or '.')) or '.')
    ls_proc = run_git_fn(
        ls_work,
        ['ls-remote', '--heads', target_remote, f'refs/heads/{branch}'],
        network_env,
        check=False,
    )
    if ls_proc.returncode != 0:
        raw_err = (ls_proc.stderr or ls_proc.stdout or '').strip()
        status, err_code, friendly = classify_git_error(raw_err, secret_values=secret_values)
        return {
            'ok': False,
            'status': status,
            'errorCode': err_code,
            'message': friendly,
        }

    remote_hash = ''
    expected_ref = f'refs/heads/{branch}'
    for line in (ls_proc.stdout or '').splitlines():
        parts = line.strip().split('\t', 1)
        if len(parts) == 2 and parts[1].strip() == expected_ref:
            remote_hash = parts[0].strip()
            break

    if not has_git:
        return {
            'ok': True,
            'remoteExists': bool(remote_hash),
            'reconciled': False,
            'action': 'would_init_worktree' if remote_hash else 'empty_remote',
            'remoteHash': remote_hash,
            'aheadCount': 0,
        }

    local_rev_proc = run_git_fn(work_dir, ['rev-parse', '--verify', 'HEAD'], local_env, check=False)
    local_hash = local_rev_proc.stdout.strip() if local_rev_proc.returncode == 0 else ''

    if not remote_hash:
        ahead_local = 0
        if local_hash:
            cnt_p = run_git_fn(work_dir, ['rev-list', '--count', 'HEAD'], local_env, check=False)
            if cnt_p.returncode == 0 and cnt_p.stdout.strip().isdigit():
                ahead_local = int(cnt_p.stdout.strip())
        return {
            'ok': True,
            'remoteExists': False,
            'reconciled': False,
            'action': 'empty_remote',
            'remoteHash': '',
            'aheadCount': ahead_local,
        }

    if not local_hash:
        if is_root_repo:
            return {
                'ok': False,
                'status': 'conflict',
                'errorCode': 'empty_local_head',
                'message': 'Yerel kök Git deposunda henüz başlangıç commit bulunmuyor.',
            }
        return {
            'ok': True,
            'remoteExists': True,
            'reconciled': False,
            'action': 'would_checkout_remote',
            'remoteHash': remote_hash,
            'aheadCount': 0,
        }

    if local_hash == remote_hash:
        return {
            'ok': True,
            'remoteExists': True,
            'reconciled': False,
            'action': 'up_to_date',
            'remoteHash': remote_hash,
            'aheadCount': 0,
        }

    has_remote_obj = run_git_fn(
        work_dir, ['cat-file', '-e', f'{remote_hash}^{{commit}}'], local_env, check=False
    ).returncode == 0
    if has_remote_obj:
        is_behind = run_git_fn(
            work_dir, ['merge-base', '--is-ancestor', local_hash, remote_hash], local_env, check=False
        ).returncode == 0
        if is_behind:
            return {
                'ok': True,
                'remoteExists': True,
                'reconciled': False,
                'action': 'would_fast_forward',
                'remoteHash': remote_hash,
                'aheadCount': 0,
            }
        is_ahead = run_git_fn(
            work_dir, ['merge-base', '--is-ancestor', remote_hash, local_hash], local_env, check=False
        ).returncode == 0
        if is_ahead:
            cnt_p = run_git_fn(work_dir, ['rev-list', '--count', f'{remote_hash}..HEAD'], local_env, check=False)
            ahead_cnt = int(cnt_p.stdout.strip()) if (cnt_p.returncode == 0 and cnt_p.stdout.strip().isdigit()) else 1
            return {
                'ok': True,
                'remoteExists': True,
                'reconciled': False,
                'action': 'local_ahead',
                'remoteHash': remote_hash,
                'aheadCount': ahead_cnt,
            }
        return {
            'ok': False,
            'status': 'conflict',
            'errorCode': 'remote_conflict',
            'message': (
                'Uzak GitHub deposu ile yerel senkronizasyon geçmişi ayrışmış (çakışma). '
                'Veri kaybını önlemek için otomatik zorla gönderim yapılmadı.'
            ),
        }

    # Uzak daldaki yeni commit henüz yerel nesne veritabanında yok:
    # Yerel HEAD zaten takip edilen uzak referansın önündeyse kesin ayrışma (conflict) vardır.
    for track_ref in (f'refs/sby-sync-remote/{branch}', f'refs/remotes/origin/{branch}'):
        trk_proc = run_git_fn(work_dir, ['rev-parse', '--verify', '--quiet', track_ref], local_env, check=False)
        if trk_proc.returncode == 0 and trk_proc.stdout.strip():
            trk_sha = trk_proc.stdout.strip()
            if trk_sha != local_hash:
                ahead_trk = run_git_fn(
                    work_dir, ['rev-list', '--count', f'{trk_sha}..HEAD'], local_env, check=False
                )
                if ahead_trk.returncode == 0 and ahead_trk.stdout.strip().isdigit() and int(ahead_trk.stdout.strip()) > 0:
                    return {
                        'ok': False,
                        'status': 'conflict',
                        'errorCode': 'remote_conflict',
                        'message': (
                            'Uzak GitHub deposunda henüz çekilmemiş yeni commit\'ler ve yerelde gönderilmemiş '
                            'commit\'ler birlikte bulunuyor (geçmiş ayrışması). Önce uzak geçmişle uzlaştırın.'
                        ),
                    }
            break

    return {
        'ok': True,
        'remoteExists': True,
        'reconciled': False,
        'action': 'remote_ahead_unfetched',
        'remoteHash': remote_hash,
        'aheadCount': 0,
    }


def _read_local_git_config_map(repo_dir, env=None):
    git_env = env or {
        'PATH': os.environ.get('PATH', '/usr/local/bin:/usr/bin:/bin'),
        'LANG': 'C.UTF-8',
        'LC_ALL': 'C.UTF-8',
    }
    proc = subprocess.run(
        ['git', '-C', repo_dir, 'config', '--local', '--list'],
        env=git_env,
        capture_output=True,
        text=True,
        timeout=5,
        check=False,
    )
    cfg_map = {}
    if proc.returncode == 0:
        for line in proc.stdout.splitlines():
            if '=' in line:
                k, v = line.split('=', 1)
                cfg_map[k.strip().lower()] = v.strip()
    return cfg_map


def apply_protective_local_git_config(repo_dir, env=None, include_low_ram=True):
    """Koruyucu yerel Git ayarlarını (pull.ff, fetch.prune, fsckObjects, histogram) ve düşük bellek profilini idempotent uygular."""
    git_dir = os.path.join(repo_dir, '.git')
    if not os.path.isdir(git_dir):
        return {'ok': False, 'applied': [], 'error': '.git dizini bulunamadı.'}

    git_env = env or {
        'PATH': os.environ.get('PATH', '/usr/local/bin:/usr/bin:/bin'),
        'LANG': 'C.UTF-8',
        'LC_ALL': 'C.UTF-8',
    }
    current = _read_local_git_config_map(repo_dir, env=git_env)
    targets = list(PROTECTIVE_LOCAL_GIT_CONFIG)
    if include_low_ram:
        targets.extend(LOW_RAM_LOCAL_GIT_CONFIG)

    applied = []
    for key, val in targets:
        if current.get(key.lower(), '').lower() == val.lower():
            continue
        proc = subprocess.run(
            ['git', '-C', repo_dir, 'config', '--local', key, val],
            env=git_env,
            capture_output=True,
            text=True,
            timeout=5,
            check=False,
        )
        if proc.returncode != 0:
            return {'ok': False, 'applied': applied, 'error': f'{key} ayarlanamadı.'}
        applied.append(f'{key}={val}')

    return {'ok': True, 'applied': applied}


def _is_valid_ed25519_pub_file(candidate_path, repo_dir=None):
    """Ortak anahtar dosyasının proje dışında, sembolik bağlantısız ve geçerli ed25519 `.pub` olduğunu doğrular."""
    cleaned = _strip_ctrl(candidate_path)
    if not cleaned:
        return ''
    expanded = os.path.expanduser(cleaned)
    if not expanded.endswith('.pub'):
        return ''
    if os.path.islink(expanded) or not os.path.isfile(expanded):
        return ''
    real_p = os.path.realpath(expanded)
    if repo_dir:
        repo_real = os.path.realpath(repo_dir)
        if real_p == repo_real or real_p.startswith(repo_real + os.sep):
            return ''
    try:
        with open(real_p, 'r', encoding='utf-8', errors='replace') as f:
            first_line = f.readline(4096).strip()
    except OSError:
        return ''
    if not first_line.startswith(SSH_ED25519_PUB_PREFIX):
        return ''
    return real_p


def discover_ssh_signing_pub_key(repo_dir=None, cfg=None, env=None):
    """Yalnızca açıkça tanımlanmış SSH imzalama ortak anahtarını (`.pub`) tespit eder.

    [TESPİT EDİLEN SÜRÜM: V9.12.0] -> [DÜZELTİLEN SÜRÜM: V9.13.0]
    [HATA NEDENİ] Depo Deploy Key (`cfg['ssh_key_path']`) ve rastgele `~/.ssh/id_ed25519.pub` otomatik commit signing key olarak seçilip `.git/config` dosyasına yazılıyordu.
    [ÇÖZÜM VE ÖNLEM] Yalnız `GITHUB_SYNC_SSH_SIGNING_KEY` veya kullanıcının `.git/config` içine açıkça tanımladığı `gpg.format=ssh` + `user.signingkey` okunur; Deploy Key ASLA imzalama anahtarı yapılmaz.
    """
    src_env = env if isinstance(env, dict) else os.environ
    candidates = []

    env_sign_key = _strip_ctrl(
        src_env.get('GITHUB_SYNC_SSH_SIGNING_KEY', '') or os.environ.get('GITHUB_SYNC_SSH_SIGNING_KEY', '')
    )
    if env_sign_key:
        candidates.append(env_sign_key)

    if repo_dir and os.path.isdir(os.path.join(repo_dir, '.git')):
        local_cfg = _read_local_git_config_map(repo_dir, env=env)
        if local_cfg.get('gpg.format', '').lower() == 'ssh':
            existing_sk = local_cfg.get('user.signingkey', '')
            if existing_sk:
                candidates.append(existing_sk)

    for cand in candidates:
        valid = _is_valid_ed25519_pub_file(cand, repo_dir=repo_dir)
        if valid:
            return valid
    return ''


def test_ssh_signing_noninteractive(pub_key_path, env=None):
    """`ssh-keygen -Y sign` ile anahtarın etkileşimsiz (parola/TTY donması olmadan) imzalama yapabildiğini sınar."""
    if not pub_key_path or not shutil.which('ssh-keygen'):
        return False, 'ssh_keygen_missing'

    probe_env = {
        'PATH': (env or os.environ).get('PATH', '/usr/local/bin:/usr/bin:/bin'),
        'LANG': 'C.UTF-8',
        'LC_ALL': 'C.UTF-8',
        'SSH_ASKPASS': '',
        'SSH_ASKPASS_REQUIRE': 'never',
        'DISPLAY': '',
    }
    for key in ('HOME', 'USER', 'SSH_AUTH_SOCK'):
        val = (env or {}).get(key) if isinstance(env, dict) else None
        if val is None:
            val = os.environ.get(key)
        if val:
            probe_env[key] = val

    try:
        proc = subprocess.run(
            ['ssh-keygen', '-Y', 'sign', '-n', 'git', '-f', pub_key_path],
            input=b'sby-ssh-signing-probe\n',
            env=probe_env,
            capture_output=True,
            timeout=5,
            start_new_session=True,
            check=False,
        )
    except subprocess.TimeoutExpired:
        return False, 'timeout'
    except OSError:
        return False, 'exec_error'

    if proc.returncode == 0 and b'-----BEGIN SSH SIGNATURE-----' in proc.stdout:
        return True, 'ok'
    return False, 'locked_or_unavailable'


def configure_ssh_signing(repo_dir, cfg=None, env=None, read_only=True, probe=False):
    """Yerel Git SSH imzalama durumunu `.git/config` mutasyonu ve `/status` alt süreci olmadan denetler.

    [TESPİT EDİLEN SÜRÜM: V9.12.0] -> [DÜZELTİLEN SÜRÜM: V9.13.0]
    [HATA NEDENİ] Deploy Key (`ssh_key_path`) otomatik `user.signingkey` olarak `.git/config`'e kalıcı yazılıyor ve her `/status` isteğinde senkron `ssh-keygen -Y sign` çalıştırılıyordu.
    [ÇÖZÜM VE ÖNLEM] `.git/config` içine Deploy Key veya otomatik `user.signingkey` yazımı tamamen kaldırıldı; `read_only=True` iken yalnız salt-okunur ayar denetimi yapılır ve `ssh-keygen` yalnızca `probe=True` ile açık imzalama hazır-olma kontrolünde çalışır.
    """
    if not repo_dir or not os.path.isdir(os.path.join(repo_dir, '.git')):
        return {
            'active': False,
            'status': 'no_repo',
            'keyName': '',
            'probed': False,
            'message': 'Yerel .git deposu bulunamadı.',
        }

    local_cfg = _read_local_git_config_map(repo_dir, env=env)
    signing_configured = (
        local_cfg.get('gpg.format', '').lower() == 'ssh'
        and local_cfg.get('commit.gpgsign', '').lower() == 'true'
        and bool(local_cfg.get('user.signingkey', ''))
    )
    pub_path = discover_ssh_signing_pub_key(repo_dir=repo_dir, cfg=None, env=env)
    if not signing_configured or not pub_path:
        return {
            'active': False,
            'status': 'not_configured',
            'keyName': os.path.basename(pub_path) if pub_path else '',
            'probed': False,
            'message': 'SSH commit/etiket imzalama yapılandırılmadı (imzasız güvenli akış aktif).',
        }

    key_name = os.path.basename(pub_path)
    if read_only and not probe:
        return {
            'active': True,
            'status': 'configured',
            'keyName': key_name,
            'probed': False,
            'message': f'Yerel SSH commit/etiket imzalama yapılandırılmış ({key_name}).',
        }

    if probe:
        can_sign, probe_reason = test_ssh_signing_noninteractive(pub_path, env=env)
        if not can_sign:
            return {
                'active': False,
                'status': 'locked_fallback',
                'reason': probe_reason,
                'keyName': key_name,
                'probed': True,
                'message': (
                    f'SSH imzalama anahtarı ({key_name}) etkileşimsiz imzalama için hazır değil ({probe_reason}); '
                    'tek-tık yayın dondurulmadan zarif geri dönüşle imzasız sürer.'
                ),
            }

    return {
        'active': True,
        'status': 'active',
        'keyName': key_name,
        'probed': bool(probe),
        'message': f'SSH commit/etiket imzalama etkin ({key_name}).',
    }


def parse_github_owner_repo(repo_url):
    """GitHub depo URL'sinden `(owner, repo)` ikilisini güvenli biçimde ayrıştırır."""
    public_url = derive_public_repo_url(repo_url)
    if not public_url:
        return '', ''
    try:
        parsed = urlparse(public_url)
    except ValueError:
        return '', ''
    if (parsed.hostname or '').lower() != 'github.com':
        return '', ''
    parts = [seg for seg in (parsed.path or '').strip('/').split('/') if seg]
    if len(parts) < 2:
        return '', ''
    owner, repo = parts[0], parts[1]
    if repo.endswith('.git'):
        repo = repo[:-4]
    if not re.match(r'^[A-Za-z0-9._-]{1,100}$', owner) or not re.match(r'^[A-Za-z0-9._-]{1,100}$', repo):
        return '', ''
    return owner, repo


def _is_allowed_github_api_base(api_base):
    cleaned = _strip_ctrl(api_base).rstrip('/')
    try:
        parsed = urlparse(cleaned)
    except ValueError:
        return False, ''
    scheme = (parsed.scheme or '').lower()
    host = (parsed.hostname or '').lower()
    if scheme == 'https' and host == 'api.github.com':
        return True, cleaned
    if scheme == 'http' and host in ('127.0.0.1', 'localhost', '::1', '[::1]'):
        return True, cleaned
    return False, ''


def _build_safe_branch_protection_payload(existing_data):
    """Mevcut GitHub dal koruma kurallarını ezmeden yalnızca gerekli güvenlik ayarlarını birleştirir.

    [TESPİT EDİLEN SÜRÜM: V9.12.0] -> [DÜZELTİLEN SÜRÜM: V9.13.0]
    [HATA NEDENİ] Sabit şablonla `PUT /branches/main/protection` çağrısı mevcut PR onay kurallarını, `enforce_admins` ayarını, diğer zorunlu CI kontrollerini ve kısıtlamaları silebiliyordu.
    [ÇÖZÜM VE ÖNLEM] Mevcut GET yanıtındaki aktif kurallar (status checks, PR reviews, enforce_admins, restrictions, linear history vb.) korunarak yalnızca `verify` bağlamı ve force-push/silme engeli birleştirilir.
    """
    existing = existing_data if isinstance(existing_data, dict) else {}

    existing_rsc = existing.get('required_status_checks') if isinstance(existing.get('required_status_checks'), dict) else {}
    existing_contexts = [str(c) for c in (existing_rsc.get('contexts') or []) if str(c).strip()]
    for chk in (existing_rsc.get('checks') or []):
        if isinstance(chk, dict) and str(chk.get('context') or '').strip():
            ctx_name = str(chk['context']).strip()
            if ctx_name not in existing_contexts:
                existing_contexts.append(ctx_name)
    if REQUIRED_CI_CHECK_CONTEXT not in existing_contexts:
        existing_contexts.append(REQUIRED_CI_CHECK_CONTEXT)
    strict_val = bool(existing_rsc.get('strict', True))

    enforce_admins_obj = existing.get('enforce_admins')
    enforce_admins_val = bool(enforce_admins_obj.get('enabled', False)) if isinstance(enforce_admins_obj, dict) else False

    reviews_payload = None
    existing_reviews = existing.get('required_pull_request_reviews')
    if isinstance(existing_reviews, dict):
        reviews_payload = {
            'dismiss_stale_reviews': bool(existing_reviews.get('dismiss_stale_reviews', False)),
            'require_code_owner_reviews': bool(existing_reviews.get('require_code_owner_reviews', False)),
            'required_approving_review_count': int(existing_reviews.get('required_approving_review_count') or 0),
        }
        if 'require_last_push_approval' in existing_reviews:
            reviews_payload['require_last_push_approval'] = bool(existing_reviews['require_last_push_approval'])
        dism = existing_reviews.get('dismissal_restrictions')
        if isinstance(dism, dict):
            reviews_payload['dismissal_restrictions'] = {
                'users': [u.get('login') for u in (dism.get('users') or []) if isinstance(u, dict) and u.get('login')],
                'teams': [t.get('slug') for t in (dism.get('teams') or []) if isinstance(t, dict) and t.get('slug')],
                'apps': [a.get('slug') for a in (dism.get('apps') or []) if isinstance(a, dict) and a.get('slug')],
            }
        bypass = existing_reviews.get('bypass_pull_request_allowances')
        if isinstance(bypass, dict):
            reviews_payload['bypass_pull_request_allowances'] = {
                'users': [u.get('login') for u in (bypass.get('users') or []) if isinstance(u, dict) and u.get('login')],
                'teams': [t.get('slug') for t in (bypass.get('teams') or []) if isinstance(t, dict) and t.get('slug')],
                'apps': [a.get('slug') for a in (bypass.get('apps') or []) if isinstance(a, dict) and a.get('slug')],
            }

    restrictions_payload = None
    existing_restr = existing.get('restrictions')
    if isinstance(existing_restr, dict):
        restrictions_payload = {
            'users': [u.get('login') for u in (existing_restr.get('users') or []) if isinstance(u, dict) and u.get('login')],
            'teams': [t.get('slug') for t in (existing_restr.get('teams') or []) if isinstance(t, dict) and t.get('slug')],
            'apps': [a.get('slug') for a in (existing_restr.get('apps') or []) if isinstance(a, dict) and a.get('slug')],
        }

    payload = {
        'required_status_checks': {
            'strict': strict_val,
            'contexts': existing_contexts,
        },
        'enforce_admins': enforce_admins_val,
        'required_pull_request_reviews': reviews_payload,
        'restrictions': restrictions_payload,
        'allow_force_pushes': False,
        'allow_deletions': False,
    }
    for opt_bool_key in (
        'required_linear_history',
        'required_conversation_resolution',
        'lock_branch',
        'allow_fork_syncing',
        'block_creations',
    ):
        opt_obj = existing.get(opt_bool_key)
        if isinstance(opt_obj, dict) and 'enabled' in opt_obj:
            payload[opt_bool_key] = bool(opt_obj['enabled'])
    return payload


def sync_github_repo_protection(
    root_dir,
    branch='main',
    env_file=None,
    dry_run=False,
    api_base='https://api.github.com',
    timeout=8,
):
    """GitHub `main` dal korumasını (force-push kapalı + zorunlu `CI / verify`, mevcut kuralları koruyarak) ve `v*` etiket korumasını manuel kurulum/CLI üzerinden idempotent denetler ve uygular."""
    ok_base, safe_base = _is_allowed_github_api_base(api_base)
    if not ok_base:
        return {
            'ok': True,
            'nonBlocking': True,
            'status': 'skipped',
            'message': 'Geçersiz GitHub API taban adresi; depo koruma denetimi atlandı (yayın etkilenmedi).',
        }

    # Döngüsel içe aktarmayı önlemek için yerel içe aktarma
    from automation_config import build_flat_env_overlay

    file_env, _ = build_flat_env_overlay(root_dir=root_dir, env_file=env_file)
    gh_token = resolve_git_auth_token(file_env)
    repo_info = discover_local_git_repo(root_dir)
    branch_name = _strip_ctrl(branch) or repo_info.get('branch') or 'main'
    remote_url = _strip_ctrl(
        os.environ.get('GITHUB_SYNC_REMOTE_URL', '')
        or file_env.get('GITHUB_SYNC_REMOTE_URL', '')
        or repo_info.get('remoteUrl', '')
        or DEFAULT_REMOTE_URL
    )
    owner, repo = parse_github_owner_repo(remote_url)
    if not owner or not repo:
        return {
            'ok': True,
            'nonBlocking': True,
            'status': 'skipped',
            'message': 'GitHub depo sahibi/adı çözümlenemedi; depo koruma kontrolü atlandı.',
        }

    if not gh_token:
        return {
            'ok': True,
            'nonBlocking': True,
            'status': 'skipped',
            'repo': f'{owner}/{repo}',
            'branch': branch_name,
            'message': (
                f'GitHub API belirteci tanımlı değil; {owner}/{repo} depo koruma kontrolü atlandı '
                '(GitHub Settings > Branches / Rulesets üzerinden doğrulanabilir; yayın etkilenmedi).'
            ),
        }

    headers = {
        'Accept': 'application/vnd.github+json',
        'Authorization': f'Bearer {gh_token}',
        'X-GitHub-Api-Version': '2022-11-28',
        'User-Agent': 'SalihBeratYercel-Repo-Bridge/1.0',
    }
    secret_vals = (gh_token,)

    parsed_base = urlparse(safe_base)
    is_loopback_api = (parsed_base.hostname or '').lower() in ('127.0.0.1', 'localhost', '::1', '[::1]')
    api_opener = build_opener(ProxyHandler({})) if is_loopback_api else None

    def _api_call(method, path, payload=None):
        url = f'{safe_base}{path}'
        req_headers = dict(headers)
        data = None
        if payload is not None:
            data = json.dumps(payload, ensure_ascii=False).encode('utf-8')
            req_headers['Content-Type'] = 'application/json; charset=utf-8'
        req = Request(url, data=data, headers=req_headers, method=method)
        try:
            open_fn = api_opener.open if api_opener is not None else urlopen
            with open_fn(req, timeout=timeout) as resp:
                raw = resp.read(262144).decode('utf-8', errors='replace')
                parsed = json.loads(raw) if raw.strip() else {}
                return getattr(resp, 'status', 200), parsed, ''
        except HTTPError as exc:
            err_body = ''
            try:
                err_body = sanitize_git_output(exc.read(512).decode('utf-8', errors='replace'), secret_values=secret_vals)
            except Exception:
                pass
            finally:
                try:
                    exc.close()
                except Exception:
                    pass
            return exc.code, {}, err_body
        except (URLError, TimeoutError, OSError) as exc:
            return 0, {}, sanitize_git_output(str(exc), secret_values=secret_vals)

    # 1. Dal koruması (`main`: force-push kapalı, silme kapalı, zorunlu CI / verify — mevcut kurallar korunur)
    branch_path = f'/repos/{owner}/{repo}/branches/{branch_name}/protection'
    b_code, b_data, b_err = _api_call('GET', branch_path)
    if b_code == 0:
        return {
            'ok': True,
            'nonBlocking': True,
            'status': 'offline',
            'repo': f'{owner}/{repo}',
            'branch': branch_name,
            'message': f'GitHub API erişilemedi (çevrimdışı); depo koruma denetimi atlandı ({b_err}). Yayın etkilenmedi.',
        }
    if b_code in (401, 403):
        return {
            'ok': True,
            'nonBlocking': True,
            'status': 'insufficient_permission',
            'repo': f'{owner}/{repo}',
            'branch': branch_name,
            'message': (
                f'Belirteçte depo yönetimi (Administration: write) yetkisi yok (HTTP {b_code}); '
                'depo koruma kuralları GitHub UI üzerinden tek seferlik doğrulanabilir. Yayın etkilenmedi.'
            ),
        }

    branch_already_ok = False
    if b_code == 200 and isinstance(b_data, dict):
        force_ok = not bool(((b_data.get('allow_force_pushes') or {}).get('enabled', True)))
        del_ok = not bool(((b_data.get('allow_deletions') or {}).get('enabled', True)))
        rsc = b_data.get('required_status_checks') or {}
        ctxs = set(rsc.get('contexts') or []) | {
            str(c.get('context') or '') for c in (rsc.get('checks') or []) if isinstance(c, dict)
        }
        check_ok = REQUIRED_CI_CHECK_CONTEXT in ctxs
        branch_already_ok = bool(force_ok and del_ok and check_ok)

    if branch_already_ok:
        branch_status = 'already_protected'
    elif dry_run:
        branch_status = 'would_apply'
    else:
        desired_branch_payload = _build_safe_branch_protection_payload(b_data if b_code == 200 else None)
        put_code, _, _ = _api_call('PUT', branch_path, payload=desired_branch_payload)
        if put_code in (200, 201):
            branch_status = 'applied'
        elif put_code in (401, 403, 404, 422):
            branch_status = 'insufficient_permission'
        else:
            branch_status = 'error'

    # 2. Etiket koruması (`v*` silme ve zorla güncelleme engeli — Repository Ruleset)
    # [TESPİT EDİLEN SÜRÜM: V9.12.0] -> [DÜZELTİLEN SÜRÜM: V9.13.0]
    # [HATA NEDENİ] `existing_ruleset_id` yalnızca `tag_already_ok=True` dalında atanıp bir sonraki `if tag_already_ok:` tarafından atlandığı için `if existing_ruleset_id:` PUT dalı erişilemez ölü koddu.
    # [ÇÖZÜM VE ÖNLEM] Aynı adlı (`TAG_RULESET_NAME`) pasif veya eksik kurallı ruleset tespit edildiğinde `existing_ruleset_id` kaydedilip `PUT` ile idempotent güncellenir.
    rulesets_path = f'/repos/{owner}/{repo}/rulesets'
    r_code, r_data, _ = _api_call('GET', rulesets_path)
    tag_already_ok = False
    existing_ruleset_id = None
    if r_code == 200 and isinstance(r_data, list):
        for rs in r_data:
            if not isinstance(rs, dict) or rs.get('target') != 'tag':
                continue
            is_active = rs.get('enforcement') == 'active'
            cond_inc = (((rs.get('conditions') or {}).get('ref_name') or {}).get('include') or [])
            covers_v = ('refs/tags/v*' in cond_inc) or ('~ALL' in cond_inc)
            rules_list = rs.get('rules')
            if isinstance(rules_list, list):
                rule_types = {r.get('type') for r in rules_list if isinstance(r, dict)}
                rules_complete = {'deletion', 'update'}.issubset(rule_types)
            else:
                # GitHub liste yanıtı `rules` alanını atlayabilir; aynı isimli aktif ruleset'i sağlam say
                rules_complete = True

            if rs.get('name') == TAG_RULESET_NAME:
                existing_ruleset_id = rs.get('id')
                # Liste yanıtı conditions/rules içermiyorsa yalnız enforcement=='active' koşulunu doğrula
                cond_ok = covers_v if cond_inc else True
                if is_active and cond_ok and rules_complete:
                    tag_already_ok = True
                break
            if is_active and covers_v and rules_complete:
                tag_already_ok = True
                break

    if tag_already_ok:
        tag_status = 'already_protected'
    elif r_code in (401, 403, 404):
        tag_status = 'insufficient_permission'
    elif dry_run:
        tag_status = 'would_apply'
    else:
        desired_tag_ruleset = {
            'name': TAG_RULESET_NAME,
            'target': 'tag',
            'enforcement': 'active',
            'conditions': {
                'ref_name': {
                    'include': ['refs/tags/v*'],
                    'exclude': [],
                },
            },
            'rules': [
                {'type': 'deletion'},
                {'type': 'update'},
            ],
        }
        if existing_ruleset_id:
            t_code, _, _ = _api_call('PUT', f'{rulesets_path}/{existing_ruleset_id}', payload=desired_tag_ruleset)
        else:
            t_code, _, _ = _api_call('POST', rulesets_path, payload=desired_tag_ruleset)
        if t_code in (200, 201):
            tag_status = 'applied'
        elif t_code in (401, 403, 404, 422):
            tag_status = 'insufficient_permission'
        else:
            tag_status = 'error'

    if branch_status == 'already_protected' and tag_status == 'already_protected':
        overall = 'already_protected'
    elif dry_run:
        overall = 'dry_run'
    elif 'applied' in (branch_status, tag_status):
        overall = 'applied'
    elif 'insufficient_permission' in (branch_status, tag_status):
        overall = 'insufficient_permission'
    else:
        overall = 'partial'

    return {
        'ok': True,
        'nonBlocking': True,
        'status': overall,
        'repo': f'{owner}/{repo}',
        'branch': branch_name,
        'branchProtection': branch_status,
        'tagProtection': tag_status,
        'message': (
            f'Depo koruma durumu ({owner}/{repo}): dal={branch_status}, v* etiket={tag_status} '
            '(non-blocking; yayın akışını engellemez).'
        ),
    }


def install_local_repo_hooks(root_dir, sync_script_path=None, sync_mode='project', cfg=None):
    """Depoda takip edilen taşınabilir `.githooks/` kancalarını, koruyucu yerel Git ayarlarını ve SSH imzalamayı idempotent etkinleştirir.

    [TESPİT EDİLEN SÜRÜM: V9.9.1] -> [DÜZELTİLEN SÜRÜM: V9.10.0]
    [HATA NEDENİ] Eski kurulum `.git/hooks/` altına sabit makine yolu içeren takip edilmeyen kancalar yazdığı için farklı makine veya çatallamalarda kırılıyordu.
    [ÇÖZÜM VE ÖNLEM] Taşınabilir `.githooks/{pre-commit,commit-msg,pre-push}` dosyalarına `0755` izni verilir, `git config --local core.hooksPath .githooks`, 5 koruyucu Git ayarı ve etkileşimsiz SSH imzalama idempotent uygulanır.
    """
    git_dir = os.path.join(root_dir, '.git')
    if not os.path.isdir(git_dir):
        return False

    portable_dir = os.path.join(root_dir, '.githooks')
    os.makedirs(portable_dir, exist_ok=True)
    hook_specs = (
        (
            'pre-commit',
            '#!/usr/bin/env bash\n'
            'set -euo pipefail\n'
            'ROOT="$(git rev-parse --show-toplevel)"\n'
            f'exec python3 "$ROOT/github_sync.py" --scan-staged --mode {shlex.quote(sync_mode)} --work-dir "$ROOT"\n',
        ),
        (
            'commit-msg',
            '#!/usr/bin/env sh\n'
            'set -eu\n'
            'ROOT="$(git rev-parse --show-toplevel)"\n'
            'exec python3 "$ROOT/github_sync.py" --scan-commit-msg "$1" --work-dir "$ROOT"\n',
        ),
        (
            'pre-push',
            '#!/usr/bin/env bash\n'
            'set -euo pipefail\n'
            'ROOT="$(git rev-parse --show-toplevel)"\n'
            f'exec python3 "$ROOT/github_sync.py" --scan-push --mode {shlex.quote(sync_mode)} --work-dir "$ROOT"\n',
        ),
    )
    for hook_name, fallback_content in hook_specs:
        hook_path = os.path.join(portable_dir, hook_name)
        if not os.path.isfile(hook_path) or os.path.islink(hook_path):
            with open(hook_path, 'w', encoding='utf-8') as f:
                f.write(fallback_content)
        os.chmod(hook_path, 0o755)

    # Eski sabit yollu yetim .git/hooks/{pre-commit,commit-msg,pre-push} kancalarını temizle (.sample korunur)
    legacy_hooks_dir = os.path.join(git_dir, 'hooks')
    if os.path.isdir(legacy_hooks_dir):
        for hook_name, _ in hook_specs:
            legacy_path = os.path.join(legacy_hooks_dir, hook_name)
            if os.path.isfile(legacy_path) and not os.path.islink(legacy_path):
                try:
                    with open(legacy_path, 'r', encoding='utf-8', errors='replace') as f:
                        body = f.read(4096)
                    if 'github_sync.py' in body:
                        os.unlink(legacy_path)
                except OSError:
                    pass

    base_env = {
        'PATH': os.environ.get('PATH', '/usr/local/bin:/usr/bin:/bin'),
        'LANG': 'C.UTF-8',
        'LC_ALL': 'C.UTF-8',
    }
    try:
        proc = subprocess.run(
            ['git', '-C', root_dir, 'config', '--local', 'core.hooksPath', '.githooks'],
            env=base_env,
            capture_output=True,
            text=True,
            timeout=10,
            check=False,
        )
    except (OSError, subprocess.TimeoutExpired):
        return False
    if proc.returncode != 0:
        return False

    prot_res = apply_protective_local_git_config(root_dir, env=base_env, include_low_ram=True)
    return bool(prot_res.get('ok'))


REPO_METADATA_VERSION_RE = re.compile(r'\b([Vv])(\d+\.\d+\.\d+)\b')
MAX_REPO_DESCRIPTION_LEN = 350


def _build_target_repo_description(existing_desc, version, description_template=''):
    """GitHub depo `About / Description` metni için hedef sürüm açıklamasını üretir.

    Öncelik:
    1. `description_template` tanımlıysa `{version}` yer tutucusunu aktif sürümle doldurur.
    2. Mevcut `description` içinde `V1.2.3` / `v1.2.3` sürüm ibaresi varsa öneki koruyarak günceller.
    3. İkisi de yoksa mevcut açıklamaya dokunmadan `None` döndürür (non-destructive).
    """
    clean_ver = _strip_ctrl(version)
    if not clean_ver:
        return None
    tmpl = _strip_ctrl(description_template)
    if tmpl:
        rendered = tmpl.replace('{version}', clean_ver).replace('{VERSION}', clean_ver)
        return _strip_ctrl(rendered)[:MAX_REPO_DESCRIPTION_LEN]
    cur = _strip_ctrl(existing_desc)
    if not cur:
        return None
    if not REPO_METADATA_VERSION_RE.search(cur):
        return None
    ver_digits = clean_ver[1:] if clean_ver[:1] in ('V', 'v') else clean_ver

    def _replace_ver(match):
        prefix = match.group(1)
        return f'{prefix}{ver_digits}'

    updated = REPO_METADATA_VERSION_RE.sub(_replace_ver, cur)
    return _strip_ctrl(updated)[:MAX_REPO_DESCRIPTION_LEN]


def sync_github_repo_metadata(
    root_dir,
    version='',
    description_template='',
    env_file=None,
    dry_run=False,
    api_base='https://api.github.com',
    timeout=8,
    remote_url_override='',
):
    """GitHub deposunun `About / Description` meta verisini idempotent ve fail-safe senkronize eder.

    - Yalnızca `https://api.github.com` veya yerel loopback (`127.0.0.1` / `localhost` / `::1`) kabul eder.
    - Mevcut açıklamada sürüm ibaresi varsa veya `description_template` tanımlıysa `PATCH /repos/{owner}/{repo}` uygular.
    - Açıklama zaten eşitse gereksiz `PATCH` atmaz (`already_synced`).
    - Token eksikliği, yetersiz izin (`401`/`403`) veya ağ hatası durumunda sessizce yutmak yerine
      açık Türkçe durum nesnesi döndürür (`nonBlocking=True`, sıfır sır sızıntısı).
    """
    ok_base, safe_base = _is_allowed_github_api_base(api_base)
    if not ok_base:
        return {
            'ok': True,
            'nonBlocking': True,
            'status': 'skipped',
            'wouldUpdate': False,
            'updated': False,
            'message': 'Geçersiz GitHub API taban adresi; depo açıklama senkronizasyonu atlandı.',
        }

    from automation_config import build_flat_env_overlay

    file_env, _ = build_flat_env_overlay(root_dir=root_dir, env_file=env_file)
    gh_token = resolve_git_auth_token(file_env)
    repo_info = discover_local_git_repo(root_dir)
    remote_url = _strip_ctrl(
        remote_url_override
        or os.environ.get('GITHUB_SYNC_REMOTE_URL', '')
        or file_env.get('GITHUB_SYNC_REMOTE_URL', '')
        or repo_info.get('remoteUrl', '')
        or DEFAULT_REMOTE_URL
    )
    owner, repo = parse_github_owner_repo(remote_url)
    if not owner or not repo:
        return {
            'ok': True,
            'nonBlocking': True,
            'status': 'skipped',
            'wouldUpdate': False,
            'updated': False,
            'message': 'GitHub depo sahibi/adı çözümlenemedi; depo açıklama senkronizasyonu atlandı.',
        }

    eff_template = _strip_ctrl(
        description_template
        or os.environ.get('GITHUB_REPO_DESCRIPTION_TEMPLATE', '')
        or file_env.get('GITHUB_REPO_DESCRIPTION_TEMPLATE', '')
    )

    if not gh_token:
        return {
            'ok': True,
            'nonBlocking': True,
            'status': 'skipped',
            'repo': f'{owner}/{repo}',
            'wouldUpdate': False,
            'updated': False,
            'message': (
                f'GitHub API belirteci tanımlı değil; {owner}/{repo} About/Description meta verisi '
                'kontrol edilemedi (yayın etkilenmedi).'
            ),
        }

    headers = {
        'Accept': 'application/vnd.github+json',
        'Authorization': f'Bearer {gh_token}',
        'X-GitHub-Api-Version': '2022-11-28',
        'User-Agent': 'SalihBeratYercel-Repo-Bridge/1.0',
    }
    secret_vals = (gh_token,)

    parsed_base = urlparse(safe_base)
    is_loopback_api = (parsed_base.hostname or '').lower() in ('127.0.0.1', 'localhost', '::1', '[::1]')
    api_opener = build_opener(ProxyHandler({})) if is_loopback_api else None

    def _api_call(method, path, payload=None):
        url = f'{safe_base}{path}'
        req_headers = dict(headers)
        data = None
        if payload is not None:
            data = json.dumps(payload, ensure_ascii=False).encode('utf-8')
            req_headers['Content-Type'] = 'application/json; charset=utf-8'
        req = Request(url, data=data, headers=req_headers, method=method)
        try:
            open_fn = api_opener.open if api_opener is not None else urlopen
            with open_fn(req, timeout=timeout) as resp:
                raw = resp.read(262144).decode('utf-8', errors='replace')
                parsed = json.loads(raw) if raw.strip() else {}
                return getattr(resp, 'status', 200), parsed, ''
        except HTTPError as exc:
            err_body = ''
            try:
                err_body = sanitize_git_output(exc.read(512).decode('utf-8', errors='replace'), secret_values=secret_vals)
            except Exception:
                pass
            finally:
                try:
                    exc.close()
                except Exception:
                    pass
            return exc.code, {}, err_body
        except (URLError, TimeoutError, OSError) as exc:
            return 0, {}, sanitize_git_output(str(exc), secret_values=secret_vals)

    repo_path = f'/repos/{owner}/{repo}'
    g_code, g_data, g_err = _api_call('GET', repo_path)
    if g_code == 0:
        return {
            'ok': True,
            'nonBlocking': True,
            'status': 'offline',
            'repo': f'{owner}/{repo}',
            'wouldUpdate': False,
            'updated': False,
            'message': f'GitHub API erişilemedi (çevrimdışı); depo açıklaması eşitlenemedi ({g_err}).',
        }
    if g_code in (401, 403):
        return {
            'ok': True,
            'nonBlocking': True,
            'status': 'insufficient_permission',
            'repo': f'{owner}/{repo}',
            'httpStatus': g_code,
            'wouldUpdate': False,
            'updated': False,
            'message': (
                f'GitHub belirteci depo meta verisini okuyamadı (HTTP {g_code}); '
                'About/Description eşitlemesi için token iznini (Administration: write / repo) kontrol edin.'
            ),
        }
    if g_code == 404:
        return {
            'ok': True,
            'nonBlocking': True,
            'status': 'repo_not_found',
            'repo': f'{owner}/{repo}',
            'httpStatus': g_code,
            'wouldUpdate': False,
            'updated': False,
            'message': f'GitHub deposu ({owner}/{repo}) API üzerinde bulunamadı (HTTP 404); açıklama güncellenemedi.',
        }
    if g_code != 200 or not isinstance(g_data, dict):
        return {
            'ok': True,
            'nonBlocking': True,
            'status': 'error',
            'repo': f'{owner}/{repo}',
            'httpStatus': g_code,
            'wouldUpdate': False,
            'updated': False,
            'message': f'GitHub depo meta verisi alınamadı (HTTP {g_code}): {g_err or "beklenmeyen yanıt"}.',
        }

    current_desc = _strip_ctrl(g_data.get('description') or '')
    target_desc = _build_target_repo_description(current_desc, version, description_template=eff_template)
    if target_desc is None:
        return {
            'ok': True,
            'nonBlocking': True,
            'status': 'noop',
            'repo': f'{owner}/{repo}',
            'description': current_desc,
            'wouldUpdate': False,
            'updated': False,
            'message': (
                f'GitHub depo açıklaması ({owner}/{repo}) sürüm etiketi veya şablon içermediğinden '
                'değiştirilmeden korundu.'
            ),
        }

    if current_desc == target_desc:
        return {
            'ok': True,
            'nonBlocking': True,
            'status': 'already_synced',
            'repo': f'{owner}/{repo}',
            'description': current_desc,
            'wouldUpdate': False,
            'updated': False,
            'message': f'GitHub depo açıklaması ({owner}/{repo}) {version} ile zaten güncel.',
        }

    if dry_run:
        return {
            'ok': True,
            'nonBlocking': True,
            'status': 'dry_run',
            'repo': f'{owner}/{repo}',
            'previousDescription': current_desc,
            'description': target_desc,
            'wouldUpdate': True,
            'updated': False,
            'message': (
                f'Deneme modu: {owner}/{repo} GitHub depo açıklaması güncellenecek '
                f'("{current_desc}" → "{target_desc}").'
            ),
        }

    p_code, p_data, p_err = _api_call('PATCH', repo_path, payload={'description': target_desc})
    if p_code == 200:
        final_desc = _strip_ctrl((p_data or {}).get('description') or target_desc)
        return {
            'ok': True,
            'nonBlocking': True,
            'status': 'updated',
            'repo': f'{owner}/{repo}',
            'httpStatus': p_code,
            'previousDescription': current_desc,
            'description': final_desc,
            'wouldUpdate': True,
            'updated': True,
            'message': f'GitHub depo açıklaması ({owner}/{repo}) {version} ile güncellendi.',
        }
    if p_code == 0:
        return {
            'ok': True,
            'nonBlocking': True,
            'status': 'offline',
            'repo': f'{owner}/{repo}',
            'wouldUpdate': True,
            'updated': False,
            'message': f'GitHub depo açıklaması güncellenemedi (ağ kesintisi: {p_err}).',
        }
    if p_code in (401, 403):
        return {
            'ok': True,
            'nonBlocking': True,
            'status': 'insufficient_permission',
            'repo': f'{owner}/{repo}',
            'httpStatus': p_code,
            'previousDescription': current_desc,
            'targetDescription': target_desc,
            'wouldUpdate': True,
            'updated': False,
            'message': (
                f'GitHub belirteci depo açıklamasını güncelleme yetkisine sahip değil (HTTP {p_code}); '
                'Fine-Grained PAT için "Administration: Read and write" veya klasik PAT için "repo" kapsamı gerekir.'
            ),
        }
    return {
        'ok': True,
        'nonBlocking': True,
        'status': 'error',
        'repo': f'{owner}/{repo}',
        'httpStatus': p_code,
        'previousDescription': current_desc,
        'targetDescription': target_desc,
        'wouldUpdate': True,
        'updated': False,
        'message': f'GitHub depo açıklaması güncellenemedi (HTTP {p_code}): {p_err or "API hatası"}.',
    }


def main(argv=None):
    parser = argparse.ArgumentParser(
        description='Salih Berat YERCEL — Yerel SHA-1 Git & GitHub Depo Köprüsü Denetim Aracı.'
    )
    parser.add_argument('--root-dir', default=os.path.dirname(os.path.abspath(__file__)), help='Proje kök dizini.')
    parser.add_argument(
        '--install-hooks',
        action='store_true',
        help='Taşınabilir .githooks/ (pre-commit, commit-msg, pre-push), 5 koruyucu Git ayarını ve uygun SSH imzalamayı etkinleştirir.',
    )
    parser.add_argument(
        '--sync-repo-protection',
        action='store_true',
        help='GitHub main dal koruması (force-push kapalı, zorunlu CI / verify) ve v* etiket korumasını idempotent/non-blocking denetler ve uygular.',
    )
    parser.add_argument(
        '--sync-repo-metadata',
        action='store_true',
        help='GitHub deposunun About/Description meta verisini aktif sürümle idempotent eşitler.',
    )
    parser.add_argument('--version', default='', help='Meta veri eşitlemesi için hedef sürüm (örn. V1.2.5).')
    parser.add_argument('--description-template', default='', help='İsteğe bağlı {version} şablonlu depo açıklaması.')
    parser.add_argument('--branch', default='main', help='Depo koruması için hedef dal (varsayılan: main).')
    parser.add_argument('--env-file', default=None, help='Özel .env yapılandırma dosyası yolu.')
    parser.add_argument('--dry-run', action='store_true', help='Değişiklik uygulamadan deneme kontrolü yürütür.')
    parser.add_argument('--api-base', default='https://api.github.com', help='GitHub REST API taban adresi.')
    parser.add_argument('--json', action='store_true', help='Çıktıyı JSON biçiminde yazdırır.')
    args = parser.parse_args(argv)

    root_dir = os.path.abspath(args.root_dir)
    if args.sync_repo_metadata:
        ver_val = args.version
        if not ver_val:
            try:
                from github_sync import detect_project_version
                ver_val = detect_project_version(root_dir)
            except Exception:
                ver_val = ''
        res = sync_github_repo_metadata(
            root_dir=root_dir,
            version=ver_val,
            description_template=args.description_template,
            env_file=args.env_file,
            dry_run=bool(args.dry_run),
            api_base=args.api_base,
        )
        if args.json:
            print(json.dumps(res, ensure_ascii=False, indent=2))
        else:
            print(res.get('message', ''))
        return 0

    if args.sync_repo_protection:
        res = sync_github_repo_protection(
            root_dir=root_dir,
            branch=args.branch,
            env_file=args.env_file,
            dry_run=bool(args.dry_run),
            api_base=args.api_base,
        )
        if args.json:
            print(json.dumps(res, ensure_ascii=False, indent=2))
        else:
            print(res.get('message', ''))
        return 0

    if args.install_hooks:
        sync_script = os.path.join(root_dir, 'github_sync.py')
        installed = install_local_repo_hooks(root_dir, sync_script, sync_mode='project')
        ssh_status = configure_ssh_signing(root_dir, read_only=True)
        info = discover_local_git_repo(root_dir)
        payload = {
            'ok': installed,
            'hooksInstalled': installed,
            'hooksPath': '.githooks' if installed else '',
            'protectiveConfigOk': info.get('protectiveConfigOk', False),
            'sshSigning': ssh_status,
        }
        if args.json:
            print(json.dumps(payload, ensure_ascii=False, indent=2))
        else:
            print(
                f"Taşınabilir güvenlik kancaları ve koruyucu yerel Git ayarları etkinleştirildi "
                f"(core.hooksPath=.githooks, 0755, SSH imzalama: {ssh_status.get('status', '-')})."
                if installed
                else 'Yerel .git dizini bulunamadı veya kanca/ayar kurulumu tamamlanamadı.'
            )
        return 0 if installed else 1

    info = discover_local_git_repo(root_dir)
    if args.json:
        print(json.dumps(info, ensure_ascii=False, indent=2))
    else:
        print(
            f"Yerel Git: {'Evet' if info['hasGitDir'] else 'Hayır'} | "
            f"Hash: {info['objectFormat'] or '-'} | "
            f"Dal: {info['branch'] or '-'} | "
            f"Kanca Yolu: {info['hooksPath'] or '-'} | "
            f"Koruyucu Ayarlar: {'Tamam' if info.get('protectiveConfigOk') else 'Eksik'} | "
            f"SSH İmzalama: {'Etkin (' + info['sshSigningKeyName'] + ')' if info.get('sshSigningEnabled') else 'Pasif'} | "
            f"Uzak: {info['remoteUrl'] or '-'} | "
            f"Lisans: {info['licenseSpdx'] or '-'}"
        )
    return 0


if __name__ == '__main__':
    sys.exit(main())
