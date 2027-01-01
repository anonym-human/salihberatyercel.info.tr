/**
 * @fileoverview "Notlar" (`notes`) koleksiyonu için paylaşılan askıya alma
 * (devre dışı bırakma / etkinleştirme), saf HTML5 sürükle-bırak + klavye sıralama
 * ve sıra/sayı hesaplama motoru. Yalnız editör katmanında çalışır.
 */
window.SalihBeratStudio.registerModule('tabs/collection-controls', function (SBS) {
  'use strict';

  const { escapeHtml, showToast } = SBS.utils;

  const COLLECTION_META = {
    notes: {
      stateKey: 'notes',
      listPage: 'notlar',
      previewPrefix: 'note:',
      itemLabel: 'Not'
    }
  };

  let activeDrag = null;

  function getMeta(collectionKey) {
    return Object.prototype.hasOwnProperty.call(COLLECTION_META, collectionKey)
      ? COLLECTION_META[collectionKey]
      : null;
  }

  function getCollectionList(collectionKey) {
    const meta = getMeta(collectionKey);
    if (!meta || !SBS.state || !Array.isArray(SBS.state[meta.stateKey])) return null;
    return SBS.state[meta.stateKey];
  }

  function getCollectionStats(list) {
    const arr = Array.isArray(list) ? list : [];
    const activeRankMap = new Map();
    let activeCount = 0;
    let suspendedCount = 0;

    arr.forEach(item => {
      if (!item || typeof item !== 'object') return;
      if (item.suspended === true) {
        suspendedCount += 1;
      } else {
        activeCount += 1;
        activeRankMap.set(item, activeCount);
      }
    });

    return { total: arr.length, activeCount, suspendedCount, activeRankMap };
  }

  function buildCollectionCountSummaryText(stats) {
    if (!stats) return '0';
    if (stats.suspendedCount > 0) {
      return `${stats.total} • ${stats.activeCount} Aktif, ${stats.suspendedCount} Askıda`;
    }
    return `${stats.total}`;
  }

  function buildRowOrderStatusBadgesHtml(stats, item, idx) {
    if (!item || typeof item !== 'object') return '';
    if (item.suspended === true) {
      return '<span class="dossier-row-badge is-suspended-badge">Askıda (Yayında Değil)</span>';
    }
    const activeTotal = (stats && stats.activeCount) ? stats.activeCount : 1;
    const activeRank = (stats && stats.activeRankMap && stats.activeRankMap.get(item)) || (idx + 1);
    return `<span class="dossier-row-badge is-order-badge">Yayında • Sıra ${activeRank}/${activeTotal}</span>`;
  }

  function renderDragHandleHtml(item, itemLabel = 'Not') {
    const id = item && item.id ? String(item.id) : '';
    const title = (item && item.title) ? String(item.title).trim() : itemLabel;
    const aria = `${title} öğesini sürükleyerek sıralayın (Klavye: Yukarı veya Aşağı ok tuşu)`;
    return `<button type="button" class="drag-handle-btn" draggable="true" data-reorder-handle="${escapeHtml(id)}" aria-label="${escapeHtml(aria)}" title="Sürükle-bırak ile sıralayın (Klavye: ↑ / ↓)"><svg aria-hidden="true" width="14" height="14" viewBox="0 0 16 16" fill="currentColor"><circle cx="5" cy="3.5" r="1.3"/><circle cx="11" cy="3.5" r="1.3"/><circle cx="5" cy="8" r="1.3"/><circle cx="11" cy="8" r="1.3"/><circle cx="5" cy="12.5" r="1.3"/><circle cx="11" cy="12.5" r="1.3"/></svg></button>`;
  }

  function renderRowActionButtonsHtml(opts) {
    const o = opts || {};
    const idx = Number(o.idx) || 0;
    const total = Number(o.total) || 0;
    const isExpanded = Boolean(o.isExpanded);
    const isSuspended = Boolean(o.item && o.item.suspended === true);
    const editFn = o.editFn || 'toggleNoteEdit';
    const deleteFn = o.deleteFn || 'deleteNoteById';
    const suspendLabel = isSuspended ? 'Etkinleştir' : 'Askıya Al';
    const suspendTitle = isSuspended
      ? 'Notu silmeden yeniden yayına al (etkinleştir)'
      : 'Notu silmeden geçici olarak yayından gizle (askıya al)';

    return `
      <button type="button" class="btn-sm btn-secondary btn-move" ${idx === 0 ? 'disabled' : ''} onclick="moveCollectionItem(this.closest('[data-reorder-collection]').getAttribute('data-reorder-collection'), this.closest('[data-reorder-id]').getAttribute('data-reorder-id'), -1)" title="Yukarı taşı" aria-label="Notu yukarı taşı">↑</button>
      <button type="button" class="btn-sm btn-secondary btn-move" ${idx >= total - 1 ? 'disabled' : ''} onclick="moveCollectionItem(this.closest('[data-reorder-collection]').getAttribute('data-reorder-collection'), this.closest('[data-reorder-id]').getAttribute('data-reorder-id'), 1)" title="Aşağı taşı" aria-label="Notu aşağı taşı">↓</button>
      <button type="button" class="btn-sm ${isSuspended ? 'btn-activate' : 'btn-suspend'}" aria-pressed="${isSuspended ? 'true' : 'false'}" onclick="toggleCollectionItemSuspended(this.closest('[data-reorder-collection]').getAttribute('data-reorder-collection'), this.closest('[data-reorder-id]').getAttribute('data-reorder-id'))" title="${suspendTitle}">${suspendLabel}</button>
      <button type="button" class="btn-sm btn-edit ${isExpanded ? 'active' : ''}" onclick="${editFn}(this.closest('[data-reorder-id]').getAttribute('data-reorder-id'))">${isExpanded ? 'Kapat' : 'Düzenle'}</button>
      <button type="button" class="btn-sm btn-danger" onclick="${deleteFn}(this.closest('[data-reorder-id]').getAttribute('data-reorder-id'))">Sil</button>
    `;
  }

  function renderSuspendedEditBannerHtml(item) {
    if (!item || item.suspended !== true) return '';
    return `
      <div class="dossier-suspended-banner" role="status">
        <span>Bu not şu anda <strong>askıda (devre dışı)</strong>. Tüm içeriği, kaynakları ve sırası editörde korunur; önizleme ve üretilen statik sitede yayında değildir.</span>
        <button type="button" class="btn-sm btn-activate" onclick="toggleCollectionItemSuspended(this.closest('[data-reorder-collection]').getAttribute('data-reorder-collection'), this.closest('[data-reorder-id]').getAttribute('data-reorder-id'))">Şimdi Etkinleştir</button>
      </div>
    `;
  }

  function toggleCollectionItemSuspended(collectionKey, itemId) {
    const meta = getMeta(collectionKey);
    const list = getCollectionList(collectionKey);
    if (!meta || !list) return;

    const item = list.find(entry => entry && entry.id === itemId);
    if (!item) return;

    const nextSuspended = !(item.suspended === true);
    item.suspended = nextSuspended;

    if (nextSuspended) {
      const slug = String(item.slug || '').trim();
      const targetPreviewId = meta.previewPrefix + slug;
      if (SBS.ui && SBS.ui.currentPreviewPage === targetPreviewId) {
        SBS.ui.currentPreviewPage = meta.listPage;
        SBS.ui.currentPreviewAnchor = '';
      }
    }

    if (typeof SBS.api.persistState === 'function') SBS.api.persistState(true);
    if (typeof SBS.api.renderTabContent === 'function') SBS.api.renderTabContent();
    if (typeof SBS.api.updateLivePreview === 'function') SBS.api.updateLivePreview();

    showToast(
      nextSuspended
        ? `${meta.itemLabel} askıya alındı (yayından gizlendi; verileri korundu).`
        : `${meta.itemLabel} yeniden etkinleştirildi (yayına açıldı).`
    );
  }

  function reorderCollectionItem(collectionKey, fromIndex, toIndex, options) {
    const meta = getMeta(collectionKey);
    const list = getCollectionList(collectionKey);
    if (!meta || !list || list.length < 2) return false;

    const from = Number(fromIndex);
    const to = Number(toIndex);
    if (!Number.isInteger(from) || !Number.isInteger(to)) return false;
    if (from < 0 || from >= list.length || to < 0 || to >= list.length || from === to) return false;

    const [moved] = list.splice(from, 1);
    list.splice(to, 0, moved);

    if (typeof SBS.api.persistState === 'function') SBS.api.persistState(true);
    if (typeof SBS.api.renderTabContent === 'function') SBS.api.renderTabContent();
    if (typeof SBS.api.updateLivePreview === 'function') SBS.api.updateLivePreview();

    const opts = (options && typeof options === 'object') ? options : {};
    if (opts.restoreFocusId) {
      const container = document.getElementById('editorTabBody');
      if (container) {
        const handles = container.querySelectorAll('[data-reorder-handle]');
        for (let i = 0; i < handles.length; i += 1) {
          if (handles[i].getAttribute('data-reorder-handle') === opts.restoreFocusId) {
            try { handles[i].focus(); } catch (e) {}
            break;
          }
        }
      }
    }

    showToast(`${meta.itemLabel} sırası güncellendi (#${from + 1} → #${to + 1}).`);
    return true;
  }

  function moveCollectionItem(collectionKey, itemId, delta, options) {
    const list = getCollectionList(collectionKey);
    if (!list || list.length < 2) return false;
    const idx = list.findIndex(entry => entry && entry.id === itemId);
    if (idx === -1) return false;
    const nextIdx = idx + (delta < 0 ? -1 : 1);
    return reorderCollectionItem(collectionKey, idx, nextIdx, options);
  }

  function clearDragVisualMarkers(rootEl) {
    const scope = rootEl || document.getElementById('editorTabBody') || document;
    scope.querySelectorAll('.is-dragging, .is-drop-before, .is-drop-after').forEach(el => {
      el.classList.remove('is-dragging', 'is-drop-before', 'is-drop-after');
    });
  }

  function bindCollectionReorderDelegation() {
    const container = document.getElementById('editorTabBody');
    if (!container || container.dataset.reorderBound === '1') return;
    container.dataset.reorderBound = '1';

    container.addEventListener('dragstart', function (ev) {
      const target = ev.target;
      if (!target || typeof target.closest !== 'function') return;
      if (target.closest('input, textarea, select, .dossier-edit-panel, .dossier-row-actions, button:not([data-reorder-handle])')) {
        return;
      }
      const trigger = target.closest('[data-reorder-handle], .dossier-row-info');
      if (!trigger) return;
      const card = trigger.closest('[data-reorder-id]');
      const listEl = card ? card.closest('[data-reorder-collection]') : null;
      if (!card || !listEl) return;

      const collectionKey = listEl.getAttribute('data-reorder-collection');
      const itemId = card.getAttribute('data-reorder-id');
      const fromIdx = Number(card.getAttribute('data-reorder-index'));
      if (!getMeta(collectionKey) || !itemId || !Number.isInteger(fromIdx)) return;

      clearDragVisualMarkers(container);
      activeDrag = { collectionKey, itemId, fromIdx, lastTargetId: null, lastPlacement: null };
      if (ev.dataTransfer) {
        try {
          ev.dataTransfer.effectAllowed = 'move';
          ev.dataTransfer.setData('text/plain', itemId);
        } catch (e) {}
      }
      setTimeout(() => {
        if (activeDrag && activeDrag.itemId === itemId) card.classList.add('is-dragging');
      }, 0);
    });

    container.addEventListener('dragover', function (ev) {
      if (!activeDrag) return;
      const target = ev.target;
      const listEl = target && typeof target.closest === 'function' ? target.closest('[data-reorder-collection]') : null;
      if (!listEl || listEl.getAttribute('data-reorder-collection') !== activeDrag.collectionKey) return;
      ev.preventDefault();
      const targetCard = target.closest('[data-reorder-id]');
      listEl.querySelectorAll('.is-drop-before, .is-drop-after').forEach(el => {
        if (el !== targetCard) el.classList.remove('is-drop-before', 'is-drop-after');
      });
      if (!targetCard) return;
      const targetId = targetCard.getAttribute('data-reorder-id');
      if (!targetId || targetId === activeDrag.itemId) return;
      const targetIdx = Number(targetCard.getAttribute('data-reorder-index'));
      const placement = activeDrag.fromIdx > targetIdx ? 'before' : 'after';
      targetCard.classList.toggle('is-drop-before', placement === 'before');
      targetCard.classList.toggle('is-drop-after', placement === 'after');
      activeDrag.lastTargetId = targetId;
      activeDrag.lastPlacement = placement;
    });

    container.addEventListener('drop', function (ev) {
      if (!activeDrag) return;
      ev.preventDefault();
      const snap = activeDrag;
      activeDrag = null;
      clearDragVisualMarkers(container);
      if (!snap.lastTargetId) return;
      const list = getCollectionList(snap.collectionKey);
      if (!list) return;
      const fromIdx = list.findIndex(item => item && item.id === snap.itemId);
      const targetIdx = list.findIndex(item => item && item.id === snap.lastTargetId);
      if (fromIdx === -1 || targetIdx === -1 || fromIdx === targetIdx) return;
      reorderCollectionItem(snap.collectionKey, fromIdx, targetIdx, { restoreFocusId: snap.itemId });
    });

    container.addEventListener('dragend', function () {
      activeDrag = null;
      clearDragVisualMarkers(container);
    });

    container.addEventListener('keydown', function (ev) {
      const handle = ev.target && typeof ev.target.closest === 'function'
        ? ev.target.closest('[data-reorder-handle]')
        : null;
      if (!handle) return;
      if (ev.key !== 'ArrowUp' && ev.key !== 'ArrowDown') return;
      const card = handle.closest('[data-reorder-id]');
      const listEl = card ? card.closest('[data-reorder-collection]') : null;
      if (!card || !listEl) return;
      ev.preventDefault();
      const colKey = listEl.getAttribute('data-reorder-collection');
      const itemId = card.getAttribute('data-reorder-id');
      moveCollectionItem(colKey, itemId, ev.key === 'ArrowUp' ? -1 : 1, { restoreFocusId: itemId });
    });
  }

  SBS.tabs.collectionControls = {
    getCollectionStats,
    buildCollectionCountSummaryText,
    buildRowOrderStatusBadgesHtml,
    renderDragHandleHtml,
    renderRowActionButtonsHtml,
    renderSuspendedEditBannerHtml,
    bindCollectionReorderDelegation
  };

  SBS.exportGlobals({
    toggleCollectionItemSuspended,
    reorderCollectionItem,
    moveCollectionItem
  });
});
