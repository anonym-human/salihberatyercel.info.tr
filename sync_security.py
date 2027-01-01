#!/usr/bin/env python3
"""Salih Berat YERCEL — Hassas Bilgi Sızıntı Engelleme ve Senkronizasyon Kapsam Modülü.

Yalnızca Python standart kütüphanesini kullanır (harici bağımlılık yoktur).
Sorumlulukları:
1. Hassas dosya/yol dışlaması (`.env*` [`.env.example` hariç], SSH/GPG özel anahtarları,
   sertifika/keystore, token, parola, çerez ve oturum dosyaları).
2. Dar kapsamlı ve `contract.md` içinde gerekçelendirilen OS/çalışma zamanı artıklarının
   (`.git/`, `.github-sync-work*`, `__pycache__/`, `*.tmp`, `*.log`, `.DS_Store`, `Thumbs.db`)
   ayıklanması; bunun dışındaki TÜM meşru proje dosyalarının tam kapsamla toplanması.
3. Metin içeriğinde API anahtarı, GitHub PAT/OAuth token, özel anahtar bloğu, JWT,
   kimlikli URL, Bearer/Cookie başlığı ve `.env`/KV sır ataması taraması.
4. `son-hal/` (ve `static-site` modunda tüm HTML/SVG) çıktısında Zero-JS (`<script>`,
   inline `on*`, `javascript:` URI, `.js` dosyası) denetimi.
5. Commit mesajlarında sır, dahili IP ve sunucu yerel yol sızıntısı denetimi.
"""

import base64
import binascii
import hashlib
from html.parser import HTMLParser
import json
import os
import re
import subprocess
import threading


MAX_SCANNED_TEXT_BYTES = 5 * 1024 * 1024     # 512 MB RAM koruma sınırı: metin tarama tavanı 5 MB
MAX_SCANNED_BINARY_BYTES = 10 * 1024 * 1024  # Medya/görsel ikili tavanı 10 MB
GIT_SCAN_SUBPROCESS_TIMEOUT = 60             # Git indeks/geçmiş tarama alt süreç zaman aşımı (sn)

ROOT_STATIC_ALLOWLIST_RE = re.compile(r'^[A-Za-z0-9][A-Za-z0-9._-]{0,120}\.(?:html|xml|txt)$')
ASSET_STATIC_ALLOWLIST_RE = re.compile(
    r'^assets/[A-Za-z0-9][A-Za-z0-9._-]{0,120}\.(?:css|svg|png|ico|webp|jpg|jpeg|gif|mp4|webm|pdf)$'
)

BINARY_EXTS = {
    '.png', '.ico', '.webp', '.jpg', '.jpeg', '.gif', '.mp4', '.webm',
    '.woff', '.woff2', '.ttf', '.otf', '.pdf', '.zip',
}
VALIDATED_MEDIA_EXTS = {'.png', '.ico', '.webp', '.jpg', '.jpeg', '.gif', '.mp4', '.webm', '.pdf'}
CODE_SOURCE_EXTS = {'.py', '.js', '.mjs', '.cjs', '.ts', '.sh', '.bash'}

# Şablon örnek dosyaları hassas dosya yol kuralından muaftır (içerik taramasından yine geçer).
SAFE_TEMPLATE_BASENAMES = {
    '.env.example',
    'github-sync.env.example',
}

# Hassas dosya adları / yolları — asla GitHub deposuna aktarılmaz.
SENSITIVE_BASENAME_EXACT = {
    'otomasyon-ayarlari.yerel.json',
    '.env',
    '.git-credentials',
    '.netrc',
    '.npmrc',
    '.pypirc',
    '.dockercfg',
    '.htpasswd',
    '.ftpconfig',
    'sftp-config.json',
    '.secrets',
    '.auth',
    '.tokens',
    '.session',
    '.sessions',
    'cookies.txt',
    'cookies.json',
    'cookies.sqlite',
    'cookies.sqlite-wal',
    'cookies.sqlite-shm',
    'cookie.txt',
    'cookie.json',
    'auth.json',
    'token.json',
    'tokens.json',
    'session.json',
    'sessions.json',
    'oauth.json',
    'credentials.json',
    'secrets.json',
    'secrets.yaml',
    'secrets.yml',
    'secrets.toml',
    'secrets.ini',
    'secret.json',
    'secret.yaml',
    'secret.yml',
}

SENSITIVE_EXTS = {
    '.secret',
    '.secrets',
    '.key',
    '.pem',
    '.p8',
    '.p12',
    '.pfx',
    '.jks',
    '.keystore',
    '.kdbx',
    '.pkcs12',
    '.ppk',
    '.token',
    '.pat',
    '.cookie',
    '.cookies',
    '.gpg',
    '.pgp',
    '.ovpn',
}

SENSITIVE_PATH_PATTERNS = (
    ('RULE_SENSITIVE_AUTOMATION_LOCAL', re.compile(r'(?:^|/)[^/]*\.yerel\.json$', re.IGNORECASE)),
    ('RULE_SENSITIVE_ENV_FILE', re.compile(r'(?:^|/)\.env(?:\.[^/]+)?$', re.IGNORECASE)),
    ('RULE_SENSITIVE_ENV_FILE', re.compile(r'(?:^|/)[^/]+\.env(?:\.[^/]+)?$', re.IGNORECASE)),
    ('RULE_SENSITIVE_SSH_KEY', re.compile(r'(?:^|/)id_(?:rsa|dsa|ecdsa|ed25519)(?:\.pub)?$', re.IGNORECASE)),
    ('RULE_SENSITIVE_SSH_KEY', re.compile(r'(?:^|/)[^/]*deploy_(?:ed25519|rsa|ecdsa)(?:\.pub)?$', re.IGNORECASE)),
    ('RULE_SENSITIVE_PRIVATE_KEY', re.compile(r'(?:^|/)(?:private[_-]?key|privkey|secring)[^/]*$', re.IGNORECASE)),
    (
        'RULE_SENSITIVE_AUTH_FILE',
        re.compile(
            r'(?:^|/)(?:secrets?|credentials|cookies?|sessions?|oauth[_-]?token|auth[_-]?session)'
            r'(?:[_.-][^/]*)?\.(?:json|ya?ml|toml|ini|txt|db|sqlite3?|cfg|conf)$',
            re.IGNORECASE,
        ),
    ),
    ('RULE_SENSITIVE_CERT_KEY', re.compile(r'(?:^|/)[^/]*(?:private|secret|key)[^/]*\.asc$', re.IGNORECASE)),
)

# Dar kapsamlı, contract.md içinde gerekçelendirilen OS ve çalışma zamanı artıkları.
RUNTIME_ARTIFACT_DIRS = {
    '.git',
    '.github-sync-work',
    '__pycache__',
    '.pytest_cache',
    '.mypy_cache',
    'kayıtlar',
}

# Tek-tık otomatik yayın kapsamına giren dosya/dizinler (kirli geliştirme dosyalarından izole edilir).
PUBLISH_SCOPE_PREFIXES = (
    'son-hal/',
    'Arşiv/Değişiklikler/',
)
PUBLISH_CONTENT_SCOPE_EXACT = {
    'DEGISIKLIKLER.md',
    'otomasyon-ayarlari.json',
}
VERSION_ANCHOR_FILES = (
    'Editör.html',
    'js/core/namespace.js',
    'js/core/defaults.js',
    'contract.md',
    'README.md',
)
PUBLISH_SCOPE_EXACT = PUBLISH_CONTENT_SCOPE_EXACT | set(VERSION_ANCHOR_FILES)

# 5 SSoT sürüm çapasındaki yalnız sürüm satırı desenleri (sürüm dışı kirli diff tespiti için).
_VERSION_ANCHOR_LINE_NORMALIZERS = {
    'Editör.html': (
        (re.compile(r'(<title>[^<]*?\()V\d+\.\d+\.\d+(\)</title>)'), r'\g<1>V__ANCHOR__\g<2>'),
        (re.compile(r'(id="editorVersionBadge">[^<]*?•\s*)V\d+\.\d+\.\d+(</span>)'), r'\g<1>V__ANCHOR__\g<2>'),
        (re.compile(r'(ÖNCEKİ:\s*)V\d+\.\d+\.\d+(\s*->\s*AKTİF:\s*)V\d+\.\d+\.\d+'), r'\g<1>V__ANCHOR__\g<2>V__ANCHOR__'),
        (re.compile(r'(AKTİF:\s*)V\d+\.\d+\.\d+'), r'\g<1>V__ANCHOR__'),
        (re.compile(r'(YÜKSEK ÖNCELİKLİ SİSTEM YÖNERGESİ \()V\d+\.\d+\.\d+(\))'), r'\g<1>V__ANCHOR__\g<2>'),
        (re.compile(r'(SALİH BERAT YERCEL EDİTÖR )V\d+\.\d+\.\d+(\))'), r'\g<1>V__ANCHOR__\g<2>'),
    ),
    'js/core/namespace.js': (
        (re.compile(r"(EDITOR_VERSION:\s*')V\d+\.\d+\.\d+(')"), r'\g<1>V__ANCHOR__\g<2>'),
        (re.compile(r'(YÜKSEK ÖNCELİKLİ SİSTEM YÖNERGESİ \()V\d+\.\d+\.\d+(\))'), r'\g<1>V__ANCHOR__\g<2>'),
        (re.compile(r'(Önceki Sürüm:\s*)V\d+\.\d+\.\d+(\s*\|\s*Aktif Sürüm:\s*)V\d+\.\d+\.\d+'), r'\g<1>V__ANCHOR__\g<2>V__ANCHOR__'),
        (re.compile(r'(Aktif Sürüm:\s*)V\d+\.\d+\.\d+'), r'\g<1>V__ANCHOR__'),
    ),
    'js/core/defaults.js': (
        (re.compile(r"(__editorMeta:\s*\{\s*version:\s*')V\d+\.\d+\.\d+(')"), r'\g<1>V__ANCHOR__\g<2>'),
    ),
    'contract.md': (
        (re.compile(r'(-\s*\*\*Sürüm:\*\*\s*`)V\d+\.\d+\.\d+(`)'), r'\g<1>V__ANCHOR__\g<2>'),
        (re.compile(r'("version":\s*")V\d+\.\d+\.\d+(")'), r'\g<1>V__ANCHOR__\g<2>'),
    ),
    'README.md': (
        (re.compile(r'(-\s*\*\*Sürüm:\*\*\s*`)V\d+\.\d+\.\d+(`)'), r'\g<1>V__ANCHOR__\g<2>'),
    ),
}

