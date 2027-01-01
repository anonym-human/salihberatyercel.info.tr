#!/usr/bin/env python3
"""Salih Berat YERCEL — Aktif Değişiklik Yorum Dosyası, 100 KB Rotasyon ve Seçici Arşiv Okuyucu.

Yalnızca Python standart kütüphanesini kullanır (harici bağımlılık yoktur).
Sorumlulukları:
1. Makinece kesin ayrıştırılabilir ve insan tarafından okunabilir aktif değişiklik yorum
   dosyasını (`DEGISIKLIKLER.md`) yönetir.
2. Aktif dosya boyutu 100 KB (`102400` bayt) sınırını aştığında veya yeni kayıtla aşacak
   duruma geldiğinde, atomik ve veri kayıpsız biçimde `Arşiv/Değişiklikler/` klasörüne
   çakışmasız, kronolojik sıralanabilir adla taşır ve temiz yeni aktif dosya açar.
3. Son başarıyla GitHub'a senkronize edilen noktayı deterministik checkpoint dosyasıyla
   izler; aktif dosya tek başına yeterli değilse `Arşiv/Değişiklikler/` içinden kronolojik
   sırayla YALNIZCA son işaretçiden sonraki GEREKLİ yorumları çeker ve daha önce eşitlenmiş
   eski yorumları kesinlikle dışlar.
"""

import argparse
from datetime import datetime, timezone
import errno
import fcntl
import json
import os
import re
import sys
import threading
import time


ROOT_DIR = os.path.dirname(os.path.abspath(__file__))
DEFAULT_ACTIVE_FILENAME = 'DEGISIKLIKLER.md'
DEFAULT_ARCHIVE_REL_DIR = os.path.join('Arşiv', 'Değişiklikler')
MAX_ACTIVE_CHANGELOG_BYTES = 102400  # 100 KB bağlam penceresi koruma sınırı

VALID_KINDS = ('FEATURE', 'BUGFIX', 'HYBRID', 'SECURITY', 'DOCS', 'CONTENT', 'REFACTOR', 'CHORE')

ENTRY_BLOCK_RE = re.compile(
    r'<!--\s*SBY-ENTRY-START\s+([^>]+?)\s*-->\s*\n(.*?)\n<!--\s*SBY-ENTRY-END\s+id="([^"]+)"\s*-->',
    re.DOTALL,
)
ATTR_RE = re.compile(r'([A-Za-z_][A-Za-z0-9_]*)="([^"]*)"')
ENTRY_ID_RE = re.compile(r'^CHG-(\d+)$')
ARCHIVE_NAME_RE = re.compile(r'^(\d{4,})_degisiklikler_(\d{8}T\d{6}Z)_CHG-(\d+)_CHG-(\d+)\.md$')
TRAILER_LAST_ID_RE = re.compile(r'(?m)^Sync-Last-Entry-Id:\s*(CHG-\d+)\s*$')

ACTIVE_CHANGELOG_HEADER = """# Salih Berat YERCEL — Aktif Değişiklik Yorum Günlüğü

Bu dosya, `salihberatyercel.info.tr` açık kaynak deposunda yapılan her değişikliğin yapay zeka ajanı ve geliştiriciler tarafından kaydedildiği aktif değişiklik yorum günlüğüdür.
Dosya boyutu **100 KB (`102400` bayt)** sınırına ulaştığında veya yeni kayıtla aşacak duruma geldiğinde atomik olarak `Arşiv/Değişiklikler/` klasörüne taşınır ve temiz yeni bir aktif dosya açılır.

<!-- SBY-CHANGELOG-FORMAT: v1 -->
"""


def _now_iso_utc():
    return datetime.now(timezone.utc).strftime('%Y-%m-%dT%H:%M:%SZ')


def _now_compact_utc():
    return datetime.now(timezone.utc).strftime('%Y%m%dT%H%M%SZ')


def _strip_single_line(text):
    cleaned = re.sub(r'[\r\n\x00-\x1f\x7f]+', ' ', str(text or '')).strip()
    return re.sub(r'\s+', ' ', cleaned)


def _sanitize_marker_text(text):
    """Kayıt gövdesindeki metnin çit işaretleyicilerini bozmasını önler."""
    return (
        str(text or '')
        .replace('<!-- SBY-ENTRY-START', '[SBY-ENTRY-START')
        .replace('<!-- SBY-ENTRY-END', '[SBY-ENTRY-END')
        .replace('-->', '—>')
    )


def _escape_attr(value):
    return _strip_single_line(value).replace('"', "'").replace('-->', '—>')


def parse_entry_seq(entry_id):
    """`CHG-000042` biçimindeki kimlikten tamsayı sıra numarasını döndürür."""
    m = ENTRY_ID_RE.match(str(entry_id or '').strip())
    return int(m.group(1)) if m else 0


def format_entry_id(seq):
    """Sıra numarasından standart `CHG-000001` kimliğini üretir."""
    return f'CHG-{int(seq):06d}'


def _acquire_changelog_lock(active_path, timeout_sec=30):
    lock_dir = os.path.dirname(os.path.abspath(active_path))
    os.makedirs(lock_dir, exist_ok=True)
    lock_path = os.path.join(lock_dir, '.sby-changelog.lock')
    fd = os.open(lock_path, os.O_CREAT | os.O_RDWR, 0o600)
    deadline = time.monotonic() + timeout_sec
    while True:
        try:
            fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
            return fd
        except BlockingIOError:
            if time.monotonic() >= deadline:
                os.close(fd)
                raise TimeoutError('Değişiklik günlüğü kilidi zaman aşımına uğradı.')
            time.sleep(0.05)


