/**
 * @fileoverview Ortak kılavuz kutucuğu (modal) motoru (`V1.2.0`).
 * Hem genel "Editör ve Yayınlama Kılavuzu" (`openPublishGuide`) hem de
 * "Hassas Bilgiler — Temin ve Kullanım Kılavuzu" (`openSecretsGuide`) için
 * paylaşılan `#publishGuideModal` DOM üretimini, canlı Türkçe-duyarlı bölüm
 * arama/filtrelemeyi, odak yönetimini (Tab/Shift+Tab odak döngüsü, Escape ve
 * dış alan tıklamasıyla kapatma, tetikleyiciye odak dönüşü), hash değiştirmeyen
 * içindekiler gezinmesini ve harici kütüphanesiz tek tıkla "Kopyala" işlevselliğini
 * yönetir.
 *
 * Yalnızca editör arayüz katmanında çalışır; dışa aktarılan statik site
 * dosyalarına hiçbir şekilde sızmaz.
 */
/* [TESPİT EDİLEN SÜRÜM: V1.2.0] -> [DÜZELTİLEN SÜRÜM: V1.2.0]
 * [HATA NEDENİ] Kılavuz modalında canlı arama/filtreleme yoktu; uzun 16 bölümlük
 * barındırma ve `cloudflared` kılavuzunda belirli bir komut veya hata koduna
 * (`512mb`, `overwrite-dns`, `rsync`) hızla ulaşmak zordu.
 * [ÇÖZÜM VE ÖNLEM] Türkçe karakter katlamalı canlı arama/filtreleme (`filterGuideSections`),
 * eşleşme sayacı, temizleme düğmesi ve boş-sonuç durumu eklendi; odak döngüsü arama
 * kutusunu kapsayacak biçimde güncellendi. */