GIT_SCISSORS_RE = re.compile(r'^# -+ >8 -+\s*$')

RUNTIME_ARTIFACT_BASENAMES = {
    '.DS_Store',
    'Thumbs.db',
    'desktop.ini',
    '.github-sync-work.lock',
    '.github-sync-work.checkpoint.json',
    '.sby-changelog.lock',
}

RUNTIME_ARTIFACT_EXTS = {
    '.pyc',
    '.pyo',
    '.pyd',
    '.log',
    '.tmp',
    '.swp',
    '.swo',
    '.lock',
}

# [TESPİT EDİLEN SÜRÜM: V9.12.0] -> [DÜZELTİLEN SÜRÜM: V9.13.0]
# [HATA NEDENİ] `is_placeholder_value` `prefix in low` alt-dize araması kullandığı için içinde `xxx` veya `<` geçen gerçek yüksek entropili token/parolalar yer tutucu sanılıp reddediliyor veya sır taramasından muaf kalıyordu.
# [ÇÖZÜM VE ÖNLEM] Gerçek ön-ekler yalnız `startswith`, sabit sözcükler tam eşleşme ve `<...>`/`xxxx` kalıpları dar tam-eşleşme regex'leriyle doğrulandı.
PLACEHOLDER_EXACT_VALUES = {
    'true',
    'false',
    'none',
    'null',
    'undefined',
    'empty',
    'changeme',
    'placeholder',
    'todo',
    'tbd',
    'degistir',
    'degistirin',
    'kullanici',
    'kullanici_adi',
    'ornek',
    'example',
}

PLACEHOLDER_PREFIXES = (
    'buraya_',
    'your_',
    'ornek_',
    'example_',
    'degistir_',
    'sunucu_',
    'kullanici_',
    'placeholder_',
    'changeme_',
    'replace_',
    'sample_',
)

PLACEHOLDER_ANGLE_FULL_RE = re.compile(r'^<[^<>\s]{1,64}>$')
PLACEHOLDER_REPEAT_X_RE = re.compile(r'^x{4,}(?:[-_]x{4,})*$')
PLACEHOLDER_URL_TEMPLATE_RE = re.compile(
    r'<(?:kullanici|kullanici[_-]?adi|depo|alan|alan[_-]?adi|sunucu|sunucu[_-]?adresi|'
    r'host|user|username|repo|owner|token|api[_-]?token|zone[_-]?id|parola|sifre|anahtar|domain)>'
)

DOC_CRED_USERS = {'user', 'username', 'kullanici', 'kullanici_adi'}
DOC_CRED_PASSWORDS = {'pass', 'password', 'parola', 'sifre', 'token', 'secret'}
DOC_CRED_HOSTS = {'...', 'host', 'sunucu', 'hedef', 'target', 'example.com', 'example.org', 'domain'}

SECRET_CONTENT_PATTERNS = (
    (
        'RULE_GITHUB_TOKEN',
        re.compile(r'\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}\b|\bgithub_pat_[A-Za-z0-9_]{20,}\b'),
    ),
    (
        'RULE_PRIVATE_KEY',
        re.compile(r'-----BEGIN (?:RSA |DSA |EC |OPENSSH |PGP |ENCRYPTED )?PRIVATE KEY(?: BLOCK)?-----'),
    ),
    (
        'RULE_CREDENTIAL_URL',
        re.compile(
            r'\b(?:https?|ssh|git|ftp|postgres(?:ql)?|mysql|redis|mongodb(?:\+srv)?)'
            r'://([^/\s:@"\'<>`]+):([^/\s@"\'<>`]+)@([^\s/"\'<>`]+)'
        ),
    ),
    (
        'RULE_CLOUD_API_KEY',
        re.compile(
            r'\b(?:AKIA[0-9A-Z]{16}|ASIA[0-9A-Z]{16}|AIza[0-9A-Za-z\-_]{35}'
            r'|sk-(?:proj-|ant-)?[A-Za-z0-9\-_]{20,}'
            r'|sk_(?:live|test)_[0-9A-Za-z]{16,}'
            r'|xox[baprs]-[A-Za-z0-9-]{10,}'
            r'|SG\.[A-Za-z0-9_-]{16,}\.[A-Za-z0-9_-]{16,})\b'
        ),
    ),
    (
        'RULE_JWT_TOKEN',
        re.compile(r'\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b'),
    ),
    (
        'RULE_BEARER_HEADER',
        re.compile(r'(?i)\bAuthorization\s*:\s*Bearer\s+([A-Za-z0-9._\-]{16,})'),
    ),
    (
        'RULE_COOKIE_SECRET',
        re.compile(
            r'(?i)\b(?:Set-)?Cookie\s*:\s*[^;\r\n]*(?:session|sid|auth|token|jwt)[^=;\r\n]*=([A-Za-z0-9._/+=-]{12,})'
        ),
    ),
    (
        'RULE_ENV_SECRET_ASSIGN',
        re.compile(
            r'(?im)^\s*(?:export\s+)?(CLOUDFLARE_API_TOKEN|CLOUDFLARE_ZONE_ID|DEPLOY_TOKEN|'
            r'GITHUB_SYNC_TOKEN|GITHUB_TOKEN|GH_TOKEN|GITHUB_PAT|OAUTH_TOKEN|API_KEY|API_SECRET|ACCESS_TOKEN|'
            r'REFRESH_TOKEN|AUTH_TOKEN|PRIVATE_KEY|SECRET_KEY|SESSION_SECRET|COOKIE_SECRET|'
            r'DB_PASSWORD|SSH_PASSWORD|PASSWORD|PASSWD)\s*=\s*[\'"]?([^\s\'"#]{6,})'
        ),
    ),
    (
        'RULE_SENSITIVE_KV_QUOTED',
        re.compile(
            r'(?i)(?<![A-Za-z0-9_-])(password|passwd|parola|sifre|api[_-]?key|api[_-]?secret|'
            r'api[_-]?token|access[_-]?token|refresh[_-]?token|private[_-]?key|client[_-]?secret|'
            r'session[_-]?token|session[_-]?secret|auth[_-]?token|auth[_-]?cookie)'
            r'\s*[:=]\s*[\'"]([A-Za-z0-9_.+/=\-]{8,})[\'"]'
        ),
    ),
    (
        'RULE_PRIVATE_LAN_IP',
        re.compile(
            r'(?<![\d.])(?:192\.168\.(?:25[0-5]|2[0-4]\d|1?\d?\d)\.(?:25[0-5]|2[0-4]\d|1?\d?\d)'
            r'|172\.(?:1[6-9]|2\d|3[0-1])\.(?:25[0-5]|2[0-4]\d|1?\d?\d)\.(?:25[0-5]|2[0-4]\d|1?\d?\d)'
            r'|10\.(?:25[0-5]|2[0-4]\d|1?\d?\d)\.(?:25[0-5]|2[0-4]\d|1?\d?\d)\.(?:25[0-5]|2[0-4]\d|1?\d?\d))(?![\d.])'
        ),
    ),
    (
        'RULE_SENSITIVE_KV_UNQUOTED',
        re.compile(
            r'(?im)^\s*(password|passwd|parola|sifre|api[_-]?key|api[_-]?secret|'
            r'api[_-]?token|access[_-]?token|refresh[_-]?token|private[_-]?key|client[_-]?secret|'
            r'session[_-]?token|session[_-]?secret|auth[_-]?token|auth[_-]?cookie)'
            r'\s*[:=]\s*([A-Za-z0-9_.+/=\-]{8,})\s*(?:#.*)?$'
        ),
    ),
)

COMMIT_MSG_EXTRA_PATTERNS = (
    (
        'RULE_INTERNAL_IP',
        re.compile(
            r'\b(?:127\.0\.0\.\d{1,3}|10\.\d{1,3}\.\d{1,3}\.\d{1,3}|'
            r'192\.168\.\d{1,3}\.\d{1,3}|172\.(?:1[6-9]|2\d|3[0-1])\.\d{1,3}\.\d{1,3})\b'
        ),
    ),
    (
        'RULE_SERVER_LOCAL_PATH',
        re.compile(
            r'(?:/home/|/root/|/etc/salihberatyercel|/etc/static-sites|/etc/cloudflared|'
            r'/var/lib/static-sites-sync|/var/www/)'
        ),
    ),
)

# Tam açık kaynak proje deposu için sertleştirilmiş .gitignore (yalnız hassas dosyalar + dar çalışma artıkları).
PROJECT_REPO_GITIGNORE = """# Hassas bilgi, kimlik ve gizli anahtar dosyalari (asla GitHub deposuna eklenmez)
otomasyon-ayarlari.yerel.json
otomasyon-ayarlari.*.yerel.json
*.yerel.json
.env
.env.*
*.env
!.env.example
!deploy/debian13/github-sync.env.example
*.secret
*.secrets
*.key
*.pem
*.p8
*.p12
*.pfx
*.jks
*.keystore
*.kdbx
*.pkcs12
*.ppk
*.token
*.pat
*.cookie
*.cookies
*.gpg
*.pgp
id_rsa*
id_ed25519*
id_ecdsa*
id_dsa*
*deploy_ed25519*
*deploy_rsa*
.git-credentials
.netrc
.npmrc
.pypirc
.dockercfg
.htpasswd
.ftpconfig
sftp-config.json
*.ovpn
cookies.txt
cookies.json
cookies.sqlite*
auth.json
token.json
tokens.json
session.json
sessions.json
oauth.json
credentials.json
secrets.json
secrets.yaml
secrets.yml
secrets.toml
secrets.ini
.secrets
.auth
.tokens
.session
.sessions

# Dar kapsamli yerel calisma zamani ve gecici isletim sistemi artiklari (contract.md)
kayıtlar/
.github-sync-work/
.github-sync-work.lock
.github-sync-work.checkpoint.json
.sby-changelog.lock
*.log
*.tmp
*.swp
*.swo
*~
__pycache__/
*.py[cod]
*$py.class
.pytest_cache/
.mypy_cache/
.DS_Store
Thumbs.db
desktop.ini
"""

