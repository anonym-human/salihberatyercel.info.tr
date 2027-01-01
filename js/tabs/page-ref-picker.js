/**
 * @fileoverview Yalnız editör katmanında çalışan genel ortam-bağımsız sayfa referans
 * seçicisi, metin alanlarına iç sayfa bağlantısı ekleme çubuğu ve yerel URL normalleştirici.
 */
window.SalihBeratStudio.registerModule('tabs/page-ref-picker', function (SBS) {
  'use strict';

  const { escapeHtml, showToast } = SBS.utils;

  function getGroupedPageReferences() {
    const refs = (SBS.generator && typeof SBS.generator.listSitePageReferences === 'function')
      ? SBS.generator.listSitePageReferences(SBS.state)
      : [];
    const groups = new Map();
    refs.forEach(ref => {
      const grp = ref.groupLabel || 'Sayfalar';
      if (!groups.has(grp)) groups.set(grp, []);
      groups.get(grp).push(ref);
    });
    return { refs, groups };
  }

  function buildPageRefSelectOptionsHtml(selectedValue, emptyLabel) {
    const { groups } = getGroupedPageReferences();
    const normSelected = (SBS.generator && typeof SBS.generator.normalizeStoredReference === 'function')
      ? SBS.generator.normalizeStoredReference(String(selectedValue || ''), { state: SBS.state })
      : String(selectedValue || '').trim();
    const baseSelected = normSelected.split('#')[0];
    const parts = [`<option value="">${escapeHtml(emptyLabel || 'Sayfa seçin...')}</option>`];

    groups.forEach((items, groupLabel) => {
      parts.push(`<optgroup label="${escapeHtml(groupLabel)}">`);
      items.forEach(item => {
        const isSel = baseSelected && (baseSelected === item.filename || baseSelected === item.id);
        parts.push(
          `<option value="${escapeHtml(item.filename)}" ${isSel ? 'selected' : ''}>${escapeHtml(item.label)} (${escapeHtml(item.filename)})</option>`
        );
      });
      parts.push('</optgroup>');
    });
    return parts.join('');
  }

  function renderInlineRefToolbarHtml(cfg) {
    const textareaId = String(cfg.textareaId || '');
    const pickerPrefix = String(cfg.pickerPrefix || textareaId);
    const collection = String(cfg.collection || 'notes');
    const itemId = String(cfg.itemId || '');
    const fieldKey = String(cfg.fieldKey || 'body');

    return `
      <div class="inline-ref-toolbar" data-ref-textarea="${escapeHtml(textareaId)}" data-ref-collection="${escapeHtml(collection)}" data-ref-item-id="${escapeHtml(itemId)}" data-ref-field="${escapeHtml(fieldKey)}">
        <div class="inline-ref-toolbar-row">
          <select id="${escapeHtml(pickerPrefix)}-page" class="form-select inline-ref-select" aria-label="Eklenecek hedef sayfa" onchange="syncInlineRefAnchorSuggestions(this.closest('.inline-ref-toolbar'))">
            ${buildPageRefSelectOptionsHtml('', 'İç sayfa bağlantısı seç...')}
          </select>
          <input type="text" id="${escapeHtml(pickerPrefix)}-anchor" class="form-input studio-mono inline-ref-anchor" list="${escapeHtml(pickerPrefix)}-anchor-list" placeholder="#çapa (isteğe bağlı)">
          <datalist id="${escapeHtml(pickerPrefix)}-anchor-list"></datalist>
          <button type="button" class="btn-sm btn-edit" onclick="insertSelectedPageRefIntoTextarea(this.closest('.inline-ref-toolbar'))">+ Bağlantı Ekle</button>
          <button type="button" class="btn-sm btn-secondary" title="Metin içindeki 127.0.0.1 veya localhost linklerini ortam-bağımsız iç sayfa yoluna çevirir" onclick="normalizeTextareaPageLinks(this.closest('.inline-ref-toolbar'))">Linkleri Normalize Et</button>
        </div>
      </div>`;
  }

  function syncInlineRefAnchorSuggestions(toolbarEl) {
    if (!toolbarEl) return;
    const selectEl = toolbarEl.querySelector('.inline-ref-select');
    const datalistEl = toolbarEl.querySelector('datalist');
    if (!selectEl || !datalistEl) return;
    const chosenFilename = String(selectEl.value || '').trim();
    const { refs } = getGroupedPageReferences();
    const match = refs.find(r => r.filename === chosenFilename);
    const anchors = (match && Array.isArray(match.suggestedAnchors)) ? match.suggestedAnchors : [];
    datalistEl.innerHTML = anchors
      .map(a => `<option value="#${escapeHtml(a.anchor)}">${escapeHtml(a.label)}</option>`)
      .join('');
  }

  function dispatchFieldSync(collection, itemId, fieldKey, newValue) {
    if (collection === 'notes' && typeof SBS.api.updateNoteField === 'function') {
      SBS.api.updateNoteField(itemId, fieldKey, newValue);
    } else if (collection === 'profile' && typeof SBS.api.updateProfileParagraphsField === 'function') {
      SBS.api.updateProfileParagraphsField(fieldKey, newValue);
    }
  }

  function insertSelectedPageRefIntoTextarea(toolbarEl) {
    if (!toolbarEl) return;
    const textareaId = toolbarEl.getAttribute('data-ref-textarea') || '';
    const collection = toolbarEl.getAttribute('data-ref-collection') || 'notes';
    const itemId = toolbarEl.getAttribute('data-ref-item-id') || '';
    const fieldKey = toolbarEl.getAttribute('data-ref-field') || 'body';
    const textarea = document.getElementById(textareaId);
    const selectEl = toolbarEl.querySelector('.inline-ref-select');
    const anchorEl = toolbarEl.querySelector('.inline-ref-anchor');
    if (!textarea || !selectEl) return;

    const filename = String(selectEl.value || '').trim();
    if (!filename) {
      showToast('Lütfen önce listeden bağlanacak iç sayfayı seçin.');
      return;
    }

    const { refs } = getGroupedPageReferences();
    const refMeta = refs.find(r => r.filename === filename);
    const rawAnchor = anchorEl ? String(anchorEl.value || '').trim().replace(/^#/, '') : '';
    const safeAnchor = /^[A-Za-z0-9._-]{1,120}$/.test(rawAnchor) ? rawAnchor : '';
    const targetToken = filename + (safeAnchor ? '#' + safeAnchor : '');
    const labelText = (refMeta && refMeta.label) ? refMeta.label : filename;
    const snippet = `[${labelText}](${targetToken})`;

    const start = Number.isInteger(textarea.selectionStart) ? textarea.selectionStart : textarea.value.length;
    const end = Number.isInteger(textarea.selectionEnd) ? textarea.selectionEnd : start;
    const before = textarea.value.slice(0, start);
    const after = textarea.value.slice(end);
    const padBefore = (before && !/[\s(\n]$/.test(before)) ? ' ' : '';
    const nextVal = before + padBefore + snippet + after;
    textarea.value = nextVal;
    const caret = (before + padBefore + snippet).length;
    try {
      textarea.focus();
      textarea.setSelectionRange(caret, caret);
    } catch (e) {}

    dispatchFieldSync(collection, itemId, fieldKey, nextVal);
    showToast(`Ortam-bağımsız sayfa bağlantısı eklendi (${targetToken}).`);
  }

  function normalizeTextareaPageLinks(toolbarEl) {
    if (!toolbarEl) return;
    const textareaId = toolbarEl.getAttribute('data-ref-textarea') || '';
    const collection = toolbarEl.getAttribute('data-ref-collection') || 'notes';
    const itemId = toolbarEl.getAttribute('data-ref-item-id') || '';
    const fieldKey = toolbarEl.getAttribute('data-ref-field') || 'body';
    const textarea = document.getElementById(textareaId);
    if (!textarea || !SBS.generator || typeof SBS.generator.normalizeInternalUrlsInText !== 'function') return;

    const res = SBS.generator.normalizeInternalUrlsInText(textarea.value, { state: SBS.state });
    if (res.replacedCount > 0) {
      textarea.value = res.text;
      dispatchFieldSync(collection, itemId, fieldKey, res.text);
      showToast(`${res.replacedCount} yerel/mutlak bağlantı ortam-bağımsız iç sayfa yoluna dönüştürüldü.`);
    } else {
      showToast('Dönüştürülecek localhost / 127.0.0.1 bağlantısı bulunamadı.');
    }
  }

  SBS.tabs.pageRefPicker = {
    getGroupedPageReferences,
    buildPageRefSelectOptionsHtml,
    renderInlineRefToolbarHtml
  };

  SBS.exportGlobals({
    syncInlineRefAnchorSuggestions,
    insertSelectedPageRefIntoTextarea,
    normalizeTextareaPageLinks
  });
});
