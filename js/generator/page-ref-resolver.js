/**
 * @fileoverview Ortam-bağımsız genel iç sayfa referansı, URL normalizasyonu,
 * güvenli satır-içi kalın metin (`**...**` ve `*...*` -> `<strong>`) ve
 * Markdown-tarzı satır-içi bağlantı (`[etiket](hedef)`) çözümleyicisi.
 */
window.SalihBeratStudio.registerModule('generator/page-ref-resolver', function (SBS) {
  'use strict';

  const {
    escapeHtml,
    sanitizeExternalUrl,
    normalizeInternalOrExternalUrl
  } = SBS.utils;

  function listSitePageReferences(state) {
    const st = state || SBS.state || {};
    const table = SBS.generator.buildSiteRouteTable(st);
    const refs = [
      {
        id: 'ana-sayfa',
        filename: 'index.html',
        label: (st.site && st.site.navHomeLabel) || 'Ana Sayfa',
        groupLabel: 'Ana Sayfalar',
        suggestedAnchors: [
          { anchor: 'kimlik', label: 'Kimlik ve Portre' },
          { anchor: 'ilkeler', label: 'Temel İlkeler' },
          { anchor: 'secili-notlar', label: 'Seçili Notlar' },
          { anchor: 'iletisim', label: 'İletişim' }
        ]
      },
      {
        id: 'notlar',
        filename: 'notlar.html',
        label: (st.site && st.site.navNotesLabel) || 'Notlar',
        groupLabel: 'Ana Sayfalar',
        suggestedAnchors: [
          { anchor: 'not-suzgeci', label: 'Kategori Süzgeci' },
          { anchor: 'not-listesi', label: 'Notlar Listesi' }
        ]
      }
    ];

    table.notePages.forEach(entry => {
      refs.push({
        id: entry.id,
        filename: entry.filename,
        label: (entry.note && entry.note.title) || entry.filename,
        groupLabel: 'Yayınlanmış Notlar',
        suggestedAnchors: [
          { anchor: 'not-metni', label: 'Not Metni' },
          { anchor: 'kaynaklar', label: 'Kaynaklar ve Referanslar' }
        ]
      });
    });

    return refs;
  }

  function normalizeStoredReference(rawRef, opts) {
    const st = (opts && opts.state) || SBS.state || {};
    const domain = (st.site && st.site.domain) || 'salihberatyercel.info.tr';
    return normalizeInternalOrExternalUrl(rawRef, domain);
  }

  function resolveStaticPageHref(rawRef, opts) {
    const st = (opts && opts.state) || SBS.state || {};
    const table = (opts && opts.routeTable) || SBS.generator.buildSiteRouteTable(st);
    const norm = normalizeStoredReference(rawRef, { state: st });
    if (!norm) return { href: '', isExternal: false };

    if (norm.startsWith('#')) {
      return { href: norm, isExternal: false };
    }
    if (/^https?:\/\//i.test(norm)) {
      const safe = sanitizeExternalUrl(norm, '');
      return { href: safe, isExternal: Boolean(safe) };
    }

    const hashIdx = norm.indexOf('#');
    const base = hashIdx === -1 ? norm : norm.slice(0, hashIdx);
    const anchor = hashIdx === -1 ? '' : norm.slice(hashIdx);

    const byId = table.byId.get(base);
    if (byId) {
      return { href: byId.filename + anchor, isExternal: false };
    }
    const byFn = table.byFilename.get(base.toLowerCase());
    if (byFn) {
      return { href: byFn.filename + anchor, isExternal: false };
    }
    if (/^[a-z0-9-]{1,120}\.html$/i.test(base)) {
      return { href: base.toLowerCase() + anchor, isExternal: false };
    }
    return { href: '', isExternal: false };
  }

  /**
   * Yıldızlı kalın metin (`**...**` ve `*...*`) işaretçilerini tek geçişli
   * güvenli jetonlara ayırır; kapanmamış yıldızları, boş `**`, madde işaretlerini
   * ve kelime içi çarpımları (`2*3*4`) bozmaz.
   */
  function parseInlineBoldTokens(rawText) {
    const text = String(rawText || '');
    const tokens = [];
    let idx = 0;
    const len = text.length;

    while (idx < len) {
      const starPos = text.indexOf('*', idx);
      if (starPos === -1) {
        tokens.push({ bold: false, text: text.slice(idx) });
        break;
      }

      if (starPos > idx) {
        tokens.push({ bold: false, text: text.slice(idx, starPos) });
      }

      const isDouble = text.charAt(starPos + 1) === '*';
      const delim = isDouble ? '**' : '*';
      const delimLen = delim.length;
      const prevCh = starPos > 0 ? text.charAt(starPos - 1) : '';
      const nextCh = text.charAt(starPos + delimLen);

      const wordCharBefore = !isDouble && /[A-Za-z0-9ÇĞİÖŞÜçğıöşü]/.test(prevCh);
      if (!nextCh || /\s/.test(nextCh) || nextCh === '*' || wordCharBefore) {
        tokens.push({ bold: false, text: delim });
        idx = starPos + delimLen;
        continue;
      }

      let closePos = text.indexOf(delim, starPos + delimLen);
      while (closePos !== -1) {
        const inner = text.slice(starPos + delimLen, closePos);
        const charBeforeClose = inner.charAt(inner.length - 1);
        const charAfterClose = text.charAt(closePos + delimLen);
        const wordCharAfter = !isDouble && /[A-Za-z0-9ÇĞİÖŞÜçğıöşü]/.test(charAfterClose);
        if (inner.length > 0 && !/\s/.test(charBeforeClose) && !inner.includes('\n') && !wordCharAfter) {
          tokens.push({ bold: true, text: inner });
          idx = closePos + delimLen;
          closePos = -2;
          break;
        }
        closePos = text.indexOf(delim, closePos + 1);
      }

      if (closePos !== -2) {
        tokens.push({ bold: false, text: delim });
        idx = starPos + delimLen;
      }
    }

    return tokens;
  }

  function formatInlineBoldText(rawText) {
    return parseInlineBoldTokens(rawText)
      .map(tok => tok.bold ? ('<strong>' + escapeHtml(tok.text) + '</strong>') : escapeHtml(tok.text))
      .join('');
  }

  function stripInlineBoldMarkers(rawText) {
    return parseInlineBoldTokens(rawText).map(tok => tok.text).join('');
  }

  function renderInlineLinksInText(rawText, opts) {
    const text = String(rawText || '');
    const linkRe = /\[([^\]\n]{1,160})\]\(([^)\s\n]{1,400})\)/g;
    let out = '';
    let lastIndex = 0;
    let m;

    while ((m = linkRe.exec(text)) !== null) {
      if (m.index > lastIndex) {
        out += formatInlineBoldText(text.slice(lastIndex, m.index));
      }
      const label = m[1];
      const rawTarget = m[2];
      const resolved = resolveStaticPageHref(rawTarget, opts);
      if (resolved.href) {
        const relAttr = resolved.isExternal ? ' target="_blank" rel="noopener noreferrer"' : '';
        out += `<a class="inline-prose-link" href="${escapeHtml(resolved.href)}"${relAttr}>${formatInlineBoldText(label)}</a>`;
      } else {
        out += formatInlineBoldText(m[0]);
      }
      lastIndex = linkRe.lastIndex;
    }

    if (lastIndex < text.length) {
      out += formatInlineBoldText(text.slice(lastIndex));
    }
    return out;
  }

  function normalizeInternalUrlsInText(rawText, opts) {
    const text = String(rawText || '');
    let replacedCount = 0;
    const linkRe = /\[([^\]\n]{1,160})\]\(([^)\s\n]{1,400})\)/g;
    const out = text.replace(linkRe, function (full, label, target) {
      const norm = normalizeStoredReference(target, opts);
      if (norm && norm !== target) {
        replacedCount += 1;
        return `[${label}](${norm})`;
      }
      return full;
    });
    return { text: out, replacedCount };
  }

  SBS.generator.listSitePageReferences = listSitePageReferences;
  SBS.generator.normalizeStoredReference = normalizeStoredReference;
  SBS.generator.resolveStaticPageHref = resolveStaticPageHref;
  SBS.generator.formatInlineBoldText = formatInlineBoldText;
  SBS.generator.stripInlineBoldMarkers = stripInlineBoldMarkers;
  SBS.generator.renderInlineLinksInText = renderInlineLinksInText;
  SBS.generator.normalizeInternalUrlsInText = normalizeInternalUrlsInText;
});
