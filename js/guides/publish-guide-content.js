/**
 * @fileoverview Salih Berat YERCEL (`salihberatyercel.info.tr`) Statik Site Editörü
 * için kapsamlı kullanım, kimlik/portre/not yayıncılığı, iki katmanlı sızıntısız
 * otomasyon (`otomasyon-ayarlari.json` + `otomasyon-ayarlari.yerel.json`),
 * "Hassas Bilgiler" güvenli enjeksiyonu, tek tıkla tam otomatik SSE "Yayınla"
 * (Sunucu + GitHub) ve 512 MB RAM Debian 13 (Trixie) + Nginx + `cloudflared`
 * (Cloudflare Tunnel) + Cloudflare Edge Cache + `site-github-sync@` kurulum
 * kılavuzunu üretir (`V1.2.0`).
 *
 * Bu modül yalnızca editör arayüz katmanında çalışır; derlenen `son-hal/` ve `.zip`
 * Zero-JS statik site dosyalarına kesinlikle sızmaz. Açık kaynak (GNU GPL v3.0)
 * ilkeleri gereği başka kişisel düşünce/politika platformlarınca kendi alan
 * adlarına doğrudan uyarlanabilir.
 */
/* [TESPİT EDİLEN SÜRÜM: V1.2.0] -> [DÜZELTİLEN SÜRÜM: V1.2.0]
 * [HATA NEDENİ] Hedef editördeki `publish-guide-content.js` 7 bölümlük özet taslak
 * halinde kalmıştı; `cloudflared` (Debian 13 deb822 APT kurulumu, `<TUNEL_UUID>`
 * Bash yönlendirme tuzağı, çoklu alan adı ingress, `--overwrite-dns` / `code: 1003`,
 * `512mb-limit.conf`), Nginx çakışmasız `99-rockpis-512mb.conf` / `404.html` / `.pdf`
 * yapılandırması, Cloudflare Edge Cache + API Token yeni ekranı + `Email Address
 * Obfuscation` / `Always Use HTTPS` / yerel Nginx `return 301` yasağı, SSH `sshUser`
 * & `rsync kod 11`, GitHub PAT `Workflows` izni & Linguist gecikmesi ve Debian 13
 * `site-github-sync@` şablon servisleri eksikti.
 * [ÇÖZÜM VE ÖNLEM] 16 bölümlük, aranabilir ve kopyalanabilir komut bloklu kapsamlı
 * kılavuz `SalihBeratStudio` (`SBS.state` + `otomasyon-ayarlari.json` `publicSummary`)
 * ve `deploy/debian13/*` tekil doğruluk kaynağına %100 uyumlu biçimde yeniden kuruldu. */
