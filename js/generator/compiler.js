/**
 * @fileoverview Çok sayfalı %100 Zero-JS statik site derleyicisi (`generatePageHtml`,
 * `buildStaticSiteBundle`) ve yalnızca editör katmanında yaşayan `sandbox="allow-scripts"`
 * (`allow-same-origin` OLMADAN) canlı önizleme köprüsü (`updateLivePreview`).
 */
window.SalihBeratStudio.registerModule('generator/compiler', function (SBS) {
  'use strict';

  const { safeJsonForScript } = SBS.utils;

  let livePreviewTimer = null;
  let previewScrollState = {
    entityKey: '',
    x: 0,
    y: 0,
    renderToken: 0
  };
  let previewCssCache = {
    hash: '',
    url: '',
    inflightHash: '',
    inflightPromise: null,
    endpointUnavailable: false
  };

  function computePreviewCssHash(text) {
    const str = String(text || '');
    let h1 = 0x811c9dc5;
    let h2 = 0x01000193;
    for (let i = 0; i < str.length; i += 1) {
      const code = str.charCodeAt(i);
      h1 ^= code;
      h1 = Math.imul(h1, 0x01000193);
      h2 ^= (code + i) & 0xffff;
      h2 = Math.imul(h2, 0x85ebca6b);
    }
    return str.length.toString(16) + '-' + (h1 >>> 0).toString(16) + '-' + (h2 >>> 0).toString(16);
  }

  function isLocalHttpEditorOrigin() {
    if (typeof window === 'undefined' || !window.location) return false;
    const proto = String(window.location.protocol || '').toLowerCase();
    if (proto !== 'http:' && proto !== 'https:') return false;
    const host = String(window.location.hostname || '').toLowerCase().replace(/^\[|\]$/g, '');
    return host === '127.0.0.1' || host === 'localhost' || host === '::1';
  }

  async function syncPreviewStylesheet(state) {
    if (!isLocalHttpEditorOrigin() || previewCssCache.endpointUnavailable || typeof fetch !== 'function') {
      return '';
    }
    const st = state || SBS.state;
    const cssText = SBS.generator.buildSiteCss(st);
    const hash = computePreviewCssHash(cssText);
    if (previewCssCache.hash === hash && previewCssCache.url) {
      return previewCssCache.url;
    }
    if (previewCssCache.inflightHash === hash && previewCssCache.inflightPromise) {
      return previewCssCache.inflightPromise;
    }
    previewCssCache.inflightHash = hash;
    const reqPromise = (async () => {
      try {
        const res = await fetch('/api/preview/site.css', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          cache: 'no-store',
          body: JSON.stringify({ css: cssText })
        });
        if (!res.ok) {
          if (res.status === 404 || res.status === 405) {
            previewCssCache.endpointUnavailable = true;
          }
          return '';
        }
        const data = await res.json();
        if (data && data.ok && typeof data.url === 'string' && /^\/api\/preview\/site\.css\?v=[a-f0-9]{16,64}$/i.test(data.url)) {
          const fullUrl = window.location.origin + data.url;
          previewCssCache.hash = hash;
          previewCssCache.url = fullUrl;
          return fullUrl;
        }
      } catch (e) {
        previewCssCache.endpointUnavailable = true;
      } finally {
        if (previewCssCache.inflightHash === hash) {
          previewCssCache.inflightHash = '';
          previewCssCache.inflightPromise = null;
        }
      }
      return '';
    })();
    previewCssCache.inflightPromise = reqPromise;
    return reqPromise;
  }

  function getPreviewEntityKey(entry) {
    if (!entry || typeof entry !== 'object') return '';
    if (entry.note && entry.note.id) return 'note-id:' + String(entry.note.id);
    return String(entry.id || '');
  }

  function resetPreviewScroll() {
    previewScrollState.x = 0;
    previewScrollState.y = 0;
  }

  function recordPreviewScroll(scrollX, scrollY, renderToken) {
    if (!Number.isInteger(renderToken) || renderToken !== previewScrollState.renderToken) return;
    if (Number.isFinite(scrollX) && scrollX >= 0) previewScrollState.x = Math.round(scrollX);
    if (Number.isFinite(scrollY) && scrollY >= 0) previewScrollState.y = Math.round(scrollY);
  }

  function generatePageHtml(pageEntry, state, routeTable, options) {
    const st = state || SBS.state;
    const gen = SBS.generator;
    const table = routeTable || gen.buildSiteRouteTable(st);
    const entry = pageEntry || table.corePages['ana-sayfa'];
    const opts = (options && typeof options === 'object') ? options : {};
    const isPreview = Boolean(opts.isPreview);
    const inlineAssets = Boolean(opts.inlineAssets);

    const { seoMeta, headMarkup } = gen.buildSeoHeadMarkup(st, entry, table);
    const headHtml = gen.buildLiveSiteHead(st, seoMeta, headMarkup, {
      isPreview,
      inlineAssets,
      previewCssUrl: isPreview ? (opts.previewCssUrl || '') : '',
      siteCssVersion: (!isPreview && !inlineAssets) ? (opts.siteCssVersion || '') : ''
    });
    const pageSchemaType = gen.getPageSchemaType(entry);
    const microdataBlock = gen.buildPageMicrodataBlock(st, entry, seoMeta, table);
    const headerHtml = gen.buildLiveSiteHeader(st, entry.filename, { inlineAssets });
    const footerHtml = gen.buildLiveSiteFooter(st);

    const portraitPlan = opts.portraitPlan || gen.collectPortraitAsset(st);
    const partyLogoPlan = opts.partyLogoPlan || gen.collectPartyLogoAsset(st);
    const noteMediaPlan = opts.noteMediaPlan || (!inlineAssets ? gen.collectNoteInlineImageAssets(st, table) : null);
    const renderOpts = { inlineAssets, portraitPlan, partyLogoPlan, noteMediaPlan };

    let mainHtml = '';
    if (entry.kind === 'notes') {
      mainHtml = gen.buildNotesPage(st, table, renderOpts);
    } else if (entry.kind === 'note') {
      mainHtml = gen.buildSingleNotePage(st, entry, table, renderOpts);
    } else if (entry.kind === 'not-found') {
      mainHtml = gen.buildNotFoundPage(st);
    } else {
      mainHtml = gen.buildHomePage(st, table, renderOpts);
    }

    return `<!DOCTYPE html>
<html lang="tr">
${headHtml}
<body itemscope itemtype="https://schema.org/${pageSchemaType}">
${microdataBlock}
${headerHtml}

  <main id="ana-icerik" tabindex="-1">
${mainHtml}
  </main>

${footerHtml}
</body>
</html>
`;
  }

  function buildStaticSiteBundle(options) {
    const opts = (options && typeof options === 'object') ? options : {};
    const st = opts.state || SBS.state;
    const gen = SBS.generator;
    const routeTable = gen.buildSiteRouteTable(st);
    const portraitPlan = gen.collectPortraitAsset(st);
    const partyLogoPlan = gen.collectPartyLogoAsset(st);
    const noteMediaPlan = gen.collectNoteInlineImageAssets(st, routeTable);

    const siteCssText = gen.buildSiteCss(st);
    const siteCssVersion = gen.computeStaticAssetHash8(siteCssText);
    const manifest = [];
    const pages = {};
    const files = [];

    routeTable.allPages.forEach(entry => {
      const seoMeta = gen.resolvePageSeoMeta(st, entry, routeTable);
      const html = generatePageHtml(entry, st, routeTable, {
        isPreview: false,
        inlineAssets: false,
        siteCssVersion,
        portraitPlan,
        partyLogoPlan,
        noteMediaPlan
      });
      pages[entry.filename] = html;
      files.push({ path: entry.filename, content: html });
      manifest.push({
        id: entry.id,
        kind: entry.kind,
        filename: entry.filename,
        title: seoMeta.title,
        loc: seoMeta.canonicalUrl,
        lastmod: seoMeta.lastmod,
        changefreq: seoMeta.changefreq,
        priority: seoMeta.priority
      });
    });

    // Özel Zero-JS 404.html (sitemap.xml dışı)
    const notFoundEntry = {
      id: 'not-found',
      kind: 'not-found',
      slug: '404',
      filename: '404.html',
      canonicalPath: '/404.html',
      canonicalUrl: routeTable.baseUrl + '/404.html'
    };
    const notFoundHtml = generatePageHtml(notFoundEntry, st, routeTable, {
      isPreview: false,
      inlineAssets: false,
      siteCssVersion,
      portraitPlan,
      partyLogoPlan,
      noteMediaPlan
    });
    pages['404.html'] = notFoundHtml;
    files.push({ path: '404.html', content: notFoundHtml });

    files.push({ path: 'assets/site.css', content: siteCssText });
    files.push({ path: 'assets/og-card.svg', content: gen.buildSiteOgCardSvg(st) });

    if (portraitPlan.isPlaceholder) {
      files.push({
        path: 'assets/salih-berat-yercel-portre.svg',
        content: gen.buildPortraitPlaceholderSvg(st)
      });
    } else if (portraitPlan.fileEntry) {
      files.push(portraitPlan.fileEntry);
    }

    const media = SBS.assets && SBS.assets.BRAND_MEDIA;
    if (partyLogoPlan && !partyLogoPlan.isDefault && partyLogoPlan.fileEntry) {
      files.push(partyLogoPlan.fileEntry);
    } else if (media && typeof media.yeniPartiLogoPng === 'string' && media.yeniPartiLogoPng) {
      files.push({ path: 'assets/yeni-parti-logo.png', content: media.yeniPartiLogoPng, encoding: 'base64' });
    }

    // [V1.1.1]: Favicon seti yalnızca editör katmanında (`Editör.html` + kök `assets/`) korunur;
    // ziyaretçi sitesi (`son-hal/` / `.zip`) favicon dosyası ve `<link rel="icon">` içermez.

    if (Array.isArray(noteMediaPlan.files)) {
      noteMediaPlan.files.forEach(mf => files.push(mf));
    }

    files.push({ path: 'sitemap.xml', content: gen.buildSitemapXml(manifest) });
    files.push({ path: 'robots.txt', content: gen.buildRobotsTxt(routeTable.baseUrl) });

    return {
      routeTable,
      manifest,
      pages,
      files,
      baseUrl: routeTable.baseUrl
    };
  }

  /**
   * Yalnızca editör canlı önizlemesi (`iframe.srcdoc`) içine eklenen yalıtılmış köprü;
   * üretilen statik site (`son-hal/`, `.zip`, `deploy`) çıktısına KESİNLİKLE girmez.
   */
  function buildEditorPreviewNavBridge(initialAnchor, scrollTarget) {
    const safeAnchorJson = safeJsonForScript(String(initialAnchor || ''));
    const safeScrollJson = safeJsonForScript(scrollTarget || { x: 0, y: 0, token: 0 });
    const openTag = '<scr' + 'ipt>';
    const closeTag = '</scr' + 'ipt>';
    return openTag + '(function(){' +
      'var initAnchor=' + safeAnchorJson + ';' +
      'var scrollCfg=' + safeScrollJson + ';' +
      'function postScroll(){try{window.parent.postMessage({type:"sby-preview-scroll",scrollX:window.scrollX||0,scrollY:window.scrollY||0,renderToken:scrollCfg.token||0},"*");}catch(e){}}' +
      'var stimer=null;' +
      'window.addEventListener("scroll",function(){if(stimer)clearTimeout(stimer);stimer=setTimeout(postScroll,80);},{passive:true});' +
      'document.addEventListener("click",function(ev){' +
        'var a=ev.target&&ev.target.closest?ev.target.closest("a[href]"):null;' +
        'if(!a)return;' +
        'var raw=a.getAttribute("href")||"";' +
        'if(!raw||raw.indexOf("mailto:")===0||raw.indexOf("http://")===0||raw.indexOf("https://")===0)return;' +
        'if(raw.charAt(0)==="#"){' +
          'ev.preventDefault();' +
          'var tid=raw.slice(1);' +
          'var el=tid?document.getElementById(tid):null;' +
          'if(el&&el.scrollIntoView)el.scrollIntoView({behavior:"smooth",block:"start"});' +
          'return;' +
        '}' +
        'var parts=raw.split("#");' +
        'var fname=(parts[0]||"").toLowerCase();' +
        'if(/^[a-z0-9-]+\\.html$/.test(fname)){' +
          'ev.preventDefault();' +
          'try{window.parent.postMessage({type:"sby-preview-navigate",filename:fname,anchor:parts[1]||""},"*");}catch(e){}' +
        '}' +
      '});' +
      'window.addEventListener("DOMContentLoaded",function(){' +
        'if(initAnchor){var el=document.getElementById(initAnchor);if(el&&el.scrollIntoView)el.scrollIntoView({behavior:"instant",block:"start"});}' +
        'else if(scrollCfg&&(scrollCfg.x>0||scrollCfg.y>0)){window.scrollTo({left:scrollCfg.x||0,top:scrollCfg.y||0,behavior:"instant"});}' +
      '});' +
    '})();' + closeTag;
  }

  function updateLivePreview() {
    const frame = document.getElementById('livePreviewFrame');
    if (!frame) return;

    const gen = SBS.generator;
    const table = gen.buildSiteRouteTable(SBS.state);
    const activeEntry = table.byId.get(SBS.ui.currentPreviewPage) || table.corePages['ana-sayfa'];
    SBS.ui.currentPreviewPage = activeEntry.id;

    const entityKey = getPreviewEntityKey(activeEntry);
    const anchor = String(SBS.ui.currentPreviewAnchor || '').trim();
    if (entityKey !== previewScrollState.entityKey || anchor) {
      previewScrollState.entityKey = entityKey;
      previewScrollState.x = 0;
      previewScrollState.y = 0;
    }
    previewScrollState.renderToken += 1;
    const token = previewScrollState.renderToken;

    const cssText = gen.buildSiteCss(SBS.state);
    const cssHash = computePreviewCssHash(cssText);
    const previewCssUrl = (isLocalHttpEditorOrigin() && !previewCssCache.endpointUnavailable && previewCssCache.hash === cssHash)
      ? previewCssCache.url
      : '';

    if (isLocalHttpEditorOrigin() && !previewCssCache.endpointUnavailable && previewCssCache.hash !== cssHash) {
      syncPreviewStylesheet(SBS.state);
    }

    const baseHtml = generatePageHtml(activeEntry, SBS.state, table, {
      isPreview: true,
      inlineAssets: true,
      previewCssUrl
    });

    const bridgeScript = buildEditorPreviewNavBridge(anchor, {
      x: previewScrollState.x,
      y: previewScrollState.y,
      token
    });
    const finalHtml = baseHtml.replace('</body>', bridgeScript + '\n</body>');
    SBS.ui.currentPreviewAnchor = '';

    frame.srcdoc = finalHtml;

    if (typeof SBS.api.syncPreviewPageBarUI === 'function') {
      SBS.api.syncPreviewPageBarUI();
    }
  }

  function scheduleLivePreview() {
    if (livePreviewTimer !== null) clearTimeout(livePreviewTimer);
    livePreviewTimer = setTimeout(() => {
      livePreviewTimer = null;
      updateLivePreview();
    }, 60);
  }

  SBS.exportGlobals({
    syncPreviewStylesheet,
    resetPreviewScroll,
    recordPreviewScroll,
    generatePageHtml,
    buildStaticSiteBundle,
    updateLivePreview,
    scheduleLivePreview
  });
});