# Yalnızca Debian 13 `/var/www/<alan>/html` statik web kökü yansısı için katı Zero-JS .gitignore.
STATIC_SITE_REPO_GITIGNORE = PROJECT_REPO_GITIGNORE + """
# Yalniz static-site web koku yansisinda Zero-JS koruma kurali
*.js
"""


def normalize_relpath(relpath):
    """Göreli yolu POSIX `/` biçimine dönüştürür."""
    norm = str(relpath or '').replace('\\', '/').strip()
    while norm.startswith('./'):
        norm = norm[2:]
    return norm


def compute_git_blob_oid(raw_bytes):
    """Verilen ham dosya baytlarının SHA-1 Git blob nesne kimliğini (`git hash-object` ile özdeş) hesaplar."""
    data = raw_bytes if isinstance(raw_bytes, (bytes, bytearray)) else str(raw_bytes or '').encode('utf-8')
    h = hashlib.sha1()
    h.update(f'blob {len(data)}\x00'.encode('ascii'))
    h.update(data)
    return h.hexdigest()


def is_placeholder_value(value):
    """Değerin boş veya dokümantasyon/örnek yer tutucusu olup olmadığını dar ve kesin kurallarla denetler."""
    low = re.sub(r'[\r\n\x00-\x1f\x7f]+', '', str(value or '')).strip().lower()
    if not low:
        return True
    if low in PLACEHOLDER_EXACT_VALUES:
        return True
    if any(low.startswith(prefix) for prefix in PLACEHOLDER_PREFIXES):
        return True
    if PLACEHOLDER_ANGLE_FULL_RE.match(low):
        return True
    if PLACEHOLDER_REPEAT_X_RE.match(low):
        return True
    if PLACEHOLDER_URL_TEMPLATE_RE.search(low):
        return True
    return False


def _is_pure_code_identifier(value):
    """Değerin sır yerine sade snake_case/camelCase kod tanımlayıcısı olup olmadığını kontrol eder."""
    if not re.match(r'^[A-Za-z_][A-Za-z0-9_]*$', value):
        return False
    # Sayı veya yüksek entropili karışım içermeyen kısa/orta kod değişkenleri (örn. env_token)
    if re.match(r'^[a-z][a-z_]{3,32}$', value):
        return True
    return False


def validate_binary_magic(ext, raw_bytes):
    """Medya dosyalarının uzantısıyla uyumlu sihirli bayt başlığına sahip olduğunu doğrular."""
    if ext == '.png':
        return raw_bytes.startswith(b'\x89PNG\r\n\x1a\n')
    if ext == '.ico':
        return len(raw_bytes) >= 6 and raw_bytes[:4] == b'\x00\x00\x01\x00'
    if ext == '.webp':
        return len(raw_bytes) >= 12 and raw_bytes[:4] == b'RIFF' and raw_bytes[8:12] == b'WEBP'
    if ext in ('.jpg', '.jpeg'):
        return len(raw_bytes) >= 3 and raw_bytes[:3] == b'\xff\xd8\xff'
    if ext == '.gif':
        return raw_bytes.startswith((b'GIF87a', b'GIF89a'))
    if ext == '.mp4':
        return len(raw_bytes) >= 12 and raw_bytes[4:8] == b'ftyp'
    if ext == '.webm':
        return len(raw_bytes) >= 4 and raw_bytes[:4] == b'\x1a\x45\xdf\xa3'
    if ext == '.pdf':
        return len(raw_bytes) >= 5 and raw_bytes[:5] == b'%PDF-'
    return False


ZERO_JS_FORBIDDEN_TAGS = {'script', 'object', 'embed', 'applet', 'foreignobject'}
ZERO_JS_URI_ATTRS = {'href', 'xlink:href', 'src', 'action', 'formaction', 'data', 'poster', 'srcset'}
ZERO_JS_DANGEROUS_URI_PREFIXES = (
    'javascript:',
    'vbscript:',
    'data:text/html',
    'data:application/xhtml+xml',
    'data:text/javascript',
    'data:application/javascript',
    'data:application/x-javascript',
    'data:image/svg+xml',
)
SON_HAL_FILE_SEG_RE = re.compile(r'^[A-Za-z0-9][A-Za-z0-9._-]{0,120}$')
SON_HAL_ALLOWED_EXTS = {
    '.html', '.css', '.svg', '.xml', '.txt',
    '.png', '.ico', '.webp', '.jpg', '.jpeg', '.gif', '.mp4', '.webm', '.pdf',
}
SON_HAL_BINARY_EXTS = {'.png', '.ico', '.webp', '.jpg', '.jpeg', '.gif', '.mp4', '.webm', '.pdf'}
MAX_SON_HAL_FILES = 500


def _is_dangerous_zero_js_uri(raw_val):
    compact = re.sub(r'[\x00-\x20]+', '', str(raw_val or '')).lower()
    return compact.startswith(ZERO_JS_DANGEROUS_URI_PREFIXES)


class _ZeroJsHtmlAudit(HTMLParser):
    """Statik HTML/SVG dosyalarında Zero-JS ve çalıştırılabilir içerik ihlallerini tarar.

    [TESPİT EDİLEN SÜRÜM: V9.9.0] -> [DÜZELTİLEN SÜRÜM: V9.9.1]
    [HATA NEDENİ] Eski Zero-JS tarayıcısı yalnızca `<script>`, `on*` ve `href`/`src`/`action`/`formaction` üzerinde `javascript:` kontrolü yapıyor; SVG `xlink:href`, `vbscript:`, çalıştırılabilir `data:` URI'leri (`text/html`, `image/svg+xml`, `javascript`), `srcdoc`, `<meta http-equiv="refresh">` kötücül yönlendirmeleri ve `<object>`/`<embed>`/`<applet>`/`<foreignObject>` etiketlerini kaçırıyordu.
    [ÇÖZÜM VE ÖNLEM] Tüm çalıştırılabilir etiket, öznitelik, URI şeması ve `<meta refresh>` vektörleri tek SSoT denetçisinde engellendi.
    """

    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.violations = []

    def _inspect_tag(self, tag, attrs):
        ltag = str(tag or '').strip().lower()
        if ltag in ZERO_JS_FORBIDDEN_TAGS:
            self.violations.append(f'forbidden-tag:{ltag}')
        attr_map = {}
        for name, val in attrs:
            lname = str(name or '').strip().lower()
            attr_map[lname] = val
            if lname.startswith('on'):
                self.violations.append(f'inline-handler:{lname}')
            if lname == 'srcdoc':
                self.violations.append('srcdoc-attr')
            if lname in ZERO_JS_URI_ATTRS and isinstance(val, str):
                if lname == 'srcset':
                    for part in val.split(','):
                        candidate = part.strip().split()[0] if part.strip() else ''
                        if candidate and _is_dangerous_zero_js_uri(candidate):
                            self.violations.append('dangerous-uri:srcset')
                            break
                elif _is_dangerous_zero_js_uri(val):
                    self.violations.append(f'dangerous-uri:{lname}')
        if ltag == 'meta':
            http_eq = str(attr_map.get('http-equiv') or '').strip().lower()
            if http_eq == 'refresh':
                meta_content = re.sub(r'[\x00-\x20\'"]+', '', str(attr_map.get('content') or '')).lower()
                url_idx = meta_content.find('url=')
                if url_idx != -1 and _is_dangerous_zero_js_uri(meta_content[url_idx + 4:]):
                    self.violations.append('meta-refresh-dangerous-uri')

    def handle_starttag(self, tag, attrs):
        self._inspect_tag(tag, attrs)

    def handle_startendtag(self, tag, attrs):
        self._inspect_tag(tag, attrs)


def audit_zero_js_content(text):
    """HTML veya SVG metninde Zero-JS ihlali listesi döndürür."""
    parser = _ZeroJsHtmlAudit()
    try:
        parser.feed(text)
        parser.close()
    except Exception:
        return ['html-parse-error']
    return parser.violations


def resolve_safe_son_hal_relpath(raw_path):
    """`son-hal/` içi göreli statik çıktı dosya yolunu beyaz listeyle doğrular (.js yasaktır)."""
    if not isinstance(raw_path, str):
        return None
    cleaned = raw_path.strip()
    if not cleaned or '\x00' in cleaned or '\\' in cleaned or '%' in cleaned:
        return None
    if cleaned.startswith('/') or '..' in cleaned:
        return None
    parts = cleaned.split('/')
    if not (len(parts) == 1 or (len(parts) == 2 and parts[0] == 'assets')):
        return None
    for seg in parts:
        if not seg or seg.startswith('.') or not SON_HAL_FILE_SEG_RE.match(seg):
            return None
    _, ext = os.path.splitext(parts[-1])
    if ext.lower() not in SON_HAL_ALLOWED_EXTS:
        return None
    return '/'.join(parts)


