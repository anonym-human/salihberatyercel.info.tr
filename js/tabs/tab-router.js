/**
 * @fileoverview 6 editör sekmesi arasındaki geçişleri (`switchTab`),
 * `TAB_PAGE_MAP` önizleme sayfa eşlemesini ve `tab-secrets` ayrılışında
 * otomatik DOM + bellek sır temizliğini yönetir.
 */
window.SalihBeratStudio.registerModule('tabs/tab-router', function (SBS) {
  'use strict';

  const TAB_PAGE_MAP = {
    'tab-profile': 'ana-sayfa',
    'tab-notes': 'notlar',
    'tab-appearance': null,
    'tab-archive': null,
    'tab-publish': null,
    'tab-secrets': null
  };

  function renderTabContent() {
    const bodyEl = document.getElementById('editorTabBody');
    if (!bodyEl) return;
    const renderer = SBS.tabs && SBS.tabs[SBS.ui.activeTab];
    bodyEl.innerHTML = typeof renderer === 'function' ? renderer() : '';
    if (SBS.tabs.collectionControls && typeof SBS.tabs.collectionControls.bindCollectionReorderDelegation === 'function') {
      SBS.tabs.collectionControls.bindCollectionReorderDelegation();
    }
  }

  function switchTab(tabId) {
    if (!SBS.tabs || typeof SBS.tabs[tabId] !== 'function') return;
    const prevTab = SBS.ui.activeTab;

    if (typeof SBS.api.flushPendingPersist === 'function') {
      SBS.api.flushPendingPersist();
    }
    if (prevTab === 'tab-secrets' && tabId !== 'tab-secrets') {
      if (typeof SBS.api.scrubSensitiveFormMemory === 'function') {
        SBS.api.scrubSensitiveFormMemory(false);
      }
    }

    SBS.ui.activeTab = tabId;
    document.querySelectorAll('.tab-btn').forEach(btn => {
      const isMatch = btn.id === ('btn-' + tabId);
      btn.classList.toggle('active', isMatch);
      btn.setAttribute('aria-selected', isMatch ? 'true' : 'false');
    });

    const mappedPage = Object.prototype.hasOwnProperty.call(TAB_PAGE_MAP, tabId)
      ? TAB_PAGE_MAP[tabId]
      : null;

    let shouldUpdatePreview = false;
    if (mappedPage && SBS.ui.currentPreviewPage !== mappedPage) {
      if (!(tabId === 'tab-notes' && SBS.utils.isNotePreviewPage(SBS.ui.currentPreviewPage))) {
        SBS.ui.currentPreviewPage = mappedPage;
        SBS.ui.currentPreviewAnchor = '';
        if (typeof SBS.api.resetPreviewScroll === 'function') {
          SBS.api.resetPreviewScroll();
        }
        shouldUpdatePreview = true;
      }
    }

    SBS.api.persistState(false);
    renderTabContent();
    if (shouldUpdatePreview && typeof SBS.api.updateLivePreview === 'function') {
      SBS.api.updateLivePreview();
    }
    if ((tabId === 'tab-publish' || tabId === 'tab-secrets') && SBS.persistence.serverSonHalAvailable) {
      if (typeof SBS.api.detectPublishPipelineStatus === 'function') {
        SBS.api.detectPublishPipelineStatus();
      }
    }
  }

  SBS.exportGlobals({
    renderTabContent,
    switchTab
  });
});