window.SalihBeratStudio.registerModule('guides/publish-guide-content', function (SBS) {
  'use strict';

  SBS.guides = SBS.guides || {};

  /**
   * Mevcut editör durumundan (`SBS.state`) ve yüklü kamusal otomasyon özetinden
   * (`otomasyon-ayarlari.json` -> `publicSummary`) kılavuz için dinamik bağlam üretir.
   * Hiçbir hassas/gizli bilgi (`sensitive`) okumaz veya yansıtmaz.
   * @param {Object} [state] - Editör durum nesnesi
   * @returns {Object} Kılavuz bağlam nesnesi
   */
  function buildPublishGuideContext(state) {
    const st = state || SBS.state || {};
    const pubStatus = (SBS.persistence && SBS.persistence.publishStatus) || {};
    const ac = pubStatus.automationConfig || (SBS.persistence && SBS.persistence.automationConfigStatus) || {};
    const pubSum = (ac && ac.publicSummary && typeof ac.publicSummary === 'object') ? ac.publicSummary : {};

    let routeTable = null;
    let domain = (st.site && st.site.domain) ? String(st.site.domain).trim() : 'salihberatyercel.info.tr';
    try {
      if (SBS.generator && typeof SBS.generator.buildSiteRouteTable === 'function') {
        routeTable = SBS.generator.buildSiteRouteTable(st);
        if (routeTable && routeTable.cleanDomain) {
          domain = routeTable.cleanDomain;
        }
      }
    } catch (e) {
      domain = 'salihberatyercel.info.tr';
    }
    domain = String(domain || 'salihberatyercel.info.tr').trim().toLowerCase() || 'salihberatyercel.info.tr';

    const title = (st.site && st.site.title) ? String(st.site.title).trim() : 'Salih Berat YERCEL';
    const www = domain.indexOf('www.') === 0 ? domain : ('www.' + domain);
    const defaultWebRoot = '/var/www/' + domain + '/html';
    const cfgWebRoot = (pubSum.webRoot && typeof pubSum.webRoot === 'string') ? pubSum.webRoot.trim() : '';
    const webRoot = (cfgWebRoot && (domain === 'salihberatyercel.info.tr' || cfgWebRoot.indexOf(domain) !== -1))
      ? cfgWebRoot
      : defaultWebRoot;
    const remoteDir = webRoot;

    const rawPrefix = domain.indexOf('www.') === 0 ? domain.slice(4) : domain;
    const logPrefix = (rawPrefix.split('.')[0] || 'salihberatyercel').replace(/[^a-zA-Z0-9_-]/g, '') || 'salihberatyercel';

    let zipBase = 'salihberatyercel';
    try {
      if (SBS.generator && typeof SBS.generator.normalizeTurkishSlug === 'function') {
        zipBase = SBS.generator.normalizeTurkishSlug(domain, 'salihberatyercel');
      }
    } catch (e) {
      zipBase = 'salihberatyercel';
    }
    const zipName = zipBase + '-site.zip';
    const tunnelName = logPrefix + '-tunel';
    const tmpDir = '/tmp/' + logPrefix + '-yayin';

    const sshUser = (pubSum.sshUser && typeof pubSum.sshUser === 'string' && pubSum.sshUser.trim())
      ? pubSum.sshUser.trim()
      : 'root';
    const sshPort = Number(pubSum.sshPort) > 0 ? Number(pubSum.sshPort) : 22;
    const sshHost = 'SUNUCU_IP';
    const syncUser = sshUser === 'root' ? 'yayinci' : sshUser;

    let exampleNoteFile = 'sekuler-demokratik-sosyal-liberalizm-ve-kurumsal-reform.html';
    if (routeTable && Array.isArray(routeTable.notePages) && routeTable.notePages.length > 0) {
      const firstFile = routeTable.notePages[0] && routeTable.notePages[0].filename;
      if (firstFile) exampleNoteFile = firstFile;
    }

    const editorVersion = (SBS.config && SBS.config.EDITOR_VERSION) || 'V1.2.0';
    const repoUrl = (st.site && st.site.publicRepoUrl && String(st.site.publicRepoUrl).trim())
      || (pubSum.githubPublicRepoUrl && String(pubSum.githubPublicRepoUrl).trim())
      || 'https://github.com/salihberatyercel/salihberatyercel.info.tr';

    let repoOwner = 'salihberatyercel';
    const ownerMatch = repoUrl.match(/github\.com[:/]([^/\s]+)\//i);
    if (ownerMatch && ownerMatch[1]) {
      repoOwner = ownerMatch[1];
    }

    let serverPort = 8767;
    try {
      if (typeof window !== 'undefined' && window.location && (window.location.hostname === '127.0.0.1' || window.location.hostname === 'localhost')) {
        const parsedPort = Number.parseInt(window.location.port, 10);
        if (Number.isFinite(parsedPort) && parsedPort > 0) serverPort = parsedPort;
      }
    } catch (e) {
      serverPort = 8767;
    }

    const summaryMaxLen = (SBS.config && Number(SBS.config.NOTE_SUMMARY_MAX_LENGTH)) || 320;

    return {
      domain,
      www,
      title,
      webRoot,
      remoteDir,
      logPrefix,
      zipName,
      tunnelName,
      tmpDir,
      sshUser,
      sshPort,
      sshHost,
      syncUser,
      exampleNoteFile,
      editorVersion,
      repoUrl,
      repoOwner,
      serverPort,
      summaryMaxLen
    };
  }

  /**
   * Verilen bağlama göre 16 bölümlük güncel Editör, Yayınlama ve Debian 13 +
   * Cloudflared Barındırma Kılavuzu içeriğini üretir.
   * @param {Object} [ctx] - buildPublishGuideContext çıktısı
   * @returns {Array<Object>} Kılavuz bölümleri dizisi
   */
  function buildPublishGuideSections(ctx) {
    const c = ctx || buildPublishGuideContext(SBS.state);
    const domain = c.domain;
    const www = c.www;
    const title = c.title;
    const webRoot = c.webRoot;
    const logPrefix = c.logPrefix;
    const zipName = c.zipName;
    const tunnelName = c.tunnelName;
    const tmpDir = c.tmpDir;
    const sshUser = c.sshUser;
    const sshHost = c.sshHost;
    const syncUser = c.syncUser;
    const exampleNoteFile = c.exampleNoteFile;
    const editorVersion = c.editorVersion;
    const repoUrl = c.repoUrl;
    const repoOwner = c.repoOwner;
    const serverPort = c.serverPort;
    const summaryMaxLen = c.summaryMaxLen;

    return [
      {
        id: 'hizli-baslangic',
        title: '1. Hızlı Başlangıç ve Zero-JS (Saf HTML5 + CSS3) Mimarisi',
        blocks: [
          {
            type: 'p',
            text: 'Bu editör (**' + editorVersion + '**), **' + title + '** (**' + domain + '**) için seküler ve demokrat sosyal liberal eksende politika üretimi ve kamu düşüncesi notlarını yayınlayan, harici paket bağımlılıksız ve açık kaynaklı (**GNU GPL v3.0**) çok sayfalı statik site üreticisidir.'
          },
          {
            type: 'step',
            title: 'Üretilen ziyaretçi sitesi neden %100 Zero-JS (JavaScript’siz)?'
          },
          {
            type: 'list',
            ordered: false,
            items: [
              '**Hız ve düşük bağlantı dostu erişim:** Üretilen sayfalarda harici betik, izleyici (tracker), çerez gözetimi veya harici font/CDN yüklemesi bulunmaz; en yavaş mobil bağlantılarda ve eski cihazlarda anında açılır.',
              '**Güvenlik ve şeffaflık:** Statik sitede tek bir {{.js}} dosyası, {{<script>}} etiketi (JSON-LD dâhil), satır içi {{on*}} işleyicisi veya {{javascript:}} URI üretilmez; {{notlar.html}} kategori süzgeci ve canlı sayaç saf **HTML5 + CSS3** ({{<input type="radio">}}, {{:has()}}, CSS {{counter-reset}}) ile çalışır.',
              '**Hava kilitli Editör–Site ayrımı:** Karanlık temalı bu stüdyo kabuğu ({{Editör.html}}), bu kılavuz ve yayın otomasyonu yalnızca sizin yerel bilgisayarınızda çalışır; dışa aktarılan tek aydınlık **Açık-Matbaa** ({{color-scheme: light}}) statik sitesine kesinlikle sızmaz.',
              '**Açık kaynak ve çatallanabilirlik:** Tüm kaynak kod insan tarafından okunabilir ve denetlenebilir; başka yazar veya politika platformları **Kimlik & Portre → Site ve SEO Üstverisi** bölümünden alan adı ve depo adresini değiştirerek depoyu özgürce uyarlayabilir.'
            ]
          },
          {
            type: 'step',
            title: '5 adımda günlük kullanım akışı'
          },
          {
            type: 'list',
            ordered: true,
            items: [
              '**Yerel sunucuyla açın:** Proje klasöründe {{python3 baslat.py --port ' + serverPort + '}} (veya varsayılan port için {{python3 baslat.py}}) komutunu çalıştırın; ek paket gerektirmez. Sunucu yalnızca {{127.0.0.1}} yerel geri döngü arayüzünde ({{8767..8787}} aralığında) açılır ve {{kayıtlar/}}, {{son-hal/}} ile tek tık **Yayınla** hattını etkinleştirir.',
              '**İçeriği düzenleyin ve canlı önizleyin:** Sol paneldeki 6 sekmeden (**Kimlik & Portre**, **Notlar**, **Görünüm**, **Yedek & Arşiv**, **Çıktı & Yayın**, **Hassas Bilgiler**) düzenleme yapın. Üst çubuktan **Masaüstü / Tablet / Mobil** görünümünü, önizleme çubuğundan ise **Ana Sayfa** ({{index.html}}) ve **Notlar** ({{notlar.html}}) sayfalarını anlık denetleyin.',
              '**Verinizi kaydedin:** Üst çubuktaki **Editörü Kaydet** ({{Ctrl+S}} / {{Cmd+S}}) ile {{kayıtlar/}} klasörüne hafif JSON anlık kaydı alın; gerekirse **kayıtlar/ Bağla** ve **Geçmiş Kayıtlar** ile önceki taslaklara dönün. Taşınabilir uzun vadeli yedek için **Yedek & Arşiv → JSON Yedeği İndir** düğmesini kullanın.',
              '**Tek tıkla yayınlayın:** Sol paneldeki **Hassas Bilgiler** sekmesinden erişim anahtarlarınızı bir kez **Bilgileri enjekte et** ile yerel {{otomasyon-ayarlari.yerel.json}} dosyasına aktarın ve üst çubuktaki **Yayınla** düğmesine basın. Sistem sızıntı kapısını çalıştırır, Zero-JS siteyi derler, sunucuya yükler, Cloudflare önbelleğini temizler, seçilen kapsamla (varsayılan {{syncScope: \'all\'}}) GitHub’a gönderir ve ardından {{kayıtlar/}} yedeğini otomatik alır.',
              '**Yerel test veya .zip paketi:** Canlı sunucuya, Cloudflare’e veya GitHub’a dokunmadan yalnızca yerel {{son-hal/index.html}} çıktısını üretmek için **Son Hal Test**, tam statik arşivi indirmek için **Siteyi İndir (.zip)** düğmesini kullanın.'
            ]
          },
          {
            type: 'code',
            label: 'Yerel editör sunucusunu başlatma (Port ' + serverPort + ')',
            lang: 'bash',
            content: 'python3 baslat.py --port ' + serverPort
          },
          {
            type: 'step',
            title: 'Üretilen statik site klasör yapısı (Zero-JS)'
          },
          {
            type: 'code',
            label: 'son-hal/ ve ' + zipName + ' kök yapısı',
            lang: 'text',
            content: [
              'index.html                              -> Ana sayfa (kimlik, tekil portre, YENİ Parti, ilkeler, seçili notlar, yönettiğim siteler, iletişim)',
              'notlar.html                             -> Zero-JS CSS3 :has() kategori süzgeçli tüm politika ve düşünce notları arşivi',
              '<not-slug>.html                         -> Örn. ' + exampleNoteFile + ' (bağımsız okuma odası + kaynakça)',
              '404.html                                -> Özel Zero-JS Sayfa Bulunamadı sayfası (noindex, follow)',
              'assets/site.css                         -> Tek aydınlık Açık-Matbaa CSS3 (HTML içinde ?v=<hash8> sürümlü, WCAG AA/AAA, print uyumlu)',
              'assets/salih-berat-yercel-<hash8>.<ext> -> Yüklenmiş tekil portre fotoğrafı (yoksa assets/salih-berat-yercel-portre.svg)',
              'assets/yeni-parti-logo.png              -> Yerelleştirilmiş YENİ Parti logosu (özel yüklemede içerik-hash\'li PNG/JPG/WebP/SVG)',
              'assets/<not-slug>-<gorsel>-<hash8>.*    -> İsteğe bağlı not satır-içi görselleri',
              'assets/og-card.svg                      -> Yerel Open Graph sosyal paylaşım kartı (1200x630; ziyaretçi sitesinde favicon üretilmez)',
              'sitemap.xml & robots.txt                -> Arama motoru site haritası ve tarama izni'
            ].join('\n')
          }
        ]
      },
      {
        id: 'kimlik-ve-portre',
        title: '2. Kimlik, Tekil Portre, YENİ Parti, İlkeler ve İletişim',
        blocks: [
          {
            type: 'p',
            text: 'Sol paneldeki **Kimlik & Portre** sekmesi, {{index.html}} ana sayfasının tüm kimlik, üyelik, düşünsel çerçeve, bağlantılı projeler ve iletişim bölümlerini tek yerden yönetir.'
          },
          {
            type: 'list',
            ordered: false,
            items: [
              '**Tekil Portre Fotoğrafı (Tam 1 Slot):** **Portre Fotoğrafı Yükle** ile fotoğraf eklediğinizde derleyici içerik-hash’li {{assets/salih-berat-yercel-<hash8>.<ext>}} dosyası üretir; fotoğraf yüklenmemişse kırık görsel yerine yerel yüksek kontrastlı {{assets/salih-berat-yercel-portre.svg}} yer tutucusu kullanılır. Açık {{width}} / {{height}} ve {{aspect-ratio: 4 / 5}} ile **CLS = 0** düzen kararlılığı garanti edilir.',
              '**Kişisel Kimlik ve Düşünsel Çerçeve:** Ad-soyad, görev/eksen alt başlığı, giriş özeti ve manifesto paragraflarını düzenleyin. Paragraflarda {{**kalın metin**}} veya {{[Notlar](notlar.html)}} bağlantıları desteklenir.',
              '**YENİ Parti Üyelik Bölümü ({{#yeni-parti-uyelik}}):** Aç/kapat anahtarı, başlık, isteğe bağlı açıklama, **Üye Ol** eylem düğmesi bağlantısı ve yerelleştirilmiş {{assets/yeni-parti-logo.png}} (veya özel PNG/JPG/WebP/SVG yükleme; SVG çıktıları metin tabanlı {{assets/yeni-parti-logo-<hash8>.svg}} olarak Zero-JS denetiminden geçer) bu karttan yönetilir.',
              '**Temel İlkeler ve Yönettiğim Web Siteleri:** **+ İlke Ekle** ile numaralı ilke kartlarını, **Yönettiğim Web Siteleri** bölümünden ise {{ItemList}} Microdata’lı dış platform kartlarını yönetebilirsiniz.',
              '**İletişim ve Kamusal Bağlantılar ({{#iletisim}}):** Ana sayfa altındaki iletişim şeridinde yer alan doğrudan e-posta ({{mailto:}}) adresini ve GitHub/sosyal bağlantıları yönetir. Cloudflare kullanıyorsanız bu {{mailto:}} bağlantısının kırılmaması için Bölüm 15.1’deki **Email Address Obfuscation → Kapalı (OFF)** ayarını mutlaka uygulayın.',
              '**Site ve SEO Üstverisi:** Alan adı ({{' + domain + '}}), site başlığı ({{' + title + '}}), gezinme etiketleri, altbilgi notu ve herkese açık kaynak depo bağlantısı ({{' + repoUrl + '}}) buradan düzenlenir; alan adı değiştirildiğinde bu kılavuzdaki tüm sunucu/Nginx/Cloudflared komutları da canlı olarak güncellenir.'
            ]
          }
        ]
      },
      {
        id: 'notlar-gorunum-yedek',
        title: '3. Politika Notları, Görünüm ve Yedekleme İş Akışı',
        blocks: [
          {
            type: 'step',
            title: '3.1. Notlar Sekmesi (Zero-JS Süzgeçli Politika ve Düşünce Notları)'
          },
          {
            type: 'list',
            ordered: false,
            items: [
              '**Tek Kelimelik Kategori ve Kalıcı Slug:** Her nota tek kelimelik konu etiketi (ör. {{Politika}}, {{Eğitim}}, {{Demokrasi}}, {{Ekonomi}}) ve Türkçe karakterlerden arındırılmış kalıcı {{<not-slug>.html}} adresi verin. Yayına alındıktan sonra paylaşılan bağlantıların kırılmaması için slug’ı değiştirmeyin.',
              '**Kısa Özet Sınırı (' + summaryMaxLen + ' Karakter):** Not kartlarında kesintisiz okuma için özet alanı en fazla **' + summaryMaxLen + ' karakter** olarak denetlenir; sınır aşılırsa dışa aktarım ve yayın bilerek durdurulup ilgili alana odaklanır.',
              '**Zengin ve Güvenli Biçimlendirme:** Kalın vurgu için {{**kalın metin**}} veya {{*kalın metin*}}, iç sayfa bağlantıları için araç çubuğundaki sayfa seçici ({{[Notlar](notlar.html)}} veya başka bir notun {{.html}} adresi), satır-içi görseller için **Satır-İçi Görseller → + Görsel Yükle** ve metin içinde {{#gorsel-adi#}} belirtecini kullanın. Kaynaklar ve referanslar için doğrulanabilir {{https://...}} bağlantıları ekleyin.',
              '**Sıralama ve Askıya Alma:** Notları sürükle-bırak veya ↑ / ↓ düğmeleriyle sıralayabilir, henüz taslak olan veya geçici gizlemek istediğiniz notları silmeden **Askıya Al** ile yayından çıkarıp istediğinizde geri açabilirsiniz.'
            ]
          },
          {
            type: 'step',
            title: '3.2. Görünüm ve Yedek & Arşiv Sekmeleri'
          },
          {
            type: 'list',
            ordered: false,
            items: [
              '**Görünüm:** Tek aydınlık **Açık-Matbaa** teması için 4 WCAG AA/AAA vurgu paleti (**Cumhuriyet Laciverti**, **Özgürlük Mavisi**, **Adaçayı Mürekkebi**, **Kurşun Mürekkep**), okuma yazı boyutu (**17px / 18px / 19px**) ve 3 portre çerçeve stili seçebilirsiniz.',
              '**Yedek & Arşiv:** {{kayıtlar/}} klasörüne zaman damgalı anlık kayıt alabilir (**Ctrl+S**), **Geçmiş Kayıtları Aç** ile önceki revizyonlara dönebilir, **JSON Yedeği İndir / İçe Aktar** ile hiçbir sır içermeyen taşınabilir yedeği başka bilgisayara aktarabilirsiniz.'
            ]
          }
        ]
      },
      {
        id: 'seo-ve-erisilebilirlik',
        title: '4. SEO, Zero-JS HTML5 Microdata ve Erişilebilirlik',
        blocks: [
          {
            type: 'p',
            text: 'Arama motorlarının tüm politika notlarınızı ve kimlik sayfanızı JavaScript çalıştırmadan eksiksiz dizinlemesi için derleyici aşağıdaki standartları otomatik uygular:'
          },
          {
            type: 'list',
            ordered: false,
            items: [
              '**Özgün Başlık ve Kanonik Adresler:** Ana sayfa başlığı yalın {{' + title + '}}, not detay sayfaları {{<Not Başlığı> | ' + title + '}} biçiminde üretilir; her sayfada kanonik {{https://' + domain + '/...}} bağlantısı, {{og:locale="tr_TR"}} ve {{1200×630}} {{assets/og-card.svg}} kartı bulunur.',
              '**Zero-JS HTML5 Microdata (JSON-LD yerine):** Hiçbir {{<script>}} etiketi kullanmadan {{index.html}} üzerinde {{ProfilePage}}, {{WebSite}}, {{Person}}, {{ImageObject}} ve {{ItemList}}; {{notlar.html}} üzerinde {{CollectionPage}}, {{BreadcrumbList}} ve {{ItemList}}; her {{<not-slug>.html}} sayfasında {{WebPage}}, {{BlogPosting}}, {{Person}} ve {{BreadcrumbList}} şemaları gömülür.',
              '**Sitemap, Robots ve 404:** Tüm aktif sayfalar {{sitemap.xml}} içine otomatik eklenir; {{404.html}} sayfası {{noindex, follow}} taşır ve site haritası dışında tutulur. {{robots.txt}} arama motorlarına temiz tarama ve site haritası yolunu bildirir.',
              '**WCAG Erişilebilirlik ve Baskı Uyumu:** Ana içeriğe atlama bağlantısı, tek {{<h1>}} hiyerarşisi, açık {{width}}/{{height}} ile {{CLS = 0}}, Dark Reader eklentileriyle uyumlu {{color-scheme: light}} ve temiz {{@media print}} baskı görünümü yerleşiktir.'
            ]
          }
        ]
      },
      {
        id: 'otomasyon-yapilandirma',
        title: '5. Güvenli Otomasyon Yapılandırması (İki Katmanlı ve Sızıntısız)',
        blocks: [
          {
            type: 'p',
            text: 'Yayın otomasyonu; **açık kaynak şeffaflığı** ile **sıfır sır sızıntısı** ilkelerini aynı anda güvence altına almak için iki katmanlı, insan tarafından okunabilir JSON yapılandırma mimarisi ({{sby-automation-config/v1}}) kullanır:'
          },
          {
            type: 'list',
            ordered: false,
            items: [
              '**{{otomasyon-ayarlari.json}} (GitHub ile senkronize edilen kamusal dosya):** Alan adı, başlık, yayın URL’si, çıktı dizini ({{son-hal}}), dağıtım yöntemi, SSH kullanıcısı/portu, web kökü, GitHub depo/dal/yazar bilgileri, değişiklik günlüğü rotasyon eşiği ve yayın seçenekleri gibi **hassas olmayan ({{public}})** tüm ayarları taşır. Bu dosyadaki {{sensitive}} bölümü yalnızca alan şemasını gösterir ve **daima boş ({{""}})** kalır.',
              '**{{otomasyon-ayarlari.yerel.json}} (Gizli bilgilerinizi yazacağınız tek yerel dosya):** Proje kökünde yer alır; {{.gitignore}}, {{chmod 600}} dosya izni ve {{sync_security.py}} tarafından fail-closed korunur. **Hiçbir koşulda GitHub’a, Git geçmişine, {{son-hal/}} statik sitesine veya tarayıcı konsoluna aktarılmaz.**'
            ]
          },
          {
            type: 'step',
            title: 'Tüm yapılandırma alanlarının sade Türkçe açıklaması'
          },
          {
            type: 'list',
            ordered: false,
            items: [
              '**Hassas Olmayan Alanlar ({{public}} — GitHub’da paylaşılır):** {{site.domain}} ({{' + domain + '}}), {{site.title}}, {{site.publicUrl}}, {{site.outputDir}} ({{son-hal}}), {{site.editorMaxRequestMb}} (1–100 MB, varsayılan 32 MB), {{serverDeploy.method}} ({{auto}} / {{ssh_rsync}} / {{http_agent}} / {{local_copy}} / {{none}}), {{serverDeploy.sshUser}} (aktif: {{' + sshUser + '}}), {{serverDeploy.sshPort}} ({{' + c.sshPort + '}}), {{serverDeploy.webRoot}} ({{' + webRoot + '}}), {{cloudflare.purgeOnPublish}}, {{cloudflare.autoPurgeOnExport}} (varsayılan {{false}}), {{githubSync.enabled}}, {{githubSync.mode}} ({{project}} / {{static-site}}), {{githubSync.autoSyncOnExport}} (varsayılan {{false}}), {{githubSync.serviceUnit}} ({{site-github-sync@' + domain + '.service}}), {{githubSync.remoteUrl}}, {{githubSync.publicRepoUrl}}, {{githubSync.branch}} ({{main}}), {{githubSync.autoTagReleases}}, {{githubSync.gitAuthorName}}, {{githubSync.gitAuthorEmail}}, {{githubSync.changelogFile}} ({{DEGISIKLIKLER.md}}), {{githubSync.changelogArchiveDir}} ({{Arşiv/Değişiklikler}}), {{githubSync.changelogMaxBytes}} (100 KB), {{publishOptions.syncPublicConfigOnPublish}}, {{publishOptions.requireSecretGuard}}, {{publishOptions.autoBumpPatchIfNoChangelog}} ve {{publishOptions.syncRepoProtectionOnPublish}} (varsayılan {{false}}).',
              '**Hassas Alanlar ({{sensitive}} — Yalnızca {{otomasyon-ayarlari.yerel.json}} içinde doldurulur):** {{serverDeploy.sshHost}} (sunucu IP veya SSH alan adı), {{serverDeploy.sshKeyPath}} (proje dışı 0600 SSH özel anahtarı), {{serverDeploy.sshKnownHosts}}, {{serverDeploy.agentUrl}} (isteğe bağlı HTTPS deploy uç noktası), {{serverDeploy.deployToken}} (deploy belirteci), {{serverDeploy.localWebRoot}} (aynı makine yerel web kökü), {{cloudflare.zoneId}} (Cloudflare Zone ID), {{cloudflare.apiToken}} (yalnızca *Zone → Cache Purge → Purge* izinli token), {{githubSync.token}} (tek depoya sınırlı Fine-Grained GitHub PAT), {{githubSync.sshKeyPath}} ve {{githubSync.sshKnownHosts}}.'
            ]
          },
          {
            type: 'step',
            title: 'Kamusal ayarları arayüzden düzenleme ve CLI doğrulama'
          },
          {
            type: 'list',
            ordered: true,
            items: [
              '**Yerel dosyayı oluşturun:** {{python3 baslat.py}} çalıştırdığınızda {{otomasyon-ayarlari.yerel.json}} yoksa {{0600}} izinle otomatik oluşur (terminalden oluşturmak için: {{python3 automation_config.py --init}}).',
              '**Hassas bilgileri enjekte edin:** Elle JSON düzenlemek yerine sol paneldeki **Hassas Bilgiler** sekmesinden yalnızca kullandığınız kanalları doldurup **Bilgileri enjekte et** düğmesine basın (ayrıntılar Bölüm 6’da).',
              '**Kamusal ayarları editörden güncelleyin:** **Çıktı & Yayın → Kamusal Otomasyon Ayarları (otomasyon-ayarlari.json)** açılır kartından dağıtım yöntemini, **SSH Kullanıcısı**nı (aktif: {{' + sshUser + '}} — sunucuya {{root}}, {{yayinci}} veya farklı kullanıcıyla bağlanıyorsanız mutlaka buradan eşitleyin), **SSH Port**unu, **Sunucu Web Kökü**nü, maksimum istek boyutunu, GitHub uzak depo URL/dalını, etiketleme/yama artışını ve **Son Hal Test** yan etki kutucuklarını değiştirip **Kamusal Ayarları Kaydet** düğmesine basın. Bu form gizli bilgi veya LAN IP’si kabul etmez.',
              '**Güvenli deneme yapın (Dry-Run):** **Çıktı & Yayın → Ayarları Doğrula (Deneme / Dry-Run)** düğmesine basın veya aşağıdaki CLI doğrulama komutlarını çalıştırın; canlı sunucuya ve GitHub’a dokunmadan güvenlik kapısı ve Zero-JS uyumu denetlenir.'
            ]
          },
          {
            type: 'code',
            label: 'Yapılandırma, 4 SSoT sürüm çapası ve Dry-Run doğrulama komutları',
            lang: 'bash',
            content: [
              '# 1) Yerel dosya yoksa 0600 izinle oluştur:',
              'python3 automation_config.py --init',
              '# 2) 4 SSoT sürüm çapası, yapılandırma ve fail-closed güvenlik kapısını doğrula:',
              'python3 publish_pipeline.py --verify-versions',
              'python3 automation_config.py --validate',
              'python3 github_sync.py --audit-security',
              '# 3) Uzak sunucu ve GitHub\'ı değiştirmeden uçtan uca deneme (dry-run):',
              'python3 publish_pipeline.py --dry-run'
            ].join('\n')
          },
          {
            type: 'step',
            title: 'Çok katmanlı sızıntı engelleme ve güvenlik engeli çözümü'
          },
          {
            type: 'list',
            ordered: false,
            items: [
              '**4 Savunma Katmanı:** (1) {{.gitignore}} + {{chmod 600}} korumalı {{otomasyon-ayarlari.yerel.json}}, (2) her **Yayınla** adımında beyaz listeli arındırılmış {{public}} eşitlemesi ({{sensitive}} daima {{""}}), (3) {{sync_security.py}} + taşınabilir {{.githooks/{pre-commit,commit-msg,pre-push}}} sır parmak izi taraması, (4) {{baslat.py}} yapılandırma dosyalarına HTTP {{404}} ve tüm API yanıtlarında {{***}} maskelemesi.',
              '**{{RULE_TRACKED_CONFIG_SECRET}} veya {{RULE_RUNTIME_SECRET_LEAK}} engeli:** Yanlışlıkla GitHub’da takip edilen {{otomasyon-ayarlari.json}} veya başka bir proje dosyasına gizli değer yazılmıştır. İlgili değeri {{otomasyon-ayarlari.yerel.json}} içindeki {{sensitive}} bölümüne taşıyın (veya **Hassas Bilgiler** sekmesinden enjekte edin), {{otomasyon-ayarlari.json}} içindeki alanı {{""}} yapıp doğrulamayı tekrarlayın.',
              '**Başka proje için çatallama (GNU GPL v3.0):** Depoyu çatallayıp klonlayın, {{python3 github_repo_bridge.py --install-hooks}} ile güvenlik kancalarını kurun ve {{python3 baslat.py}} çalıştırın. **Kimlik & Portre → Site ve SEO Üstverisi** ile **Kamusal Otomasyon Ayarları** üzerinden kendi alan adınızı/deponuzu, **Hassas Bilgiler** sekmesinden kendi anahtarlarınızı enjekte ederek tek tık yayına hazır hale getirin.'
            ]
          }
        ]
      },
      {
        id: 'hassas-bilgiler',
        title: '6. Hassas Bilgiler Sayfası, Güvenli Enjeksiyon ve Temin Kılavuzu',
        blocks: [
          {
            type: 'p',
            text: 'JSON tırnak veya kaçış hatası yapmadan tüm gizli erişim bilgilerini yönetebilmek için sol panelde izole **Hassas Bilgiler** sekmesi bulunur. Bu sayfa; **GitHub** (PAT / SSH Deploy Key / known_hosts), **Cloudflare** (Zone ID / Cache Purge API Token) ve **Canlı Sunucu Dağıtımı** (SSH adresi/anahtarı/known_hosts, özel HTTPS deploy uç noktası/belirteci, yerel web kökü) için toplam **11 hassas alanı** tek ekranda toplar.'
          },
          {
            type: 'step',
            title: '"Bilgileri enjekte et" güvenli iş akışı'
          },
          {
            type: 'list',
            ordered: true,
            items: [
              '**Sekmeyi açın:** Sol panelden **Hassas Bilgiler** sekmesine (veya **Çıktı & Yayın → Hassas Bilgiler** düğmesine) tıklayın. Tüm giriş kutuları varsayılan olarak maskeli ({{type="password"}}), {{autocomplete="off"}} ve {{spellcheck="false"}} korumasıyla açılır; gerekirse yanındaki **Göster / Gizle** düğmesiyle kontrol edebilirsiniz.',
              '**Yalnızca değiştirmek istediğiniz alanları doldurun:** Kayıtlı değerler güvenlik gereği tarayıcıya geri gönderilmez; her alanın yanında yalnızca **Kayıtlı • Yerel (0600)**, **Kayıtlı • Ortam (env)**, **Kayıtlı • .env** veya **Boş** rozeti görünür. Boş bırakılan kutular mevcut kaydı silmez; yerel kaydı silmek için altındaki **Kayıtlı değeri temizle (boşalt)** kutucuğunu işaretleyin.',
              '**Doğrulama ve atomik enjeksiyon:** **Bilgileri enjekte et** düğmesine bastığınızda istemci ve yerel sunucu ({{POST /api/automation-config/inject}}) biçim + güvenlik doğrulaması yapar; ardından yalnızca {{otomasyon-ayarlari.yerel.json}} dosyasına ({{chmod 600}}) atomik JSON kaçışıyla yazar.',
              '**Otomatik bellek ve form temizliği:** Enjeksiyon tamamlandığında, **Formu Temizle** tıklandığında veya başka bir sekmeye geçtiğinizde tüm geçici giriş değerleri DOM ve bellekten anında silinip tekrar maskelenir.'
            ]
          },
          {
            type: 'note',
            tone: 'info',
            text: '**Adım adım temin rehberi:** Her anahtarın ilgili panelde en az ayrıcalıklı izinle nereden alınacağını ezberlemeniz gerekmez. **Hassas Bilgiler** sekmesindeki **Hassas Bilgiler Kılavuzu** düğmesi veya her alanın yanındaki **Nasıl temin edilir?** düğmesi, formdaki geçici girişlerinizi silmeden doğrudan o alanın adım adım temin kılavuzunu bu kutucukta açar.'
          },
          {
            type: 'note',
            tone: 'warn',
            text: '**Sızdırmazlık ve yerel sunucu sınırı:** Girilen değerler asla {{SBS.state}}, {{localStorage}}, {{sessionStorage}}, {{IndexedDB}}, tarayıcı konsolu, {{otomasyon-ayarlari.json}} veya %100 Zero-JS {{son-hal/}} çıktısına yazılmaz. Doğrudan enjeksiyon için editörün {{python3 baslat.py}} ({{127.0.0.1:' + serverPort + '}}) üzerinden açılmış olması gerekir.'
          }
        ]
      },
      {
        id: 'tek-tik-yayinla',
        title: '7. Tek Tıkla Tam Otomatik "Yayınla" (SSE • Sunucu + GitHub)',
        blocks: [
          {
            type: 'p',
            text: '**Hassas Bilgiler** enjeksiyonunu tamamladıktan sonra üst çubuktaki **Yayınla** düğmesine (veya **Çıktı & Yayın → Tek Tıkla Yayınla**) bastığınızda manuel terminal komutu, sürüm numarası veya commit mesajı yazmadan **0–4 arası 5 aşama** canlı **SSE** ({{/api/publish/stream}}) akışıyla arka arkaya çalışır:'
          },
          {
            type: 'step',
            title: 'Yayın Kipi ve GitHub Senkronizasyon Kapsamı Seçenekleri'
          },
          {
            type: 'list',
            ordered: false,
            items: [
              '**Yayın Kipi ({{publishMode}}):** Varsayılan **Tam Sürüm & GitHub Release Yayını ({{release}})** yeni günlük kaydı yoksa patch sürümünü artırır ({{autoBumpPatchIfNoChangelog: true}} ise) ve açıklamalı {{vX.Y.Z}} semantik Git etiketi oluşturur. Küçük metin, portre veya not düzeltmelerinde **Yalnızca İçerik Yayını — Sürüm/Etiket Artırma ({{content_only}})** kipini seçerek sürüm numarasını sabit tutabilirsiniz.',
              '**Senkronizasyon Kapsamı ({{syncScope}}):** Varsayılan **Tam Proje Kapsamı ({{all}})** ile {{son-hal/}}, değişiklik günlüğü, sürüm çapaları ve güvenlik kapısından geçen proje kaynak dosyaları eşitlenir. **Yalnızca Yayın Çıktısı ({{publish}})** kapsamı ise yalnızca {{son-hal/}}, {{DEGISIKLIKLER.md}} ve 4 SSoT sürüm çapasını eşitler (sürüm dosyalarında sürüm dışı commit edilmemiş uygulama kodu farkı varsa {{publish}} tam sürüm yayını fail-closed durdurulur).',
              '**Büyük medya ve otomatik yedek:** Büyük görseller 512 MB RAM dostu biçimde {{/api/son-hal/stage}} üzerinden parça parça ön-yüklenir; tam yayın başarıyla bittiğinde {{kayıtlar/}} klasörüne otomatik sessiz anlık yedek alınır.'
            ]
          },
          {
            type: 'step',
            title: '5 Aşamalı Otomatik Yayın Akışı (0 → 4)'
          },
          {
            type: 'list',
            ordered: true,
            items: [
              '**0. Güvenlik:** {{otomasyon-ayarlari.yerel.json}} içindeki kamusal ({{public}}) ayarlar arındırılarak {{otomasyon-ayarlari.json}} dosyasına eşitlenir; tüm çalışma dizini ve Git indeksi sır sızıntısına karşı taranır.',
              '**1. Derleme:** Not özetlerinin ' + summaryMaxLen + ' karakter sınırı ve kalıcı slug tekilliği denetlenir; statik site {{son-hal/}} klasörüne atomik olarak yazılır, yetim dosyalar temizlenir ve Python {{HTMLParser}} + sızıntı kapısıyla %100 Zero-JS doğrulaması yapılır.',
              '**2. Sunucu:** Salt-okunur GitHub ön kontrolü ({{preflight}}) ardından {{otomasyon-ayarlari.yerel.json}} içindeki hedefinize (**SSH/rsync** {{--delay-updates}}, **HTTPS deploy-agent** veya **yerel web kökü**) silinen dosyalar da yansıtılacak şekilde aktarılır.',
              '**3. Cloudflare:** Sunucu dağıtımı başarılıysa ve {{sensitive.cloudflare.zoneId}} + {{sensitive.cloudflare.apiToken}} tanımlıysa **Purge Everything** otomatik çalışır (sunucu hatasında atlanır; elle tetiklemek için **Çıktı & Yayın → Önbelleği Şimdi Temizle** düğmesini kullanabilirsiniz).',
              '**4. GitHub:** Sunucu dağıtımı hata vermediyse {{project}} kipinde tek kaynak kök {{.git}} deposu ve geçici {{GIT_INDEX_FILE}} izolasyonuyla seçilen kapsamda ({{all}} / {{publish}}) eşitlenir; {{DEGISIKLIKLER.md}} güncellenir (100 KB eşiğinde {{Arşiv/Değişiklikler/}} klasörüne döndürülür), **{{VX.Y.Z — <değişiklik özeti>}}** tek atomik commit’i ve eksik {{vX.Y.Z}} semantik etiketleri sıfır {{--force}} ile gönderilir.'
            ]
          },
          {
            type: 'step',
            title: 'Yayın durumları ve hata mesajlarının anlamı'
          },
          {
            type: 'list',
            ordered: false,
            items: [
              '**Durduruldu (Sunucu Hatası):** Sunucu aktarımı başarısız olduysa canlı site ile GitHub’ın ayrışmasını önlemek için Cloudflare Purge ve GitHub push fail-closed durdurulur. Kesin nedeni **Çıktı & Yayın** sekmesindeki aşama rozetlerinin altındaki durum satırında okuyun. En sık iki neden: (1) **SSH Kullanıcısı**nın sunucudaki gerçek kullanıcıyla ({{root}} veya {{yayinci}}) eşleşmemesi (**Kamusal Otomasyon Ayarları**ndan düzeltip kaydedin) ve (2) sunucuda {{' + webRoot + '}} klasörünün henüz açılmamış olması ({{rsync kod 11}}; sunucuda {{mkdir -p ' + webRoot + '}} çalıştırın).',
              '**GitHub Yetki Gerekli ({{auth_required}}) veya {{without \'workflow\' scope}}:** GitHub token/SSH anahtarı eksik, süresi dolmuş veya Fine-Grained PAT üzerinde **Workflows → Read and write** izni kapalıdır. Depo {{.github/workflows/ci.yml}} ve {{release.yml}} içerdiği için ilk tam kapsamlı gönderimde **Contents: Read and write** yanında **Workflows: Read and write** izni zorunludur; push hatasında otomatik artırılan sürüm dosyaları ve yerel commit temiz biçimde geri alınır.',
              '**Kısmi ({{partial}}), Çakışma ({{conflict}}), Güvenlik Engeli ({{secret_blocked}}), Değişiklik Yok ({{noop}}):** {{partial}} durumunda commit gitmiş ancak etiket push’u başarısız olmuştur; {{conflict}} durumunda veri kaybını önlemek için asla {{--force}} yapılmaz; {{secret_blocked}} sır/Zero-JS ihlalinde yayını durdurur; {{noop}} gerçek dosya farkı yoksa sürümü boşa artırmaz.'
            ]
          }
        ]
      },
      {
        id: 'sorun-giderme-temel',
        title: '8. Editör ve Yayın Hattı Hızlı Sorun Giderme',
        blocks: [
          {
            type: 'list',
            ordered: false,
            items: [
              '**"Yayınla" veya "Bilgileri enjekte et" yerel sunucu istiyor:** Editörü doğrudan çift tıklayarak ({{file://}}) açtıysanız tarayıcı güvenlik sınırları nedeniyle sunucu/GitHub/0600 yazımı çalışmaz. Terminalde proje klasöründe {{python3 baslat.py --port ' + serverPort + '}} çalıştırıp editörü yerel adresten açın.',
              '**Not özeti sınırı uyarısı:** Bir notun kısa özeti ' + summaryMaxLen + ' karakteri geçiyorsa dışa aktarım ve yayın durdurulur; ilgili notun özet alanını kısaltıp tekrar deneyin.',
              '**Site açılınca 404 veya dizin listesi görünüyor:** {{son-hal/}} içindeki dosyalar alt klasörde kalmış olabilir. {{index.html}}, {{notlar.html}}, {{404.html}} ve {{assets/}} doğrudan {{' + webRoot + '}} kökünde bulunmalıdır.',
              '**Dosya adı büyük-küçük harf uyuşmazlığı:** Linux (Debian 13) dosya sistemi büyük-küçük harfe duyarlıdır; tüm sayfa adları küçük harfle ({{index.html}}, {{notlar.html}}, {{<not-slug>.html}}, {{404.html}}) kalmalıdır.',
              '**Sayfa renksiz veya portre/logo kırık:** {{assets/}} alt klasörü ({{site.css}}, portre görseli, {{yeni-parti-logo.png}}, {{og-card.svg}}) eksik aktarılmış veya dosya izinleri ({{644}}/{{755}}) yanlış olabilir.',
              '**Güncelleme tarayıcıda görünmüyor (önbellek):** {{Ctrl+Shift+R}} (Mac’te {{Cmd+Shift+R}}) ile zorla yenileyin; Cloudflare kullanıyorsanız **Çıktı & Yayın → Önbelleği Şimdi Temizle** düğmesine basın.',
              '**Yayınla "Sunucu HATASI" veriyor (SSH kullanıcısı veya {{rsync kod 11}}):** **Çıktı & Yayın → Kamusal Otomasyon Ayarları (otomasyon-ayarlari.json)** içindeki **SSH Kullanıcısı** ({{' + sshUser + '}}) ve **Sunucu Web Kökü** ({{' + webRoot + '}}) değerlerini kontrol edin; sunucuda hedef dizin yoksa {{mkdir -p ' + webRoot + '}} çalıştırın.',
              '**Sunucu güncelleniyor ama GitHub {{without \'workflow\' scope}} ile reddediyor:** Fine-Grained PAT izinlerine **Workflows → Read and write** ekleyip **Hassas Bilgiler** sekmesinden yeniden enjekte edin.',
              '**Canlı sitede e-postaya tıklayınca "Email Protection / You must enable Javascript" çıkıyor:** Cloudflare varsayılan olarak **Email Address Obfuscation** açar ve {{index.html}} ({{#iletisim}}) içindeki {{mailto:}} bağlantısını Zero-JS {{script-src \'none\'}} politikası altında bozar. Bölüm 15.1’deki gibi kapatıp **Önbelleği Şimdi Temizle** çalıştırın.'
            ]
          }
        ]
      },
      {
        id: 'sunucu-mimarisi',
        title: '9. Kendi Sunucusunda Barındırma Mimarisi (Debian 13 • 512 MB RAM)',
        blocks: [
          {
            type: 'p',
            text: 'Bu ve sonraki bölümler; editörün ürettiği tek aydınlık ve %100 Zero-JS statik siteyi **512 MB RAM Debian 13 (Trixie — ör. Rock Pi S D4)** kurulu, üzerinde başka alan adlarının da barındırılabildiği düşük kaynaklı tek bir sunucuda (veya ev internetine bağlı mini bilgisayarda), **Nginx + cloudflared (Cloudflare Tunnel)** ile sıfırdan canlıya almak içindir.'
          },
          {
            type: 'note',
            tone: 'info',
            text: '**Açık kaynak ve satıcı kilitsizliği notu:** {{cloudflared}} Apache-2.0 açık kaynak lisanslı bir istemcidir. Tüm HTML, CSS, SVG ve görselleriniz kendi sunucunuzda kalır; site içinde izleyici veya satıcı kilidi yoktur. İleride Cloudflare kullanmadan doğrudan yayın yapmak isterseniz aynı Nginx bloğunu {{listen 80;}} ve Let’s Encrypt sertifikası ile bağımsız sunucuya doğrudan uyarlayabilirsiniz.'
          },
          {
            type: 'step',
            title: 'İstek akışı (Dış dünyaya 80/443 portu açmadan güvenli yayın)'
          },
          {
            type: 'code',
            label: 'İstek ve ağ akışı şeması',
            lang: 'text',
            content: [
              'Ziyaretçi (HTTPS)',
              '  -> Cloudflare Edge (TLS şifrelemesi, Always Use HTTPS, Edge Cache — Bölüm 15)',
              '  -> cloudflared (systemd servisi; ingress hostname -> http://127.0.0.1:80, Host başlığı korunur)',
              '  -> Yerel Nginx (127.0.0.1:80 üzerinde çoklu server_name ayrımı)',
              '  -> ' + webRoot + ' (' + domain + ')',
              '     ve diğer siteler: /var/www/<diger-alan-adi>/html'
            ].join('\n')
          },
          {
            type: 'note',
            tone: 'info',
            text: '{{cloudflared}} sunucudan dışarıya doğru şifreli tünel bağlantısı açtığı için güvenlik duvarında dış dünyaya 80 veya 443 portunu açmanız ve modemde port yönlendirmesi yapmanız gerekmez; Bölüm 15’teki Edge Cache kuralıyla ziyaretçi trafiği ev/sunucu upload kapasitenizi neredeyse hiç tüketmez.'
          },
          {
            type: 'step',
            title: 'Ön koşullar ve yer tutucular'
          },
          {
            type: 'list',
            ordered: false,
            items: [
              '**Debian 13 (Trixie)** kurulu sunucu ve SSH bağlantısı (örnek komutlarda aktif SSH kullanıcısı {{' + sshUser + '}} ve {{' + sshHost + '}} kullanılmıştır; sunucuda doğrudan {{root}} ile oturum açıyorsanız {{sudo}} gerekmez, {{yayinci}} gibi sınırlı kullanıcı kullanıyorsanız **Kamusal Otomasyon Ayarları → SSH Kullanıcısı** alanını aynı kullanıcıya eşitleyin).',
              'Cloudflare hesabında yönetilen alan adınız ({{' + domain + '}} ve isteğe bağlı diğer alan adları).',
              'Yerel bilgisayarınızda {{rsync}} ve {{ssh}} araçları (Windows için WSL veya Git Bash).'
            ]
          }
        ]
      },
      {
        id: 'sistem-hazirligi',
        title: '10. Debian 13 (Trixie) Sistem Güncelleme ve Temel Paketler',
        blocks: [
          {
            type: 'p',
            text: 'Sunucuya SSH ile bağlanın, Debian 13 ({{trixie}}) sürümünü doğrulayın ve Nginx ile dosya aktarımı için temel paketleri kurun:'
          },
          {
            type: 'code',
            label: 'Debian 13 (trixie) sürüm doğrulaması (Sunucu)',
            lang: 'bash',
            content: "grep -E '^(PRETTY_NAME|VERSION_CODENAME)=' /etc/os-release"
          },
          {
            type: 'code',
            label: 'Paket güncelleme ve temel kurulum (Sunucu)',
            lang: 'bash',
            content: [
              'sudo apt update && sudo apt upgrade -y',
              'sudo apt install -y nginx curl ca-certificates gnupg rsync unzip'
            ].join('\n')
          },
          {
            type: 'code',
            label: 'Nginx servisini etkinleştirme ve doğrulama (Sunucu)',
            lang: 'bash',
            content: [
              'sudo systemctl enable --now nginx',
              'sudo systemctl status nginx --no-pager',
              'nginx -v'
            ].join('\n')
          },
          {
            type: 'note',
            tone: 'info',
            text: 'Sunucunuzda Nginx zaten kuruluysa ve başka siteler çalışıyorsa bu adımlar mevcut sanal sunucu yapılandırmalarınıza dokunmaz.'
          }
        ]
      },
      {
        id: 'dizin-ve-aktarim',
        title: '11. İzole Web Kökü, SSH/rsync (Kod 11 Önlemi) ve Dosya Aktarımı',
        blocks: [
          {
            type: 'p',
            text: 'Aynı sunucuda barındırılan diğer alan adlarının dosyalarıyla karışmaması için her alan adına ayrı ve izole bir web kökü açın (**ilk "Yayınla" öncesi zorunludur**, aksi halde {{rsync kod 11 — mkdir ".../html" failed: No such file or directory}} hatası alırsınız):'
          },
          {
            type: 'code',
            label: 'İzole web kökünü oluşturma ve dosya izinleri (Sunucu)',
            lang: 'bash',
            content: [
              '# SSH kullanıcınıza göre "' + sshUser + '" değerini doğrulayın (root oturumunda sudo gerekmez):',
              'sudo mkdir -p ' + webRoot,
              'sudo chown -R ' + sshUser + ':www-data /var/www/' + domain,
              'sudo find /var/www/' + domain + ' -type d -exec chmod 755 {} +',
              'sudo find /var/www/' + domain + ' -type f -exec chmod 644 {} +',
              'ls -la /var/www/' + domain
            ].join('\n')
          },
          {
            type: 'step',
            title: 'Yöntem A — Editörde tek tık "Yayınla" veya terminalden ./yayinla.sh (Önerilen)'
          },
          {
            type: 'p',
            text: 'Bölüm 5–6’daki **Hassas Bilgiler** enjeksiyonunu bir kez yaptıktan sonra editördeki **Yayınla** düğmesine basmanız yeterlidir. Terminalden çalıştırmak isterseniz {{./yayinla.sh}} betiği de aynı güvenlik kapısı + Zero-JS doğrulama + {{rsync}} + Cloudflare Purge + sürüm numaralı GitHub senkronunu yürütür:'
          },
          {
            type: 'code',
            label: 'Terminalden deneme (-n) ve gerçek yayın (Yerel Bilgisayar)',
            lang: 'bash',
            content: [
              '# 1) Deneme (-n): hiçbir dosyayı değiştirmeden etkilenecek yolları önizler',
              './yayinla.sh -n ' + sshUser + '@' + sshHost + ':' + webRoot,
              '# 2) Gerçek aktarım + Cloudflare Purge + sürüm numaralı GitHub senkronu',
              './yayinla.sh ' + sshUser + '@' + sshHost + ':' + webRoot
            ].join('\n')
          },
          {
            type: 'note',
            tone: 'warn',
            text: '{{--delete}} bayrağı yalnızca hedef dizindeki silinmiş eski dosyaları temizler. Hedef yol her zaman bu sitenin izole {{html/}} klasörü ({{' + webRoot + '}}) olmalı; asla {{/var/www/}} kökünü veya başka bir sitenin dizinini hedef göstermeyin.'
          },
          {
            type: 'step',
            title: 'Yöntem B — .zip paketi + scp ile aktarım (Alternatif)'
          },
          {
            type: 'code',
            label: 'Arşivi kopyalama ve izole köke açma (Yerel -> Sunucu)',
            lang: 'bash',
            content: [
              '# Yerel bilgisayarda:',
              'scp ./' + zipName + ' ' + sshUser + '@' + sshHost + ':/tmp/',
              '# Sunucuda:',
              'rm -rf ' + tmpDir + ' && mkdir -p ' + tmpDir,
              'unzip -q /tmp/' + zipName + ' -d ' + tmpDir,
              'rsync -av --delete --chmod=D755,F644 ' + tmpDir + '/ ' + webRoot + '/',
              'rm -rf ' + tmpDir + ' /tmp/' + zipName
            ].join('\n')
          },
          {
            type: 'code',
            label: 'Sunucuda Zero-JS doğrulaması (Sunucu)',
            lang: 'bash',
            content: [
              'find ' + webRoot + ' -name \'*.js\' | wc -l',
              'grep -rIil \'<script\' ' + webRoot + ' || echo \'Zero-JS: <script> yok\''
            ].join('\n')
          }
        ]
      },
      {
        id: 'nginx',
        title: '12. 512 MB RAM Destekli Nginx ve Çoklu Alan Adı Sanal Sunucu',
        blocks: [
          {
            type: 'p',
            text: 'Rock Pi S D4 gibi **512 MB RAM** sunucularda Nginx bellek ayak izini küçük tutmak ve alan adınızı sıkı Zero-JS güvenlik başlıklarıyla sunmak için aşağıdaki **kendi kendine yeterli** komutları doğrudan sunucu terminalinde çalıştırın (içerik repodaki {{deploy/debian13/nginx-512mb.conf}} ve {{deploy/debian13/nginx-site.conf.template}} şablonlarıyla birebir uyumludur).'
          },
          {
            type: 'note',
            tone: 'warn',
            text: '**Depo dosyası uyarısı:** {{deploy/debian13/}} klasörü yerel bilgisayarınızdaki proje deposundadır; sunucuda depo klonu yoksa {{cp deploy/debian13/...}} komutları {{No such file or directory}} hatası verir. Aşağıdaki {{tee}} blokları hiçbir şablon dosyasına ihtiyaç duymadan sunucuda doğrudan çalışır ve Debian 13’ün stok {{/etc/nginx/nginx.conf}} dosyasındaki {{sendfile}}/{{tcp_nopush}}/{{gzip}}/{{server_tokens}} satırlarıyla çakışmaz.'
          },
          {
            type: 'code',
            label: '512 MB RAM için çakışmasız Nginx ayarı (deploy/debian13/nginx-512mb.conf ile birebir — Sunucu)',
            lang: 'bash',
            content: [
              'sudo tee /etc/nginx/conf.d/99-rockpis-512mb.conf >/dev/null <<\'EOF\'',
              'client_max_body_size 1m;',
              'keepalive_requests 100;',
              '',
              'open_file_cache max=256 inactive=60s;',
              'open_file_cache_valid 60s;',
              'open_file_cache_min_uses 2;',
              'open_file_cache_errors on;',
              'EOF'
            ].join('\n')
          },
          {
            type: 'code',
            label: '/etc/nginx/sites-available/' + domain + ' oluşturma ve etkinleştirme (Sunucu)',
            lang: 'bash',
            content: [
              'sudo tee /etc/nginx/sites-available/' + domain + ' >/dev/null <<\'EOF\'',
              'server {',
              '    listen 127.0.0.1:80;',
              '    server_name ' + domain + ' ' + www + ';',
              '    root ' + webRoot + ';',
              '    index index.html;',
              '    charset utf-8;',
              '    charset_types text/css text/plain text/xml application/xml image/svg+xml;',
              '    server_tokens off;',
              '    etag on;',
              '    access_log /var/log/nginx/' + logPrefix + '.access.log;',
              '    error_log  /var/log/nginx/' + logPrefix + '.error.log warn;',
              '    add_header Content-Security-Policy "default-src \'none\'; script-src \'none\'; style-src \'self\'; img-src \'self\' data:; media-src \'self\' data:; base-uri \'self\'; form-action \'none\'; frame-ancestors \'none\'; object-src \'none\';" always;',
              '    add_header X-Content-Type-Options "nosniff" always;',
              '    add_header Referrer-Policy "no-referrer" always;',
              '    location ~ /\\. { deny all; }',
              '    error_page 404 /404.html;',
              '    location = /404.html {',
              '        internal;',
              '        add_header Cache-Control "no-store" always;',
              '        add_header Content-Security-Policy "default-src \'none\'; script-src \'none\'; style-src \'self\'; img-src \'self\' data:; media-src \'self\' data:; base-uri \'self\'; form-action \'none\'; frame-ancestors \'none\'; object-src \'none\';" always;',
              '        add_header X-Content-Type-Options "nosniff" always;',
              '        add_header Referrer-Policy "no-referrer" always;',
              '    }',
              '    location / { try_files $uri $uri/ =404; }',
              '    location ~* \\.(?:html|xml|txt)$ {',
              '        try_files $uri =404;',
              '        add_header Cache-Control "public, max-age=300" always;',
              '        add_header Content-Security-Policy "default-src \'none\'; script-src \'none\'; style-src \'self\'; img-src \'self\' data:; media-src \'self\' data:; base-uri \'self\'; form-action \'none\'; frame-ancestors \'none\'; object-src \'none\';" always;',
              '        add_header X-Content-Type-Options "nosniff" always;',
              '        add_header Referrer-Policy "no-referrer" always;',
              '    }',
              '    location ^~ /assets/ {',
              '        try_files $uri =404;',
              '        access_log off;',
              '        add_header Cache-Control "public, max-age=86400, immutable" always;',
              '        add_header Content-Security-Policy "default-src \'none\'; script-src \'none\'; style-src \'self\'; img-src \'self\' data:; media-src \'self\' data:; base-uri \'self\'; form-action \'none\'; frame-ancestors \'none\'; object-src \'none\';" always;',
              '        add_header X-Content-Type-Options "nosniff" always;',
              '        add_header Referrer-Policy "no-referrer" always;',
              '        location ~* \\.pdf$ {',
              '            try_files $uri =404;',
              '            access_log off;',
              '            add_header Cache-Control "public, max-age=86400, immutable" always;',
              '            add_header Content-Security-Policy "default-src \'self\'; script-src \'none\'; object-src \'self\'; frame-ancestors \'none\'; base-uri \'self\'; form-action \'none\';" always;',
              '            add_header X-Content-Type-Options "nosniff" always;',
              '            add_header Referrer-Policy "no-referrer" always;',
              '        }',
              '    }',
              '}',
              'EOF',
              'sudo ln -sf /etc/nginx/sites-available/' + domain + ' /etc/nginx/sites-enabled/' + domain,
              'sudo nginx -t && sudo systemctl reload nginx',
              'curl -I -H "Host: ' + domain + '" http://127.0.0.1'
            ].join('\n')
          },
          {
            type: 'note',
            tone: 'warn',
            text: '**Çoklu site listen, duplicate directive ve yönlendirme kuralı:** (1) Tünelle sunulan tüm Nginx site blokları **aynı** {{listen}} satırını ({{listen 127.0.0.1:80;}} veya {{listen 80;}}) paylaşmalıdır; aksi halde {{server_name}} ayrımı bozulabilir. (2) {{nginx -t}} çıktısında {{"server_tokens" / "sendfile" / "gzip" directive is duplicate}} görürseniz ilgili satır Debian 13’ün ana {{/etc/nginx/nginx.conf}} dosyasında zaten tanımlıdır; {{/etc/nginx/conf.d/99-rockpis-512mb.conf}} içinden kaldırıp yukarıdaki çakışmasız içeriği yazın. (3) Yerel Nginx bloğuna **kesinlikle {{return 301 https://...}} eklemeyin** (HTTP → HTTPS yönlendirmesi Bölüm 14’te Cloudflare kenarında yapılır).'
          }
        ]
      },
      {
        id: 'cloudflared-kurulum',
        title: '13. Debian 13\'te Resmi Depodan cloudflared Kurulumu (deb822)',
        blocks: [
          {
            type: 'p',
            text: 'Debian 13 ({{trixie}}) üzerinde eski {{apt-key}} komutunu kullanmadan, imza anahtarını yalnızca Cloudflare deposuna yetkilendiren {{Signed-By}} ve modern **deb822** ({{.sources}}) biçimiyle sürümden bağımsız ({{Suites: any}}) resmi {{cloudflared}} paketini kurun:'
          },
          {
            type: 'code',
            label: 'Resmi Cloudflare APT deposu (deb822) ve cloudflared kurulumu (Sunucu)',
            lang: 'bash',
            content: [
              'sudo mkdir -p --mode=0755 /usr/share/keyrings',
              'curl -fsSL https://pkg.cloudflare.com/cloudflare-main.gpg | sudo tee /usr/share/keyrings/cloudflare-main.gpg >/dev/null',
              'sudo tee /etc/apt/sources.list.d/cloudflared.sources >/dev/null <<\'EOF\'',
              'Types: deb',
              'URIs: https://pkg.cloudflare.com/cloudflared',
              'Suites: any',
              'Components: main',
              'Signed-By: /usr/share/keyrings/cloudflare-main.gpg',
              'EOF',
              'sudo apt update && sudo apt install -y cloudflared',
              'cloudflared --version'
            ].join('\n')
          }
        ]
      },
      {
        id: 'cloudflared-tunel',
        title: '14. Cloudflared Tüneli, Çoklu Alan Adı Ingress, 512 MB RAM Limiti ve HTTPS',
        blocks: [
          {
            type: 'note',
            tone: 'warn',
            text: '**Yer tutucu ({{<TUNEL_UUID>}}) Bash yönlendirme tuzağı uyarısı:** {{TUNEL_UUID}} değeri oluşturduğunuz tünele özel uzun kimliktir (ör. {{ebfd1a75-92ca-4535-...}}). Komutlara asla köşeli parantezle {{<TUNEL_UUID>}} yazmayın; Bash {{<}} işaretini girdi dosyası yönlendirmesi sanıp {{-bash: TUNEL_UUID: No such file or directory}} hatası verir. Aşağıdaki komutlar gerçek kimliği {{~/.cloudflared/*.json}} dosyasından güvenli biçimde otomatik okur.'
          },
          {
            type: 'code',
            label: '1) Oturum açma, tünel oluşturma ve dinamik TUNEL_UUID ile kimlik kilitleme (Sunucu)',
            lang: 'bash',
            content: [
              'cloudflared tunnel login',
              'cloudflared tunnel create ' + tunnelName,
              '# Oluşan tünelin gerçek kimliğini görün ve TUNEL_UUID değişkenine güvenli biçimde alın:',
              'cloudflared tunnel list',
              'ls -la ~/.cloudflared/*.json',
              'TUNEL_UUID=$(basename "$(ls -1t ~/.cloudflared/*.json | head -n1)" .json)',
              'echo "Aktif TUNEL_UUID: $TUNEL_UUID"',
              'sudo mkdir -p /etc/cloudflared',
              'sudo cp ~/.cloudflared/"$TUNEL_UUID".json /etc/cloudflared/',
              'sudo chown root:root /etc/cloudflared/"$TUNEL_UUID".json',
              'sudo chmod 600 /etc/cloudflared/"$TUNEL_UUID".json'
            ].join('\n')
          },
          {
            type: 'code',
            label: '2) /etc/cloudflared/config.yml oluşturma (Çoklu alan adı ingress — Sunucu)',
            lang: 'bash',
            content: [
              'sudo tee /etc/cloudflared/config.yml >/dev/null <<EOF',
              'tunnel: $TUNEL_UUID',
              'credentials-file: /etc/cloudflared/$TUNEL_UUID.json',
              '',
              'ingress:',
              '  - hostname: ' + domain,
              '    service: http://127.0.0.1:80',
              '  - hostname: ' + www,
              '    service: http://127.0.0.1:80',
              '  # Aynı sunucuda başka alan adlarınız varsa buraya ek hostname satırları ekleyebilirsiniz:',
              '  # - hostname: diger-site.org',
              '  #   service: http://127.0.0.1:80',
              '  - service: http_status:404',
              'EOF'
            ].join('\n')
          },
          {
            type: 'code',
            label: '3) DNS yönlendirme (--overwrite-dns), ingress doğrulama, 512 MB RAM drop-in ve systemd servisi (Sunucu)',
            lang: 'bash',
            content: [
              '# Alan adında önceden A/AAAA/CNAME kaydı varsa code: 1003 almamak için --overwrite-dns kullanın:',
              'cloudflared tunnel route dns --overwrite-dns ' + tunnelName + ' ' + domain,
              'cloudflared tunnel route dns --overwrite-dns ' + tunnelName + ' ' + www,
              'sudo cloudflared tunnel --config /etc/cloudflared/config.yml ingress validate',
              'sudo cloudflared service install',
              '# deploy/debian13/cloudflared-512mb.conf ile birebir uyumlu 512 MB RAM systemd drop-in:',
              'sudo mkdir -p /etc/systemd/system/cloudflared.service.d',
              'sudo tee /etc/systemd/system/cloudflared.service.d/512mb-limit.conf >/dev/null <<\'EOF\'',
              '[Service]',
              'Environment="GOMEMLIMIT=96MiB"',
              'Environment="GOGC=50"',
              'MemoryHigh=112M',
              'MemoryMax=140M',
              'MemorySwapMax=64M',
              'TasksMax=64',
              'Nice=5',
              'EOF',
              'sudo systemctl daemon-reload',
              'sudo systemctl enable --now cloudflared',
              'sudo systemctl status cloudflared --no-pager'
            ].join('\n')
          },
          {
            type: 'step',
            title: 'Aynı sunucuda 2. veya ek alan adı ekleme (Tek tünel paylaşımı ve cert.pem tuzağı)'
          },
          {
            type: 'note',
            tone: 'warn',
            text: '**Çoklu site ve {{cert.pem}} uyarısı:** (1) 512 MB RAM sunucuda ikinci bir site için yeni tünel/servis açmayın ve mevcut {{/etc/cloudflared/config.yml}} dosyasını yeni tünel UUID’siyle **ezmeyin**; aksi halde ilk site **Error 1033 / 530** ile yayından düşer. Tek bir aktif tünel birden fazla Cloudflare alan adına aynı anda hizmet verir. (2) {{cloudflared tunnel login}} ile alınan {{~/.cloudflared/cert.pem}} yalnızca **tek bir alan adına (zone)** yetkilidir; eski {{cert.pem}} dururken başka alan adı için {{route dns}} çalıştırırsanız {{cloudflared}} yeni alan adını eski bölgenin alt alan adı sanıp {{<yeni-alan>.<eski-alan>}} şeklinde yanlış CNAME kaydı oluşturur.'
          },
          {
            type: 'code',
            label: 'Mevcut tek tünele ek alan adı bağlama (Yer tutucusuz, cert.pem yenilemeli — Sunucu)',
            lang: 'bash',
            content: [
              '# 1) Mevcut /etc/cloudflared/config.yml içindeki ingress: listesine ' + domain + ' ve ' + www + ' satırlarını',
              '#    eski siteleri SİLMEDEN ekleyin, ardından doğrulayıp servisi yenileyin:',
              'sudo cloudflared tunnel --config /etc/cloudflared/config.yml ingress validate',
              'sudo systemctl restart cloudflared',
              '# 2) CLI ile route dns kullanacaksanız önce eski cert.pem dosyasını yedekleyip yeni alan adını seçerek oturum açın:',
              'mv ~/.cloudflared/cert.pem ~/.cloudflared/cert-yedek.pem',
              'cloudflared tunnel login',
              '# 3) Köşeli parantez (<...>) yazmadan aktif tünel UUID değerini config.yml içinden otomatik okuyup DNS ekleyin:',
              'MEVCUT_TUNEL_UUID=$(awk \'/^tunnel:/ {gsub(/["\\x27\\r]/, "", $2); print $2; exit}\' /etc/cloudflared/config.yml)',
              'echo "Aktif Tünel UUID: $MEVCUT_TUNEL_UUID"',
              '[ -n "$MEVCUT_TUNEL_UUID" ] && cloudflared tunnel route dns --overwrite-dns "$MEVCUT_TUNEL_UUID" ' + domain,
              '[ -n "$MEVCUT_TUNEL_UUID" ] && cloudflared tunnel route dns --overwrite-dns "$MEVCUT_TUNEL_UUID" ' + www
            ].join('\n')
          },
          {
            type: 'list',
            ordered: false,
            items: [
              '**Alternatif (Panelden manuel — {{cert.pem}} değiştirmeden):** Cloudflare panelinde yeni alan adınızın **DNS → Records** ekranında {{@}} ve {{www}} için **Type: CNAME**, **Target: {{<MEVCUT_TUNEL_UUID>.cfargotunnel.com}}** ve **Proxied (Turuncu Bulut)** olarak iki kayıt ekleyebilirsiniz.',
              '**Mavi (i) "CNAME flattening" bildirimi hata değildir:** Kök alan adı ({{' + domain + '}}) satırında Cloudflare’in gösterdiği *"CNAME records normally can not be on the zone apex. We use CNAME flattening to make it possible."* mesajı tamamen normal ve beklenen Tunnel davranışıdır. Sunucuda e-posta çalıştırmıyorsanız olası turuncu {{MX}} uyarısı da web sitenizi etkilemez.',
              '**Yanlış DNS kaydı ve fazladan tünel temizliği:** Önceden eski {{cert.pem}} ile {{' + domain + '.<eski-alan>}} şeklinde yanlış bir CNAME oluştuysa eski alan adının Cloudflare **DNS → Records** ekranından silin; kullanılmayan fazladan tünel açtıysanız {{cloudflared tunnel delete <gereksiz-tunel>}} ile kaldırın.'
            ]
          },
          {
            type: 'step',
            title: 'HTTP isteklerini otomatik HTTPS’ye yönlendirme (Cloudflare kenarı)'
          },
          {
            type: 'list',
            ordered: true,
            items: [
              'Cloudflare panelinde **' + domain + '** alan adınızı açın ve sol menüden **SSL/TLS → Edge Certificates** sayfasına girin.',
              '**Always Use HTTPS** anahtarını **Açık (ON)** yapın; hemen altındaki **Automatic HTTPS Rewrites** seçeneğini de **Açık (ON)** bırakabilirsiniz.',
              'Kanonik adreslerin ve {{sitemap.xml}} bağlantılarının tekil {{https://' + domain + '/...}} altında birleşmesi için **Rules → Redirect Rules** altından {{' + www + '}} → {{https://' + domain + '}} kalıcı **301** yönlendirmesi ekleyebilirsiniz.'
            ]
          },
          {
            type: 'note',
            tone: 'warn',
            text: '**Yönlendirme döngüsü uyarısı:** Yerel Nginx ({{127.0.0.1:80}}) yapılandırmasına **kesinlikle {{return 301 https://...}} eklemeyin!** {{cloudflared}} yerel Nginx’e HTTP üzerinden bağlandığı için Nginx’te HTTPS yönlendirmesi yapmak {{ERR_TOO_MANY_REDIRECTS}} sonsuz döngüsüne yol açar. HTTP → HTTPS yönlendirmesi yalnızca Cloudflare **SSL/TLS → Edge Certificates → Always Use HTTPS** üzerinden yapılmalıdır.'
          }
        ]
      },
      {
        id: 'edge-cache',
        title: '15. Cloudflare Edge Cache, Zero-JS Güvenlik Ayarları ve Otomatik Purge',
        blocks: [
          {
            type: 'p',
            text: 'Cloudflare varsayılan olarak HTML sayfalarını önbelleklemez ve Zero-JS sitemize harici betik enjekte eden bazı özelliklerle açık gelir. Hem sunucu/ev interneti upload tüketimini sıfıra yakın tutmak hem de %100 Zero-JS bütünlüğünü korumak için şu iki adımı uygulayın:'
          },
          {
            type: 'step',
            title: '15.1. Zero-JS (No-JS) Uyumlu Cloudflare Ayarları (Email Protection ve RUM Kapatma)'
          },
          {
            type: 'list',
            ordered: true,
            items: [
              '**Email Protection / Email Address Obfuscation → Kapalı (OFF):** Cloudflare varsayılan olarak HTML içindeki e-posta adreslerini {{/cdn-cgi/l/email-protection}} adresine çevirip {{email-decode.min.js}} betiğiyle tarayıcıda çözmeye çalışır. No-JS ({{script-src \'none\'}}) kuralımız nedeniyle ana sayfa {{index.html}} ({{#iletisim}}) şeridindeki {{mailto:}} bağlantısı *"Email Protection — You must enable Javascript"* hatasına düşer. Kapatmak için Cloudflare panelinde üst arama çubuğuna ({{Ctrl+K}} / {{⌘K}}) {{Email Address Obfuscation}} yazın veya sol menüden **Security → Settings** (bazı hesaplarda **WAF → Settings** → *Client-side abuse*, eski arayüzde **Scrape Shield**) ekranına girip **Email Address Obfuscation** anahtarını **Kapalı (OFF)** yapın.',
              '**Cloudflare RUM (Real User Monitoring / Web Analytics) → Kapalı (OFF) [No-JS Kuralı]:** Cloudflare RUM açık bırakıldığında her HTML sayfasının sonuna harici {{static.cloudflareinsights.com/beacon.min.js}} betiği otomatik enjekte edilir; bu hem **%100 Zero-JS / No-JS** kuralımızı ihlal eder hem de Nginx {{script-src \'none\'}} CSP başlığı nedeniyle tarayıcı konsolunda CSP hatası üretir. Kapatmak için: (1) Hesap sol menüsünden **Analytics & Logs → Web Analytics → Manage site** ekranında **' + domain + '** için **Disable automatic setup** (otomatik JS enjeksiyonunu kapat) seçin veya siteyi Web Analytics’ten kaldırın; (2) Alan adı içinde **Speed → Observatory** / **Speed → Settings** (veya {{Ctrl+K}} → {{RUM}}) altında **Real User Monitoring (RUM)** kapalı olsun.',
              '**Rocket Loader → Kapalı (OFF):** Sol menüden **Speed → Optimization → Content Optimization** altında **Rocket Loader** kapalı olsun.',
              '**Değişiklik sonrası önbelleği temizleyin (Zorunlu):** Email Protection ve RUM kapatıldıktan hemen sonra editörden **Çıktı & Yayın → Önbelleği Şimdi Temizle** (veya Cloudflare panelinden **Caching → Configuration → Purge Everything**) çalıştırın; aksi halde kenar önbelleğindeki eski HTML’de {{/cdn-cgi/l/email-protection}} veya {{beacon.min.js}} kalıntısı görünmeye devam eder.'
            ]
          },
          {
            type: 'step',
            title: '15.2. Upload Tüketimini Sıfıra Yakın Tutma (Edge Cache Rules & API Token)'
          },
          {
            type: 'list',
            ordered: true,
            items: [
              '**Cache Rules → Create rule:** {{All incoming requests}} için **Cache eligibility: Eligible for cache** seçin.',
              '**Edge TTL:** {{Ignore cache-control header and use this TTL}} seçeneğini **1 day** veya **1 week** yapın; **Browser TTL** ayarını {{Respect origin TTL}} bırakıp **Deploy** deyin.',
              '**En az ayrıcalıklı API Token:** Cloudflare **My Profile → API Tokens → Create Token** ekranında **Policies → Start from scratch (Custom) → Start with a Zone policy** yolundan yalnızca **Cache Purge → Purge** izni taşıyan ve sadece **Include → Specific zone → ' + domain + '** bölgesine sınırlı token oluşturup editörün **Hassas Bilgiler** sekmesinden {{otomasyon-ayarlari.yerel.json}} dosyanıza enjekte edin ({{sensitive.cloudflare.zoneId}} + {{sensitive.cloudflare.apiToken}}).',
              '**Otomatik temizleme:** Artık editörde **Yayınla** veya {{./yayinla.sh}} çalıştırdığınızda (ya da **Çıktı & Yayın → Önbelleği Şimdi Temizle** düğmesine bastığınızda) **Purge Everything** otomatik çalışır. **Son Hal Test** ise varsayılan olarak ({{autoPurgeOnExport: false}}) yalnızca yerel test üretir; canlı Cloudflare önbelleğine dokunmaz.'
            ]
          },
          {
            type: 'code',
            label: 'Kenar önbelleği (HIT) ve Zero-JS (Email Protection / RUM enjeksiyonsuz) doğrulaması',
            lang: 'bash',
            content: [
              'python3 cloudflare_purge.py --status',
              'curl -sI https://' + domain + '/ | grep -iE \'^(cf-cache-status|age|cache-control):\'',
              '# Canlı HTML\'de Email Protection veya RUM (beacon.min.js) enjeksiyonu olmadığını doğrula:',
              'curl -s https://' + domain + '/ | grep -iE \'email-protection|email-decode|cloudflareinsights|beacon\\.min\\.js|<script\' || echo \'Zero-JS Temiz: Cloudflare JS enjeksiyonu yok\''
            ].join('\n')
          }
        ]
      },
      {
        id: 'dogrulama-ve-github-sync',
        title: '16. Canlı Doğrulama, İleri Sorun Giderme ve Sunucu GitHub Sync (site-github-sync@)',
        blocks: [
          {
            type: 'step',
            title: '16.1. Canlı Nginx, Tünel ve HTTPS Doğrulama Komutları'
          },
          {
            type: 'code',
            label: 'Yerel Nginx, HTTP->HTTPS yönlendirme, canlı HTTPS ve servis günlüğü doğrulaması',
            lang: 'bash',
            content: [
              'curl -I -H "Host: ' + domain + '" http://127.0.0.1',
              'curl -I http://' + domain,
              'curl -I https://' + domain,
              'curl -I https://' + www,
              'curl -s https://' + domain + '/robots.txt',
              'sudo journalctl -u cloudflared -n 50 --no-pager',
              'sudo tail -n 50 /var/log/nginx/' + logPrefix + '.error.log'
            ].join('\n')
          },
          {
            type: 'step',
            title: '16.2. Belirti-Tabanlı İleri Sorun Giderme Matrisi'
          },
          {
            type: 'list',
            ordered: false,
            items: [
              '**502 Bad Gateway / Error 1033 / 530:** Tünel veya Nginx durmuştur ya da aynı sunucuya 2. site eklenirken {{/etc/cloudflared/config.yml}} başka bir tünel UUID’siyle ezilmiştir. {{sudo systemctl status cloudflared nginx}} çıktısını ve tüm sitelerin DNS kayıtlarının {{/etc/cloudflared/config.yml}} içindeki **aynı aktif tünele** yönlendiğini doğrulayın.',
              '**Cloudflare 404 yanıtı:** Alan adı {{/etc/cloudflared/config.yml}} içindeki {{ingress}} listesinde tanımlı değildir; {{sudo cloudflared tunnel --config /etc/cloudflared/config.yml ingress validate}} ile doğrulayın.',
              '**403 Forbidden:** Web kökü izinleri eksiktir; {{namei -l ' + webRoot + '/index.html}} ile yol izinlerini kontrol edin (dizinler {{755}}, dosyalar {{644}} olmalıdır).',
              '**{{nginx -t}} → {{"server_tokens" / "sendfile" / "gzip" directive is duplicate}}:** Debian 13’ün ana {{/etc/nginx/nginx.conf}} dosyasındaki direktif {{/etc/nginx/conf.d/99-rockpis-512mb.conf}} içinde tekrarlanmıştır; Bölüm 12’deki çakışmasız içeriği yazıp tekrar test edin.',
              '**{{-bash: TUNEL_UUID: No such file or directory}} veya {{-bash: MEVCUT_TUNEL_UUID: No such file or directory}}:** Komutta köşeli parantezle {{<TUNEL_UUID>}} / {{<MEVCUT_TUNEL_UUID>}} bırakılmıştır; Bölüm 14’teki gibi dinamik {{$TUNEL_UUID}} veya {{awk}} ile okunan {{$MEVCUT_TUNEL_UUID}} değişkenini kullanın.',
              '**{{cloudflared tunnel route dns}} çıktısında {{<yeni-alan>.<eski-alan>}} yazıyor:** {{~/.cloudflared/cert.pem}} eski alan adına aittir. Eski {{cert.pem}} dosyasını yedekleyip yeni alan adını seçerek {{cloudflared tunnel login}} çalıştırın (veya Cloudflare panelinden manuel {{CNAME → <MEVCUT_TUNEL_UUID>.cfargotunnel.com}} ekleyin) ve eski alan adının DNS listesindeki yanlış kaydı silin.',
              '**Cloudflare DNS ekranında mavi (i) "CNAME flattening" uyarısı görünüyor:** Bu bir hata değildir; kök alan adında ({{' + domain + '}}) Tunnel CNAME kullanabilmek için Cloudflare’in standart ve doğru davranışıdır.',
              '**{{cloudflared tunnel route dns}} → {{code: 1003}} (record already exists):** Alan adında eski A/AAAA/CNAME kaydı vardır; komuta {{--overwrite-dns}} ekleyin veya Cloudflare **DNS → Records** ekranından eski kaydı silip yeniden çalıştırın.',
              '**{{rsync kod 11}} (No such file or directory) veya SSH yetki hatası:** Sunucuda {{mkdir -p ' + webRoot + '}} ile dizini oluşturun; **Çıktı & Yayın → Kamusal Otomasyon Ayarları** içindeki **SSH Kullanıcısı**nı ({{' + sshUser + '}}) sunucudaki gerçek kullanıcıyla eşitleyin.',
              '**{{index.html}} ({{#iletisim}}) e-posta bağlantısı "Email Protection / You must enable Javascript" açıyor:** Bölüm 15.1 uyarınca Cloudflare’de **Security → Settings** (veya {{Ctrl+K}} → {{Email Address Obfuscation}}) üzerinden **Email Address Obfuscation: OFF** yapın ve **Purge Everything** çalıştırın.',
              '**Tarayıcı konsolunda {{static.cloudflareinsights.com/beacon.min.js}} CSP engeli veya canlı HTML’de {{<script>}} görünüyor:** Cloudflare **Web Analytics / Real User Monitoring (RUM)** otomatik JS enjeksiyonu açıktır ve No-JS ({{script-src \'none\'}}) kuralıyla çakışır. Bölüm 15.1 uyarınca **Analytics & Logs → Web Analytics → Manage site → Disable automatic setup** ve **RUM: OFF** yapıp **Purge Everything** çalıştırın.',
              '**ERR_TOO_MANY_REDIRECTS (Sonsuz yönlendirme):** Yerel Nginx bloğuna {{return 301 https://...}} eklenmiş olabilir; Nginx’ten kaldırıp yalnızca Cloudflare **SSL/TLS → Edge Certificates → Always Use HTTPS** kullanın.',
              '**cf-cache-status: DYNAMIC:** Bölüm 15.2’deki Cache Rule kuralında **Eligible for cache** ve **Ignore cache-control header** seçeneklerinin etkinleştirildiğini doğrulayın.'
            ]
          },
          {
            type: 'step',
            title: '16.3. GitHub İlk Push Notları: PAT Workflow İzni ve Dil Yüzdelik Çubuğu'
          },
          {
            type: 'list',
            ordered: false,
            items: [
              '**Fine-Grained PAT {{without \'workflow\' scope}} hatası:** Depo {{.github/workflows/ci.yml}} ve {{release.yml}} içerdiğinden ilk tam kapsamlı gönderimde (ve iş akışı dosyaları değiştiğinde) GitHub PAT üzerinde **Contents → Read and write** yanında **Workflows → Read and write** izni de açık olmalıdır.',
              '**GitHub "Languages" (yazılım dilleri) yüzdelik çubuğu hemen görünmüyorsa:** İlk yükleme sonrası GitHub’ın **Linguist** dil analizi arka planda asenkron çalışır ve yüzdelik çubuk genellikle **1–5 dakika** içinde sayfayı yenilediğinizde görünür. Ayrıca {{.gitattributes}} içindeki {{son-hal/** linguist-generated=true}} kuralı, derlenen statik çıktıların depo dil oranını yapay olarak şişirmemesi için bilinçli olarak tanımlıdır.'
            ]
          },
          {
            type: 'step',
            title: '16.4. Debian 13 Sunucuda İsteğe Bağlı site-github-sync@ Şablon Servisi (Tek Yazıcı Kuralı)'
          },
          {
            type: 'p',
            text: 'Yerel bilgisayarınızdaki editörden **Yayınla** ({{public.githubSync.mode: "project"}}, {{main}} dalı) kullanıyorsanız bu adım zorunlu değildir. Sunucudaki {{' + webRoot + '}} klasörünü izleyen şablon servisi ({{site-github-sync@' + domain + '.path}} ve {{site-github-sync@' + domain + '.service}}, 512 MB RAM kotalı: {{MemoryHigh=64M}}, {{MemoryMax=96M}}) kurmak isterseniz, **Tek Yazıcı Kuralı** gereği yerel editörün {{main}} dalıyla çakışmaması için sunucuda ayrı {{static-site}} dalı kullanılır:'
          },
          {
            type: 'code',
            label: 'Debian 13 site-github-sync@ kurulumu ve 0600 ed25519 Deploy Key üretimi (Sunucu)',
            lang: 'bash',
            content: [
              'sudo bash deploy/debian13/kurulum-github-sync.sh ' + domain + ' ' + syncUser + ' "' + title + '"',
              'sudo cat /etc/static-sites/' + domain + '/github_deploy_ed25519.pub'
            ].join('\n')
          },
          {
            type: 'list',
            ordered: true,
            items: [
              'GitHub deponuzda **Settings → Deploy keys → Add deploy key** yolunu açın, {{github_deploy_ed25519.pub}} açık anahtarını yapıştırıp **Allow write access** kutucuğunu işaretleyin ({{kurulum-github-sync.sh}} resmi GitHub SHA256 parmak izlerini fail-closed doğrular ve alan adına özel {{site-github-sync@' + domain + '.service.d/override.conf}} drop-in dosyasını oluşturur).',
              'Sunucuda {{/etc/static-sites/' + domain + '/github-sync.env}} ({{chmod 600}}) dosyasında {{GITHUB_SYNC_ENABLED=true}}, {{GITHUB_SYNC_BRANCH=static-site}}, {{GITHUB_SYNC_REMOTE_URL=git@github.com:' + repoOwner + '/' + domain + '.git}} ve {{GITHUB_PUBLIC_REPO_URL=' + repoUrl + '}} değerlerini kaydedin.',
              'Yerel veya sunucu tarafında güvenlik denetimini, değişiklik günlüğünü ve API durumunu aşağıdaki komutlarla doğrulayın:'
            ]
          },
          {
            type: 'code',
            label: 'Güvenlik, değişiklik günlüğü ve GitHub senkron doğrulaması',
            lang: 'bash',
            content: [
              'python3 github_sync.py --audit-security',
              'python3 changelog_manager.py verify',
              'python3 publish_pipeline.py --status',
              'curl -s http://127.0.0.1:' + serverPort + '/api/github-sync/status | python3 -m json.tool'
            ].join('\n')
          }
        ]
      }
    ];
  }

  SBS.guides.buildPublishGuideContext = buildPublishGuideContext;
  SBS.guides.buildPublishGuideSections = buildPublishGuideSections;
});
