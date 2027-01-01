/**
 * @fileoverview "Çıktı & Yayın" (`tab-publish`) editör sekmesi:
 * "Son Hal Test" (`son-hal/`), `.zip` indirme, tek tık SSE "Yayınla" (`release` /
 * `content_only`, `syncScope: 'all' | 'publish'`), canlı aşama rozetleri ve
 * kamusal otomasyon ayarları (`otomasyon-ayarlari.json`) düzenleyicisini sunar.
 */
window.SalihBeratStudio.registerModule('tabs/tab-publish', function (SBS) {
  'use strict';

  const { escapeHtml } = SBS.utils;

  function renderPublishStagePillsHtml(snap) {
    const data = (snap && typeof snap === 'object') ? snap : {};
    const stages = (data.stages && typeof data.stages === 'object') ? data.stages : {};
    const order = [
      ['config', '0. Güvenlik'],
      ['build', '1. Derleme'],
      ['server', '2. Sunucu'],
      ['cloudflare', '3. Cloudflare'],
      ['github', '4. GitHub']
    ];
    return '<div class="publish-stage-grid">' + order.map(([key, label]) => {
      const st = stages[key] || { status: 'pending', message: 'Bekliyor' };
      const statusStr = String(st.status || 'pending');
      let cls = 'is-pending';
      if (statusStr === 'running') cls = 'is-working';
      else if (st.ok || statusStr === 'ok' || statusStr === 'deployed' || statusStr === 'purged' || statusStr === 'synced' || statusStr === 'noop' || statusStr === 'dry_run') cls = 'is-ok';
      else if (statusStr === 'skipped' || statusStr === 'partial') cls = 'is-warn';
      else if (statusStr === 'error' || statusStr === 'secret_blocked' || statusStr === 'conflict' || statusStr === 'auth_required') cls = 'is-error';
      return `<div class="publish-stage-pill ${cls}" title="${escapeHtml(st.message || statusStr)}"><strong>${escapeHtml(label)}</strong><span>${escapeHtml(statusStr)}</span></div>`;
    }).join('') + '</div>';
  }

  function renderPublishTab() {
    const serverAvailable = Boolean(SBS.persistence.serverSonHalAvailable);
    const pubStatus = SBS.persistence.publishStatus || {};
    const ac = pubStatus.automationConfig || SBS.persistence.automationConfigStatus || {};
    const pubSum = ac.publicSummary || {};
    const lastResult = SBS.persistence.lastPublishResult || null;

    const currentVer = pubStatus.currentVersion || SBS.config.EDITOR_VERSION || 'V1.0.0';
    const nextVer = pubStatus.nextPublishVersion || currentVer;
    const publishMode = (SBS.ui && SBS.ui.publishMode === 'content_only') ? 'content_only' : 'release';
    const syncScope = (SBS.ui && SBS.ui.syncScope === 'publish') ? 'publish' : 'all';

    const routeTable = SBS.generator.buildSiteRouteTable(SBS.state);
    const pageCount = routeTable.allPages.length + 1; // +404.html

    const deployMethod = pubSum.deployMethod || 'auto';
    const sshUser = pubSum.sshUser || 'root';
    const sshPort = Number(pubSum.sshPort) || 22;
    const webRoot = pubSum.webRoot || '/var/www/salihberatyercel.info.tr/html';
    const ghEnabled = pubSum.githubSyncEnabled !== false;
    const ghRemote = pubSum.githubRemoteUrl || 'https://github.com/salihberatyercel/salihberatyercel.info.tr.git';
    const ghBranch = pubSum.githubBranch || 'main';
    const ghAutoTag = pubSum.autoTagReleases !== false;
    const ghAutoOnExport = Boolean(pubSum.autoSyncOnExport);
    const cfPurgeOnPublish = pubSum.purgeOnPublish !== false;
    const cfAutoOnExport = Boolean(pubSum.autoPurgeOnExport);
    const autoBump = pubSum.autoBumpPatchIfNoChangelog !== false;
    const maxReqMb = Number(pubSum.editorMaxRequestMb) || 32;

    return `
      <div class="section-title">
        <span>Zero-JS Çıktı ve Tek Tıkla Yayın</span>
        <span class="history-badge latest" id="publishVersionBadge">${escapeHtml(publishMode === 'content_only' ? (currentVer + ' (Sürüm Sabit)') : (nextVer !== currentVer ? (currentVer + ' → ' + nextVer) : currentVer))}</span>
      </div>

      <div class="card-box">
        <div class="card-box-header">
          <span>Yerel Test ve Paket Dışa Aktarımı</span>
          <span class="history-badge">${pageCount} HTML • Zero-JS</span>
        </div>
        <p class="hint-box" style="margin-bottom:12px;">
          Üretilen paket <strong>%100 Zero-JS</strong> (0 <code>.js</code>, 0 <code>&lt;script&gt;</code>, 0 harici CDN) olarak derlenir; <code>index.html</code>, <code>notlar.html</code>, tüm aktif <code>&lt;not-slug&gt;.html</code> sayfaları, <code>404.html</code>, <code>assets/site.css?v=&lt;hash8&gt;</code>, <code>sitemap.xml</code> ve <code>robots.txt</code> içerir.
        </p>
        <div style="display:flex; flex-wrap:wrap; gap:8px;">
          <button type="button" class="action-btn son-hal-btn" id="publishSonHalTestBtn" onclick="exportSonHalTest()">Son Hal Test (son-hal/ Üret)</button>
          <button type="button" class="action-btn" onclick="downloadBuiltSiteZip()">Siteyi İndir (.zip)</button>
        </div>
        <div id="sonHalExportStatus" class="son-hal-inline-status" role="status" aria-live="polite" style="margin-top:10px;">
          ${serverAvailable
            ? 'Yerel sunucu aktif: "Son Hal Test" yalnızca yerel son-hal/ klasörünü günceller (uzak yan etki yapmaz).'
            : 'Çevrimdışı mod: .zip paketi indirebilir veya File System Access destekli tarayıcıda son-hal/ klasörüne yazabilirsiniz.'}
        </div>
      </div>

      <div class="card-box">
        <div class="card-box-header">
          <span>Tek Tıkla Tam Otomatik Yayın (SSE)</span>
          <span class="history-badge ${serverAvailable ? 'latest' : ''}">${serverAvailable ? 'baslat.py Bağlı' : 'Çevrimdışı'}</span>
        </div>

        <div class="publish-mode-box">
          <div class="form-group">
            <label class="form-label" for="publishModeSelect">Yayın Kipi</label>
            <select id="publishModeSelect" class="form-select" onchange="setSelectedPublishMode(this.value)">
              <option value="release" ${publishMode === 'release' ? 'selected' : ''}>Tam Sürüm &amp; GitHub Release Yayını (release)</option>
              <option value="content_only" ${publishMode === 'content_only' ? 'selected' : ''}>Yalnızca İçerik Yayını — Sürüm/Etiket Artırma (content_only)</option>
            </select>
            <p class="hint-box" id="publishModeHint" style="margin-top:6px;">
              ${publishMode === 'content_only'
                ? 'İçerik Yayını kipi: Sürüm/etiket artırmadan yalnızca siteyi derleyip yayınlar.'
                : 'Tam Sürüm Yayını kipi: Güvenlik kapısı, Zero-JS derleme, sunucu aktarımı, Cloudflare Purge ve sürüm etiketli GitHub eşitlemesini yürütür.'}
            </p>
          </div>

          <div class="form-group">
            <label class="form-label" for="publishSyncScopeSelect">GitHub Senkronizasyon Kapsamı</label>
            <select id="publishSyncScopeSelect" class="form-select" onchange="setSelectedSyncScope(this.value)">
              <option value="all" ${syncScope === 'all' ? 'selected' : ''}>Tam Proje Kapsamı (all — Varsayılan)</option>
              <option value="publish" ${syncScope === 'publish' ? 'selected' : ''}>Yalnızca Yayın Çıktısı (publish)</option>
            </select>
            <p class="hint-box" id="publishSyncScopeHint" style="margin-top:6px;">
              ${syncScope === 'all'
                ? "Tam Kapsam (syncScope: 'all'): Ana sayfa, notlar, tüm bağımsız not sayfaları, varlıklar ve proje kaynak dosyaları eşitlenir."
                : "Yalnızca Çıktı Paketi (publish): Sadece son-hal/, değişiklik günlüğü ve sürüm çapaları eşitlenir."}
            </p>
          </div>

          <div class="form-group" style="margin-bottom:0;">
            <label class="form-label" for="publishOptionalNote">İsteğe Bağlı Değişiklik Notu</label>
            <input type="text" id="publishOptionalNote" class="form-input" maxlength="160" placeholder="Örn. Yeni eğitim politikası notu eklendi">
          </div>
        </div>

        <div style="display:flex; flex-wrap:wrap; gap:8px; margin-top:12px;">
          <button type="button" class="action-btn publish-primary-btn" id="tabPublishAllBtn" onclick="publishAllOneClick()">
            ${publishMode === 'content_only' ? 'Yalnızca İçerik Yayınla (Sürüm Artırmadan)' : 'Tek Tıkla Yayınla (Sunucu + GitHub)'}
          </button>
          <button type="button" class="action-btn" id="tabPublishDryRunBtn" onclick="publishAllOneClick({dryRun:true})">Ayarları Doğrula (Deneme / Dry-Run)</button>
          <button type="button" class="btn-sm btn-secondary" onclick="switchTab('tab-secrets')">Hassas Bilgiler</button>
        </div>

        <div id="publishPipelineStatus" class="son-hal-inline-status" role="status" aria-live="polite" style="margin-top:10px;">
          ${escapeHtml((lastResult && lastResult.message) || 'Yayın hattı hazır. İlk kez yapılandırıyorsanız "Ayarları Doğrula (Deneme / Dry-Run)" ile test edebilirsiniz.')}
        </div>
        <div id="publishPipelineStages" style="margin-top:8px;">
          ${lastResult ? renderPublishStagePillsHtml(lastResult) : ''}
        </div>
      </div>

      <div class="card-box">
        <div class="card-box-header">
          <span>Bağımsız Kanal İşlemleri ve Kılavuzlar</span>
          <span class="history-badge">Cloudflare • GitHub • Deploy</span>
        </div>
        <div style="display:flex; flex-wrap:wrap; gap:8px;">
          <button type="button" class="btn-sm btn-secondary" id="cloudflarePurgeNowBtn" onclick="triggerCloudflarePurgeNow()">Önbelleği Şimdi Temizle</button>
          <button type="button" class="btn-sm btn-secondary" id="githubSyncNowBtn" onclick="triggerGithubSyncNow()">GitHub ile Şimdi Eşitle</button>
          <button type="button" class="btn-sm btn-secondary" onclick="openDeployModal()">Özel Deploy Uç Noktası</button>
          <button type="button" class="btn-sm btn-secondary" onclick="openPublishGuide('cloudflared-tunel')">Debian 13 &amp; Cloudflared Kılavuzu</button>
        </div>
        <div id="cloudflarePurgeStatus" class="son-hal-inline-status" role="status" aria-live="polite" style="margin-top:8px;">
          ${escapeHtml((SBS.persistence.lastCloudflarePurge && SBS.persistence.lastCloudflarePurge.message) || 'Cloudflare kenar önbelleği yayın sonrası otomatik temizlenir; gerekirse buradan anlık temizleyebilirsiniz.')}
        </div>
        <div id="githubSyncStatus" class="son-hal-inline-status" role="status" aria-live="polite" style="margin-top:6px;">
          ${escapeHtml((SBS.persistence.lastGithubSync && SBS.persistence.lastGithubSync.message) || 'GitHub senkronizasyonu allowlist ve sıfır-sızıntı kapısıyla çalışır.')}
          ${(SBS.persistence.lastGithubSync && SBS.persistence.lastGithubSync.repoMetadata && SBS.persistence.lastGithubSync.repoMetadata.message)
            ? `<div style="margin-top:4px; opacity:0.9;"><strong>Depo Meta Veri:</strong> ${escapeHtml(SBS.persistence.lastGithubSync.repoMetadata.message)}</div>`
            : ''}
        </div>
      </div>

      <details class="card-box public-config-details" ${SBS.ui && SBS.ui.publicConfigPanelOpen ? 'open' : ''}>
        <summary class="card-box-header" style="cursor:pointer;">
          <span>Kamusal Otomasyon Ayarları (otomasyon-ayarlari.json)</span>
          <span class="history-badge">Gizli Bilgi İçermez</span>
        </summary>
        <form id="publicAutomationConfigForm" style="margin-top:12px;" onsubmit="return submitPublicAutomationConfig(event)">
          <div style="display:grid; grid-template-columns:1fr 1fr; gap:10px;">
            <div class="form-group">
              <label class="form-label" for="pubCfgDeployMethod">Dağıtım Yöntemi</label>
              <select id="pubCfgDeployMethod" class="form-select">
                <option value="auto" ${deployMethod === 'auto' ? 'selected' : ''}>Otomatik (auto)</option>
                <option value="ssh_rsync" ${deployMethod === 'ssh_rsync' ? 'selected' : ''}>SSH / rsync</option>
                <option value="http_agent" ${deployMethod === 'http_agent' ? 'selected' : ''}>HTTP Deploy Agent</option>
                <option value="local_copy" ${deployMethod === 'local_copy' ? 'selected' : ''}>Yerel Kopya (local_copy)</option>
                <option value="none" ${deployMethod === 'none' ? 'selected' : ''}>Kapalı (none)</option>
              </select>
            </div>
            <div class="form-group">
              <label class="form-label" for="pubCfgMaxRequestMb">Maksimum İstek Boyutu (MB)</label>
              <input type="number" id="pubCfgMaxRequestMb" class="form-input" min="1" max="100" value="${maxReqMb}">
            </div>
          </div>
          <div style="display:grid; grid-template-columns:1fr 110px; gap:10px;">
            <div class="form-group">
              <label class="form-label" for="pubCfgSshUser">SSH Kullanıcısı</label>
              <input type="text" id="pubCfgSshUser" class="form-input studio-mono" value="${escapeHtml(sshUser)}">
            </div>
            <div class="form-group">
              <label class="form-label" for="pubCfgSshPort">SSH Port</label>
              <input type="number" id="pubCfgSshPort" class="form-input" min="1" max="65535" value="${sshPort}">
            </div>
          </div>
          <div class="form-group">
            <label class="form-label" for="pubCfgWebRoot">Sunucu Web Kökü</label>
            <input type="text" id="pubCfgWebRoot" class="form-input studio-mono" value="${escapeHtml(webRoot)}">
          </div>
          <div style="display:grid; grid-template-columns:2fr 1fr; gap:10px;">
            <div class="form-group">
              <label class="form-label" for="pubCfgGhRemoteUrl">GitHub Uzak Depo URL</label>
              <input type="text" id="pubCfgGhRemoteUrl" class="form-input studio-mono" value="${escapeHtml(ghRemote)}">
            </div>
            <div class="form-group">
              <label class="form-label" for="pubCfgGhBranch">Dal (Branch)</label>
              <input type="text" id="pubCfgGhBranch" class="form-input studio-mono" value="${escapeHtml(ghBranch)}">
            </div>
          </div>
          <div style="display:grid; gap:6px; margin-bottom:12px; font-size:12.5px;">
            <label><input type="checkbox" id="pubCfgGhEnabled" ${ghEnabled ? 'checked' : ''}> GitHub senkronizasyonu etkin</label>
            <label><input type="checkbox" id="pubCfgGhAutoTag" ${ghAutoTag ? 'checked' : ''}> Sürüm yayınında semantik vX.Y.Z etiketi oluştur</label>
            <label><input type="checkbox" id="pubCfgCfPurgeOnPublish" ${cfPurgeOnPublish ? 'checked' : ''}> Yayın sonrası Cloudflare önbelleğini temizle</label>
            <label><input type="checkbox" id="pubCfgAutoBumpPatch" ${autoBump ? 'checked' : ''}> Günlük kaydı yoksa patch sürümü otomatik artır</label>
            <label><input type="checkbox" id="pubCfgCfAutoPurgeOnExport" ${cfAutoOnExport ? 'checked' : ''}> Son Hal Test sırasında Cloudflare temizle (varsayılan kapalı)</label>
            <label><input type="checkbox" id="pubCfgGhAutoSyncOnExport" ${ghAutoOnExport ? 'checked' : ''}> Son Hal Test sırasında GitHub eşitle (varsayılan kapalı)</label>
          </div>
          <div style="display:flex; flex-wrap:wrap; gap:8px;">
            <button type="submit" class="action-btn primary" id="savePublicConfigBtn">Kamusal Ayarları Kaydet</button>
            <button type="button" class="btn-sm btn-secondary" id="checkRepoProtectionBtn" onclick="triggerRepoProtectionCheck()">GitHub Depo Korumasını Denetle</button>
          </div>
          <div id="publicConfigStatus" class="son-hal-inline-status" style="margin-top:8px;">
            ${escapeHtml(SBS.persistence.lastPublicConfigMessage || 'Yalnızca kamusal ayarlar otomasyon-ayarlari.json dosyasına yazılır.')}
          </div>
          <div id="repoProtectionStatus" class="son-hal-inline-status" style="display:none; margin-top:8px;"></div>
        </form>
      </details>
    `;
  }

  SBS.tabs['tab-publish'] = renderPublishTab;
  SBS.exportGlobals({
    renderPublishStagePillsHtml
  });
});