def validate_son_hal_bundle(files_list, runtime_secrets=(), max_files=MAX_SON_HAL_FILES):
    """`son-hal/` paketi için yol, uzantı, base64 magic-byte, Zero-JS ve sır taramasını SSoT olarak yürütür.

    [TESPİT EDİLEN SÜRÜM: V9.9.0] -> [DÜZELTİLEN SÜRÜM: V9.9.1]
    [HATA NEDENİ] `publish_pipeline.py` deneme (dry-run) doğrulaması `baslat.py` içindeki yol/uzantı/magic-byte denetimlerini atlıyordu.
    [ÇÖZÜM VE ÖNLEM] Tek doğrulama fonksiyonu (`validate_son_hal_bundle`) hem canlı yazım hem dry-run tarafından paylaşıldı.
    """
    if not isinstance(files_list, list) or not files_list or len(files_list) > max_files:
        raise ValueError('Geçersiz statik site dosya listesi.')

    validated = []
    seen_paths = set()
    for item in files_list:
        if not isinstance(item, dict):
            raise ValueError('Geçersiz dosya kaydı.')
        raw_path = item.get('path')
        content = item.get('content')
        encoding = item.get('encoding')
        if not isinstance(content, str):
            raise ValueError('Dosya içeriği metin olmalıdır.')
        rel = resolve_safe_son_hal_relpath(raw_path)
        if not rel or rel in seen_paths:
            raise ValueError('Geçersiz veya yinelenen çıktı dosya yolu.')
        _, ext = os.path.splitext(rel)
        ext_lower = ext.lower()
        if encoding == 'base64':
            if ext_lower not in SON_HAL_BINARY_EXTS:
                raise ValueError('Base64 ikili kodlama yalnızca onaylı raster/ikon varlıklarında kullanılabilir.')
            try:
                raw_bytes = base64.b64decode(content.encode('ascii'), validate=True)
            except (UnicodeEncodeError, binascii.Error, ValueError):
                raise ValueError('Geçersiz base64 görsel verisi.')
            if not validate_binary_magic(ext_lower, raw_bytes):
                raise ValueError('Görsel dosya başlığı uzantısıyla uyuşmuyor.')
        else:
            if ext_lower in SON_HAL_BINARY_EXTS:
                raise ValueError('İkili görsel varlıkları base64 olarak gönderilmelidir.')
            if rel.endswith(('.html', '.svg')):
                violations = audit_zero_js_content(content)
                if violations:
                    raise ValueError(f'Statik HTML/SVG çıktısında Zero-JS ihlali tespit edildi ({rel}).')
            secret_hits = scan_text_for_secrets(
                content,
                relpath=f'son-hal/{rel}',
                runtime_secrets=runtime_secrets,
            )
            if secret_hits:
                raise ValueError(
                    'Güvenlik engeli: Üretilen statik site çıktısında hassas bilgi sızıntısı '
                    'tespit edildi (değer gizlendi: ***); aktarım durduruldu.'
                )
            raw_bytes = content.encode('utf-8')
        seen_paths.add(rel)
        validated.append((rel, raw_bytes))

    if 'index.html' not in seen_paths:
        raise ValueError('Statik site paketinde index.html bulunmalıdır.')
    return validated


def is_static_site_allowlisted_relpath(relpath):
    """Yalnız `static-site` modunda (Debian 13 `/var/www/<alan>/html`) onaylı dosya yollarını doğrular."""
    if not isinstance(relpath, str):
        return False
    cleaned = relpath.strip()
    if not cleaned or '\x00' in cleaned or '\\' in cleaned or '%' in cleaned:
        return False
    if cleaned.startswith('/') or '..' in cleaned:
        return False
    parts = cleaned.split('/')
    if any((not seg) or seg.startswith('.') for seg in parts):
        return False
    if len(parts) == 1:
        return bool(ROOT_STATIC_ALLOWLIST_RE.match(cleaned))
    if len(parts) == 2 and parts[0] == 'assets':
        return bool(ASSET_STATIC_ALLOWLIST_RE.match(cleaned))
    return False


def check_sensitive_path(relpath):
    """Dosya yolunun hassas bilgi/anahtar/kimlik dosyası olup olmadığını kontrol eder.

    Dönüş: İhlal kural adı (str) veya hassas değilse None.
    """
    norm = normalize_relpath(relpath)
    if not norm:
        return None
    parts = [p for p in norm.split('/') if p]
    if not parts:
        return None
    base = parts[-1]
    base_low = base.lower()

    if base_low in SAFE_TEMPLATE_BASENAMES or base_low.endswith('.env.example'):
        return None

    if base_low in SENSITIVE_BASENAME_EXACT:
        return 'RULE_SENSITIVE_PATH'

    _, ext = os.path.splitext(base_low)
    if ext in SENSITIVE_EXTS:
        return 'RULE_SENSITIVE_EXT'

    for rule_name, regex in SENSITIVE_PATH_PATTERNS:
        if regex.search(norm):
            return rule_name

    return None


def is_runtime_artifact_relpath(relpath):
    """Yolun yalnızca dar kapsamlı yerel OS veya çalışma zamanı artığı olup olmadığını kontrol eder."""
    norm = normalize_relpath(relpath)
    if not norm:
        return True
    parts = [p for p in norm.split('/') if p]
    if any(seg in RUNTIME_ARTIFACT_DIRS for seg in parts):
        return True
    base = parts[-1]
    if base in RUNTIME_ARTIFACT_BASENAMES:
        return True
    if base.startswith('.tmp.') or base.endswith('~') or base.endswith('$py.class'):
        return True
    if base.startswith('.github-sync-work'):
        return True
    _, ext = os.path.splitext(base.lower())
    if ext in RUNTIME_ARTIFACT_EXTS:
        return True
    return False


def is_zero_js_protected_path(relpath, sync_mode='project'):
    """Verilen dosya yolunun üretilen statik site Zero-JS sınırında yer alıp almadığını belirler."""
    norm = normalize_relpath(relpath)
    if sync_mode == 'static-site':
        return True
    return norm == 'son-hal' or norm.startswith('son-hal/')


def is_publish_scope_path(relpath, include_version_anchors=True):
    """Dosyanın tek-tık otomatik yayın kapsamına girip girmediğini belirler."""
    norm = normalize_relpath(relpath)
    if not norm:
        return False
    if norm in PUBLISH_CONTENT_SCOPE_EXACT:
        return True
    if include_version_anchors and norm in VERSION_ANCHOR_FILES:
        return True
    return any(norm.startswith(prefix) for prefix in PUBLISH_SCOPE_PREFIXES)


def _normalize_version_anchor_text(relpath, text):
    """5 SSoT sürüm çapasındaki yalnız resmi sürüm satırlarını sabit yer tutucuyla normalize eder."""
    out = str(text or '').replace('\r\n', '\n')
    for pattern, repl in _VERSION_ANCHOR_LINE_NORMALIZERS.get(relpath, ()):
        out = pattern.sub(repl, out, count=1)
    return out


def detect_dirty_non_version_anchor_changes(work_dir, env=None):
    """5 SSoT sürüm dosyasında (`Editör.html`, `namespace.js`, `defaults.js`, `contract.md`, `README.md`) sürüm satırı dışında commit edilmemiş geliştirme değişikliği varsa listeler.

    [TESPİT EDİLEN SÜRÜM: V9.12.0] -> [DÜZELTİLEN SÜRÜM: V9.13.0]
    [HATA NEDENİ] `PUBLISH_SCOPE_EXACT` içindeki aktif kaynak dosyalarında sürüm satırı dışında commit edilmemiş geliştirme değişiklikleri varken `scope='publish'` çalıştırıldığında eksik/yarım kaynak commit'i atılıp erken `vX.Y.Z` etiketi basılabiliyordu.
    [ÇÖZÜM VE ÖNLEM] `HEAD:<dosya>` ile çalışma ağacı sürüm çapaları normalize edilerek birebir karşılaştırılır; sürüm dışı fark taşıyan dosyalar fail-closed tespit edilir.
    """
    if not work_dir or not os.path.isdir(os.path.join(work_dir, '.git')):
        return []

    git_env = env or {
        'PATH': os.environ.get('PATH', '/usr/local/bin:/usr/bin:/bin'),
        'LANG': 'C.UTF-8',
        'LC_ALL': 'C.UTF-8',
    }
    head_chk, head_to = _run_git_scan(
        ['git', '-C', work_dir, 'rev-parse', '--verify', '--quiet', 'HEAD'],
        env=git_env,
        timeout=15,
    )
    if head_to or head_chk is None or head_chk.returncode != 0:
        return []

    dirty_files = []
    for rel in VERSION_ANCHOR_FILES:
        abs_p = os.path.join(work_dir, *rel.split('/'))
        show_proc, show_to = _run_git_scan(
            ['git', '-C', work_dir, 'show', f'HEAD:{rel}'],
            env=git_env,
            timeout=15,
        )
        if show_to or show_proc is None or show_proc.returncode != 0:
            continue
        if not os.path.isfile(abs_p) or os.path.islink(abs_p):
            dirty_files.append(rel)
            continue
        try:
            with open(abs_p, 'r', encoding='utf-8') as f:
                work_txt = f.read()
        except OSError:
            dirty_files.append(rel)
            continue
        head_txt = show_proc.stdout
        if head_txt == work_txt:
            continue
        if _normalize_version_anchor_text(rel, head_txt) != _normalize_version_anchor_text(rel, work_txt):
            dirty_files.append(rel)
    return dirty_files


def clean_git_commit_msg_for_scan(raw_text):
    """Git commit mesajından makas çizgisi (`# --- >8 ---`) sonrası diff kesitini ve `#` yorum satırlarını temizler."""
    if not isinstance(raw_text, str) or not raw_text:
        return ''
    kept = []
    for line in raw_text.splitlines():
        if GIT_SCISSORS_RE.match(line):
            break
        if line.startswith('#'):
            continue
        kept.append(line)
    return '\n'.join(kept).strip()


def _is_zero_sha(sha):
    cleaned = str(sha or '').strip()
    return len(cleaned) >= 40 and set(cleaned) == {'0'}