def _release_changelog_lock(fd):
    try:
        fcntl.flock(fd, fcntl.LOCK_UN)
    except OSError:
        pass
    try:
        os.close(fd)
    except OSError:
        pass


def _atomic_write_replace(target_path, content_str):
    """Mevcut dosyayı geçici dosya + fsync + os.replace ile atomik günceller."""
    abs_target = os.path.abspath(target_path)
    parent = os.path.dirname(abs_target)
    os.makedirs(parent, exist_ok=True)
    if os.path.islink(abs_target):
        raise OSError(f'Hedef dosya sembolik bağlantı olamaz: {abs_target}')
    tmp_path = os.path.join(
        parent,
        f'.tmp.{os.path.basename(abs_target)}.{os.getpid()}.{threading.get_ident()}',
    )
    if os.path.islink(tmp_path):
        raise OSError('Geçici yazma yolu güvenliği ihlali.')
    raw = content_str.encode('utf-8')
    try:
        with open(tmp_path, 'wb') as f:
            f.write(raw)
            f.flush()
            os.fsync(f.fileno())
        os.replace(tmp_path, abs_target)
    except OSError:
        if os.path.exists(tmp_path):
            try:
                os.unlink(tmp_path)
            except OSError:
                pass
        raise


def _atomic_write_exclusive(target_path, raw_bytes):
    """Mevcut dosyayı ASLA ezmeden atomik biçimde yeni arşiv dosyası oluşturur."""
    abs_target = os.path.abspath(target_path)
    parent = os.path.dirname(abs_target)
    os.makedirs(parent, exist_ok=True)
    tmp_path = os.path.join(
        parent,
        f'.tmp.arch.{os.getpid()}.{threading.get_ident()}.{int(time.time() * 1000000)}',
    )
    try:
        with open(tmp_path, 'wb') as f:
            f.write(raw_bytes)
            f.flush()
            os.fsync(f.fileno())
        try:
            os.link(tmp_path, abs_target)
            os.unlink(tmp_path)
            return
        except OSError as exc:
            if exc.errno == errno.EEXIST:
                raise FileExistsError(f'Arşiv dosyası zaten mevcut: {abs_target}') from exc
            # Hardlink desteklemeyen dosya sistemlerinde O_CREAT | O_EXCL yedeği
            os.unlink(tmp_path)
            fd = os.open(abs_target, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o644)
            try:
                with os.fdopen(fd, 'wb') as f:
                    f.write(raw_bytes)
                    f.flush()
                    os.fsync(f.fileno())
            except Exception:
                try:
                    os.unlink(abs_target)
                except OSError:
                    pass
                raise
    finally:
        if os.path.exists(tmp_path):
            try:
                os.unlink(tmp_path)
            except OSError:
                pass


def ensure_active_changelog(active_path):
    """Aktif değişiklik yorum dosyası yoksa standart başlıkla oluşturur."""
    if os.path.islink(active_path):
        raise OSError('Aktif değişiklik dosyası sembolik bağlantı olamaz.')
    if not os.path.isfile(active_path):
        _atomic_write_replace(active_path, ACTIVE_CHANGELOG_HEADER)


def render_entry_block(entry):
    """Yapılandırılmış kaydı makinece ayrıştırılabilir Markdown bloğuna dönüştürür."""
    seq = int(entry['seq'])
    entry_id = format_entry_id(seq)
    version = _escape_attr(entry.get('version') or 'V0.0.0')
    timestamp = _escape_attr(entry.get('timestamp') or _now_iso_utc())
    kind_raw = _escape_attr(entry.get('kind') or 'FEATURE').upper()
    kind = kind_raw if kind_raw in VALID_KINDS else 'FEATURE'
    author = _escape_attr(entry.get('author') or 'Yapay Zeka Ajanı')
    summary = _sanitize_marker_text(_strip_single_line(entry.get('summary') or ''))
    if not summary:
        raise ValueError('Değişiklik özeti (`summary`) boş olamaz.')

    files_list = entry.get('files') or []
    if isinstance(files_list, str):
        files_list = [p.strip() for p in re.split(r'[,\n]+', files_list) if p.strip()]
    clean_files = [_sanitize_marker_text(_strip_single_line(f)).strip('`') for f in files_list if _strip_single_line(f)]
    files_md = ', '.join(f'`{f}`' for f in clean_files) if clean_files else '`(genel)`'

    raw_desc = _sanitize_marker_text(entry.get('description') or summary).strip()
    desc_lines = [line.rstrip() for line in raw_desc.splitlines()]
    indented_desc = '\n'.join(('  ' + ln if ln else '') for ln in desc_lines)

    start_tag = (
        f'<!-- SBY-ENTRY-START id="{entry_id}" seq="{seq}" '
        f'version="{version}" timestamp="{timestamp}" kind="{kind}" author="{author}" -->'
    )
    end_tag = f'<!-- SBY-ENTRY-END id="{entry_id}" -->'

    return (
        f'{start_tag}\n'
        f'## [{entry_id}] {version} — {timestamp} ({kind})\n'
        f'- **Özet:** {summary}\n'
        f'- **Yazar:** {author}\n'
        f'- **Etkilenen Dosyalar:** {files_md}\n'
        f'- **Açıklama:**\n'
        f'{indented_desc}\n'
        f'{end_tag}\n'
    )