window.SalihBeratStudio.registerModule('guides/publish-guide-ui', function (SBS) {
  'use strict';

  const { escapeHtml, showToast } = SBS.utils;

  const DEFAULT_PUBLISH_GUIDE_TITLE = 'Editör ve Yayınlama Kılavuzu';
  const DEFAULT_PUBLISH_GUIDE_LEAD =
    'Salih Berat YERCEL kişisel düşünce ve politika notları platformu için kimlik ve tekil portre yönetimi, Zero-JS kategori süzgeçli not yayıncılığı, SEO/Microdata, Hassas Bilgiler güvenli enjeksiyonu, tek tıkla SSE Yayınla (Sunucu + GitHub) ve 512 MB RAM Debian 13 + Nginx + cloudflared barındırma rehberi.';

  let lastFocus = null;
  let activeFallbackTriggerId = 'publishGuideBtn';
  let bound = false;
  let activeTotalSections = 0;
  const copyResetTimers = new WeakMap();

  /**
   * Arama karşılaştırmaları için metni küçük harfe indirger ve Türkçe aksanlı
   * karakterleri ASCII karşılıklarına katlar; böylece "tunel" -> "tünel" veya
   * "512mb" -> "512 MB" eşleşmeleri sorunsuz çalışır.
   * @param {string} raw - Ham metin
   * @returns {string} Arama için normalize edilmiş dize
   */
  function normalizeGuideSearchText(raw) {
    return String(raw || '')
      .toLocaleLowerCase('tr-TR')
      .replace(/ı/g, 'i')
      .replace(/İ/g, 'i')
      .replace(/ğ/g, 'g')
      .replace(/ü/g, 'u')
      .replace(/ş/g, 's')
      .replace(/ö/g, 'o')
      .replace(/ç/g, 'c')
      .replace(/\s+/g, ' ')
      .trim();
  }

  /**
   * Metin içindeki {{kod}} ve **kalın** işaretçilerini güvenli HTML'e çevirir.
   * Önce tüm metin escapeHtml ile kaçışlanır, ardından sınırlı işaretçiler dönüştürülür.
   * @param {string} text - İşlenecek düz metin
   * @returns {string} Güvenli HTML dizesi
   */
  function renderInline(text) {
    const escaped = escapeHtml(text || '');
    return escaped
      .replace(/\{\{(.+?)\}\}/g, '<code>$1</code>')
      .replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>');
  }

  /**
   * Kılavuz içindeki bölümleri ve içindekiler bağlantılarının görünürlüğünü
   * verilen arama sorgusuna göre canlı filtreler.
   * @param {string} [rawQuery] - Arama kutusu değeri
   */
  function filterGuideSections(rawQuery) {
    const tocList = document.getElementById('publishGuideTocList');
    const bodyEl = document.getElementById('publishGuideBody');
    const countEl = document.getElementById('publishGuideSearchCount');
    const clearBtn = document.getElementById('publishGuideSearchClearBtn');
    const emptyEl = document.getElementById('publishGuideEmptySearch');
    if (!tocList || !bodyEl) return;

    const queryText = String(rawQuery || '').trim();
    const normQuery = normalizeGuideSearchText(queryText);
    const compactQuery = normQuery.replace(/\s+/g, '');
    const tokens = normQuery ? normQuery.split(' ').filter(Boolean) : [];

    const sections = Array.from(bodyEl.querySelectorAll('.pg-section'));
    const tocItems = Array.from(tocList.querySelectorAll('li'));
    let visibleCount = 0;
    let firstVisibleId = '';

    sections.forEach(sec => {
      const secId = sec.id || '';
      let matched = true;
      if (tokens.length > 0) {
        const haystack = sec.getAttribute('data-search-index') || normalizeGuideSearchText(sec.textContent || '');
        const compactHaystack = haystack.replace(/\s+/g, '');
        matched = tokens.every(tok => haystack.indexOf(tok) !== -1 || compactHaystack.indexOf(tok) !== -1)
          || (compactQuery.length >= 2 && compactHaystack.indexOf(compactQuery) !== -1);
      }
      sec.hidden = !matched;
      if (matched) {
        visibleCount += 1;
        if (!firstVisibleId) firstVisibleId = secId;
      }
      const tocMatch = tocItems.find(li => {
        const a = li.querySelector('[data-guide-target]');
        return a && a.getAttribute('data-guide-target') === secId;
      });
      if (tocMatch) {
        tocMatch.hidden = !matched;
      }
    });

    if (clearBtn) {
      clearBtn.style.display = queryText ? 'inline-flex' : 'none';
    }
    if (emptyEl) {
      emptyEl.hidden = !(tokens.length > 0 && visibleCount === 0);
    }
    if (countEl) {
      if (!queryText) {
        countEl.textContent = activeTotalSections > 0 ? (activeTotalSections + ' bölüm') : '';
      } else if (visibleCount === 0) {
        countEl.textContent = '0 / ' + activeTotalSections + ' eşleşme';
      } else {
        countEl.textContent = visibleCount + ' / ' + activeTotalSections + ' bölüm eşleşti';
      }
    }
    if (firstVisibleId) {
      setActiveTocTarget(firstVisibleId);
    }
    bodyEl.scrollTop = 0;
  }

  /**
   * Ortak kılavuz modalının başlık, alt açıklama, içindekiler ve bölüm gövdesini
   * verilen kılavuz tanımına göre çizer.
   * @param {Object} descriptor - Kılavuz başlık, özet, ön ek ve bölüm dizisi
   */
  function renderGuideContent(descriptor) {
    const titleEl = document.getElementById('publishGuideTitle');
    const leadEl = document.getElementById('publishGuideLead');
    const tocList = document.getElementById('publishGuideTocList');
    const bodyEl = document.getElementById('publishGuideBody');
    const searchInput = document.getElementById('publishGuideSearchInput');
    if (!tocList || !bodyEl || !descriptor) return;

    const idPrefix = descriptor.idPrefix || 'sby-yayin-';
    const sections = Array.isArray(descriptor.sections) ? descriptor.sections : [];
    activeTotalSections = sections.length;
    let codeCounter = 0;

    if (titleEl) titleEl.textContent = descriptor.title || DEFAULT_PUBLISH_GUIDE_TITLE;
    if (leadEl) leadEl.textContent = descriptor.lead || DEFAULT_PUBLISH_GUIDE_LEAD;
    if (searchInput) {
      searchInput.value = '';
      searchInput.placeholder = descriptor.kind === 'secrets'
        ? 'Hassas alan veya adım ara (ör. cloudflare, pat, ssh, zoneId, rsync)...'
        : 'Kılavuzda ara (ör. cloudflared, 512mb, overwrite-dns, nginx, rsync)...';
    }

    tocList.innerHTML = sections.map(section => {
      const targetId = idPrefix + escapeHtml(section.id);
      return '<li><a href="#' + targetId + '" data-guide-target="' + targetId + '">' + escapeHtml(section.title) + '</a></li>';
    }).join('');

    const sectionsHtml = sections.map(section => {
      const secId = idPrefix + escapeHtml(section.id);
      const headingId = secId + '-baslik';
      const searchParts = [section.id || '', section.title || ''];

      const blocksHtml = (section.blocks || []).map(block => {
        if (!block) return '';
        if (block.type === 'p') {
          searchParts.push(block.text || '');
          return '<p>' + renderInline(block.text) + '</p>';
        }
        if (block.type === 'step') {
          searchParts.push(block.title || '');
          return '<h4 class="pg-step">' + escapeHtml(block.title) + '</h4>';
        }
        if (block.type === 'list') {
          const tag = block.ordered ? 'ol' : 'ul';
          const items = Array.isArray(block.items) ? block.items : [];
          items.forEach(item => searchParts.push(item || ''));
          const itemsHtml = items.map(item => '<li>' + renderInline(item) + '</li>').join('');
          return '<' + tag + '>' + itemsHtml + '</' + tag + '>';
        }
        if (block.type === 'note') {
          searchParts.push(block.text || '');
          const toneClass = block.tone === 'warn' ? 'pg-note--warn' : 'pg-note--info';
          return '<p class="pg-note ' + toneClass + '">' + renderInline(block.text) + '</p>';
        }
        if (block.type === 'code') {
          codeCounter += 1;
          const codeId = idPrefix + 'kod-' + codeCounter;
          const labelEsc = escapeHtml(block.label || 'Komut');
          searchParts.push(block.label || '', block.content || '');
          return (
            '<figure class="pg-code">' +
              '<figcaption class="pg-code-head">' +
                '<span class="pg-code-label">' + labelEsc + '</span>' +
                '<button type="button" class="pg-copy-btn" data-copy-target="' + codeId + '">' +
                  '<span class="pg-copy-label">Kopyala</span>' +
                  '<span class="pg-sr-only"> — ' + labelEsc + '</span>' +
                '</button>' +
              '</figcaption>' +
              '<pre class="pg-code-pre" id="' + codeId + '"><code>' + escapeHtml(block.content || '') + '</code></pre>' +
            '</figure>'
          );
        }
        return '';
      }).join('');

      const searchIndex = escapeHtml(normalizeGuideSearchText(searchParts.join(' ')));
      return (
        '<section class="pg-section" id="' + secId + '" aria-labelledby="' + headingId + '" data-search-index="' + searchIndex + '">' +
          '<h3 id="' + headingId + '" tabindex="-1">' + escapeHtml(section.title) + '</h3>' +
          blocksHtml +
        '</section>'
      );
    }).join('');

    bodyEl.innerHTML = sectionsHtml +
      '<div class="pg-empty-search" id="publishGuideEmptySearch" hidden>' +
        'Aramanızla eşleşen kılavuz bölümü bulunamadı. Farklı bir anahtar kelime deneyin veya aramayı temizleyin.' +
      '</div>';

    filterGuideSections('');
    bodyEl.scrollTop = 0;
  }

  /**
   * Kılavuz modalının şu an açık olup olmadığını döndürür.
   * @returns {boolean} Açıksa true
   */
  function isGuideOpen() {
    const modal = document.getElementById('publishGuideModal');
    return Boolean(modal && modal.style.display === 'flex');
  }

  /**
   * Modal içindeki görünür ve odaklanabilir öğeleri sırayla döndürür.
   * @param {HTMLElement} container - Modal içerik konteyneri
   * @returns {Array<HTMLElement>} Odaklanabilir öğeler listesi
   */
  function getFocusableElements(container) {
    if (!container) return [];
    const selector = 'a[href], button:not([disabled]), input:not([disabled]), [tabindex]:not([tabindex="-1"])';
    return Array.from(container.querySelectorAll(selector)).filter(el => {
      if (el.offsetParent === null && getComputedStyle(el).position !== 'fixed') return false;
      return true;
    });
  }

  /**
   * İçindekiler listesindeki aktif bölüm işaretini (`aria-current="location"`) günceller.
   * @param {string} targetId - Aktif bölüm HTML kimliği
   */
  function setActiveTocTarget(targetId) {
    const tocList = document.getElementById('publishGuideTocList');
    if (!tocList) return;
    const links = tocList.querySelectorAll('[data-guide-target]');
    links.forEach(link => {
      if (link.getAttribute('data-guide-target') === targetId) {
        link.setAttribute('aria-current', 'location');
      } else {
        link.removeAttribute('aria-current');
      }
    });
  }

  /**
   * İçindekiler bağlantısı tıklandığında URL hash değerini değiştirmeden
   * hedef bölümü görünür alana kaydırır ve bölüm başlığını odaklar.
   * @param {string} targetId - Hedef bölüm HTML kimliği
   */
  function scrollToGuideSection(targetId) {
    if (!targetId) return;
    const section = document.getElementById(targetId);
    if (!section) return;
    if (section.hidden) {
      const searchInput = document.getElementById('publishGuideSearchInput');
      if (searchInput) searchInput.value = '';
      filterGuideSections('');
    }
    setActiveTocTarget(targetId);
    section.scrollIntoView({ behavior: 'smooth', block: 'start' });
    const heading = section.querySelector('h3');
    if (heading && typeof heading.focus === 'function') {
      try {
        heading.focus({ preventScroll: true });
      } catch (e) {
        heading.focus();
      }
    }
  }

  /**
   * Verilen kod bloğunu panoya kopyalar ve düğme ile ekran okuyucu canlı bölgesi
   * üzerinde görsel/erişilebilir geri bildirim gösterir.
   * @param {HTMLButtonElement} btn - Tıklanan kopyala düğmesi
   */
  async function copyCodeBlock(btn) {
    const targetId = btn.getAttribute('data-copy-target');
    const pre = targetId ? document.getElementById(targetId) : null;
    if (!pre) return;
    const text = pre.textContent || '';

    let copied = false;
    if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function' && window.isSecureContext) {
      try {
        await navigator.clipboard.writeText(text);
        copied = true;
      } catch (e) {
        copied = false;
      }
    }

    if (!copied) {
      let tempArea = null;
      try {
        tempArea = document.createElement('textarea');
        tempArea.value = text;
        tempArea.setAttribute('readonly', '');
        tempArea.style.position = 'fixed';
        tempArea.style.top = '-9999px';
        tempArea.style.left = '-9999px';
        document.body.appendChild(tempArea);
        tempArea.select();
        copied = Boolean(document.execCommand && document.execCommand('copy'));
      } catch (e) {
        copied = false;
      } finally {
        if (tempArea && tempArea.parentNode) {
          tempArea.parentNode.removeChild(tempArea);
        }
      }
    }

    const prevTimer = copyResetTimers.get(btn);
    if (prevTimer) clearTimeout(prevTimer);

    const labelSpan = btn.querySelector('.pg-copy-label');
    const liveRegion = document.getElementById('publishGuideLiveRegion');

    if (copied) {
      btn.classList.remove('is-error');
      btn.classList.add('is-copied');
      if (labelSpan) labelSpan.textContent = 'Kopyalandı ✓';
      if (liveRegion) liveRegion.textContent = 'Komut panoya kopyalandı.';
      const timer = setTimeout(() => {
        btn.classList.remove('is-copied');
        if (labelSpan) labelSpan.textContent = 'Kopyala';
        if (liveRegion) liveRegion.textContent = '';
      }, 2000);
      copyResetTimers.set(btn, timer);
    } else {
      btn.classList.remove('is-copied');
      btn.classList.add('is-error');
      if (labelSpan) labelSpan.textContent = 'Kopyalanamadı';
      if (liveRegion) liveRegion.textContent = 'Panoya kopyalanamadı; metin seçildi.';
      try {
        const range = document.createRange();
        range.selectNodeContents(pre);
        const sel = window.getSelection();
        if (sel) {
          sel.removeAllRanges();
          sel.addRange(range);
        }
      } catch (e) {
        // Seçim desteklenmezse toast yeterlidir.
      }
      showToast('Kopyalanamadı; metin seçildi, Ctrl+C ile kopyalayın.');
      const timer = setTimeout(() => {
        btn.classList.remove('is-error');
        if (labelSpan) labelSpan.textContent = 'Kopyala';
      }, 2500);
      copyResetTimers.set(btn, timer);
    }
  }

  /**
   * Ortak kılavuz modalını verilen içerik tanımıyla açar, odağı modala taşır ve
   * isteğe bağlı olarak belirli bir bölüme kaydırır.
   * @param {Object} descriptor - Kılavuz başlık, özet, ön ek, tetikleyici ve bölümler
   * @param {string} [sectionId] - Açılışta odaklanılacak bölüm kimliği (isteğe bağlı)
   */
  function openGuideModal(descriptor, sectionId) {
    const modal = document.getElementById('publishGuideModal');
    if (!modal || !descriptor) return;
    bindOnce();
    if (!isGuideOpen()) {
      lastFocus = document.activeElement;
    }
    activeFallbackTriggerId = descriptor.fallbackTriggerId || 'publishGuideBtn';
    modal.setAttribute('data-guide-kind', descriptor.kind || 'publish');
    renderGuideContent(descriptor);
    modal.style.display = 'flex';
    document.body.classList.add('publish-guide-open');
    const cleanSection = (typeof sectionId === 'string') ? sectionId.trim() : '';
    const idPrefix = descriptor.idPrefix || 'sby-yayin-';
    if (cleanSection) {
      scrollToGuideSection(idPrefix + cleanSection);
      return;
    }
    const firstSection = Array.isArray(descriptor.sections) && descriptor.sections[0];
    if (firstSection && firstSection.id) {
      setActiveTocTarget(idPrefix + firstSection.id);
    }
    const titleEl = document.getElementById('publishGuideTitle');
    if (titleEl && typeof titleEl.focus === 'function') {
      titleEl.focus();
    }
  }

  /**
   * Genel Editör ve Yayınlama Kılavuzu modalını açar.
   * @param {string} [sectionId] - Açılışta odaklanılacak bölüm kimliği (isteğe bağlı)
   */
  function openPublishGuide(sectionId) {
    const buildCtx = SBS.guides && SBS.guides.buildPublishGuideContext;
    const buildSections = SBS.guides && SBS.guides.buildPublishGuideSections;
    if (typeof buildCtx !== 'function' || typeof buildSections !== 'function') return;
    const ctx = buildCtx(SBS.state);
    openGuideModal({
      kind: 'publish',
      title: DEFAULT_PUBLISH_GUIDE_TITLE,
      lead: DEFAULT_PUBLISH_GUIDE_LEAD,
      idPrefix: 'sby-yayin-',
      fallbackTriggerId: 'publishGuideBtn',
      sections: buildSections(ctx)
    }, sectionId);
  }

  /**
   * "Hassas Bilgiler — Temin ve Kullanım Kılavuzu" modalını genel kılavuzla aynı
   * ortak kutucuk altyapısı üzerinden açar; form alanlarını sıfırlamaz.
   * @param {string|HTMLElement} [target] - Hedef bölüm ID'si veya `data-guide-section` taşıyan düğme
   */
  function openSecretsGuide(target) {
    const buildCtx = SBS.guides && SBS.guides.buildSecretsGuideContext;
    const buildSections = SBS.guides && SBS.guides.buildSecretsGuideSections;
    if (typeof buildCtx !== 'function' || typeof buildSections !== 'function') return;
    const ctx = buildCtx(SBS.state);
    let sectionId = '';
    if (typeof target === 'string') {
      sectionId = target.trim();
    } else if (target && typeof target.getAttribute === 'function') {
      sectionId = String(target.getAttribute('data-guide-section') || '').trim();
    }
    openGuideModal({
      kind: 'secrets',
      title: 'Hassas Bilgiler — Temin ve Kullanım Kılavuzu',
      lead:
        ctx.domain +
        ' için GitHub, Cloudflare ve Canlı Sunucu Dağıtımı kanallarına ait 11 hassas alanın ne işe yaradığı, en az ayrıcalıklı izinlerle adım adım nereden temin edileceği, editörün yerleşik denetim adımları ve kamusal şeffaflık–mahremiyet dengesi.',
      idPrefix: 'sby-hassas-',
      fallbackTriggerId: 'secretsGuideBtn',
      sections: buildSections(ctx)
    }, sectionId);
  }

  /**
   * Kılavuz modalını kapatır, sayfa kaydırma kilidini kaldırır ve odağı tetikleyiciye döndürür.
   */
  function closePublishGuide() {
    const modal = document.getElementById('publishGuideModal');
    if (modal) {
      modal.style.display = 'none';
      modal.removeAttribute('data-guide-kind');
    }
    document.body.classList.remove('publish-guide-open');
    const liveRegion = document.getElementById('publishGuideLiveRegion');
    if (liveRegion) liveRegion.textContent = '';

    const returnTarget = (lastFocus && typeof lastFocus.focus === 'function' && document.contains(lastFocus))
      ? lastFocus
      : (document.getElementById(activeFallbackTriggerId) || document.getElementById('publishGuideBtn'));
    lastFocus = null;
    if (returnTarget && typeof returnTarget.focus === 'function') {
      returnTarget.focus();
    }
  }

  /**
   * Modal olay dinleyicilerini (tıklama delegasyonu, canlı arama, Escape, Tab odak döngüsü) bir kez bağlar.
   */
  function bindOnce() {
    if (bound) return;
    const modal = document.getElementById('publishGuideModal');
    if (!modal) return;
    bound = true;

    const searchInput = document.getElementById('publishGuideSearchInput');
    if (searchInput) {
      searchInput.addEventListener('input', function () {
        filterGuideSections(searchInput.value);
      });
    }

    modal.addEventListener('click', function (e) {
      if (e.target === modal) {
        closePublishGuide();
        return;
      }
      const closeBtn = e.target.closest('#publishGuideCloseBtn');
      if (closeBtn) {
        closePublishGuide();
        return;
      }
      const clearBtn = e.target.closest('#publishGuideSearchClearBtn');
      if (clearBtn) {
        const inputEl = document.getElementById('publishGuideSearchInput');
        if (inputEl) {
          inputEl.value = '';
          filterGuideSections('');
          inputEl.focus();
        }
        return;
      }
      const tocLink = e.target.closest('[data-guide-target]');
      if (tocLink) {
        e.preventDefault();
        scrollToGuideSection(tocLink.getAttribute('data-guide-target'));
        return;
      }
      const copyBtn = e.target.closest('.pg-copy-btn');
      if (copyBtn) {
        copyCodeBlock(copyBtn);
      }
    });

    document.addEventListener('keydown', function (e) {
      if (!isGuideOpen()) return;
      if (e.key === 'Escape') {
        const confirmEl = document.getElementById('confirmModal');
        if (confirmEl && confirmEl.style.display === 'flex') return;
        e.preventDefault();
        e.stopPropagation();
        closePublishGuide();
        return;
      }
      if (e.key === 'Tab') {
        const dialog = modal.querySelector('.publish-guide-content');
        const focusables = getFocusableElements(dialog);
        if (focusables.length === 0) {
          e.preventDefault();
          return;
        }
        const first = focusables[0];
        const last = focusables[focusables.length - 1];
        const active = document.activeElement;
        if (!dialog.contains(active)) {
          e.preventDefault();
          first.focus();
          return;
        }
        if (e.shiftKey) {
          if (active === first || active === dialog) {
            e.preventDefault();
            last.focus();
          }
        } else if (active === last) {
          e.preventDefault();
          first.focus();
        }
      }
    });
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', bindOnce);
  } else {
    bindOnce();
  }

  SBS.exportGlobals({
    openPublishGuide,
    closePublishGuide,
    openSecretsGuide,
    closeSecretsGuide: closePublishGuide,
    filterGuideSections
  });
});