def _walk_json_sensitive_leaves(node, prefix='sensitive'):
    """`otomasyon-ayarlari.json` içindeki `sensitive` alt ağacında `_` öneksiz yaprakları dolaşır."""
    if not isinstance(node, dict):
        return
    for key, val in node.items():
        if str(key).startswith('_'):
            continue
        cur = f'{prefix}.{key}'
        if isinstance(val, dict):
            yield from _walk_json_sensitive_leaves(val, cur)
        else:
            yield cur, val


def _inspect_tracked_automation_config_text(text, norm_rel):
    """GitHub'da takip edilen `otomasyon-ayarlari.json` içinde dolu `sensitive` alan varsa reddeder."""
    findings = []
    if os.path.basename(norm_rel).lower() != 'otomasyon-ayarlari.json':
        return findings
    try:
        parsed = json.loads(text)
    except ValueError:
        return [{'path': norm_rel, 'line': 0, 'rule': 'RULE_INVALID_AUTOMATION_CONFIG_JSON'}]
    if not isinstance(parsed, dict):
        return [{'path': norm_rel, 'line': 0, 'rule': 'RULE_INVALID_AUTOMATION_CONFIG_JSON'}]
    sens = parsed.get('sensitive')
    if isinstance(sens, dict):
        for field_path, val in _walk_json_sensitive_leaves(sens, 'sensitive'):
            if val is None:
                continue
            if not isinstance(val, str) or val.strip() != '':
                findings.append({
                    'path': norm_rel,
                    'line': 0,
                    'rule': f'RULE_TRACKED_CONFIG_SECRET:{field_path}',
                })
    return findings


def scan_text_for_secrets(text, relpath='<metin>', include_commit_msg_rules=False, runtime_secrets=()):
    """Metni sır, token, özel anahtar, çerez/oturum, kimlik URL'si ve aktif çalışma zamanı sırlarına karşı tarar.

    Güvenlik gereği eşleşen gizli değeri ASLA döndürmez; yalnızca dosya, satır ve kural adı döner.
    """
    findings = []
    if not isinstance(text, str) or not text:
        return findings

    norm_rel = normalize_relpath(relpath)
    _, ext = os.path.splitext(norm_rel.lower())
    is_code_file = ext in CODE_SOURCE_EXTS

    patterns = list(SECRET_CONTENT_PATTERNS)
    if include_commit_msg_rules:
        patterns.extend(COMMIT_MSG_EXTRA_PATTERNS)

    clean_runtime_secrets = tuple(
        s for s in (str(item or '').strip() for item in (runtime_secrets or ()))
        if len(s) >= 4 and not is_placeholder_value(s)
    )

    for line_no, line in enumerate(text.splitlines(), start=1):
        for sec_val in clean_runtime_secrets:
            if sec_val in line:
                findings.append({
                    'path': norm_rel or relpath,
                    'line': line_no,
                    'rule': 'RULE_RUNTIME_SECRET_LEAK',
                })
                break
        for rule_name, regex in patterns:
            matched_rule = False
            for match in regex.finditer(line):
                if rule_name == 'RULE_CREDENTIAL_URL' and match.lastindex and match.lastindex >= 3:
                    user_p = match.group(1).lower()
                    pass_p = match.group(2).lower()
                    host_p = match.group(3).lower()
                    if (
                        user_p in DOC_CRED_USERS
                        and pass_p in DOC_CRED_PASSWORDS
                        and ('...' in host_p or host_p in DOC_CRED_HOSTS)
                    ):
                        continue
                elif rule_name in ('RULE_BEARER_HEADER', 'RULE_COOKIE_SECRET') and match.lastindex:
                    if is_placeholder_value(match.group(1)):
                        continue
                elif rule_name == 'RULE_ENV_SECRET_ASSIGN' and match.lastindex and match.lastindex >= 2:
                    candidate_val = match.group(2)
                    if is_placeholder_value(candidate_val):
                        continue
                    # Kod dosyalarında tırnaksız fonksiyon çağrısı / değişken ifadesi (örn. auth_token = fn(...)) sır değildir
                    raw_rhs = line.split('=', 1)[1].strip() if '=' in line else ''
                    is_quoted_rhs = bool(raw_rhs) and raw_rhs[0] in ('"', "'")
                    if is_code_file and not is_quoted_rhs and (
                        _is_pure_code_identifier(candidate_val)
                        or '(' in candidate_val
                        or '.' in candidate_val
                    ):
                        continue
                elif rule_name == 'RULE_SENSITIVE_KV_QUOTED' and match.lastindex and match.lastindex >= 2:
                    candidate_val = match.group(2)
                    if is_placeholder_value(candidate_val):
                        continue
                elif rule_name == 'RULE_SENSITIVE_KV_UNQUOTED' and match.lastindex and match.lastindex >= 2:
                    candidate_val = match.group(2)
                    if is_placeholder_value(candidate_val):
                        continue
                    if is_code_file and _is_pure_code_identifier(candidate_val):
                        continue

                findings.append({
                    'path': norm_rel or relpath,
                    'line': line_no,
                    'rule': rule_name,
                })
                matched_rule = True
                break
            if matched_rule:
                continue
    return findings


def scan_commit_message(message, runtime_secrets=()):
    """Otomatik üretilen commit mesajının sır, dahili IP veya yerel sunucu yolu içermediğini doğrular."""
    return scan_text_for_secrets(
        message,
        relpath='<commit-message>',
        include_commit_msg_rules=True,
        runtime_secrets=runtime_secrets,
    )


def _build_git_ignore_env():
    """`.gitignore` sorguları için kimlik bilgisi ve geçici indeks taşımayan salt-okunur yerel Git ortamı kurar."""
    env = {
        'PATH': os.environ.get('PATH', '/usr/local/bin:/usr/bin:/bin'),
        'LANG': 'C.UTF-8',
        'LC_ALL': 'C.UTF-8',
        'GIT_TERMINAL_PROMPT': '0',
    }
    for key in (
        'HOME',
        'USER',
        'XDG_CONFIG_HOME',
        'GIT_CONFIG_GLOBAL',
        'GIT_CONFIG_NOSYSTEM',
        'GIT_CONFIG_SYSTEM',
    ):
        val = os.environ.get(key)
        if val:
            env[key] = val
    return env


def _has_ancestor_git_marker(path):
    """Verilen dizinde veya üst dizinlerinden birinde `.git` işaretçisi bulunup bulunmadığını kontrol eder."""
    cur = os.path.realpath(path)
    while True:
        if os.path.exists(os.path.join(cur, '.git')):
            return True
        parent = os.path.dirname(cur)
        if parent == cur:
            return False
        cur = parent


def _resolve_git_repo_root(src_real, env=None):
    """Kaynak dizini kapsayan Git deposu kökünü çözer; Git deposu yoksa None döner, gerçek Git hatasında RuntimeError fırlatır."""
    git_env = env or _build_git_ignore_env()
    has_marker = _has_ancestor_git_marker(src_real)
    try:
        proc = subprocess.run(
            ['git', '-C', src_real, '-c', 'core.quotepath=false', 'rev-parse', '--show-toplevel'],
            env=git_env,
            capture_output=True,
            timeout=15,
            check=False,
        )
    except FileNotFoundError as exc:
        if has_marker:
            raise RuntimeError('Git çalıştırılabilir dosyası bulunamadı (.gitignore denetimi yapılamadı).') from exc
        return None
    except subprocess.TimeoutExpired as exc:
        raise RuntimeError('Git deposu kök tespiti zaman aşımına uğradı.') from exc
    except OSError as exc:
        if has_marker:
            raise RuntimeError(f'Git deposu kök tespiti başarısız: {exc}') from exc
        return None

    if proc.returncode == 0:
        raw_top = proc.stdout.decode('utf-8', errors='surrogateescape').rstrip('\r\n')
        return os.path.realpath(raw_top) if raw_top else None

    err_low = proc.stderr.decode('utf-8', errors='replace').lower()
    if not has_marker and proc.returncode == 128:
        return None
    if 'not a git repository' in err_low and not os.path.exists(os.path.join(src_real, '.git')):
        return None
    raise RuntimeError(f'Kök Git deposu çözümlenemedi (çıkış={proc.returncode}).')


def _find_git_ignored_relpaths(git_root, repo_relpaths, env=None):
    """Verilen repo-göreli POSIX yollarından Git `.gitignore`/exclude motorunca yok sayılanları NUL (`-z`) UTF-8 ile döndürür."""
    candidates = [p for p in repo_relpaths if p]
    if not git_root or not candidates:
        return set()

    git_env = env or _build_git_ignore_env()
    payload = b'\x00'.join(p.encode('utf-8', errors='surrogateescape') for p in candidates) + b'\x00'
    try:
        proc = subprocess.run(
            ['git', '-C', git_root, '-c', 'core.quotepath=false', 'check-ignore', '--stdin', '-z'],
            input=payload,
            env=git_env,
            capture_output=True,
            timeout=GIT_SCAN_SUBPROCESS_TIMEOUT,
            check=False,
        )
    except FileNotFoundError as exc:
        raise RuntimeError('Git çalıştırılabilir dosyası bulunamadı (.gitignore denetimi yapılamadı).') from exc
    except subprocess.TimeoutExpired as exc:
        raise RuntimeError('Git .gitignore denetimi zaman aşımına uğradı.') from exc
    except OSError as exc:
        raise RuntimeError(f'Git .gitignore denetimi çalıştırılamadı: {exc}') from exc

    # git check-ignore çıkış kodları: 0 = yok sayılan yol var, 1 = yok sayılan yol yok, >1 = gerçek hata
    if proc.returncode == 1:
        return set()
    if proc.returncode != 0:
        err_txt = proc.stderr.decode('utf-8', errors='replace').strip()
        raise RuntimeError(
            f'Git .gitignore motoru beklenmeyen hata döndürdü (çıkış={proc.returncode}): {err_txt or "bilinmeyen hata"}'
        )

    out_text = proc.stdout.decode('utf-8', errors='surrogateescape')
    return {item for item in out_text.split('\x00') if item}


