/**
 * @fileoverview "Notlar" (`tab-notes` -> `notlar.html` / `<not-slug>.html`) editör sekmesi:
 * Politika ve düşünce notları ekleme, düzenleme, silme, veri kayıpsız askıya alma,
 * sürükle-bırak + klavye sıralama, yıldızlı kalın metin, ortam-bağımsız satır-içi bağlantı,
 * kaynakça ve isteğe bağlı `#görsel-ismi#` satır-içi görsel yönetimi.
 */
window.SalihBeratStudio.registerModule('tabs/tab-notes', function (SBS) {
  'use strict';

  const {
    escapeHtml,
    slugifyTurkish,
    ensureUniqueSlug,
    normalizeSingleWordCategory,
    getIsoDateString,
    getNoteSummaryMaxLength,
    validateNoteSummaries,
    showToast,
    showConfirmModal
  } = SBS.utils;

  const SUGGESTED_CATEGORIES = ['Politika', 'Ekonomi', 'Eğitim', 'Demokrasi', 'Toplum', 'Genel'];
  const MAX_INLINE_IMG_BYTES = 6 * 1024 * 1024;
  const ALLOWED_IMAGE_TYPES = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif']);

  function ensureValidNoteSummariesForOutput() {
    const check = validateNoteSummaries(SBS.state && SBS.state.notes);
    if (!check.ok) {
      const first = check.violations[0];
      showToast(`"${first.title}" özeti ${first.maxLength} karakter sınırını aşıyor (${first.length}).`);
      return false;
    }
    return true;
  }

  function addNewNote() {
    if (!Array.isArray(SBS.state.notes)) SBS.state.notes = [];
    const today = getIsoDateString();
    const usedSlugs = new Set(['index', 'notlar', '404']);
    SBS.state.notes.forEach(n => { if (n && n.slug) usedSlugs.add(n.slug); });
    const slug = ensureUniqueSlug('yeni-politika-notu', usedSlugs, 'yeni-not');
    const newNote = {
      id: 'note-' + Date.now(),
      slug,
      title: 'Yeni Politika Notu',
      category: 'Politika',
      publishedDate: today,
      updatedDate: today,
      summary: 'Bu politika veya düşünce notunun ana tezini özetleyen kısa açıklama.',
      body: 'Bu notta ele alınan kamusal meseleyi **açık ve ölçülebilir** biçimde tanımlayın.\n\nÖnerdiğiniz kurumsal çözümün gerekçelerini ve uygulama adımlarını yazın.',
      featured: true,
      suspended: false,
      sources: [],
      inlineImages: []
    };
    SBS.state.notes.unshift(newNote);
    SBS.ui.expandedNoteId = newNote.id;
    SBS.ui.currentPreviewPage = 'note:' + newNote.slug;
    SBS.api.persistState(true);
    SBS.api.renderTabContent();
    SBS.api.updateLivePreview();
    showToast('Yeni not oluşturuldu ve düzenlemeye açıldı.');
  }

  function toggleNoteEdit(noteId) {
    const wasExpanded = SBS.ui.expandedNoteId === noteId;
    SBS.ui.expandedNoteId = wasExpanded ? null : noteId;
    if (!wasExpanded) {
      const target = (SBS.state.notes || []).find(n => n && n.id === noteId);
      if (target && target.suspended !== true && target.slug) {
        SBS.ui.currentPreviewPage = 'note:' + target.slug;
        SBS.ui.currentPreviewAnchor = '';
      }
    }
    SBS.api.renderTabContent();
    SBS.api.updateLivePreview();
  }

  function updateNoteField(noteId, field, value) {
    const note = (SBS.state.notes || []).find(n => n && n.id === noteId);
    if (!note) return;

    if (field === 'category') {
      note.category = normalizeSingleWordCategory(value, 'Genel');
    } else if (field === 'featured') {
      note.featured = Boolean(value);
    } else if (field === 'slug') {
      note.slug = slugifyTurkish(value, note.slug || 'not');
      if (note.suspended !== true) {
        SBS.ui.currentPreviewPage = 'note:' + note.slug;
      }
    } else {
      note[field] = String(value == null ? '' : value);
    }

    if (field === 'summary') {
      const counterEl = document.getElementById('note-summary-counter-' + noteId);
      if (counterEl) {
        const len = note.summary.trim().length;
        const maxLen = getNoteSummaryMaxLength();
        counterEl.textContent = `${len} / ${maxLen} karakter`;
        counterEl.classList.toggle('is-over-limit', len > maxLen);
      }
    }

    SBS.api.persistState(true, { deferLocalWrite: true });
    SBS.api.scheduleLivePreview();
  }

  function deleteNoteById(noteId) {
    const target = (SBS.state.notes || []).find(n => n && n.id === noteId);
    const label = (target && target.title) ? target.title : 'bu notu';
    showConfirmModal(`"${label}" notunu kalıcı olarak silmek istiyor musunuz?`, function () {
      SBS.state.notes = (SBS.state.notes || []).filter(n => n && n.id !== noteId);
      if (SBS.ui.expandedNoteId === noteId) SBS.ui.expandedNoteId = null;
      if (target && SBS.ui.currentPreviewPage === ('note:' + target.slug)) {
        SBS.ui.currentPreviewPage = 'notlar';
      }
      SBS.api.persistState(true);
      SBS.api.renderTabContent();
      SBS.api.updateLivePreview();
      showToast('Not silindi.');
    });
  }

  function addNoteSource(noteId) {
    const note = (SBS.state.notes || []).find(n => n && n.id === noteId);
    if (!note) return;
    if (!Array.isArray(note.sources)) note.sources = [];
    note.sources.push({ id: 'src-' + Date.now(), label: '', url: '' });
    SBS.api.persistState(true);
    SBS.api.renderTabContent();
    SBS.api.updateLivePreview();
  }

  function updateNoteSourceField(noteId, sourceId, field, value) {
    const note = (SBS.state.notes || []).find(n => n && n.id === noteId);
    if (!note || !Array.isArray(note.sources)) return;
    const src = note.sources.find(s => s && s.id === sourceId);
    if (!src) return;
    src[field] = String(value || '');
    SBS.api.persistState(true, { deferLocalWrite: true });
    SBS.api.scheduleLivePreview();
  }

  function deleteNoteSource(noteId, sourceId) {
    const note = (SBS.state.notes || []).find(n => n && n.id === noteId);
    if (!note || !Array.isArray(note.sources)) return;
    note.sources = note.sources.filter(s => s && s.id !== sourceId);
    SBS.api.persistState(true);
    SBS.api.renderTabContent();
    SBS.api.updateLivePreview();
  }

  function handleNoteInlineImageUpload(noteId, event) {
    const input = event && event.target;
    const file = input && input.files && input.files[0];
    const note = (SBS.state.notes || []).find(n => n && n.id === noteId);
    if (!file || !note) return;
    if (!ALLOWED_IMAGE_TYPES.has(String(file.type || '').toLowerCase())) {
      if (input) input.value = '';
      showToast('Yalnızca PNG, JPG, WebP veya GIF görselleri eklenebilir.');
      return;
    }
    if (file.size > MAX_INLINE_IMG_BYTES) {
      if (input) input.value = '';
      showToast('Görsel en fazla 6 MB olabilir.');
      return;
    }
    const reader = new FileReader();
    reader.onload = function (ev) {
      const dataUrl = String((ev && ev.target && ev.target.result) || '');
      const probe = new Image();
      probe.onload = function () {
        if (!Array.isArray(note.inlineImages)) note.inlineImages = [];
        const existingKeys = new Set(note.inlineImages.map(i => i && i.name).filter(Boolean));
        const derived = SBS.generator.deriveImageKeyFromFilename(file.name, 'gorsel');
        const uniqueKey = SBS.generator.ensureUniqueImageKey(derived, existingKeys, 'gorsel');
        note.inlineImages.push({
          id: 'img-' + Date.now(),
          name: uniqueKey,
          src: dataUrl,
          alt: note.title + ' görseli',
          caption: '',
          width: Math.max(64, Math.min(2400, probe.naturalWidth || 960)),
          height: Math.max(64, Math.min(2400, probe.naturalHeight || 540))
        });
        SBS.api.persistState(true);
        SBS.api.renderTabContent();
        SBS.api.updateLivePreview();
        showToast(`Görsel eklendi. Metin içinde #${uniqueKey}# yazarak konumlandırabilirsiniz.`);
      };
      probe.src = dataUrl;
    };
    reader.readAsDataURL(file);
  }

  function insertNoteImageToken(noteId, imageKey) {
    const ta = document.getElementById('note-body-' + noteId);
    if (!ta || !imageKey) return;
    const token = `\n\n#${imageKey}#\n\n`;
    const pos = Number.isInteger(ta.selectionStart) ? ta.selectionStart : ta.value.length;
    ta.value = ta.value.slice(0, pos) + token + ta.value.slice(pos);
    updateNoteField(noteId, 'body', ta.value);
    showToast(`#${imageKey}# belirteci metne eklendi.`);
  }

  function deleteNoteInlineImage(noteId, imgId) {
    const note = (SBS.state.notes || []).find(n => n && n.id === noteId);
    if (!note || !Array.isArray(note.inlineImages)) return;
    note.inlineImages = note.inlineImages.filter(img => img && img.id !== imgId);
    SBS.api.persistState(true);
    SBS.api.renderTabContent();
    SBS.api.updateLivePreview();
  }

  function renderNotesTab() {
    const notes = Array.isArray(SBS.state.notes) ? SBS.state.notes : [];
    const cc = SBS.tabs.collectionControls;
    const picker = SBS.tabs.pageRefPicker;
    const stats = cc.getCollectionStats(notes);
    const maxSummaryLen = getNoteSummaryMaxLength();

    const cardsHtml = notes.map((note, idx) => {
      const isExpanded = SBS.ui.expandedNoteId === note.id;
      const isSuspended = note.suspended === true;
      const summaryLen = String(note.summary || '').trim().length;
      const rowBadges = cc.buildRowOrderStatusBadgesHtml(stats, note, idx);

      const editPanelHtml = isExpanded ? `
        <div class="dossier-edit-panel">
          ${cc.renderSuspendedEditBannerHtml(note)}
          <div class="form-group">
            <label class="form-label" for="note-title-${escapeHtml(note.id)}">Not Başlığı</label>
            <input type="text" id="note-title-${escapeHtml(note.id)}" class="form-input" value="${escapeHtml(note.title || '')}" oninput="updateNoteField(this.closest('[data-reorder-id]').getAttribute('data-reorder-id'), 'title', this.value)">
          </div>
          <div style="display:grid; grid-template-columns:1fr 1fr; gap:10px;">
            <div class="form-group">
              <label class="form-label" for="note-cat-${escapeHtml(note.id)}">Konu Kategorisi (Tek Kelime)</label>
              <input type="text" id="note-cat-${escapeHtml(note.id)}" class="form-input" list="note-cat-suggestions" value="${escapeHtml(note.category || 'Genel')}" onchange="updateNoteField(this.closest('[data-reorder-id]').getAttribute('data-reorder-id'), 'category', this.value)">
            </div>
            <div class="form-group">
              <label class="form-label" for="note-slug-${escapeHtml(note.id)}">Kalıcı URL Slug (.html)</label>
              <input type="text" id="note-slug-${escapeHtml(note.id)}" class="form-input studio-mono" value="${escapeHtml(note.slug || '')}" onchange="updateNoteField(this.closest('[data-reorder-id]').getAttribute('data-reorder-id'), 'slug', this.value)">
            </div>
          </div>
          <div style="display:grid; grid-template-columns:1fr 1fr; gap:10px;">
            <div class="form-group">
              <label class="form-label" for="note-pub-${escapeHtml(note.id)}">Yayın Tarihi</label>
              <input type="date" id="note-pub-${escapeHtml(note.id)}" class="form-input" value="${escapeHtml(note.publishedDate || '')}" onchange="updateNoteField(this.closest('[data-reorder-id]').getAttribute('data-reorder-id'), 'publishedDate', this.value)">
            </div>
            <div class="form-group">
              <label class="form-label" for="note-upd-${escapeHtml(note.id)}">Güncelleme Tarihi</label>
              <input type="date" id="note-upd-${escapeHtml(note.id)}" class="form-input" value="${escapeHtml(note.updatedDate || '')}" onchange="updateNoteField(this.closest('[data-reorder-id]').getAttribute('data-reorder-id'), 'updatedDate', this.value)">
            </div>
          </div>
          <div class="form-group">
            <label style="display:inline-flex; align-items:center; gap:8px; font-size:12.5px; cursor:pointer;">
              <input type="checkbox" ${note.featured !== false ? 'checked' : ''} onchange="updateNoteField(this.closest('[data-reorder-id]').getAttribute('data-reorder-id'), 'featured', this.checked)">
              <span>Ana sayfadaki "Seçili ve Güncel Notlar" köprüsünde öne çıkar</span>
            </label>
          </div>
          <div class="form-group">
            <div style="display:flex; justify-content:space-between; align-items:center;">
              <label class="form-label" for="note-summary-${escapeHtml(note.id)}">Kısa Özet (Notlar listesi &amp; SEO)</label>
              <span id="note-summary-counter-${escapeHtml(note.id)}" class="studio-char-counter ${summaryLen > maxSummaryLen ? 'is-over-limit' : ''}">${summaryLen} / ${maxSummaryLen} karakter</span>
            </div>
            <textarea id="note-summary-${escapeHtml(note.id)}" class="form-textarea" rows="3" oninput="updateNoteField(this.closest('[data-reorder-id]').getAttribute('data-reorder-id'), 'summary', this.value)">${escapeHtml(note.summary || '')}</textarea>
          </div>
          <div class="form-group">
            <label class="form-label" for="note-body-${escapeHtml(note.id)}">Tam Metin (Boş satır = yeni paragraf • **kalın** / *kalın* • #görsel-ismi#)</label>
            ${picker.renderInlineRefToolbarHtml({
              textareaId: 'note-body-' + note.id,
              pickerPrefix: 'note-ref-' + note.id,
              collection: 'notes',
              itemId: note.id,
              fieldKey: 'body'
            })}
            <textarea id="note-body-${escapeHtml(note.id)}" class="form-textarea" rows="10" oninput="updateNoteField(this.closest('[data-reorder-id]').getAttribute('data-reorder-id'), 'body', this.value)">${escapeHtml(note.body || '')}</textarea>
          </div>

          <div class="form-group">
            <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:6px;">
              <span class="form-label" style="margin:0;">Satır-İçi Görseller (${(note.inlineImages || []).length})</span>
              <label class="btn-sm btn-secondary" style="cursor:pointer;">
                + Görsel Yükle
                <input type="file" accept="image/png,image/jpeg,image/webp,image/gif" style="display:none;" onchange="handleNoteInlineImageUpload(this.closest('[data-reorder-id]').getAttribute('data-reorder-id'), event)">
              </label>
            </div>
            <div class="note-inline-img-grid">
              ${(note.inlineImages || []).map(img => `
                <div class="note-inline-img-item" data-img-id="${escapeHtml(img.id)}">
                  <div class="note-inline-img-thumb"><img src="${escapeHtml(img.src)}" alt="${escapeHtml(img.alt || '')}"></div>
                  <div>
                    <div style="display:flex; align-items:center; justify-content:space-between; gap:6px;">
                      <code class="studio-mono">#${escapeHtml(img.name)}#</code>
                      <div style="display:flex; gap:6px;">
                        <button type="button" class="btn-sm btn-edit" data-img-key="${escapeHtml(img.name)}" onclick="insertNoteImageToken(this.closest('[data-reorder-id]').getAttribute('data-reorder-id'), this.getAttribute('data-img-key'))">Metne Ekle</button>
                        <button type="button" class="btn-sm btn-danger" onclick="deleteNoteInlineImage(this.closest('[data-reorder-id]').getAttribute('data-reorder-id'), this.closest('[data-img-id]').getAttribute('data-img-id'))">Sil</button>
                      </div>
                    </div>
                  </div>
                </div>
              `).join('')}
            </div>
          </div>

          <div class="form-group" style="margin-bottom:0;">
            <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:6px;">
              <span class="form-label" style="margin:0;">Kaynaklar ve Referanslar (${(note.sources || []).length})</span>
              <button type="button" class="btn-sm btn-secondary" onclick="addNoteSource(this.closest('[data-reorder-id]').getAttribute('data-reorder-id'))">+ Kaynak Ekle</button>
            </div>
            ${(note.sources || []).map(src => `
              <div data-src-id="${escapeHtml(src.id)}" style="display:grid; grid-template-columns:1fr 1fr auto; gap:6px; margin-bottom:6px;">
                <input type="text" class="form-input" value="${escapeHtml(src.label || '')}" placeholder="Kaynak adı" oninput="updateNoteSourceField(this.closest('[data-reorder-id]').getAttribute('data-reorder-id'), this.closest('[data-src-id]').getAttribute('data-src-id'), 'label', this.value)">
                <input type="url" class="form-input studio-mono" value="${escapeHtml(src.url || '')}" placeholder="https://..." oninput="updateNoteSourceField(this.closest('[data-reorder-id]').getAttribute('data-reorder-id'), this.closest('[data-src-id]').getAttribute('data-src-id'), 'url', this.value)">
                <button type="button" class="btn-sm btn-danger" onclick="deleteNoteSource(this.closest('[data-reorder-id]').getAttribute('data-reorder-id'), this.closest('[data-src-id]').getAttribute('data-src-id'))">Sil</button>
              </div>
            `).join('')}
          </div>
        </div>
      ` : '';

      return `
        <div class="dossier-item-card ${isSuspended ? 'is-suspended' : ''}" data-reorder-id="${escapeHtml(note.id)}" data-reorder-index="${idx}">
          <div class="dossier-row-head">
            <div class="dossier-row-info" draggable="true">
              ${cc.renderDragHandleHtml(note, 'Not')}
              <div class="dossier-row-text">
                <div class="dossier-row-title">${escapeHtml(note.title || 'Başlıksız Not')}</div>
                <div class="dossier-row-meta">
                  <span class="dossier-row-badge">${escapeHtml(note.category || 'Genel')}</span>
                  ${rowBadges}
                  <span class="studio-mono" style="opacity:0.75;">${escapeHtml(note.slug || '')}.html</span>
                </div>
              </div>
            </div>
            <div class="dossier-row-actions">
              ${cc.renderRowActionButtonsHtml({
                idx,
                total: notes.length,
                isExpanded,
                item: note,
                editFn: 'toggleNoteEdit',
                deleteFn: 'deleteNoteById'
              })}
            </div>
          </div>
          ${editPanelHtml}
        </div>
      `;
    }).join('');

    return `
      <div class="section-title">
        <span>Politika ve Düşünce Notları (${escapeHtml(cc.buildCollectionCountSummaryText(stats))})</span>
        <button type="button" class="btn-sm btn-edit" id="addNoteBtn" onclick="addNewNote()">+ Yeni Not Ekle</button>
      </div>
      <datalist id="note-cat-suggestions">
        ${SUGGESTED_CATEGORIES.map(c => `<option value="${escapeHtml(c)}"></option>`).join('')}
      </datalist>
      <p class="hint-box" style="margin-bottom:12px;">
        Her aktif not bağımsız <code>&lt;not-slug&gt;.html</code> okuma sayfası olarak derlenir ve <code>notlar.html</code> üzerinde Zero-JS CSS3 <code>:has()</code> kategori süzgeciyle listelenir. Sürükle-bırak veya ↑/↓ ile sıralayabilir, silmeden <strong>Askıya Al</strong> ile gizleyebilirsiniz.
      </p>
      <div class="dossier-list" data-reorder-collection="notes">
        ${cardsHtml || '<div class="card-box"><p style="margin:0;">Henüz not eklenmedi. Yukarıdaki "+ Yeni Not Ekle" düğmesiyle başlayın.</p></div>'}
      </div>
    `;
  }

  SBS.tabs['tab-notes'] = renderNotesTab;

  SBS.exportGlobals({
    ensureValidNoteSummariesForOutput,
    addNewNote,
    toggleNoteEdit,
    updateNoteField,
    deleteNoteById,
    addNoteSource,
    updateNoteSourceField,
    deleteNoteSource,
    handleNoteInlineImageUpload,
    insertNoteImageToken,
    deleteNoteInlineImage
  });
});
