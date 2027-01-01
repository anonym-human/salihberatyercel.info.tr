/**
 * @fileoverview Türkçe uyumlu slug/çakışma çözümleyici, çok sayfalı rota tablosu
 * (`index.html`, `notlar.html`, `<not-slug>.html`), Zero-JS kategori süzgeç modeli,
 * tekil portre fotoğrafı ve not satır-içi görselleri için içerik-hash'li varlık çıkarıcı.
 */
window.SalihBeratStudio.registerModule('generator/slug-resolver', function (SBS) {
  'use strict';

  const {
    slugifyTurkish,
    ensureUniqueSlug,
    normalizeSingleWordCategory,
    sanitizeStaticMediaSrc,
    getActiveItems
  } = SBS.utils;

  const RESERVED_PAGE_SLUGS = new Set(['index', 'notlar', '404', 'assets', 'sitemap', 'robots']);

  function normalizeSiteDomain(rawDomain) {
    const clean = String(rawDomain || 'salihberatyercel.info.tr')
      .trim()
      .toLowerCase()
      .replace(/^https?:\/\//, '')
      .replace(/\/.*$/, '')
      .replace(/[^a-z0-9.-]/g, '');
    return clean || 'salihberatyercel.info.tr';
  }

  function normalizeTurkishSlug(text, fallback = 'not') {
    return slugifyTurkish(text, fallback);
  }

  function computeContentHash8(str) {
    const text = String(str || '');
    let h = 0x811c9dc5;
    for (let i = 0; i < text.length; i += 1) {
      h ^= text.charCodeAt(i);
      h = Math.imul(h, 0x01000193);
    }
    return (h >>> 0).toString(16).padStart(8, '0');
  }

  function parseDataUriImage(dataUri) {
    const m = String(dataUri || '').match(/^data:image\/(png|jpeg|jpg|webp|gif);base64,([A-Za-z0-9+/=]+)$/i);
    if (!m) return null;
    const rawExt = m[1].toLowerCase();
    const ext = rawExt === 'jpeg' ? 'jpg' : rawExt;
    return { ext, b64: m[2] };
  }

  function buildSiteRouteTable(state) {
    const st = state || SBS.state || {};
    const cleanDomain = normalizeSiteDomain(st.site && st.site.domain);
    const baseUrl = 'https://' + cleanDomain;

    const corePages = {
      'ana-sayfa': {
        id: 'ana-sayfa',
        kind: 'home',
        slug: 'index',
        filename: 'index.html',
        canonicalPath: '/',
        canonicalUrl: baseUrl + '/'
      },
      'notlar': {
        id: 'notlar',
        kind: 'notes',
        slug: 'notlar',
        filename: 'notlar.html',
        canonicalPath: '/notlar.html',
        canonicalUrl: baseUrl + '/notlar.html'
      }
    };

    const usedSlugs = new Set(RESERVED_PAGE_SLUGS);
    const activeNotes = getActiveItems(st.notes);
    const notePages = [];
    const byId = new Map();
    const byFilename = new Map();
    const byNote = new Map();

    Object.values(corePages).forEach(entry => {
      byId.set(entry.id, entry);
      byFilename.set(entry.filename.toLowerCase(), entry);
    });

    activeNotes.forEach((note, idx) => {
      const slug = ensureUniqueSlug(note.slug || note.title, usedSlugs, 'not-' + (idx + 1));
      const filename = slug + '.html';
      const entry = {
        id: 'note:' + slug,
        kind: 'note',
        slug,
        filename,
        canonicalPath: '/' + filename,
        canonicalUrl: baseUrl + '/' + filename,
        note,
        activeIndex: idx
      };
      notePages.push(entry);
      byId.set(entry.id, entry);
      byFilename.set(filename.toLowerCase(), entry);
      if (note.id) byNote.set(note.id, entry);
    });

    const allPages = [corePages['ana-sayfa'], corePages['notlar']].concat(notePages);

    return {
      cleanDomain,
      baseUrl,
      corePages,
      notePages,
      allPages,
      byId,
      byFilename,
      byNote
    };
  }

  /**
   * Tekil portre fotoğrafı yuvasını (`portraitPhoto`) statik çıktı için çözümler:
   * - Yüklenmiş bir `data:image/*` fotoğraf varsa içerik-hash'li `assets/salih-berat-yercel-<hash8>.<ext>`
   *   ikili dosyasına çıkarır.
   * - Henüz fotoğraf yüklenmemişse kırık görsel yerine yerel yüksek kontrastlı editoryal
   *   SVG yer tutucusu (`assets/salih-berat-yercel-portre.svg`) yolunu döndürür.
   */
  function collectPortraitAsset(state) {
    const st = state || SBS.state || {};
    const photo = (st.portraitPhoto && typeof st.portraitPhoto === 'object') ? st.portraitPhoto : {};
    const safeSrc = sanitizeStaticMediaSrc(photo.src || '', 'image');
    const parsed = parseDataUriImage(safeSrc);
    if (parsed) {
      const hash8 = computeContentHash8(parsed.b64);
      const assetPath = `assets/salih-berat-yercel-${hash8}.${parsed.ext}`;
      return {
        isPlaceholder: false,
        assetPath,
        previewSrc: safeSrc,
        fileEntry: {
          path: assetPath,
          content: parsed.b64,
          encoding: 'base64'
        }
      };
    }
    if (safeSrc && safeSrc.startsWith('assets/')) {
      return {
        isPlaceholder: false,
        assetPath: safeSrc,
        previewSrc: safeSrc,
        fileEntry: null
      };
    }
    return {
      isPlaceholder: true,
      assetPath: 'assets/salih-berat-yercel-portre.svg',
      previewSrc: '',
      fileEntry: null
    };
  }

  function decodeBase64Utf8(b64Str) {
    try {
      const bin = atob(String(b64Str || ''));
      const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i += 1) {
        bytes[i] = bin.charCodeAt(i);
      }
      if (typeof TextDecoder === 'function') {
        return new TextDecoder('utf-8').decode(bytes);
      }
      return bin;
    } catch (e) {
      return '';
    }
  }

  /**
   * YENİ Parti üyelik bloğunun logosunu (`partyMembership.logoSrc`) statik çıktı için çözümler:
   * - Boş ise yerel resmî `assets/yeni-parti-logo.png` (embedded `BRAND_MEDIA.yeniPartiLogoPng`) kullanılır.
   * - Özel raster `data:image/*` yüklenmişse içerik-hash'li `assets/yeni-parti-logo-<hash8>.<ext>` çıkarılır.
   * - Özel güvenli SVG yüklenmişse metin tabanlı `assets/yeni-parti-logo-<hash8>.svg` olarak yazılır
   *   (statik HTML/SVG çıktısında `data:image/svg+xml` bırakılmaz; `sync_security.py` denetiminden geçer).
   */
  function collectPartyLogoAsset(state) {
    const st = state || SBS.state || {};
    const pm = (st.partyMembership && typeof st.partyMembership === 'object') ? st.partyMembership : {};
    const safeSrc = sanitizeStaticMediaSrc(pm.logoSrc || '', 'image', { allowSvg: true });
    const defaultPreview = (SBS.assets && typeof SBS.assets.getBrandAssetDataUri === 'function')
      ? SBS.assets.getBrandAssetDataUri('yeniPartiLogoPng')
      : '';

    if (safeSrc) {
      const svgMatch = safeSrc.match(/^data:image\/svg\+xml;base64,([A-Za-z0-9+/=]+)$/i);
      if (svgMatch) {
        const svgText = decodeBase64Utf8(svgMatch[1]);
        if (svgText) {
          const hash8 = computeContentHash8(svgMatch[1]);
          const assetPath = `assets/yeni-parti-logo-${hash8}.svg`;
          return {
            isDefault: false,
            isSvg: true,
            assetPath,
            previewSrc: safeSrc,
            fileEntry: {
              path: assetPath,
              content: svgText
            }
          };
        }
      }
      const parsed = parseDataUriImage(safeSrc);
      if (parsed) {
        const hash8 = computeContentHash8(parsed.b64);
        const assetPath = `assets/yeni-parti-logo-${hash8}.${parsed.ext}`;
        return {
          isDefault: false,
          isSvg: false,
          assetPath,
          previewSrc: safeSrc,
          fileEntry: {
            path: assetPath,
            content: parsed.b64,
            encoding: 'base64'
          }
        };
      }
      if (safeSrc.startsWith('assets/')) {
        return {
          isDefault: false,
          isSvg: /\.svg$/i.test(safeSrc),
          assetPath: safeSrc,
          previewSrc: safeSrc,
          fileEntry: null
        };
      }
    }

    return {
      isDefault: true,
      isSvg: false,
      assetPath: 'assets/yeni-parti-logo.png',
      previewSrc: defaultPreview,
      fileEntry: null
    };
  }

  /**
   * Aktif notların satır-içi görsellerini (`notes[].inlineImages[]`) içerik-hash'li
   * `assets/<not-slug>-<gorsel-adi>-<hash8>.<ext>` ikili dosyalarına dönüştürür.
   */
  function collectNoteInlineImageAssets(state, routeTable) {
    const st = state || SBS.state || {};
    const table = routeTable || buildSiteRouteTable(st);
    const files = [];
    const srcByNoteImgId = new Map();
    const usedPaths = new Set();

    table.notePages.forEach(entry => {
      const note = entry.note;
      const imgs = (note && Array.isArray(note.inlineImages)) ? note.inlineImages : [];
      imgs.forEach((img, idx) => {
        if (!img || typeof img !== 'object') return;
        const safeSrc = sanitizeStaticMediaSrc(img.src || '', 'image');
        if (!safeSrc) return;
        const parsed = parseDataUriImage(safeSrc);
        if (parsed) {
          const hash8 = computeContentHash8(parsed.b64);
          const slugPart = slugifyTurkish(entry.slug, 'not').slice(0, 36);
          const namePart = slugifyTurkish(img.name || ('gorsel-' + (idx + 1)), 'gorsel').slice(0, 28);
          let assetPath = `assets/${slugPart}-${namePart}-${hash8}.${parsed.ext}`;
          let bump = 2;
          while (usedPaths.has(assetPath)) {
            assetPath = `assets/${slugPart}-${namePart}-${bump}-${hash8}.${parsed.ext}`;
            bump += 1;
          }
          usedPaths.add(assetPath);
          files.push({
            path: assetPath,
            content: parsed.b64,
            encoding: 'base64'
          });
          srcByNoteImgId.set(note.id + '::' + img.id, assetPath);
        } else if (safeSrc.startsWith('assets/')) {
          srcByNoteImgId.set(note.id + '::' + img.id, safeSrc);
        }
      });
    });

    return { files, srcByNoteImgId, usedPaths };
  }

  /**
   * `notlar.html` sayfasındaki Zero-JS `<input type="radio">` + CSS3 `:has()` kategori
   * süzgeci için benzersiz tek-kelimelik kategori modelini üretir.
   */
  function buildNoteFilterModel(state) {
    const st = state || SBS.state || {};
    const activeNotes = getActiveItems(st.notes);
    const catMap = new Map();

    activeNotes.forEach(note => {
      const label = normalizeSingleWordCategory(note.category, 'Genel');
      const key = slugifyTurkish(label, 'genel');
      if (!catMap.has(key)) {
        catMap.set(key, {
          key,
          label,
          inputId: 'not-filtre-' + key,
          count: 0
        });
      }
      catMap.get(key).count += 1;
    });

    return {
      totalActive: activeNotes.length,
      categories: Array.from(catMap.values())
    };
  }

  function normalizeAllNoteSlugs() {
    if (!SBS.state || !Array.isArray(SBS.state.notes)) return;
    const used = new Set(RESERVED_PAGE_SLUGS);
    SBS.state.notes.forEach((n, idx) => {
      if (!n || typeof n !== 'object') return;
      n.slug = ensureUniqueSlug(n.slug || n.title, used, 'not-' + (idx + 1));
    });
  }

  SBS.generator.RESERVED_PAGE_SLUGS = RESERVED_PAGE_SLUGS;
  SBS.generator.normalizeSiteDomain = normalizeSiteDomain;
  SBS.generator.normalizeTurkishSlug = normalizeTurkishSlug;
  SBS.generator.computeContentHash8 = computeContentHash8;
  SBS.generator.buildSiteRouteTable = buildSiteRouteTable;
  SBS.generator.collectPortraitAsset = collectPortraitAsset;
  SBS.generator.collectPartyLogoAsset = collectPartyLogoAsset;
  SBS.generator.collectNoteInlineImageAssets = collectNoteInlineImageAssets;
  SBS.generator.buildNoteFilterModel = buildNoteFilterModel;

  SBS.exportGlobals({
    normalizeAllNoteSlugs
  });
});
