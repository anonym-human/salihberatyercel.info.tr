/**
 * @fileoverview File System Access API ile bağlanan yerel `kayıtlar/` klasörü tutamacını
 * (`FileSystemDirectoryHandle`) ve `showDirectoryPicker` desteklemeyen tarayıcılar için
 * yerleşik geçmiş kayıtlarını (`snapshots`) IndexedDB üzerinde kalıcı olarak yönetir.
 */
window.SalihBeratStudio.registerModule('storage/indexeddb', function (SBS) {
  'use strict';

  const IDB_VERSION = 1;

  /**
   * Yerel klasör tutamaçları ve yerleşik geçmiş anlık görüntüleri için
   * IndexedDB veritabanını açar.
   *
   * [TESPİT EDİLEN SÜRÜM: V1.0.2] -> [DÜZELTİLEN SÜRÜM: V1.0.3]
   * (a) Hata ve Gerçek Hayat Etkisi: Açılan `IDBDatabase` bağlantıları işlem sonunda kapatılmadığı için tarayıcıda açık bağlantı sızıntısı birikiyor; ayrıca `tx.onabort` ve `req.onblocked` olayları dinlenmediğinden işlem iptalinde `Promise` sonsuza dek asılı kalabiliyordu.
   * (b) Uygulanan Çözüm: `req.onblocked` ve `tx.onabort` reddetme işleyicileri eklendi ve işlem sonlandığında `db.close()` ile bağlantı kapatma garantilendi.
   * @returns {Promise<IDBDatabase>} Açılan IndexedDB veritabanı bağlantısı
   */
  function openFsDb() {
    return new Promise((resolve, reject) => {
      if (!window.indexedDB) return reject(new Error('IndexedDB desteklenmiyor'));
      const req = indexedDB.open(SBS.config.FS_IDB_NAME, IDB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(SBS.config.FS_IDB_STORE)) {
          db.createObjectStore(SBS.config.FS_IDB_STORE);
        }
        const snapStore = SBS.config.IDB_SNAPSHOTS_STORE || 'snapshots';
        if (!db.objectStoreNames.contains(snapStore)) {
          db.createObjectStore(snapStore, { keyPath: 'filename' });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
      req.onblocked = () => reject(new Error('IndexedDB bağlantısı engellendi'));
    });
  }

  /**
   * Belirtilen depo ve anahtar için IndexedDB okuma/yazma/silme işlemini yürütür.
   * @param {string} storeName - ObjectStore adı
   * @param {'readonly'|'readwrite'} mode - İşlem modu
   * @param {Function} executor - Store üzerinde IDBRequest döndüren fonksiyon
   * @returns {Promise<*>} İşlem sonucu
   */
  async function runIdbOp(storeName, mode, executor) {
    const db = await openFsDb();
    return new Promise((resolve, reject) => {
      let settled = false;
      function closeDb() {
        try { db.close(); } catch (e) {}
      }
      function finishOk(val) {
        if (settled) return;
        settled = true;
        closeDb();
        resolve(val);
      }
      function finishErr(err) {
        if (settled) return;
        settled = true;
        closeDb();
        reject(err || new Error('IndexedDB işlem hatası'));
      }
      try {
        const tx = db.transaction(storeName, mode);
        const store = tx.objectStore(storeName);
        const req = executor(store);
        let reqResult;
        if (req) {
          req.onsuccess = () => { reqResult = req.result; };
          req.onerror = () => finishErr(req.error);
        }
        tx.oncomplete = () => finishOk(req ? reqResult : true);
        tx.onerror = () => finishErr(tx.error);
        tx.onabort = () => finishErr(tx.error || new Error('IndexedDB işlemi iptal edildi'));
      } catch (err) {
        finishErr(err);
      }
    });
  }

  async function putIdbValue(key, value) {
    try {
      await runIdbOp(SBS.config.FS_IDB_STORE, 'readwrite', store => store.put(value, key));
    } catch (e) {}
  }

  async function getIdbValue(key) {
    try {
      const res = await runIdbOp(SBS.config.FS_IDB_STORE, 'readonly', store => store.get(key));
      return res || null;
    } catch (e) {
      return null;
    }
  }

  async function deleteIdbValue(key) {
    try {
      await runIdbOp(SBS.config.FS_IDB_STORE, 'readwrite', store => store.delete(key));
    } catch (e) {}
  }

  /**
   * Kullanıcının seçtiği `kayıtlar/` klasörü tutamacını (`FileSystemDirectoryHandle`)
   * sonraki açılışlarda otomatik tarama için IndexedDB'ye kaydeder.
   * @param {FileSystemDirectoryHandle} dirHandle - Kaydedilecek klasör tutamacı
   */
  async function saveDirectoryHandleToIdb(dirHandle) {
    return putIdbValue(SBS.config.FS_DIR_IDB_KEY, dirHandle);
  }

  /**
   * Daha önce IndexedDB'ye kaydedilmiş `kayıtlar/` klasörü tutamacını geri okur.
   * @returns {Promise<FileSystemDirectoryHandle|null>} Kayıtlı klasör tutamacı veya null
   */
  async function loadDirectoryHandleFromIdb() {
    return getIdbValue(SBS.config.FS_DIR_IDB_KEY);
  }

  /**
   * Kayıtlı `kayıtlar/` klasörü bağlantısını IndexedDB'den temizler.
   */
  async function clearDirectoryHandleFromIdb() {
    return deleteIdbValue(SBS.config.FS_DIR_IDB_KEY);
  }

  /**
   * `son-hal/` klasörü için seçilen tutamacı IndexedDB'ye kaydeder.
   * @param {FileSystemDirectoryHandle} dirHandle - Kaydedilecek klasör tutamacı
   */
  async function saveSonHalDirectoryHandleToIdb(dirHandle) {
    return putIdbValue(SBS.config.FS_SON_HAL_DIR_IDB_KEY, dirHandle);
  }

  /**
   * Daha önce IndexedDB'ye kaydedilmiş `son-hal/` klasörü tutamacını geri okur.
   * @returns {Promise<FileSystemDirectoryHandle|null>} Kayıtlı klasör tutamacı veya null
   */
  async function loadSonHalDirectoryHandleFromIdb() {
    return getIdbValue(SBS.config.FS_SON_HAL_DIR_IDB_KEY);
  }

  /**
   * `showDirectoryPicker` veya `/api/saves` olmayan tarayıcılarda geçmiş kayıtları saklamak için
   * JSON anlık görüntüsünü IndexedDB `snapshots` deposuna kaydeder.
   * @param {Object} record - `{ filename, savedAt, revision, version, notesCount, principlesCount, sizeBytes, rawState }`
   */
  async function saveSnapshotToIdb(record) {
    try {
      const snapStore = SBS.config.IDB_SNAPSHOTS_STORE || 'snapshots';
      await runIdbOp(snapStore, 'readwrite', store => store.put(record));
    } catch (e) {}
  }

  /**
   * IndexedDB `snapshots` deposundaki tüm geçmiş kayıtları döndürür.
   * @returns {Promise<Array>} Kayıt nesneleri dizisi
   */
  async function listSnapshotsFromIdb() {
    try {
      const snapStore = SBS.config.IDB_SNAPSHOTS_STORE || 'snapshots';
      const res = await runIdbOp(snapStore, 'readonly', store => store.getAll());
      return Array.isArray(res) ? res : [];
    } catch (e) {
      return [];
    }
  }

  /**
   * IndexedDB `snapshots` deposundan dosya adına göre tek bir kaydı okur.
   * @param {string} filename - Kayıt dosyası adı
   * @returns {Promise<Object|null>} Kayıt nesnesi veya null
   */
  async function getSnapshotFromIdb(filename) {
    try {
      const snapStore = SBS.config.IDB_SNAPSHOTS_STORE || 'snapshots';
      const res = await runIdbOp(snapStore, 'readonly', store => store.get(filename));
      return res || null;
    } catch (e) {
      return null;
    }
  }

  /**
   * IndexedDB `snapshots` deposundan belirtilen kaydı siler.
   * @param {string} filename - Silinecek kayıt dosyası adı
   */
  async function deleteSnapshotFromIdb(filename) {
    try {
      const snapStore = SBS.config.IDB_SNAPSHOTS_STORE || 'snapshots';
      await runIdbOp(snapStore, 'readwrite', store => store.delete(filename));
    } catch (e) {}
  }

  SBS.exportGlobals({
    saveDirectoryHandleToIdb,
    loadDirectoryHandleFromIdb,
    clearDirectoryHandleFromIdb,
    saveSonHalDirectoryHandleToIdb,
    loadSonHalDirectoryHandleFromIdb,
    saveSnapshotToIdb,
    listSnapshotsFromIdb,
    getSnapshotFromIdb,
    deleteSnapshotFromIdb
  });
});
