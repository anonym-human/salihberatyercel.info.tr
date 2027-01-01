/**
 * @fileoverview "Hassas Bilgiler" editör sayfası için proje genelinde kullanılan
 * tüm hassas yapılandırma alanlarının (3 kanal, 11 alan) tek doğruluk kaynaklı
 * şemasını, yer tutucularını ve ortak kılavuz kutucuğu (modal) için adım adım
 * temin & güvenlik kılavuzu bölümlerini üretir (`V9.29.1`).
 *
 * Yalnızca editör arayüz katmanında çalışır; dışa aktarılan Zero-JS statik site
 * dosyalarına kesinlikle sızmaz.
 */
/* [TESPİT EDİLEN SÜRÜM: V9.29.0] -> [DÜZELTİLEN SÜRÜM: V9.29.1]
 * [HATA NEDENİ] Canlı kurulum sırasında (1) Cloudflare yeni API Token ekranında eski "Create Custom Token" yerine "Start from scratch -> Start with a Zone policy" akışına geçilmiş, (2) GitHub Fine-Grained PAT rehberi `.github/workflows/*.yml` için gereken `Workflows: Read and write` iznini yasakladığı için ilk tam kapsamlı gönderim `without 'workflow' scope` hatasıyla reddedilmiş, (3) `serverDeploy` rehberi varsayılan `sshUser` (`yayinci`) yerine `root` veya farklı kullanıcı seçiminin "Çıktı & Yayın -> Kamusal Otomasyon Ayarlarını Düzenle" panelinden yapılacağını ve ilk yayından önce sunucuda `mkdir -p` ile web kökünün açılması gerektiğini açıkça vurgulamamıştı.
 * [ÇÖZÜM VE ÖNLEM] `1.1 githubSync.token`, `2.2 cloudflare.apiToken`, `3.1 serverDeploy.sshHost` ve `3.2 serverDeploy.sshKeyPath` temin adımları ile güvenlik notları gerçek kurulum sürtünmelerini sıfırlayacak şekilde güncellendi (`V9.29.1`). */
/* [TESPİT EDİLEN SÜRÜM: V1.0.0] -> [DÜZELTİLEN SÜRÜM: V9.14.1]
 * (a) Hata ve Gerçek Hayat Etkisi: Hassas Bilgiler Kılavuzu içinde `cloudflare.apiToken` açıklaması V9.12.0 öncesi `Son Hal Test` otomatik purge davranışına atıf yapıyor; `genel-bakis` bölümünde ise kamusal şeffaflık ile kişisel veri/mahremiyet/güvenlik dengesi, editörün yerleşik denetim mekanizmaları (rozetler, Göster/Gizle, Kayıtlı değeri temizle, CSV/PII filtresi, Dry-Run) ve `BatchMode=yes`/yetki ayrımı ayrıntıları eksik kalıyordu.
 * (b) Uygulanan Çözüm: Tüm 11 alanın açıklamaları `automation_config.py`, `secrets-injector.js`, `tab-secrets.js` ve `contract.md` ile birebir doğrulandı; kamusal şeffaflık–mahremiyet dengesi ve gerçek denetim adımları netleştirildi (`V9.14.1`). */
