/**
 * @fileoverview "Kimlik & Portre" (`tab-profile` -> `index.html`) editör sekmesi:
 * Salih Berat YERCEL tanıtım/manifesto metinleri, tekil portre fotoğrafı yükleyici
 * ve kaldırıcısı, temel ilkeler kartları ve isteğe bağlı iletişim şeridi yönetimi.
 */
window.SalihBeratStudio.registerModule('tabs/tab-profile', function (SBS) {
  'use strict';

  const { escapeHtml, showToast, showConfirmModal } = SBS.utils;

  const MAX_PORTRAIT_BYTES = 8 * 1024 * 1024;
  const ALLOWED_IMAGE_TYPES = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif']);
  const ALLOWED_PARTY_LOGO_TYPES = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/svg+xml']);

  function handlePartyLogoFileUpload(event) {
    const input = event && event.target;
    const file = input && input.files && input.files[0];
    if (!file) return;
    const mime = String(file.type || '').toLowerCase();
    const isSvgExt = /\.svg$/i.test(String(file.name || ''));
    if (!ALLOWED_PARTY_LOGO_TYPES.has(mime) && !isSvgExt) {
      if (input) input.value = '';
      showToast('Lütfen PNG, JPG, WebP veya SVG biçiminde YENİ Parti logosu seçin.');
      return;
    }
    if (file.size > MAX_PORTRAIT_BYTES) {
      if (input) input.value = '';
      showToast('YENİ Parti logosu en fazla 8 MB olabilir.');
      return;
    }
    const reader = new FileReader();
    reader.onload = function (ev) {
      const rawDataUrl = String((ev && ev.target && ev.target.result) || '');
      const safeSrc = SBS.utils.sanitizeStaticMediaSrc(rawDataUrl, 'image', { allowSvg: true });
      if (!safeSrc) {
        if (input) input.value = '';
        showToast('Görsel güvenlik doğrulamasından geçemedi (SVG içinde betik/on* yasak).');
        return;
      }
      const probe = new Image();
      probe.onload = function () {
        if (!SBS.state.partyMembership || typeof SBS.state.partyMembership !== 'object') {
          SBS.state.partyMembership = {};
        }
        SBS.state.partyMembership.logoSrc = safeSrc;
        SBS.state.partyMembership.logoWidth = Math.max(48, Math.min(1600, probe.naturalWidth || 420));
        SBS.state.partyMembership.logoHeight = Math.max(24, Math.min(1600, probe.naturalHeight || 245));
        SBS.api.persistState(true);
        SBS.api.renderTabContent();
        SBS.api.updateLivePreview();
        showToast('Özel YENİ Parti logosu yüklendi ve canlı önizlemeye işlendi.');
      };
      probe.onerror = function () {
        if (input) input.value = '';
        showToast('Seçilen logo görseli okunamadı.');
      };
      probe.src = safeSrc;
    };
    reader.onerror = function () {
      showToast('Logo dosyası okuma hatası.');
    };
    reader.readAsDataURL(file);
  }

  function resetPartyLogoToDefault() {
    if (!SBS.state.partyMembership || typeof SBS.state.partyMembership !== 'object') return;
    SBS.state.partyMembership.logoSrc = '';
    SBS.state.partyMembership.logoWidth = 420;
    SBS.state.partyMembership.logoHeight = 245;
    SBS.api.persistState(true);
    SBS.api.renderTabContent();
    SBS.api.updateLivePreview();
    showToast('Varsayılan resmî YENİ Parti logosuna dönüldü.');
  }

  function updateProfileParagraphsField(fieldKey, rawText) {
    if (!SBS.state || !SBS.state.profile) return;
    const paragraphs = String(rawText || '')
      .replace(/\r\n?/g, '\n')
      .split(/\n{2,}/)
      .map(p => p.trim())
      .filter(Boolean);
    SBS.state.profile[fieldKey] = paragraphs;
    SBS.api.persistState(true, { deferLocalWrite: true });
    SBS.api.scheduleLivePreview();
  }

  function handlePortraitFileUpload(event) {
    const input = event && event.target;
    const file = input && input.files && input.files[0];
    if (!file) return;
    if (!ALLOWED_IMAGE_TYPES.has(String(file.type || '').toLowerCase())) {
      if (input) input.value = '';
      showToast('Lütfen yalnızca PNG, JPG, WebP veya GIF biçiminde portre fotoğrafı seçin.');
      return;
    }
    if (file.size > MAX_PORTRAIT_BYTES) {
      if (input) input.value = '';
      showToast('Portre fotoğrafı en fazla 8 MB olabilir.');
      return;
    }
    const reader = new FileReader();
    reader.onload = function (ev) {
      const dataUrl = String((ev && ev.target && ev.target.result) || '');
      if (!dataUrl.startsWith('data:image/')) {
        showToast('Geçersiz görsel verisi.');
        return;
      }
      const probe = new Image();
      probe.onload = function () {
        SBS.state.portraitPhoto.src = dataUrl;
        SBS.state.portraitPhoto.width = Math.max(120, Math.min(1600, probe.naturalWidth || 480));
        SBS.state.portraitPhoto.height = Math.max(120, Math.min(2000, probe.naturalHeight || 600));
        SBS.api.persistState(true);
        SBS.api.renderTabContent();
        SBS.api.updateLivePreview();
        showToast('Tekil portre fotoğrafı yüklendi ve canlı önizlemeye işlendi.');
      };
      probe.onerror = function () {
        showToast('Seçilen görsel okunamadı.');
      };
      probe.src = dataUrl;
    };
    reader.onerror = function () {
      showToast('Dosya okuma hatası.');
    };
    reader.readAsDataURL(file);
  }

  function removePortraitPhoto() {
    SBS.state.portraitPhoto.src = '';
    SBS.state.portraitPhoto.width = 480;
    SBS.state.portraitPhoto.height = 600;
    SBS.api.persistState(true);
    SBS.api.renderTabContent();
    SBS.api.updateLivePreview();
    showToast('Portre fotoğrafı kaldırıldı; yerel SVG yer tutucusu etkin.');
  }

  function addPrincipleItem() {
    if (!Array.isArray(SBS.state.principles)) SBS.state.principles = [];
    SBS.state.principles.push({
      id: 'prin-' + Date.now(),
      title: 'Yeni İlke',
      description: 'Bu ilkenin kamusal politika yaklaşımındaki karşılığını kısaca açıklayın.'
    });
    SBS.api.persistState(true);
    SBS.api.renderTabContent();
    SBS.api.updateLivePreview();
    showToast('Yeni ilke kartı eklendi.');
  }

  function updatePrincipleField(prinId, field, value) {
    const item = (SBS.state.principles || []).find(p => p && p.id === prinId);
    if (!item) return;
    item[field] = String(value || '');
    SBS.api.persistState(true, { deferLocalWrite: true });
    SBS.api.scheduleLivePreview();
  }

  function deletePrincipleById(prinId) {
    showConfirmModal('Bu ilke kartını silmek istiyor musunuz?', function () {
      SBS.state.principles = (SBS.state.principles || []).filter(p => p && p.id !== prinId);
      SBS.api.persistState(true);
      SBS.api.renderTabContent();
      SBS.api.updateLivePreview();
      showToast('İlke kartı silindi.');
    });
  }

  function addManagedSite() {
    if (!SBS.state.managedSites || typeof SBS.state.managedSites !== 'object') {
      SBS.state.managedSites = { enabled: true, heading: 'Yönettiğim Web Siteleri', items: [] };
    }
    if (!Array.isArray(SBS.state.managedSites.items)) SBS.state.managedSites.items = [];
    SBS.state.managedSites.items.push({
      id: 'msite-' + Date.now(),
      title: 'Yeni Web Sitesi',
      url: 'https://',
      role: '',
      description: ''
    });
    SBS.api.persistState(true);
    SBS.api.renderTabContent();
    SBS.api.updateLivePreview();
    showToast('Yeni web sitesi kartı eklendi.');
  }

  function updateManagedSiteField(siteId, field, value) {
    const item = ((SBS.state.managedSites && SBS.state.managedSites.items) || []).find(s => s && s.id === siteId);
    if (!item) return;
    item[field] = String(value || '');
    SBS.api.persistState(true, { deferLocalWrite: true });
    SBS.api.scheduleLivePreview();
  }

  function deleteManagedSiteById(siteId) {
    showConfirmModal('Bu web sitesi kaydını silmek istiyor musunuz?', function () {
      if (!SBS.state.managedSites || !Array.isArray(SBS.state.managedSites.items)) return;
      SBS.state.managedSites.items = SBS.state.managedSites.items.filter(s => s && s.id !== siteId);
      SBS.api.persistState(true);
      SBS.api.renderTabContent();
      SBS.api.updateLivePreview();
      showToast('Web sitesi kaydı silindi.');
    });
  }

  function addContactLink() {
    if (!SBS.state.contact) SBS.state.contact = { enabled: true, heading: 'İletişim ve Bağlantılar', email: '', links: [] };
    if (!Array.isArray(SBS.state.contact.links)) SBS.state.contact.links = [];
    SBS.state.contact.links.push({
      id: 'link-' + Date.now(),
      label: 'Yeni Bağlantı',
      url: 'https://github.com/salihberatyercel',
      handle: ''
    });
    SBS.api.persistState(true);
    SBS.api.renderTabContent();
    SBS.api.updateLivePreview();
  }

  function updateContactLinkField(linkId, field, value) {
    const item = ((SBS.state.contact && SBS.state.contact.links) || []).find(lk => lk && lk.id === linkId);
    if (!item) return;
    item[field] = String(value || '');
    SBS.api.persistState(true, { deferLocalWrite: true });
    SBS.api.scheduleLivePreview();
  }

  function deleteContactLinkById(linkId) {
    if (!SBS.state.contact || !Array.isArray(SBS.state.contact.links)) return;
    SBS.state.contact.links = SBS.state.contact.links.filter(lk => lk && lk.id !== linkId);
    SBS.api.persistState(true);
    SBS.api.renderTabContent();
    SBS.api.updateLivePreview();
  }

  function renderProfileTab() {
    const st = SBS.state;
    const site = st.site || {};
    const prof = st.profile || {};
    const photo = st.portraitPhoto || {};
    const principles = Array.isArray(st.principles) ? st.principles : [];
    const managedSites = st.managedSites || { enabled: true, heading: 'Yönettiğim Web Siteleri', items: [] };
    const contact = st.contact || { enabled: true, heading: '', email: '', links: [] };

    const hasCustomPhoto = Boolean(photo.src);
    const thumbSrc = hasCustomPhoto
      ? photo.src
      : ('data:image/svg+xml;charset=utf-8,' + encodeURIComponent(SBS.generator.buildPortraitPlaceholderSvg(st)));

    const manifestoText = (prof.manifestoParagraphs || []).join('\n\n');
    const party = st.partyMembership || {};
    const hasCustomPartyLogo = Boolean(party.logoSrc);
    const partyLogoPreviewSrc = hasCustomPartyLogo
      ? party.logoSrc
      : ((SBS.assets && typeof SBS.assets.getBrandAssetDataUri === 'function')
          ? SBS.assets.getBrandAssetDataUri('yeniPartiLogoPng')
          : 'assets/yeni-parti-logo.png');

    return `
      <div class="section-title">
        <span>Kimlik, Manifesto ve Tekil Portre</span>
        <span class="history-badge latest">index.html</span>
      </div>

      <div class="card-box">
        <div class="card-box-header">
          <span>Tekil Portre Fotoğrafı (Tam 1 Slot)</span>
          <span class="history-badge">${hasCustomPhoto ? 'Özel Fotoğraf Yüklü' : 'SVG Yer Tutucu'}</span>
        </div>
        <div class="portrait-editor-box">
          <div class="portrait-editor-thumb">
            <img src="${escapeHtml(thumbSrc)}" alt="${escapeHtml(photo.alt || 'Portre önizleme')}">
          </div>
          <div>
            <p class="hint-box" style="margin:0 0 8px;">
              Ana sayfada tam <strong>1 adet</strong> portre fotoğrafı gösterilir. Yüklenen fotoğraf <code>son-hal/</code> dışa aktarımında içerik-hash'li <code>assets/salih-berat-yercel-&lt;hash8&gt;.&lt;ext&gt;</code> dosyasına çıkarılır (<code>CLS = 0</code>).
            </p>
            <div class="portrait-editor-actions">
              <label class="btn-sm btn-edit" style="cursor:pointer;">
                Portre Fotoğrafı Yükle
                <input type="file" id="portraitFileInput" accept="image/png,image/jpeg,image/webp,image/gif" style="display:none;" onchange="handlePortraitFileUpload(event)">
              </label>
              ${hasCustomPhoto ? '<button type="button" class="btn-sm btn-danger" id="removePortraitBtn" onclick="removePortraitPhoto()">Fotoğrafı Kaldır</button>' : ''}
            </div>
          </div>
        </div>
        <div class="form-group">
          <label class="form-label" for="portraitAltInput">Portre Alt Metni (Erişilebilirlik &amp; SEO)</label>
          <input type="text" id="portraitAltInput" class="form-input" value="${escapeHtml(photo.alt || '')}" oninput="updateState('portraitPhoto.alt', this.value, {deferLocalWrite:true})">
        </div>
        <div class="form-group" style="margin-bottom:0;">
          <label class="form-label" for="portraitCaptionInput">Portre Altyazısı (İsteğe Bağlı)</label>
          <input type="text" id="portraitCaptionInput" class="form-input" value="${escapeHtml(photo.caption || '')}" oninput="updateState('portraitPhoto.caption', this.value, {deferLocalWrite:true})">
        </div>
      </div>

      <div class="card-box">
        <div class="card-box-header">
          <span>Kişisel Kimlik ve Düşünsel Çerçeve</span>
        </div>
        <div class="form-group">
          <label class="form-label" for="profileFullNameInput">Ad Soyad</label>
          <input type="text" id="profileFullNameInput" class="form-input" value="${escapeHtml(prof.fullName || '')}" oninput="updateState('profile.fullName', this.value, {deferLocalWrite:true})">
        </div>
        <div class="form-group">
          <label class="form-label" for="profileRoleTitleInput">Unvan / Düşünsel Eksen Etiketi</label>
          <input type="text" id="profileRoleTitleInput" class="form-input" value="${escapeHtml(prof.roleTitle || '')}" oninput="updateState('profile.roleTitle', this.value, {deferLocalWrite:true})">
        </div>
        <div class="form-group">
          <label class="form-label" for="profileIntroLeadInput">Giriş Spot Metni</label>
          <textarea id="profileIntroLeadInput" class="form-textarea" rows="3" oninput="updateState('profile.introLead', this.value, {deferLocalWrite:true})">${escapeHtml(prof.introLead || '')}</textarea>
        </div>
        <div class="form-group" style="margin-bottom:0;">
          <label class="form-label" for="profileManifestoInput">Manifesto / Tanıtım Paragrafları (Paragrafları boş satırla ayırın; **kalın** destekler)</label>
          <textarea id="profileManifestoInput" class="form-textarea" rows="6" oninput="updateProfileParagraphsField('manifestoParagraphs', this.value)">${escapeHtml(manifestoText)}</textarea>
        </div>
      </div>

      <div class="card-box">
        <div class="card-box-header">
          <span>YENİ Parti Üyelik Bölümü</span>
          <label style="display:inline-flex; align-items:center; gap:6px; font-size:12px; cursor:pointer;">
            <input type="checkbox" id="partyEnabledCheckbox" ${party.enabled !== false ? 'checked' : ''} onchange="updateState('partyMembership.enabled', this.checked)">
            <span>Ana sayfada göster</span>
          </label>
        </div>
        <div class="portrait-editor-box">
          <div class="portrait-editor-thumb" style="background:#FFFFFF; display:flex; align-items:center; justify-content:center; padding:6px;">
            <img src="${escapeHtml(partyLogoPreviewSrc)}" alt="${escapeHtml(party.logoAlt || 'YENİ Parti logosu')}" style="width:100%; height:100%; object-fit:contain;">
          </div>
          <div>
            <p class="hint-box" style="margin:0 0 8px;">
              ${hasCustomPartyLogo
                ? 'Özel logo yüklü. Statik çıktıda içerik-hash\'li <code>assets/yeni-parti-logo-&lt;hash8&gt;.&lt;ext&gt;</code> olarak paketlenir.'
                : 'Varsayılan resmî <code>assets/yeni-parti-logo.png</code> (<code>yeni-parti.org.tr/logo-ana.png</code>) etkin.'}
            </p>
            <div class="portrait-editor-actions">
              <label class="btn-sm btn-edit" style="cursor:pointer;">
                YENİ Parti Logosu Yükle
                <input type="file" id="partyLogoFileInput" accept="image/png,image/jpeg,image/webp,image/svg+xml,.svg" style="display:none;" onchange="handlePartyLogoFileUpload(event)">
              </label>
              ${hasCustomPartyLogo ? '<button type="button" class="btn-sm btn-secondary" id="resetPartyLogoBtn" onclick="resetPartyLogoToDefault()">Varsayılana Döndür</button>' : ''}
            </div>
          </div>
        </div>
        <div class="form-group">
          <label class="form-label" for="partyHeadingInput">Bölüm Başlığı</label>
          <input type="text" id="partyHeadingInput" class="form-input" value="${escapeHtml(party.heading || "YENİ Parti'ye üyeyim. Sende üye ol!")}" oninput="updateState('partyMembership.heading', this.value, {deferLocalWrite:true})">
        </div>
        <div class="form-group">
          <label class="form-label" for="partyDescriptionInput">Kısa Destekleyici Açıklama (İsteğe Bağlı)</label>
          <textarea id="partyDescriptionInput" class="form-textarea" rows="2" placeholder="Boş bırakılabilir veya kısa bir açıklama yazılabilir..." oninput="updateState('partyMembership.description', this.value, {deferLocalWrite:true})">${escapeHtml(party.description || '')}</textarea>
        </div>
        <div class="form-row">
          <div class="form-group">
            <label class="form-label" for="partyCtaLabelInput">Düğme Metni</label>
            <input type="text" id="partyCtaLabelInput" class="form-input" value="${escapeHtml(party.ctaLabel || 'Üye Ol')}" oninput="updateState('partyMembership.ctaLabel', this.value, {deferLocalWrite:true})">
          </div>
          <div class="form-group">
            <label class="form-label" for="partyLogoAltInput">Logo Alt Metni</label>
            <input type="text" id="partyLogoAltInput" class="form-input" value="${escapeHtml(party.logoAlt || 'YENİ Parti logosu')}" oninput="updateState('partyMembership.logoAlt', this.value, {deferLocalWrite:true})">
          </div>
        </div>
        <div class="form-group" style="margin-bottom:0;">
          <label class="form-label" for="partyCtaUrlInput">Resmî Üyelik Bağlantısı (HTTPS)</label>
          <input type="url" id="partyCtaUrlInput" class="form-input studio-mono" value="${escapeHtml(party.ctaUrl || 'https://uyelik.yeni-parti.org.tr')}" placeholder="https://uyelik.yeni-parti.org.tr" oninput="updateState('partyMembership.ctaUrl', this.value, {deferLocalWrite:true})">
        </div>
      </div>

      <div class="card-box">
        <div class="card-box-header">
          <span>Temel İlkeler (${principles.length})</span>
          <button type="button" class="btn-sm btn-edit" onclick="addPrincipleItem()">+ İlke Ekle</button>
        </div>
        <div class="form-group">
          <label class="form-label" for="principlesHeadingInput">Bölüm Başlığı</label>
          <input type="text" id="principlesHeadingInput" class="form-input" value="${escapeHtml(prof.principlesHeading || '')}" oninput="updateState('profile.principlesHeading', this.value, {deferLocalWrite:true})">
        </div>
        ${principles.map((item, idx) => `
          <div class="dossier-item-card" data-prin-id="${escapeHtml(item.id)}" style="padding:12px; margin-bottom:10px;">
            <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:8px;">
              <strong>İlke 0${idx + 1}</strong>
              <button type="button" class="btn-sm btn-danger" onclick="deletePrincipleById(this.closest('[data-prin-id]').getAttribute('data-prin-id'))">Sil</button>
            </div>
            <div class="form-group">
              <input type="text" class="form-input" value="${escapeHtml(item.title || '')}" placeholder="İlke başlığı" oninput="updatePrincipleField(this.closest('[data-prin-id]').getAttribute('data-prin-id'), 'title', this.value)">
            </div>
            <div class="form-group" style="margin-bottom:0;">
              <textarea class="form-textarea" rows="2" placeholder="Kısa açıklama" oninput="updatePrincipleField(this.closest('[data-prin-id]').getAttribute('data-prin-id'), 'description', this.value)">${escapeHtml(item.description || '')}</textarea>
            </div>
          </div>
        `).join('')}
      </div>

      <div class="card-box">
        <div class="card-box-header">
          <span>Yönettiğim Web Siteleri (${(managedSites.items || []).length})</span>
          <label style="display:inline-flex; align-items:center; gap:6px; font-size:12px; cursor:pointer;">
            <input type="checkbox" id="managedSitesEnabledCheckbox" ${managedSites.enabled !== false ? 'checked' : ''} onchange="updateState('managedSites.enabled', this.checked)">
            <span>Ana sayfada göster</span>
          </label>
        </div>
        <div class="form-group">
          <label class="form-label" for="managedSitesHeadingInput">Bölüm Başlığı</label>
          <input type="text" id="managedSitesHeadingInput" class="form-input" value="${escapeHtml(managedSites.heading || 'Yönettiğim Web Siteleri')}" oninput="updateState('managedSites.heading', this.value, {deferLocalWrite:true})">
        </div>
        <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:8px;">
          <span class="form-label" style="margin:0;">Site Kartları</span>
          <button type="button" class="btn-sm btn-edit" id="addManagedSiteBtn" onclick="addManagedSite()">+ Site Ekle</button>
        </div>
        ${(managedSites.items || []).map((ms, idx) => `
          <div class="dossier-item-card" data-msite-id="${escapeHtml(ms.id)}" style="padding:12px; margin-bottom:10px;">
            <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:8px;">
              <strong>Site 0${idx + 1}</strong>
              <button type="button" class="btn-sm btn-danger" onclick="deleteManagedSiteById(this.closest('[data-msite-id]').getAttribute('data-msite-id'))">Sil</button>
            </div>
            <div class="form-row">
              <div class="form-group">
                <input type="text" class="form-input" value="${escapeHtml(ms.title || '')}" placeholder="Başlık / Alan adı" oninput="updateManagedSiteField(this.closest('[data-msite-id]').getAttribute('data-msite-id'), 'title', this.value)">
              </div>
              <div class="form-group">
                <input type="text" class="form-input" value="${escapeHtml(ms.role || '')}" placeholder="Rol (ör. Kurucu & Yönetici)" oninput="updateManagedSiteField(this.closest('[data-msite-id]').getAttribute('data-msite-id'), 'role', this.value)">
              </div>
            </div>
            <div class="form-group">
              <input type="url" class="form-input studio-mono" value="${escapeHtml(ms.url || '')}" placeholder="https://..." oninput="updateManagedSiteField(this.closest('[data-msite-id]').getAttribute('data-msite-id'), 'url', this.value)">
            </div>
            <div class="form-group" style="margin-bottom:0;">
              <textarea class="form-textarea" rows="2" placeholder="Kısa açıklama" oninput="updateManagedSiteField(this.closest('[data-msite-id]').getAttribute('data-msite-id'), 'description', this.value)">${escapeHtml(ms.description || '')}</textarea>
            </div>
          </div>
        `).join('')}
      </div>

      <div class="card-box">
        <div class="card-box-header">
          <span>İletişim ve Kamusal Bağlantılar</span>
          <label style="display:inline-flex; align-items:center; gap:6px; font-size:12px; cursor:pointer;">
            <input type="checkbox" ${contact.enabled !== false ? 'checked' : ''} onchange="updateState('contact.enabled', this.checked)">
            <span>Ana sayfada göster</span>
          </label>
        </div>
        <div class="form-group">
          <label class="form-label" for="contactEmailInput">E-posta Adresi (İsteğe Bağlı)</label>
          <input type="email" id="contactEmailInput" class="form-input" value="${escapeHtml(contact.email || '')}" placeholder="iletisim@salihberatyercel.info.tr" oninput="updateState('contact.email', this.value, {deferLocalWrite:true})">
        </div>
        <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:8px;">
          <span class="form-label" style="margin:0;">Kamusal Profil Bağlantıları</span>
          <button type="button" class="btn-sm btn-edit" onclick="addContactLink()">+ Bağlantı Ekle</button>
        </div>
        ${(contact.links || []).map(lk => `
          <div class="dossier-item-card" data-link-id="${escapeHtml(lk.id)}" style="padding:10px; margin-bottom:8px;">
            <div style="display:grid; grid-template-columns:1fr 1fr auto; gap:8px; margin-bottom:6px;">
              <input type="text" class="form-input" value="${escapeHtml(lk.label || '')}" placeholder="Etiket (ör. GitHub)" oninput="updateContactLinkField(this.closest('[data-link-id]').getAttribute('data-link-id'), 'label', this.value)">
              <input type="text" class="form-input" value="${escapeHtml(lk.handle || '')}" placeholder="Kullanıcı adı (isteğe bağlı)" oninput="updateContactLinkField(this.closest('[data-link-id]').getAttribute('data-link-id'), 'handle', this.value)">
              <button type="button" class="btn-sm btn-danger" onclick="deleteContactLinkById(this.closest('[data-link-id]').getAttribute('data-link-id'))">Sil</button>
            </div>
            <input type="url" class="form-input studio-mono" value="${escapeHtml(lk.url || '')}" placeholder="https://..." oninput="updateContactLinkField(this.closest('[data-link-id]').getAttribute('data-link-id'), 'url', this.value)">
          </div>
        `).join('')}
      </div>

      <div class="card-box">
        <div class="card-box-header">
          <span>Site ve SEO Üstverisi</span>
        </div>
        <div class="form-group">
          <label class="form-label" for="siteDomainInput">Alan Adı</label>
          <input type="text" id="siteDomainInput" class="form-input studio-mono" value="${escapeHtml(site.domain || '')}" oninput="updateState('site.domain', this.value, {deferLocalWrite:true})">
        </div>
        <div class="form-group">
          <label class="form-label" for="siteTitleInput">Site Başlığı</label>
          <input type="text" id="siteTitleInput" class="form-input" value="${escapeHtml(site.title || '')}" oninput="updateState('site.title', this.value, {deferLocalWrite:true})">
        </div>
        <div class="form-group">
          <label class="form-label" for="siteTaglineInput">Alt Başlık (Tagline)</label>
          <input type="text" id="siteTaglineInput" class="form-input" value="${escapeHtml(site.tagline || '')}" oninput="updateState('site.tagline', this.value, {deferLocalWrite:true})">
        </div>
        <div class="form-group">
          <label class="form-label" for="siteRepoUrlInput">Açık Kaynak Depo URL (HTTPS)</label>
          <input type="url" id="siteRepoUrlInput" class="form-input studio-mono" value="${escapeHtml(site.publicRepoUrl || '')}" oninput="updateState('site.publicRepoUrl', this.value, {deferLocalWrite:true})">
        </div>
        <div class="form-group" style="margin-bottom:0;">
          <label class="form-label" for="siteFooterNoteInput">Alt Bilgi Notu</label>
          <input type="text" id="siteFooterNoteInput" class="form-input" value="${escapeHtml(site.footerNote || '')}" oninput="updateState('site.footerNote', this.value, {deferLocalWrite:true})">
        </div>
      </div>
    `;
  }

  SBS.tabs['tab-profile'] = renderProfileTab;

  SBS.exportGlobals({
    updateProfileParagraphsField,
    handlePartyLogoFileUpload,
    resetPartyLogoToDefault,
    handlePortraitFileUpload,
    removePortraitPhoto,
    addPrincipleItem,
    updatePrincipleField,
    deletePrincipleById,
    addManagedSite,
    updateManagedSiteField,
    deleteManagedSiteById,
    addContactLink,
    updateContactLinkField,
    deleteContactLinkById
  });
});