def parse_entries_from_text(text, source_file=''):
    """Aktif veya arşiv Markdown içeriğinden tüm yapılandırılmış değişiklik kayıtlarını ayrıştırır."""
    entries = []
    if not isinstance(text, str) or not text:
        return entries

    for match in ENTRY_BLOCK_RE.finditer(text):
        attrs_raw = match.group(1)
        body = match.group(2)
        end_id = match.group(3).strip()

        attrs = dict(ATTR_RE.findall(attrs_raw))
        entry_id = attrs.get('id', '').strip()
        if not entry_id or entry_id != end_id:
            continue

        seq = 0
        try:
            seq = int(attrs.get('seq', '0'))
        except ValueError:
            seq = 0
        if seq <= 0:
            seq = parse_entry_seq(entry_id)
        if seq <= 0:
            continue

        summary = ''
        author = attrs.get('author', 'Yapay Zeka Ajanı').strip()
        files = []
        desc_lines = []
        in_desc = False

        for raw_line in body.splitlines():
            stripped = raw_line.strip()
            if in_desc:
                desc_lines.append(raw_line[2:] if raw_line.startswith('  ') else raw_line)
                continue
            if stripped.startswith('- **Özet:**'):
                summary = stripped[len('- **Özet:**'):].strip()
            elif stripped.startswith('- **Yazar:**'):
                parsed_author = stripped[len('- **Yazar:**'):].strip()
                if parsed_author:
                    author = parsed_author
            elif stripped.startswith('- **Etkilenen Dosyalar:**'):
                raw_files = stripped[len('- **Etkilenen Dosyalar:**'):].strip()
                if raw_files and raw_files != '`(genel)`':
                    files = [tok.strip().strip('`') for tok in raw_files.split(',') if tok.strip().strip('`')]
            elif stripped.startswith('- **Açıklama:**'):
                inline_rest = stripped[len('- **Açıklama:**'):].strip()
                if inline_rest:
                    desc_lines.append(inline_rest)
                in_desc = True

        description = '\n'.join(desc_lines).strip()
        if not summary and description:
            summary = description.splitlines()[0][:120]

        entries.append({
            'id': entry_id,
            'seq': seq,
            'version': attrs.get('version', '').strip() or 'V0.0.0',
            'timestamp': attrs.get('timestamp', '').strip(),
            'kind': attrs.get('kind', 'FEATURE').strip().upper(),
            'author': author,
            'summary': summary,
            'files': files,
            'description': description,
            'source_file': source_file,
        })

    entries.sort(key=lambda item: (item['seq'], item['id']))
    return entries


def parse_entries_from_file(filepath, root_dir=ROOT_DIR):
    """Belirtilen değişiklik dosyasından kayıtları okur."""
    if not filepath or not os.path.isfile(filepath) or os.path.islink(filepath):
        return []
    try:
        with open(filepath, 'r', encoding='utf-8') as f:
            text = f.read()
    except OSError:
        return []
    try:
        rel = os.path.relpath(os.path.abspath(filepath), os.path.abspath(root_dir)).replace(os.sep, '/')
    except ValueError:
        rel = os.path.basename(filepath)
    return parse_entries_from_text(text, source_file=rel)


def list_archive_files(archive_dir, root_dir=ROOT_DIR):
    """`Arşiv/Değişiklikler/` içindeki arşiv dosyalarını kesin kronolojik sırada listeler."""
    if not archive_dir or not os.path.isdir(archive_dir) or os.path.islink(archive_dir):
        return []

    records = []
    for fname in os.listdir(archive_dir):
        if fname.startswith('.') or not fname.endswith('.md'):
            continue
        full_p = os.path.join(archive_dir, fname)
        if os.path.islink(full_p) or not os.path.isfile(full_p):
            continue
        m = ARCHIVE_NAME_RE.match(fname)
        part_num = int(m.group(1)) if m else 0
        ts_tag = m.group(2) if m else ''
        first_seq = int(m.group(3)) if m else None
        last_seq = int(m.group(4)) if m else None
        try:
            rel = os.path.relpath(os.path.abspath(full_p), os.path.abspath(root_dir)).replace(os.sep, '/')
        except ValueError:
            rel = fname
        records.append({
            'path': full_p,
            'filename': fname,
            'relpath': rel,
            'part_num': part_num,
            'ts_tag': ts_tag,
            'first_seq': first_seq,
            'last_seq': last_seq,
            'size_bytes': os.path.getsize(full_p),
        })

    records.sort(key=lambda r: (r['part_num'], r['ts_tag'], r['filename']))
    return records


def get_highest_seq(active_path, archive_dir, root_dir=ROOT_DIR):
    """Aktif dosya ve arşivler genelindeki en yüksek tekdüze sıra numarasını bulur."""
    highest = 0
    active_entries = parse_entries_from_file(active_path, root_dir=root_dir)
    if active_entries:
        highest = max(highest, active_entries[-1]['seq'])

    archives = list_archive_files(archive_dir, root_dir=root_dir)
    for rec in reversed(archives):
        if rec['last_seq'] is not None:
            highest = max(highest, rec['last_seq'])
            break
        arch_entries = parse_entries_from_file(rec['path'], root_dir=root_dir)
        if arch_entries:
            highest = max(highest, arch_entries[-1]['seq'])
            break
    return highest


def _build_next_archive_path(archive_dir, first_seq, last_seq, root_dir=ROOT_DIR):
    """Çakışmasız, sözlükbilimsel olarak kronolojik sıralanabilir arşiv dosya yolu üretir."""
    existing = list_archive_files(archive_dir, root_dir=root_dir)
    next_part = max((r['part_num'] for r in existing), default=0) + 1
    ts_tag = _now_compact_utc()
    first_id = format_entry_id(first_seq)
    last_id = format_entry_id(last_seq)

    while True:
        fname = f'{next_part:04d}_degisiklikler_{ts_tag}_{first_id}_{last_id}.md'
        candidate = os.path.join(archive_dir, fname)
        if not os.path.exists(candidate):
            return candidate, next_part
        next_part += 1


