/**
 * @fileoverview Üretilen Zero-JS statik sitenin 4 semantik sayfa gövdesi üreticisini
 * (`buildHomePage`, `buildNotesPage`, `buildSingleNotePage`, `buildNotFoundPage`) sağlar.
 *
 * - `index.html`: Salih Berat YERCEL kimlik, seküler & demokrat sosyal liberal düşünsel
 *   çerçeve, tam 1 adet portre fotoğrafı (`CLS = 0`, `loading="eager"`), ilkeler, öne çıkan
 *   notlar köprüsü ve isteğe bağlı iletişim şeridi.
 * - `notlar.html`: Zero-JS `<input type="radio">` + CSS3 `:has()` kategori süzgeci ve
 *   dinamik CSS sayacıyla aktif notlar arşivi.
 * - `<not-slug>.html`: `62ch-68ch` okuma odası, `BlogPosting` + `BreadcrumbList` Microdata.
 * - `404.html`: Özel Zero-JS sayfa bulunamadı sayfası (`noindex, follow`).
 */
window.SalihBeratStudio.registerModule('generator/live-site-pages', function (SBS) {
  'use strict';

  const {
    escapeHtml,
    sanitizeEmailAddress,
    sanitizeExternalUrl,
    normalizeSingleWordCategory,
    slugifyTurkish,
    formatTurkishDate,
    estimateReadingTimeMinutes,
    getActiveItems
  } = SBS.utils;

  function renderPortraitHtml(state, opts) {
    const st = state || SBS.state || {};
    const o = opts || {};
    const inlineAssets = Boolean(o.inlineAssets);
    const portraitPlan = o.portraitPlan || SBS.generator.collectPortraitAsset(st);
    const photo = st.portraitPhoto || {};
    const fullName = (st.profile && st.profile.fullName) || 'Salih Berat YERCEL';
    const altText = String(photo.alt || (fullName + ' portre fotoğrafı')).trim();
    const caption = String(photo.caption || '').trim();
    const width = Number(photo.width) || 480;
    const height = Number(photo.height) || 600;
    const styleCls = 'style-' + ((st.appearance && st.appearance.portraitStyle) || 'editorial-frame');

    let imgSrc = portraitPlan.assetPath;
    if (inlineAssets) {
      if (!portraitPlan.isPlaceholder && portraitPlan.previewSrc) {
        imgSrc = portraitPlan.previewSrc;
      } else {
        const svgMarkup = SBS.generator.buildPortraitPlaceholderSvg(st);
        imgSrc = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svgMarkup);
      }
    }

    const capHtml = caption
      ? `<figcaption class="portrait-caption" itemprop="caption">${escapeHtml(caption)}</figcaption>`
      : '';

    return `
      <figure class="portrait-figure ${escapeHtml(styleCls)}" itemprop="image" itemscope itemtype="https://schema.org/ImageObject">
        <div class="portrait-frame">
          <img class="portrait-img" src="${escapeHtml(imgSrc)}" alt="${escapeHtml(altText)}" width="${width}" height="${height}" loading="eager" decoding="async" itemprop="contentUrl">
        </div>
        <meta itemprop="width" content="${width}">
        <meta itemprop="height" content="${height}">
        ${capHtml}
      </figure>
    `;
  }

  function renderNoteCardHtml(entry, positionIndex) {
    const n = entry.note;
    const catLabel = normalizeSingleWordCategory(n.category, 'Genel');
    const catKey = slugifyTurkish(catLabel, 'genel');
    const pubIso = n.publishedDate || '';
    const pubDisp = formatTurkishDate(pubIso);
    const readMin = estimateReadingTimeMinutes(n.body || n.summary);

    return `
      <li class="note-list-item" data-cat="${escapeHtml(catKey)}" itemprop="itemListElement" itemscope itemtype="https://schema.org/ListItem">
        <meta itemprop="position" content="${positionIndex}">
        <a class="note-card-link" href="${escapeHtml(entry.filename)}" itemprop="url">
          <div class="note-meta-row">
            <span class="note-cat-pill">${escapeHtml(catLabel)}</span>
            ${pubIso ? `<time datetime="${escapeHtml(pubIso)}">${escapeHtml(pubDisp)}</time>` : ''}
            <span>• ${readMin} dk okuma</span>
          </div>
          <h3 class="note-card-title" itemprop="name">${escapeHtml(n.title)}</h3>
          ${n.summary ? `<p class="note-card-summary">${escapeHtml(n.summary)}</p>` : ''}
          <span class="note-card-cta">Notu oku →</span>
        </a>
      </li>
    `;
  }

  function renderPartyMembershipHtml(state, refOpts, opts) {
    const st = state || SBS.state || {};
    const pm = (st.partyMembership && typeof st.partyMembership === 'object') ? st.partyMembership : null;
    if (!pm || pm.enabled === false) return '';

    const o = opts || {};
    const inlineAssets = Boolean(o.inlineAssets);
    const partyLogoPlan = o.partyLogoPlan || SBS.generator.collectPartyLogoAsset(st);
    const heading = String(pm.heading || "YENİ Parti'ye üyeyim. Sende üye ol!").trim();
    const description = String(pm.description || '').trim();
    const ctaLabel = String(pm.ctaLabel || 'Üye Ol').trim() || 'Üye Ol';
    const ctaUrl = sanitizeExternalUrl(pm.ctaUrl || 'https://uyelik.yeni-parti.org.tr', 'https://uyelik.yeni-parti.org.tr');
    const logoAlt = String(pm.logoAlt || 'YENİ Parti logosu').trim() || 'YENİ Parti logosu';
    const logoWidth = Math.max(48, Math.min(1600, Number(pm.logoWidth) || 420));
    const logoHeight = Math.max(24, Math.min(1600, Number(pm.logoHeight) || 245));
    const imgSrc = (inlineAssets && partyLogoPlan.previewSrc)
      ? partyLogoPlan.previewSrc
      : partyLogoPlan.assetPath;

    return `
      <section class="section-block party-membership-panel" id="yeni-parti-uyelik" aria-labelledby="yeni-parti-baslik">
        <div class="party-logo-wrap">
          <img class="party-logo-img" src="${escapeHtml(imgSrc)}" alt="${escapeHtml(logoAlt)}" width="${logoWidth}" height="${logoHeight}" decoding="async">
        </div>
        <div class="party-membership-copy">
          <h2 id="yeni-parti-baslik">${escapeHtml(heading)}</h2>
          ${description ? `<p class="party-membership-desc">${SBS.generator.renderInlineLinksInText(description, refOpts)}</p>` : ''}
        </div>
        <div class="party-membership-action">
          <a class="party-cta-btn" href="${escapeHtml(ctaUrl)}" target="_blank" rel="noopener noreferrer">${escapeHtml(ctaLabel)} ↗</a>
        </div>
      </section>`;
  }

  function buildHomePage(state, routeTable, opts) {
    const st = state || SBS.state || {};
    const table = routeTable || SBS.generator.buildSiteRouteTable(st);
    const p = st.profile || {};
    const refOpts = { state: st, routeTable: table };

    const manifestoHtml = (Array.isArray(p.manifestoParagraphs) ? p.manifestoParagraphs : [])
      .filter(Boolean)
      .map(para => `<p>${SBS.generator.renderInlineLinksInText(para, refOpts)}</p>`)
      .join('\n');

    const partySectionHtml = renderPartyMembershipHtml(st, refOpts, opts);

    const principles = Array.isArray(st.principles) ? st.principles : [];
    const principlesHtml = principles.length
      ? `
      <section class="section-block" id="ilkeler" aria-labelledby="ilkeler-baslik">
        <div class="section-head">
          <h2 class="section-title" id="ilkeler-baslik">${escapeHtml(p.principlesHeading || 'Temel İlkeler')}</h2>
        </div>
        <div class="principles-grid">
          ${principles.map((item, idx) => `
            <article class="principle-card">
              <span class="principle-num">0${idx + 1}</span>
              <h3>${escapeHtml(item.title)}</h3>
              <p>${SBS.generator.renderInlineLinksInText(item.description, refOpts)}</p>
            </article>
          `).join('')}
        </div>
      </section>`
      : '';

    const featuredCap = Math.max(1, Number(p.featuredNotesCount) || 4);
    const featuredEntries = table.notePages.filter(e => e.note && e.note.featured !== false).slice(0, featuredCap);
    const displayEntries = featuredEntries.length ? featuredEntries : table.notePages.slice(0, featuredCap);

    const notesSectionHtml = `
      <section class="section-block" id="secili-notlar" aria-labelledby="secili-notlar-baslik">
        <div class="section-head">
          <h2 class="section-title" id="secili-notlar-baslik">${escapeHtml(p.featuredNotesHeading || 'Seçili ve Güncel Notlar')}</h2>
          <a class="section-link" href="notlar.html">Tüm notları gör (${table.notePages.length}) →</a>
        </div>
        ${displayEntries.length
          ? `<ol class="notes-list" itemscope itemtype="https://schema.org/ItemList">
              <meta itemprop="numberOfItems" content="${displayEntries.length}">
              ${displayEntries.map((entry, idx) => renderNoteCardHtml(entry, idx + 1)).join('')}
            </ol>`
          : '<p>Henüz yayınlanmış not bulunmuyor.</p>'
        }
      </section>`;

    const managedCfg = (st.managedSites && typeof st.managedSites === 'object') ? st.managedSites : null;
    const managedItems = (managedCfg && Array.isArray(managedCfg.items))
      ? managedCfg.items
          .map(it => {
            const safeUrl = sanitizeExternalUrl(it && it.url || '', '');
            const title = String((it && it.title) || '').trim() || safeUrl.replace(/^https?:\/\//i, '').replace(/\/$/, '');
            const role = String((it && it.role) || '').trim();
            const desc = String((it && it.description) || '').trim();
            return { title, url: safeUrl, role, description: desc };
          })
          .filter(it => it.title || it.url)
      : [];

    const managedSitesHtml = (managedCfg && managedCfg.enabled !== false && managedItems.length)
      ? `
      <section class="section-block" id="yonettigim-siteler" aria-labelledby="yonettigim-siteler-baslik">
        <div class="section-head">
          <h2 class="section-title" id="yonettigim-siteler-baslik">${escapeHtml(managedCfg.heading || 'Yönettiğim Web Siteleri')}</h2>
        </div>
        <div class="managed-sites-grid" itemscope itemtype="https://schema.org/ItemList">
          <meta itemprop="numberOfItems" content="${managedItems.length}">
          ${managedItems.map((it, idx) => {
            const displayHost = it.url ? it.url.replace(/^https?:\/\//i, '').replace(/\/$/, '') : '';
            const titleNode = it.url
              ? `<a href="${escapeHtml(it.url)}" target="_blank" rel="noopener noreferrer" itemprop="url"><span itemprop="name">${escapeHtml(it.title)}</span></a>`
              : `<span itemprop="name">${escapeHtml(it.title)}</span>`;
            return `
            <article class="managed-site-card" itemprop="itemListElement" itemscope itemtype="https://schema.org/ListItem">
              <meta itemprop="position" content="${idx + 1}">
              <div class="managed-site-top">
                <h3 class="managed-site-title">${titleNode}</h3>
                ${it.role ? `<span class="managed-site-role">${escapeHtml(it.role)}</span>` : ''}
              </div>
              ${it.description ? `<p class="managed-site-desc" itemprop="description">${SBS.generator.renderInlineLinksInText(it.description, refOpts)}</p>` : ''}
              ${it.url ? `
              <div class="managed-site-footer">
                <span class="managed-site-url">${escapeHtml(displayHost)}</span>
                <a class="managed-site-cta" href="${escapeHtml(it.url)}" target="_blank" rel="noopener noreferrer">Siteyi ziyaret et ↗</a>
              </div>` : ''}
            </article>`;
          }).join('')}
        </div>
      </section>`
      : '';

    const c = st.contact || {};
    const safeEmail = sanitizeEmailAddress(c.email || '', '');
    const safeLinks = (Array.isArray(c.links) ? c.links : [])
      .map(lk => ({
        label: String(lk.label || '').trim(),
        url: sanitizeExternalUrl(lk.url || '', ''),
        handle: String(lk.handle || '').trim()
      }))
      .filter(lk => lk.label && lk.url);

    const contactHtml = (c.enabled !== false && (safeEmail || safeLinks.length))
      ? `
      <section class="section-block" id="iletisim" aria-labelledby="iletisim-baslik">
        <div class="contact-strip">
          <div>
            <h2 class="section-title contact-strip-title" id="iletisim-baslik">${escapeHtml(c.heading || 'İletişim ve Bağlantılar')}</h2>
          </div>
          <div class="contact-links">
            ${safeEmail ? `<a class="contact-pill" href="mailto:${escapeHtml(safeEmail)}">E-posta: ${escapeHtml(safeEmail)}</a>` : ''}
            ${safeLinks.map(lk => `<a class="contact-pill" href="${escapeHtml(lk.url)}" target="_blank" rel="noopener noreferrer">${escapeHtml(lk.label)}${lk.handle ? ` (${escapeHtml(lk.handle)})` : ''} ↗</a>`).join('')}
          </div>
        </div>
      </section>`
      : '';

    return `    <div class="container">
      <section class="hero-identity" id="kimlik" itemprop="mainEntity" itemscope itemtype="https://schema.org/Person">
        <div>
          <p class="hero-kicker" itemprop="jobTitle">${escapeHtml(p.roleTitle || 'Seküler ve Demokrat Sosyal Liberal')}</p>
          <h1 class="hero-title" itemprop="name">${escapeHtml(p.fullName || 'Salih Berat YERCEL')}</h1>
          <link itemprop="url" href="${escapeHtml(table.baseUrl + '/')}">
          <p class="hero-lead" itemprop="description">${escapeHtml(p.introLead || '')}</p>
          <div class="prose-stack">
            ${manifestoHtml}
          </div>
          <div class="hero-actions">
            <a class="btn-primary" href="notlar.html">Politika ve Düşünce Notlarım →</a>
            <a class="btn-outline" href="#ilkeler">Temel İlkeler</a>
          </div>
        </div>
        ${renderPortraitHtml(st, opts)}
      </section>

      ${partySectionHtml}

      ${principlesHtml}
      ${notesSectionHtml}
      ${managedSitesHtml}
      ${contactHtml}
    </div>`;
  }

  function buildNotesPage(state, routeTable) {
    const st = state || SBS.state || {};
    const table = routeTable || SBS.generator.buildSiteRouteTable(st);
    const filterModel = SBS.generator.buildNoteFilterModel(st);
    const breadcrumbHtml = SBS.generator.buildBreadcrumbMicrodataHtml(
      [
        { label: (st.site && st.site.navHomeLabel) || 'Ana Sayfa', href: 'index.html' },
        { label: (st.site && st.site.navNotesLabel) || 'Notlar', href: 'notlar.html' }
      ],
      table.baseUrl
    );

    const radiosHtml = [
      `<input type="radio" class="filter-radio" name="not-kategori-suzgeci" id="not-filtre-tumu" checked>`
    ].concat(
      filterModel.categories.map(cat =>
        `<input type="radio" class="filter-radio" name="not-kategori-suzgeci" id="${escapeHtml(cat.inputId)}">`
      )
    ).join('\n        ');

    const labelsHtml = [
      `<label class="filter-chip" for="not-filtre-tumu">Tümü (${filterModel.totalActive})</label>`
    ].concat(
      filterModel.categories.map(cat =>
        `<label class="filter-chip" for="${escapeHtml(cat.inputId)}">${escapeHtml(cat.label)} (${cat.count})</label>`
      )
    ).join('\n          ');

    return `    <div class="container">
      ${breadcrumbHtml}
      <header class="section-head notes-page-head">
        <div>
          <h1 class="hero-title notes-page-title">Politika ve Düşünce Notları</h1>
        </div>
      </header>

      <section class="notes-filter-stage" id="not-suzgeci" aria-label="Kategoriye göre not süzgeci">
        ${radiosHtml}
        <div class="filter-toolbar" role="group" aria-label="Konu etiketleri">
          ${labelsHtml}
        </div>
        <div class="notes-list-wrap" id="not-listesi">
          ${table.notePages.length
            ? `<ol class="notes-list" itemscope itemtype="https://schema.org/ItemList">
                <meta itemprop="numberOfItems" content="${table.notePages.length}">
                ${table.notePages.map((entry, idx) => renderNoteCardHtml(entry, idx + 1)).join('')}
              </ol>
              <p class="notes-count-status" aria-live="polite"></p>`
            : '<p>Henüz yayınlanmış not bulunmuyor.</p>'
          }
        </div>
      </section>
    </div>`;
  }

  function buildSingleNotePage(state, pageEntry, routeTable, opts) {
    const st = state || SBS.state || {};
    const table = routeTable || SBS.generator.buildSiteRouteTable(st);
    const note = pageEntry.note;
    const fullName = (st.profile && st.profile.fullName) || 'Salih Berat YERCEL';
    const catLabel = normalizeSingleWordCategory(note.category, 'Genel');
    const pubIso = note.publishedDate || '';
    const updIso = note.updatedDate || pubIso;
    const readMin = estimateReadingTimeMinutes(note.body || note.summary);

    const breadcrumbHtml = SBS.generator.buildBreadcrumbMicrodataHtml(
      [
        { label: (st.site && st.site.navHomeLabel) || 'Ana Sayfa', href: 'index.html' },
        { label: (st.site && st.site.navNotesLabel) || 'Notlar', href: 'notlar.html' },
        { label: note.title, href: pageEntry.filename }
      ],
      table.baseUrl
    );

    const bodyHtml = SBS.generator.renderProseParagraphsWithImages(note.body || '', note, {
      state: st,
      routeTable: table,
      inlineAssets: Boolean(opts && opts.inlineAssets),
      noteMediaPlan: opts && opts.noteMediaPlan
    });

    const validSources = (Array.isArray(note.sources) ? note.sources : [])
      .map(s => ({ label: String(s.label || '').trim(), url: sanitizeExternalUrl(s.url || '', '') }))
      .filter(s => s.label || s.url);

    const sourcesHtml = validSources.length
      ? `
        <section class="note-sources-box" id="kaynaklar" aria-labelledby="kaynaklar-baslik">
          <h2 id="kaynaklar-baslik">Kaynaklar ve Referanslar</h2>
          <ul class="note-sources-list">
            ${validSources.map(s => {
              if (s.url) {
                return `<li><a href="${escapeHtml(s.url)}" target="_blank" rel="noopener noreferrer">${escapeHtml(s.label || s.url)} ↗</a></li>`;
              }
              return `<li>${escapeHtml(s.label)}</li>`;
            }).join('')}
          </ul>
        </section>`
      : '';

    const idx = pageEntry.activeIndex;
    const prevEntry = idx > 0 ? table.notePages[idx - 1] : null;
    const nextEntry = idx < table.notePages.length - 1 ? table.notePages[idx + 1] : null;

    return `    <div class="container">
      ${breadcrumbHtml}
      <article class="note-reading-room" id="not-metni" itemscope itemtype="https://schema.org/BlogPosting">
        <meta itemprop="inLanguage" content="tr-TR">
        <link itemprop="mainEntityOfPage" href="${escapeHtml(pageEntry.canonicalUrl)}">
        <div itemprop="author" itemscope itemtype="https://schema.org/Person" class="sr-only">
          <meta itemprop="name" content="${escapeHtml(fullName)}">
          <link itemprop="url" href="${escapeHtml(table.baseUrl + '/')}">
        </div>
        <header class="note-article-header">
          <div class="note-meta-row">
            <span class="note-cat-pill" itemprop="articleSection">${escapeHtml(catLabel)}</span>
            ${pubIso ? `<time datetime="${escapeHtml(pubIso)}" itemprop="datePublished">Yayın: ${escapeHtml(formatTurkishDate(pubIso))}</time>` : ''}
            ${updIso && updIso !== pubIso ? `<time datetime="${escapeHtml(updIso)}" itemprop="dateModified">• Güncelleme: ${escapeHtml(formatTurkishDate(updIso))}</time>` : ''}
            <span>• ${readMin} dk okuma</span>
          </div>
          <h1 class="note-article-title" itemprop="headline">${escapeHtml(note.title)}</h1>
          ${note.summary ? `<p class="note-article-summary" itemprop="description">${escapeHtml(note.summary)}</p>` : ''}
        </header>

        <div class="note-article-body" itemprop="articleBody">
          ${bodyHtml}
        </div>

        ${sourcesHtml}

        <nav class="note-article-footer" aria-label="Not gezinmesi">
          <a class="btn-outline" href="notlar.html">← Tüm Notlara Dön</a>
          <div class="note-prev-next-group">
            ${prevEntry ? `<a class="btn-outline" href="${escapeHtml(prevEntry.filename)}">← Önceki Not</a>` : ''}
            ${nextEntry ? `<a class="btn-outline" href="${escapeHtml(nextEntry.filename)}">Sonraki Not →</a>` : ''}
          </div>
        </nav>
      </article>
    </div>`;
  }

  function buildNotFoundPage(state) {
    const st = state || SBS.state || {};
    const siteTitle = (st.site && st.site.title) || 'Salih Berat YERCEL';
    return `    <div class="container">
      <section class="not-found-box" aria-labelledby="not-found-heading">
        <p class="not-found-code">HTTP 404</p>
        <h1 id="not-found-heading">Aradığınız sayfa bulunamadı</h1>
        <p>${escapeHtml(siteTitle)} platformunda bu adres taşınmış, askıya alınmış veya hiç oluşturulmamış olabilir.</p>
        <div class="hero-actions not-found-actions">
          <a class="btn-primary" href="index.html">Ana Sayfaya Dön</a>
          <a class="btn-outline" href="notlar.html">Notlar Arşivi</a>
        </div>
      </section>
    </div>`;
  }

  SBS.generator.buildHomePage = buildHomePage;
  SBS.generator.buildNotesPage = buildNotesPage;
  SBS.generator.buildSingleNotePage = buildSingleNotePage;
  SBS.generator.buildNotFoundPage = buildNotFoundPage;
});
