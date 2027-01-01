/**
 * @fileoverview Üretilen %100 Zero-JS statik sitenin aydınlık "Açık-Matbaa" (Editorial Paper)
 * tasarım sistemini (`buildSiteCss`), `<head>` / `<header>` / `<footer>` kabuklarını,
 * taşmasız `1200x630` `assets/og-card.svg` kartını ve portre yer tutucu SVG'sini üretir.
 *
 * Kesin kurallar:
 * - Yalnızca tek aydınlık tema (`<meta name="color-scheme" content="light">`).
 * - Dark Reader engelleyici `only light` veya `forced-color-adjust: none` YASAK.
 * - Harici CDN / Google Fonts YASAK; sistem editoryal serif + sans font yığını kullanılır.
 * - Tüm etkileşimler (mobil menü `<details>`, `notlar.html` kategori süzgeci + CSS sayacı)
 *   %100 saf HTML5 + CSS3 (`:has()`) ile çalışır.
 */
window.SalihBeratStudio.registerModule('generator/live-site-shell', function (SBS) {
  'use strict';

  const { escapeHtml, sanitizePublicRepoUrl } = SBS.utils;

  const PALETTE_TOKENS = {
    'republic-navy': {
      accent: '#163B66',
      accentStrong: '#0F2A4A',
      accentSoft: '#EAF0F7',
      accentBorder: '#B9CCE2',
      rule: '#8F6A2E'
    },
    'freedom-blue': {
      accent: '#12498C',
      accentStrong: '#0B3366',
      accentSoft: '#E8F1FC',
      accentBorder: '#B4CFF0',
      rule: '#245896'
    },
    'sage-ink': {
      accent: '#1F5142',
      accentStrong: '#15392E',
      accentSoft: '#EAF3EF',
      accentBorder: '#B8D4C9',
      rule: '#6D5C34'
    },
    'slate-ink': {
      accent: '#2B3A4A',
      accentStrong: '#1A242F',
      accentSoft: '#EDF0F3',
      accentBorder: '#C3CCD5',
      rule: '#645A4A'
    }
  };

  function resolvePalette(appearance) {
    const key = (appearance && appearance.accentPalette) || 'republic-navy';
    return PALETTE_TOKENS[key] || PALETTE_TOKENS['republic-navy'];
  }

  function resolveFontScalePx(appearance) {
    const scale = (appearance && appearance.fontScale) || 'normal';
    if (scale === 'comfortable') return '18px';
    if (scale === 'large') return '19px';
    return '17px';
  }

  function computeStaticAssetHash8(text) {
    const str = String(text || '');
    let h = 0x811c9dc5;
    for (let i = 0; i < str.length; i += 1) {
      h ^= str.charCodeAt(i);
      h = Math.imul(h, 0x01000193);
    }
    return (h >>> 0).toString(16).padStart(8, '0');
  }

  /**
   * `notlar.html` sayfasındaki kategori radyo süzgeci için saf CSS3 `:has()` kurallarını üretir.
   * Her kategori seçildiğinde eşleşmeyen kartları gizler ve CSS sayacı (`counter-reset: sby-note-count`)
   * yalnızca görünür kalan kartları sayarak dinamik adet bilgisini sıfır JS ile gösterir.
   */
  function buildDynamicNoteFilterCss(state) {
    const model = SBS.generator.buildNoteFilterModel(state);
    if (!model || !Array.isArray(model.categories) || !model.categories.length) {
      return '';
    }
    const rules = [];
    model.categories.forEach(cat => {
      const id = cat.inputId;
      const key = cat.key;
      rules.push(
        `.notes-filter-stage:has(#${id}:checked) .filter-chip[for="${id}"] { background: var(--accent); color: #FFFFFF; border-color: var(--accent); }`,
        `.notes-filter-stage:has(#${id}:checked) .note-list-item:not([data-cat="${key}"]) { display: none; }`
      );
    });
    return rules.join('\n');
  }

  function buildSiteCss(state) {
    const st = state || SBS.state || {};
    const app = st.appearance || {};
    const pal = resolvePalette(app);
    const baseFontPx = resolveFontScalePx(app);
    const portraitStyle = app.portraitStyle || 'editorial-frame';
    const dynamicFilterCss = buildDynamicNoteFilterCss(st);

    const portraitRadius = portraitStyle === 'soft-rounded'
      ? '16px'
      : (portraitStyle === 'minimal-border' ? '4px' : '8px');

    return `/* salihberatyercel.info.tr — Açık-Matbaa (Editorial Paper) Zero-JS Stil Katmanı */
:root {
  --paper-bg: #FAF8F4;
  --surface-bg: #FFFFFF;
  --surface-muted: #F2EFE8;
  --ink-heading: #0F172A;
  --ink-body: #1E2530;
  --ink-muted: #4A5568;
  --border-subtle: #DED8CC;
  --border-strong: #C8C0B0;
  --accent: ${pal.accent};
  --accent-strong: ${pal.accentStrong};
  --accent-soft: ${pal.accentSoft};
  --accent-border: ${pal.accentBorder};
  --editorial-rule: ${pal.rule};
  --font-serif: Georgia, "Iowan Old Style", "Palatino Linotype", "Book Antiqua", Palatino, "Liberation Serif", serif;
  --font-sans: system-ui, -apple-system, "Segoe UI", Roboto, "Helvetica Neue", Arial, "Noto Sans", sans-serif;
  --font-mono: ui-monospace, SFMono-Regular, Menlo, Consolas, "Liberation Mono", monospace;
  --base-font-size: ${baseFontPx};
  --measure: 66ch;
  --container-max: 1040px;
  --portrait-radius: ${portraitRadius};
}

*, *::before, *::after {
  box-sizing: border-box;
}

html {
  font-size: 100%;
  scroll-behavior: smooth;
  background-color: var(--paper-bg);
}

body {
  margin: 0;
  min-height: 100vh;
  display: flex;
  flex-direction: column;
  background-color: var(--paper-bg);
  color: var(--ink-body);
  font-family: var(--font-sans);
  font-size: var(--base-font-size);
  line-height: 1.72;
  -webkit-font-smoothing: antialiased;
  overflow-x: clip;
}

img, svg {
  max-width: 100%;
  height: auto;
}

a {
  color: var(--accent);
  text-decoration-thickness: 1.5px;
  text-underline-offset: 3px;
}

a:hover {
  color: var(--accent-strong);
}

a:focus-visible,
button:focus-visible,
summary:focus-visible,
input:focus-visible + label {
  outline: 3px solid var(--accent);
  outline-offset: 2px;
}

.sr-only {
  position: absolute;
  width: 1px;
  height: 1px;
  padding: 0;
  margin: -1px;
  overflow: hidden;
  clip: rect(0, 0, 0, 0);
  white-space: nowrap;
  border: 0;
}

.skip-link {
  position: absolute;
  left: -9999px;
  top: 0;
  z-index: 200;
  padding: 10px 16px;
  background: var(--accent-strong);
  color: #FFFFFF;
  font-weight: 600;
  text-decoration: none;
}

.skip-link:focus {
  left: 12px;
  top: 12px;
  border-radius: 6px;
}

.container {
  width: min(100% - 32px, var(--container-max));
  margin-inline: auto;
}

/* Üst Gezinme Çubuğu */
.site-header {
  position: sticky;
  top: 0;
  z-index: 40;
  background: rgba(250, 248, 244, 0.96);
  border-bottom: 1px solid var(--border-subtle);
  backdrop-filter: blur(6px);
}

.header-inner {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  min-height: 68px;
  padding-block: 10px;
}

.brand-link {
  display: inline-flex;
  align-items: center;
  text-decoration: none;
  color: var(--ink-heading);
  min-width: 0;
}

.brand-text-wrap {
  display: flex;
  flex-direction: column;
  min-width: 0;
}

.brand-name {
  font-family: var(--font-serif);
  font-size: 1.08rem;
  font-weight: 700;
  letter-spacing: -0.01em;
  line-height: 1.2;
  color: var(--ink-heading);
}

.brand-domain {
  font-size: 0.78rem;
  color: var(--ink-muted);
  line-height: 1.2;
}

.desktop-nav {
  display: flex;
  align-items: center;
  gap: 8px;
}

.nav-link {
  display: inline-flex;
  align-items: center;
  padding: 7px 14px;
  border-radius: 6px;
  font-size: 0.94rem;
  font-weight: 600;
  color: var(--ink-body);
  text-decoration: none;
  border: 1px solid transparent;
  transition: background-color 0.16s ease, color 0.16s ease, border-color 0.16s ease;
}

.nav-link:hover {
  background: var(--surface-muted);
  color: var(--ink-heading);
}

.nav-link[aria-current="page"] {
  background: var(--accent-soft);
  color: var(--accent-strong);
  border-color: var(--accent-border);
}

/* Mobil Zero-JS <details> Menü */
.mobile-nav-details {
  display: none;
  position: relative;
}

.mobile-nav-summary {
  list-style: none;
  cursor: pointer;
  display: inline-flex;
  align-items: center;
  gap: 8px;
  padding: 8px 13px;
  border-radius: 6px;
  border: 1px solid var(--border-strong);
  background: var(--surface-bg);
  color: var(--ink-heading);
  font-size: 0.9rem;
  font-weight: 600;
  user-select: none;
}

.mobile-nav-summary::-webkit-details-marker {
  display: none;
}

.mobile-nav-panel {
  position: absolute;
  right: 0;
  top: calc(100% + 8px);
  min-width: 210px;
  background: var(--surface-bg);
  border: 1px solid var(--border-strong);
  border-radius: 8px;
  padding: 8px;
  box-shadow: 0 12px 28px rgba(15, 23, 42, 0.12);
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.mobile-nav-panel .nav-link {
  width: 100%;
  justify-content: flex-start;
}

/* Ana İçerik */
main {
  flex: 1 0 auto;
  padding-block: 40px 64px;
}

.section-block {
  margin-top: 52px;
  scroll-margin-top: 84px;
}

.section-head {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 12px;
  padding-bottom: 12px;
  margin-bottom: 24px;
  border-bottom: 2px solid var(--ink-heading);
}

.section-title {
  margin: 0;
  font-family: var(--font-serif);
  font-size: clamp(1.38rem, 2.2vw, 1.75rem);
  font-weight: 700;
  color: var(--ink-heading);
  letter-spacing: -0.015em;
  line-height: 1.25;
}

.section-link {
  font-size: 0.92rem;
  font-weight: 600;
  text-decoration: none;
  color: var(--accent);
}

.section-link:hover {
  text-decoration: underline;
}

/* Ana Sayfa — Kimlik & Tekil Portre Kahraman Alanı */
.hero-identity {
  display: grid;
  grid-template-columns: minmax(0, 1.45fr) minmax(240px, 340px);
  gap: 40px;
  align-items: start;
  scroll-margin-top: 84px;
}

.hero-kicker {
  display: inline-block;
  margin: 0 0 12px;
  padding: 4px 10px;
  border-radius: 4px;
  background: var(--accent-soft);
  border: 1px solid var(--accent-border);
  color: var(--accent-strong);
  font-size: 0.82rem;
  font-weight: 700;
  letter-spacing: 0.03em;
  text-transform: uppercase;
}

.hero-title {
  margin: 0 0 14px;
  font-family: var(--font-serif);
  font-size: clamp(2rem, 3.8vw, 2.85rem);
  font-weight: 700;
  line-height: 1.15;
  letter-spacing: -0.02em;
  color: var(--ink-heading);
}

.hero-lead {
  margin: 0 0 22px;
  font-family: var(--font-serif);
  font-size: clamp(1.08rem, 1.5vw, 1.24rem);
  line-height: 1.62;
  color: var(--ink-heading);
  max-width: 60ch;
}

.prose-stack {
  max-width: var(--measure);
}

.prose-stack p {
  margin: 0 0 16px;
}

.prose-stack p:last-child {
  margin-bottom: 0;
}

.hero-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 12px;
  margin-top: 24px;
}

.btn-primary {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  padding: 10px 18px;
  border-radius: 6px;
  background: var(--accent);
  color: #FFFFFF;
  font-size: 0.94rem;
  font-weight: 600;
  text-decoration: none;
  border: 1px solid var(--accent);
}

.btn-primary:hover {
  background: var(--accent-strong);
  border-color: var(--accent-strong);
  color: #FFFFFF;
}

.btn-outline {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  padding: 10px 18px;
  border-radius: 6px;
  background: var(--surface-bg);
  color: var(--ink-heading);
  font-size: 0.94rem;
  font-weight: 600;
  text-decoration: none;
  border: 1px solid var(--border-strong);
}

.btn-outline:hover {
  background: var(--surface-muted);
  color: var(--ink-heading);
}

/* Tekil Portre Çerçevesi (CLS = 0) */
.portrait-figure {
  margin: 0;
  background: var(--surface-bg);
  border: 1px solid var(--border-subtle);
  border-radius: var(--portrait-radius);
  padding: 12px;
  box-shadow: 0 6px 20px rgba(15, 23, 42, 0.06);
}

.portrait-figure.style-minimal-border {
  padding: 0;
  box-shadow: none;
  border-color: var(--border-strong);
  overflow: hidden;
}

.portrait-frame {
  width: 100%;
  aspect-ratio: 4 / 5;
  overflow: hidden;
  border-radius: calc(var(--portrait-radius) - 3px);
  background: var(--surface-muted);
}

.portrait-figure.style-minimal-border .portrait-frame {
  border-radius: 0;
}

.portrait-img {
  width: 100%;
  height: 100%;
  object-fit: cover;
  object-position: center top;
  display: block;
}

.portrait-caption {
  margin-top: 10px;
  font-size: 0.85rem;
  color: var(--ink-muted);
  text-align: center;
  line-height: 1.4;
}

.portrait-figure.style-minimal-border .portrait-caption {
  padding: 10px 12px;
  margin-top: 0;
  border-top: 1px solid var(--border-subtle);
}

/* YENİ Parti Üyelik Çağrı Bloğu & İlkeler */
.party-membership-panel {
  background: var(--surface-bg);
  border: 1px solid var(--border-subtle);
  border-left: 4px solid #D71920;
  border-radius: 10px;
  padding: 24px 28px;
  display: grid;
  grid-template-columns: 156px minmax(0, 1fr) auto;
  align-items: center;
  gap: 28px;
  box-shadow: 0 4px 16px rgba(15, 23, 42, 0.04);
}

.party-logo-wrap {
  display: flex;
  align-items: center;
  justify-content: center;
  background: #FFFFFF;
  border: 1px solid var(--border-subtle);
  border-radius: 8px;
  padding: 12px 14px;
  width: 100%;
  aspect-ratio: 420 / 245;
  overflow: hidden;
}

.party-logo-img {
  display: block;
  width: 100%;
  height: 100%;
  object-fit: contain;
}

.party-membership-copy {
  min-width: 0;
}

.party-membership-copy h2 {
  margin: 0;
  font-family: var(--font-serif);
  font-size: clamp(1.26rem, 2vw, 1.56rem);
  font-weight: 700;
  line-height: 1.28;
  color: var(--ink-heading);
}

.party-membership-desc {
  margin: 8px 0 0;
  font-size: 0.96rem;
  line-height: 1.58;
  color: var(--ink-body);
  max-width: 60ch;
}

.party-membership-action {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  flex-shrink: 0;
}

.party-cta-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 8px;
  padding: 12px 24px;
  border-radius: 6px;
  background: #C81018;
  border: 1px solid #9E0B12;
  color: #FFFFFF;
  font-size: 0.98rem;
  font-weight: 700;
  line-height: 1.2;
  text-decoration: none;
  white-space: nowrap;
  transition: background-color 0.16s ease, border-color 0.16s ease, transform 0.16s ease;
}

.party-cta-btn:hover {
  background: #9E0B12;
  border-color: #7D080E;
  color: #FFFFFF;
  transform: translateY(-1px);
}

.party-cta-btn:focus-visible {
  outline: 3px solid #C81018;
  outline-offset: 2px;
}

.principles-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 18px;
}

.principle-card {
  background: var(--surface-bg);
  border: 1px solid var(--border-subtle);
  border-radius: 8px;
  padding: 20px 22px;
}

.principle-num {
  display: inline-block;
  font-family: var(--font-mono);
  font-size: 0.8rem;
  font-weight: 700;
  color: var(--accent);
  margin-bottom: 6px;
}

.principle-card h3 {
  margin: 0 0 8px;
  font-family: var(--font-serif);
  font-size: 1.12rem;
  color: var(--ink-heading);
  line-height: 1.3;
}

.principle-card p {
  margin: 0;
  font-size: 0.94rem;
  color: var(--ink-body);
  line-height: 1.62;
}

/* Öne Çıkan Notlar ve Notlar Dizini Kartları */
.notes-list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: grid;
  gap: 16px;
  counter-reset: sby-note-count;
}

.note-list-item {
  counter-increment: sby-note-count;
}

.note-card-link {
  display: block;
  text-decoration: none;
  color: inherit;
  background: var(--surface-bg);
  border: 1px solid var(--border-subtle);
  border-radius: 8px;
  padding: 22px 24px;
  transition: border-color 0.16s ease, box-shadow 0.16s ease, transform 0.16s ease;
}

.note-card-link:hover {
  border-color: var(--accent);
  box-shadow: 0 6px 18px rgba(15, 23, 42, 0.06);
  transform: translateY(-1px);
  color: inherit;
}

.note-meta-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 10px;
  margin-bottom: 8px;
  font-size: 0.84rem;
  color: var(--ink-muted);
}

.note-cat-pill {
  display: inline-block;
  padding: 2px 9px;
  border-radius: 999px;
  background: var(--accent-soft);
  border: 1px solid var(--accent-border);
  color: var(--accent-strong);
  font-weight: 700;
  font-size: 0.78rem;
}

.note-card-title {
  margin: 0 0 8px;
  font-family: var(--font-serif);
  font-size: 1.24rem;
  font-weight: 700;
  line-height: 1.3;
  color: var(--ink-heading);
}

.note-card-link:hover .note-card-title {
  color: var(--accent);
}

.note-card-summary {
  margin: 0;
  font-size: 0.95rem;
  color: var(--ink-body);
  line-height: 1.62;
  max-width: 72ch;
}

.note-card-cta {
  display: inline-block;
  margin-top: 12px;
  font-size: 0.88rem;
  font-weight: 600;
  color: var(--accent);
}

/* Zero-JS Notlar Süzgeci ve Dinamik CSS Sayacı */
.notes-filter-stage {
  margin-top: 24px;
}

.filter-radio {
  position: absolute;
  opacity: 0;
  pointer-events: none;
  width: 1px;
  height: 1px;
}

.filter-toolbar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  margin-bottom: 18px;
}

.filter-chip {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 7px 14px;
  border-radius: 999px;
  border: 1px solid var(--border-strong);
  background: var(--surface-bg);
  color: var(--ink-heading);
  font-size: 0.88rem;
  font-weight: 600;
  cursor: pointer;
  user-select: none;
  transition: background-color 0.15s ease, color 0.15s ease, border-color 0.15s ease;
}

.filter-chip:hover {
  border-color: var(--accent);
  background: var(--accent-soft);
}

.notes-filter-stage:has(#not-filtre-tumu:checked) .filter-chip[for="not-filtre-tumu"] {
  background: var(--accent);
  color: #FFFFFF;
  border-color: var(--accent);
}

.notes-list-wrap {
  display: flex;
  flex-direction: column;
}

.notes-count-status {
  order: -1;
  margin: 0 0 14px;
  font-size: 0.88rem;
  color: var(--ink-muted);
  font-weight: 600;
}

.notes-count-status::after {
  content: counter(sby-note-count) " not listeleniyor";
  color: var(--ink-heading);
}

${dynamicFilterCss}

/* Breadcrumb ve Tekil Not Okuma Odası */
.breadcrumb {
  margin-bottom: 20px;
  font-size: 0.86rem;
  color: var(--ink-muted);
}

.breadcrumb ol {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
}

.breadcrumb li + li::before {
  content: "/";
  margin-right: 6px;
  color: var(--border-strong);
}

.breadcrumb a {
  color: var(--ink-muted);
  text-decoration: none;
}

.breadcrumb a:hover {
  color: var(--accent);
  text-decoration: underline;
}

.note-reading-room {
  max-width: 74ch;
  margin-inline: auto;
  background: var(--surface-bg);
  border: 1px solid var(--border-subtle);
  border-radius: 10px;
  padding: clamp(24px, 4vw, 44px);
}

.note-article-header {
  padding-bottom: 20px;
  margin-bottom: 28px;
  border-bottom: 1px solid var(--border-subtle);
}

.note-article-title {
  margin: 10px 0 14px;
  font-family: var(--font-serif);
  font-size: clamp(1.68rem, 3vw, 2.28rem);
  font-weight: 700;
  line-height: 1.22;
  letter-spacing: -0.015em;
  color: var(--ink-heading);
}

.note-article-summary {
  margin: 0;
  font-family: var(--font-serif);
  font-size: 1.08rem;
  color: var(--ink-muted);
  line-height: 1.62;
}

.note-article-body {
  max-width: var(--measure);
  font-size: 1.02rem;
  line-height: 1.78;
  color: var(--ink-body);
}

.note-article-body p {
  margin: 0 0 18px;
}

.note-article-body strong {
  color: var(--ink-heading);
  font-weight: 700;
}

.note-inline-figure {
  margin: 26px 0;
  padding: 10px;
  background: var(--paper-bg);
  border: 1px solid var(--border-subtle);
  border-radius: 8px;
}

.note-inline-figure img {
  display: block;
  width: 100%;
  border-radius: 5px;
}

.note-inline-figure figcaption {
  margin-top: 8px;
  font-size: 0.86rem;
  color: var(--ink-muted);
}

.note-sources-box {
  margin-top: 32px;
  padding-top: 20px;
  border-top: 1px solid var(--border-subtle);
}

.note-sources-box h2 {
  margin: 0 0 12px;
  font-family: var(--font-serif);
  font-size: 1.12rem;
  color: var(--ink-heading);
}

.note-sources-list {
  margin: 0;
  padding-left: 20px;
  display: grid;
  gap: 8px;
  font-size: 0.93rem;
}

.note-article-footer {
  margin-top: 34px;
  padding-top: 20px;
  border-top: 1px solid var(--border-subtle);
  display: flex;
  flex-wrap: wrap;
  justify-content: space-between;
  gap: 12px;
}

.note-prev-next-group {
  display: flex;
  flex-wrap: wrap;
  gap: 10px;
}

.notes-page-head {
  margin-bottom: 16px;
}

.notes-page-title {
  margin-bottom: 0;
}

.contact-strip-title {
  font-size: 1.28rem;
}

.not-found-actions {
  justify-content: center;
}

/* Yönettiğim Web Siteleri */
.managed-sites-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(280px, 1fr));
  gap: 18px;
}

.managed-site-card {
  background: var(--surface-bg);
  border: 1px solid var(--border-subtle);
  border-radius: 8px;
  padding: 20px 22px;
  display: flex;
  flex-direction: column;
  gap: 10px;
  transition: border-color 0.16s ease, box-shadow 0.16s ease, transform 0.16s ease;
}

.managed-site-card:hover {
  border-color: var(--accent);
  box-shadow: 0 6px 18px rgba(15, 23, 42, 0.06);
  transform: translateY(-1px);
}

.managed-site-top {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.managed-site-title {
  margin: 0;
  font-family: var(--font-serif);
  font-size: 1.14rem;
  font-weight: 700;
  line-height: 1.3;
  color: var(--ink-heading);
  overflow-wrap: anywhere;
}

.managed-site-title a {
  color: inherit;
  text-decoration: none;
}

.managed-site-title a:hover {
  color: var(--accent);
  text-decoration: underline;
}

.managed-site-role {
  display: inline-block;
  padding: 2px 9px;
  border-radius: 999px;
  background: var(--accent-soft);
  border: 1px solid var(--accent-border);
  color: var(--accent-strong);
  font-size: 0.78rem;
  font-weight: 700;
  white-space: nowrap;
}

.managed-site-desc {
  margin: 0;
  font-size: 0.94rem;
  line-height: 1.6;
  color: var(--ink-body);
}

.managed-site-footer {
  margin-top: auto;
  padding-top: 6px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  flex-wrap: wrap;
}

.managed-site-url {
  font-family: var(--font-mono);
  font-size: 0.82rem;
  color: var(--ink-muted);
  overflow-wrap: anywhere;
}

.managed-site-cta {
  font-size: 0.88rem;
  font-weight: 700;
  color: var(--accent);
  text-decoration: none;
  white-space: nowrap;
}

.managed-site-cta:hover {
  color: var(--accent-strong);
  text-decoration: underline;
}

/* İletişim Şeridi */
.contact-strip {
  background: var(--surface-bg);
  border: 1px solid var(--border-subtle);
  border-radius: 8px;
  padding: 22px 26px;
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
}

.contact-links {
  display: flex;
  flex-wrap: wrap;
  gap: 10px;
}

.contact-pill {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 8px 14px;
  border-radius: 6px;
  border: 1px solid var(--border-strong);
  background: var(--paper-bg);
  color: var(--ink-heading);
  font-size: 0.9rem;
  font-weight: 600;
  text-decoration: none;
}

.contact-pill:hover {
  border-color: var(--accent);
  background: var(--accent-soft);
  color: var(--accent-strong);
}

/* 404 Sayfası */
.not-found-box {
  max-width: 60ch;
  margin: 28px auto;
  background: var(--surface-bg);
  border: 1px solid var(--border-subtle);
  border-radius: 10px;
  padding: 36px 32px;
  text-align: center;
}

.not-found-code {
  font-family: var(--font-mono);
  font-size: 0.9rem;
  font-weight: 700;
  color: var(--accent);
  margin: 0 0 8px;
}

.not-found-box h1 {
  margin: 0 0 12px;
  font-family: var(--font-serif);
  font-size: 1.8rem;
  color: var(--ink-heading);
}

/* Alt Bilgi */
.site-footer {
  margin-top: auto;
  border-top: 1px solid var(--border-subtle);
  background: var(--surface-muted);
  padding-block: 24px;
  font-size: 0.88rem;
  color: var(--ink-muted);
}

.footer-inner {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}

.footer-brand {
  color: var(--ink-heading);
  font-weight: 600;
}

.footer-meta {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 14px;
}

/* Duyarlı Yerleşim */
@media (max-width: 820px) {
  .hero-identity {
    grid-template-columns: 1fr;
    gap: 28px;
  }

  .portrait-figure {
    max-width: 320px;
    margin-inline: auto;
  }

  .principles-grid {
    grid-template-columns: 1fr;
  }
}

@media (max-width: 640px) {
  .desktop-nav {
    display: none;
  }

  .mobile-nav-details {
    display: block;
  }

  main {
    padding-block: 26px 48px;
  }

  .note-reading-room {
    padding: 20px 18px;
  }

  .party-membership-panel {
    grid-template-columns: 1fr;
    justify-items: start;
    gap: 18px;
    padding: 20px;
  }

  .party-logo-wrap {
    max-width: 170px;
  }

  .party-membership-action {
    width: 100%;
    justify-content: flex-start;
  }

  .party-cta-btn {
    width: 100%;
  }
}

/* Baskı Stili */
@media print {
  body {
    background: #FFFFFF;
    color: #000000;
    font-size: 11pt;
  }

  .site-header,
  .mobile-nav-details,
  .filter-toolbar,
  .hero-actions,
  .note-article-footer,
  .site-footer {
    display: none !important;
  }

  .note-reading-room,
  .party-membership-panel,
  .managed-site-card,
  .principle-card,
  .portrait-figure {
    border: none;
    box-shadow: none;
    padding: 0;
  }

  a[href^="http"]::after {
    content: " (" attr(href) ")";
    font-size: 9pt;
  }
}
`;
  }

  /**
   * Portre fotoğrafı henüz yüklenmediğinde kırık görsel yerine gösterilen
   * zarif, yüksek kontrastlı yerel SVG portre yer tutucusu (`480x600`, Zero-JS).
   */
  function buildPortraitPlaceholderSvg(state) {
    const st = state || SBS.state || {};
    const pal = resolvePalette(st.appearance);
    const fullName = (st.profile && st.profile.fullName) || 'Salih Berat YERCEL';
    const initials = fullName
      .split(/\s+/)
      .filter(Boolean)
      .slice(0, 3)
      .map(w => w.charAt(0).toLocaleUpperCase('tr-TR'))
      .join('');

    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 480 600" width="480" height="600" role="img" aria-label="${escapeHtml(fullName)} portre yer tutucusu">
  <rect width="480" height="600" fill="#F2EFE8"/>
  <rect x="20" y="20" width="440" height="560" rx="8" fill="#FAF8F4" stroke="${pal.accentBorder}" stroke-width="2"/>
  <circle cx="240" cy="215" r="76" fill="${pal.accentSoft}" stroke="${pal.accent}" stroke-width="3"/>
  <path d="M126 440 C134 352 178 318 240 318 C302 318 346 352 354 440 Z" fill="${pal.accentSoft}" stroke="${pal.accent}" stroke-width="3"/>
  <text x="240" y="232" text-anchor="middle" font-family="Georgia, serif" font-size="44" font-weight="700" fill="${pal.accentStrong}">${escapeHtml(initials)}</text>
  <line x1="150" y1="484" x2="330" y2="484" stroke="${pal.rule}" stroke-width="2"/>
  <text x="240" y="518" text-anchor="middle" font-family="Georgia, serif" font-size="20" font-weight="700" fill="#0F172A">${escapeHtml(fullName)}</text>
  <text x="240" y="544" text-anchor="middle" font-family="system-ui, sans-serif" font-size="13" fill="#4A5568">Portre fotoğrafı editörden yüklenebilir</text>
</svg>
`;
  }

  function wrapSvgTextLines(text, maxCharsPerLine, maxLines) {
    const words = String(text || '').replace(/\s+/g, ' ').trim().split(' ').filter(Boolean);
    const lines = [];
    let current = '';
    for (let i = 0; i < words.length; i += 1) {
      const candidate = current ? (current + ' ' + words[i]) : words[i];
      if (candidate.length <= maxCharsPerLine || !current) {
        current = candidate;
      } else {
        lines.push(current);
        current = words[i];
        if (lines.length >= maxLines - 1) break;
      }
    }
    if (current && lines.length < maxLines) lines.push(current);
    return lines;
  }

  /**
   * Taşmasız `1200x630` Open Graph kartı (`assets/og-card.svg`).
   */
  function buildSiteOgCardSvg(state) {
    const st = state || SBS.state || {};
    const pal = resolvePalette(st.appearance);
    const fullName = (st.profile && st.profile.fullName) || 'Salih Berat YERCEL';
    const domain = (st.site && st.site.domain) || 'salihberatyercel.info.tr';
    const tagline = (st.site && st.site.tagline) || 'Seküler ve Demokrat Sosyal Liberal Düşünce ve Politika Notları';
    const leadLines = wrapSvgTextLines(tagline, 46, 3);

    const tspanHtml = leadLines.map((ln, idx) =>
      `<tspan x="92" dy="${idx === 0 ? 0 : 42}">${escapeHtml(ln)}</tspan>`
    ).join('');

    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1200 630" width="1200" height="630" role="img" aria-label="${escapeHtml(fullName)} — ${escapeHtml(domain)}">
  <defs>
    <clipPath id="sby-og-clip">
      <rect x="64" y="56" width="1072" height="518" rx="14"/>
    </clipPath>
  </defs>
  <rect width="1200" height="630" fill="#FAF8F4"/>
  <rect x="44" y="40" width="1112" height="550" rx="18" fill="#FFFFFF" stroke="#DED8CC" stroke-width="2"/>
  <rect x="44" y="40" width="16" height="550" fill="${pal.accent}"/>
  <g clip-path="url(#sby-og-clip)">
    <text x="92" y="144" font-family="system-ui, sans-serif" font-size="24" font-weight="600" fill="#4A5568">${escapeHtml(domain)}</text>
    <text x="92" y="268" font-family="Georgia, serif" font-size="62" font-weight="700" fill="#0F172A">${escapeHtml(fullName)}</text>
    <line x1="92" y1="304" x2="310" y2="304" stroke="${pal.rule}" stroke-width="4"/>
    <text x="92" y="366" font-family="Georgia, serif" font-size="31" fill="#1E2530">${tspanHtml}</text>
    <text x="92" y="532" font-family="system-ui, sans-serif" font-size="21" font-weight="600" fill="${pal.accent}">Politika Üretimi • Laik Hukuk Devleti • Demokratik Sosyal Liberalizm</text>
  </g>
</svg>
`;
  }

  function buildLiveSiteHead(state, seoMeta, seoHeadMarkup, opts) {
    const o = opts || {};
    const inlineAssets = Boolean(o.inlineAssets);
    const previewCssUrl = o.previewCssUrl || '';
    const siteCssVersion = o.siteCssVersion || '';

    let styleTag = '';
    if (previewCssUrl) {
      styleTag = `  <link rel="stylesheet" href="${escapeHtml(previewCssUrl)}">`;
    } else if (inlineAssets) {
      styleTag = `  <style>\n${buildSiteCss(state)}\n  </style>`;
    } else {
      const cssHref = siteCssVersion ? `assets/site.css?v=${encodeURIComponent(siteCssVersion)}` : 'assets/site.css';
      styleTag = `  <link rel="stylesheet" href="${cssHref}">`;
    }

    return `<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <meta name="color-scheme" content="light">
${seoHeadMarkup}
${styleTag}
</head>`;
  }

  function buildLiveSiteHeader(state, activeFilename) {
    const st = state || SBS.state || {};
    const siteTitle = (st.site && st.site.title) || 'Salih Berat YERCEL';
    const domain = (st.site && st.site.domain) || 'salihberatyercel.info.tr';
    const navHomeLabel = (st.site && st.site.navHomeLabel) || 'Ana Sayfa';
    const navNotesLabel = (st.site && st.site.navNotesLabel) || 'Notlar';

    const isHome = activeFilename === 'index.html';
    const isNotes = activeFilename === 'notlar.html' || (activeFilename && activeFilename !== 'index.html' && activeFilename !== '404.html');

    const navLinksHtml = `
      <a class="nav-link" href="index.html"${isHome ? ' aria-current="page"' : ''}>${escapeHtml(navHomeLabel)}</a>
      <a class="nav-link" href="notlar.html"${isNotes ? ' aria-current="page"' : ''}>${escapeHtml(navNotesLabel)}</a>
    `;

    return `  <a class="skip-link" href="#ana-icerik">Ana içeriğe geç</a>
  <header class="site-header">
    <div class="container header-inner">
      <a class="brand-link" href="index.html">
        <span class="brand-text-wrap">
          <span class="brand-name">${escapeHtml(siteTitle)}</span>
          <span class="brand-domain">${escapeHtml(domain)}</span>
        </span>
      </a>
      <nav class="desktop-nav" aria-label="Ana gezinme">
        ${navLinksHtml}
      </nav>
      <details class="mobile-nav-details">
        <summary class="mobile-nav-summary" aria-label="Gezinme menüsü">Menü</summary>
        <nav class="mobile-nav-panel" aria-label="Mobil gezinme">
          ${navLinksHtml}
        </nav>
      </details>
    </div>
  </header>`;
  }

  function buildLiveSiteFooter(state) {
    const st = state || SBS.state || {};
    const siteTitle = (st.site && st.site.title) || 'Salih Berat YERCEL';
    const footerNote = (st.site && st.site.footerNote) || '';
    const repoUrl = (st.site && st.site.showSourceCodeLink !== false)
      ? sanitizePublicRepoUrl(st.site.publicRepoUrl || '', '')
      : '';

    const repoLink = repoUrl
      ? `<a href="${escapeHtml(repoUrl)}" target="_blank" rel="noopener noreferrer">Açık Kaynak (GNU GPL v3.0)</a>`
      : '';
    const footerMetaHtml = repoLink
      ? `\n      <div class="footer-meta">\n        ${repoLink}\n      </div>`
      : '';

    return `  <footer class="site-footer">
    <div class="container footer-inner">
      <div>
        <span class="footer-brand">${escapeHtml(siteTitle)}</span>
        ${footerNote ? ` — ${escapeHtml(footerNote)}` : ''}
      </div>${footerMetaHtml}
    </div>
  </footer>`;
  }

  SBS.generator.computeStaticAssetHash8 = computeStaticAssetHash8;
  SBS.generator.buildSiteCss = buildSiteCss;
  SBS.generator.buildPortraitPlaceholderSvg = buildPortraitPlaceholderSvg;
  SBS.generator.buildSiteOgCardSvg = buildSiteOgCardSvg;
  SBS.generator.buildLiveSiteHead = buildLiveSiteHead;
  SBS.generator.buildLiveSiteHeader = buildLiveSiteHeader;
  SBS.generator.buildLiveSiteFooter = buildLiveSiteFooter;
});
