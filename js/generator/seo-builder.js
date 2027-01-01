/**
 * @fileoverview Sıfır-`<script>` (JSON-LD olmadan) HTML5 Microdata (`Person`,
 * `WebSite`, `ProfilePage`, `CollectionPage`, `BlogPosting`, `BreadcrumbList`,
 * `ImageObject`), cümle-sınırı duyarlı meta açıklamalar ve Open Graph / Twitter
 * üstveri etiketleri üreticisi.
 */
window.SalihBeratStudio.registerModule('generator/seo-builder', function (SBS) {
  'use strict';

  const { escapeHtml, getActiveItems, isValidIsoDateString, getIsoDateString } = SBS.utils;

  function findCompleteSentenceWithin(rawText, maxLen = 160) {
    const plain = (SBS.generator && typeof SBS.generator.stripInlineBoldMarkers === 'function')
      ? SBS.generator.stripInlineBoldMarkers(rawText)
      : String(rawText || '');
    const clean = plain.replace(/\s+/g, ' ').trim();
    if (!clean) return '';
    if (clean.length <= maxLen) return clean;

    const slice = clean.slice(0, maxLen);
    const abbrRe = /(?:^|\s)(?:vb|vs|bkz|ör|dr|prof|doç|av|no|mad|m|\d+)\.$/i;
    let bestEnd = -1;
    for (let i = slice.length - 1; i >= 48; i -= 1) {
      const ch = slice.charAt(i);
      if (ch === '.' || ch === '!' || ch === '?') {
        const candidate = slice.slice(0, i + 1);
        if (ch === '.' && abbrRe.test(candidate)) continue;
        bestEnd = i + 1;
        break;
      }
    }
    if (bestEnd > 0) return slice.slice(0, bestEnd).trim();
    const lastSpace = slice.lastIndexOf(' ');
    return (lastSpace > 48 ? slice.slice(0, lastSpace) : slice).replace(/[,;:\-–—]+$/, '').trim() + '.';
  }

  function resolveLatestIsoDate(state) {
    const st = state || SBS.state || {};
    const activeNotes = getActiveItems(st.notes);
    let latest = '';
    activeNotes.forEach(n => {
      const d = isValidIsoDateString(n.updatedDate) ? n.updatedDate : (isValidIsoDateString(n.publishedDate) ? n.publishedDate : '');
      if (d && d > latest) latest = d;
    });
    return latest || getIsoDateString();
  }

  function getPageSchemaType(pageEntry) {
    if (!pageEntry) return 'ProfilePage';
    if (pageEntry.kind === 'home') return 'ProfilePage';
    if (pageEntry.kind === 'notes') return 'CollectionPage';
    if (pageEntry.kind === 'note') return 'WebPage';
    return 'WebPage';
  }

  function resolvePageSeoMeta(state, pageEntry, routeTable) {
    const st = state || SBS.state || {};
    const table = routeTable || SBS.generator.buildSiteRouteTable(st);
    const entry = pageEntry || table.corePages['ana-sayfa'];
    const siteTitle = (st.site && st.site.title) || 'Salih Berat YERCEL';
    const fullName = (st.profile && st.profile.fullName) || siteTitle;
    const latestDate = resolveLatestIsoDate(st);

    if (entry.kind === 'not-found') {
      return {
        title: `Sayfa Bulunamadı (404) — ${siteTitle}`,
        description: `${siteTitle} kişisel düşünce ve politika notları platformunda aradığınız sayfa bulunamadı.`,
        canonicalUrl: entry.canonicalUrl,
        robots: 'noindex, follow',
        ogType: 'website',
        ogImage: table.baseUrl + '/assets/og-card.svg',
        lastmod: latestDate,
        changefreq: 'monthly',
        priority: '0.1'
      };
    }

    if (entry.kind === 'notes') {
      const activeCount = getActiveItems(st.notes).length;
      return {
        title: `Notlar — ${siteTitle}`,
        description: findCompleteSentenceWithin(
          `${fullName} tarafından kaleme alınan ${activeCount} politika önerisi, kurumsal reform ve seküler demokrat sosyal liberal düşünce notu.`,
          160
        ),
        canonicalUrl: entry.canonicalUrl,
        robots: 'index, follow',
        ogType: 'website',
        ogImage: table.baseUrl + '/assets/og-card.svg',
        lastmod: latestDate,
        changefreq: 'weekly',
        priority: '0.9'
      };
    }

    if (entry.kind === 'note' && entry.note) {
      const n = entry.note;
      const desc = findCompleteSentenceWithin(n.summary || n.body || `${n.title} — ${fullName}`, 160);
      const lastmod = isValidIsoDateString(n.updatedDate)
        ? n.updatedDate
        : (isValidIsoDateString(n.publishedDate) ? n.publishedDate : latestDate);
      return {
        title: `${n.title} — ${siteTitle}`,
        description: desc,
        canonicalUrl: entry.canonicalUrl,
        robots: 'index, follow',
        ogType: 'article',
        ogImage: table.baseUrl + '/assets/og-card.svg',
        lastmod,
        publishedDate: isValidIsoDateString(n.publishedDate) ? n.publishedDate : lastmod,
        changefreq: 'monthly',
        priority: '0.8'
      };
    }

    // Home / ProfilePage
    return {
      title: siteTitle,
      description: findCompleteSentenceWithin(
        (st.profile && st.profile.introLead) || `${fullName}: Seküler ve demokrat sosyal liberal bakışla politika üretimi ve kamu düşüncesi notları.`,
        160
      ),
      canonicalUrl: entry.canonicalUrl,
      robots: 'index, follow',
      ogType: 'profile',
      ogImage: table.baseUrl + '/assets/og-card.svg',
      lastmod: latestDate,
      changefreq: 'weekly',
      priority: '1.0'
    };
  }

  function buildSeoHeadMarkup(state, pageEntry, routeTable) {
    const seoMeta = resolvePageSeoMeta(state, pageEntry, routeTable);
    const st = state || SBS.state || {};
    const siteTitle = (st.site && st.site.title) || 'Salih Berat YERCEL';
    const fullName = (st.profile && st.profile.fullName) || siteTitle;

    const lines = [
      `  <title>${escapeHtml(seoMeta.title)}</title>`,
      `  <meta name="description" content="${escapeHtml(seoMeta.description)}">`,
      `  <meta name="author" content="${escapeHtml(fullName)}">`,
      `  <meta name="robots" content="${escapeHtml(seoMeta.robots)}">`,
      `  <link rel="canonical" href="${escapeHtml(seoMeta.canonicalUrl)}">`,
      `  <meta property="og:locale" content="tr_TR">`,
      `  <meta property="og:site_name" content="${escapeHtml(siteTitle)}">`,
      `  <meta property="og:type" content="${escapeHtml(seoMeta.ogType)}">`,
      `  <meta property="og:title" content="${escapeHtml(seoMeta.title)}">`,
      `  <meta property="og:description" content="${escapeHtml(seoMeta.description)}">`,
      `  <meta property="og:url" content="${escapeHtml(seoMeta.canonicalUrl)}">`,
      `  <meta property="og:image" content="${escapeHtml(seoMeta.ogImage)}">`,
      `  <meta name="twitter:card" content="summary_large_image">`,
      `  <meta name="twitter:title" content="${escapeHtml(seoMeta.title)}">`,
      `  <meta name="twitter:description" content="${escapeHtml(seoMeta.description)}">`,
      `  <meta name="twitter:image" content="${escapeHtml(seoMeta.ogImage)}">`
    ];

    return {
      seoMeta,
      headMarkup: lines.join('\n')
    };
  }

  function buildPageMicrodataBlock(state, pageEntry, seoMeta, routeTable) {
    const st = state || SBS.state || {};
    const table = routeTable || SBS.generator.buildSiteRouteTable(st);
    const siteTitle = (st.site && st.site.title) || 'Salih Berat YERCEL';
    const fullName = (st.profile && st.profile.fullName) || siteTitle;
    const roleTitle = (st.profile && st.profile.roleTitle) || '';

    return `  <div class="sr-only" aria-hidden="true">
    <meta itemprop="name" content="${escapeHtml(seoMeta.title)}">
    <meta itemprop="description" content="${escapeHtml(seoMeta.description)}">
    <link itemprop="url" href="${escapeHtml(seoMeta.canonicalUrl)}">
    <meta itemprop="inLanguage" content="tr-TR">
    <div itemprop="isPartOf" itemscope itemtype="https://schema.org/WebSite">
      <meta itemprop="name" content="${escapeHtml(siteTitle)}">
      <link itemprop="url" href="${escapeHtml(table.baseUrl + '/')}">
      <meta itemprop="inLanguage" content="tr-TR">
    </div>
    <div itemprop="author" itemscope itemtype="https://schema.org/Person">
      <meta itemprop="name" content="${escapeHtml(fullName)}">
      <meta itemprop="description" content="${escapeHtml(roleTitle)}">
      <link itemprop="url" href="${escapeHtml(table.baseUrl + '/')}">
    </div>
  </div>`;
  }

  function buildBreadcrumbMicrodataHtml(items, baseUrl) {
    const list = Array.isArray(items) ? items : [];
    if (!list.length) return '';
    const liHtml = list.map((item, idx) => {
      const pos = idx + 1;
      const isLast = idx === list.length - 1;
      const fullUrl = item.href ? (baseUrl + '/' + item.href.replace(/^\/+/, '')) : (baseUrl + '/');
      if (isLast || !item.href) {
        return `<li itemprop="itemListElement" itemscope itemtype="https://schema.org/ListItem"><span itemprop="name" aria-current="page">${escapeHtml(item.label)}</span><meta itemprop="position" content="${pos}"></li>`;
      }
      return `<li itemprop="itemListElement" itemscope itemtype="https://schema.org/ListItem"><a itemprop="item" href="${escapeHtml(item.href)}"><span itemprop="name">${escapeHtml(item.label)}</span></a><meta itemprop="position" content="${pos}"><link itemprop="url" href="${escapeHtml(fullUrl)}"></li>`;
    }).join('');
    return `<nav class="breadcrumb" aria-label="Sayfa konumu"><ol itemscope itemtype="https://schema.org/BreadcrumbList">${liHtml}</ol></nav>`;
  }

  SBS.generator.findCompleteSentenceWithin = findCompleteSentenceWithin;
  SBS.generator.resolveLatestIsoDate = resolveLatestIsoDate;
  SBS.generator.getPageSchemaType = getPageSchemaType;
  SBS.generator.resolvePageSeoMeta = resolvePageSeoMeta;
  SBS.generator.buildSeoHeadMarkup = buildSeoHeadMarkup;
  SBS.generator.buildPageMicrodataBlock = buildPageMicrodataBlock;
  SBS.generator.buildBreadcrumbMicrodataHtml = buildBreadcrumbMicrodataHtml;
});
