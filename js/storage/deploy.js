/**
 * @fileoverview Tek tıkla tam otomatik "Yayınla" hattını (`publishAllOneClick` ->
 * `/api/publish`: Zero-JS derleme -> sunucu yükleme -> Cloudflare Purge -> otomatik
 * sürüm numaralı ve açıklamalı GitHub gönderimi) ve isteğe bağlı gelişmiş
 * `deploy-agent.py` modalını yönetir.
 *
 * Yalnızca editör katmanında çalışır; dışa aktarılan statik site çıktısına sızmaz.
 */
window.SalihBeratStudio.registerModule('storage/deploy', function (SBS) {
  'use strict';

  const { escapeHtml, sanitizeExternalUrl, showToast } = SBS.utils;

  let isPublishingAll = false;
  let isManualDeploying = false;

  /**
   * Yayın hedefinin güvenlik kuralını denetler: `https:` her zaman geçerlidir;
   * `http:` yalnızca yerel loopback (`127.0.0.1`, `localhost`, `[::1]`) hedeflerinde kabul edilir.
   *
   * [TESPİT EDİLEN SÜRÜM: V1.0.3] -> [DÜZELTİLEN SÜRÜM: V1.0.4]
   * (a) Hata ve Gerçek Hayat Etkisi: `DEPLOY_TOKEN` gizli anahtarı `SBS.state` içine yazılıp `localStorage`/yedeklere sızabiliyor, uzak `http://` uç noktalarına şifresiz Bearer token gönderilebiliyor ve token içindeki kontrol karakterleri ile sınırsız sunucu hata çıktısı denetlenmiyordu.
   * (b) Uygulanan Çözüm: Token `SBS.state` dışına (`SBS.persistence.sessionDeployToken`) taşındı, uzak hedeflerde `https://` zorunlu tutuldu, kontrol karakterleri temizlendi ve hata metni 200 karakterle sınırlandı.
   * @param {string} safeUrl - `sanitizeExternalUrl` çıktısı
   * @returns {boolean} Yayın için güvenli hedefse true
   */
  function isAllowedDeployTarget(safeUrl) {
    if (!safeUrl) return false;
    try {
      const parsed = new URL(safeUrl);
      const proto = String(parsed.protocol || '').toLowerCase();
      if (proto === 'https:') return true;
      if (proto !== 'http:') return false;
      const host = String(parsed.hostname || '').toLowerCase();
      return host === '127.0.0.1' || host === 'localhost' || host === '[::1]' || host === '::1';
    } catch (e) {
      return false;
    }
  }

  /**
   * Otomatik sürüm artışı sonrası editör sürüm etiketini ve belge başlığını canlı günceller.
   * @param {string} nextVersion - Yeni semantik sürüm (`VX.Y.Z`)
   */
  function syncLiveEditorVersionUi(nextVersion) {
    const cleanVer = String(nextVersion || '').trim();
    if (!/^V\d+\.\d+\.\d+$/.test(cleanVer)) return;
    if (SBS.config.EDITOR_VERSION === cleanVer) return;
    SBS.config.EDITOR_VERSION = cleanVer;
    if (SBS.state && SBS.state.__editorMeta) {
      SBS.state.__editorMeta.version = cleanVer;
    }
    const badge = document.getElementById('editorVersionBadge');
    if (badge) {
      badge.textContent = 'Kişisel Düşünce & Not Editörü • ' + cleanVer;
    }
    if (document.title && /\(V\d+\.\d+\.\d+\)/.test(document.title)) {
      document.title = document.title.replace(/\(V\d+\.\d+\.\d+\)/, '(' + cleanVer + ')');
    }
  }

  /**
   * Üst durum çubuğunu ve (açıksa) "Çıktı & Yayın" sekmesindeki aşamalı yayın panelini günceller.
   * @param {'working'|'success'|'warning'|'error'} tone - Geri bildirim tonu
   * @param {string} message - Sade Türkçe durum özeti
   * @param {Object} [extra] - İsteğe bağlı `{ previewUrl?: string, stagesHtml?: string }`
   */
  function updatePublishLiveFeedback(tone, message, extra) {
    const opts = (extra && typeof extra === 'object') ? extra : {};
    const bar = document.getElementById('sonHalFeedbackBar');
    const textEl = document.getElementById('sonHalFeedbackText');
    const linkEl = document.getElementById('sonHalOpenLink');

    if (bar && textEl) {
      bar.className = 'son-hal-feedback-bar is-' + tone;
      bar.style.display = 'flex';
      textEl.textContent = String(message || '');
      if (linkEl) {
        if (opts.previewUrl && (tone === 'success' || tone === 'warning')) {
          linkEl.setAttribute('href', opts.previewUrl);
          linkEl.style.display = 'inline-flex';
        } else {
          linkEl.style.display = 'none';
        }
      }
    }

    const panelStatus = document.getElementById('publishPipelineStatus');
    if (panelStatus) {
      panelStatus.className = 'son-hal-inline-status is-' + tone;
      panelStatus.textContent = String(message || '');
    }

    const stagesBox = document.getElementById('publishPipelineStages');
    if (stagesBox && typeof opts.stagesHtml === 'string') {
      stagesBox.innerHTML = opts.stagesHtml;
    }
  }

  /**
   * Yayınlama düğmelerinin çalışma (disabled / etiket) durumunu yarış koşulunu önleyecek biçimde eşitler.
   * @param {boolean} busy - Aktif yayın sürüyorsa true
   */
  function setPublishButtonsBusy(busy, isDryRun) {
    const topBtn = document.getElementById('topPublishBtn');
    const tabBtn = document.getElementById('tabPublishAllBtn');
    const dryBtn = document.getElementById('tabPublishDryRunBtn');
    const modeSel = document.getElementById('publishModeSelect');
    const scopeSel = document.getElementById('publishSyncScopeSelect');
    const isContentOnly = Boolean(SBS.ui && SBS.ui.publishMode === 'content_only');
    if (topBtn) {
      topBtn.disabled = busy;
      topBtn.textContent = busy ? (isDryRun ? 'Doğrulanıyor...' : 'Yayınlanıyor...') : 'Yayınla';
    }
    if (tabBtn) {
      tabBtn.disabled = busy;
      tabBtn.textContent = busy
        ? (isDryRun ? 'Deneme Doğrulaması Sürüyor...' : 'Yayınlanıyor (Güvenlik → Derleme → Sunucu → GitHub)...')
        : (isContentOnly ? 'Yalnızca İçerik Yayınla (Sürüm Artırmadan)' : 'Tek Tıkla Yayınla (Sunucu + GitHub)');
    }
    if (dryBtn) {
      dryBtn.disabled = busy;
      dryBtn.textContent = (busy && isDryRun)
        ? 'Doğrulanıyor...'
        : 'Ayarları Doğrula (Deneme / Dry-Run)';
    }
    if (modeSel) modeSel.disabled = busy;
    if (scopeSel) scopeSel.disabled = busy;
  }

  /**
   * 512 MB RAM hedefli ortamlarda büyük görsel/video içeren yayın paketlerinin tek HTTP
   * isteği sınırını aşmaması için ikili medya dosyalarını `/api/son-hal/stage` üzerinden
   * parça parça sunucuya ön-yükler.
   * @param {Array<{path: string, content: string, encoding?: string}>} files - Paket dosyaları
   * @param {Function} [onProgress] - İlerleme bildirimi `(doneCount, totalCount, filePath) => void`
   * @returns {Promise<{files: Array, stagedSessionId: string}>}
   */
  async function stageLargeBundleAssetsIfNeeded(files, onProgress) {
    const list = Array.isArray(files) ? files : [];
    const maxMb = Number((SBS.persistence.publishStatus && SBS.persistence.publishStatus.maxRequestMb) || 32);
    const softBudgetBytes = Math.max(4 * 1024 * 1024, Math.floor(maxMb * 1024 * 1024 * 0.7));
    let estBytes = 0;
    for (let i = 0; i < list.length; i++) {
      estBytes += String((list[i] && list[i].content) || '').length + 128;
    }

    const largeBinaryIndices = [];
    for (let i = 0; i < list.length; i++) {
      const item = list[i];
      if (item && item.encoding === 'base64' && String(item.content || '').length >= 256 * 1024) {
        largeBinaryIndices.push(i);
      }
    }

    if (estBytes < softBudgetBytes && !(estBytes > 6 * 1024 * 1024 && largeBinaryIndices.length > 0)) {
      return { files: list, stagedSessionId: '' };
    }
    if (!largeBinaryIndices.length) {
      return { files: list, stagedSessionId: '' };
    }

    const stagedSet = new Set();
    let sessionId = '';
    for (let idx = 0; idx < largeBinaryIndices.length; idx++) {
      const item = list[largeBinaryIndices[idx]];
      if (typeof onProgress === 'function') {
        onProgress(idx + 1, largeBinaryIndices.length, item.path);
      }
      const res = await fetch('/api/son-hal/stage', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          sessionId: sessionId || undefined,
          path: item.path,
          content: item.content
        })
      });
      const stData = await res.json().catch(() => ({}));
      if (!res.ok || !stData || !stData.ok || !stData.sessionId) {
        throw new Error((stData && (stData.error || stData.message)) || ('Parçalı medya aktarımı başarısız (HTTP ' + res.status + ')'));
      }
      sessionId = stData.sessionId;
      stagedSet.add(item.path);
    }

    return {
      files: list.filter(f => !f || !stagedSet.has(f.path)),
      stagedSessionId: sessionId
    };
  }

  /**
   * `/api/publish/stream` SSE yanıtını okur ve her aşama olayında `onStage` geri çağrısını çalıştırır.
   * SSE desteklenmiyorsa `null` dönerek klasik `/api/publish` yoluna zarif geri dönüş sağlar.
   */
  async function postPublishWithSseStream(payload, onStage) {
    const res = await fetch('/api/publish/stream', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Accept': 'text/event-stream'
      },
      body: JSON.stringify(payload)
    });

    if (res.status === 404 || res.status === 405) {
      return null;
    }

    const ctype = (res.headers.get('content-type') || '').toLowerCase();
    if (!res.ok || ctype.indexOf('text/event-stream') === -1 || !res.body || typeof res.body.getReader !== 'function') {
      const errData = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error((errData && (errData.message || errData.error)) || ('HTTP ' + res.status));
      }
      return errData;
    }

    const reader = res.body.getReader();
    const decoder = new TextDecoder('utf-8');
    let buffer = '';
    let finalResult = null;

    const processBlock = (rawBlock) => {
      const lines = rawBlock.split(/\r?\n/);
      let evName = 'message';
      const dataLines = [];
      for (let i = 0; i < lines.length; i++) {
        const line = lines[i];
        if (!line || line.startsWith(':')) continue;
        if (line.startsWith('event:')) {
          evName = line.slice(6).trim();
        } else if (line.startsWith('data:')) {
          dataLines.push(line.slice(5).trim());
        }
      }
      if (!dataLines.length) return;
      let parsed = null;
      try {
        parsed = JSON.parse(dataLines.join('\n'));
      } catch (e) {
        return;
      }
      if (evName === 'stage' && typeof onStage === 'function') {
        onStage(parsed);
      } else if (evName === 'done') {
        finalResult = parsed;
      }
    };

    while (true) {
      const chunk = await reader.read();
      if (chunk.done) break;
      buffer += decoder.decode(chunk.value, { stream: true });
      const parts = buffer.split(/\r?\n\r?\n/);
      buffer = parts.pop() || '';
      for (let i = 0; i < parts.length; i++) {
        if (parts[i].trim()) processBlock(parts[i]);
      }
    }
    buffer += decoder.decode();
    if (buffer.trim()) {
      processBlock(buffer);
    }

    if (!finalResult) {
      throw new Error('Yayın akışı tamamlanmadan bağlantı kesildi.');
    }
    return finalResult;
  }

  /**
   * Tek tıkla tam otomatik "Yayınla" hattını (veya güvenli `dryRun` deneme doğrulamasını) yürütür.
   * Manuel ara adım, zorunlu sürüm/yorum girişi veya komut çalıştırma gerektirmez:
   * 0) Yapılandırma doğrulama, arındırılmış kamusal eşitleme ve fail-closed sızıntı kapısı
   * 1) Doğrulama + Zero-JS/SEO statik site derleme (`son-hal/`)
   * 2) Otomatik sunucu dağıtımı (`otomasyon-ayarlari.yerel.json` / `.env`: SSH/rsync, HTTP agent veya yerel web kökü)
   * 3) Otomatik Cloudflare `Purge Everything` (yalnız sunucu dağıtımı başarılıysa)
   * 4) Otomatik sürüm numarası (`VX.Y.Z`) + anlamlı Türkçe değişiklik özeti ile GitHub yüklemesi
   *    (veya `content_only` kipinde sürüm/etiket artırmadan içerik yayını)
   *
   * [TESPİT EDİLEN SÜRÜM: V9.5.0] -> [DÜZELTİLEN SÜRÜM: V9.6.0]
   * (a) Hata ve Gerçek Hayat Etkisi: Üst çubuktaki "Yayınla" düğmesi her seferinde manuel `deploy-agent.py` modalı açıyor, `.env` tabanlı otomatik sunucu dağıtımını ve bekleyen günlük kaydı olmadan otomatik sürüm numaralı GitHub yüklemesini tek tıkla yürütmüyordu.
   * (b) Uygulanan Çözüm: Çift tıklama korumalı `publishAllOneClick()` ve sunucu tarafı `/api/publish` (`publish_pipeline.py`) kurularak tek tıkla aşamalı tam otomasyon ve şeffaf durum geri bildirimi sağlandı.
   * [TESPİT EDİLEN SÜRÜM: V9.11.0] -> [DÜZELTİLEN SÜRÜM: V9.12.0]
   * [HATA NEDENİ] Tek bloklayan POST `/api/publish` çağrısı boyunca aşama rozetleri gerçek zamanlı güncellenmiyor, büyük medya paketleri parça aktarım kullanmıyor, yayın kipi (`content_only` / `release`) seçilemiyor ve başarılı yayın sonrası `kayıtlar/` anlık yedeği alınıp kirli durum temizlenmiyordu.
   * [ÇÖZÜM VE ÖNLEM] `/api/publish/stream` SSE canlı aşama akışı (zarif `/api/publish` geri dönüşlü), `/api/son-hal/stage` büyük medya parçalı aktarımı, `publishMode` desteği ve başarılı yayında otomatik sessiz `saveEditorSnapshot()` entegrasyonu eklendi.
   * @param {Object} [options] - İsteğe bağlı seçenekler (`{ publishNote?: string, dryRun?: boolean, publishMode?: 'release'|'content_only' }`)
   * @returns {Promise<Object|null>} Sunucu yayın yanıtı veya hata durumunda null
   */
  /* [TESPİT EDİLEN SÜRÜM: V9.13.0] -> [DÜZELTİLEN SÜRÜM: V1.0.0]
   * [HATA NEDENİ] `publishAllOneClick()` ve `executeDeploy()` isteklerinde `syncScope` gönderilmediği için sunucu tarafı varsayılan olarak kısmi `'publish'` kapsamını kullanıyordu; ayrıca SSE aşama olaylarında `ev.stages`/`ev.stageState` okunmadığı için canlı rozetler çalışma anında güncellenmiyordu.
   * [ÇÖZÜM VE ÖNLEM] `syncScope` varsayılan `'all'` olarak (`SBS.ui.syncScope` üzerinden seçilebilir biçimde) `/api/publish/stream` ve `/api/publish` payload'ına eklendi; `ev.stages`/`ev.stageState` canlı aşama güncellemesi ve seçim kilitlemesi sağlandı. */
  async function publishAllOneClick(options) {
    if (isPublishingAll) return null;
    if (typeof SBS.api.flushPendingPersist === 'function') {
      SBS.api.flushPendingPersist();
    }
    const opts = (options && typeof options === 'object') ? options : {};
    const isDryRun = Boolean(opts.dryRun);
    const publishMode = (opts.publishMode === 'content_only' || opts.publishMode === 'release')
      ? opts.publishMode
      : ((SBS.ui && SBS.ui.publishMode === 'content_only') ? 'content_only' : 'release');
    const syncScope = (opts.syncScope === 'publish' || opts.syncScope === 'all')
      ? opts.syncScope
      : ((SBS.ui && SBS.ui.syncScope === 'publish') ? 'publish' : 'all');
    isPublishingAll = true;
    setPublishButtonsBusy(true, isDryRun);

    const noteInput = document.getElementById('publishOptionalNote');
    const optionalNote = typeof opts.publishNote === 'string'
      ? opts.publishNote.trim().slice(0, 160)
      : (noteInput ? String(noteInput.value || '').trim().slice(0, 160) : '');

    const renderPills = (snap) => {
      if (typeof SBS.api.renderPublishStagePillsHtml === 'function') {
        return SBS.api.renderPublishStagePillsHtml(snap);
      }
      return '';
    };

    try {
      const liveStages = {
        config: { status: 'running', ok: false, message: 'Kontrol ediliyor...' },
        build: { status: 'pending', ok: false, message: 'Bekliyor' },
        server: { status: 'pending', ok: false, message: 'Bekliyor' },
        cloudflare: { status: 'pending', ok: false, message: 'Bekliyor' },
        github: { status: 'pending', ok: false, message: 'Bekliyor' }
      };

      updatePublishLiveFeedback(
        'working',
        isDryRun
          ? 'Deneme doğrulaması: Yapılandırma güvenlik kapısı ve Zero-JS + SEO ve Microdata bütünlüğü kontrol ediliyor...'
          : 'Aşama 0/4: Yapılandırma güvenlik kapısı ve Zero-JS + SEO ve Microdata bütünlüğü hazırlanıyor...',
        { stagesHtml: renderPills({ stages: liveStages, version: SBS.config.EDITOR_VERSION || 'V1.0.0', syncScope }) }
      );

      if (typeof SBS.api.ensureValidNoteSummariesForOutput === 'function' && !SBS.api.ensureValidNoteSummariesForOutput()) {
        updatePublishLiveFeedback('error', 'Yayın durduruldu: 320 karakter sınırını aşan not özeti var.');
        return null;
      }
      if (typeof SBS.api.normalizeAllNoteSlugs === 'function') {
        SBS.api.normalizeAllNoteSlugs();
      }
      const bundle = SBS.api.buildStaticSiteBundle();

      if (SBS.persistence.serverSonHalAvailable === null && typeof SBS.api.detectSonHalEndpoint === 'function') {
        await SBS.api.detectSonHalEndpoint();
      }
      if (!SBS.persistence.serverSonHalAvailable) {
        const offlineMsg = 'Tek tıkla otomatik Sunucu + GitHub yayını için editörün yerel yayın köprüsü (baslat.py) üzerinden açılmış olması gerekir; çevrimdışı modda aşağıdan "Siteyi İndir (.zip)" paketini kullanabilirsiniz.';
        updatePublishLiveFeedback('error', offlineMsg);
        showToast('Yerel yayın servisi (baslat.py) aktif değil.');
        return null;
      }

      const pubStat = SBS.persistence.publishStatus || {};
      const nextVerLabel = publishMode === 'content_only'
        ? (pubStat.currentVersion || SBS.config.EDITOR_VERSION || 'V1.0.0')
        : (pubStat.nextPublishVersion || SBS.config.EDITOR_VERSION || 'V1.0.0');

      const stagedBundle = await stageLargeBundleAssetsIfNeeded(bundle.files, (doneIdx, totalCnt, relPath) => {
        updatePublishLiveFeedback(
          'working',
          `Büyük medya dosyaları parça parça aktarılıyor (${doneIdx}/${totalCnt}: ${relPath})...`,
          { stagesHtml: renderPills({ stages: liveStages, version: nextVerLabel, syncScope }) }
        );
      });

      const reqPayload = {
        files: stagedBundle.files,
        stagedSessionId: stagedBundle.stagedSessionId || undefined,
        publishNote: optionalNote,
        dryRun: isDryRun,
        publishMode,
        syncScope
      };

      let data = await postPublishWithSseStream(reqPayload, (ev) => {
        if (!ev || typeof ev !== 'object') return;
        const stKey = String(ev.stage || '').trim();
        if (ev.stages && typeof ev.stages === 'object') {
          Object.keys(ev.stages).forEach(k => {
            if (Object.prototype.hasOwnProperty.call(liveStages, k) && ev.stages[k]) {
              liveStages[k] = ev.stages[k];
            }
          });
        } else if (stKey && Object.prototype.hasOwnProperty.call(liveStages, stKey)) {
          const stObj = (ev.stageState && typeof ev.stageState === 'object') ? ev.stageState : ev;
          liveStages[stKey] = Object.assign({}, liveStages[stKey], {
            status: stObj.status || 'running',
            ok: Boolean(stObj.ok),
            message: String(stObj.message || ''),
            fileCount: stObj.fileCount,
            includedCount: stObj.includedCount,
            configured: stObj.configured,
            blockedBy: stObj.blockedBy,
            version: stObj.version,
            repoMetadata: stObj.repoMetadata
          });
        }
        const liveMsg = ev.message || 'Yayın hattı çalışıyor...';
        updatePublishLiveFeedback('working', liveMsg, {
          stagesHtml: renderPills({
            stages: liveStages,
            version: nextVerLabel,
            syncScope: ev.syncScope || syncScope
          })
        });
      });

      if (data === null) {
        const res = await fetch('/api/publish', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(reqPayload)
        });
        data = await res.json().catch(() => ({}));
        if (!res.ok) {
          throw new Error((data && (data.message || data.error)) || ('HTTP ' + res.status));
        }
      }

      SBS.persistence.lastPublishResult = data;
      const stages = data.stages || {};

      if (!data.ok) {
        const blockMsg = (data && (data.message || data.error)) || 'Yayın güvenlik kapısı veya doğrulama nedeniyle durduruldu.';
        updatePublishLiveFeedback('error', blockMsg, { stagesHtml: renderPills(data) });
        if (typeof SBS.api.detectPublishPipelineStatus === 'function') {
          SBS.api.detectPublishPipelineStatus().catch(() => null);
        }
        if (SBS.ui && SBS.ui.activeTab === 'tab-publish' && typeof SBS.api.renderTabContent === 'function') {
          SBS.api.renderTabContent();
        }
        showToast(data.overallStatus === 'secret_blocked'
          ? 'Güvenlik kapısı yayını durdurdu; detaylar panelde.'
          : 'Yayın doğrulama hatasıyla durduruldu.');
        return data;
      }

      if (!isDryRun && stages.build && stages.build.ok) {
        SBS.persistence.lastSonHalExport = {
          exportedAt: data.publishedAt || Date.now(),
          fileCount: data.fileCount || bundle.files.length,
          indexPath: data.indexPath || 'son-hal/index.html',
          previewUrl: data.previewUrl || '/son-hal/index.html',
          channel: 'publish',
          cloudflarePurge: stages.cloudflare || null,
          githubSync: stages.github || null
        };
      }
      if (!isDryRun && stages.cloudflare) SBS.persistence.lastCloudflarePurge = stages.cloudflare;
      if (!isDryRun && stages.github) SBS.persistence.lastGithubSync = stages.github;

      if (!isDryRun && data.version) {
        syncLiveEditorVersionUi(data.version);
      }

      let autoBackupSaved = false;
      if (
        !isDryRun &&
        data.ok &&
        stages.build &&
        stages.build.ok &&
        data.overallStatus === 'success' &&
        typeof SBS.api.saveEditorSnapshot === 'function'
      ) {
        try {
          autoBackupSaved = Boolean(await SBS.api.saveEditorSnapshot({ silent: true, skipDownloadFallback: true }));
        } catch (snapErr) {
          autoBackupSaved = false;
        }
      }

      if (!isDryRun && noteInput && data.overallStatus === 'success') {
        noteInput.value = '';
      }

      const tone = data.overallStatus === 'success' ? 'success' : 'warning';
      const commitInfo = data.commitSubject ? (` • Commit: ${data.commitSubject}`) : '';
      const pushedTags = Array.isArray(data.pushedTags) ? data.pushedTags.filter(Boolean) : [];
      const tagInfo = pushedTags.length
        ? (` • Etiket: ${pushedTags.join(', ')}`)
        : ((data.tagName && (data.tagStatus === 'pushed' || data.tagStatus === 'exists'))
            ? (` • Etiket: ${data.tagName}`)
            : '');
      const backupInfo = autoBackupSaved ? ' • kayıtlar/ yedeği alındı' : '';
      const ghMeta = (stages.github && stages.github.repoMetadata) ? stages.github.repoMetadata : null;
      const metaInfo = (ghMeta && ['updated', 'insufficient_permission', 'offline', 'error'].includes(ghMeta.status) && ghMeta.message)
        ? (` • ${ghMeta.message}`)
        : '';
      const finalMsg = (data.message || (isDryRun ? 'Deneme doğrulaması tamamlandı.' : 'Yayın tamamlandı.')) + commitInfo + tagInfo + metaInfo + backupInfo;
      updatePublishLiveFeedback(tone, finalMsg, {
        previewUrl: !isDryRun ? (data.previewUrl || '/son-hal/index.html') : '',
        stagesHtml: renderPills(data)
      });

      if (typeof SBS.api.detectPublishPipelineStatus === 'function') {
        SBS.api.detectPublishPipelineStatus().catch(() => null);
      }
      if (SBS.ui && SBS.ui.activeTab === 'tab-publish' && typeof SBS.api.renderTabContent === 'function') {
        SBS.api.renderTabContent();
      }

      const ghStage = stages.github || {};
      const srvStage = stages.server || {};
      if (isDryRun) {
        showToast(
          data.overallStatus === 'success'
            ? 'Deneme doğrulaması temiz: güvenlik kapısı ve tüm kanallar hazır.'
            : 'Deneme doğrulaması tamamlandı: eksik/uyarı alanları Çıktı & Yayın sekmesinde.'
        );
      } else if (data.overallStatus === 'success') {
        showToast(
          ghStage.status === 'synced'
            ? `Yayın tamamlandı (${data.version}): Sunucu, GitHub ve kayıtlar/ yedeği güncel.`
            : `Yayın tamamlandı (${data.version})${autoBackupSaved ? ' ve kayıtlar/ yedeği alındı' : ''}.`
        );
      } else if (ghStage.status === 'partial' || ghStage.tagOk === false) {
        showToast('Yayın kısmi uyarıyla tamamlandı: commit gönderildi ancak sürüm etiketi aktarılamadı.');
      } else if (srvStage.status === 'error' || ghStage.status === 'auth_required' || ghStage.status === 'conflict' || ghStage.status === 'error' || ghStage.status === 'secret_blocked' || ghStage.status === 'timeout') {
        showToast('Yayın kısmi uyarıyla tamamlandı; detaylar üst durum çubuğunda.');
      } else {
        showToast(`Derleme hazır (${data.version}); eksik alanlar için Çıktı & Yayın sekmesine bakın.`);
      }

      return data;
    } catch (err) {
      const errMsg = (err && err.message) ? err.message : String(err);
      updatePublishLiveFeedback('error', 'Yayın hatası: ' + errMsg);
      showToast('Yayın hatası: ' + errMsg);
      return null;
    } finally {
      setPublishButtonsBusy(false, false);
      isPublishingAll = false;
    }
  }

  /**
   * Uzak sunucu veya canlı GitHub deposunu değiştirmeden yapılandırma, sızıntı kapısı ve
   * Zero-JS derleme hattını uçtan uca deneme (`dryRun`) modunda doğrular.
   * @returns {Promise<Object|null>} Deneme doğrulama yanıtı
   */
  function verifyPublishConfigDryRun() {
    return publishAllOneClick({ dryRun: true });
  }

  /**
   * İsteğe bağlı gelişmiş HTTP `deploy-agent.py` modal penceresini kayıtlı ayarlarla açar.
   */
  function openDeployModal() {
    const cfg = SBS.state.deployConfig || {};
    const urlInput = document.getElementById('deployUrl');
    const tokenInput = document.getElementById('deployToken');
    const statusEl = document.getElementById('deployStatus');
    if (urlInput) urlInput.value = cfg.url || 'http://127.0.0.1:8765/deploy';
    if (tokenInput) tokenInput.value = SBS.persistence.sessionDeployToken || '';
    if (statusEl) statusEl.textContent = '';
    const modal = document.getElementById('deployModal');
    if (modal) modal.style.display = 'flex';
  }

  /**
   * İsteğe bağlı gelişmiş deploy modal penceresini kapatır.
   */
  function closeDeployModal() {
    const modal = document.getElementById('deployModal');
    if (modal) modal.style.display = 'none';
  }

  /**
   * İsteğe bağlı özel HTTP `deploy-agent.py` uç noktasına paket gönderir; yerel sunucu
   * aktifse aynı anda `son-hal/`, Cloudflare Purge ve sürüm numaralı GitHub senkronunu da yürütür.
   */
  async function executeDeploy() {
    if (isManualDeploying) return;
    const urlInput = document.getElementById('deployUrl');
    const tokenInput = document.getElementById('deployToken');
    const statusEl = document.getElementById('deployStatus');
    const btn = document.getElementById('deploySubmitBtn');
    const rawUrl = urlInput ? urlInput.value.trim() : '';
    const safeUrl = sanitizeExternalUrl(rawUrl, '');
    const rawToken = tokenInput ? tokenInput.value : '';
    const token = String(rawToken).replace(/[\r\n\u0000-\u001f\u007f]/g, '').trim();

    if (!safeUrl || !isAllowedDeployTarget(safeUrl)) {
      if (statusEl) {
        statusEl.style.color = 'var(--studio-danger-ink)';
        statusEl.textContent = !safeUrl
          ? 'Lütfen geçerli bir deploy endpoint URL girin.'
          : 'Güvenlik gereği uzak sunucular için yalnızca https:// kabul edilir (http:// yalnız localhost/127.0.0.1 içindir).';
      }
      return;
    }

    isManualDeploying = true;
    SBS.persistence.sessionDeployToken = token;
    SBS.state.deployConfig = { url: safeUrl, token: '' };
    SBS.api.persistState(true);
    if (btn) btn.disabled = true;

    try {
      /* [TESPİT EDİLEN SÜRÜM: V1.0.4] -> [DÜZELTİLEN SÜRÜM: V2.0.0]
       * (a) Hata ve Gerçek Hayat Etkisi: Yayınlama isteği yalnızca tek bir `html` dizesi gönderdiğinden çok sayfalı statik çıktı (`index.html`, `notlar.html`, `<not-slug>.html`) sunucuya toplu aktarılamıyordu.
       * (b) Uygulanan Çözüm: Slug normalizasyonu sonrası `generateLiveSiteBundle()` ile tüm 3 sayfa `pages` nesnesinde ve geriye dönük uyumluluk için `index.html` içeriği `html` alanında birlikte gönderildi. */
      /* [TESPİT EDİLEN SÜRÜM: V2.0.0] -> [DÜZELTİLEN SÜRÜM: V3.0.0]
       * (a) Hata ve Gerçek Hayat Etkisi: Sunucu yayını 3 ayrı `.html` belgesi üreterek `pages` alanında gönderdiği için tek `.html` dışa aktarım sözleşmesini ihlal ediyordu.
       * (b) Uygulanan Çözüm: Çoklu-sayfa paket çağrısı kaldırıldı; yalnızca 3 ayrık görünümü kendi içinde barındıran tek `index.html` çıktısı (`{ html: builtHtml }`) gönderilir. */
      /* [TESPİT EDİLEN SÜRÜM: V3.1.0] -> [DÜZELTİLEN SÜRÜM: V4.0.0]
       * (a) Hata ve Gerçek Hayat Etkisi: Sunucu yayınında yalnızca tek `index.html` üretildiği için çok sayfalı `.html` sayfaları, `assets/*`, `sitemap.xml` ve `robots.txt` gönderilemiyordu.
       * (b) Uygulanan Çözüm: `buildStaticSiteBundle()` ile tüm sayfalar (`pages`), varlıklar + SEO dosyaları (`files`) ve geriye dönük uyumluluk için `html` (`index.html`) gönderilir. */
      /* [TESPİT EDİLEN SÜRÜM: V9.4.0] -> [DÜZELTİLEN SÜRÜM: V9.5.0]
       * (a) Hata ve Gerçek Hayat Etkisi: `executeDeploy` canlı sunucuya paket gönderimi sonrası Cloudflare önbelleğini temizliyor ancak GitHub otomatik senkronizasyonunu (`/api/github-sync/run`) tetiklemiyordu.
       * (b) Uygulanan Çözüm: Başarılı sunucu güncellemesi sonrasında yerel sunucu aktifse `son-hal/` eşitlenip `/api/github-sync/run` tetiklendi; yetki/ağ/çakışma durumunda sunucu yayını bozulmadan jargonsuz durum bildirimi eklendi. */
      if (typeof SBS.api.ensureValidNoteSummariesForOutput === 'function' && !SBS.api.ensureValidNoteSummariesForOutput()) {
        if (statusEl) {
          statusEl.style.color = 'var(--studio-danger-ink)';
          statusEl.textContent = 'Yayın durduruldu: Karakter sınırını aşan not özeti var.';
        }
        return;
      }
      if (typeof SBS.api.normalizeAllNoteSlugs === 'function') {
        SBS.api.normalizeAllNoteSlugs();
      }
      const bundle = SBS.api.buildStaticSiteBundle();
      if (statusEl) {
        statusEl.style.color = 'var(--studio-amber-ink)';
        statusEl.textContent = `Çok sayfalı site paketi (${bundle.files.length} dosya) sunucuya ve GitHub hattına gönderiliyor...`;
      }

      if (SBS.persistence.serverSonHalAvailable) {
        const activeScope = (SBS.ui && SBS.ui.syncScope === 'publish') ? 'publish' : 'all';
        const res = await fetch('/api/publish', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            files: bundle.files,
            syncScope: activeScope,
            deployOverride: { url: safeUrl, token }
          })
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok || !data || !data.ok) {
          throw new Error((data && (data.message || data.error)) || ('HTTP ' + res.status));
        }
        SBS.persistence.lastPublishResult = data;
        const stages = data.stages || {};
        if (stages.cloudflare) SBS.persistence.lastCloudflarePurge = stages.cloudflare;
        if (stages.github) SBS.persistence.lastGithubSync = stages.github;
        if (data.version) syncLiveEditorVersionUi(data.version);

        const srvOk = Boolean(stages.server && stages.server.ok);
        if (srvOk && data.overallStatus === 'success' && typeof SBS.api.saveEditorSnapshot === 'function') {
          try {
            await SBS.api.saveEditorSnapshot({ silent: true, skipDownloadFallback: true });
          } catch (snapErr) {}
        }
        if (statusEl) {
          statusEl.style.color = !srvOk
            ? 'var(--studio-danger-ink)'
            : (data.overallStatus === 'success' ? 'var(--studio-emerald-ink)' : 'var(--studio-amber-ink)');
          statusEl.textContent = (stages.server && stages.server.message ? stages.server.message + ' ' : '')
            + (stages.github && stages.github.message ? stages.github.message : '');
        }
        if (typeof SBS.api.detectPublishPipelineStatus === 'function') {
          SBS.api.detectPublishPipelineStatus().catch(() => null);
        }
        if (SBS.ui && SBS.ui.activeTab === 'tab-publish' && typeof SBS.api.renderTabContent === 'function') {
          SBS.api.renderTabContent();
        }
        showToast(srvOk ? 'Özel uç nokta yayını tamamlandı.' : 'Özel uç nokta yayını başarısız oldu.');
        return;
      }

      const res = await fetch(safeUrl, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': 'Bearer ' + token
        },
        body: JSON.stringify({
          html: bundle.pages['index.html'] || '',
          pages: bundle.pages,
          files: bundle.files
        })
      });
      if (!res.ok) {
        const errText = await res.text().catch(() => '');
        const shortErr = String(errText || '').replace(/\s+/g, ' ').trim().slice(0, 200);
        throw new Error('HTTP ' + res.status + (shortErr ? ' ' + shortErr : ''));
      }
      if (typeof SBS.api.saveEditorSnapshot === 'function') {
        try {
          await SBS.api.saveEditorSnapshot({ silent: true, skipDownloadFallback: true });
        } catch (snapErr) {}
      }
      if (statusEl) {
        statusEl.style.color = 'var(--studio-emerald-ink)';
        statusEl.textContent = `Site başarıyla yayına alındı (${bundle.manifest.length} HTML sayfası + sitemap/robots).`;
      }
      showToast('Çok sayfalı site paketi sunucuda güncellendi.');
    } catch (err) {
      if (statusEl) {
        statusEl.style.color = 'var(--studio-danger-ink)';
        statusEl.textContent = 'Bağlantı Hatası: ' + ((err && err.message) ? err.message : String(err));
      }
    } finally {
      if (btn) btn.disabled = false;
      isManualDeploying = false;
    }
  }

  SBS.exportGlobals({
    publishAllOneClick,
    verifyPublishConfigDryRun,
    stageLargeBundleAssetsIfNeeded,
    openDeployModal,
    closeDeployModal,
    executeDeploy
  });
});
