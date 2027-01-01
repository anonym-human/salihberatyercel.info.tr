/**
 * @fileoverview XSS'e karşı HTML kaçışı, dış bağlantı (`http:`/`https:`), e-posta ve
 * medya doğrulaması, Türkçe uyumlu slug ve kategori normalizasyonu, takvim doğrulamalı
 * tarih yardımcıları, okuma süresi tahmini, toast bildirimi ve özel onay modalını sağlar.
 */
window.SalihBeratStudio.registerModule('core/utils', function (SBS) {
  'use strict';

  function escapeHtml(str) {
    if (str === null || str === undefined) return '';
    return String(str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#039;');
  }

  function isSafeStaticSvgDataUri(cleaned) {
    const m = String(cleaned || '').match(/^data:image\/svg\+xml;base64,([A-Za-z0-9+/=]+)$/i);
    if (!m) return false;
    try {
      const bin = atob(m[1]);
      if (!/<svg[\s>]/i.test(bin)) return false;
      if (/<(?:script|foreignObject|iframe|object|embed|applet)\b/i.test(bin)) return false;
      if (/\son[a-z]+\s*=/i.test(bin)) return false;
      if (/(?:javascript|vbscript):/i.test(bin)) return false;
      if (/data:\s*(?:text\/html|image\/svg\+xml|application\/javascript)/i.test(bin)) return false;
      return true;
    } catch (e) {
      return false;
    }
  }

  function sanitizeStaticMediaSrc(rawSrc, kind = 'image', opts) {
    if (typeof rawSrc !== 'string') return '';
    const cleaned = rawSrc.replace(/[\u0000-\u001f\u007f]/g, '').trim();
    if (!cleaned) return '';
    if (kind === 'image') {
      if (/^data:image\/(?:png|jpeg|jpg|webp|gif);base64,[A-Za-z0-9+/=]+$/i.test(cleaned)) {
        return cleaned;
      }
      if (opts && opts.allowSvg && isSafeStaticSvgDataUri(cleaned)) {
        return cleaned;
      }
      if (/^assets\/[A-Za-z0-9][A-Za-z0-9._-]{0,120}\.(?:png|jpe?g|webp|gif|svg)$/i.test(cleaned)) {
        return cleaned;
      }
    }
    return '';
  }

  function sanitizeExternalUrl(rawUrl, fallback = '') {
    if (typeof rawUrl !== 'string') return fallback;
    const cleaned = rawUrl.replace(/[\u0000-\u001f\u007f]/g, '').trim();
    if (!cleaned) return fallback;
    try {
      const parsed = new URL(cleaned);
      const proto = String(parsed.protocol || '').toLowerCase();
      if (parsed.username || parsed.password || !parsed.hostname) {
        return fallback;
      }
      if (proto === 'http:' || proto === 'https:') {
        return parsed.href;
      }
      return fallback;
    } catch (e) {
      return fallback;
    }
  }

  function sanitizePublicRepoUrl(rawUrl, fallback = '') {
    const safe = sanitizeExternalUrl(rawUrl, '');
    if (!safe) return fallback;
    try {
      const parsed = new URL(safe);
      if (String(parsed.protocol || '').toLowerCase() !== 'https:') return fallback;
      if (parsed.username || parsed.password) return fallback;
      const host = String(parsed.hostname || '').toLowerCase().replace(/\.$/, '');
      if (!host || host.indexOf('.') === -1) return fallback;
      if (
        host === 'localhost' ||
        host === '::1' ||
        host === '[::1]' ||
        host === '0.0.0.0' ||
        host.startsWith('[') ||
        host.endsWith('.local') ||
        host.endsWith('.internal') ||
        host.endsWith('.lan') ||
        host.endsWith('.home')
      ) {
        return fallback;
      }
      if (
        /^127\./.test(host) ||
        /^10\./.test(host) ||
        /^192\.168\./.test(host) ||
        /^169\.254\./.test(host) ||
        /^172\.(1[6-9]|2\d|3[0-1])\./.test(host)
      ) {
        return fallback;
      }
      return parsed.href;
    } catch (e) {
      return fallback;
    }
  }

  function sanitizeEmailAddress(rawEmail, fallback = '') {
    if (typeof rawEmail !== 'string') return fallback;
    const cleaned = rawEmail.replace(/[\u0000-\u001f\u007f\s]+/g, '').trim();
    if (!cleaned || cleaned.length > 254) return fallback;
    const atIdx = cleaned.indexOf('@');
    if (atIdx <= 0 || atIdx !== cleaned.lastIndexOf('@')) return fallback;
    const localPart = cleaned.slice(0, atIdx);
    const domainPart = cleaned.slice(atIdx + 1);
    if (localPart.startsWith('.') || localPart.endsWith('.') || localPart.indexOf('..') !== -1) {
      return fallback;
    }
    if (!/^[A-Za-z0-9._+-]{1,64}$/.test(localPart)) return fallback;
    if (!/^[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)+$/.test(domainPart)) {
      return fallback;
    }
    const tld = domainPart.slice(domainPart.lastIndexOf('.') + 1);
    if (tld.length < 2) return fallback;
    return cleaned;
  }

  function normalizeInternalOrExternalUrl(rawRef, siteDomain = 'salihberatyercel.info.tr') {
    if (typeof rawRef !== 'string') return '';
    const cleaned = rawRef.replace(/[\u0000-\u001f\u007f]/g, '').trim();
    if (!cleaned) return '';

    const anchorMatch = cleaned.indexOf('#');
    const rawBase = anchorMatch === -1 ? cleaned : cleaned.slice(0, anchorMatch);
    const rawHash = anchorMatch === -1 ? '' : cleaned.slice(anchorMatch + 1).trim();
    const safeAnchor = /^[A-Za-z0-9._-]{1,120}$/.test(rawHash) ? rawHash : '';

    if (cleaned.charAt(0) === '#') {
      return safeAnchor ? ('#' + safeAnchor) : '';
    }

    const tokenNoPrefix = rawBase.toLowerCase().startsWith('sayfa:')
      ? rawBase.slice('sayfa:'.length).trim()
      : rawBase.trim();

    if (/^(?:ana-sayfa|notlar)$/i.test(tokenNoPrefix) || /^note:[a-z0-9-]+$/i.test(tokenNoPrefix)) {
      return tokenNoPrefix.toLowerCase() + (safeAnchor ? '#' + safeAnchor : '');
    }

    const cleanDomain = String(siteDomain || 'salihberatyercel.info.tr')
      .trim()
      .toLowerCase()
      .replace(/^https?:\/\//, '')
      .replace(/\/.*$/, '');

    function extractHtmlFilename(rawPath) {
      let p = String(rawPath || '').trim().replace(/\\/g, '/');
      if (!p || p === '/') return 'index.html';
      p = p.replace(/^\/+/, '');
      if (p === 'son-hal' || p === 'son-hal/') return 'index.html';
      if (p.indexOf('son-hal/') === 0) p = p.slice('son-hal/'.length);
      if (!p) return 'index.html';
      const lastSeg = p.split('/').pop();
      if (lastSeg && /^[a-z0-9-]{1,120}\.html$/i.test(lastSeg)) {
        return lastSeg.toLowerCase();
      }
      return '';
    }

    if (!/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(tokenNoPrefix) && !tokenNoPrefix.startsWith('//')) {
      let rel = tokenNoPrefix.replace(/^\.\//, '');
      if (rel.indexOf('?') !== -1) rel = rel.split('?')[0];
      const fname = extractHtmlFilename(rel);
      if (!fname) return '';
      return fname + (safeAnchor ? '#' + safeAnchor : '');
    }

    const safeExt = sanitizeExternalUrl(cleaned, '');
    if (!safeExt) return '';
    try {
      const parsed = new URL(safeExt);
      const host = String(parsed.hostname || '').toLowerCase().replace(/\.$/, '');
      const isLocal = host === '127.0.0.1' || host === 'localhost' || host === '[::1]' || host === '::1';
      const isOwnDomain = cleanDomain && (host === cleanDomain || host === ('www.' + cleanDomain));
      if (isLocal || isOwnDomain) {
        const fname = extractHtmlFilename(parsed.pathname);
        if (fname) {
          const parsedAnchor = /^[A-Za-z0-9._-]{1,120}$/.test(String(parsed.hash || '').replace(/^#/, ''))
            ? String(parsed.hash || '').replace(/^#/, '')
            : '';
          return fname + (parsedAnchor ? '#' + parsedAnchor : '');
        }
        if (isLocal) return '';
      }
      return safeExt;
    } catch (e) {
      return '';
    }
  }

  function safeJsonForScript(value) {
    let serialized = 'null';
    try {
      const out = JSON.stringify(value === undefined ? null : value);
      if (out !== undefined) serialized = out;
    } catch (e) {
      serialized = 'null';
    }
    return String(serialized)
      .replace(/</g, '\\u003c')
      .replace(/>/g, '\\u003e')
      .replace(/&/g, '\\u0026')
      .replace(/\u2028/g, '\\u2028')
      .replace(/\u2029/g, '\\u2029');
  }

  const VALID_PREVIEW_PAGES = new Set(['ana-sayfa', 'notlar']);

  function isNotePreviewPage(pageId) {
    if (typeof pageId !== 'string') return false;
    return /^note:[a-z0-9-]+$/.test(pageId.trim());
  }

  function isValidPreviewPage(pageId) {
    if (typeof pageId !== 'string') return false;
    const clean = pageId.trim();
    return VALID_PREVIEW_PAGES.has(clean) || isNotePreviewPage(clean);
  }

  function isValidPreviewAnchor(anchorId) {
    if (typeof anchorId !== 'string') return false;
    return /^[A-Za-z0-9._-]{1,120}$/.test(anchorId.trim());
  }

  function resolveRouteTokenToPreviewTarget(rawToken) {
    if (typeof rawToken !== 'string') return null;
    const clean = rawToken.replace(/^#/, '').trim().toLowerCase();
    if (!clean) return null;
    if (clean === 'ana-sayfa' || clean === 'index.html') {
      return { page: 'ana-sayfa', anchor: '' };
    }
    if (clean === 'notlar' || clean === 'notlar.html') {
      return { page: 'notlar', anchor: '' };
    }
    if (isNotePreviewPage(clean)) {
      return { page: clean, anchor: '' };
    }
    if (/^[a-z0-9-]+\.html$/.test(clean)) {
      const slugPart = clean.slice(0, -5);
      if (slugPart && slugPart !== 'index' && slugPart !== 'notlar' && slugPart !== '404') {
        return { page: 'note:' + slugPart, anchor: '' };
      }
    }
    return null;
  }

  function toTrLower(text) {
    return String(text || '')
      .replace(/İ/g, 'i')
      .replace(/I/g, 'ı')
      .toLowerCase();
  }

  function slugifyTurkish(text, fallback = 'not') {
    const raw = toTrLower(text)
      .replace(/ç/g, 'c')
      .replace(/ğ/g, 'g')
      .replace(/ı/g, 'i')
      .replace(/ö/g, 'o')
      .replace(/ş/g, 's')
      .replace(/ü/g, 'u')
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .replace(/-{2,}/g, '-')
      .slice(0, 72);
    return raw || fallback;
  }

  function ensureUniqueSlug(candidate, usedSlugs, fallback = 'not') {
    const base = slugifyTurkish(candidate, fallback);
    if (!usedSlugs.has(base)) {
      usedSlugs.add(base);
      return base;
    }
    let idx = 2;
    while (usedSlugs.has(base + '-' + idx)) {
      idx += 1;
    }
    const unique = base + '-' + idx;
    usedSlugs.add(unique);
    return unique;
  }

  function normalizeSingleWordCategory(raw, fallback = 'Genel') {
    const cleaned = String(raw || '')
      .replace(/[\u0000-\u001f\u007f]+/g, ' ')
      .trim();
    if (!cleaned) return fallback;
    const firstToken = cleaned.split(/[\s/,;|]+/)[0] || '';
    const letters = firstToken.replace(/[^A-Za-zÇĞİÖŞÜçğıöşü0-9-]+/g, '').slice(0, 28);
    if (!letters) return fallback;
    return letters.charAt(0).toLocaleUpperCase('tr-TR') + letters.slice(1);
  }

  function isItemSuspended(item) {
    return Boolean(item && item.suspended === true);
  }

  function getActiveItems(list) {
    return (Array.isArray(list) ? list : []).filter(item => item && item.suspended !== true);
  }

  function getNoteSummaryMaxLength() {
    return Number((SBS.config && SBS.config.NOTE_SUMMARY_MAX_LENGTH) || 320);
  }

  function validateNoteSummaries(notesList) {
    const maxLen = getNoteSummaryMaxLength();
    const list = Array.isArray(notesList) ? notesList : [];
    const violations = [];
    list.forEach((n, idx) => {
      if (!n || typeof n !== 'object') return;
      const len = String(n.summary || '').trim().length;
      if (len > maxLen) {
        violations.push({
          id: n.id || ('note-' + idx),
          title: n.title || ('Not #' + (idx + 1)),
          length: len,
          maxLength: maxLen
        });
      }
    });
    return {
      ok: violations.length === 0,
      maxLength: maxLen,
      violations
    };
  }

  function isValidCalendarDate(year, month, day) {
    if (!Number.isInteger(year) || !Number.isInteger(month) || !Number.isInteger(day)) return false;
    if (year < 1970 || year > 2100 || month < 1 || month > 12 || day < 1 || day > 31) return false;
    const d = new Date(Date.UTC(year, month - 1, day));
    return (
      d.getUTCFullYear() === year &&
      (d.getUTCMonth() + 1) === month &&
      d.getUTCDate() === day
    );
  }

  function isValidIsoDateString(isoStr) {
    const m = String(isoStr || '').trim().match(/^(\d{4})-(\d{2})-(\d{2})$/);
    if (!m) return false;
    return isValidCalendarDate(Number(m[1]), Number(m[2]), Number(m[3]));
  }

  const TR_MONTHS = [
    'Ocak', 'Şubat', 'Mart', 'Nisan', 'Mayıs', 'Haziran',
    'Temmuz', 'Ağustos', 'Eylül', 'Ekim', 'Kasım', 'Aralık'
  ];

  function formatTurkishDate(isoStr) {
    if (!isValidIsoDateString(isoStr)) return String(isoStr || '').trim();
    const parts = String(isoStr).trim().split('-');
    const year = Number(parts[0]);
    const month = Number(parts[1]);
    const day = Number(parts[2]);
    return `${day} ${TR_MONTHS[month - 1]} ${year}`;
  }

  function getIsoDateString(dateObj) {
    const d = (dateObj instanceof Date && !isNaN(dateObj.getTime())) ? dateObj : new Date();
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    return `${y}-${m}-${day}`;
  }

  function format24HourTime(dateObj, includeSeconds = false) {
    const d = (dateObj instanceof Date && !isNaN(dateObj.getTime())) ? dateObj : new Date();
    const hh = String(d.getHours()).padStart(2, '0');
    const mm = String(d.getMinutes()).padStart(2, '0');
    if (!includeSeconds) return `${hh}:${mm}`;
    const ss = String(d.getSeconds()).padStart(2, '0');
    return `${hh}:${mm}:${ss}`;
  }

  function formatTimeShort(tsMs) {
    const n = Number(tsMs);
    if (!Number.isFinite(n) || n <= 0) return '';
    return format24HourTime(new Date(n), false);
  }

  function estimateReadingTimeMinutes(text) {
    const words = String(text || '')
      .replace(/[#*`_\[\]()]/g, ' ')
      .trim()
      .split(/\s+/)
      .filter(Boolean).length;
    if (words <= 0) return 1;
    return Math.max(1, Math.round(words / 210));
  }

  let toastTimer = null;

  function showToast(msg) {
    const el = document.getElementById('studioToast');
    if (!el) return;
    el.textContent = String(msg || '');
    el.classList.add('show');
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      el.classList.remove('show');
    }, 3200);
  }

  let confirmCallback = null;

  function showConfirmModal(message, onConfirm) {
    const modal = document.getElementById('confirmModal');
    const textEl = document.getElementById('confirmModalText');
    if (!modal || !textEl) {
      if (typeof onConfirm === 'function') onConfirm();
      return;
    }
    textEl.textContent = String(message || 'Bu işlemi onaylıyor musunuz?');
    confirmCallback = typeof onConfirm === 'function' ? onConfirm : null;
    modal.style.display = 'flex';
    const yesBtn = document.getElementById('confirmModalYesBtn');
    if (yesBtn) {
      try { yesBtn.focus(); } catch (e) {}
    }
  }

  function closeConfirmModal() {
    const modal = document.getElementById('confirmModal');
    if (modal) modal.style.display = 'none';
    confirmCallback = null;
  }

  function bindConfirmModal() {
    const modal = document.getElementById('confirmModal');
    const yesBtn = document.getElementById('confirmModalYesBtn');
    if (modal && !modal.dataset.bound) {
      modal.dataset.bound = '1';
      modal.addEventListener('click', function (ev) {
        if (ev.target === modal) closeConfirmModal();
      });
    }
    if (yesBtn && !yesBtn.dataset.bound) {
      yesBtn.dataset.bound = '1';
      yesBtn.addEventListener('click', function () {
        const cb = confirmCallback;
        closeConfirmModal();
        if (typeof cb === 'function') cb();
      });
    }
  }

  SBS.utils = {
    escapeHtml,
    sanitizeStaticMediaSrc,
    sanitizeExternalUrl,
    sanitizePublicRepoUrl,
    sanitizeEmailAddress,
    normalizeInternalOrExternalUrl,
    safeJsonForScript,
    isNotePreviewPage,
    isValidPreviewPage,
    isValidPreviewAnchor,
    resolveRouteTokenToPreviewTarget,
    toTrLower,
    slugifyTurkish,
    ensureUniqueSlug,
    normalizeSingleWordCategory,
    isItemSuspended,
    getActiveItems,
    getNoteSummaryMaxLength,
    validateNoteSummaries,
    isValidCalendarDate,
    isValidIsoDateString,
    formatTurkishDate,
    getIsoDateString,
    format24HourTime,
    formatTimeShort,
    estimateReadingTimeMinutes,
    showToast,
    showConfirmModal,
    closeConfirmModal,
    bindConfirmModal
  };

  SBS.exportGlobals({
    showToast,
    showConfirmModal,
    closeConfirmModal
  });
});