def _rotate_active_unlocked(active_path, archive_dir, new_active_content=None, root_dir=ROOT_DIR):
    """Kilit altındayken aktif dosyayı `Arşiv/Değişiklikler/` klasörüne atomik olarak taşır."""
    if os.path.islink(archive_dir):
        raise OSError('Arşiv/Değişiklikler dizini sembolik bağlantı olamaz.')
    os.makedirs(archive_dir, exist_ok=True)

    with open(active_path, 'rb') as f:
        raw_bytes = f.read()
    text = raw_bytes.decode('utf-8')
    entries = parse_entries_from_text(text)
    if not entries:
        return None

    first_seq = entries[0]['seq']
    last_seq = entries[-1]['seq']

    # Mevcut arşiv dosyalarını asla ezmeden benzersiz hedef yolu seçip atomik yaz
    archive_path = None
    for _ in range(100):
        candidate_path, _ = _build_next_archive_path(archive_dir, first_seq, last_seq, root_dir=root_dir)
        try:
            _atomic_write_exclusive(candidate_path, raw_bytes)
            archive_path = candidate_path
            break
        except FileExistsError:
            continue

    if not archive_path:
        raise RuntimeError('Çakışmasız arşiv dosya adı oluşturulamadı.')

    fresh_content = new_active_content if new_active_content is not None else ACTIVE_CHANGELOG_HEADER
    _atomic_write_replace(active_path, fresh_content)
    return archive_path


def rotate_if_needed(active_path, archive_dir, max_bytes=MAX_ACTIVE_CHANGELOG_BYTES, root_dir=ROOT_DIR):
    """Aktif dosya 100 KB (`102400` bayt) sınırını aşmışsa atomik olarak arşivler."""
    lock_fd = _acquire_changelog_lock(active_path)
    try:
        if not os.path.isfile(active_path):
            return {'rotated': False, 'archivePath': '', 'activeBytes': 0}
        current_bytes = os.path.getsize(active_path)
        if current_bytes <= max_bytes:
            return {'rotated': False, 'archivePath': '', 'activeBytes': current_bytes}
        entries = parse_entries_from_file(active_path, root_dir=root_dir)
        if not entries:
            return {'rotated': False, 'archivePath': '', 'activeBytes': current_bytes}
        arch_path = _rotate_active_unlocked(
            active_path,
            archive_dir,
            new_active_content=ACTIVE_CHANGELOG_HEADER,
            root_dir=root_dir,
        )
        return {
            'rotated': bool(arch_path),
            'archivePath': arch_path or '',
            'activeBytes': os.path.getsize(active_path),
        }
    finally:
        _release_changelog_lock(lock_fd)


def append_changelog_entry(
    active_path,
    archive_dir,
    *,
    version,
    summary,
    description,
    files=None,
    kind='FEATURE',
    author='Yapay Zeka Ajanı',
    timestamp=None,
    max_bytes=MAX_ACTIVE_CHANGELOG_BYTES,
    root_dir=ROOT_DIR,
):
    """Aktif değişiklik yorum dosyasına yeni kayıt ekler; 100 KB sınırı aşılacaksa önce rotasyon yapar."""
    lock_fd = _acquire_changelog_lock(active_path)
    try:
        ensure_active_changelog(active_path)
        with open(active_path, 'r', encoding='utf-8') as f:
            current_text = f.read()

        current_entries = parse_entries_from_text(current_text)
        highest_seq = get_highest_seq(active_path, archive_dir, root_dir=root_dir)
        next_seq = highest_seq + 1

        entry = {
            'id': format_entry_id(next_seq),
            'seq': next_seq,
            'version': _strip_single_line(version or 'V0.0.0'),
            'timestamp': _strip_single_line(timestamp or _now_iso_utc()),
            'kind': (_strip_single_line(kind or 'FEATURE').upper() or 'FEATURE'),
            'author': _strip_single_line(author or 'Yapay Zeka Ajanı'),
            'summary': _strip_single_line(summary),
            'files': files if isinstance(files, list) else (
                [p.strip() for p in re.split(r'[,\n]+', str(files or '')) if p.strip()]
            ),
            'description': str(description or summary).strip(),
        }
        entry_block = render_entry_block(entry)

        sep = '\n' if current_text.endswith('\n') else '\n\n'
        candidate_text = current_text + sep + entry_block
        current_bytes = len(current_text.encode('utf-8'))
        projected_bytes = len(candidate_text.encode('utf-8'))

        rotated = False
        archive_path = ''

        # Aktif dosyada en az 1 kayıt varken boyut 100 KB sınırını aşmışsa veya yeni ekleme ile aşacaksa rotasyon yap
        if current_entries and (current_bytes > max_bytes or projected_bytes > max_bytes):
            fresh_text = ACTIVE_CHANGELOG_HEADER + '\n' + entry_block
            archive_path = _rotate_active_unlocked(
                active_path,
                archive_dir,
                new_active_content=fresh_text,
                root_dir=root_dir,
            ) or ''
            rotated = bool(archive_path)
        else:
            _atomic_write_replace(active_path, candidate_text)

        return {
            'ok': True,
            'entry': entry,
            'rotated': rotated,
            'archivePath': archive_path,
            'activeBytes': os.path.getsize(active_path),
            'maxBytes': max_bytes,
        }
    finally:
        _release_changelog_lock(lock_fd)


