/**
 * @fileoverview "Görünüm" (`tab-appearance`) editör sekmesi:
 * Ziyaretçi sitesinin aydınlık Açık-Matbaa (Editorial Paper) vurgu paleti,
 * tipografik ölçek ve portre çerçeve seçeneklerini yönetir.
 */
window.SalihBeratStudio.registerModule('tabs/tab-appearance', function (SBS) {
  'use strict';

  const { escapeHtml } = SBS.utils;

  function renderAppearanceTab() {
    const app = (SBS.state && SBS.state.appearance) || {};
    const palette = app.accentPalette || 'republic-navy';
    const fontScale = app.fontScale || 'normal';
    const portraitStyle = app.portraitStyle || 'editorial-frame';

    return `
      <div class="section-title">
        <span>Görünüm ve Tipografi (Açık-Matbaa)</span>
        <span class="history-badge latest">WCAG AA/AAA</span>
      </div>

      <div class="card-box">
        <div class="card-box-header">
          <span>Aydınlık Açık-Matbaa Tema Ayrımı</span>
        </div>
        <p class="hint-box" style="margin-bottom:14px;">
          Ziyaretçi sitesi daima yüksek kontrastlı tek aydınlık <strong>Açık-Matbaa</strong> temasıyla (<code>color-scheme: light</code>) ve harici font/CDN olmadan derlenir. Editörün karanlık teması üretilen siteye asla sızmaz.
        </p>

        <div class="form-group">
          <label class="form-label" for="accentPaletteSelect">Vurgu Renk Paleti (WCAG AA/AAA)</label>
          <select id="accentPaletteSelect" class="form-select" onchange="updateState('appearance.accentPalette', this.value)">
            <option value="republic-navy" ${palette === 'republic-navy' ? 'selected' : ''}>Cumhuriyet Laciverti (#163B66)</option>
            <option value="freedom-blue" ${palette === 'freedom-blue' ? 'selected' : ''}>Özgürlük Mavisi (#12498C)</option>
            <option value="sage-ink" ${palette === 'sage-ink' ? 'selected' : ''}>Adaçayı Mürekkebi (#1F5142)</option>
            <option value="slate-ink" ${palette === 'slate-ink' ? 'selected' : ''}>Kurşun Mürekkep (#2B3A4A)</option>
          </select>
        </div>

        <div class="form-group">
          <label class="form-label" for="fontScaleSelect">Okuma Yazı Boyutu Ölçeği</label>
          <select id="fontScaleSelect" class="form-select" onchange="updateState('appearance.fontScale', this.value)">
            <option value="normal" ${fontScale === 'normal' ? 'selected' : ''}>Standart Editoryal (17px)</option>
            <option value="comfortable" ${fontScale === 'comfortable' ? 'selected' : ''}>Rahat Okuma (18px)</option>
            <option value="large" ${fontScale === 'large' ? 'selected' : ''}>Geniş Tipografi (19px)</option>
          </select>
        </div>

        <div class="form-group" style="margin-bottom:0;">
          <label class="form-label" for="portraitStyleSelect">Portre Fotoğrafı Çerçeve Stili</label>
          <select id="portraitStyleSelect" class="form-select" onchange="updateState('appearance.portraitStyle', this.value)">
            <option value="editorial-frame" ${portraitStyle === 'editorial-frame' ? 'selected' : ''}>Editoryal Matbaa Çerçevesi</option>
            <option value="soft-rounded" ${portraitStyle === 'soft-rounded' ? 'selected' : ''}>Yumuşak Yuvarlatılmış Çerçeve</option>
            <option value="minimal-border" ${portraitStyle === 'minimal-border' ? 'selected' : ''}>Yalın İnce Kenarlık</option>
          </select>
        </div>
      </div>
    `;
  }

  SBS.tabs['tab-appearance'] = renderAppearanceTab;
});
