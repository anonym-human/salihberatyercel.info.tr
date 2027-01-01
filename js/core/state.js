/**
 * @fileoverview Editör durum nesnesinin (`SBS.state`) prototip kirlenmesi korumalı
 * yüklenmesi, normalizasyonu (`normalizeLoadedState`), gizli anahtarsız klonlanması
 * (`cloneStateWithoutSecrets`) ve güvenli güncellenmesini (`updateState`) yönetir.
 */
window.SalihBeratStudio.registerModule('core/state', function (SBS) {
  'use strict';

  const {
    sanitizeStaticMediaSrc,
    sanitizeExternalUrl,
    sanitizePublicRepoUrl,
    sanitizeEmailAddress,
    slugifyTurkish,
    ensureUniqueSlug,
    normalizeSingleWordCategory,
    isValidPreviewPage,
    isValidPreviewAnchor,
    isValidIsoDateString,
    getIsoDateString
  } = SBS.utils;

  const MAX_JSON_DEPTH = 32;
  const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
  const VALID_PALETTES = new Set(['republic-navy', 'freedom-blue', 'sage-ink', 'slate-ink']);
  const VALID_FONT_SCALES = new Set(['normal', 'comfortable', 'large']);
  const VALID_PORTRAIT_STYLES = new Set(['editorial-frame', 'soft-rounded', 'minimal-border']);
  const VALID_TABS = new Set(['tab-profile', 'tab-notes', 'tab-appearance', 'tab-archive', 'tab-publish', 'tab-secrets']);

  function sanitizeJsonTree(value, depth = 0) {
    if (depth > MAX_JSON_DEPTH) return null;
    if (value === null || value === undefined) return value;
    if (typeof value !== 'object') return value;
    if (Array.isArray(value)) {
      return value.map(item => sanitizeJsonTree(item, depth + 1));
    }
    const clean = {};
    Object.keys(value).forEach(key => {
      if (FORBIDDEN_KEYS.has(key)) return;
      clean[key] = sanitizeJsonTree(value[key], depth + 1);
    });
    return clean;
  }

  function deepMerge(target, source) {
    if (!source || typeof source !== 'object' || Array.isArray(source)) return target;
    const out = (target && typeof target === 'object' && !Array.isArray(target)) ? target : {};
    Object.keys(source).forEach(key => {
      if (FORBIDDEN_KEYS.has(key)) return;
      const sVal = source[key];
      const tVal = out[key];
      if (sVal && typeof sVal === 'object' && !Array.isArray(sVal)) {
        out[key] = deepMerge(
          (tVal && typeof tVal === 'object' && !Array.isArray(tVal)) ? tVal : {},
          sVal
        );
      } else if (Array.isArray(sVal)) {
        out[key] = sanitizeJsonTree(sVal);
      } else if (sVal !== undefined) {
        out[key] = sVal;
      }
    });
    return out;
  }

  function extractRawStateFromSaveObject(parsed) {
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    const clean = sanitizeJsonTree(parsed);
    if (!clean || typeof clean !== 'object') return null;
    if (clean.state && typeof clean.state === 'object' && !Array.isArray(clean.state)) {
      return clean.state;
    }
    if (clean.profile || clean.notes || clean.site || clean.__editorMeta) {
      return clean;
    }
    return null;
  }

  function normalizeSingleNote(raw, idx, usedSlugs) {
    const n = (raw && typeof raw === 'object') ? raw : {};
    const title = String(n.title || '').trim() || ('Başlıksız Not ' + (idx + 1));
    const slug = ensureUniqueSlug(n.slug || title, usedSlugs, 'not-' + (idx + 1));
    const pubDate = isValidIsoDateString(n.publishedDate) ? String(n.publishedDate).trim() : getIsoDateString();
    const updDate = isValidIsoDateString(n.updatedDate) ? String(n.updatedDate).trim() : pubDate;

    const sources = (Array.isArray(n.sources) ? n.sources : [])
      .filter(s => s && typeof s === 'object')
      .map((s, sIdx) => ({
        id: String(s.id || ('src-' + (sIdx + 1))).trim(),
        label: String(s.label || '').trim(),
        url: sanitizeExternalUrl(s.url || '', '')
      }))
      .filter(s => s.label || s.url);

    const usedImgKeys = new Set();
    const inlineImages = (Array.isArray(n.inlineImages) ? n.inlineImages : [])
      .filter(img => img && typeof img === 'object')
      .map((img, iIdx) => {
        const safeSrc = sanitizeStaticMediaSrc(img.src || '', 'image');
        if (!safeSrc) return null;
        const baseName = slugifyTurkish(img.name || ('gorsel-' + (iIdx + 1)), 'gorsel-' + (iIdx + 1));
        const uniqueName = ensureUniqueSlug(baseName, usedImgKeys, 'gorsel-' + (iIdx + 1));
        return {
          id: String(img.id || ('img-' + Date.now() + '-' + iIdx)).trim(),
          name: uniqueName,
          src: safeSrc,
          alt: String(img.alt || '').trim() || title,
          caption: String(img.caption || '').trim(),
          width: Math.max(64, Math.min(2400, Number(img.width) || 960)),
          height: Math.max(64, Math.min(2400, Number(img.height) || 540))
        };
      })
      .filter(Boolean);

    return {
      id: String(n.id || ('note-' + slug + '-' + (idx + 1))).trim(),
      slug,
      title,
      category: normalizeSingleWordCategory(n.category, 'Genel'),
      publishedDate: pubDate,
      updatedDate: updDate,
      summary: String(n.summary || '').trim(),
      body: String(n.body || '').trim(),
      featured: n.featured !== false,
      suspended: n.suspended === true,
      sources,
      inlineImages
    };
  }

  const LEGACY_FOOTER_NOTE_V1_0 = 'Özgür akıl, hukuk devleti ve fırsat eşitliği ekseninde bağımsız politika notları.';
  const DEFAULT_FOOTER_NOTE_V1_1 = 'Özgür akıl, hukuk devleti ve fırsat eşitliği ekseninde bağımsız politika ve düşünce notları.';
  const DEFAULT_PARTY_HEADING = "YENİ Parti'ye üyeyim. Sende üye ol!";
  const DEFAULT_PARTY_CTA_URL = 'https://uyelik.yeni-parti.org.tr';

  function normalizeLoadedState(stateObj) {
    const def = JSON.parse(JSON.stringify(SBS.assets.DEFAULT_STATE));
    const st = deepMerge(def, sanitizeJsonTree(stateObj || {}));

    // Site
    st.site.domain = String(st.site.domain || 'salihberatyercel.info.tr')
      .trim()
      .toLowerCase()
      .replace(/^https?:\/\//, '')
      .replace(/\/.*$/, '') || 'salihberatyercel.info.tr';
    st.site.title = String(st.site.title || 'Salih Berat YERCEL').trim();
    st.site.tagline = String(st.site.tagline || '').trim();
    st.site.navHomeLabel = String(st.site.navHomeLabel || 'Ana Sayfa').trim();
    st.site.navNotesLabel = String(st.site.navNotesLabel || 'Notlar').trim();
    const rawFooterNote = String(st.site.footerNote || '').trim();
    st.site.footerNote = rawFooterNote === LEGACY_FOOTER_NOTE_V1_0
      ? DEFAULT_FOOTER_NOTE_V1_1
      : rawFooterNote;
    st.site.publicRepoUrl = sanitizePublicRepoUrl(st.site.publicRepoUrl || '', '');
    st.site.showSourceCodeLink = st.site.showSourceCodeLink !== false;

    // Profile (legacy bioHeading / bioParagraphs from V1.0.0 are non-destructively ignored)
    st.profile.fullName = String(st.profile.fullName || 'Salih Berat YERCEL').trim();
    st.profile.roleTitle = String(st.profile.roleTitle || '').trim();
    st.profile.introLead = String(st.profile.introLead || '').trim();
    st.profile.manifestoParagraphs = (Array.isArray(st.profile.manifestoParagraphs) ? st.profile.manifestoParagraphs : [])
      .map(p => String(p || '').trim())
      .filter(Boolean);
    delete st.profile.bioHeading;
    delete st.profile.bioParagraphs;
    st.profile.principlesHeading = String(st.profile.principlesHeading || 'Temel İlkeler').trim();
    st.profile.featuredNotesHeading = String(st.profile.featuredNotesHeading || 'Seçili ve Güncel Notlar').trim();
    st.profile.featuredNotesCount = Math.max(1, Math.min(12, Number(st.profile.featuredNotesCount) || 4));

    // Party Membership Block (replaces legacy bio panel in V1.1.0)
    const rawParty = (st.partyMembership && typeof st.partyMembership === 'object') ? st.partyMembership : {};
    const safePartyLogoSrc = sanitizeStaticMediaSrc(rawParty.logoSrc || '', 'image', { allowSvg: true });
    st.partyMembership = {
      enabled: rawParty.enabled !== false,
      heading: String(rawParty.heading !== undefined ? rawParty.heading : DEFAULT_PARTY_HEADING).trim() || DEFAULT_PARTY_HEADING,
      description: String(rawParty.description || '').trim(),
      ctaLabel: String(rawParty.ctaLabel !== undefined ? rawParty.ctaLabel : 'Üye Ol').trim() || 'Üye Ol',
      ctaUrl: sanitizeExternalUrl(rawParty.ctaUrl || DEFAULT_PARTY_CTA_URL, DEFAULT_PARTY_CTA_URL),
      logoSrc: safePartyLogoSrc,
      logoAlt: String(rawParty.logoAlt !== undefined ? rawParty.logoAlt : 'YENİ Parti logosu').trim() || 'YENİ Parti logosu',
      logoWidth: Math.max(48, Math.min(1600, Number(rawParty.logoWidth) || 420)),
      logoHeight: Math.max(24, Math.min(1600, Number(rawParty.logoHeight) || 245))
    };

    // Single Portrait Photo Slot (exactly 1)
    const rawPhoto = (st.portraitPhoto && typeof st.portraitPhoto === 'object') ? st.portraitPhoto : {};
    st.portraitPhoto = {
      src: sanitizeStaticMediaSrc(rawPhoto.src || '', 'image'),
      alt: String(rawPhoto.alt || 'Salih Berat YERCEL portre fotoğrafı').trim(),
      caption: String(rawPhoto.caption || '').trim(),
      width: Math.max(120, Math.min(1600, Number(rawPhoto.width) || 480)),
      height: Math.max(120, Math.min(2000, Number(rawPhoto.height) || 600))
    };

    // Principles
    st.principles = (Array.isArray(st.principles) ? st.principles : [])
      .filter(p => p && typeof p === 'object')
      .map((p, idx) => ({
        id: String(p.id || ('prin-' + (idx + 1))).trim(),
        title: String(p.title || '').trim() || ('İlke ' + (idx + 1)),
        description: String(p.description || '').trim()
      }));

    // Notes
    const usedSlugs = new Set(['index', 'notlar', '404']);
    st.notes = (Array.isArray(st.notes) ? st.notes : []).map((n, idx) => normalizeSingleNote(n, idx, usedSlugs));

    // Contact
    const rawContact = (st.contact && typeof st.contact === 'object') ? st.contact : {};
    st.contact = {
      enabled: rawContact.enabled !== false,
      heading: String(rawContact.heading || 'İletişim ve Bağlantılar').trim(),
      email: sanitizeEmailAddress(rawContact.email || '', ''),
      links: (Array.isArray(rawContact.links) ? rawContact.links : [])
        .filter(lk => lk && typeof lk === 'object')
        .map((lk, idx) => ({
          id: String(lk.id || ('link-' + (idx + 1))).trim(),
          label: String(lk.label || '').trim(),
          url: sanitizeExternalUrl(lk.url || '', ''),
          handle: String(lk.handle || '').trim()
        }))
        .filter(lk => lk.label || lk.url)
    };

    // Managed Websites (V1.2.0)
    const rawManaged = (st.managedSites && typeof st.managedSites === 'object') ? st.managedSites : {};
    st.managedSites = {
      enabled: rawManaged.enabled !== false,
      heading: String(rawManaged.heading !== undefined ? rawManaged.heading : 'Yönettiğim Web Siteleri').trim() || 'Yönettiğim Web Siteleri',
      items: (Array.isArray(rawManaged.items) ? rawManaged.items : [])
        .filter(it => it && typeof it === 'object')
        .map((it, idx) => ({
          id: String(it.id || ('msite-' + (idx + 1))).trim(),
          title: String(it.title || '').trim(),
          url: sanitizeExternalUrl(it.url || '', ''),
          role: String(it.role || '').trim(),
          description: String(it.description || '').trim()
        }))
        .filter(it => it.title || it.url)
    };

    // Appearance
    const rawApp = (st.appearance && typeof st.appearance === 'object') ? st.appearance : {};
    st.appearance = {
      accentPalette: VALID_PALETTES.has(rawApp.accentPalette) ? rawApp.accentPalette : 'republic-navy',
      fontScale: VALID_FONT_SCALES.has(rawApp.fontScale) ? rawApp.fontScale : 'normal',
      portraitStyle: VALID_PORTRAIT_STYLES.has(rawApp.portraitStyle) ? rawApp.portraitStyle : 'editorial-frame'
    };

    // DeployConfig — token is NEVER stored in state
    const rawDeploy = (st.deployConfig && typeof st.deployConfig === 'object') ? st.deployConfig : {};
    st.deployConfig = {
      url: sanitizeExternalUrl(rawDeploy.url || '', 'http://127.0.0.1:8765/deploy'),
      token: ''
    };

    // EditorMeta
    const rawMeta = (st.__editorMeta && typeof st.__editorMeta === 'object') ? st.__editorMeta : {};
    st.__editorMeta = {
      version: SBS.config.EDITOR_VERSION,
      revision: Math.max(1, Number(rawMeta.revision) || 1),
      savedAt: Math.max(0, Number(rawMeta.savedAt) || 0),
      activeTab: VALID_TABS.has(rawMeta.activeTab) ? rawMeta.activeTab : 'tab-profile',
      currentPreviewPage: isValidPreviewPage(rawMeta.currentPreviewPage) ? rawMeta.currentPreviewPage : 'ana-sayfa',
      currentPreviewAnchor: isValidPreviewAnchor(rawMeta.currentPreviewAnchor) ? rawMeta.currentPreviewAnchor : '',
      viewport: (rawMeta.viewport === 'tablet' || rawMeta.viewport === 'mobile') ? rawMeta.viewport : 'desktop'
    };

    return st;
  }

  function cloneStateWithoutSecrets(stateObj) {
    const copy = sanitizeJsonTree(JSON.parse(JSON.stringify(stateObj || SBS.state || {})));
    if (copy && typeof copy === 'object') {
      if (!copy.deployConfig || typeof copy.deployConfig !== 'object') {
        copy.deployConfig = { url: 'http://127.0.0.1:8765/deploy', token: '' };
      } else {
        copy.deployConfig.token = '';
      }
    }
    return copy;
  }

  function loadInitialState() {
    try {
      const saved = localStorage.getItem(SBS.config.STORAGE_KEY);
      if (saved) {
        const parsed = JSON.parse(saved);
        const raw = extractRawStateFromSaveObject(parsed);
        if (raw) {
          const st = normalizeLoadedState(raw);
          SBS.ui.activeTab = st.__editorMeta.activeTab;
          SBS.ui.currentPreviewPage = st.__editorMeta.currentPreviewPage;
          SBS.ui.currentPreviewAnchor = st.__editorMeta.currentPreviewAnchor;
          SBS.ui.currentViewport = st.__editorMeta.viewport;
          return st;
        }
      }
    } catch (e) {}
    return normalizeLoadedState(SBS.assets.DEFAULT_STATE);
  }

  function updateEditorMeta(isContentEdit = true) {
    if (!SBS.state) return;
    const prev = SBS.state.__editorMeta || {};
    SBS.state.__editorMeta = {
      version: SBS.config.EDITOR_VERSION,
      revision: isContentEdit ? ((Number(prev.revision) || 0) + 1) : (Number(prev.revision) || 1),
      savedAt: isContentEdit ? Date.now() : (Number(prev.savedAt) || 0),
      activeTab: SBS.ui.activeTab || 'tab-profile',
      currentPreviewPage: SBS.ui.currentPreviewPage || 'ana-sayfa',
      currentPreviewAnchor: SBS.ui.currentPreviewAnchor || '',
      viewport: SBS.ui.currentViewport || 'desktop'
    };
  }

  function updateState(path, val, options) {
    const cleanPath = String(path || '').trim();
    if (!cleanPath || cleanPath === 'deployConfig.token') return;
    const parts = cleanPath.split('.');
    if (parts.some(seg => FORBIDDEN_KEYS.has(seg))) return;

    let cursor = SBS.state;
    for (let i = 0; i < parts.length - 1; i += 1) {
      const key = parts[i];
      if (!cursor[key] || typeof cursor[key] !== 'object') {
        cursor[key] = {};
      }
      cursor = cursor[key];
    }
    cursor[parts[parts.length - 1]] = val;

    if (typeof SBS.api.persistState === 'function') {
      SBS.api.persistState(true, options);
    }
    if (typeof SBS.api.scheduleLivePreview === 'function') {
      SBS.api.scheduleLivePreview();
    }
  }

  SBS.state = loadInitialState();

  SBS.exportGlobals({
    sanitizeJsonTree,
    deepMerge,
    extractRawStateFromSaveObject,
    normalizeSingleNote,
    normalizeLoadedState,
    cloneStateWithoutSecrets,
    loadInitialState,
    updateEditorMeta,
    updateState
  });
});