def empty_checkpoint():
    return {
        'schemaVersion': 1,
        'lastSyncedSeq': 0,
        'lastSyncedId': '',
        'lastSyncedTimestamp': '',
        'lastSyncedSourceFile': '',
        'lastCommitHash': '',
        'syncedAt': '',
    }


def load_checkpoint(checkpoint_file):
    """Son başarıyla eşitlenen değişiklik işaretçisini güvenli biçimde okur."""
    base = empty_checkpoint()
    if not checkpoint_file or not os.path.isfile(checkpoint_file) or os.path.islink(checkpoint_file):
        return base
    try:
        with open(checkpoint_file, 'r', encoding='utf-8') as f:
            data = json.load(f)
        if not isinstance(data, dict):
            return base
        seq = int(data.get('lastSyncedSeq') or 0)
        last_id = str(data.get('lastSyncedId') or '').strip()
        if seq <= 0 and last_id:
            seq = parse_entry_seq(last_id)
        if seq > 0 and not last_id:
            last_id = format_entry_id(seq)
        base.update({
            'lastSyncedSeq': max(0, seq),
            'lastSyncedId': last_id,
            'lastSyncedTimestamp': str(data.get('lastSyncedTimestamp') or ''),
            'lastSyncedSourceFile': str(data.get('lastSyncedSourceFile') or ''),
            'lastCommitHash': str(data.get('lastCommitHash') or ''),
            'syncedAt': str(data.get('syncedAt') or ''),
        })
        return base
    except (OSError, ValueError, TypeError):
        return base


def save_checkpoint(checkpoint_file, last_entry, commit_hash=''):
    """Senkronizasyon başarıyla tamamlandığında checkpoint işaretçisini atomik olarak günceller."""
    if not checkpoint_file or not isinstance(last_entry, dict):
        return None
    seq = int(last_entry.get('seq') or parse_entry_seq(last_entry.get('id')))
    if seq <= 0:
        return None
    payload = {
        'schemaVersion': 1,
        'lastSyncedSeq': seq,
        'lastSyncedId': format_entry_id(seq),
        'lastSyncedTimestamp': str(last_entry.get('timestamp') or ''),
        'lastSyncedSourceFile': str(last_entry.get('source_file') or DEFAULT_ACTIVE_FILENAME),
        'lastCommitHash': str(commit_hash or ''),
        'syncedAt': _now_iso_utc(),
    }
    _atomic_write_replace(checkpoint_file, json.dumps(payload, ensure_ascii=False, indent=2) + '\n')
    return payload


def extract_last_synced_id_from_commit_message(commit_message):
    """Commit gövdesindeki `Sync-Last-Entry-Id` altbilgisinden işaretçi kimliği kurtarır."""
    if not isinstance(commit_message, str) or not commit_message:
        return ''
    matches = TRAILER_LAST_ID_RE.findall(commit_message)
    return matches[-1].strip() if matches else ''


def collect_unsynced_entries(active_path, archive_dir, checkpoint, root_dir=ROOT_DIR):
    """Son senkronizasyon işaretçisinden sonraki YALNIZCA GEREKLİ yorumları kronolojik sırayla toplar.

    Kurallar:
    1. Önce yalnızca aktif dosya (`DEGISIKLIKLER.md`) okunur. Aktif dosyanın ilk kaydı
       `last_seq + 1` veya daha küçükse hiçbir arşiv dosyası açılmaz.
    2. Aktif dosya yetersizse `Arşiv/Değişiklikler/` klasörü en yeniden en eskiye taranır;
       `last_seq` sınırına ulaşıldığında daha eski arşiv dosyaları hiç açılmadan durulur.
    3. Daha önce senkronize edilmiş (`seq <= last_seq`) hiçbir eski kayıt döndürülmez.
    """
    cp = checkpoint if isinstance(checkpoint, dict) else empty_checkpoint()
    last_seq = int(cp.get('lastSyncedSeq') or 0)
    last_id = str(cp.get('lastSyncedId') or '').strip()
    if last_seq <= 0 and last_id:
        last_seq = parse_entry_seq(last_id)
    if last_seq > 0 and not last_id:
        last_id = format_entry_id(last_seq)

    active_entries = parse_entries_from_file(active_path, root_dir=root_dir)
    archives = list_archive_files(archive_dir, root_dir=root_dir)

    used_archives = []
    skipped_archives = []

    # Hızlı yol 1: Checkpoint > 0 ve aktif dosya zaten last_seq veya last_seq+1 sınırını kapsıyor
    active_covers_all = (
        (last_seq > 0 and bool(active_entries) and active_entries[0]['seq'] <= last_seq + 1)
        or (not archives)
    )

    archive_chunks_rev = []
    if active_covers_all:
        skipped_archives = [rec['filename'] for rec in archives]
    else:
        # Seçici ters tarama: yalnızca GEREKLİ arşiv dosyalarını aç, sınıra ulaşınca dur
        stop_scanning = False
        for rec in reversed(archives):
            if stop_scanning:
                skipped_archives.append(rec['filename'])
                continue

            # Dosya adındaki bitiş seq bilgisi last_seq veya daha eskiyse hiç açmadan atla ve dur
            if last_seq > 0 and rec['last_seq'] is not None and rec['last_seq'] <= last_seq:
                skipped_archives.append(rec['filename'])
                stop_scanning = True
                continue

            file_entries = parse_entries_from_file(rec['path'], root_dir=root_dir)
            used_archives.append(rec['filename'])
            if not file_entries:
                continue

            needed = [e for e in file_entries if e['seq'] > last_seq]
            if needed:
                archive_chunks_rev.append(needed)

            # Bu arşiv dosyası checkpoint sınırına (last_seq veya last_seq+1) ulaştıysa daha eskiye gitme
            if last_seq > 0 and file_entries[0]['seq'] <= last_seq + 1:
                stop_scanning = True

        skipped_archives.reverse()
        used_archives.reverse()

    combined = []
    for chunk in reversed(archive_chunks_rev):
        combined.extend(chunk)
    combined.extend(e for e in active_entries if e['seq'] > last_seq)

    # Kronolojik sıralama + kimlik bazlı kesin tekilleştirme + eski kayıt sızıntı engeli
    dedup = []
    seen_seqs = set()
    for entry in sorted(combined, key=lambda item: (item['seq'], item['id'])):
        if entry['seq'] <= last_seq:
            continue
        if last_id and entry['id'] == last_id:
            continue
        if entry['seq'] in seen_seqs:
            continue
        seen_seqs.add(entry['seq'])
        dedup.append(entry)

    return {
        'entries': dedup,
        'usedArchives': used_archives,
        'skippedArchives': skipped_archives,
        'activeEntryCount': len(active_entries),
        'archiveTotalCount': len(archives),
        'lastSyncedSeq': last_seq,
        'lastSyncedId': last_id,
    }


