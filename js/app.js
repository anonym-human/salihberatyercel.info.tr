/**
 * @fileoverview Stüdyo yaşam döngüsünü, çok sayfalı önizleme köprüsünü
 * (`navigatePreviewPage`, `syncPreviewPageBarUI`, `sby-preview-navigate` `postMessage`),
 * görünüm boyutu (Masaüstü/Tablet/Mobil) yönetimini, klavye kısayollarını (`Ctrl+S`),
 * sayfa kapatma korumasını ve açılış başlatmasını yönetir.
 */
window.SalihBeratStudio.registerModule('app', function (SBS) {
  'use strict';

  const {
    bindConfirmModal,
    resolveRouteTokenToPreviewTarget
  } = SBS.utils;

  function applyViewportUI(mode) {
    const safeMode = (mode === 'tablet' || mode === 'mobile') ? mode : 'desktop';
    SBS.ui.currentViewport = safeMode;
    document.querySelectorAll('.vp-btn').forEach(b => b.classList.remove('active'));
    const btn = document.getElementById('vp-' + safeMode);
    if (btn) btn.classList.add('active');
    const wrapper = document.getElementById('previewWrapper');
    if (wrapper) {
      if (safeMode === 'desktop') wrapper.style.width = '100%';
      else if (safeMode === 'tablet') wrapper.style.width = '820px';
      else if (safeMode === 'mobile') wrapper.style.width = '395px';
    }
  }

  function setViewport(mode) {
    applyViewportUI(mode);
    SBS.api.persistState(false);
  }

  function syncPreviewPageBarUI() {
    const gen = SBS.generator;
    const routeTable = gen.buildSiteRouteTable(SBS.state);
    const activeEntry = routeTable.byId.get(SBS.ui.currentPreviewPage) || routeTable.corePages['ana-sayfa'];
    const site = (SBS.state && SBS.state.site) || {};
    const labelMap = {
      'ana-sayfa': site.navHomeLabel || 'Ana Sayfa',
      'notlar': site.navNotesLabel || 'Notlar'
    };

    document.querySelectorAll('.preview-page-btn').forEach(btn => {
      const pid = btn.getAttribute('data-preview-page') || '';
      const isCurrent = pid === activeEntry.id || (pid === 'notlar' && activeEntry.kind === 'note');
      btn.classList.toggle('active', isCurrent);
      if (isCurrent) btn.setAttribute('aria-current', 'page');
      else btn.removeAttribute('aria-current');
      const labelEl = btn.querySelector('.preview-page-btn-label');
      if (labelEl && Object.prototype.hasOwnProperty.call(labelMap, pid)) {
        labelEl.textContent = labelMap[pid];
      }
    });

    const routeEl = document.getElementById('previewRouteReadout');
    const titleEl = document.getElementById('previewTitleReadout');
    const seoMeta = gen.resolvePageSeoMeta(SBS.state, activeEntry, routeTable);

    if (routeEl) routeEl.textContent = activeEntry.filename;
    if (titleEl) {
      titleEl.textContent = seoMeta.title || '';
      titleEl.title = seoMeta.title || '';
    }
  }

  function navigatePreviewPage(pageTarget, anchorTarget) {
    const gen = SBS.generator;
    const routeTable = gen.buildSiteRouteTable(SBS.state);
    const raw = String(pageTarget || '').trim();
    const byFilenameMatch = routeTable.byFilename.get(raw.toLowerCase());
    let resolved = routeTable.byId.get(raw) || byFilenameMatch;
    if (!resolved) {
      const parsed = resolveRouteTokenToPreviewTarget(raw);
      if (parsed) resolved = routeTable.byId.get(parsed.page);
    }
    if (!resolved) resolved = routeTable.corePages['ana-sayfa'];

    SBS.ui.currentPreviewPage = resolved.id;
    SBS.ui.currentPreviewAnchor = typeof anchorTarget === 'string' ? anchorTarget.trim() : '';
    if (typeof SBS.api.resetPreviewScroll === 'function') SBS.api.resetPreviewScroll();
    SBS.api.persistState(false);
    SBS.api.updateLivePreview();
  }

  function bindStudioEvents() {
    bindConfirmModal();
    if (window.__salihBeratStudioEventsBound) return;
    window.__salihBeratStudioEventsBound = true;

    window.addEventListener('keydown', function (e) {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
        e.preventDefault();
        SBS.api.saveEditorSnapshot();
        return;
      }
      if (e.key === 'Escape') {
        const confirmEl = document.getElementById('confirmModal');
        if (confirmEl && confirmEl.style.display === 'flex') {
          SBS.utils.closeConfirmModal();
          return;
        }
        const historyEl = document.getElementById('savesHistoryModal');
        if (historyEl && historyEl.style.display === 'flex' && typeof SBS.api.closeSavesHistoryModal === 'function') {
          SBS.api.closeSavesHistoryModal();
          return;
        }
        const deployEl = document.getElementById('deployModal');
        if (deployEl && deployEl.style.display === 'flex' && typeof SBS.api.closeDeployModal === 'function') {
          SBS.api.closeDeployModal();
        }
      }
    });

    window.addEventListener('beforeunload', function (e) {
      if (typeof SBS.api.flushPendingPersist === 'function') SBS.api.flushPendingPersist();
      if (typeof SBS.api.scrubSensitiveFormMemory === 'function') SBS.api.scrubSensitiveFormMemory(false);
      if (SBS.persistence.hasUnsavedFileChanges) {
        e.preventDefault();
        e.returnValue = '';
      }
    });

    window.addEventListener('pagehide', function () {
      if (typeof SBS.api.flushPendingPersist === 'function') SBS.api.flushPendingPersist();
      if (typeof SBS.api.scrubSensitiveFormMemory === 'function') SBS.api.scrubSensitiveFormMemory(false);
    });

    document.addEventListener('visibilitychange', function () {
      if (document.visibilityState === 'hidden' && typeof SBS.api.flushPendingPersist === 'function') {
        SBS.api.flushPendingPersist();
      }
    });

    document.addEventListener('focusout', function () {
      if (typeof SBS.api.flushPendingPersist === 'function') SBS.api.flushPendingPersist();
    }, true);

    window.addEventListener('message', function (ev) {
      const frame = document.getElementById('livePreviewFrame');
      if (!frame || !frame.contentWindow || ev.source !== frame.contentWindow) return;
      if (ev.origin !== 'null') return;
      const data = ev.data;
      if (!data || typeof data !== 'object') return;
      if (data.type === 'sby-preview-scroll') {
        if (typeof SBS.api.recordPreviewScroll === 'function') {
          SBS.api.recordPreviewScroll(data.scrollX, data.scrollY, data.renderToken);
        }
        return;
      }
      if (data.type !== 'sby-preview-navigate') return;
      const filename = typeof data.filename === 'string' ? data.filename.trim().toLowerCase() : '';
      if (!filename) return;
      const routeTable = SBS.generator.buildSiteRouteTable(SBS.state);
      if (!routeTable.byFilename.has(filename)) return;
      const rawAnchor = typeof data.anchor === 'string' ? data.anchor.trim() : '';
      const anchor = /^[A-Za-z0-9._-]{1,120}$/.test(rawAnchor) ? rawAnchor : '';
      navigatePreviewPage(filename, anchor);
    });
  }

  function isNestedInsideEditorStudio() {
    try {
      return (window.self !== window.top) && Boolean(window.parent && window.parent.SalihBeratStudio);
    } catch (e) {
      return false;
    }
  }

  function boot() {
    if (SBS.__hasBooted) return;
    SBS.__hasBooted = true;

    if (isNestedInsideEditorStudio()) {
      document.body.innerHTML = '<div style="padding:24px;font-family:system-ui,sans-serif;color:#e6edf5;background:#11161d;">İç içe editör başlatması güvenlik nedeniyle engellendi.</div>';
      return;
    }

    bindStudioEvents();

    const verBadge = document.getElementById('editorVersionBadge');
    if (verBadge) verBadge.textContent = 'Kişisel Düşünce & Not Editörü • ' + SBS.config.EDITOR_VERSION;

    const rawHash = (window.location && window.location.hash) ? window.location.hash.slice(1).trim() : '';
    const hashTarget = resolveRouteTokenToPreviewTarget(rawHash);
    if (hashTarget) {
      SBS.ui.currentPreviewPage = hashTarget.page;
      SBS.ui.currentPreviewAnchor = hashTarget.anchor;
    }

    document.querySelectorAll('.tab-btn').forEach(b => {
      b.classList.remove('active');
      b.setAttribute('aria-selected', 'false');
    });
    const activeBtn = document.getElementById('btn-' + SBS.ui.activeTab);
    if (activeBtn && SBS.tabs && typeof SBS.tabs[SBS.ui.activeTab] === 'function') {
      activeBtn.classList.add('active');
      activeBtn.setAttribute('aria-selected', 'true');
    } else {
      SBS.ui.activeTab = 'tab-profile';
      const fallbackBtn = document.getElementById('btn-tab-profile');
      if (fallbackBtn) {
        fallbackBtn.classList.add('active');
        fallbackBtn.setAttribute('aria-selected', 'true');
      }
    }

    applyViewportUI(SBS.ui.currentViewport);
    SBS.api.renderTabContent();

    const isHttpBoot = typeof window !== 'undefined' &&
      window.location &&
      (window.location.protocol === 'http:' || window.location.protocol === 'https:');

    if (isHttpBoot && typeof SBS.api.syncPreviewStylesheet === 'function') {
      SBS.api.syncPreviewStylesheet(SBS.state).finally(() => {
        SBS.api.updateLivePreview();
      });
    } else {
      SBS.api.updateLivePreview();
    }

    (async function runStartupPersistencePipeline() {
      try {
        if (typeof SBS.api.initAutoSaveSystem === 'function') await SBS.api.initAutoSaveSystem();
        if (typeof SBS.api.detectSonHalEndpoint === 'function') await SBS.api.detectSonHalEndpoint();
      } catch (e) {}
    })();
  }

  SBS.boot = boot;
  SBS.exportGlobals({
    applyViewportUI,
    setViewport,
    syncPreviewPageBarUI,
    navigatePreviewPage
  });

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot);
  } else {
    boot();
  }
});