window.SalihBeratStudio.registerModule('guides/secrets-guide-content', function (SBS) {
  'use strict';

  SBS.guides = SBS.guides || {};

  /**
   * Mevcut editör durumundan alan adı, depo bağlantısı ve web kökü bağlamını türetir;
   * başka platform/topluluklarca çatallandığında rehber metinleri otomatik uyarlanır.
   * @param {Object} [state] - Editör durum nesnesi
   * @returns {Object} Kılavuz bağlamı
   */
  function buildSecretsGuideContext(state) {
    const st = state || SBS.state || {};
    let domain = 'salihberatyercel.info.tr';
    try {
      if (SBS.generator && typeof SBS.generator.buildSiteRouteTable === 'function') {
        const rt = SBS.generator.buildSiteRouteTable(st);
        if (rt && rt.cleanDomain) domain = rt.cleanDomain;
      }
    } catch (e) {
      domain = 'salihberatyercel.info.tr';
    }
    const repoUrl = (st.about && st.about.sourceCode && st.about.sourceCode.repoUrl)
      ? String(st.about.sourceCode.repoUrl).trim()
      : 'https://github.com/salihberatyercel/salihberatyercel.info.tr';
    const webRoot = '/var/www/' + domain + '/html';
    const slugPrefix = domain.replace(/[^a-zA-Z0-9_-]/g, '').split('.')[0] || 'salihberatyercel';
    return {
      domain,
      repoUrl,
      webRoot,
      slugPrefix
    };
  }

  /**
   * `otomasyon-ayarlari.yerel.json` dosyasındaki `sensitive` şemasıyla birebir eşleşen
   * 3 kanal ve 11 hassas bilgi alanını, biçim kurallarını ve adım adım temin kılavuzunu döndürür.
   * @param {Object} ctx - buildSecretsGuideContext çıktısı
   * @returns {Array<Object>} Kanal grupları dizisi
   */
  function buildSecretsFieldGroups(ctx) {
    const domain = ctx.domain;
    const repoUrl = ctx.repoUrl;
    const webRoot = ctx.webRoot;
    const slugPrefix = ctx.slugPrefix;

    return [
      {
        id: 'githubSync',
        title: '1. GitHub Otomatik Senkronizasyon (Açık Kaynak Depo)',
        badge: 'sensitive.githubSync',
        description:
          'Üst çubuktaki "Yayınla" veya "GitHub ile Şimdi Eşitle" çalıştığında, açık kaynak kod ve kalıcı kent dosyalarını sürüm numaralı commit ile GitHub deponuza (' + repoUrl + ') aktarmak için kullanılır. HTTPS için Erişim Belirteci (PAT) VEYA SSH için Deploy Key yolundan yalnızca birini girmeniz yeterlidir.',
        fields: [
          {
            section: 'githubSync',
            key: 'token',
            dotPath: 'githubSync.token',
            presenceKey: 'hasGithubToken',
            inputId: 'secretField-githubSync-token',
            guideSectionId: 'githubSync-token',
            label: 'GitHub Erişim Belirteci (Fine-Grained PAT)',
            placeholder: 'github_pat_... (en az 12 karakter, boşluksuz)',
            formatHint: 'Boşluksuz Fine-Grained PAT; tek depoda Contents ve (.github/workflows/ için) Workflows Read & Write izni verilmelidir.',
            guide: {
              purpose:
                'Editörde "Yayınla" düğmesine bastığınızda güncellenen Salih Berat YERCEL açık kaynak proje dosyalarının, DEGISIKLIKLER.md günlüğünün ve son-hal/ çıktısının HTTPS üzerinden GitHub deposuna (' + repoUrl + ') otomatik gönderilmesini sağlar.',
              steps: [
                'GitHub hesabınıza giriş yapın; sağ üstteki profil simgenize tıklayıp **Settings** (Ayarlar) ekranını açın.',
                'Sol menünün en altından **Developer settings → Personal access tokens → Fine-grained tokens** yoluna girin.',
                '**Generate new token** düğmesine basın; belirtece anlaşılır bir ad (ör. {{sby-yayin}}) ve sınırlı bir geçerlilik süresi (ör. 90 gün) seçin.',
                '**Repository access** bölümünde kesinlikle **Only select repositories** seçeneğini işaretleyip yalnızca kendi açık kaynak deponuzu ({{' + domain + '}}) seçin.',
                '**Permissions → Repository permissions** altında **Contents → Read and write** (Metadata otomatik Read-only olur) ve ilk tam kapsamlı yüklemede ya da {{.github/workflows/}} dosyaları değiştiğinde GitHub’ın {{without \'workflow\' scope}} reddine takılmamak için **Workflows → Read and write** iznini verin; başka hesap/depo yetkisi açmayın.',
                '**Generate token** düğmesine basın, ekranda tek seferlik gösterilen {{github_pat_...}} değerini kopyalayıp yukarıdaki alana yapıştırın ve **Bilgileri enjekte et** düğmesine tıklayın.'
              ],
              format:
                'Genellikle {{github_pat_}} ile başlayan, boşluk ve satır sonu içermeyen en az 12 karakterlik tek satırlık belirteç.',
              securityNote:
                'Klasik sınırsız (classic repo) belirteç yerine mutlaka tek depoya kısıtlı Fine-Grained PAT kullanın. İlk tam kapsamlı gönderimde depo {{.github/workflows/ci.yml}} ve {{release.yml}} içerdiği için **Contents: Read and write** ile birlikte **Workflows: Read and write** gereklidir; ilk kurulumdan sonra workflow dosyalarını değiştirmeyecekseniz en az ayrıcalık için Workflows iznini sonradan kapatabilirsiniz (isteğe bağlı **Depo Korumasını Denetle** düğmesi rutin yayından ayrıdır ve ek Administration izni ister). Belirteç süresi dolduğunda aynı ekrandan yenileyip tekrar enjekte edebilirsiniz; asla ekran görüntüsü veya mesajla paylaşmayın.'
            }
          },
          {
            section: 'githubSync',
            key: 'sshKeyPath',
            dotPath: 'githubSync.sshKeyPath',
            presenceKey: 'hasGithubSshKeyPath',
            inputId: 'secretField-githubSync-sshKeyPath',
            guideSectionId: 'githubSync-sshKeyPath',
            label: 'GitHub SSH Deploy Key Dosya Yolu (İsteğe Bağlı — PAT Alternatifi)',
            placeholder: '/home/kullanici/.ssh/github_deploy_ed25519',
            formatHint: 'Proje klasörü DIŞINDA, chmod 600 izinli özel SSH anahtarının mutlak (/...) veya ~/... yolu.',
            guide: {
              purpose:
                'HTTPS belirteci (PAT) yerine parola/süre yönetimi gerektirmeyen SSH protokolüyle GitHub deposuna push yapmak isteyen gönüllü editörler veya Debian 13 sunucular içindir.',
              steps: [
                'Bilgisayarınızda proje klasörünün DIŞINDA yeni bir anahtar çifti üretin: {{ssh-keygen -t ed25519 -f ~/.ssh/' + slugPrefix + '_github_ed25519 -C "github-deploy"}}',
                'Özel anahtarın izinlerini kilitleyin: {{chmod 600 ~/.ssh/' + slugPrefix + '_github_ed25519}}',
                'Açık anahtarın içeriğini görüntüleyip kopyalayın: {{cat ~/.ssh/' + slugPrefix + '_github_ed25519.pub}}',
                'GitHub deponuzda **Settings → Deploy keys → Add deploy key** ekranını açın, açık anahtarı (.pub) yapıştırın ve **Allow write access** kutucuğunu işaretleyip kaydedin.',
                'Editördeki bu alana açık anahtarın değil, **özel anahtar dosyasının yolunu** (ör. {{~/.ssh/' + slugPrefix + '_github_ed25519}}) yazın; **Çıktı & Yayın → Kamusal Otomasyon Ayarlarını Düzenle** (veya {{otomasyon-ayarlari.json}}) içindeki {{remoteUrl}} değerinin de {{git@github.com:...}} biçiminde olduğundan emin olun.'
              ],
              format:
                'Mutlak ({{/home/...}}) veya ev dizini ({{~/.ssh/...}}) dosya yolu. Anahtarın içeriğini değil, dosya yolunu girin.',
              securityNote:
                'Özel anahtar dosyası kesinlikle bu proje klasörünün içine kopyalanmamalı ve dosya izni mutlaka {{chmod 600}} olmalıdır; sistem proje içi yolları güvenlik gereği reddeder. Otomasyon {{BatchMode=yes}} ile çalıştığı için anahtarı parolasız üretin veya parolalıysa {{ssh-agent}} ({{ssh-add}}) kullanın.'
            }
          },
          {
            section: 'githubSync',
            key: 'sshKnownHosts',
            dotPath: 'githubSync.sshKnownHosts',
            presenceKey: 'hasGithubSshKnownHosts',
            inputId: 'secretField-githubSync-sshKnownHosts',
            guideSectionId: 'githubSync-sshKnownHosts',
            label: 'GitHub SSH known_hosts Dosya Yolu (İsteğe Bağlı)',
            placeholder: '/home/kullanici/.ssh/known_hosts',
            formatHint: 'Yalnızca SSH Deploy Key kullanırken özel known_hosts dosyası belirtmek isterseniz doldurun.',
            guide: {
              purpose:
                'SSH üzerinden GitHub sunucusuna bağlanırken kimlik doğrulaması (ortadaki adam saldırısına karşı anahtar parmak izi kontrolü) için kullanılacak {{known_hosts}} dosyasını belirler.',
              steps: [
                'Standart olarak ev dizininizdeki {{~/.ssh/known_hosts}} dosyası yeterlidir; çoğu kullanıcı bu alanı boş bırakabilir.',
                'Özel bir dosya oluşturmak için terminalde çalıştırın: {{ssh-keyscan -t ed25519 github.com > ~/.ssh/github_known_hosts && chmod 644 ~/.ssh/github_known_hosts}}',
                'GitHub resmi SSH parmak izlerini docs.github.com sayfasıyla karşılaştırıp dosya yolunu bu alana girin.'
              ],
              format:
                'Proje klasörü dışında mutlak (/...) veya ~/... dosya yolu.',
              securityNote:
                'Boş bırakıldığında sistem varsayılan güvenli SSH doğrulamasını uygular; proje klasörü içindeki yollar kabul edilmez.'
            }
          }
        ]
      },
      {
        id: 'cloudflare',
        title: '2. Cloudflare Kenar Önbelleği (Otomatik Purge Everything)',
        badge: 'sensitive.cloudflare',
        description:
          'Site güncellendiğinde Cloudflare kenar sunucularındaki eski HTML önbelleğini otomatik temizler; ziyaretçiler yeni Salih Berat YERCEL dosyalarını beklemeden görür ve ev interneti/512 MB sunucu upload kapasitesi korunur. Cloudflare kullanmıyorsanız her iki alanı da boş bırakabilirsiniz.',
        fields: [
          {
            section: 'cloudflare',
            key: 'zoneId',
            dotPath: 'cloudflare.zoneId',
            presenceKey: 'hasCloudflareZoneId',
            inputId: 'secretField-cloudflare-zoneId',
            guideSectionId: 'cloudflare-zoneId',
            label: 'Cloudflare Zone ID (Bölge Kimliği)',
            placeholder: '32 karakterlik harf ve rakam (ör. a1b2c3...)',
            formatHint: '16–64 karakterlik yalnızca harf ve rakam (genellikle 32 onaltılık karakter).',
            guide: {
              purpose:
                'Cloudflare API v4 çağrısında hangi alan adının ({{' + domain + '}}) önbelleğinin temizleneceğini kesin biçimde tanımlar.',
              steps: [
                'Cloudflare kontrol paneline (dash.cloudflare.com) giriş yapın.',
                'Alan adları listenizden **' + domain + '** kaydına tıklayın.',
                'Açılan **Overview** (Genel Bakış) sayfasında sağ sütunu hafifçe aşağı kaydırın.',
                '**API** başlığı altındaki **Zone ID** değerinin yanındaki **Click to copy** düğmesine basıp kopyalayın.',
                'Kopyaladığınız kimliği yukarıdaki **Cloudflare Zone ID** kutusuna yapıştırıp enjekte edin.'
              ],
              format:
                '16 ile 64 karakter arasında yalnızca İngilizce harf ve rakamdan oluşan boşluksuz kimlik (tipik olarak 32 karakter).',
              securityNote:
                'Zone ID tek başına işlem yapmasa da hesap altyapı kimliğidir; asla takip edilen otomasyon-ayarlari.json dosyasına veya statik HTML çıktılarına yazılmaz.'
            }
          },
          {
            section: 'cloudflare',
            key: 'apiToken',
            dotPath: 'cloudflare.apiToken',
            presenceKey: 'hasCloudflareApiToken',
            inputId: 'secretField-cloudflare-apiToken',
            guideSectionId: 'cloudflare-apiToken',
            label: 'Cloudflare API Token (Yalnızca Cache Purge Yetkili)',
            placeholder: 'En az 16 karakterlik Cloudflare API Token',
            formatHint: 'Boşluksuz, yalnızca Zone → Cache Purge → Purge yetkisine sahip kısıtlı API Token.',
            guide: {
              purpose:
                '**Yayınla**, {{./yayinla.sh}} veya **Çıktı & Yayın → Önbelleği Şimdi Temizle** çalıştığında (ya da **Kamusal Otomasyon Ayarlarını Düzenle** üzerinden açıkça açıldıysa **Son Hal Test** sonrasında) Cloudflare API v4 üzerinden yalnızca ilgili alan adının kenar önbelleğini temizler.',
              steps: [
                'Cloudflare panelinde sağ üstteki profil simgesinden **My Profile → API Tokens** sayfasını açın ve **Create Token** düğmesine basın.',
                'Üstteki **Token name** kutusuna anlaşılır bir ad yazın (ör. {{' + slugPrefix + '-cache-purge}}).',
                '**Policies** listesinin en üstündeki **Start from scratch (Custom)** seçeneğine tıklayın (eski Cloudflare arayüzünde sayfa altındaki **Create Custom Token → Get started**).',
                'Açılan üç politika türünden ortadaki **Start with a Zone policy** seçeneğini seçin (Account veya User politikası seçmeyin).',
                'Politika izinlerinde tam olarak **Cache Purge → Purge** seçin; DNS, SSL veya hesap yönetimi izinlerini kesinlikle EKLEMEYİN.',
                'Kaynak (Zone Resources) bölümünde **Include → Specific zone → ' + domain + '** seçerek etki alanını tek siteyle sınırlandırın; isteğe bağlı olarak **Token expiration** süresini belirleyin.',
                '**Continue to summary → Create Token** adımıyla oluşturulan belirteci kopyalayıp yukarıdaki alana yapıştırın ve **Bilgileri enjekte et** düğmesine basın.'
              ],
              format:
                'Boşluksuz, en az 16 karakterlik tek satırlık Cloudflare API belirteci.',
              securityNote:
                'Asla tüm hesap yetkisi veren "Global API Key" kullanmayın! Yalnızca Cache Purge izinli özel token sızıntı durumunda dahi DNS veya site ayarlarınızın değiştirilmesini önler.'
            }
          }
        ]
      },
      {
        id: 'serverDeploy',
        title: '3. Canlı Sunucu Dağıtımı (SSH/rsync, Deploy Agent veya Yerel Kök)',
        badge: 'sensitive.serverDeploy',
        description:
          'Üretilen %100 Zero-JS statik site dosyalarını (son-hal/) kendi Debian 13 (Rock Pi S D4) sunucunuza veya web kökünüze tek tıkla aktarmak içindir. Yalnızca kullandığınız tek bir yöntemin alanlarını doldurmanız yeterlidir (ör. sadece SSH/rsync kullanıyorsanız agentUrl ve localWebRoot boş kalabilir). Dikkat: SSH kullanıcısı (varsayılan: yayinci — ör. root kullanıyorsanız değiştirmeniz gerekir), SSH portu ve webRoot dizini gizli olmadığı için "Çıktı & Yayın → Kamusal Otomasyon Ayarlarını Düzenle" panelinden ayarlanır.',
        fields: [
          {
            section: 'serverDeploy',
            key: 'sshHost',
            dotPath: 'serverDeploy.sshHost',
            presenceKey: 'hasSshHost',
            inputId: 'secretField-serverDeploy-sshHost',
            guideSectionId: 'serverDeploy-sshHost',
            label: 'Sunucu IP Adresi veya SSH Alan Adı (SSH/rsync)',
            placeholder: 'Örn. 203.0.113.10 veya ssh.ornek-sunucu.org',
            formatHint: 'Yalnızca IPv4/IPv6 adresi veya alan adı; tire (-) ile başlayamaz, boşluk içeremez.',
            guide: {
              purpose:
                'Tek tık **Yayınla** ve {{./yayinla.sh}} komutlarının rsync/SSH üzerinden bağlanacağı canlı web sunucusunun adresini belirler. SSH kullanıcı adı (varsayılan: {{yayinci}}), SSH portu (varsayılan: {{22}}) ve sunucu web kökü ({{' + webRoot + '}}) gizli olmadığı için **Çıktı & Yayın → Kamusal Otomasyon Ayarlarını Düzenle (otomasyon-ayarlari.json)** panelinden yönetilir.',
              steps: [
                'Kendi VPS / Debian 13 sunucunuzun yönetim panelinden (veya sunucuda {{hostname -I}} / yerel ağ yönlendiricinizden) SSH erişim IP adresini ya da yalnızca SSH için tanımlı alan adını öğrenin.',
                'Sunucuya {{yayinci}} yerine {{root}} veya başka bir kullanıcıyla bağlanıyorsanız **Çıktı & Yayın → Kamusal Otomasyon Ayarlarını Düzenle (otomasyon-ayarlari.json)** açılır kutusunu açıp **SSH Kullanıcısı** (ve gerekirse **SSH Portu** / **Sunucu Web Kök Dizini**) alanını güncelleyerek **Kamusal Ayarları Kaydet** düğmesine basın.',
                'İlk yayından önce sunucuda hedef web kök dizininin mevcut olduğunu doğrulayın; yoksa sunucuda {{mkdir -p ' + webRoot + ' && chmod 755 /var/www/' + domain + ' ' + webRoot + '}} komutunu çalıştırın (aksi halde {{rsync kod 11 — No such file or directory}} hatası alırsınız).',
                'Terminalden {{ssh <SSH_KULLANICISI>@<SUNUCU_ADRESI>}} (ör. {{ssh root@<SUNUCU_ADRESI>}} veya {{ssh yayinci@<SUNUCU_ADRESI>}}) ile parolasız/anahtarlı bağlantının çalıştığını doğrulayın.',
                'Yalnızca sunucu adresini/IP’sini (kullanıcı adı veya port olmadan) yukarıdaki alana yazıp enjekte edin.'
              ],
              format:
                'Geçerli IP adresi (ör. {{203.0.113.10}}) veya alan adı; başında {{ssh://}}, kullanıcı adı veya port numarası olmamalıdır.',
              securityNote:
                'Ev sunucunuzun veya VPS’inizin gerçek IP adresi Cloudflare arkasında gizli tutulduğu için herkese açık GitHub deposuna sızmamalıdır; bu alan yalnızca yerel 0600 dosyada saklanır.'
            }
          },
          {
            section: 'serverDeploy',
            key: 'sshKeyPath',
            dotPath: 'serverDeploy.sshKeyPath',
            presenceKey: 'hasSshKeyPath',
            inputId: 'secretField-serverDeploy-sshKeyPath',
            guideSectionId: 'serverDeploy-sshKeyPath',
            label: 'Sunucu SSH Özel Anahtar Yolu (SSH/rsync)',
            placeholder: '/home/kullanici/.ssh/sunucu_yayin_ed25519',
            formatHint: 'Proje klasörü DIŞINDA, chmod 600 izinli SSH özel anahtar yolu (SSH ajanı kullanıyorsanız boş kalabilir).',
            guide: {
              purpose:
                'Sunucuya her yayında parola sormadan şifreli anahtar doğrulamasıyla rsync dosya aktarımı yapılmasını sağlar.',
              steps: [
                'Yerel bilgisayarınızda yeni bir SSH anahtarı üretin: {{ssh-keygen -t ed25519 -f ~/.ssh/' + slugPrefix + '_sunucu_ed25519 -C "site-yayin"}}',
                'İzni sıkılaştırın: {{chmod 600 ~/.ssh/' + slugPrefix + '_sunucu_ed25519}}',
                'Açık anahtarı sunucudaki SSH kullanıcınıza kopyalayın (ör. {{yayinci}} veya {{root}}): {{ssh-copy-id -i ~/.ssh/' + slugPrefix + '_sunucu_ed25519.pub <SSH_KULLANICISI>@<SUNUCU_ADRESI>}}',
                'Kullanıcı adınız {{yayinci}} değilse **Çıktı & Yayın → Kamusal Otomasyon Ayarlarını Düzenle** panelindeki **SSH Kullanıcısı** alanını aynı kullanıcıya eşitleyip kaydedin.',
                'Yukarıdaki alana özel anahtarın dosya yolunu (ör. {{~/.ssh/' + slugPrefix + '_sunucu_ed25519}}) yazıp enjekte edin.'
              ],
              format:
                'Proje klasörü dışında mutlak (/...) veya ~/... dosya yolu.',
              securityNote:
                'Özel anahtarı asla proje klasörüne taşımayın ve dosya iznini daima {{chmod 600}} tutun. İzin açık kalırsa yayın hattı güvenlik gereği aktarımı reddeder; {{BatchMode=yes}} nedeniyle parolasız anahtar veya aktif {{ssh-agent}} ({{ssh-add}}) kullanın.'
            }
          },
          {
            section: 'serverDeploy',
            key: 'sshKnownHosts',
            dotPath: 'serverDeploy.sshKnownHosts',
            presenceKey: 'hasSshKnownHosts',
            inputId: 'secretField-serverDeploy-sshKnownHosts',
            guideSectionId: 'serverDeploy-sshKnownHosts',
            label: 'Sunucu SSH known_hosts Dosya Yolu (İsteğe Bağlı)',
            placeholder: '/home/kullanici/.ssh/known_hosts',
            formatHint: 'Özel bir known_hosts dosyası kullanıyorsanız mutlak (/...) veya ~/... yolunu girin.',
            guide: {
              purpose:
                'Canlı sunucunun SSH anahtar parmak izini sabitleyerek bağlantı sırasında sunucu kimliğini doğrular.',
              steps: [
                'Sunucuya ilk kez SSH ile bağlanıp parmak izini onayladığınızda kayıt otomatik olarak {{~/.ssh/known_hosts}} dosyasına eklenir.',
                'Ayrı bir dosya kullanmak isterseniz {{ssh-keyscan -p 22 <SUNUCU_ADRESI> > ~/.ssh/sunucu_known_hosts}} komutuyla oluşturup yolunu bu alana girin.'
              ],
              format:
                'Proje klasörü dışında mutlak (/...) veya ~/... dosya yolu (çoğu kurulumda boş bırakılabilir).',
              securityNote:
                'Yalnızca proje dışı güvenilir yollar kabul edilir.'
            }
          },
          {
            section: 'serverDeploy',
            key: 'agentUrl',
            dotPath: 'serverDeploy.agentUrl',
            presenceKey: 'hasAgentUrl',
            inputId: 'secretField-serverDeploy-agentUrl',
            guideSectionId: 'serverDeploy-agentUrl',
            label: 'Özel HTTP/HTTPS Deploy Uç Noktası (İsteğe Bağlı — deploy-agent.py)',
            placeholder: 'https://yayin.ornek-sunucu.org/deploy',
            formatHint: 'Uzak sunucularda mutlaka https:// (http:// yalnızca localhost/127.0.0.1 için kabul edilir).',
            guide: {
              purpose:
                'SSH/rsync yerine sunucuda çalışan özel bir HTTPS deploy-agent.py alıcı servisi kullanıyorsanız, paketlerin POST edileceği uç nokta adresini tanımlar.',
              steps: [
                'Sunucunuzda veya ters vekil (Nginx/Cloudflared) arkasında HTTPS üzerinden çalışan deploy uç noktanızı yapılandırın.',
                'Kullanıcı adı/parola içermeyen temiz uç nokta adresini (ör. {{https://yayin.' + domain + '/deploy}} veya yerel test için {{http://127.0.0.1:8765/deploy}}) kopyalayın.',
                'Adresi yukarıdaki alana, eşleşen gizli belirteci de hemen altındaki **Özel Deploy Güvenlik Belirteci** alanına girip enjekte edin.'
              ],
              format:
                'Uzak adreslerde kesinlikle {{https://...}} (şifresiz {{http://}} yalnızca yerel {{127.0.0.1}}/{{localhost}} testlerinde kabul edilir).',
              securityNote:
                'URL içine asla kullanıcı adı veya parola gömmeyin; kimlik doğrulaması yalnızca aşağıdaki Bearer belirteci üzerinden yapılır. Kalıcı tek-tık **Yayınla** yerine yalnızca anlık gönderim yapmak isterseniz **Çıktı & Yayın → Özel Deploy Uç Noktası** penceresini kullanabilirsiniz (token yalnız oturum belleğinde tutulur).'
            }
          },
          {
            section: 'serverDeploy',
            key: 'deployToken',
            dotPath: 'serverDeploy.deployToken',
            presenceKey: 'hasDeployToken',
            inputId: 'secretField-serverDeploy-deployToken',
            guideSectionId: 'serverDeploy-deployToken',
            label: 'Özel Deploy Güvenlik Belirteci (DEPLOY_TOKEN — İsteğe Bağlı)',
            placeholder: 'En az 6 karakterlik güçlü rastgele belirteç',
            formatHint: 'Yalnızca Özel Deploy Uç Noktası (agentUrl) kullanılıyorsa gereklidir; boşluksuz güçlü parola.',
            guide: {
              purpose:
                'Özel HTTP/HTTPS deploy uç noktasına gönderilen statik site paketinin yetkili editörden geldiğini {{Authorization: Bearer}} başlığıyla doğrular.',
              steps: [
                'Terminalde yüksek entropili rastgele bir anahtar üretin: {{python3 -c "import secrets; print(secrets.token_urlsafe(32))"}}',
                'Üretilen anahtarı sunucudaki deploy-agent servisinizin ortam değişkenine ({{DEPLOY_TOKEN}}) kaydedin.',
                'Aynı anahtarı yukarıdaki **Özel Deploy Güvenlik Belirteci** kutusuna yapıştırıp **Bilgileri enjekte et** düğmesine basın.'
              ],
              format:
                'Boşluksuz, en az 6 (önerilen 32+) karakterlik rastgele harf/rakam/tire dizisi.',
              securityNote:
                'Belirteç yalnızca yerel 0600 dosyada saklanır; tarayıcı depolamasına (localStorage) veya dışa aktarılan statik site dosyalarına kesinlikle yazılmaz.'
            }
          },
          {
            section: 'serverDeploy',
            key: 'localWebRoot',
            dotPath: 'serverDeploy.localWebRoot',
            presenceKey: 'hasLocalWebRoot',
            inputId: 'secretField-serverDeploy-localWebRoot',
            guideSectionId: 'serverDeploy-localWebRoot',
            label: 'Yerel Sunucu Web Kökü Dizini (İsteğe Bağlı — Aynı Makinede Yayın)',
            placeholder: webRoot,
            formatHint: 'Editör doğrudan web sunucusu üzerinde çalışıyorsa proje dışı mutlak (/...) hedef dizin.',
            guide: {
              purpose:
                'Editör ve Nginx web sunucusu aynı Linux bilgisayarında çalışıyorsa SSH/ağ kullanmadan üretilen Zero-JS dosyalarını doğrudan web köküne atomik kopyalamak içindir.',
              steps: [
                'Sunucuda Nginx site bloğunuzun {{root}} satırındaki izole site dizinini kontrol edin (ör. {{' + webRoot + '}}).',
                'Dizinin mevcut olduğunu ve editörü çalıştıran kullanıcının bu dizine yazma iznine sahip olduğunu doğrulayın.',
                'Tam mutlak yolu yukarıdaki alana girip enjekte edin; uzak sunucu kullanıyorsanız bu alanı boş bırakın.'
              ],
              format:
                'Mutlak dizin yolu (ör. {{' + webRoot + '}}; {{~/...}} kabul edilmez). Korumalı sistem dizinleri ({{/}}, {{/etc}}, {{/usr}}, {{/bin}}, {{/sbin}}, {{/var}}, {{/var/www}}, {{/home}}, {{/root}}) ve proje klasörü güvenlik gereği reddedilir.',
              securityNote:
                'Silinen dosyalar hedef dizinden temizleneceği için her zaman yalnızca bu siteye ayrılmış izole {{html}} alt dizinini belirtin.'
            }
          }
        ]
      }
    ];
  }

  /**
   * "Hassas Bilgiler" sayfası kılavuz kutucuğu (ortak modal) için 3 kanal ve 11 alana ait
   * tüm temin, biçim, mahremiyet ve güvenlik uyarısı içeriğini bölüm listesi olarak üretir.
   * @param {Object} [ctx] - buildSecretsGuideContext çıktısı
   * @returns {Array<Object>} Ortak kılavuz modalı bölümleri dizisi
   */
  function buildSecretsGuideSections(ctx) {
    const safeCtx = ctx || buildSecretsGuideContext(SBS.state);
    const groups = buildSecretsFieldGroups(safeCtx);
    const sections = [
      {
        id: 'genel-bakis',
        title: 'Genel Bakış ve Sızdırmazlık İlkeleri',
        blocks: [
          {
            type: 'p',
            text:
              'Bu kılavuz; **' + safeCtx.domain + '** statik sitesini tek tıkla yayınlamak, Cloudflare önbelleğini temizlemek ve açık kaynak GitHub deposunu güncellemek için gereken her hassas bilginin **ne işe yaradığını** ve **nereden adım adım alınacağını** teknik jargon olmadan özetler. Yalnızca kullandığınız kanalları doldurmanız yeterlidir.'
          },
          {
            type: 'step',
            title: '3 Otomasyon Kanalı ve Kapsamı'
          },
          {
            type: 'list',
            ordered: false,
            items: groups.map(group => '**' + group.title + ' ({{' + group.badge + '}}):** ' + group.description)
          },
          {
            type: 'step',
            title: 'Kamusal Şeffaflık, Kişisel Veri Güvenliği ve Mahremiyet Dengesi'
          },
          {
            type: 'list',
            ordered: false,
            items: [
              '**Kamusal kayıt vs. özel hayatın korunması:** Kent sorunu dosyalarında, haberlerde ve saha gözlemlerinde kamusal hesap verebilirlik için yalnızca **sorumlu kamu kurumu, tarihli resmî açıklama, açık kaynak bağlantısı ve ölçülebilir veri** yayımlanır. Bireylerin gerekçesiz kişisel verileri, vatandaşların telefon/e-posta/ikamet adresleri, 11 haneli T.C. kimlik numaraları veya kişi/araç plakası ve özel konum mahremiyetini açığa çıkaran bilgiler kamusal sayfalara girilmez.',
              '**Otobüs saha gözlemlerinde otomatik PII süzgeci:** **Etkinlikler** sekmesinden çevrimdışı CSV/TSV saha gözlemi aktarırken e-posta, telefon, T.C. kimlik ve adres sütunları/satır içi ifadeleri editör tarafından otomatik dışlanır veya maskelenir; statik HTML çıktısına yalnızca anonimleştirilmiş gözlemler yazılır.',
              '**Yalnızca yerel 0600 dosya ve sızdırmazlık:** Bu sayfadan girilen 11 teknik erişim bilgisi (sunucu IP’si, SSH yolu, tokenlar) yalnızca bilgisayarınızdaki {{otomasyon-ayarlari.yerel.json}} ({{.gitignore}} + {{chmod 600}}) dosyasına atomik JSON kaçışıyla yazılır; {{localStorage}}, {{sessionStorage}}, {{IndexedDB}}, tarayıcı konsolu, takip edilen {{otomasyon-ayarlari.json}} veya %100 Zero-JS {{son-hal/}} çıktısına **asla** aktarılmaz.',
              '**En az ayrıcalık ilkesi:** GitHub için yalnızca tek depoya sınırlı *Fine-Grained PAT* (veya proje dışı {{chmod 600}} SSH Deploy Key), Cloudflare için yalnızca *Zone → Cache Purge → Purge* izinli özel token kullanın.'
            ]
          },
          {
            type: 'step',
            title: 'Editörün Sunduğu Yerleşik Denetim ve İşlem Adımları'
          },
          {
            type: 'list',
            ordered: false,
            items: [
              '**Canlı durum ve kaynak rozetleri:** Üst kartta {{.gitignore Korumalı}}, {{chmod 600 • Hazır}}, {{Güvenlik Kapısı: Temiz}} / {{GÜVENLİK ENGELİ}} ve {{Zero-JS Çıktıdan İzole}} rozetleri; her alanın yanında ise değerin kaynağını sızdırmadan gösteren **Boş**, **Kayıtlı • Yerel (0600)**, **Kayıtlı • Ortam (env)** veya **Kayıtlı • .env** rozeti yer alır.',
              '**Maskeli giriş, doğrulama ve temizleme:** Tüm kutular {{type="password"}} ile gizli açılır; yazarken **Göster / Gizle** ile kontrol edebilir, boş bıraktığınız kayıtlı alanları koruyabilir, yerel kaydı silmek için **Kayıtlı değeri temizle (boşalt)** kutucuğunu işaretleyebilir veya **Formu Temizle** düğmesiyle geçici girişleri silebilirsiniz. Başarılı enjeksiyon, sekme değişimi ve sayfa kapanışında form belleği otomatik temizlenir.',
              '**Yayın öncesi sızıntı denetimi (Dry-Run):** **Çıktı & Yayın → Ayarları Doğrula (Deneme / Dry-Run)** düğmesi canlı sunucuya veya GitHub’a dokunmadan yerel sırları, {{otomasyon-ayarlari.json}} şemasını ve {{son-hal/}} çıktısını sıfır-sızıntı kapısından geçirir.',
              '**Kılavuzda form koruması:** Bu kılavuz kutucuğunu açıp kapatmak **Hassas Bilgiler** sayfasında doldurmakta olduğunuz geçici form alanlarını kesinlikle sıfırlamaz.'
            ]
          }
        ]
      }
    ];

    groups.forEach((group, gIdx) => {
      (group.fields || []).forEach((field, fIdx) => {
        const g = field.guide || {};
        sections.push({
          id: field.guideSectionId || (field.section + '-' + field.key),
          title: (gIdx + 1) + '.' + (fIdx + 1) + ' ' + field.label,
          blocks: [
            {
              type: 'p',
              text: '**Kanal:** ' + group.title + ' • **Hedef anahtar:** {{sensitive.' + field.dotPath + '}}'
            },
            {
              type: 'step',
              title: 'Ne işe yarar?'
            },
            {
              type: 'p',
              text: g.purpose || ''
            },
            {
              type: 'step',
              title: 'Nereden ve adım adım nasıl temin edilir?'
            },
            {
              type: 'list',
              ordered: true,
              items: Array.isArray(g.steps) ? g.steps : []
            },
            {
              type: 'step',
              title: 'Beklenen giriş biçimi'
            },
            {
              type: 'p',
              text: g.format || ''
            },
            {
              type: 'note',
              tone: 'warn',
              text: '**Güvenlik uyarısı:** ' + (g.securityNote || '')
            }
          ]
        });
      });
    });

    return sections;
  }

  /**
   * Tüm hassas alan tanımlarını düz liste olarak döndürür.
   * @param {Object} [state] - Editör durum nesnesi
   * @returns {Array<Object>} Düz alan listesi
   */
  function getAllSensitiveFieldSpecs(state) {
    const ctx = buildSecretsGuideContext(state);
    const groups = buildSecretsFieldGroups(ctx);
    const out = [];
    groups.forEach(group => {
      (group.fields || []).forEach(field => out.push(field));
    });
    return out;
  }

  SBS.guides.buildSecretsGuideContext = buildSecretsGuideContext;
  SBS.guides.buildSecretsFieldGroups = buildSecretsFieldGroups;
  SBS.guides.buildSecretsGuideSections = buildSecretsGuideSections;
  SBS.guides.getAllSensitiveFieldSpecs = getAllSensitiveFieldSpecs;
});
