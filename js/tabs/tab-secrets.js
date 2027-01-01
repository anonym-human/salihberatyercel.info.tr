/**
 * @fileoverview "Hassas Bilgiler" (`tab-secrets`) izole editör sekmesi:
 * 3 kanal / 11 hassas alan için maskeli girişler, `POST /api/automation-config/inject`
 * enjeksiyonu ve ortak kılavuz modalı (`openSecretsGuide`) tetikleyicisini sunar.
 */
window.SalihBeratStudio.registerModule('tabs/tab-secrets', function (SBS) {
  'use strict';

  const { escapeHtml } = SBS.utils;

  function renderSensitiveFieldBlock(field, presence, sources) {
    const isSet = Boolean(presence && presence[field.presenceKey]);
    const src = (sources && sources[field.dotPath]) || '';
    let badgeClass = 'secrets-presence-badge';
    let badgeText = 'Boş';
    if (isSet) {
      if (src === 'env') {
        badgeClass = 'secrets-presence-badge is-env';
        badgeText = 'Kayıtlı • Ortam (env)';
      } else if (src === 'legacy_env') {
        badgeClass = 'secrets-presence-badge is-env';
        badgeText = 'Kayıtlı • .env';
      } else {
        badgeClass = 'secrets-presence-badge is-set';
        badgeText = 'Kayıtlı • Yerel (0600)';
      }
    }
    const clearDisplay = (isSet && src === 'local') ? 'inline-flex' : 'none';
    const placeholderText = isSet
      ? 'Kayıtlı değer korunuyor — değiştirmek için yeni değer girin'
      : field.placeholder;

    return `
      <div class="secrets-field-block">
        <div class="secrets-field-top">
          <label class="secrets-field-label" for="${escapeHtml(field.inputId)}">${escapeHtml(field.label)}</label>
          <div class="secrets-field-badges">
            <span class="${badgeClass}" data-presence-badge="${escapeHtml(field.dotPath)}">${escapeHtml(badgeText)}</span>
            <button type="button" class="secrets-help-jump-btn" data-guide-section="${escapeHtml(field.guideSectionId || (field.section + '-' + field.key))}" onclick="openSecretsGuide(this)">Nasıl temin edilir?</button>
          </div>
        </div>
        <div class="secrets-input-wrap">
          <input
            type="password"
            id="${escapeHtml(field.inputId)}"
            class="form-input"
            data-sensitive-field="${escapeHtml(field.dotPath)}"
            autocomplete="off"
            autocorrect="off"
            autocapitalize="off"
            spellcheck="false"
            placeholder="${escapeHtml(placeholderText)}"
          >
          <button
            type="button"
            class="secrets-toggle-btn"
            data-toggle-secret-input="${escapeHtml(field.inputId)}"
            aria-pressed="false"
            aria-label="${escapeHtml(field.label)} değerini göster veya gizle"
            onclick="toggleSecretInputVisibility(this)"
          >Göster</button>
        </div>
        <div class="secrets-field-meta">
          <div>Hedef anahtar: <span class="secrets-field-key">sensitive.${escapeHtml(field.dotPath)}</span></div>
          <div>${escapeHtml(field.formatHint)}</div>
          <label class="secrets-clear-toggle" data-clear-wrap="${escapeHtml(field.dotPath)}" style="display:${clearDisplay};">
            <input type="checkbox" data-clear-sensitive-field="${escapeHtml(field.dotPath)}">
            <span>Kayıtlı değeri temizle (boşalt)</span>
          </label>
        </div>
        <div class="studio-field-error" data-sensitive-error="${escapeHtml(field.dotPath)}" role="alert" style="display:none;"></div>
      </div>
    `;
  }

  function renderSecretsTab() {
    const serverAvailable = Boolean(SBS.persistence.serverSonHalAvailable);
    const pubStatus = SBS.persistence.publishStatus || null;
    const ac = (pubStatus && pubStatus.automationConfig) || SBS.persistence.automationConfigStatus || {};
    const presence = (ac && ac.sensitivePresence) || {};
    const sources = (ac && ac.sensitiveFieldSources) || {};
    const hasLocal = Boolean(ac && ac.hasLocalConfigFile);
    const permsOk = Boolean(ac && ac.localConfigPermsOk);
    const guardOk = ac.secretGuardOk !== false && ac.ok !== false;

    const ctx = (SBS.guides && typeof SBS.guides.buildSecretsGuideContext === 'function')
      ? SBS.guides.buildSecretsGuideContext(SBS.state)
      : { domain: 'salihberatyercel.info.tr', repoUrl: 'https://github.com/salihberatyercel/salihberatyercel.info.tr' };
    const groups = (SBS.guides && typeof SBS.guides.buildSecretsFieldGroups === 'function')
      ? SBS.guides.buildSecretsFieldGroups(ctx)
      : [];

    const guardClass = !serverAvailable ? 'is-warn' : (guardOk ? 'is-ok' : 'is-error');
    const guardText = !serverAvailable ? 'Yerel Sunucu Bekleniyor' : (guardOk ? 'Güvenlik Kapısı: Temiz' : 'GÜVENLİK ENGELİ');
    const permsClass = !serverAvailable ? 'is-warn' : (hasLocal ? (permsOk ? 'is-ok' : 'is-warn') : 'is-warn');
    const permsText = !serverAvailable ? 'python3 baslat.py gerekli' : (hasLocal ? (permsOk ? 'chmod 600 • Hazır' : 'İzin Sıkılaştırılacak (600)') : 'Enjeksiyonda Oluşturulacak');

    return `
      <div class="section-title">
        <span>Hassas Bilgiler ve Güvenli Enjeksiyon</span>
        <span class="history-badge latest">Sıfır Sızıntı</span>
      </div>

      <div class="card-box">
        <div class="card-box-header">
          <span>Hedef Yerel Dosya: otomasyon-ayarlari.yerel.json</span>
          <span class="history-badge ${serverAvailable ? 'latest' : ''}" id="secretsServerBadge">${serverAvailable ? 'Yerel Sunucu Bağlı' : 'Çevrimdışı'}</span>
        </div>
        <div class="secrets-pill-row">
          <span class="secrets-shield-pill is-ok">.gitignore Korumalı</span>
          <span class="secrets-shield-pill ${permsClass}" id="secretsPermsPill">${escapeHtml(permsText)}</span>
          <span class="secrets-shield-pill ${guardClass}" id="secretsGuardPill">${escapeHtml(guardText)}</span>
          <span class="secrets-shield-pill is-ok">Zero-JS Çıktıdan İzole</span>
        </div>
        <p class="secrets-channel-desc" style="margin-bottom:8px;">
          Girdiğiniz anahtar ve belirteçler yalnızca bilgisayarınızdaki <code>otomasyon-ayarlari.yerel.json</code> dosyasına (<code>0600</code> izinli, atomik JSON kaçışıyla) yazılır. <strong>localStorage</strong>, <code>SBS.state</code>, <code>otomasyon-ayarlari.json</code>, GitHub ve üretilen <code>son-hal/</code> statik sitesine <strong>asla</strong> aktarılmaz.
        </p>
        <div class="secrets-guide-actions">
          <button type="button" class="action-btn guide-btn" id="secretsGuideBtn" onclick="openSecretsGuide()">
            Hassas Bilgiler Kılavuzu
          </button>
          <button type="button" class="btn-sm btn-secondary" onclick="openPublishGuide('hassas-bilgiler')">
            Genel Editör Kılavuzu
          </button>
          <button type="button" class="btn-sm btn-secondary" onclick="switchTab('tab-publish')">
            Çıktı &amp; Yayın'a Geç
          </button>
        </div>
      </div>

      <form id="secretsInjectionForm" autocomplete="off" novalidate onsubmit="return submitSensitiveInjection(event)">
        ${groups.map(group => `
          <div class="card-box secrets-channel-card">
            <div class="card-box-header">
              <span>${escapeHtml(group.title)}</span>
              <span class="history-badge studio-mono">${escapeHtml(group.badge)}</span>
            </div>
            <p class="secrets-channel-desc">${escapeHtml(group.description)}</p>
            ${group.fields.map(field => renderSensitiveFieldBlock(field, presence, sources)).join('')}
          </div>
        `).join('')}

        <div class="card-box">
          <div class="secrets-action-bar" style="margin-top:0;">
            <button type="submit" class="action-btn primary" id="injectSecretsBtn">
              Bilgileri enjekte et
            </button>
            <button type="button" class="action-btn" id="clearSecretsFormBtn" onclick="scrubSensitiveFormMemory(true)">
              Formu Temizle
            </button>
          </div>
          <div id="secretsInjectStatus" class="son-hal-inline-status" role="status" aria-live="polite">
            ${serverAvailable
              ? 'Hazır: Yalnızca güncellemek istediğiniz hassas alanları doldurup "Bilgileri enjekte et" düğmesine basın; enjeksiyon sonrası form otomatik temizlenir.'
              : 'Yerel sunucu (python3 baslat.py) bağlantısı bekleniyor; çevrimdışı modda yukarıdaki "Hassas Bilgiler Kılavuzu" düğmesinden temin rehberini inceleyebilirsiniz.'}
          </div>
        </div>
      </form>
    `;
  }

  SBS.tabs['tab-secrets'] = renderSecretsTab;
});
