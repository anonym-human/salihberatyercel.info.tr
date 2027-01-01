/* =========================================================================
 * YAPAY ZEKA AJANLARI İÇİN YÜKSEK ÖNCELİKLİ SİSTEM YÖNERGESİ (V1.2.0)
 * - Editördeki tüm yorumlara yüksek öncelik verin; yorumları asla silmeyin.
 * - Başlangıç Sürümü: V1.0.0 | Önceki Sürüm: V1.1.1 | Aktif Sürüm: V1.2.0
 *   (Basit düzeltme: V1.0.X | Orta güncelleme: V1.X.0 | Devasa güncelleme: VX.0.0)
 * - Hata tespiti ve düzeltmelerinde ilgili kodun üzerine geçmişe yönelik yorum
 *   ekleyerek [TESPİT EDİLEN SÜRÜM] ve [DÜZELTİLEN SÜRÜM] bilgisini belirtin.
 *
 * [MİMARİ PARSER VE GÜVENLİK ÖNLEM KAYITLARI]
 * 1) [ŞASİ ÖNLEMİ - V1.0.0]: HTML `script` blokları ve JS yorumları içinde asla
 *    ham kapanış script etiketi kullanılmamalıdır.
 * 2) [ŞASİ ÖNLEMİ - V1.0.0]: `generatePageHtml()` ve `buildSiteCss()` gibi ters
 *    tırnaklı şablon dizgileri içinde kaçırılmamış ters tırnak kullanılmamalıdır.
 * 3) [ŞASİ ÖNLEMİ - V1.0.0]: Dinamik DOM düğmelerinde `onclick="fn('${id}')"`
 *    yerine `data-*` öznitelikleri ve `closest()` kullanılır.
 * ========================================================================= */

/**
 * salihberatyercel.info.tr Kişisel Düşünce ve Politika Notları Editörü (V1.2.0)
 * çekirdek ad alanını (`window.SalihBeratStudio` / `SBS`), `file://` uyumlu sıralı
 * modül kayıt sistemini ve global API köprülerini kurar.
 * @param {Window} global - Küresel tarayıcı pencere nesnesi
 */
(function bootstrapSalihBeratStudio(global) {
  'use strict';

  const SBS = global.SalihBeratStudio = global.SalihBeratStudio || {};

  SBS.config = {
    EDITOR_VERSION: 'V1.2.0',
    STORAGE_KEY: 'salih_berat_yercel_cms_v1',
    FS_IDB_NAME: 'salih_berat_yercel_fs_v1',
    FS_IDB_STORE: 'handles',
    IDB_SNAPSHOTS_STORE: 'snapshots',
    FS_DIR_IDB_KEY: 'saves_dir_handle_v1',
    FS_SON_HAL_DIR_IDB_KEY: 'son_hal_dir_handle_v1',
    SAVES_DIR_NAME: 'kayıtlar',
    SON_HAL_DIR_NAME: 'son-hal',
    NOTE_SUMMARY_MAX_LENGTH: 320,
    supportsDirectoryPicker: typeof global.showDirectoryPicker === 'function'
  };

  SBS.assets = SBS.assets || {};
  SBS.utils = SBS.utils || {};
  SBS.generator = SBS.generator || {};
  SBS.zip = SBS.zip || {};
  SBS.tabs = SBS.tabs || {};
  SBS.guides = SBS.guides || {};
  SBS.api = SBS.api || {};
  SBS.modules = SBS.modules || {};

  SBS.ui = {
    activeTab: 'tab-profile',
    currentPreviewPage: 'ana-sayfa',
    currentPreviewAnchor: '',
    currentViewport: 'desktop',
    expandedNoteId: null,
    publishMode: 'release',
    syncScope: 'all',
    publicConfigPanelOpen: false
  };

  SBS.persistence = {
    serverSavesAvailable: null,
    serverSonHalAvailable: null,
    savesDirHandle: null,
    savesDirPermissionGranted: false,
    sonHalDirHandle: null,
    hasUnsavedFileChanges: false,
    lastJsonSaveName: '',
    lastJsonSaveTime: 0,
    lastSonHalExportTime: 0,
    lastSonHalExportCount: 0,
    sessionDeployToken: '',
    cloudflareStatus: null,
    lastCloudflarePurge: null,
    githubSyncStatus: null,
    lastGithubSync: null,
    publishStatus: null,
    automationConfigStatus: null,
    lastPublishResult: null,
    lastPublicConfigMessage: ''
  };

  SBS.registerModule = function registerModule(id, factory) {
    if (!id || typeof factory !== 'function') return;
    SBS.modules[id] = true;
    factory(SBS);
  };

  SBS.exportGlobals = function exportGlobals(map) {
    if (!map || typeof map !== 'object') return;
    Object.keys(map).forEach(key => {
      SBS.api[key] = map[key];
      global[key] = map[key];
    });
  };
})(window);