def collect_sync_source_files(source_dir, sync_mode='project', exclude_realpaths=None):
    """Senkronize edilecek dosyaları toplar; Git `.gitignore` kurallarını, hassas dosyaları ve dar çalışma artıklarını ayırır.

    Savunma derinliği:
    1. `sync_mode == 'project'` iken kök `.git` deposundaki gerçek `.gitignore` / nested `.gitignore` /
       `.git/info/exclude` / global gitignore kuralları doğrudan `git check-ignore --stdin -z` ile uygulanır.
    2. `.gitignore` eksik, bozuk veya `!` negasyonu ile açılmış olsa bile `check_sensitive_path` ve
       `is_runtime_artifact_relpath` ikinci güvenlik katmanı olarak daima uygulanmaya devam eder.

    Dönüş:
        (included_map, excluded_sensitive, excluded_runtime)
        - included_map: {relpath: real_abs_path}
        - excluded_sensitive: hassas olduğu için dışlanan dosya listesi
        - excluded_runtime: dar çalışma artığı / symlink / `.gitignore` / kapsam dışı dosya listesi
    """
    if not os.path.isdir(source_dir) or os.path.islink(source_dir):
        raise ValueError('Senkronizasyon kaynak dizini mevcut değil veya sembolik bağlantı.')

    src_real = os.path.realpath(source_dir)
    excl_reals = {os.path.realpath(p) for p in (exclude_realpaths or ()) if p}

    git_ignore_env = None
    git_root = None
    if sync_mode == 'project':
        git_ignore_env = _build_git_ignore_env()
        git_root = _resolve_git_repo_root(src_real, env=git_ignore_env)

    included = {}
    excluded_sensitive = []
    excluded_runtime = []
    candidate_files = []

    def _is_under_excluded_real(full_real):
        for excl in excl_reals:
            if full_real == excl or full_real.startswith(excl + os.sep):
                return True
        return False

    for dirpath, dirnames, filenames in os.walk(src_real, followlinks=False):
        kept_dirs = []
        dir_candidates = []
        for dname in sorted(dirnames):
            full_d = os.path.join(dirpath, dname)
            rel_d = normalize_relpath(os.path.relpath(full_d, src_real))
            full_d_real = os.path.realpath(full_d)
            if os.path.islink(full_d) or _is_under_excluded_real(full_d_real):
                excluded_runtime.append(rel_d + '/')
                continue
            if sync_mode == 'static-site':
                if dname.startswith('.') or rel_d != 'assets':
                    excluded_runtime.append(rel_d + '/')
                else:
                    kept_dirs.append(dname)
                continue
            if dname in RUNTIME_ARTIFACT_DIRS or dname.startswith('.github-sync-work'):
                excluded_runtime.append(rel_d + '/')
                continue
            if check_sensitive_path(rel_d):
                excluded_sensitive.append(rel_d + '/')
                continue
            if git_root:
                # Dizin budamasında sondaki `/` olmadan sorgulamak `dir/*` + `!dir/keep` negasyonunu korur.
                repo_rel_d = os.path.relpath(full_d, git_root).replace(os.sep, '/')
                dir_candidates.append((dname, rel_d, repo_rel_d))
            else:
                kept_dirs.append(dname)

        if git_root and dir_candidates:
            ignored_dirs = _find_git_ignored_relpaths(
                git_root,
                [item[2] for item in dir_candidates],
                env=git_ignore_env,
            )
            for dname, rel_d, repo_rel_d in dir_candidates:
                if repo_rel_d in ignored_dirs:
                    excluded_runtime.append(rel_d + '/')
                else:
                    kept_dirs.append(dname)

        dirnames[:] = kept_dirs

        for fname in sorted(filenames):
            full_f = os.path.join(dirpath, fname)
            rel_f = normalize_relpath(os.path.relpath(full_f, src_real))
            full_f_real = os.path.realpath(full_f)
            if os.path.islink(full_f) or _is_under_excluded_real(full_f_real):
                excluded_runtime.append(rel_f)
                continue

            if check_sensitive_path(rel_f):
                excluded_sensitive.append(rel_f)
                continue

            if is_runtime_artifact_relpath(rel_f):
                excluded_runtime.append(rel_f)
                continue

            if sync_mode == 'static-site':
                if not is_static_site_allowlisted_relpath(rel_f):
                    excluded_runtime.append(rel_f)
                    continue
                included[rel_f] = full_f_real
                continue

            if git_root:
                repo_rel_f = os.path.relpath(full_f, git_root).replace(os.sep, '/')
                candidate_files.append((rel_f, full_f_real, repo_rel_f))
            else:
                included[rel_f] = full_f_real

    if git_root and candidate_files:
        ignored_files = _find_git_ignored_relpaths(
            git_root,
            [item[2] for item in candidate_files],
            env=git_ignore_env,
        )
        for rel_f, full_f_real, repo_rel_f in candidate_files:
            if repo_rel_f in ignored_files:
                excluded_runtime.append(rel_f)
            else:
                included[rel_f] = full_f_real

    if sync_mode == 'static-site' and 'index.html' not in included:
        raise ValueError('Statik site kaynak dizininde index.html bulunamadı.')
    if sync_mode == 'project' and not included:
        raise ValueError('Proje kaynak dizininde senkronize edilecek dosya bulunamadı.')

    return included, sorted(excluded_sensitive), sorted(excluded_runtime)


def _check_path_only_findings(relpath, sync_mode='project'):
    """Blob içeriğini okumadan önce dosya yolu, uzantı ve kapsam kurallarını hızlıca denetler."""
    norm = normalize_relpath(relpath)
    sens_rule = check_sensitive_path(norm)
    if sens_rule:
        return [{'path': norm, 'line': 0, 'rule': sens_rule}]

    if is_runtime_artifact_relpath(norm):
        return [{'path': norm, 'line': 0, 'rule': 'RULE_RUNTIME_ARTIFACT'}]

    if sync_mode == 'static-site' and norm not in ('.gitignore', 'README.md', 'LICENSE'):
        if not is_static_site_allowlisted_relpath(norm):
            return [{'path': norm, 'line': 0, 'rule': 'RULE_NOT_ALLOWLISTED'}]

    _, ext = os.path.splitext(norm)
    if is_zero_js_protected_path(norm, sync_mode=sync_mode) and ext.lower() == '.js':
        return [{'path': norm, 'line': 0, 'rule': 'RULE_ZERO_JS:js-file-in-static-site'}]

    return []


def inspect_file_bytes(relpath, raw_bytes, sync_mode='project', runtime_secrets=()):
    """Tek bir dosyanın yol, boyut, ikili başlık, Zero-JS ve sır taramasını yürütür."""
    norm = normalize_relpath(relpath)
    path_hits = _check_path_only_findings(norm, sync_mode=sync_mode)
    if path_hits:
        return path_hits

    findings = []
    _, ext = os.path.splitext(norm)
    ext_low = ext.lower()

    if ext_low in BINARY_EXTS:
        if len(raw_bytes) > MAX_SCANNED_BINARY_BYTES:
            findings.append({'path': norm, 'line': 0, 'rule': 'RULE_FILE_TOO_LARGE'})
            return findings
        if ext_low in VALIDATED_MEDIA_EXTS and not validate_binary_magic(ext_low, raw_bytes):
            findings.append({'path': norm, 'line': 0, 'rule': 'RULE_INVALID_BINARY_HEADER'})
        return findings

    if len(raw_bytes) > MAX_SCANNED_TEXT_BYTES:
        findings.append({'path': norm, 'line': 0, 'rule': 'RULE_FILE_TOO_LARGE'})
        return findings

    try:
        text = raw_bytes.decode('utf-8')
    except UnicodeDecodeError:
        findings.append({'path': norm, 'line': 0, 'rule': 'RULE_NON_UTF8_TEXT'})
        return findings

    if is_zero_js_protected_path(norm, sync_mode=sync_mode) and ext_low in ('.html', '.svg'):
        for violation in audit_zero_js_content(text):
            findings.append({'path': norm, 'line': 0, 'rule': f'RULE_ZERO_JS:{violation}'})

    findings.extend(_inspect_tracked_automation_config_text(text, norm))
    findings.extend(scan_text_for_secrets(text, relpath=norm, runtime_secrets=runtime_secrets))
    return findings


def _read_exact_bytes(stream, size):
    chunks = []
    remaining = size
    while remaining > 0:
        chunk = stream.read(min(65536, remaining))
        if not chunk:
            break
        chunks.append(chunk)
        remaining -= len(chunk)
    return b''.join(chunks)


def _drain_exact_bytes(stream, size):
    remaining = size
    while remaining > 0:
        chunk = stream.read(min(65536, remaining))
        if not chunk:
            break
        remaining -= len(chunk)