def get_changelog_status(
    root_dir=ROOT_DIR,
    active_path=None,
    archive_dir=None,
    checkpoint_file=None,
    max_bytes=MAX_ACTIVE_CHANGELOG_BYTES,
    checkpoint=None,
):
    """Editör, API ve CLI için sızıntısız değişiklik günlüğü özetini döndürür."""
    act_p = active_path or os.path.join(root_dir, DEFAULT_ACTIVE_FILENAME)
    arch_d = archive_dir or os.path.join(root_dir, DEFAULT_ARCHIVE_REL_DIR)
    if isinstance(checkpoint, dict):
        cp = dict(empty_checkpoint())
        cp.update(checkpoint)
    else:
        cp = load_checkpoint(checkpoint_file) if checkpoint_file else empty_checkpoint()
    active_bytes = os.path.getsize(act_p) if (os.path.isfile(act_p) and not os.path.islink(act_p)) else 0
    collected = collect_unsynced_entries(act_p, arch_d, cp, root_dir=root_dir)
    highest_seq = get_highest_seq(act_p, arch_d, root_dir=root_dir)
    return {
        'activeFile': os.path.basename(act_p),
        'activeBytes': active_bytes,
        'maxBytes': max_bytes,
        'needsRotation': active_bytes > max_bytes,
        'activeEntryCount': collected['activeEntryCount'],
        'archiveCount': collected['archiveTotalCount'],
        'pendingCount': len(collected['entries']),
        'pendingIds': [e['id'] for e in collected['entries'][:20]],
        'lastSyncedId': cp['lastSyncedId'],
        'lastSyncedSeq': cp['lastSyncedSeq'],
        'latestId': format_entry_id(highest_seq) if highest_seq > 0 else '',
    }


def build_release_notes_for_tag(tag_name, active_path, archive_dir, root_dir=ROOT_DIR):
    """Belirtilen semantik sürüm etiketi (`vX.Y.Z` / `VX.Y.Z`) için `DEGISIKLIKLER.md` ve arşivlerden GitHub Release notları üretir."""
    raw_tag = _strip_single_line(tag_name)
    core = raw_tag.lstrip('vV')
    norm_version = f'V{core}' if core else raw_tag
    norm_tag = f'v{core}' if core else raw_tag

    matched = []
    seen_ids = set()

    # Önce aktif dosyayı, eşleşme yoksa (veya ek kayıtlar için) arşivleri kronolojik tara
    for rec in list_archive_files(archive_dir, root_dir=root_dir):
        for entry in parse_entries_from_file(rec['path'], root_dir=root_dir):
            if str(entry.get('version') or '').strip().upper() == norm_version.upper():
                if entry['id'] not in seen_ids:
                    seen_ids.add(entry['id'])
                    matched.append(entry)

    for entry in parse_entries_from_file(active_path, root_dir=root_dir):
        if str(entry.get('version') or '').strip().upper() == norm_version.upper():
            if entry['id'] not in seen_ids:
                seen_ids.add(entry['id'])
                matched.append(entry)

    matched.sort(key=lambda item: (item['seq'], item['id']))

    if matched:
        first_summary = matched[-1].get('summary') or f'{norm_version} sürüm yayını'
        title = f'{norm_version} — {first_summary}'
        lines = [
            f'# Salih Berat YERCEL — {norm_version} (`{norm_tag}`)',
            '',
            '**Salih Berat YERCEL** (`salihberatyercel.info.tr`) açık kaynak (**GNU GPL v3.0**) Zero-JS kişisel düşünce ve politika notları platformu sürüm notları.',
            '',
        ]
        for entry in matched:
            lines.append(f"## [{entry['id']}] {entry['summary']} ({entry['kind']})")
            lines.append(f"- **Tarih (UTC):** `{entry.get('timestamp') or '-'}`")
            lines.append(f"- **Yazar:** {entry.get('author') or 'Salih Berat YERCEL'}")
            if entry.get('files'):
                files_fmt = ', '.join(f'`{f}`' for f in entry['files'][:25])
                if len(entry['files']) > 25:
                    files_fmt += f' (+{len(entry["files"]) - 25} dosya)'
                lines.append(f'- **Etkilenen Dosyalar:** {files_fmt}')
            lines.append('')
            if entry.get('description'):
                lines.append(entry['description'].strip())
                lines.append('')
        lines.extend([
            '---',
            'Doğrulanabilir kaynak: `DEGISIKLIKLER.md` | Lisans: GNU GPL v3.0 | Üretilen statik site (`son-hal/`): %100 Zero-JS HTML5 + CSS3.',
            '',
        ])
        return {
            'ok': True,
            'found': True,
            'tag': norm_tag,
            'version': norm_version,
            'title': title,
            'entryIds': [e['id'] for e in matched],
            'notes': '\n'.join(lines),
        }

    # Güvenli fallback: ilgili sürüm kaydı DEGISIKLIKLER.md içinde henüz yoksa anlamlı Türkçe not üret
    fallback_title = f'{norm_version} — Sürüm Yayını ({norm_tag})'
    fallback_notes = '\n'.join([
        f'# Salih Berat YERCEL — {norm_version} (`{norm_tag}`)',
        '',
        f'`{norm_tag}` etiketi için `DEGISIKLIKLER.md` veya `Arşiv/Değişiklikler/` altında eşleşen yapılandırılmış kayıt bulunamadı.',
        'Ayrıntılı değişiklik geçmişi için bu etikete ait doğrulanabilir Git commit geçmişini ve `DEGISIKLIKLER.md` dosyasını inceleyebilirsiniz.',
        '',
        '---',
        'Lisans: GNU GPL v3.0 | Üretilen statik site (`son-hal/`): %100 Zero-JS HTML5 + CSS3.',
        '',
    ])
    return {
        'ok': True,
        'found': False,
        'tag': norm_tag,
        'version': norm_version,
        'title': fallback_title,
        'entryIds': [],
        'notes': fallback_notes,
    }


