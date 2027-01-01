/**
 * @fileoverview Sunucuya veya tarayıcı üzerinden çok sayfalı statik HTML5 site
 * paketini (`.zip`: tüm `.html` sayfaları, `assets/*`, `sitemap.xml`, `robots.txt`)
 * indirme (`downloadBuiltSiteZip`), JSON yedekleme/geri yükleme ve varsayılan
 * Salih Berat YERCEL verilerine sıfırlama işlemlerini yönetir.
 */
window.SalihBeratStudio.registerModule('storage/portable', function (SBS) {
  'use strict';

  const { showToast, showConfirmModal } = SBS.utils;

  /* [TESPİT EDİLEN SÜRÜM: V1.0.4] -> [DÜZELTİLEN SÜRÜM: V2.0.0]
   * (a) Hata ve Gerçek Hayat Etkisi: Tek dosya `index.html` indirmesi 3 bağımsız HTML sayfasını (`index.html`, `notlar.html`) birlikte dışa aktaramıyordu; Türkçe çok-baytlı UTF-8 içeriklerde `string.length` kullanımı ZIP arşivini bozabilirdi.
   * (b) Uygulanan Çözüm: Sıfır harici bağımlılıklı, `TextEncoder` UTF-8 bayt uzunluklu, IEEE 802.3 CRC-32 tablosuna ve `0x0800` UTF-8 bayrak bitine sahip standart PKZIP STORE kodlayıcısı (`buildZipBytes`), `downloadBuiltSiteBundle()` ve `downloadBuiltPage(pageId)` eklendi. */
  /* [TESPİT EDİLEN SÜRÜM: V2.0.0] -> [DÜZELTİLEN SÜRÜM: V3.0.0]
   * (a) Hata ve Gerçek Hayat Etkisi: Harici ek ikili dosya veya medya klasörü bulunmamasına rağmen `.zip` içinde 3 ayrı `.html` üretilmesi, kullanıcının siteyi sunucuya yüklerken arşiv açma ve 3 ayrı dosyayı eşzamanlama sürtünmesi yaşamasına yol açıyordu.
   * (b) Uygulanan Çözüm: Artık işlevsiz kalan PKZIP/CRC-32 kodlayıcısı (`CRC32_TABLE`, `computeCrc32`, `toDosDateTime`, `buildZipBytes`) ile 3-HTML paketleme/tekil sayfa indiricileri (`downloadBuiltSiteBundle`, `downloadBuiltPage`) tamamen kaldırıldı; 3 ayrık görünümü (`Dosya Masası`, `Kamusal Dosyalar`, `Hakkımda`) kendi içinde taşıyan tek `index.html` dosyası doğrudan `downloadBuiltIndex()` ile indirilir. */
  /* [TESPİT EDİLEN SÜRÜM: V3.1.0] -> [DÜZELTİLEN SÜRÜM: V4.0.0]
   * (a) Hata ve Gerçek Hayat Etkisi: Tekil `index.html` indirme akışı arama motorlarının sayfaları ayrı URL'ler olarak indekslemesini, `sitemap.xml` / `robots.txt` ve paylaşılan varlık paketlemesini engelliyordu.
   * (b) Uygulanan Çözüm: Eski tekil `downloadBuiltIndex` tamamen kaldırıldı; `buildStaticSiteBundle()` ve `SBS.zip.createZipBlob()` modüllerini birleştiren çok sayfalı `.zip` indiricisi (`downloadBuiltSiteZip`) eklendi. */

  /**
   * Belirtilen `Blob` içeriğini tarayıcı indirme akışıyla başlatır ve URL'yi 1 saniye sonra temizler.
   * @param {Blob} blob - İndirilecek ikili içerik
   * @param {string} filename - İndirme dosya adı
   */
  function triggerBlobDownload(blob, filename) {
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  /**
   * Tüm sayfaları (`index.html`, `notlar.html`, `<not-slug>.html`, `404.html`),
   * paylaşılan yerel varlıkları (`assets/*`), `sitemap.xml` ve `robots.txt` dosyalarını
   * tek `.zip` arşivi olarak derler ve tarayıcı üzerinden indirir.
   *
   * [TESPİT EDİLEN SÜRÜM: V1.0.2] -> [DÜZELTİLEN SÜRÜM: V1.0.3]
   * (a) Hata ve Gerçek Hayat Etkisi: `URL.revokeObjectURL(url)` çağrısının `a.click()` hemen ardından eşzamanlı çalıştırılması bazı tarayıcı ve webview ortamlarında indirme başlamadan blob URL'sini geçersiz kılarak indirmeyi bozabiliyordu; ayrıca `resetStateToDefault` sekme düğmelerindeki `aria-selected` özniteliğini güncellemiyordu.
   * (b) Uygulanan Çözüm: İndirme öncesi varsa bekleyen sluglar normalize edilip `URL.revokeObjectURL` 1000ms sonraya ertelendi ve sıfırlamada `aria-selected` senkronize edildi.
   * @returns {Object} Derlenen site paket nesnesi
   */
  function downloadBuiltSiteZip() {
    if (typeof SBS.api.flushPendingPersist === 'function') {
      SBS.api.flushPendingPersist();
    }
    if (typeof SBS.api.ensureValidNoteSummariesForOutput === 'function' && !SBS.api.ensureValidNoteSummariesForOutput()) {
      return null;
    }
    if (typeof SBS.api.normalizeAllNoteSlugs === 'function') {
      SBS.api.normalizeAllNoteSlugs();
    }
    const bundle = SBS.api.buildStaticSiteBundle();
    const zipBlob = SBS.zip.createZipBlob(bundle.files);
    const domainSlug = SBS.generator.normalizeTurkishSlug(bundle.routeTable.cleanDomain, 'salihberatyercel');
    const zipFilename = domainSlug + '-site.zip';
    triggerBlobDownload(zipBlob, zipFilename);
    showToast(`Çok sayfalı site paketi indirildi (${zipFilename} • ${bundle.manifest.length} HTML + sitemap.xml + robots.txt).`);
    return bundle;
  }

  /**
   * Tüm editör verilerini (state) yedekleme amacıyla JSON dosyası olarak indirir.
   * [ŞASİ ÖNLEMİ - V1.0.0]: Büyük verilerde URI uzunluk sınırını aşmamak için
   * `data:` URI yerine `Blob` + `URL.createObjectURL` kullanılır.
   *
   * [TESPİT EDİLEN SÜRÜM: V1.0.3] -> [DÜZELTİLEN SÜRÜM: V1.0.4]
   * (a) Hata ve Gerçek Hayat Etkisi: `exportJsonBackup` tüm `SBS.state` nesnesini doğrudan dışa aktarırken olası yayın anahtarlarını yedek dosyasına yazabilir; `importJsonBackup` ise devasa/zararlı dosya boyutlarına karşı sınır uygulamıyordu.
   * (b) Uygulanan Çözüm: Dışa aktarım `cloneStateWithoutSecrets` ile temizlendi ve içe aktarımda 50 MB dosya boyutu sınırı eklendi.
   */
  function exportJsonBackup() {
    if (typeof SBS.api.flushPendingPersist === 'function') {
      SBS.api.flushPendingPersist();
    }
    if (typeof SBS.api.normalizeAllNoteSlugs === 'function') {
      SBS.api.normalizeAllNoteSlugs();
    }
    const safeState = (typeof SBS.api.cloneStateWithoutSecrets === 'function')
      ? SBS.api.cloneStateWithoutSecrets(SBS.state)
      : SBS.state;
    const jsonText = JSON.stringify(safeState, null, 2);
    const blob = new Blob([jsonText], { type: 'application/json;charset=utf-8' });
    triggerBlobDownload(blob, 'salih_berat_yercel_yedek.json');
    showToast('JSON yedeği indirildi.');
  }

  const MAX_IMPORT_BYTES = 50 * 1024 * 1024;

  /**
   * Kullanıcının seçtiği JSON yedek veya `kayıtlar/*.json` anlık görüntü dosyasını okuyup
   * sarmallı formatı açar, varsayılan şemayla birleştirir ve editöre yükler.
   *
   * [TESPİT EDİLEN SÜRÜM: V1.0.3] -> [DÜZELTİLEN SÜRÜM: V1.0.4]
   * (a) Hata ve Gerçek Hayat Etkisi: İçe aktarılan JSON dosyalarında boyut sınırı bulunmadığından aşırı büyük dosyalar tarayıcı sekmesini kilitleyebiliyordu.
   * (b) Uygulanan Çözüm: `MAX_IMPORT_BYTES` (50 MB) güvenlik sınırı eklendi.
   * @param {Event} e - Dosya input değişim olayı
   */
  function importJsonBackup(e) {
    const inputEl = e && e.target;
    const file = inputEl && inputEl.files && inputEl.files[0];
    if (!file) return;
    if (typeof file.size === 'number' && file.size > MAX_IMPORT_BYTES) {
      if (inputEl) inputEl.value = '';
      showToast('Hata: Seçilen JSON dosyası 50 MB güvenlik sınırını aşıyor.');
      return;
    }
    const reader = new FileReader();
    reader.onload = function (event) {
      try {
        const parsed = JSON.parse(event.target.result);
        const rawState = SBS.api.extractRawStateFromSaveObject(parsed);
        if (!rawState) {
          showToast('Hata: Geçerli editör verisi içermeyen JSON dosyası.');
          return;
        }
        if (typeof SBS.api.applyLoadedStateObject === 'function') {
          SBS.api.applyLoadedStateObject(rawState);
          SBS.api.persistState(true);
        } else {
          const copy = JSON.parse(JSON.stringify(rawState));
          SBS.state = SBS.api.normalizeLoadedState(
            SBS.api.deepMerge(JSON.parse(JSON.stringify(SBS.assets.DEFAULT_STATE)), copy)
          );
          SBS.api.persistState(true);
          if (typeof SBS.api.resetPreviewScroll === 'function') {
            SBS.api.resetPreviewScroll();
          }
          SBS.api.renderTabContent();
          SBS.api.updateLivePreview();
        }
        showToast('Yedek başarıyla yüklendi.');
      } catch (err) {
        showToast('Hata: Geçersiz JSON dosyası.');
      } finally {
        if (inputEl) inputEl.value = '';
      }
    };
    reader.onerror = function () {
      if (inputEl) inputEl.value = '';
      showToast('Hata: JSON dosyası okunamadı.');
    };
    reader.readAsText(file);
  }

  /**
   * Kullanıcı onayı aldıktan sonra tüm içerikleri, temayı ve tarayıcı kaydını
   * varsayılan 4 Salih Berat YERCEL dosyası ve Hakkında verilerine sıfırlar.
   *
   * [TESPİT EDİLEN SÜRÜM: V1.0.4] -> [DÜZELTİLEN SÜRÜM: V2.0.0]
   * (a) Hata ve Gerçek Hayat Etkisi: Varsayılana sıfırlama sırasında `SBS.ui.currentPreviewPage` güncellenmeden eski `'ana-sayfa'` çapası yazılırsa önizleme önceki sayfada takılı kalabiliyordu.
   * (b) Uygulanan Çözüm: Sıfırlama akışında `SBS.ui.currentPreviewPage = 'ana-sayfa'` ve `SBS.ui.currentPreviewAnchor = ''` eşzamanlı sıfırlandı.
   */
  function resetStateToDefault() {
    showConfirmModal('Tüm verileri varsayılan Salih Berat YERCEL başlangıç verilerine sıfırlamak istiyor musunuz?', function () {
      try { localStorage.removeItem(SBS.config.STORAGE_KEY); } catch (e) {}
      SBS.state = SBS.api.normalizeLoadedState(JSON.parse(JSON.stringify(SBS.assets.DEFAULT_STATE)));
      SBS.ui.activeTab = 'tab-profile';
      SBS.ui.currentPreviewPage = 'ana-sayfa';
      SBS.ui.currentPreviewAnchor = '';
      SBS.ui.expandedNoteId = null;
      if (typeof SBS.api.applyViewportUI === 'function') SBS.api.applyViewportUI('desktop');
      /* [TESPİT EDİLEN SÜRÜM: V1.0.2] -> [DÜZELTİLEN SÜRÜM: V1.0.3]
       * (a) Hata ve Gerçek Hayat Etkisi: Varsayılana sıfırlama sırasında sekme düğmelerindeki `aria-selected` özniteliği güncellenmiyordu.
       * (b) Uygulanan Çözüm: Tüm sekmelerde `aria-selected` sıfırlanıp varsayılan sekmede `true` yapıldı. */
      document.querySelectorAll('.tab-btn').forEach(b => {
        b.classList.remove('active');
        b.setAttribute('aria-selected', 'false');
      });
      const defaultTabBtn = document.getElementById('btn-tab-profile');
      if (defaultTabBtn) {
        defaultTabBtn.classList.add('active');
        defaultTabBtn.setAttribute('aria-selected', 'true');
      }
      SBS.api.persistState(true);
      if (typeof SBS.api.resetPreviewScroll === 'function') {
        SBS.api.resetPreviewScroll();
      }
      SBS.api.renderTabContent();
      SBS.api.updateLivePreview();
      showToast('Varsayılan Salih Berat YERCEL verilerine dönüldü.');
    });
  }

  SBS.exportGlobals({
    downloadBuiltSiteZip,
    exportJsonBackup,
    importJsonBackup,
    resetStateToDefault
  });
});