def stream_git_blobs_batch(
    work_dir,
    oid_entries,
    env=None,
    sync_mode='project',
    runtime_secrets=(),
    verified_oids=None,
):
    """Çoklu Git blob'larını tek `git cat-file --batch` süreci üzerinden 512 MB RAM dostu biçimde tarar.

    [TESPİT EDİLEN SÜRÜM: V9.10.0] -> [DÜZELTİLEN SÜRÜM: V9.11.0]
    [HATA NEDENİ] `scan_staged_repo` her dosya için ayrı `git show` alt süreci başlatarak O(N) fork yükü doğuruyordu.
    [ÇÖZÜM VE ÖNLEM] Tek `git cat-file --batch` akışı + arka plan yazıcı iş parçacığı ve boyut tavanı aşan nesneleri belleğe almadan boşaltma mekanizması kuruldu.
    [TESPİT EDİLEN SÜRÜM: V9.12.0] -> [DÜZELTİLEN SÜRÜM: V9.13.0]
    [HATA NEDENİ] `stderr=subprocess.PIPE` okunmadan bırakıldığı için yüksek uyarı çıktısında 64 KB boru tıkanması riski taşıyordu; ayrıca aynı yayın akışında önceden doğrulanmış blob'lar tekrar taranıyordu.
    [ÇÖZÜM VE ÖNLEM] `stderr=subprocess.DEVNULL` kullanıldı ve aynı oturumda doğrulanmış `(oid, relpath)` çiftleri için paylaşılabilir `verified_oids` önbelleği eklendi.
    """
    if not oid_entries:
        return []

    git_env = env or {
        'PATH': os.environ.get('PATH', '/usr/local/bin:/usr/bin:/bin'),
        'LANG': 'C.UTF-8',
        'LC_ALL': 'C.UTF-8',
    }
    oid_to_targets = {}
    unique_oids = []
    use_cache = isinstance(verified_oids, set)
    for oid, relpath, display_path in oid_entries:
        if not oid or _is_zero_sha(oid):
            continue
        norm_rel = normalize_relpath(relpath)
        if use_cache and (oid, norm_rel) in verified_oids:
            continue
        if oid not in oid_to_targets:
            oid_to_targets[oid] = []
            unique_oids.append(oid)
        oid_to_targets[oid].append((norm_rel, display_path or norm_rel))

    if not unique_oids:
        return []

    findings = []
    proc = subprocess.Popen(
        ['git', '-C', work_dir, 'cat-file', '--batch'],
        stdin=subprocess.PIPE,
        stdout=subprocess.PIPE,
        stderr=subprocess.DEVNULL,
        env=git_env,
    )

    def _feed_oids():
        try:
            assert proc.stdin is not None
            for oid in unique_oids:
                proc.stdin.write((oid + '\n').encode('ascii'))
            proc.stdin.flush()
        except OSError:
            pass
        finally:
            try:
                if proc.stdin is not None:
                    proc.stdin.close()
            except OSError:
                pass

    writer = threading.Thread(target=_feed_oids, daemon=True)
    writer.start()

    try:
        assert proc.stdout is not None
        for idx, expected_oid in enumerate(unique_oids):
            targets = oid_to_targets[expected_oid]
            header_raw = proc.stdout.readline()
            if not header_raw:
                for rem_oid in unique_oids[idx:]:
                    for _, disp in oid_to_targets[rem_oid]:
                        findings.append({'path': disp, 'line': 0, 'rule': 'RULE_BLOB_READ_ERROR'})
                break

            header = header_raw.decode('utf-8', errors='replace').rstrip('\r\n')
            if header.endswith(' missing') or header.endswith(' ambiguous'):
                for _, disp in targets:
                    findings.append({'path': disp, 'line': 0, 'rule': 'RULE_BLOB_READ_ERROR'})
                continue

            parts = header.split(' ', 2)
            if len(parts) != 3:
                for _, disp in targets:
                    findings.append({'path': disp, 'line': 0, 'rule': 'RULE_BLOB_READ_ERROR'})
                break

            _, obj_type, size_str = parts
            try:
                size = int(size_str)
            except ValueError:
                for _, disp in targets:
                    findings.append({'path': disp, 'line': 0, 'rule': 'RULE_BLOB_READ_ERROR'})
                break

            if obj_type != 'blob':
                _drain_exact_bytes(proc.stdout, size + 1)
                continue

            max_limit = max(
                (
                    MAX_SCANNED_BINARY_BYTES
                    if os.path.splitext(rel)[1].lower() in BINARY_EXTS
                    else MAX_SCANNED_TEXT_BYTES
                )
                for rel, _ in targets
            )
            if size > max_limit:
                _drain_exact_bytes(proc.stdout, size + 1)
                for _, disp in targets:
                    findings.append({'path': disp, 'line': 0, 'rule': 'RULE_FILE_TOO_LARGE'})
                continue

            raw_bytes = _read_exact_bytes(proc.stdout, size)
            _drain_exact_bytes(proc.stdout, 1)  # cat-file --batch sonu tek LF
            for rel, disp in targets:
                hits = inspect_file_bytes(
                    rel,
                    raw_bytes,
                    sync_mode=sync_mode,
                    runtime_secrets=runtime_secrets,
                )
                if hits:
                    for hit in hits:
                        if disp and disp != hit.get('path'):
                            hit = dict(hit, path=disp)
                        findings.append(hit)
                elif use_cache:
                    verified_oids.add((expected_oid, rel))
    finally:
        try:
            if proc.stdout is not None:
                proc.stdout.close()
        except OSError:
            pass
        writer.join(timeout=5)
        try:
            proc.wait(timeout=10)
        except subprocess.TimeoutExpired:
            proc.kill()
            proc.wait(timeout=5)

    return findings


def _run_git_scan(cmd, env, input_text=None, timeout=GIT_SCAN_SUBPROCESS_TIMEOUT):
    """Tarama amaçlı Git alt süreçlerini zaman aşımı korumasıyla çalıştırır."""
    try:
        return subprocess.run(
            cmd,
            input=input_text,
            env=env,
            capture_output=True,
            text=True,
            timeout=timeout,
            check=False,
        ), False
    except subprocess.TimeoutExpired:
        return None, True
    except OSError:
        return None, False


def scan_staged_repo(
    work_dir,
    sync_mode='project',
    env=None,
    runtime_secrets=(),
    incremental=False,
    verified_oids=None,
):
    """Git indeksindeki (staged) dosyaları tek `cat-file --batch` süreciyle (ve `pre-commit`'te artımlı) tarar."""
    git_env = env or {
        'PATH': os.environ.get('PATH', '/usr/local/bin:/usr/bin:/bin'),
        'LANG': 'C.UTF-8',
        'LC_ALL': 'C.UTF-8',
    }
    proc, timed_out = _run_git_scan(
        ['git', '-C', work_dir, 'ls-files', '--stage', '-z'],
        env=git_env,
    )
    if timed_out:
        return [{'path': '<git-index>', 'line': 0, 'rule': 'RULE_GIT_TIMEOUT'}]
    if proc is None or proc.returncode != 0:
        return [{'path': '<git-index>', 'line': 0, 'rule': 'RULE_INDEX_READ_ERROR'}]

    findings = []
    flagged_paths = set()
    all_stage_entries = []

    for rec in proc.stdout.split('\x00'):
        if not rec or '\t' not in rec:
            continue
        meta, rel = rec.split('\t', 1)
        meta_parts = meta.split()
        if len(meta_parts) < 2:
            continue
        mode, oid = meta_parts[0], meta_parts[1]
        norm_rel = normalize_relpath(rel)
        path_hits = _check_path_only_findings(norm_rel, sync_mode=sync_mode)
        if path_hits:
            findings.extend(path_hits)
            flagged_paths.add(norm_rel)
            continue
        if mode == '160000':
            continue
        all_stage_entries.append((oid, norm_rel, norm_rel))

    oid_entries = all_stage_entries
    if incremental:
        head_proc, head_to = _run_git_scan(
            ['git', '-C', work_dir, 'rev-parse', '--verify', '--quiet', 'HEAD'],
            env=git_env,
            timeout=15,
        )
        if head_to:
            return findings + [{'path': '<git-head>', 'line': 0, 'rule': 'RULE_GIT_TIMEOUT'}]
        has_head = bool(head_proc is not None and head_proc.returncode == 0)
        if has_head:
            diff_proc, diff_to = _run_git_scan(
                ['git', '-C', work_dir, 'diff', '--cached', '--diff-filter=ACMR', '--raw', '--no-renames', '-z', 'HEAD'],
                env=git_env,
            )
            if diff_to:
                return findings + [{'path': '<git-diff-cached>', 'line': 0, 'rule': 'RULE_GIT_TIMEOUT'}]
            if diff_proc is None or diff_proc.returncode != 0:
                return findings + [{'path': '<git-diff-cached>', 'line': 0, 'rule': 'RULE_INDEX_READ_ERROR'}]
            inc_entries = []
            tokens = [t for t in diff_proc.stdout.split('\x00') if t != '']
            idx = 0
            while idx + 1 < len(tokens):
                meta = tokens[idx]
                rel = normalize_relpath(tokens[idx + 1])
                idx += 2
                if not meta.startswith(':'):
                    continue
                parts = meta[1:].split()
                if len(parts) < 5:
                    continue
                new_mode, new_oid = parts[1], parts[3]
                if new_mode == '160000' or _is_zero_sha(new_oid) or rel in flagged_paths:
                    continue
                inc_entries.append((new_oid, rel, rel))
            oid_entries = inc_entries

    findings.extend(
        stream_git_blobs_batch(
            work_dir,
            oid_entries,
            env=git_env,
            sync_mode=sync_mode,
            runtime_secrets=runtime_secrets,
            verified_oids=verified_oids,
        )
    )
    return findings


def parse_pre_push_stdin(raw_stdin):
    """Git `pre-push` kancasına stdin üzerinden gelen `<local_ref> <local_sha> <remote_ref> <remote_sha>` satırlarını ayrıştırır."""
    updates = []
    for raw_line in str(raw_stdin or '').splitlines():
        parts = raw_line.strip().split()
        if len(parts) >= 4:
            updates.append((parts[0], parts[1], parts[2], parts[3]))
    return updates