def verify_changelog_integrity(active_path, archive_dir, max_bytes=MAX_ACTIVE_CHANGELOG_BYTES, root_dir=ROOT_DIR):
    """Tüm arşiv ve aktif dosyada tekdüze artan kimlik, tekrarsızlık ve 100 KB sınırını doğrular."""
    errors = []
    seen = set()
    prev_seq = 0

    for rec in list_archive_files(archive_dir, root_dir=root_dir):
        for entry in parse_entries_from_file(rec['path'], root_dir=root_dir):
            if entry['seq'] in seen:
                errors.append(f"Yinelenen kayıt kimliği ({entry['id']}) — {rec['filename']}")
            if entry['seq'] <= prev_seq:
                errors.append(f"Kronolojik sıra ihlali ({entry['id']}) — {rec['filename']}")
            seen.add(entry['seq'])
            prev_seq = entry['seq']

    active_bytes = os.path.getsize(active_path) if os.path.isfile(active_path) else 0
    if active_bytes > max_bytes:
        errors.append(f'Aktif değişiklik dosyası {max_bytes} bayt sınırını aşıyor ({active_bytes} bayt).')

    for entry in parse_entries_from_file(active_path, root_dir=root_dir):
        if entry['seq'] in seen:
            errors.append(f"Yinelenen kayıt kimliği ({entry['id']}) — aktif dosya")
        if entry['seq'] <= prev_seq:
            errors.append(f"Kronolojik sıra ihlali ({entry['id']}) — aktif dosya")
        seen.add(entry['seq'])
        prev_seq = entry['seq']

    return {
        'ok': len(errors) == 0,
        'totalEntries': len(seen),
        'highestId': format_entry_id(prev_seq) if prev_seq > 0 else '',
        'activeBytes': active_bytes,
        'maxBytes': max_bytes,
        'errors': errors,
    }


def default_checkpoint_path(root_dir=ROOT_DIR):
    """Kök `.git` deposu için varsayılan checkpoint dosya yolunu (eski yola geri dönüşlü) döndürür."""
    root_git_cp = os.path.join(root_dir, '.git', 'sby-github-sync.checkpoint.json')
    legacy_cp = os.path.join(root_dir, '.github-sync-work.checkpoint.json')
    if os.path.isdir(os.path.join(root_dir, '.git')):
        if os.path.isfile(root_git_cp) or not os.path.isfile(legacy_cp):
            return root_git_cp
    return legacy_cp


