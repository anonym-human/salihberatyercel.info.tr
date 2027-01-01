/**
 * @fileoverview "Son Hal Test" düğmesi tıklandığında üretilen Zero-JS çok sayfalı
 * statik site çıktısını doğrudan proje kökündeki `son-hal/` klasörüne temiz ve
 * taşınabilir biçimde aktarır; bu modül yalnızca editör katmanında çalışır ve
 * dışa aktarılan statik site dosyalarına kesinlikle sızmaz.
 */
window.SalihBeratStudio.registerModule('storage/son-hal-export', function (SBS) {
  'use strict';

  const { formatTimeShort, showToast } = SBS.utils;

  let isExportingSonHal = false;

  /**
   * Yerel sunucunun Cloudflare otomatik Purge Everything yapılandırma durumunu
   * (`/api/cloudflare/status`) gizli anahtar sızdırmadan algılar.
   * @returns {Promise<Object|null>} Durum özeti veya sunucu yoksa null
   */
  async function detectCloudflarePurgeStatus() {
    if (window.location.protocol !== 'http:' && window.location.protocol !== 'https:') {
      SBS.persistence.cloudflareStatus = null;
      return null;
    }
    try {
      const res = await fetch('/api/cloudflare/status', { method: 'GET', cache: 'no-store' });
      if (!res.ok) {
        SBS.persistence.cloudflareStatus = null;
        return null;
      }
      const ctype = (res.headers.get('content-type') || '').toLowerCase();
      if (ctype.indexOf('json') === -1) {
        SBS.persistence.cloudflareStatus = null;
        return null;
      }
      const data = await res.json();
      if (!data || !data.ok) {
        SBS.persistence.cloudflareStatus = null;
        return null;
      }
      SBS.persistence.cloudflareStatus = data;
      if (data.lastPurge) {
        SBS.persistence.lastCloudflarePurge = data.lastPurge;
      }
      if (SBS.ui && SBS.ui.activeTab === 'tab-publish' && typeof SBS.api.renderTabContent === 'function') {
        SBS.api.renderTabContent();
      } else if (SBS.ui && SBS.ui.activeTab === 'tab-secrets' && typeof SBS.api.refreshSecretsStatusBadges === 'function') {
        SBS.api.refreshSecretsStatusBadges();
      }
      return data;
    } catch (e) {
      SBS.persistence.cloudflareStatus = null;
      return null;
    }
  }

  /**
   * Yerel sunucunun GitHub otomatik senkronizasyon durumunu
   * (`/api/github-sync/status`) gizli anahtar sızdırmadan algılar.
   * @returns {Promise<Object|null>} Durum özeti veya sunucu yoksa null
   */
  async function detectGithubSyncStatus() {
    if (window.location.protocol !== 'http:' && window.location.protocol !== 'https:') {
      SBS.persistence.githubSyncStatus = null;
      return null;
    }
    try {
      const res = await fetch('/api/github-sync/status', { method: 'GET', cache: 'no-store' });
      if (!res.ok) {
        SBS.persistence.githubSyncStatus = null;
        return null;
      }
      const ctype = (res.headers.get('content-type') || '').toLowerCase();
      if (ctype.indexOf('json') === -1) {
        SBS.persistence.githubSyncStatus = null;
        return null;
      }
      const data = await res.json();
      if (!data || !data.ok) {
        SBS.persistence.githubSyncStatus = null;
        return null;
      }
      SBS.persistence.githubSyncStatus = data;
      if (data.lastSync) {
        SBS.persistence.lastGithubSync = data.lastSync;
      }
      if (SBS.ui && SBS.ui.activeTab === 'tab-publish' && typeof SBS.api.renderTabContent === 'function') {
        SBS.api.renderTabContent();
      } else if (SBS.ui && SBS.ui.activeTab === 'tab-secrets' && typeof SBS.api.refreshSecretsStatusBadges === 'function') {
        SBS.api.refreshSecretsStatusBadges();
      }
      return data;
    } catch (e) {
      SBS.persistence.githubSyncStatus = null;
      return null;
    }
  }

  /**
   * Yerel sunucunun birleşik tek-tık yayın hazırlık durumunu (`/api/publish/status`)
   * gizli anahtar sızdırmadan algılar.
   * @returns {Promise<Object|null>} Birleşik yayın durumu veya sunucu yoksa null
   */
  async function detectPublishPipelineStatus() {
    if (window.location.protocol !== 'http:' && window.location.protocol !== 'https:') {
      SBS.persistence.publishStatus = null;
      return null;
    }
    try {
      const res = await fetch('/api/publish/status', { method: 'GET', cache: 'no-store' });
      if (!res.ok) {
        SBS.persistence.publishStatus = null;
        return null;
      }
      const ctype = (res.headers.get('content-type') || '').toLowerCase();
      if (ctype.indexOf('json') === -1) {
        SBS.persistence.publishStatus = null;
        return null;
      }
      const data = await res.json();
      if (!data || !data.ok) {
        SBS.persistence.publishStatus = null;
        return null;
      }
      SBS.persistence.publishStatus = data;
      if (data.automationConfig) SBS.persistence.automationConfigStatus = data.automationConfig;
      if (data.cloudflare) SBS.persistence.cloudflareStatus = data.cloudflare;
      if (data.lastPurge) SBS.persistence.lastCloudflarePurge = data.lastPurge;
      if (data.github) SBS.persistence.githubSyncStatus = data.github;
      if (data.lastSync) SBS.persistence.lastGithubSync = data.lastSync;
      if (data.lastPublish && !SBS.persistence.lastPublishResult) {
        SBS.persistence.lastPublishResult = data.lastPublish;
      }
      if (SBS.ui && SBS.ui.activeTab === 'tab-publish' && typeof SBS.api.renderTabContent === 'function') {
        SBS.api.renderTabContent();
      } else if (SBS.ui && SBS.ui.activeTab === 'tab-secrets' && typeof SBS.api.refreshSecretsStatusBadges === 'function') {
        SBS.api.refreshSecretsStatusBadges();
      }
      return data;
    } catch (e) {
      SBS.persistence.publishStatus = null;
      return null;
    }
  }

  /**
   * Yerel sunucudan otomasyon yapılandırma durumunu (`/api/automation-config/status`)
   * hiçbir gizli değer almadan yeniler.
   * @returns {Promise<Object|null>} Sır içermeyen yapılandırma özeti
   */
  async function detectAutomationConfigStatus() {
    if (window.location.protocol !== 'http:' && window.location.protocol !== 'https:') {
      SBS.persistence.automationConfigStatus = null;
      return null;
    }
    try {
      const res = await fetch('/api/automation-config/status', { method: 'GET', cache: 'no-store' });
      if (!res.ok) return null;
      const data = await res.json().catch(() => null);
      if (!data || !data.apiOk) return null;
      SBS.persistence.automationConfigStatus = data;
      if (SBS.ui && SBS.ui.activeTab === 'tab-publish' && typeof SBS.api.renderTabContent === 'function') {
        SBS.api.renderTabContent();
      } else if (SBS.ui && SBS.ui.activeTab === 'tab-secrets' && typeof SBS.api.refreshSecretsStatusBadges === 'function') {
        SBS.api.refreshSecretsStatusBadges();
      }
      return data;
    } catch (e) {
      return null;
    }
  }

  /**
   * Yerel `.gitignore` korumalı `otomasyon-ayarlari.yerel.json` dosyasını yoksa `0600` izinle oluşturur.
   * @returns {Promise<Object|null>} İşlem sonucu
   */
  async function initLocalAutomationConfig() {
    try {
      if (SBS.persistence.serverSonHalAvailable === null) {
        await detectSonHalEndpoint();
      }
      if (!SBS.persistence.serverSonHalAvailable) {
        showToast('Yerel yapılandırma oluşturmak için editörü python3 baslat.py ile açın.');
        return null;
      }
      const res = await fetch('/api/automation-config/init', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({})
      });
      const data = await res.json().catch(() => null);
      if (data && data.status) {
        SBS.persistence.automationConfigStatus = data.status;
      }
      await detectPublishPipelineStatus();
      showToast((data && data.message) || 'Yerel gizli yapılandırma dosyası kontrol edildi.');
      return data;
    } catch (e) {
      showToast('Yerel yapılandırma dosyası oluşturulamadı.');
      return null;
    }
  }

  /**
   * Yerel dosyadaki hassas olmayan (`public`) ayarları arındırarak GitHub'da takip edilen
   * `otomasyon-ayarlari.json` dosyasına senkronize eder (`sensitive` alanı daima boş kalır).
   * @returns {Promise<Object|null>} Senkron sonucu
   */
  async function syncPublicAutomationConfig() {
    try {
      if (SBS.persistence.serverSonHalAvailable === null) {
        await detectSonHalEndpoint();
      }
      if (!SBS.persistence.serverSonHalAvailable) {
        showToast('Kamusal ayar senkronizasyonu için editörü python3 baslat.py ile açın.');
        return null;
      }
      const res = await fetch('/api/automation-config/sync', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({})
      });
      const data = await res.json().catch(() => null);
      await detectPublishPipelineStatus();
      if (data && data.ok) {
        showToast(data.message || 'Kamusal ayarlar arındırılarak senkronize edildi.');
      } else {
        showToast((data && data.message) || 'Güvenlik kapısı senkronizasyonu durdurdu.');
      }
      return data;
    } catch (e) {
      showToast('Kamusal ayar senkronizasyonu tamamlanamadı.');
      return null;
    }
  }

  /**
   * Editör yerel HTTP sunucusunun (`/api/export-son-hal`) çalışıp çalışmadığını algılar.
   * @returns {Promise<boolean>} Yerel sunucu uç noktası aktifse true
   */
  async function detectSonHalEndpoint() {
    if (window.location.protocol !== 'http:' && window.location.protocol !== 'https:') {
      SBS.persistence.serverSonHalAvailable = false;
      return false;
    }
    try {
      const res = await fetch('/api/export-son-hal', { method: 'GET', cache: 'no-store' });
      if (!res.ok) {
        SBS.persistence.serverSonHalAvailable = false;
        return false;
      }
      const ctype = (res.headers.get('content-type') || '').toLowerCase();
      if (ctype.indexOf('json') === -1) {
        SBS.persistence.serverSonHalAvailable = false;
        return false;
      }
      const data = await res.json();
      SBS.persistence.serverSonHalAvailable = Boolean(data && data.ok);
      if (SBS.persistence.serverSonHalAvailable) {
        await detectPublishPipelineStatus();
        if (!SBS.persistence.cloudflareStatus) {
          await detectCloudflarePurgeStatus();
        }
        if (!SBS.persistence.githubSyncStatus) {
          await detectGithubSyncStatus();
        }
      }
      return SBS.persistence.serverSonHalAvailable;
    } catch (e) {
      SBS.persistence.serverSonHalAvailable = false;
      return false;
    }
  }

  /**
   * "Son Hal Test" aktarım durumunu editör önizleme üst çubuğunda (`#sonHalFeedbackBar`)
   * ve açık ise "Çıktı & Yayın" sekmesinde (`#sonHalExportStatus`) günceller.
   * @param {'working'|'success'|'warning'|'error'} statusType - Geri bildirim durumu
   * @param {string} message - Kullanıcıya gösterilecek sade durum mesajı
   * @param {Object} [extra] - Ek seçenekler (`{ previewUrl?: string }`)
   */
  function renderSonHalFeedback(statusType, message, extra) {
    const bar = document.getElementById('sonHalFeedbackBar');
    const textEl = document.getElementById('sonHalFeedbackText');
    const linkEl = document.getElementById('sonHalOpenLink');
    const publishStatusEl = document.getElementById('sonHalExportStatus');
    const opts = (extra && typeof extra === 'object') ? extra : {};

    if (bar && textEl) {
      bar.className = 'son-hal-feedback-bar is-' + statusType;
      bar.style.display = 'flex';
      textEl.textContent = String(message || '');
      if (linkEl) {
        if (opts.previewUrl && (statusType === 'success' || statusType === 'warning')) {
          linkEl.setAttribute('href', opts.previewUrl);
          linkEl.style.display = 'inline-flex';
        } else {
          linkEl.style.display = 'none';
        }
      }
    }

    if (publishStatusEl) {
      publishStatusEl.className = 'son-hal-inline-status is-' + statusType;
      publishStatusEl.textContent = String(message || '');
    }
  }

  /**
   * Editördeki "Son Hal Test" durum bildirim çubuğunu kapatır.
   */
  function closeSonHalFeedback() {
    const bar = document.getElementById('sonHalFeedbackBar');
    if (bar) bar.style.display = 'none';
  }

  /**
   * `file://` protokolünde `File System Access API` desteği varsa seçilen `son-hal/`
   * dizinine tüm statik site dosyalarını yazar ve eski/yetim dosyaları temizler.
   * @param {FileSystemDirectoryHandle} dirHandle - Hedef `son-hal/` dizin tutamacı
   * @param {Array<{path: string, content: string}>} files - Yazılacak dosyalar
   */
  async function writeBundleViaDirectoryHandle(dirHandle, files) {
    const perm = await dirHandle.requestPermission({ mode: 'readwrite' });
    if (perm !== 'granted') {
      throw new Error('son-hal/ klasörüne yazma izni verilmedi.');
    }

    const rootKeep = new Set();
    const assetsKeep = new Set();

    for (const fileItem of files) {
      const cleanPath = String(fileItem.path || '').replace(/^\/+/, '');
      const parts = cleanPath.split('/').filter(Boolean);
      const writePayload = fileItem.encoding === 'base64'
        ? (SBS.assets && typeof SBS.assets.base64ToUint8Array === 'function'
            ? SBS.assets.base64ToUint8Array(fileItem.content)
            : Uint8Array.from(atob(String(fileItem.content || '')), c => c.charCodeAt(0)))
        : String(fileItem.content || '');
      if (parts.length === 1) {
        const fname = parts[0];
        rootKeep.add(fname);
        const fh = await dirHandle.getFileHandle(fname, { create: true });
        const writable = await fh.createWritable();
        await writable.write(writePayload);
        await writable.close();
      } else if (parts.length === 2 && parts[0] === 'assets') {
        const assetName = parts[1];
        assetsKeep.add(assetName);
        const assetsDir = await dirHandle.getDirectoryHandle('assets', { create: true });
        const fh = await assetsDir.getFileHandle(assetName, { create: true });
        const writable = await fh.createWritable();
        await writable.write(writePayload);
        await writable.close();
      }
    }

    // Kök dizindeki eski/yetim dosya ve klasörleri temizle
    for await (const entry of dirHandle.values()) {
      if (!entry) continue;
      if (entry.kind === 'file' && !rootKeep.has(entry.name)) {
        await dirHandle.removeEntry(entry.name);
      } else if (entry.kind === 'directory') {
        if (entry.name === 'assets' && assetsKeep.size > 0) {
          const assetsDir = await dirHandle.getDirectoryHandle('assets', { create: false });
          for await (const sub of assetsDir.values()) {
            if (sub && !assetsKeep.has(sub.name)) {
              await assetsDir.removeEntry(sub.name, { recursive: true });
            }
          }
        } else {
          await dirHandle.removeEntry(entry.name, { recursive: true });
        }
      }
    }
  }

  /**
   * "Son Hal Test" düğmesine basıldığında güncel sitenin tüm Zero-JS statik çıktılarını
   * doğrudan `son-hal/` klasörüne temiz ve taşınabilir biçimde aktarır.
   * @returns {Promise<Object|null>} Aktarım sonucu veya hata durumunda null
   */
  async function exportSonHalTest() {
    if (isExportingSonHal) return null;
    if (typeof SBS.api.flushPendingPersist === 'function') {
      SBS.api.flushPendingPersist();
    }
    isExportingSonHal = true;

    const topBtn = document.getElementById('sonHalTestBtn');
    const tabBtn = document.getElementById('publishSonHalTestBtn');
    if (topBtn) topBtn.disabled = true;
    if (tabBtn) tabBtn.disabled = true;

    try {
      if (typeof SBS.api.ensureValidNoteSummariesForOutput === 'function' && !SBS.api.ensureValidNoteSummariesForOutput()) {
        renderSonHalFeedback('error', 'Aktarım durduruldu: Karakter sınırını aşan not özeti var.');
        return null;
      }
      if (typeof SBS.api.normalizeAllNoteSlugs === 'function') {
        SBS.api.normalizeAllNoteSlugs();
      }
      const bundle = SBS.api.buildStaticSiteBundle();
      renderSonHalFeedback('working', 'son-hal/ klasörüne güncel statik site aktarılıyor...');

      if (SBS.persistence.serverSonHalAvailable === null) {
        await detectSonHalEndpoint();
      }

      if (SBS.persistence.serverSonHalAvailable) {
        let exportFiles = bundle.files;
        let stagedSessionId = '';
        if (typeof SBS.api.stageLargeBundleAssetsIfNeeded === 'function') {
          const staged = await SBS.api.stageLargeBundleAssetsIfNeeded(bundle.files, (doneIdx, totalCnt, relPath) => {
            renderSonHalFeedback('working', `Büyük medya dosyaları aktarılıyor (${doneIdx}/${totalCnt}: ${relPath})...`);
          });
          exportFiles = staged.files;
          stagedSessionId = staged.stagedSessionId || '';
        }
        const res = await fetch('/api/export-son-hal', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            files: exportFiles,
            stagedSessionId: stagedSessionId || undefined
          })
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok || !data || !data.ok) {
          throw new Error((data && data.error) || ('HTTP ' + res.status));
        }
        const exportedAt = data.exportedAt || Date.now();
        const fileCount = Number(data.fileCount) || bundle.files.length;
        const previewUrl = data.previewUrl || '/son-hal/index.html';
        const indexPath = data.indexPath || 'son-hal/index.html';
        const cfPurge = (data && typeof data.cloudflarePurge === 'object') ? data.cloudflarePurge : null;
        if (cfPurge) {
          SBS.persistence.lastCloudflarePurge = cfPurge;
        }
        const ghSync = (data && typeof data.githubSync === 'object') ? data.githubSync : null;
        if (ghSync) {
          SBS.persistence.lastGithubSync = ghSync;
        }
        SBS.persistence.lastSonHalExport = {
          exportedAt,
          fileCount,
          indexPath,
          previewUrl,
          channel: 'server',
          cloudflarePurge: cfPurge,
          githubSync: ghSync
        };
        const timeText = formatTimeShort(new Date(exportedAt));
        let msg = `Son hal aktarıldı: ${indexPath} hazır (${fileCount} dosya • ${timeText}).`;
        let feedbackTone = 'success';
        let toastMsg = `Son hal ${indexPath} yoluna aktarıldı (${fileCount} dosya).`;

        if (cfPurge && cfPurge.status === 'purged') {
          msg += ' Cloudflare önbelleği (Purge Everything) otomatik temizlendi.';
          toastMsg = `Son hal aktarıldı ve Cloudflare önbelleği temizlendi (${fileCount} dosya).`;
        } else if (cfPurge && cfPurge.status === 'error') {
          feedbackTone = 'warning';
          msg += ' UYARI: ' + (cfPurge.message || 'Cloudflare önbelleği temizlenemedi.');
          toastMsg = 'Son hal aktarıldı ancak Cloudflare önbellek temizliği başarısız oldu.';
        } else if (cfPurge && cfPurge.status === 'skipped' && cfPurge.configured === false) {
          msg += ' Cloudflare otomatik temizleme yapılandırılmadı.';
        }

        if (ghSync && ghSync.status === 'synced') {
          msg += ' GitHub deposu otomatik güncellendi.';
        } else if (ghSync && ghSync.status === 'noop') {
          msg += ' GitHub deposu zaten güncel.';
        } else if (ghSync && (
          ghSync.status === 'partial' ||
          ghSync.tagOk === false ||
          ghSync.status === 'error' ||
          ghSync.status === 'auth_required' ||
          ghSync.status === 'conflict' ||
          ghSync.status === 'secret_blocked' ||
          ghSync.status === 'lock_timeout' ||
          ghSync.status === 'timeout'
        )) {
          feedbackTone = 'warning';
          msg += ' GitHub UYARI: ' + (ghSync.message || 'Senkronizasyon tamamlanamadı.');
        }

        renderSonHalFeedback(feedbackTone, msg, { previewUrl });
        showToast(toastMsg);
        if (SBS.ui && SBS.ui.activeTab === 'tab-publish' && typeof SBS.api.renderTabContent === 'function') {
          SBS.api.renderTabContent();
        }
        return data;
      }

      if (SBS.config.supportsDirectoryPicker) {
        let dirHandle = SBS.persistence.sonHalDirHandle;
        if (!dirHandle && typeof SBS.api.loadSonHalDirectoryHandleFromIdb === 'function') {
          dirHandle = await SBS.api.loadSonHalDirectoryHandleFromIdb();
        }
        if (!dirHandle) {
          dirHandle = await window.showDirectoryPicker({ mode: 'readwrite' });
        }
        if (!dirHandle) {
          throw new Error('son-hal/ klasörü seçilmedi.');
        }
        SBS.persistence.sonHalDirHandle = dirHandle;
        SBS.persistence.sonHalDirPermissionGranted = true;
        if (typeof SBS.api.saveSonHalDirectoryHandleToIdb === 'function') {
          await SBS.api.saveSonHalDirectoryHandleToIdb(dirHandle);
        }
        await writeBundleViaDirectoryHandle(dirHandle, bundle.files);
        const nowTs = Date.now();
        const fileCount = bundle.files.length;
        SBS.persistence.lastSonHalExport = {
          exportedAt: nowTs,
          fileCount,
          indexPath: `${dirHandle.name}/index.html`,
          previewUrl: '',
          channel: 'fs'
        };
        const msg = `Son hal aktarıldı: ${dirHandle.name}/index.html hazır (${fileCount} dosya • ${formatTimeShort(new Date(nowTs))}).`;
        renderSonHalFeedback('success', msg);
        showToast(`Son hal ${dirHandle.name}/ klasörüne aktarıldı.`);
        return { ok: true, indexPath: `${dirHandle.name}/index.html`, fileCount };
      }

      throw new Error('Doğrudan son-hal/ klasörüne yazmak için editörü python3 baslat.py ile açın (veya Siteyi İndir .zip kullanın).');
    } catch (err) {
      if (err && err.name === 'AbortError') {
        renderSonHalFeedback('error', 'son-hal/ klasör seçimi iptal edildi.');
        return null;
      }
      const errMsg = (err && err.message) ? err.message : String(err);
      renderSonHalFeedback('error', 'Aktarım tamamlanamadı: ' + errMsg);
      showToast('Son Hal Test hatası: ' + errMsg);
      return null;
    } finally {
      if (topBtn) topBtn.disabled = false;
      if (tabBtn) tabBtn.disabled = false;
      isExportingSonHal = false;
    }
  }

  /**
   * Yerel sunucu üzerinden Cloudflare Purge Everything isteğini elle tetikler.
   * @returns {Promise<Object|null>} Cloudflare purge yanıtı
   */
  async function triggerCloudflarePurgeNow() {
    const statusBox = document.getElementById('cloudflarePurgeStatus');
    const purgeBtn = document.getElementById('cloudflarePurgeNowBtn');
    if (purgeBtn) purgeBtn.disabled = true;
    if (statusBox) {
      statusBox.className = 'son-hal-inline-status is-working';
      statusBox.textContent = 'Cloudflare kenar önbelleği (Purge Everything) temizleniyor...';
    }

    try {
      if (SBS.persistence.serverSonHalAvailable === null) {
        await detectSonHalEndpoint();
      }
      if (!SBS.persistence.serverSonHalAvailable) {
        throw new Error('Cloudflare önbellek temizliği için editörü yerel sunucu (baslat.py) üzerinden açın.');
      }
      const res = await fetch('/api/cloudflare/purge', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({})
      });
      const data = await res.json().catch(() => ({}));
      SBS.persistence.lastCloudflarePurge = data;
      if (data && data.ok) {
        showToast('Cloudflare önbelleği (Purge Everything) temizlendi.');
      } else if (data && data.status === 'skipped') {
        showToast('Cloudflare Zone ID / API Token henüz yapılandırılmadı.');
      } else {
        showToast('Cloudflare önbellek temizleme başarısız: ' + ((data && data.message) || ('HTTP ' + res.status)));
      }
      await detectCloudflarePurgeStatus();
      if (SBS.ui && SBS.ui.activeTab === 'tab-publish' && typeof SBS.api.renderTabContent === 'function') {
        SBS.api.renderTabContent();
      } else if (SBS.ui && SBS.ui.activeTab === 'tab-secrets' && typeof SBS.api.refreshSecretsStatusBadges === 'function') {
        SBS.api.refreshSecretsStatusBadges();
      }
      return data;
    } catch (err) {
      const errMsg = (err && err.message) ? err.message : String(err);
      const errResult = {
        ok: false,
        status: 'error',
        message: errMsg
      };
      SBS.persistence.lastCloudflarePurge = errResult;
      if (statusBox) {
        statusBox.className = 'son-hal-inline-status is-error';
        statusBox.textContent = errMsg;
      }
      showToast('Cloudflare temizleme hatası: ' + errMsg);
      return errResult;
    } finally {
      if (purgeBtn) purgeBtn.disabled = false;
    }
  }

  /**
   * Yerel sunucu üzerinden sızıntısız GitHub senkronizasyonunu (`/api/github-sync/run`) tetikler.
   * @returns {Promise<Object|null>} GitHub senkron yanıtı
   */
  async function triggerGithubSyncNow() {
    const statusBox = document.getElementById('githubSyncStatus');
    const syncBtn = document.getElementById('githubSyncNowBtn');
    if (syncBtn) syncBtn.disabled = true;
    if (statusBox) {
      statusBox.className = 'son-hal-inline-status is-working';
      statusBox.textContent = 'Allowlist, Zero-JS ve sızıntı taraması sonrası GitHub senkronu çalışıyor...';
    }

    try {
      if (SBS.persistence.serverSonHalAvailable === null) {
        await detectSonHalEndpoint();
      }
      if (!SBS.persistence.serverSonHalAvailable) {
        throw new Error('GitHub senkronizasyonu için editörü yerel sunucu (baslat.py) üzerinden açın.');
      }
      const activeScope = (SBS.ui && SBS.ui.syncScope === 'publish') ? 'publish' : 'all';
      const res = await fetch('/api/github-sync/run', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ syncScope: activeScope })
      });
      const data = await res.json().catch(() => ({}));
      SBS.persistence.lastGithubSync = data;
      if (data && data.status === 'synced') {
        showToast('GitHub deposu otomatik commit ile güncellendi.');
      } else if (data && (data.status === 'partial' || data.tagOk === false)) {
        showToast('GitHub commit gönderildi ancak sürüm etiketi aktarılamadı; detaylar panelde.');
      } else if (data && data.status === 'noop') {
        showToast('GitHub deposu zaten son hal ile uyumlu.');
      } else if (data && data.status === 'skipped') {
        showToast('GitHub senkronizasyonu henüz yapılandırılmadı.');
      } else if (data && data.status === 'auth_required') {
        showToast('GitHub push için kimlik doğrulaması gerekli (SSH anahtarı veya .env belirteci).');
      } else if (data && data.status === 'conflict') {
        showToast('Uzak GitHub deposunda çakışan geçmiş bulundu; zorla gönderim yapılmadı.');
      } else {
        showToast('GitHub senkronizasyonu durduruldu: ' + ((data && data.message) || ('HTTP ' + res.status)));
      }
      await detectGithubSyncStatus();
      if (SBS.ui && SBS.ui.activeTab === 'tab-publish' && typeof SBS.api.renderTabContent === 'function') {
        SBS.api.renderTabContent();
      } else if (SBS.ui && SBS.ui.activeTab === 'tab-secrets' && typeof SBS.api.refreshSecretsStatusBadges === 'function') {
        SBS.api.refreshSecretsStatusBadges();
      }
      return data;
    } catch (err) {
      const errMsg = (err && err.message) ? err.message : String(err);
      const errResult = {
        ok: false,
        status: 'error',
        message: errMsg
      };
      SBS.persistence.lastGithubSync = errResult;
      if (statusBox) {
        statusBox.className = 'son-hal-inline-status is-error';
        statusBox.textContent = errMsg;
      }
      showToast('GitHub senkron hatası: ' + errMsg);
      return errResult;
    } finally {
      if (syncBtn) syncBtn.disabled = false;
    }
  }

  SBS.exportGlobals({
    detectSonHalEndpoint,
    detectPublishPipelineStatus,
    detectAutomationConfigStatus,
    initLocalAutomationConfig,
    syncPublicAutomationConfig,
    detectCloudflarePurgeStatus,
    detectGithubSyncStatus,
    exportSonHalTest,
    triggerCloudflarePurgeNow,
    triggerGithubSyncNow,
    closeSonHalFeedback
  });
});