def scan_commit_range(
    work_dir,
    ref_updates=None,
    rev_ranges=None,
    sync_mode='project',
    env=None,
    runtime_secrets=(),
):
    """Push veya CI commit aralığındaki TÜM ara commit'lerin eklenen/değiştirilen blob'larını ve mesajlarını tarar.

    [TESPİT EDİLEN SÜRÜM: V9.10.0] -> [DÜZELTİLEN SÜRÜM: V9.11.0]
    [HATA NEDENİ] `pre-push` yalnızca mevcut Git indeksini taradığından ara commit'te eklenip sonraki commit'te silinen sırlar/dosyalar ile kirli ara commit mesajlarını kaçırıyordu.
    [ÇÖZÜM VE ÖNLEM] `git rev-list` + `git log --stdin` + `git diff-tree --root -m --stdin` + tek `git cat-file --batch` ile tüm gönderilecek geçmiş (silme ref'leri hariç) taranır.
    """
    git_env = env or {
        'PATH': os.environ.get('PATH', '/usr/local/bin:/usr/bin:/bin'),
        'LANG': 'C.UTF-8',
        'LC_ALL': 'C.UTF-8',
    }
    findings = []
    commit_shas = []
    seen_commits = set()

    def _add_commits(rev_list_args):
        proc, timed_out = _run_git_scan(
            ['git', '-C', work_dir, 'rev-list'] + list(rev_list_args),
            env=git_env,
        )
        if timed_out:
            findings.append({'path': '<git-rev-list>', 'line': 0, 'rule': 'RULE_GIT_TIMEOUT'})
            return
        if proc is None or proc.returncode != 0:
            findings.append({'path': '<git-rev-list>', 'line': 0, 'rule': 'RULE_HISTORY_READ_ERROR'})
            return
        for line in proc.stdout.splitlines():
            sha = line.strip()
            if sha and sha not in seen_commits:
                seen_commits.add(sha)
                commit_shas.append(sha)

    for local_ref, local_sha, _remote_ref, remote_sha in (ref_updates or ()):
        if _is_zero_sha(local_sha):
            # Uzak ref silme işlemi — gönderilecek yeni nesne yok
            continue

        type_proc, type_to = _run_git_scan(
            ['git', '-C', work_dir, 'cat-file', '-t', local_sha],
            env=git_env,
            timeout=15,
        )
        if type_to:
            findings.append({'path': f'<git-cat-file:{local_ref}>', 'line': 0, 'rule': 'RULE_GIT_TIMEOUT'})
            continue
        obj_type = type_proc.stdout.strip() if (type_proc is not None and type_proc.returncode == 0) else ''
        if obj_type == 'tag':
            tag_raw_proc, tag_to = _run_git_scan(
                ['git', '-C', work_dir, 'cat-file', 'tag', local_sha],
                env=git_env,
                timeout=15,
            )
            if tag_to:
                findings.append({'path': f'<tag-message:{local_ref}>', 'line': 0, 'rule': 'RULE_GIT_TIMEOUT'})
                continue
            if tag_raw_proc is not None and tag_raw_proc.returncode == 0 and '\n\n' in tag_raw_proc.stdout:
                tag_body = tag_raw_proc.stdout.split('\n\n', 1)[1]
                for hit in scan_commit_message(tag_body, runtime_secrets=runtime_secrets):
                    findings.append({
                        'path': f'<tag-message:{local_ref}>',
                        'line': hit.get('line', 0),
                        'rule': hit['rule'],
                    })

        peel_proc, peel_to = _run_git_scan(
            ['git', '-C', work_dir, 'rev-parse', '--verify', '--quiet', f'{local_sha}^{{commit}}'],
            env=git_env,
            timeout=15,
        )
        if peel_to:
            findings.append({'path': f'<git-rev-parse:{local_ref}>', 'line': 0, 'rule': 'RULE_GIT_TIMEOUT'})
            continue
        if peel_proc is None or peel_proc.returncode != 0 or not peel_proc.stdout.strip():
            continue
        local_commit = peel_proc.stdout.strip()

        remote_chk, _ = (
            _run_git_scan(['git', '-C', work_dir, 'cat-file', '-e', f'{remote_sha}^{{commit}}'], env=git_env, timeout=15)
            if not _is_zero_sha(remote_sha)
            else (None, False)
        )
        has_remote_commit = bool(remote_chk is not None and remote_chk.returncode == 0)
        if has_remote_commit:
            _add_commits([f'{remote_sha}..{local_commit}'])
        else:
            _add_commits([local_commit, '--not', '--remotes'])

    for raw_spec in (rev_ranges or ()):
        spec = str(raw_spec or '').strip()
        if not spec:
            continue
        if '..' in spec:
            base, head = spec.split('..', 1)
            base = base.strip()
            head = head.strip()
            if not head or _is_zero_sha(head):
                continue
            if not base or _is_zero_sha(base):
                _add_commits([head])
            else:
                _add_commits([f'{base}..{head}'])
        elif not _is_zero_sha(spec):
            _add_commits([spec])

    if not commit_shas:
        return findings

    stdin_commits = '\n'.join(commit_shas) + '\n'

    # 1. Aralıktaki tüm commit mesajlarını tara (sır, dahili IP, yerel sunucu yolu)
    log_proc, log_to = _run_git_scan(
        ['git', '-C', work_dir, 'log', '--no-walk', '--stdin', '--format=%H%x1f%B%x1e'],
        env=git_env,
        input_text=stdin_commits,
    )
    if log_to:
        findings.append({'path': '<git-commit-log>', 'line': 0, 'rule': 'RULE_GIT_TIMEOUT'})
    elif log_proc is None or log_proc.returncode != 0:
        findings.append({'path': '<git-commit-log>', 'line': 0, 'rule': 'RULE_HISTORY_READ_ERROR'})
    else:
        for record in log_proc.stdout.split('\x1e'):
            rec_clean = record.lstrip('\r\n')
            if not rec_clean or '\x1f' not in rec_clean:
                continue
            c_sha, c_body = rec_clean.split('\x1f', 1)
            c_sha = c_sha.strip()
            for hit in scan_commit_message(c_body, runtime_secrets=runtime_secrets):
                findings.append({
                    'path': f'<commit-message:{c_sha[:8]}>',
                    'line': hit.get('line', 0),
                    'rule': hit['rule'],
                })

    # 2. Aralıktaki her commit'in eklediği/değiştirdiği tüm blob'ları tek diff-tree çağrısıyla topla
    dt_proc, dt_to = _run_git_scan(
        [
            'git', '-C', work_dir, 'diff-tree',
            '--root', '-m', '-r', '--raw', '--no-renames', '--diff-filter=ACMR', '-z', '--stdin',
        ],
        env=git_env,
        input_text=stdin_commits,
    )
    if dt_to:
        findings.append({'path': '<git-diff-tree>', 'line': 0, 'rule': 'RULE_GIT_TIMEOUT'})
        return findings
    if dt_proc is None or dt_proc.returncode != 0:
        findings.append({'path': '<git-diff-tree>', 'line': 0, 'rule': 'RULE_HISTORY_READ_ERROR'})
        return findings

    tokens = dt_proc.stdout.split('\x00')
    current_commit = ''
    seen_blob_path = set()
    oid_entries = []
    idx = 0
    while idx < len(tokens):
        tok = tokens[idx]
        if not tok:
            idx += 1
            continue
        if not tok.startswith(':'):
            current_commit = tok.split()[0].strip()
            idx += 1
            continue
        if idx + 1 >= len(tokens):
            break
        rel = normalize_relpath(tokens[idx + 1])
        idx += 2
        parts = tok[1:].split()
        if len(parts) < 5:
            continue
        new_mode, new_oid = parts[1], parts[3]
        if new_mode == '160000' or _is_zero_sha(new_oid):
            continue
        key = (new_oid, rel)
        if key in seen_blob_path:
            continue
        seen_blob_path.add(key)
        short_c = current_commit[:8] if current_commit else 'commit'
        disp = f'{rel}@{short_c}'
        path_hits = _check_path_only_findings(rel, sync_mode=sync_mode)
        if path_hits:
            for hit in path_hits:
                findings.append(dict(hit, path=disp))
            continue
        oid_entries.append((new_oid, rel, disp))

    # 3. Toplanan tüm benzersiz blob'ları tek git cat-file --batch süreciyle tara
    findings.extend(
        stream_git_blobs_batch(
            work_dir,
            oid_entries,
            env=git_env,
            sync_mode=sync_mode,
            runtime_secrets=runtime_secrets,
        )
    )
    return findings


def audit_workspace_security(
    root_dir,
    sync_mode='project',
    exclude_realpaths=None,
    runtime_secrets=(),
    verified_oids=None,
    exclude_rel_prefixes=(),
    skip_git_index=False,
):
    """Çalışma dizinini (ve varsa yerel `.git` indeksini) sızıntı ve kapsam açısından denetler."""
    included, excluded_sensitive, excluded_runtime = collect_sync_source_files(
        root_dir,
        sync_mode=sync_mode,
        exclude_realpaths=exclude_realpaths,
    )
    use_cache = isinstance(verified_oids, set)
    norm_excl_prefixes = tuple(normalize_relpath(p) for p in (exclude_rel_prefixes or ()) if p)
    content_findings = []
    for rel, abs_path in sorted(included.items()):
        if norm_excl_prefixes and any(rel == px.rstrip('/') or rel.startswith(px) for px in norm_excl_prefixes):
            continue
        try:
            with open(abs_path, 'rb') as f:
                raw_bytes = f.read(MAX_SCANNED_BINARY_BYTES + 1)
        except OSError:
            content_findings.append({'path': rel, 'line': 0, 'rule': 'RULE_FILE_READ_ERROR'})
            continue
        blob_oid = compute_git_blob_oid(raw_bytes) if use_cache else ''
        if use_cache and (blob_oid, rel) in verified_oids:
            continue
        hits = inspect_file_bytes(
            rel,
            raw_bytes,
            sync_mode=sync_mode,
            runtime_secrets=runtime_secrets,
        )
        if hits:
            content_findings.extend(hits)
        elif use_cache:
            verified_oids.add((blob_oid, rel))

    git_index_findings = []
    if (not skip_git_index) and os.path.isdir(os.path.join(root_dir, '.git')):
        git_index_findings = scan_staged_repo(
            root_dir,
            sync_mode=sync_mode,
            runtime_secrets=runtime_secrets,
            verified_oids=verified_oids,
        )

    return {
        'ok': (not content_findings) and (not git_index_findings),
        'syncMode': sync_mode,
        'includedCount': len(included),
        'includedSample': sorted(included.keys())[:30],
        'excludedSensitiveCount': len(excluded_sensitive),
        'excludedSensitive': excluded_sensitive,
        'excludedRuntimeCount': len(excluded_runtime),
        'contentFindings': content_findings,
        'gitIndexFindings': git_index_findings,
    }
