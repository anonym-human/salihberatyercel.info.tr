/**
 * @fileoverview `localStorage` anlık kaydı ile `kayıtlar/` klasörü / `/api/saves`
 * bağlantı durumu arayüzünü (`updateAutoSaveUI`) ve başlatmasını yönetir.
 */
window.SalihBeratStudio.registerModule('storage/autosave', function (SBS) {
  'use strict';

  const { formatTimeShort } = SBS.utils;

  /**
   * Üst çubuktaki otomatik kayıt durum rozetini (`#autosavePill`) ve
   * `kayıtlar/` klasörü bağlantı düğmesini (`#linkSavesDirBtn`) mevcut kanala ve
   * izin durumuna göre görsel olarak günceller.
   * @param {string} mode - Durum modu ('idle' | 'saving' | 'saved' | 'error' | 'linked')
   */
  function updateAutoSaveUI(mode) {
    const pill = document.getElementById('autosavePill');
    const dirBtn = document.getElementById('linkSavesDirBtn');
    const p = SBS.persistence;

    /* [TESPİT EDİLEN SÜRÜM: V1.0.2] -> [DÜZELTİLEN SÜRÜM: V1.0.3]
     * (a) Hata ve Gerçek Hayat Etkisi: Kirli durumdan (`status-dirty`) temiz/hazır/bağlı duruma geçildiğinde `#autosavePill` düğmesinin `title` ipucu metni temizlenmediği için kullanıcı üzerine geldiğinde hâlâ "kaydedilmemiş değişiklik var" uyarısı görüyordu.
     * (b) Uygulanan Çözüm: Durum rozetinin her dalında (`saving`, `error`, `saved`, `linked`, `idle`) `pill.title` metni güncel duruma uygun olarak sıfırlandı. */
    /* [TESPİT EDİLEN SÜRÜM: V1.0.4] -> [DÜZELTİLEN SÜRÜM: V2.0.0]
     * (a) Hata ve Gerçek Hayat Etkisi: Üst çubuktaki durum göstergesi ve klasör düğmesi dekoratif emojiler (`⚪`, `🔵`, `🔴`, `🟡`, `🟢`, `📂`) bastığından yeni sivil-editoryal stüdyo arayüzüyle görsel ikilik oluşturuyordu.
     * (b) Uygulanan Çözüm: Emojiler temizlenerek yalın durum metinleri ve CSS geometrik durum noktalarıyla (`.autosave-pill::before`) tutarlılık sağlandı. */
    if (pill) {
      pill.className = 'autosave-pill';
      if (mode === 'saving') {
        pill.classList.add('status-saving');
        pill.textContent = 'Kaydediliyor...';
        pill.title = 'Kayıt işlemi yürütülüyor...';
      } else if (mode === 'error') {
        pill.classList.add('status-error');
        pill.textContent = 'Yazma Hatası';
        pill.title = 'Son kayıt girişimi başarısız oldu; tekrar denemek için tıklayın.';
      } else if (p.hasUnsavedFileChanges) {
        pill.classList.add('status-dirty');
        pill.textContent = (!p.serverSavesAvailable && !SBS.config.supportsDirectoryPicker)
          ? 'Kayıt: Ctrl+S'
          : 'Kaydedilmemiş';
        pill.title = 'Değişiklikler tarayıcı belleğinde saklıdır; kayıtlar/ klasörüne yazmak için Editörü Kaydet (Ctrl+S) kullanın.';
      } else if (p.lastJsonSaveTime) {
        pill.classList.add('status-saved');
        pill.textContent = 'Kayıtlı ' + formatTimeShort(p.lastJsonSaveTime);
        pill.title = p.lastJsonSaveName ? ('Son kayıt: ' + p.lastJsonSaveName) : 'Kayıt güncel';
      } else if (p.serverSavesAvailable || (p.savesDirHandle && p.savesDirPermissionGranted)) {
        pill.classList.add('status-saved');
        pill.textContent = 'Klasör Bağlı';
        pill.title = 'kayıtlar/ klasörü bağlı; hızlı anlık kayıt için tıklayın.';
      } else {
        pill.textContent = 'Hazır';
        pill.title = 'Otomatik kayıt durumu';
      }
    }

    if (!dirBtn) return;
    dirBtn.className = 'action-btn';

    if (p.serverSavesAvailable) {
      dirBtn.style.display = 'inline-flex';
      dirBtn.classList.add('linked');
      dirBtn.textContent = 'kayıtlar/ (Sunucu)';
      dirBtn.title = 'Yerel sunucu üzerinden kayıtlar/ klasörü aktif. En son kaydı yeniden yüklemek için tıklayın.';
    } else if (SBS.config.supportsDirectoryPicker) {
      dirBtn.style.display = 'inline-flex';
      if (p.savesDirHandle && p.savesDirPermissionGranted) {
        dirBtn.classList.add('linked');
        dirBtn.textContent = p.savesDirHandle.name + '/';
        dirBtn.title = 'Bağlı kayıtlar klasörü ("' + p.savesDirHandle.name + '"). En son kaydı kontrol etmek için tıklayın.';
      } else {
        dirBtn.classList.add('amber');
        dirBtn.textContent = 'kayıtlar/ Bağla';
        dirBtn.title = p.savesDirHandle
          ? ('Önceki "' + p.savesDirHandle.name + '" klasörü için tek tıkla izni yenileyip en son kaydı yükleyin.')
          : 'kayıtlar/ klasörünü bir kez seçin; sonraki kayıtlar buraya yazılsın ve açılışta son kayıt yüklensin.';
      }
    } else {
      dirBtn.style.display = 'inline-flex';
      dirBtn.classList.add('amber');
      dirBtn.textContent = 'kayıtlar/ Yükle';
      dirBtn.title = 'kayıtlar/ klasöründeki .json kayıtlarını içeri aktarır (doğrudan klasöre yazmak için python3 baslat.py ile açabilirsiniz).';
    }
  }

  /**
   * Başlatma sırasında `kayıtlar/` kayıt yöneticisini başlatır.
   */
  async function initAutoSaveSystem() {
    if (typeof SBS.api.initSavesSystem === 'function') {
      await SBS.api.initSavesSystem();
      return;
    }
    updateAutoSaveUI('idle');
  }

  /**
   * Üst çubuktaki durum rozetine tıklandığında çalışır.
   * Klasör veya sunucu bağlıysa yeni anlık JSON kaydı alır; değilse klasör bağlama penceresini açar.
   */
  function handleAutoSavePillClick() {
    const p = SBS.persistence;
    if (p.serverSavesAvailable || (p.savesDirHandle && p.savesDirPermissionGranted)) {
      if (typeof SBS.api.saveEditorSnapshot === 'function') {
        SBS.api.saveEditorSnapshot();
      }
      return;
    }
    if (SBS.config.supportsDirectoryPicker && typeof SBS.api.linkSavesDirectory === 'function') {
      SBS.api.linkSavesDirectory(false);
    } else if (typeof SBS.api.saveEditorSnapshot === 'function') {
      SBS.api.saveEditorSnapshot();
    }
  }

  let localPersistTimer = null;
  let hasPendingLocalPersist = false;
  const LOCAL_PERSIST_DEBOUNCE_MS = 400;

  /**
   * Gizli alanları (`deployConfig.token`) ve yasak prototip anahtarlarını
   * tüm çok MB'lık medya veri ağacını derin klonlamadan güvenli biçimde
   * JSON metnine serileştirir.
   *
   * [TESPİT EDİLEN SÜRÜM: V9.22.0] -> [DÜZELTİLEN SÜRÜM: V9.22.1]
   * [HATA NEDENİ] Görselli dosyalarda metin yazılırken `persistLocalOnly()` her tuş vuruşunda
   * `cloneStateWithoutSecrets(SBS.state)` (`sanitizeJsonTree` derin klonu) + `JSON.stringify` +
   * senkron `localStorage.setItem` çalıştırarak ana iş parçacığını belirgin biçimde bloke ediyordu.
   * [ÇÖZÜM VE ÖNLEM] Kök düzeyde `deployConfig.token = ''` ve `replacer` tabanlı sıfır-klon
   * serileştirme ile `schedulePersistLocalOnly()` / `flushPendingPersist()` debounce mekanizması eklendi.
   * @returns {string} Güvenli serileştirilmiş JSON
   */
  function stringifyStateWithoutSecrets(stateObj) {
    const src = (stateObj && typeof stateObj === 'object') ? stateObj : (SBS.state || {});
    const rawDeploy = (src.deployConfig && typeof src.deployConfig === 'object' && !Array.isArray(src.deployConfig))
      ? src.deployConfig
      : {};
    const defaultDeployUrl = (SBS.assets && SBS.assets.DEFAULT_STATE && SBS.assets.DEFAULT_STATE.deployConfig)
      ? SBS.assets.DEFAULT_STATE.deployConfig.url
      : '';
    const shallowSafe = Object.assign({}, src, {
      deployConfig: {
        url: typeof rawDeploy.url === 'string' ? rawDeploy.url : defaultDeployUrl,
        token: ''
      }
    });
    return JSON.stringify(shallowSafe, function (key, value) {
      if (key === '__proto__' || key === 'constructor' || key === 'prototype') {
        return undefined;
      }
      return value;
    });
  }

  /**
   * Mevcut editör durumunu yalnızca tarayıcının `localStorage` alanına yazar.
   *
   * [TESPİT EDİLEN SÜRÜM: V1.0.3] -> [DÜZELTİLEN SÜRÜM: V1.0.4]
   * (a) Hata ve Gerçek Hayat Etkisi: `JSON.stringify(SBS.state)` çağrısı olası gizli yayın anahtarlarını `localStorage` içine düz metin olarak yazabiliyordu.
   * (b) Uygulanan Çözüm: Kalıcı depolamaya yazmadan önce `SBS.api.cloneStateWithoutSecrets(SBS.state)` ile gizli alanlar sıfırlandı.
   */
  function persistLocalOnly() {
    if (localPersistTimer !== null) {
      clearTimeout(localPersistTimer);
      localPersistTimer = null;
    }
    hasPendingLocalPersist = false;
    try {
      const jsonText = stringifyStateWithoutSecrets(SBS.state);
      localStorage.setItem(SBS.config.STORAGE_KEY, jsonText);
    } catch (e) {}
  }

  /**
   * Büyük base64 görsel içeren dosyalarda yazma sırasında ana iş parçacığını
   * bloke etmemek için `localStorage` yazımını kısa süre birleştirir (debounce).
   */
  function schedulePersistLocalOnly() {
    hasPendingLocalPersist = true;
    if (typeof setTimeout !== 'function') {
      persistLocalOnly();
      return;
    }
    if (localPersistTimer !== null) {
      clearTimeout(localPersistTimer);
    }
    localPersistTimer = setTimeout(() => {
      localPersistTimer = null;
      if (hasPendingLocalPersist) {
        persistLocalOnly();
      }
    }, LOCAL_PERSIST_DEBOUNCE_MS);
  }

  /**
   * Ertelenmiş `localStorage` yazımı bekliyorsa (`blur`, sekme değişimi, `Ctrl+S`,
   * dışa aktarma, yayın, `pagehide`/`beforeunload`) derhal diske/belleğe yazar.
   */
  function flushPendingPersist() {
    if (localPersistTimer !== null) {
      clearTimeout(localPersistTimer);
      localPersistTimer = null;
    }
    if (hasPendingLocalPersist) {
      persistLocalOnly();
    }
  }

  /**
   * Herhangi bir değişiklik yapıldığında çağrılan ana kayıt fonksiyonudur.
   * Meta veriyi günceller, `localStorage` alanına yazar ve üst çubuktaki kayıt rozetini günceller.
   * @param {boolean} [isContentEdit=true] - İçerik değişikliği mi yoksa sadece gezinme değişikliği mi
   * @param {Object} [options] - `{ deferLocalWrite?: boolean }`
   */
  function persistState(isContentEdit = true, options) {
    const deferLocalWrite = Boolean(options && options.deferLocalWrite);
    SBS.api.updateEditorMeta(isContentEdit);
    if (deferLocalWrite) {
      schedulePersistLocalOnly();
    } else {
      persistLocalOnly();
    }
    if (isContentEdit) {
      SBS.persistence.hasUnsavedFileChanges = true;
    }
    updateAutoSaveUI('idle');
  }

  SBS.exportGlobals({
    updateAutoSaveUI,
    initAutoSaveSystem,
    handleAutoSavePillClick,
    persistLocalOnly,
    schedulePersistLocalOnly,
    flushPendingPersist,
    persistState
  });
});
