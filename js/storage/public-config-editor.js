/**
 * @fileoverview Yalnızca editör katmanında çalışan kamusal otomasyon ayarları
 * (`otomasyon-ayarlari.json`) düzenleyici, yayın kipi seçici (`release` / `content_only`)
 * ve isteğe bağlı GitHub depo koruma denetimi modülüdür.
 *
 * Güvenlik ayrımı:
 * - Yalnızca kamusal (`public`) alanları `POST /api/automation-config/public` uç noktasına gönderir.
 * - Gizli anahtarlar, tokenlar veya sunucu IP adresleri bu modülden kesinlikle gönderilmez;
 *   gizli veriler yalnızca `tab-secrets` (`secrets-injector.js`) üzerinden `0600` yerel dosyaya yazılır.
 * - Üretilen Zero-JS statik site çıktısına asla dahil edilmez.
 */
window.SalihBeratStudio.registerModule('storage/public-config-editor', function (SBS) {
  'use strict';

  const { escapeHtml, showToast } = SBS.utils;

  let isSavingPublicConfig = false;
  let isCheckingRepoProtection = false;

  /**
   * Yayın kipini (`release` | `content_only`) günceller ve sekme içi etiketleri
   * kullanıcının yazdığı isteğe bağlı notu kaybetmeden yeniler.
   * @param {string} mode - 'release' veya 'content_only'
   */
  function setSelectedPublishMode(mode) {
    const cleanMode = (mode === 'content_only') ? 'content_only' : 'release';
    if (!SBS.ui) SBS.ui = {};
    SBS.ui.publishMode = cleanMode;

    const sel = document.getElementById('publishModeSelect');
    if (sel && sel.value !== cleanMode) {
      sel.value = cleanMode;
    }

    const pubStatus = SBS.persistence.publishStatus || null;
    const autoCfg = (pubStatus && pubStatus.automationConfig) || SBS.persistence.automationConfigStatus || null;
    const pubSum = (autoCfg && autoCfg.publicSummary) || {};
    const currentVer = (pubStatus && pubStatus.currentVersion) || SBS.config.EDITOR_VERSION || 'V1.0.0';
    const nextVer = (pubStatus && pubStatus.nextPublishVersion) || currentVer;
    const autoBump = pubSum.autoBumpPatchIfNoChangelog !== false;
    const autoTag = pubSum.autoTagReleases !== false;

    const hintEl = document.getElementById('publishModeHint');
    if (hintEl) {
      if (cleanMode === 'content_only') {
        hintEl.textContent =
          'İçerik Yayını kipi: Yalnızca site derlenip sunucuya yüklenir ve GitHub\'a sürüm numarası artırılmadan, yeni Git etiketi/Release açılmadan gönderilir. Küçük metin, not veya portre güncellemeleri için idealdir.';
      } else {
        const bumpNote = autoBump
          ? 'bekleyen günlük kaydı yoksa patch sürüm otomatik artırılır'
          : 'autoBumpPatchIfNoChangelog=false nedeniyle sürüm yalnızca DEGISIKLIKLER.md kaydı varsa değişir';
        const tagNote = autoTag
          ? 've semantik vX.Y.Z Git etiketi / Release açılır'
          : '(autoTagReleases=false nedeniyle etiketleme kapalı)';
        hintEl.textContent = `Tam Sürüm Yayını kipi: ${bumpNote} ${tagNote}.`;
      }
    }

    const verBadge = document.getElementById('publishVersionBadge');
    if (verBadge) {
      verBadge.textContent = (cleanMode === 'content_only')
        ? `${currentVer} (Sürüm Sabit)`
        : (nextVer !== currentVer ? `${currentVer} → ${nextVer}` : currentVer);
    }

    const tabBtn = document.getElementById('tabPublishAllBtn');
    if (tabBtn && !tabBtn.disabled) {
      tabBtn.textContent = (cleanMode === 'content_only')
        ? 'Yalnızca İçerik Yayınla (Sürüm Artırmadan)'
        : 'Tek Tıkla Yayınla (Sunucu + GitHub)';
    }
  }

  /**
   * Yayın ve GitHub senkronizasyon kapsamını (`all` | `publish`) günceller ve sekme içi
   * açıklamayı kullanıcının yazdığı isteğe bağlı notu kaybetmeden yeniler.
   * @param {string} scope - 'all' veya 'publish'
   */
  function setSelectedSyncScope(scope) {
    const cleanScope = (scope === 'publish') ? 'publish' : 'all';
    if (!SBS.ui) SBS.ui = {};
    SBS.ui.syncScope = cleanScope;

    const sel = document.getElementById('publishSyncScopeSelect');
    if (sel && sel.value !== cleanScope) {
      sel.value = cleanScope;
    }

    const hintEl = document.getElementById('publishSyncScopeHint');
    if (hintEl) {
      hintEl.textContent = cleanScope === 'all'
        ? "Tam Kapsam (syncScope: 'all'): Ana sayfa, notlar, tüm bağımsız not sayfaları, portre/medya varlıkları ve proje kaynak dosyaları tek tıkla otomatik derlenip eşitlenir; terminal gerekmez."
        : "Yalnızca Çıktı Paketi (publish): Sadece üretilen statik site (son-hal/), değişiklik günlüğü ve sürüm dosyaları eşitlenir; diğer yerel geliştirme dosyaları yayın dışında tutulur.";
    }
  }

  /**
   * Kamusal otomasyon ayarları formunu (`#publicAutomationConfigForm`) doğrular ve
   * `POST /api/automation-config/public` ile `otomasyon-ayarlari.json` dosyasına kaydeder.
   * @param {Event} [event] - Form gönderim olayı
   * @returns {Promise<Object|null>} Sunucu yanıtı
   */
  async function submitPublicAutomationConfig(event) {
    if (event && typeof event.preventDefault === 'function') {
      event.preventDefault();
    }
    if (isSavingPublicConfig) return null;

    const statusEl = document.getElementById('publicConfigStatus');
    const saveBtn = document.getElementById('savePublicConfigBtn');
    const setStatus = (tone, htmlOrText, isHtml) => {
      if (!statusEl) return;
      statusEl.className = 'son-hal-inline-status is-' + tone;
      if (isHtml) {
        statusEl.innerHTML = htmlOrText;
      } else {
        statusEl.textContent = String(htmlOrText || '');
      }
    };

    if (SBS.persistence.serverSonHalAvailable === null && typeof SBS.api.detectSonHalEndpoint === 'function') {
      await SBS.api.detectSonHalEndpoint();
    }
    if (!SBS.persistence.serverSonHalAvailable) {
      setStatus('error', 'Kamusal otomasyon ayarlarını kaydetmek için editörü yerel sunucuyla (python3 baslat.py) açın.');
      showToast('Yerel sunucu (baslat.py) aktif değil.');
      return null;
    }

    const val = (id) => {
      const el = document.getElementById(id);
      return el ? String(el.value || '').trim() : '';
    };
    const checked = (id) => {
      const el = document.getElementById(id);
      return Boolean(el && el.checked);
    };

    const sshPortNum = Number.parseInt(val('pubCfgSshPort'), 10);
    const maxReqMbNum = Number.parseInt(val('pubCfgMaxRequestMb'), 10);

    if (!Number.isFinite(sshPortNum) || sshPortNum < 1 || sshPortNum > 65535) {
      setStatus('error', 'SSH portu 1 ile 65535 arasında geçerli bir tam sayı olmalıdır.');
      return null;
    }
    if (!Number.isFinite(maxReqMbNum) || maxReqMbNum < 1 || maxReqMbNum > 100) {
      setStatus('error', 'İstek boyut sınırı (MB) 1 ile 100 arasında olmalıdır.');
      return null;
    }

    const publicPayload = {
      site: {
        editorMaxRequestMb: maxReqMbNum
      },
      serverDeploy: {
        method: val('pubCfgDeployMethod') || 'auto',
        sshUser: val('pubCfgSshUser'),
        sshPort: sshPortNum,
        webRoot: val('pubCfgWebRoot')
      },
      githubSync: {
        enabled: checked('pubCfgGhEnabled'),
        remoteUrl: val('pubCfgGhRemoteUrl'),
        branch: val('pubCfgGhBranch') || 'main',
        autoTagReleases: checked('pubCfgGhAutoTag'),
        autoSyncOnExport: checked('pubCfgGhAutoSyncOnExport')
      },
      cloudflare: {
        purgeOnPublish: checked('pubCfgCfPurgeOnPublish'),
        autoPurgeOnExport: checked('pubCfgCfAutoPurgeOnExport')
      },
      publishOptions: {
        autoBumpPatchIfNoChangelog: checked('pubCfgAutoBumpPatch')
      }
    };

    isSavingPublicConfig = true;
    if (saveBtn) saveBtn.disabled = true;
    setStatus('working', 'Kamusal ayarlar sızıntı güvenlik kapısından geçirilerek kaydediliyor...');

    try {
      const res = await fetch('/api/automation-config/public', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ public: publicPayload })
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data || !data.ok) {
        const fieldErrors = Array.isArray(data && data.fieldErrors) ? data.fieldErrors : [];
        if (fieldErrors.length) {
          const errHtml = '<div><strong>Doğrulama hatası:</strong></div>'
            + fieldErrors.map(fe => `<div><code>${escapeHtml(fe.field || '')}</code>: ${escapeHtml(fe.message || '')}</div>`).join('');
          setStatus('error', errHtml, true);
        } else {
          setStatus('error', (data && (data.message || data.error)) || ('Kamusal ayarlar kaydedilemedi (HTTP ' + res.status + ').'));
        }
        showToast(data && data.status === 'secret_blocked'
          ? 'Güvenlik engeli: Kamusal alana gizli bilgi yazılamaz.'
          : 'Kamusal ayar doğrulaması başarısız oldu.');
        return data;
      }

      if (data.configStatus) {
        SBS.persistence.automationConfigStatus = data.configStatus;
      }
      SBS.persistence.lastPublicConfigMessage = data.message || 'Kamusal otomasyon ayarları kaydedildi.';
      SBS.ui.publicConfigPanelOpen = true;
      setStatus('success', SBS.persistence.lastPublicConfigMessage);
      showToast('Kamusal ayarlar otomasyon-ayarlari.json dosyasına kaydedildi.');
      if (typeof SBS.api.detectPublishPipelineStatus === 'function') {
        await SBS.api.detectPublishPipelineStatus();
      }
      return data;
    } catch (err) {
      const msg = (err && err.message) ? err.message : String(err);
      setStatus('error', 'Kamusal ayarlar kaydedilemedi: ' + msg);
      showToast('Kamusal ayar kayıt hatası: ' + msg);
      return null;
    } finally {
      if (saveBtn) saveBtn.disabled = false;
      isSavingPublicConfig = false;
    }
  }

  /**
   * GitHub depo/dal koruma ayarlarını yayın ana hattından bağımsız olarak isteğe bağlı denetler.
   * @returns {Promise<Object|null>} Denetim yanıtı
   */
  async function triggerRepoProtectionCheck() {
    if (isCheckingRepoProtection) return null;
    const btn = document.getElementById('checkRepoProtectionBtn');
    const statusEl = document.getElementById('repoProtectionStatus');
    const setStatus = (tone, msg) => {
      if (!statusEl) return;
      statusEl.style.display = 'block';
      statusEl.className = 'son-hal-inline-status is-' + tone;
      statusEl.textContent = String(msg || '');
    };

    if (SBS.persistence.serverSonHalAvailable === null && typeof SBS.api.detectSonHalEndpoint === 'function') {
      await SBS.api.detectSonHalEndpoint();
    }
    if (!SBS.persistence.serverSonHalAvailable) {
      setStatus('error', 'Depo koruma denetimi için editörü python3 baslat.py ile başlatın.');
      return null;
    }

    isCheckingRepoProtection = true;
    if (btn) btn.disabled = true;
    setStatus('working', 'GitHub depo ve dal koruma kuralları denetleniyor...');

    try {
      const res = await fetch('/api/github-sync/repo-protection', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ dryRun: false })
      });
      const data = await res.json().catch(() => ({}));
      const tone = (data && data.ok)
        ? 'success'
        : ((data && (data.status === 'skipped' || data.status === 'permission_limited')) ? 'warning' : 'error');
      const msg = (data && (data.message || data.error)) || 'Depo koruma denetimi tamamlandı.';
      setStatus(tone, msg);
      showToast(tone === 'success' ? 'GitHub depo koruması doğrulandı.' : msg);
      return data;
    } catch (err) {
      const msg = (err && err.message) ? err.message : String(err);
      setStatus('error', 'Depo koruma denetimi hatası: ' + msg);
      showToast('Depo koruma denetimi hatası.');
      return null;
    } finally {
      if (btn) btn.disabled = false;
      isCheckingRepoProtection = false;
    }
  }

  SBS.exportGlobals({
    setSelectedPublishMode,
    setSelectedSyncScope,
    submitPublicAutomationConfig,
    triggerRepoProtectionCheck
  });
});
