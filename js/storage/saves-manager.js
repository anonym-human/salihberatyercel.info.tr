/**
 * @fileoverview `kayıtlar/` klasörü tabanlı hafif JSON kayıt yönetimi (`saveEditorSnapshot`),
 * açılışta en son kaydın otomatik tespiti ve yüklenmesi (`initSavesSystem`),
 * yerel `/api/saves` servis desteği, evrensel `webkitdirectory` / IndexedDB yedeği ve
 * "Geçmiş Kayıtlar" modal penceresini yönetir.
 *
 * [MİMARİ HATA ÖNLEM KAYDI - ŞASİDEN AKTARILDI]
 * - [ŞASİ ÖNLEMİ - V1.0.0]: Firefox, gömülü webview tarayıcıları veya `showDirectoryPicker`
 *   API'sini desteklemeyen bağlamlarda klasör okuma akışının durmaması için `/api/saves`
 *   (`baslat.py`) ve `showDirectoryPicker` erişilemediğinde `<input type="file" webkitdirectory>`
 *   klasör okuyucusu ile IndexedDB `snapshots` deposu 3. katman kalıcılık olarak entegre edilmiştir.
 */
window.SalihBeratStudio.registerModule('storage/saves-manager', function (SBS) {
  'use strict';

  const {
    escapeHtml,
    format24HourTime,
    getIsoDateString,
    formatTurkishDate,
    showToast,
    showConfirmModal
  } = SBS.utils;

  let cachedSaveRecords = [];
  let isSavingSnapshot = false;

  /**
   * Kayıt dosya adlarının yol geçişi (`../`, `/`, `\`) veya gizli dosya içermeyen
   * güvenli `.json` biçiminde olduğunu doğrular.
   *
   * [TESPİT EDİLEN SÜRÜM: V1.0.3] -> [DÜZELTİLEN SÜRÜM: V1.0.4]
   * (a) Hata ve Gerçek Hayat Etkisi: `readSaveStateByFilename`, `deleteSaveFromHistory` ve IndexedDB listeleme yolu dosya adı beyaz listesi ile `rawState` şema ön-denetimi uygulamadığından bozuk/yol geçişli kayıt adları veya hatalı IDB nesneleri işlenebiliyordu.
   * (b) Uygulanan Çözüm: `isValidSaveFilename` beyaz listesi ve IDB kayıt süzgeci eklendi.
   * @param {*} filename - İncelenecek dosya adı
   * @returns {boolean} Güvenli kayıt dosya adıysa true
   */
  function isValidSaveFilename(filename) {
    if (typeof filename !== 'string') return false;
    const trimmed = filename.trim();
    if (!trimmed || trimmed.startsWith('.') || trimmed.includes('..')) return false;
    return /^[A-Za-z0-9._-]+\.json$/.test(trimmed);
  }

  /**
   * Tarih nesnesinden dosya adı ve kayıt meta verisi için `YYYY-AA-GG_SS-DD-sn` etiketi üretir.
   * @param {Date} [dateObj] - Tarih nesnesi
   * @returns {string} 24 saat biçiminde zaman damgası etiketi
   */
  function buildSavedIsoTag(dateObj) {
    const d = (dateObj instanceof Date && !isNaN(dateObj.getTime())) ? dateObj : new Date();
    const isoDate = getIsoDateString(d);
    const timeTag = format24HourTime(d, true).replace(/:/g, '-');
    return `${isoDate}_${timeTag}`;
  }

  /**
   * Aynı saniye içinde art arda alınan kayıtların bir önceki dosyayı ezmesini önlemek için
   * gerekirse `_2`, `_3` soneki ekleyerek benzersiz kayıt dosyası adı üretir.
   *
   * [TESPİT EDİLEN SÜRÜM: V1.0.2] -> [DÜZELTİLEN SÜRÜM: V1.0.3]
   * (a) Hata ve Gerçek Hayat Etkisi: Aynı saniye içindeki ikinci kayıt aynı adı üreterek önceki kaydı sessizce eziyordu.
   * (b) Uygulanan Çözüm: Önbellek ve son kayıt adıyla çakışma kontrolü yapan benzersiz ad üreteci eklendi.
   * @param {Date} [dateObj] - Tarih nesnesi
   * @returns {string} Çakışmayan kayıt dosyası adı
   */
  function buildUniqueSaveFilename(dateObj) {
    const tag = buildSavedIsoTag(dateObj);
    const baseName = `kayit_${tag}.json`;
    const used = new Set(cachedSaveRecords.map(r => r && r.filename).filter(Boolean));
    if (SBS.persistence.lastJsonSaveName) used.add(SBS.persistence.lastJsonSaveName);
    if (!used.has(baseName)) return baseName;
    let suffix = 2;
    while (used.has(`kayit_${tag}_${suffix}.json`)) {
      suffix += 1;
    }
    return `kayit_${tag}_${suffix}.json`;
  }

  /**
   * `kayit_YYYY-AA-GG_SS-DD-sn.json` biçimli dosya adından milisaniye zaman damgasını çıkarır.
   * @param {string} filename - Dosya adı
   * @returns {number} Epoch milisaniye (çözümlenemezse 0)
   */
  function parseFilenameTimestamp(filename) {
    const match = String(filename || '').match(/(\d{4})-(\d{2})-(\d{2})_(\d{2})-(\d{2})-(\d{2})/);
    if (!match) return 0;
    const d = new Date(
      Number(match[1]),
      Number(match[2]) - 1,
      Number(match[3]),
      Number(match[4]),
      Number(match[5]),
      Number(match[6])
    );
    return isNaN(d.getTime()) ? 0 : d.getTime();
  }

  /**
   * Bayt boyutunu okunabilir KB metnine dönüştürür.
   * @param {number} bytes - Bayt cinsinden boyut
   * @returns {string} Örn. "14.2 KB"
   */
  function formatSaveSizeKb(bytes) {
    const kb = (Number(bytes) || 0) / 1024;
    return kb.toFixed(1) + ' KB';
  }

  /**
   * Mevcut editör durumundan hafif JSON kayıt yükü (`format`, `version`, `savedAt`, `savedIso`, `revision`, `state`) üretir.
   *
   * [TESPİT EDİLEN SÜRÜM: V1.0.3] -> [DÜZELTİLEN SÜRÜM: V1.0.4]
   * (a) Hata ve Gerçek Hayat Etkisi: Hafif JSON anlık kayıt paketi doğrudan `SBS.state` klonladığı için olası gizli yayın anahtarlarını `kayıtlar/*.json` dosyasına yazabiliyordu.
   * (b) Uygulanan Çözüm: Kayıt paketinde `SBS.api.cloneStateWithoutSecrets(SBS.state)` kullanıldı.
   * @returns {Object} JSON kayıt paketi
   */
  function buildSaveSnapshotPayload() {
    SBS.api.updateEditorMeta(true);
    SBS.api.persistLocalOnly();
    const meta = SBS.state.__editorMeta || {};
    const savedAt = Number(meta.savedAt) || Date.now();
    const savedDate = new Date(savedAt);
    const notes = Array.isArray(SBS.state.notes) ? SBS.state.notes : [];
    const principles = Array.isArray(SBS.state.principles) ? SBS.state.principles : [];
    const principlesCount = principles.length;
    const cleanState = (typeof SBS.api.cloneStateWithoutSecrets === 'function')
      ? SBS.api.cloneStateWithoutSecrets(SBS.state)
      : JSON.parse(JSON.stringify(SBS.state));
    return {
      format: 'salihberatyercel-save-v1',
      version: SBS.config.EDITOR_VERSION,
      savedAt: savedAt,
      savedIso: buildSavedIsoTag(savedDate),
      revision: Number(meta.revision) || 1,
      notesCount: notes.length,
      principlesCount: principlesCount,
      state: cleanState
    };
  }

  /**
   * Diskten okunan bir `.json` kayıt dosyasını ayrıştırıp özet meta verisiyle döndürür.
   * @param {string} filename - Dosya adı
   * @param {string} rawText - Ham JSON metni
   * @param {number} [sizeBytes] - Dosya boyutu (bayt)
   * @param {number} [lastModifiedMs] - Dosya son değişiklik zamanı
   * @returns {Object|null} Ayrıştırılmış kayıt meta nesnesi veya geçersizse null
   */
  function parseSaveRecordMeta(filename, rawText, sizeBytes, lastModifiedMs) {
    try {
      const parsed = JSON.parse(rawText);
      const rawState = SBS.api.extractRawStateFromSaveObject(parsed);
      if (!rawState) return null;

      const meta = (rawState.__editorMeta && typeof rawState.__editorMeta === 'object') ? rawState.__editorMeta : {};
      const savedAt = Number(parsed.savedAt) ||
        Number(meta.savedAt) ||
        parseFilenameTimestamp(filename) ||
        Number(lastModifiedMs) ||
        0;

      const revision = Number(parsed.revision) || Number(meta.revision) || 0;
      const version = String(parsed.version || meta.version || '-');
      const notes = Array.isArray(rawState.notes) ? rawState.notes : [];
      const principles = Array.isArray(rawState.principles) ? rawState.principles : [];
      const notesCount = Number(parsed.notesCount) || notes.length;
      const principlesCount = Number(parsed.principlesCount) || principles.length;
      const byteLen = Number(sizeBytes) || new Blob([rawText]).size;

      return {
        filename,
        savedAt,
        revision,
        version,
        notesCount,
        principlesCount,
        sizeBytes: byteLen,
        rawState
      };
    } catch (e) {
      return null;
    }
  }

  /**
   * Kayıt listesini en yeniden en eskiye sıralar (`savedAt`, eşitlikte `revision` ve dosya adı).
   * @param {Array} records - Kayıt meta nesneleri
   * @returns {Array} Sıralı yeni dizi
   */
  function sortSaveRecordsNewestFirst(records) {
    return (records || []).slice().sort((a, b) => {
      const timeDiff = (Number(b.savedAt) || 0) - (Number(a.savedAt) || 0);
      if (timeDiff !== 0) return timeDiff;
      const revDiff = (Number(b.revision) || 0) - (Number(a.revision) || 0);
      if (revDiff !== 0) return revDiff;
      return String(b.filename || '').localeCompare(String(a.filename || ''));
    });
  }

  /**
   * Proje yerel bir HTTP sunucusu (`baslat.py`) üzerinden açılmışsa `/api/saves` uç noktasının
   * kullanılabilirliğini algılar (`file://` üzerinde atlanır).
   * @returns {Promise<boolean>} `/api/saves` uç noktası aktifse true
   */
  async function detectServerSavesEndpoint() {
    if (window.location.protocol !== 'http:' && window.location.protocol !== 'https:') {
      SBS.persistence.serverSavesAvailable = false;
      return false;
    }
    try {
      const res = await fetch('/api/saves', { method: 'GET', cache: 'no-store' });
      if (!res.ok) {
        SBS.persistence.serverSavesAvailable = false;
        return false;
      }
      const ctype = (res.headers.get('content-type') || '').toLowerCase();
      if (ctype.indexOf('json') === -1) {
        SBS.persistence.serverSavesAvailable = false;
        return false;
      }
      const data = await res.json();
      const valid = Array.isArray(data) || (data && Array.isArray(data.saves));
      SBS.persistence.serverSavesAvailable = Boolean(valid);
      return SBS.persistence.serverSavesAvailable;
    } catch (e) {
      SBS.persistence.serverSavesAvailable = false;
      return false;
    }
  }

  /**
   * Aktif kayıt kanalından (`/api/saves`, bağlı `kayıtlar/` dizin tutamacı veya IndexedDB `snapshots`)
   * tüm geçerli `.json` kayıtlarını en yeniden en eskiye sıralı olarak listeler.
   * @returns {Promise<Array>} Kayıt meta özetleri dizisi
   */
  async function listSaves() {
    if (SBS.persistence.serverSavesAvailable) {
      try {
        const res = await fetch('/api/saves', { method: 'GET', cache: 'no-store' });
        if (!res.ok) return [];
        const data = await res.json();
        const rawList = Array.isArray(data) ? data : (Array.isArray(data && data.saves) ? data.saves : []);
        const normalized = rawList
          .filter(item => item && isValidSaveFilename(item.filename))
          .map(item => ({
            filename: String(item.filename).trim(),
            savedAt: Number(item.savedAt) || parseFilenameTimestamp(item.filename) || 0,
            revision: Number(item.revision) || 0,
            version: String(item.version || '-'),
            notesCount: Number(item.notesCount) || 0,
            principlesCount: Number(item.principlesCount) || 0,
            sizeBytes: Number(item.sizeBytes) || 0,
            rawState: item.state || null
          }));
        cachedSaveRecords = sortSaveRecordsNewestFirst(normalized);
        return cachedSaveRecords;
      } catch (e) {
        return [];
      }
    }

    const dirHandle = SBS.persistence.savesDirHandle;
    if (dirHandle && SBS.persistence.savesDirPermissionGranted) {
      const found = [];
      try {
        for await (const entry of dirHandle.values()) {
          if (entry && entry.kind === 'file' && isValidSaveFilename(entry.name)) {
            try {
              const file = await entry.getFile();
              const text = await file.text();
              const meta = parseSaveRecordMeta(entry.name, text, file.size, file.lastModified);
              if (meta) found.push(meta);
            } catch (e) {}
          }
        }
        cachedSaveRecords = sortSaveRecordsNewestFirst(found);
        return cachedSaveRecords;
      } catch (err) {
        if (err && (err.name === 'NotAllowedError' || err.name === 'SecurityError')) {
          SBS.persistence.savesDirPermissionGranted = false;
          SBS.api.updateAutoSaveUI('idle');
        }
      }
    }

    if (typeof SBS.api.listSnapshotsFromIdb === 'function') {
      const idbList = await SBS.api.listSnapshotsFromIdb();
      const filteredIdb = (Array.isArray(idbList) ? idbList : [])
        .filter(item =>
          item &&
          typeof item === 'object' &&
          !Array.isArray(item) &&
          isValidSaveFilename(item.filename) &&
          item.rawState &&
          typeof item.rawState === 'object' &&
          !Array.isArray(item.rawState)
        )
        .map(item => ({
          filename: item.filename.trim(),
          savedAt: Number(item.savedAt) || parseFilenameTimestamp(item.filename) || 0,
          revision: Number(item.revision) || 0,
          version: String(item.version || '-'),
          notesCount: Number(item.notesCount) || 0,
          principlesCount: Number(item.principlesCount) || 0,
          sizeBytes: Number(item.sizeBytes) || 0,
          rawState: item.rawState
        }));
      cachedSaveRecords = sortSaveRecordsNewestFirst(filteredIdb);
      return cachedSaveRecords;
    }

    cachedSaveRecords = [];
    return [];
  }

  /**
   * Dosya adına göre ilgili kayıt dosyasının ham `state` verisini okur.
   *
   * [TESPİT EDİLEN SÜRÜM: V1.0.3] -> [DÜZELTİLEN SÜRÜM: V1.0.4]
   * (a) Hata ve Gerçek Hayat Etkisi: `readSaveStateByFilename` doğrudan dosya adını `getFileHandle` / `/api/saves` / IDB yollarına iletiyor ve önbellekten ham nesneyi şema/prototip temizliği yapmadan kopyalıyordu.
   * (b) Uygulanan Çözüm: `isValidSaveFilename` beyaz liste denetimi ve `extractRawStateFromSaveObject` ile tek tip temizleme zorunlu hale getirildi.
   * @param {string} filename - Okunacak `.json` kayıt dosyası adı
   * @returns {Promise<Object|null>} Ham `state` nesnesi veya null
   */
  async function readSaveStateByFilename(filename) {
    if (!isValidSaveFilename(filename)) return null;
    const cleanName = filename.trim();
    const cached = cachedSaveRecords.find(r => r.filename === cleanName && r.rawState);
    if (cached && cached.rawState) {
      return SBS.api.extractRawStateFromSaveObject(cached.rawState);
    }

    if (SBS.persistence.serverSavesAvailable) {
      const res = await fetch('/api/saves/' + encodeURIComponent(cleanName), { method: 'GET', cache: 'no-store' });
      if (!res.ok) throw new Error('Kayıt okunamadı (HTTP ' + res.status + ')');
      const parsed = await res.json();
      return SBS.api.extractRawStateFromSaveObject(parsed);
    }

    const dirHandle = SBS.persistence.savesDirHandle;
    if (dirHandle && SBS.persistence.savesDirPermissionGranted) {
      const fh = await dirHandle.getFileHandle(cleanName);
      const file = await fh.getFile();
      const text = await file.text();
      const parsed = JSON.parse(text);
      return SBS.api.extractRawStateFromSaveObject(parsed);
    }

    if (typeof SBS.api.getSnapshotFromIdb === 'function') {
      const rec = await SBS.api.getSnapshotFromIdb(cleanName);
      return rec && rec.rawState ? SBS.api.extractRawStateFromSaveObject(rec.rawState) : null;
    }
    return null;
  }

  /**
   * Yüklenen ham `state` nesnesini şema kurallarıyla normalize edip editör durumuna uygular,
   * `localStorage` alanını günceller, aktif sekmeyi ve canlı önizlemeyi yeniler.
   * @param {Object} rawState - Kayıttan okunan ham editör durum nesnesi
   * @param {string} [noticeMsg] - Başarı bildirimi mesajı
   * @returns {boolean} Başarılıysa true
   */
  function applyLoadedStateObject(rawState, noticeMsg) {
    if (!rawState || typeof rawState !== 'object') return false;
    const copy = JSON.parse(JSON.stringify(rawState));
    SBS.state = SBS.api.normalizeLoadedState(
      SBS.api.deepMerge(JSON.parse(JSON.stringify(SBS.assets.DEFAULT_STATE)), copy)
    );

    /* [TESPİT EDİLEN SÜRÜM: V1.0.4] -> [DÜZELTİLEN SÜRÜM: V2.0.0]
     * (a) Hata ve Gerçek Hayat Etkisi: Kayıt geri yükleme (`applyLoadedStateObject`) yalnızca eski `currentPreviewAnchor` alanını okuduğu için çoklu sayfa `currentPreviewPage` bilgisini geri yüklemiyor ve eski `V1.0.4` kayıtları yanlış sayfada açılıyordu.
     * (b) Uygulanan Çözüm: `normalizeLoadedState` tarafından göç ettirilip doğrulanan `currentPreviewPage` ve `currentPreviewAnchor` alanları birlikte geri yüklendi. */
    SBS.ui.activeTab = (SBS.state.__editorMeta && SBS.state.__editorMeta.activeTab) || 'tab-profile';
    SBS.ui.currentPreviewPage = (SBS.state.__editorMeta && SBS.state.__editorMeta.currentPreviewPage) || 'ana-sayfa';
    SBS.ui.currentPreviewAnchor = (SBS.state.__editorMeta && SBS.state.__editorMeta.currentPreviewAnchor) || '';
    SBS.ui.currentViewport = (SBS.state.__editorMeta && SBS.state.__editorMeta.viewport) || 'desktop';
    SBS.ui.expandedNoteId = null;

    /* [TESPİT EDİLEN SÜRÜM: V1.0.2] -> [DÜZELTİLEN SÜRÜM: V1.0.3]
     * (a) Hata ve Gerçek Hayat Etkisi: Kayıt yükleme sonrası sekme düğmelerinin `aria-selected` özniteliği güncellenmiyordu.
     * (b) Uygulanan Çözüm: `aria-selected` durumu aktif sekmeyle eşitlendi. */
    document.querySelectorAll('.tab-btn').forEach(b => {
      b.classList.remove('active');
      b.setAttribute('aria-selected', 'false');
    });
    const activeBtn = document.getElementById('btn-' + SBS.ui.activeTab);
    if (activeBtn) {
      activeBtn.classList.add('active');
      activeBtn.setAttribute('aria-selected', 'true');
    } else {
      SBS.ui.activeTab = 'tab-profile';
      const fallbackBtn = document.getElementById('btn-tab-profile');
      if (fallbackBtn) {
        fallbackBtn.classList.add('active');
        fallbackBtn.setAttribute('aria-selected', 'true');
      }
    }

    if (typeof SBS.api.applyViewportUI === 'function') {
      SBS.api.applyViewportUI(SBS.ui.currentViewport);
    }
    SBS.api.persistLocalOnly();
    SBS.persistence.hasUnsavedFileChanges = false;
    if (typeof SBS.api.resetPreviewScroll === 'function') {
      SBS.api.resetPreviewScroll();
    }
    SBS.api.renderTabContent();
    SBS.api.updateLivePreview();
    SBS.api.updateAutoSaveUI('saved');
    if (noticeMsg) showToast(noticeMsg);
    return true;
  }

  /**
   * Aktif kayıt kaynağındaki en güncel `.json` dosyasını tespit eder ve editöre yükler.
   *
   * [TESPİT EDİLEN SÜRÜM: V1.0.2] -> [DÜZELTİLEN SÜRÜM: V1.0.3]
   * (a) Hata ve Gerçek Hayat Etkisi: Tarayıcı `localStorage` belleğinde henüz `kayıtlar/` klasörüne yazılmamış daha yeni değişiklikler varken sayfa yeniden açıldığında editör `hasUnsavedFileChanges` bayrağını false bırakarak yanıltıcı biçimde yeşil "kayıtlı" durumu gösteriyordu.
   * (b) Uygulanan Çözüm: `currentSavedAt > latest.savedAt` veya diskte kayıt yokken `currentSavedAt > 0` durumunda `hasUnsavedFileChanges = true` olarak işaretlendi.
   * @param {boolean} [forceLoad=false] - true ise mevcut yerel `savedAt` değerinden bağımsız yükler
   * @returns {Promise<boolean>} En son kayıt yüklendiyse true
   */
  async function loadLatestSaveFromActiveSource(forceLoad = false) {
    const saves = await listSaves();
    const currentSavedAt = (SBS.state.__editorMeta && Number(SBS.state.__editorMeta.savedAt)) || 0;
    if (!saves.length) {
      if (currentSavedAt > 0) {
        SBS.persistence.hasUnsavedFileChanges = true;
        SBS.api.updateAutoSaveUI('idle');
      }
      return false;
    }

    const latest = saves[0];
    if (!forceLoad && currentSavedAt > 0 && latest.savedAt <= currentSavedAt) {
      if (currentSavedAt > latest.savedAt) {
        SBS.persistence.hasUnsavedFileChanges = true;
      }
      SBS.persistence.lastJsonSaveTime = latest.savedAt ? new Date(latest.savedAt) : null;
      SBS.persistence.lastJsonSaveName = latest.filename;
      SBS.api.updateAutoSaveUI('idle');
      return false;
    }

    const rawState = await readSaveStateByFilename(latest.filename);
    if (!rawState) return false;

    SBS.persistence.lastJsonSaveTime = latest.savedAt ? new Date(latest.savedAt) : new Date();
    SBS.persistence.lastJsonSaveName = latest.filename;
    applyLoadedStateObject(rawState, 'En son kayıt yüklendi: ' + latest.filename);
    return true;
  }

  /**
   * `showDirectoryPicker` desteklemeyen tarayıcılarda standart `<input type="file" webkitdirectory>`
   * ile `kayıtlar/` klasöründeki `.json` dosyalarını okuyup IndexedDB geçmişine aktarır.
   */
  function pickLegacyDirectoryForImport() {
    let input = document.getElementById('legacySavesDirInput');
    if (!input) {
      input = document.createElement('input');
      input.type = 'file';
      input.id = 'legacySavesDirInput';
      input.multiple = true;
      input.setAttribute('webkitdirectory', '');
      input.setAttribute('directory', '');
      input.style.display = 'none';
      document.body.appendChild(input);
      input.addEventListener('change', async function (ev) {
        const files = Array.from((ev.target && ev.target.files) || []);
        input.value = '';
        const jsonFiles = files.filter(f => f && f.name && f.name.toLowerCase().endsWith('.json'));
        if (!jsonFiles.length) {
          showToast('Seçilen klasörde geçerli .json kayıt dosyası bulunamadı.');
          return;
        }
        let importedCount = 0;
        for (const f of jsonFiles) {
          try {
            const text = await f.text();
            const meta = parseSaveRecordMeta(f.name, text, f.size, f.lastModified);
            if (meta) {
              await SBS.api.saveSnapshotToIdb(meta);
              importedCount++;
            }
          } catch (e) {}
        }
        if (importedCount > 0) {
          await loadLatestSaveFromActiveSource(true);
          if (isHistoryModalOpen()) refreshSavesHistoryList();
          if (SBS.ui.activeTab === 'tab-archive') SBS.api.renderTabContent();
        } else {
          showToast('Klasördeki JSON dosyaları okunamadı.');
        }
      });
    }
    input.click();
  }

  /**
   * Açılışta `/api/saves` uç noktasını, `IndexedDB` içindeki `kayıtlar/` klasörü tutamacını
   * ve yerleşik `snapshots` deposunu kontrol eder; okuma izni aktifse en son kaydı otomatik yükler.
   *
   * [TESPİT EDİLEN SÜRÜM: V1.0.2] -> [DÜZELTİLEN SÜRÜM: V1.0.3]
   * (a) Hata ve Gerçek Hayat Etkisi: Editör "Kayıt & Yedek" sekmesi açıkken açıldığında `initSavesSystem` asenkron sunucu/klasör algılamasını tamamladıktan sonra sekmeyi yenilemediği için sekme içeriği bayat ("Klasör Bağlı Değil") kalıyordu.
   * (b) Uygulanan Çözüm: Başlangıç algılaması tamamlandıktan sonra aktif sekme `'tab-archive'` ise `renderTabContent()` ile arayüzün güncellenmesi sağlandı.
   */
  async function initSavesSystem() {
    const hasServer = await detectServerSavesEndpoint();
    if (hasServer) {
      SBS.api.updateAutoSaveUI('idle');
      const loaded = await loadLatestSaveFromActiveSource(false);
      if (!loaded && SBS.ui.activeTab === 'tab-archive') SBS.api.renderTabContent();
      return;
    }

    if (SBS.config.supportsDirectoryPicker) {
      const storedDir = await SBS.api.loadDirectoryHandleFromIdb();
      if (storedDir) {
        SBS.persistence.savesDirHandle = storedDir;
        try {
          const rwPerm = await storedDir.queryPermission({ mode: 'readwrite' });
          if (rwPerm === 'granted') {
            SBS.persistence.savesDirPermissionGranted = true;
          } else {
            const rPerm = await storedDir.queryPermission({ mode: 'read' });
            SBS.persistence.savesDirPermissionGranted = (rPerm === 'granted');
          }
        } catch (e) {
          SBS.persistence.savesDirPermissionGranted = false;
        }
      }
      SBS.api.updateAutoSaveUI('idle');
      if (SBS.persistence.savesDirHandle && SBS.persistence.savesDirPermissionGranted) {
        const loaded = await loadLatestSaveFromActiveSource(false);
        if (!loaded && SBS.ui.activeTab === 'tab-archive') SBS.api.renderTabContent();
        return;
      }
    }

    SBS.api.updateAutoSaveUI('idle');
    const loaded = await loadLatestSaveFromActiveSource(false);
    if (!loaded && SBS.ui.activeTab === 'tab-archive') SBS.api.renderTabContent();
  }

  /**
   * `File System Access API` ile `kayıtlar/` klasörünü bağlar; desteklenmiyorsa
   * evrensel `webkitdirectory` klasör seçicisiyle `.json` kayıtlarını içeri alır.
   * @param {boolean} [forceNewPicker=false] - true ise mevcut bağlantı olsa bile yeni klasör seçici açar
   * @param {Object} [options] - Ek seçenekler (`skipAutoLoad: true` ise yalnızca bağlar)
   * @returns {Promise<boolean>} Bağlantı başarılıysa true
   */
  async function linkSavesDirectory(forceNewPicker = false, options = {}) {
    const p = SBS.persistence;
    if (p.serverSavesAvailable && !forceNewPicker) {
      const loaded = await loadLatestSaveFromActiveSource(true);
      if (!loaded) showToast('kayıtlar/ klasöründe henüz kayıtlı .json dosyası bulunmuyor.');
      return true;
    }

    if (!SBS.config.supportsDirectoryPicker) {
      if (!options.skipAutoLoad) {
        pickLegacyDirectoryForImport();
      }
      return false;
    }

    try {
      if (!forceNewPicker && p.savesDirHandle) {
        const perm = await p.savesDirHandle.requestPermission({ mode: 'readwrite' });
        if (perm === 'granted') {
          p.savesDirPermissionGranted = true;
          SBS.api.updateAutoSaveUI('linked');
          if (!options.skipAutoLoad) {
            const loaded = await loadLatestSaveFromActiveSource(true);
            if (!loaded) {
              showToast('"' + p.savesDirHandle.name + '" klasörü bağlandı!');
            }
          }
          if (SBS.ui.activeTab === 'tab-archive') SBS.api.renderTabContent();
          if (isHistoryModalOpen()) refreshSavesHistoryList();
          return true;
        }
      }

      const dirHandle = await window.showDirectoryPicker({ mode: 'readwrite' });
      if (!dirHandle) return false;

      const perm = await dirHandle.requestPermission({ mode: 'readwrite' });
      if (perm !== 'granted') {
        showToast('Klasöre yazma izni verilmedi.');
        return false;
      }

      p.savesDirHandle = dirHandle;
      p.savesDirPermissionGranted = true;
      await SBS.api.saveDirectoryHandleToIdb(dirHandle);
      SBS.api.updateAutoSaveUI('linked');

      if (!options.skipAutoLoad) {
        const loaded = await loadLatestSaveFromActiveSource(true);
        if (!loaded) {
          showToast('"' + dirHandle.name + '" klasörü bağlandı!');
        }
      }
      if (SBS.ui.activeTab === 'tab-archive') SBS.api.renderTabContent();
      if (isHistoryModalOpen()) refreshSavesHistoryList();
      return true;
    } catch (err) {
      if (err && err.name === 'AbortError') return false;
      showToast('Klasör bağlanamadı: ' + (err && err.message ? err.message : err));
      return false;
    }
  }

  /**
   * Kayıtlı `kayıtlar/` klasörü bağlantısını kaldırır ve IndexedDB tutamacını temizler.
   */
  async function unlinkSavesDirectory() {
    SBS.persistence.savesDirHandle = null;
    SBS.persistence.savesDirPermissionGranted = false;
    SBS.persistence.lastJsonSaveTime = null;
    SBS.persistence.lastJsonSaveName = '';
    cachedSaveRecords = [];
    await SBS.api.clearDirectoryHandleFromIdb();
    SBS.api.updateAutoSaveUI('idle');
    if (SBS.ui.activeTab === 'tab-archive') SBS.api.renderTabContent();
    showToast('kayıtlar/ klasörü bağlantısı kesildi.');
  }

  /**
   * "Editörü Kaydet" (ve Ctrl+S) tıklandığında veya başarılı tek-tık yayın sonrasında
   * güncel editör verisini zaman damgalı hafif JSON formatında `kayıtlar/` klasörüne
   * (veya desteklemeyen tarayıcılarda IndexedDB geçmişine) kaydeder.
   *
   * [TESPİT EDİLEN SÜRÜM: V1.0.2] -> [DÜZELTİLEN SÜRÜM: V1.0.3]
   * (a) Hata ve Gerçek Hayat Etkisi: Hızlı art arda `Ctrl+S` basıldığında eşzamanlı asenkron kayıt çağrıları dosya yazım yarışına giriyor ve aynı saniye içindeki kayıtlar aynı dosya adıyla birbirinin üzerine yazarak veri kaybına yol açıyordu; ayrıca tarayıcı içi indirmede `URL.revokeObjectURL` eşzamanlı çağrılıyordu.
   * (b) Uygulanan Çözüm: `isSavingSnapshot` eşzamanlılık kilidi, `normalizeAllNoteSlugs` çağrısı, `buildUniqueSaveFilename` ile aynı saniye çakışma koruması (`_2`, `_3`...), önbellek eşitlemesi ve ertelenmiş `URL.revokeObjectURL` eklendi.
   * [TESPİT EDİLEN SÜRÜM: V9.11.0] -> [DÜZELTİLEN SÜRÜM: V9.12.0]
   * [HATA NEDENİ] Başarılı yayın sonrasında `saveEditorSnapshot` otomatik çağrılmadığından `kayıtlar/` anlık yedeği alınmıyor ve `hasUnsavedFileChanges` bayrağı temizlenmiyordu.
   * [ÇÖZÜM VE ÖNLEM] `saveEditorSnapshot({ silent, skipDownloadFallback })` seçenekleri eklendi; yayın sonrası sessiz anlık yedekleme tarayıcı indirme/izin penceresi açmadan `kayıtlar/` yedekler ve kirli durumu temizler.
   * @param {Object} [options] - `{ silent?: boolean, skipDownloadFallback?: boolean }`
   * @returns {Promise<boolean>} Başarılıysa true
   */
  async function saveEditorSnapshot(options) {
    if (isSavingSnapshot) return false;
    if (typeof SBS.api.flushPendingPersist === 'function') {
      SBS.api.flushPendingPersist();
    }
    const opts = (options && typeof options === 'object') ? options : {};
    const silent = Boolean(opts.silent);
    const skipDownloadFallback = Boolean(opts.skipDownloadFallback);
    isSavingSnapshot = true;
    try {
      const p = SBS.persistence;
      if (p.serverSavesAvailable === null) {
        await detectServerSavesEndpoint();
      }

      if (!silent && !p.serverSavesAvailable && SBS.config.supportsDirectoryPicker) {
        if (!p.savesDirHandle || !p.savesDirPermissionGranted) {
          await linkSavesDirectory(false, { skipAutoLoad: true });
        }
      }

      if (typeof SBS.api.normalizeAllNoteSlugs === 'function') {
        SBS.api.normalizeAllNoteSlugs();
      }
      const payload = buildSaveSnapshotPayload();
      const filename = buildUniqueSaveFilename(new Date(payload.savedAt));
      const jsonText = JSON.stringify(payload, null, 2);

      if (p.serverSavesAvailable) {
        SBS.api.updateAutoSaveUI('saving');
        try {
          const res = await fetch('/api/saves', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ filename, payload })
          });
          if (!res.ok) throw new Error('HTTP ' + res.status);
          p.hasUnsavedFileChanges = false;
          p.lastJsonSaveTime = new Date(payload.savedAt);
          p.lastJsonSaveName = filename;
          const metaEntry = parseSaveRecordMeta(filename, jsonText, new Blob([jsonText]).size, payload.savedAt);
          if (metaEntry) {
            cachedSaveRecords = sortSaveRecordsNewestFirst(
              cachedSaveRecords.filter(r => r && r.filename !== filename).concat([metaEntry])
            );
          }
          SBS.api.updateAutoSaveUI('saved');
          if (isHistoryModalOpen()) refreshSavesHistoryList();
          if (!silent) showToast('"' + filename + '" kayıtlar/ klasörüne kaydedildi!');
          return true;
        } catch (err) {
          SBS.api.updateAutoSaveUI('error');
          if (!silent) showToast('Sunucuya kaydedilemedi: ' + (err && err.message ? err.message : err));
          return false;
        }
      }

      if (p.savesDirHandle && p.savesDirPermissionGranted) {
        SBS.api.updateAutoSaveUI('saving');
        try {
          const fileHandle = await p.savesDirHandle.getFileHandle(filename, { create: true });
          const writable = await fileHandle.createWritable();
          await writable.write(jsonText);
          await writable.close();
          p.hasUnsavedFileChanges = false;
          p.lastJsonSaveTime = new Date(payload.savedAt);
          p.lastJsonSaveName = filename;
          const metaEntry = parseSaveRecordMeta(filename, jsonText, new Blob([jsonText]).size, payload.savedAt);
          if (metaEntry) {
            cachedSaveRecords = sortSaveRecordsNewestFirst(
              cachedSaveRecords.filter(r => r && r.filename !== filename).concat([metaEntry])
            );
          }
          SBS.api.updateAutoSaveUI('saved');
          if (isHistoryModalOpen()) refreshSavesHistoryList();
          if (!silent) showToast('"' + filename + '" kayıtlar/ klasörüne kaydedildi!');
          return true;
        } catch (err) {
          if (err && (err.name === 'NotAllowedError' || err.name === 'SecurityError')) {
            p.savesDirPermissionGranted = false;
            SBS.api.updateAutoSaveUI('idle');
          } else {
            SBS.api.updateAutoSaveUI('error');
          }
          if (!silent) showToast('Klasöre yazılamadı: ' + (err && err.message ? err.message : err));
          return false;
        }
      }

      const idbRecord = parseSaveRecordMeta(filename, jsonText, new Blob([jsonText]).size, payload.savedAt);
      if (idbRecord && typeof SBS.api.saveSnapshotToIdb === 'function') {
        await SBS.api.saveSnapshotToIdb(idbRecord);
        cachedSaveRecords = sortSaveRecordsNewestFirst(
          cachedSaveRecords.filter(r => r && r.filename !== filename).concat([idbRecord])
        );
      }

      if (!skipDownloadFallback) {
        const blob = new Blob([jsonText], { type: 'application/json;charset=utf-8' });
        const blobUrl = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = blobUrl;
        a.download = filename;
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(blobUrl), 1000);
      }
      p.hasUnsavedFileChanges = false;
      p.lastJsonSaveTime = new Date(payload.savedAt);
      p.lastJsonSaveName = filename;
      SBS.api.updateAutoSaveUI('saved');
      if (isHistoryModalOpen()) refreshSavesHistoryList();
      if (!silent) showToast('Geçmişe kaydedildi ve hafif JSON (' + filename + ') indirildi!');
      return true;
    } finally {
      isSavingSnapshot = false;
    }
  }

  /**
   * Geçmiş Kayıtlar modal penceresinin açık olup olmadığını döndürür.
   * @returns {boolean} Modal açıksa true
   */
  function isHistoryModalOpen() {
    const modal = document.getElementById('savesHistoryModal');
    return Boolean(modal && modal.style.display === 'flex');
  }

  /**
   * "Geçmiş Kayıtlar" modal penceresini açar ve kayıt listesini yükler.
   */
  function openSavesHistoryModal() {
    const modal = document.getElementById('savesHistoryModal');
    if (!modal) return;
    modal.style.display = 'flex';
    refreshSavesHistoryList();
  }

  /**
   * Geçmiş Kayıtlar modal penceresini kapatır.
   */
  function closeSavesHistoryModal() {
    const modal = document.getElementById('savesHistoryModal');
    if (modal) modal.style.display = 'none';
  }

  /**
   * Aktif kaynak veya IndexedDB içindeki tüm geçmiş kayıtları en yeniden en eskiye listeleyip modal içine çizer.
   */
  async function refreshSavesHistoryList() {
    const statusEl = document.getElementById('savesHistorySourceInfo');
    const listEl = document.getElementById('savesHistoryList');
    if (!listEl) return;

    const p = SBS.persistence;
    if (p.serverSavesAvailable === null) {
      await detectServerSavesEndpoint();
    }

    if (statusEl) {
      if (p.serverSavesAvailable) {
        statusEl.innerHTML = '<strong>Kaynak:</strong> Yerel sunucu (<code>kayıtlar/</code> • otomatik okuma/yazma aktif)';
      } else if (p.savesDirHandle && p.savesDirPermissionGranted) {
        statusEl.innerHTML = `<strong>Bağlı Klasör:</strong> <code>${escapeHtml(p.savesDirHandle.name)}/</code> (en güncel kayıt üstte listelenir)`;
      } else if (p.savesDirHandle && !p.savesDirPermissionGranted) {
        statusEl.innerHTML = `<strong>İzin Bekleniyor:</strong> <code>${escapeHtml(p.savesDirHandle.name)}/</code> klasörünü okumak için <button type="button" class="btn-sm btn-edit" style="margin-left:6px;" onclick="linkSavesDirectory(false)">İzni Yenile</button>`;
      } else if (SBS.config.supportsDirectoryPicker) {
        statusEl.innerHTML = `<strong>Klasör Bağlı Değil:</strong> <code>kayıtlar/</code> klasörünü bağlamak için <button type="button" class="btn-sm btn-edit" style="margin-left:6px;" onclick="linkSavesDirectory(true)">kayıtlar/ Klasörünü Seç</button>`;
      } else {
        statusEl.innerHTML = `<strong>Tarayıcı İçi Geçmiş (IndexedDB):</strong> Doğrudan klasör yazımı için <code>python3 baslat.py</code> kullanabilir veya <button type="button" class="btn-sm btn-edit" style="margin-left:6px;" onclick="linkSavesDirectory(false)">kayıtlar/ Klasöründen Yükle</button> ile eski kayıtları içeri aktarabilirsiniz.`;
      }
    }

    listEl.innerHTML = '<div style="font-size:13px; color:var(--studio-muted); padding:14px 4px;">Kayıtlar taranıyor...</div>';
    const saves = await listSaves();

    if (!saves.length) {
      listEl.innerHTML = '<div class="hint-box" style="margin-top:8px; margin-bottom:0;">Henüz listelenecek kayıt bulunamadı. İlk kaydı oluşturmak için <strong>Editörü Kaydet</strong> düğmesini kullanabilirsiniz.</div>';
      return;
    }

    listEl.innerHTML = saves.map((item, idx) => {
      const hasTime = Number(item.savedAt) > 0;
      const dObj = hasTime ? new Date(item.savedAt) : null;
      const dateText = dObj ? formatTurkishDate(getIsoDateString(dObj)) : '-';
      const timeText = dObj ? format24HourTime(dObj, true) : '--:--:--';
      const safeName = escapeHtml(item.filename);

      return `
        <div class="history-item ${idx === 0 ? 'is-latest' : ''}">
          <div class="history-item-info">
            <div class="history-item-name">
              <span>${safeName}</span>
              ${idx === 0 ? '<span class="history-badge latest">En Yeni</span>' : ''}
            </div>
            <div class="history-item-meta">
              <span class="history-badge">${escapeHtml(dateText)}</span>
              <span class="history-badge time">${escapeHtml(timeText)}</span>
              <span class="history-badge rev">Rev #${Number(item.revision) || 0} • ${escapeHtml(item.version || '-')}</span>
              <span class="history-badge">${Number(item.dossiersCount) || 0} Dosya • ${Number(item.timelineCount) || 0} Günlük</span>
              <span class="history-badge">${escapeHtml(formatSaveSizeKb(item.sizeBytes))}</span>
            </div>
          </div>
          <div class="history-item-actions">
            <button type="button" class="btn-sm btn-edit" data-save-filename="${safeName}" onclick="loadSaveFromHistory(this.getAttribute('data-save-filename'))">Bu Kaydı Yükle</button>
            <button type="button" class="btn-sm btn-danger" data-save-filename="${safeName}" onclick="deleteSaveFromHistory(this.getAttribute('data-save-filename'))">Sil</button>
          </div>
        </div>
      `;
    }).join('');
  }

  /**
   * Geçmiş Kayıtlar penceresinden seçilen kaydı yükler, önizlemeyi günceller ve modalı kapatır.
   * @param {string} filename - Yüklenecek `.json` kayıt dosyası adı
   */
  async function loadSaveFromHistory(filename) {
    try {
      const rawState = await readSaveStateByFilename(filename);
      if (!rawState) {
        showToast('Seçilen kayıt okunamadı.');
        return;
      }
      const meta = cachedSaveRecords.find(r => r.filename === filename);
      SBS.persistence.lastJsonSaveTime = (meta && meta.savedAt) ? new Date(meta.savedAt) : new Date();
      SBS.persistence.lastJsonSaveName = filename;
      applyLoadedStateObject(rawState, '"' + filename + '" kaydı yüklendi!');
      closeSavesHistoryModal();
    } catch (err) {
      showToast('Kayıt yüklenemedi: ' + (err && err.message ? err.message : err));
    }
  }

  /**
   * Kullanıcı onayı aldıktan sonra istenmeyen bir eski kaydı aktif kaynaktan siler.
   *
   * [TESPİT EDİLEN SÜRÜM: V1.0.2] -> [DÜZELTİLEN SÜRÜM: V1.0.3]
   * (a) Hata ve Gerçek Hayat Etkisi: Üst çubukta "Son kayıt" olarak gösterilen kayıt silindiğinde `lastJsonSaveName` ve `lastJsonSaveTime` temizlenmediği için silinen dosyanın adı ve saati görünmeye devam ediyordu.
   * (b) Uygulanan Çözüm: Silinen dosya önbellekten çıkarıldı ve son kayıtla eşleşiyorsa üst çubuk kayıt rozeti güncellenip sıfırlandı.
   *
   * [TESPİT EDİLEN SÜRÜM: V1.0.3] -> [DÜZELTİLEN SÜRÜM: V1.0.4]
   * (a) Hata ve Gerçek Hayat Etkisi: Silme isteğinde `filename` ön-doğrulamadan geçirilmeden sunucu/dizin tutamacı API'lerine iletiliyordu.
   * (b) Uygulanan Çözüm: `isValidSaveFilename` beyaz listesiyle geçersiz/yol geçişli silme çağrıları işlem öncesi reddedildi.
   * @param {string} filename - Silinecek `.json` kayıt dosyası adı
   */
  function deleteSaveFromHistory(filename) {
    if (!isValidSaveFilename(filename)) {
      showToast('Geçersiz kayıt dosya adı.');
      return;
    }
    const cleanName = filename.trim();
    showConfirmModal('"' + cleanName + '" kaydını kalıcı olarak silmek istiyor musunuz?', async function () {
      try {
        if (SBS.persistence.serverSavesAvailable) {
          const res = await fetch('/api/saves/' + encodeURIComponent(cleanName), { method: 'DELETE' });
          if (!res.ok) throw new Error('HTTP ' + res.status);
        } else if (SBS.persistence.savesDirHandle && SBS.persistence.savesDirPermissionGranted) {
          await SBS.persistence.savesDirHandle.removeEntry(cleanName);
        } else if (typeof SBS.api.deleteSnapshotFromIdb === 'function') {
          await SBS.api.deleteSnapshotFromIdb(cleanName);
        }
        cachedSaveRecords = cachedSaveRecords.filter(r => r && r.filename !== cleanName);
        if (SBS.persistence.lastJsonSaveName === cleanName) {
          SBS.persistence.lastJsonSaveTime = null;
          SBS.persistence.lastJsonSaveName = '';
          SBS.api.updateAutoSaveUI('idle');
        }
        showToast('"' + cleanName + '" silindi.');
        await refreshSavesHistoryList();
      } catch (err) {
        showToast('Kayıt silinemedi: ' + (err && err.message ? err.message : err));
      }
    });
  }

  SBS.exportGlobals({
    buildSaveSnapshotPayload,
    applyLoadedStateObject,
    initSavesSystem,
    linkSavesDirectory,
    unlinkSavesDirectory,
    saveEditorSnapshot,
    loadLatestSaveFromActiveSource,
    openSavesHistoryModal,
    closeSavesHistoryModal,
    refreshSavesHistoryList,
    loadSaveFromHistory,
    deleteSaveFromHistory
  });
});
