/**
 * @fileoverview Politika ve düşünce notlarındaki isimlendirilmiş satır-içi görseller
 * (`notes[].inlineImages[].name`) için `#görsel-ismi#` belirteci ayrıştırıcısı,
 * çakışma önlemeli ad normalizasyonu ve `<figure>` `ImageObject` üreticisi.
 */
window.SalihBeratStudio.registerModule('generator/inline-image-resolver', function (SBS) {
  'use strict';

  const { escapeHtml, slugifyTurkish, sanitizeStaticMediaSrc } = SBS.utils;

  function normalizeImageKey(rawName, fallback = 'gorsel') {
    return slugifyTurkish(rawName, fallback).slice(0, 48) || fallback;
  }

  function deriveImageKeyFromFilename(filename, fallback = 'gorsel') {
    const base = String(filename || '').replace(/\.[^.]+$/, '');
    return normalizeImageKey(base, fallback);
  }

  function ensureUniqueImageKey(candidate, existingKeys, fallback = 'gorsel') {
    const base = normalizeImageKey(candidate, fallback);
    if (!existingKeys.has(base)) {
      existingKeys.add(base);
      return base;
    }
    let n = 2;
    while (existingKeys.has(base + '-' + n)) {
      n += 1;
    }
    const unique = base + '-' + n;
    existingKeys.add(unique);
    return unique;
  }

  function replaceImageTokenInText(text, oldKey, newKey) {
    if (!oldKey || !newKey || oldKey === newKey) return String(text || '');
    const escapedOld = oldKey.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const re = new RegExp('#' + escapedOld + '#', 'g');
    return String(text || '').replace(re, '#' + newKey + '#');
  }

  function createInlineImageContext(note, opts) {
    const o = opts || {};
    const inlineAssets = Boolean(o.inlineAssets);
    const mediaPlan = o.noteMediaPlan || null;
    const imgs = (note && Array.isArray(note.inlineImages)) ? note.inlineImages : [];
    const byName = new Map();
    const usedIds = new Set();

    imgs.forEach(img => {
      if (!img || !img.name) return;
      const safeSrc = sanitizeStaticMediaSrc(img.src || '', 'image');
      if (!safeSrc) return;
      const resolvedSrc = (!inlineAssets && mediaPlan && mediaPlan.srcByNoteImgId && mediaPlan.srcByNoteImgId.has(note.id + '::' + img.id))
        ? mediaPlan.srcByNoteImgId.get(note.id + '::' + img.id)
        : safeSrc;
      byName.set(normalizeImageKey(img.name), {
        id: img.id,
        name: normalizeImageKey(img.name),
        src: resolvedSrc,
        alt: String(img.alt || (note && note.title) || 'Not görseli').trim(),
        caption: String(img.caption || '').trim(),
        width: Number(img.width) || 960,
        height: Number(img.height) || 540
      });
    });

    function renderFigure(key) {
      const item = byName.get(normalizeImageKey(key));
      if (!item) return '';
      usedIds.add(item.id);
      const figCap = item.caption
        ? `<figcaption itemprop="caption">${escapeHtml(item.caption)}</figcaption>`
        : '';
      return `
        <figure class="note-inline-figure" itemscope itemtype="https://schema.org/ImageObject">
          <img src="${escapeHtml(item.src)}" alt="${escapeHtml(item.alt)}" width="${item.width}" height="${item.height}" loading="lazy" decoding="async" itemprop="contentUrl">
          ${figCap}
        </figure>
      `;
    }

    function renderRemainingFigures() {
      const remaining = [];
      byName.forEach(item => {
        if (!usedIds.has(item.id)) {
          remaining.push(renderFigure(item.name));
        }
      });
      if (!remaining.length) return '';
      return `<section class="note-gallery-section" aria-label="Not görselleri">${remaining.join('\n')}</section>`;
    }

    return {
      byName,
      renderFigure,
      renderRemainingFigures
    };
  }

  function renderProseParagraphsWithImages(rawBody, note, opts) {
    const ctx = createInlineImageContext(note, opts);
    const blocks = String(rawBody || '')
      .replace(/\r\n?/g, '\n')
      .split(/\n{2,}/)
      .map(b => b.trim())
      .filter(Boolean);

    const tokenRe = /#([a-z0-9-]+)#/g;
    const htmlParts = [];

    blocks.forEach(block => {
      let lastIdx = 0;
      let match;
      let hasToken = false;
      const segments = [];
      tokenRe.lastIndex = 0;

      while ((match = tokenRe.exec(block)) !== null) {
        const key = match[1];
        if (!ctx.byName.has(key)) continue;
        hasToken = true;
        const before = block.slice(lastIdx, match.index).trim();
        if (before) segments.push({ type: 'text', value: before });
        segments.push({ type: 'image', key });
        lastIdx = tokenRe.lastIndex;
      }

      if (!hasToken) {
        const linesHtml = block
          .split('\n')
          .map(ln => SBS.generator.renderInlineLinksInText(ln.trim(), opts))
          .join('<br>');
        htmlParts.push(`<p>${linesHtml}</p>`);
        return;
      }

      const tail = block.slice(lastIdx).trim();
      if (tail) segments.push({ type: 'text', value: tail });

      segments.forEach(seg => {
        if (seg.type === 'image') {
          htmlParts.push(ctx.renderFigure(seg.key));
        } else {
          const linesHtml = seg.value
            .split('\n')
            .map(ln => SBS.generator.renderInlineLinksInText(ln.trim(), opts))
            .join('<br>');
          htmlParts.push(`<p>${linesHtml}</p>`);
        }
      });
    });

    const tailGallery = ctx.renderRemainingFigures();
    if (tailGallery) htmlParts.push(tailGallery);
    return htmlParts.join('\n');
  }

  SBS.generator.normalizeImageKey = normalizeImageKey;
  SBS.generator.deriveImageKeyFromFilename = deriveImageKeyFromFilename;
  SBS.generator.ensureUniqueImageKey = ensureUniqueImageKey;
  SBS.generator.replaceImageTokenInText = replaceImageTokenInText;
  SBS.generator.renderProseParagraphsWithImages = renderProseParagraphsWithImages;
});