def main(argv=None):
    parser = argparse.ArgumentParser(
        description='Salih Berat YERCEL — Aktif Değişiklik Yorum Dosyası ve 100 KB Arşiv Rotasyon Aracı.'
    )
    parser.add_argument('--active-file', default=os.path.join(ROOT_DIR, DEFAULT_ACTIVE_FILENAME))
    parser.add_argument('--archive-dir', default=os.path.join(ROOT_DIR, DEFAULT_ARCHIVE_REL_DIR))
    parser.add_argument('--checkpoint-file', default=default_checkpoint_path(ROOT_DIR))
    parser.add_argument('--max-bytes', type=int, default=MAX_ACTIVE_CHANGELOG_BYTES)
    parser.add_argument('--json', action='store_true', help='JSON çıktısı üretir.')

    sub = parser.add_subparsers(dest='command')

    add_p = sub.add_parser('add', help='Aktif değişiklik dosyasına yeni yapılandırılmış yorum ekler.')
    add_p.add_argument('--version', required=True, help='Sürüm etiketi (örn. V9.4.0).')
    add_p.add_argument('--kind', default='FEATURE', choices=VALID_KINDS, help='İşlem türü.')
    add_p.add_argument('--author', default='Yapay Zeka Ajanı', help='Değişikliği kaydeden yazar/ajan.')
    add_p.add_argument('--summary', required=True, help='Tek satır yalın Türkçe özet.')
    add_p.add_argument('--files', default='', help='Virgülle ayrılmış etkilenen dosya/modül listesi.')
    add_p.add_argument('--description', required=True, help='Yalın Türkçe ayrıntılı değişiklik açıklaması.')
    add_p.add_argument('--json', action='store_true', dest='sub_json', help='JSON çıktısı üretir.')

    for sub_name, sub_help in (
        ('status', 'Aktif dosya boyutu, arşiv sayısı ve bekleyen yorum durumunu gösterir.'),
        ('pending', 'Son senkronizasyon işaretçisinden sonraki bekleyen yorumları listeler.'),
        ('rotate', '100 KB sınırı aşılmışsa aktif dosyayı Arşiv/Değişiklikler altına taşır.'),
        ('verify', 'Aktif dosya ve arşivlerin bütünlüğünü ve 100 KB sınırını doğrular.'),
    ):
        sp = sub.add_parser(sub_name, help=sub_help)
        sp.add_argument('--json', action='store_true', dest='sub_json', help='JSON çıktısı üretir.')

    rel_p = sub.add_parser('release-notes', help='Belirtilen semantik etiket (vX.Y.Z) için DEGISIKLIKLER.md üzerinden GitHub Release notları çıkarır.')
    rel_p.add_argument('--tag', required=True, help='Semantik sürüm etiketi (örn. v9.11.0).')
    rel_p.add_argument('--output', default='', help='İsteğe bağlı Markdown çıktı dosya yolu.')
    rel_p.add_argument('--json', action='store_true', dest='sub_json', help='JSON çıktısı üretir.')

    args = parser.parse_args(argv)
    args.json = bool(args.json or getattr(args, 'sub_json', False))
    cmd = args.command or 'status'

    if cmd == 'release-notes':
        rel_res = build_release_notes_for_tag(
            args.tag,
            args.active_file,
            args.archive_dir,
            root_dir=ROOT_DIR,
        )
        if getattr(args, 'output', ''):
            _atomic_write_replace(args.output, rel_res['notes'])
        if args.json:
            print(json.dumps(rel_res, ensure_ascii=False, indent=2))
        else:
            print(rel_res['notes'], end='')
        return 0

    if cmd == 'add':
        res = append_changelog_entry(
            args.active_file,
            args.archive_dir,
            version=args.version,
            kind=args.kind,
            author=args.author,
            summary=args.summary,
            files=args.files,
            description=args.description,
            max_bytes=args.max_bytes,
            root_dir=ROOT_DIR,
        )
        if args.json:
            print(json.dumps(res, ensure_ascii=False, indent=2))
        else:
            rot_note = f" (rotasyon yapıldı -> {os.path.basename(res['archivePath'])})" if res['rotated'] else ''
            print(f"Kayıt eklendi: {res['entry']['id']} ({res['entry']['version']}) — {res['activeBytes']} / {res['maxBytes']} bayt{rot_note}")
        return 0

    if cmd == 'pending':
        cp = load_checkpoint(args.checkpoint_file)
        col = collect_unsynced_entries(args.active_file, args.archive_dir, cp, root_dir=ROOT_DIR)
        if args.json:
            print(json.dumps(col, ensure_ascii=False, indent=2))
        else:
            print(f"Bekleyen değişiklik yorumu: {len(col['entries'])} (son eşitlenen: {col['lastSyncedId'] or 'yok'})")
            for e in col['entries']:
                print(f"  - [{e['id']}] {e['version']} ({e['kind']}): {e['summary']}")
        return 0

    if cmd == 'rotate':
        res = rotate_if_needed(args.active_file, args.archive_dir, max_bytes=args.max_bytes, root_dir=ROOT_DIR)
        if args.json:
            print(json.dumps(res, ensure_ascii=False, indent=2))
        else:
            if res['rotated']:
                print(f"Rotasyon tamamlandı: {res['archivePath']} (yeni aktif boyut: {res['activeBytes']} bayt)")
            else:
                print(f"Rotasyon gerekmedi (aktif boyut: {res['activeBytes']} / {args.max_bytes} bayt)")
        return 0

    if cmd == 'verify':
        res = verify_changelog_integrity(args.active_file, args.archive_dir, max_bytes=args.max_bytes, root_dir=ROOT_DIR)
        if args.json:
            print(json.dumps(res, ensure_ascii=False, indent=2))
        else:
            print(f"Bütünlük: {'GEÇTİ' if res['ok'] else 'HATA'} | Toplam kayıt: {res['totalEntries']} | Aktif: {res['activeBytes']} / {res['maxBytes']} bayt")
            for err in res['errors']:
                print(f"  - {err}", file=sys.stderr)
        return 0 if res['ok'] else 2

    st = get_changelog_status(
        root_dir=ROOT_DIR,
        active_path=args.active_file,
        archive_dir=args.archive_dir,
        checkpoint_file=args.checkpoint_file,
        max_bytes=args.max_bytes,
    )
    if args.json:
        print(json.dumps(st, ensure_ascii=False, indent=2))
    else:
        print(
            f"Aktif Günlük: {st['activeFile']} ({st['activeBytes']} / {st['maxBytes']} bayt) | "
            f"Arşiv: {st['archiveCount']} | Bekleyen: {st['pendingCount']} | Son Eşitlenen: {st['lastSyncedId'] or 'yok'}"
        )
    return 0


if __name__ == '__main__':
    sys.exit(main())
