/**
 * @fileoverview Salih Berat YERCEL (`salihberatyercel.info.tr`) kişisel düşünce ve
 * politika notları platformu için varsayılan içerik, ilkeler, başlangıç politika notları,
 * tekil portre fotoğrafı yuvası ve görünüm yapılandırmasını (`SBS.assets.DEFAULT_STATE`) tanımlar.
 */
window.SalihBeratStudio.registerModule('core/defaults', function (SBS) {
  'use strict';

  const DEFAULT_STATE = {
    site: {
      domain: 'salihberatyercel.info.tr',
      title: 'Salih Berat YERCEL',
      tagline: 'Seküler ve Demokrat Sosyal Liberal Düşünce ve Politika Notları',
      navHomeLabel: 'Ana Sayfa',
      navNotesLabel: 'Notlar',
      footerNote: 'Özgür akıl, hukuk devleti ve fırsat eşitliği ekseninde bağımsız politika ve düşünce notları.',
      publicRepoUrl: 'https://github.com/salihberatyercel/salihberatyercel.info.tr',
      showSourceCodeLink: true
    },
    profile: {
      fullName: 'Salih Berat YERCEL',
      roleTitle: 'Seküler ve Demokrat Sosyal Liberal • Politika Üretimi ve Kamu Düşüncesi',
      introLead: 'Özgür bireyi, laik hukuk devletini ve somut fırsat eşitliğini bir arada savunan; günlük polemikler yerine kanıta dayalı, uygulanabilir kamu politikası önerileri geliştirmeye odaklanan kişisel düşünce ve çalışma alanı.',
      manifestoParagraphs: [
        'Siyaseti yalnızca tepkisel bir kimlik tartışması değil, yurttaşların yaşam kalitesini yükselten rasyonel bir **kamu politikası tasarımı** olarak görüyorum. Laik ve demokratik hukuk düzeni, bireysel özgürlüklerin güvencesi; sosyal liberalizm ise bu özgürlüklerin kâğıt üzerinde kalmamasını sağlayan kurumsal zemindir.',
        'Bu platformda eğitimden yerel yönetim reformuna, kurumsal şeffaflıktan kapsayıcı ekonomik büyümeye uzanan konularda kısa, ölçülebilir ve tartışmaya açık **politika notları** yayınlıyorum. Hiçbir izleyici, reklam veya kapalı algoritma olmadan doğrudan okunabilir bir kamusal arşiv oluşturmayı hedefliyorum.'
      ],
      principlesHeading: 'Temel İlkeler',
      featuredNotesHeading: 'Seçili ve Güncel Notlar',
      featuredNotesCount: 4
    },
    partyMembership: {
      enabled: true,
      heading: "YENİ Parti'ye üyeyim. Sende üye ol!",
      description: '',
      ctaLabel: 'Üye Ol',
      ctaUrl: 'https://uyelik.yeni-parti.org.tr',
      logoSrc: '',
      logoAlt: 'YENİ Parti logosu',
      logoWidth: 420,
      logoHeight: 245
    },
    portraitPhoto: {
      src: '',
      alt: 'Salih Berat YERCEL portre fotoğrafı',
      caption: 'Salih Berat YERCEL',
      width: 480,
      height: 600
    },
    principles: [
      {
        id: 'prin-secular-law',
        title: 'Laik Hukuk Devleti ve Özgür Birey',
        description: 'Devletin tüm inançlara ve yaşam biçimlerine eşit mesafede durduğu, ifade özgürlüğünün ve bağımsız yargının pazarlık konusu olmadığı anayasal bir düzen.'
      },
      {
        id: 'prin-democracy',
        title: 'Çoğulcu ve Denetlenebilir Demokrasi',
        description: 'Güçler ayrılığının, yerel özerkliğin, açık verinin ve yurttaş katılımının kurumsal güvence altında işlediği şeffaf yönetim anlayışı.'
      },
      {
        id: 'prin-social-liberalism',
        title: 'Sosyal Liberal Fırsat Eşitliği',
        description: 'Rekabetçi ve üretken bir piyasa ekonomisini nitelikli kamusal eğitim, erişilebilir sağlık ve güçlü sosyal güvencelerle tamamlayan adil kalkınma modeli.'
      },
      {
        id: 'prin-evidence-policy',
        title: 'Kanıta Dayalı Politika Üretimi',
        description: 'İdeolojik kalıplar yerine ölçülebilir verilere, mali sürdürülebilirliğe ve somut uygulama takvimlerine dayanan reform önerileri.'
      }
    ],
    notes: [
      {
        id: 'note-sosyal-liberal-devlet',
        slug: 'sekuler-demokratik-sosyal-liberalizm-ve-kurumsal-reform',
        title: 'Seküler ve Demokrat Sosyal Liberalizm: Kurumsal Reform Çerçevesi',
        category: 'Politika',
        publishedDate: '2026-11-18',
        updatedDate: '2026-12-10',
        summary: 'Bireysel özgürlük ile sosyal adalet arasında yapay bir karşıtlık kuran yaklaşımların ötesinde, modern bir laik hukuk devletinin kurumsal reform önceliklerini özetleyen çerçeve notu.',
        body: 'Özgürlükçü bir demokrasi yalnızca sandıktan ibaret değildir; öngörülebilir hukuk kuralları, bağımsız düzenleyici kurumlar ve fırsat eşitliğini güvenceye alan kamusal hizmetlerle ayakta kalır.\n\n**1. Kurumsal Öngörülebilirlik ve Hukuk Güvenliği**\nKeyfiliğin azaldığı, idari kararların gerekçeli ve yargı denetimine açık olduğu bir sistem hem yurttaşın temel haklarını hem de üretken ekonomik girişimi korur.\n\n**2. Fırsat Eşitliği Olarak Sosyal Politika**\nSosyal liberal yaklaşım, bireyi devlete bağımlı kılan geçici yardımlar yerine; erken çocukluk eğitimi, mesleki beceri geliştirme ve şeffaf gelir desteği aracılığıyla yurttaşın kendi hayatını kurma kapasitesini büyütmeyi amaçlar.\n\n**3. Yerelde Katılım ve Hesap Verebilirlik**\nMerkeziyetçi tıkanıklığı aşmanın yolu, yerel yönetimlerin mali şeffaflığını artırırken açık bütçe ve denetim mekanizmalarını kalıcı hale getirmektir. Bu eksendeki diğer değerlendirmeler için [Notlar](notlar.html) arşivine göz atabilirsiniz.',
        featured: true,
        suspended: false,
        sources: [
          {
            id: 'src-1',
            label: 'OECD — Trust in Government & Public Governance',
            url: 'https://www.oecd.org/en/topics/trust-in-government.html'
          }
        ],
        inlineImages: []
      },
      {
        id: 'note-egitim-firsat-esitligi',
        slug: 'kamusal-egitimde-firsat-esitligi-ve-erken-cocukluk-yatirimi',
        title: 'Kamusal Eğitimde Fırsat Eşitliği ve Erken Çocukluk Yatırımı',
        category: 'Eğitim',
        publishedDate: '2026-10-24',
        updatedDate: '2026-11-02',
        summary: 'Sosyoekonomik kökenin eğitim başarısını belirleme gücünü azaltmak için okul öncesi erişim, bilimsel müfredat ve okul bazlı bütçe şeffaflığı önerileri.',
        body: 'Bir toplumda özgürlüğün gerçek anlamı, çocuğun doğduğu hanenin gelir düzeyinden bağımsız olarak nitelikli eğitime erişebilmesiyle ölçülür.\n\n**Erken Çocuklukta Evrensel Erişim**\nÜç ile beş yaş arası dönemde ücretsiz, laik ve pedagojik standartları denetlenen okul öncesi eğitimin yaygınlaştırılması; gelir eşitsizliğinin kuşaklar arası aktarımını kıran en yüksek getirili kamu yatırımıdır.\n\n**Bilimsel ve Eleştirel Müfredat**\nEzbere dayalı sınav odaklılık yerine matematiksel düşünme, fen okuryazarlığı, anadilde güçlü anlatım ve temel yurttaşlık hukuku becerileri merkeze alınmalıdır.\n\n**Okul Düzeyinde Açık Kaynak Yönetimi**\nDezavantajlı bölgelerdeki kamu okullarına öğrenci başına artırılmış bütçe tahsisi, ücretsiz sıcak öğle yemeği ve açık performans göstergeleriyle birlikte uygulanmalıdır.',
        featured: true,
        suspended: false,
        sources: [
          {
            id: 'src-2',
            label: 'UNESCO — Global Education Monitoring Report',
            url: 'https://www.unesco.org/gem-report/en'
          }
        ],
        inlineImages: []
      },
      {
        id: 'note-acik-veri-demokrasi',
        slug: 'acik-veri-ve-yerel-yonetimlerde-seffaf-butce-denetimi',
        title: 'Açık Veri ve Yerel Yönetimlerde Şeffaf Bütçe Denetimi',
        category: 'Demokrasi',
        publishedDate: '2026-09-14',
        updatedDate: '2026-09-20',
        summary: 'Kamu ihaleleri, belediye harcamaları ve hizmet performans göstergelerinin makinece okunabilir açık veri standartlarıyla yayınlanması için yalın model.',
        body: 'Demokratik hesap verebilirlik, yalnızca seçim dönemlerinde hatırlanan soyut bir ilke değil; kamu kaynağının her kuruşunun yurttaş tarafından izlenebilmesiyle somutlaşan günlük bir pratiktir.\n\n**Standart Açık İhale ve Harcama Akışı**\nTüm kamu ve yerel yönetim ihalelerinin teknik şartnameleri, yüklenici bilgileri, gerçekleşen tutarları ve iş teslim takvimleri standart CSV/JSON biçiminde kalıcı arşiv olarak sunulmalıdır.\n\n**Katılımcı Mahalle ve İlçe Bütçeleri**\nYatırım bütçesinin belirli bir payının, yerel önceliklerin açık oylama ve gerekçeli müzakereyle belirlendiği katılımcı bütçe programlarına ayrılması kamusal güveni güçlendirir.',
        featured: true,
        suspended: false,
        sources: [],
        inlineImages: []
      },
      {
        id: 'note-uretken-ekonomi',
        slug: 'rekabetci-piyasa-ve-kapsayici-buyume-icin-kurumsal-denge',
        title: 'Rekabetçi Piyasa ve Kapsayıcı Büyüme İçin Kurumsal Denge',
        category: 'Ekonomi',
        publishedDate: '2026-08-05',
        updatedDate: '2026-08-19',
        summary: 'Ahbap-çavuş kapitalizmini dışlayan gerçek piyasa rekabeti, bağımsız merkez bankacılığı ve adil vergi mimarisi üzerine temel ekonomi ilkeleri.',
        body: 'Sosyal liberal ekonomi anlayışı, ne verimsiz devletçiliğe ne de kuralsız tekelleşmeye teslim olur. Gerçek piyasa ekonomisi ancak **adil rekabet kuralları**, öngörülebilir para politikası ve mülkiyet haklarının eşit korunmasıyla verimli çalışır.\n\n**Dolaylı Vergiden Adil Gelir Vergisine Geçiş**\nTüketim üzerindeki ağır dolaylı vergiler dar gelirli yurttaşın yükünü orantısız biçimde artırır. Vergi tabanını genişleten, kayıt dışılığı azaltan ve kademeli gelir adaletini gözeten sade bir vergi reformu hem mali disiplini hem toplumsal huzuru destekler.\n\n**Genç Girişimcilik ve Üretken Yatırım**\nSermayenin ranta değil teknolojiye, üretime ve nitelikli istihdama yönelmesi için öngörülebilir düzenleyici çerçeve ve bağımsız rekabet denetimi vazgeçilmezdir.',
        featured: true,
        suspended: false,
        sources: [],
        inlineImages: []
      }
    ],
    contact: {
      enabled: true,
      heading: 'İletişim ve Bağlantılar',
      email: 'iletisim@salihberatyercel.info.tr',
      links: [
        {
          id: 'link-github',
          label: 'GitHub',
          url: 'https://github.com/salihberatyercel',
          handle: '@salihberatyercel'
        }
      ]
    },
    managedSites: {
      enabled: true,
      heading: 'Yönettiğim Web Siteleri',
      items: [
        {
          id: 'site-karapurcek',
          title: 'karapurcekmahallesi.org.tr',
          url: 'https://karapurcekmahallesi.org.tr',
          role: 'Kurucu & Yönetici',
          description: 'Şeffaflık, doğrulanabilir veri ve kamusal hesap verebilirlik ilkesiyle temel kent sorunlarını kalıcı dosyalar halinde izleyen bağımsız yerel platform.'
        }
      ]
    },
    appearance: {
      accentPalette: 'republic-navy',
      fontScale: 'normal',
      portraitStyle: 'editorial-frame'
    },
    deployConfig: {
      url: 'http://127.0.0.1:8765/deploy',
      token: ''
    },
    __editorMeta: { version: 'V1.2.6', revision: 1, savedAt: 0, activeTab: 'tab-profile', currentPreviewPage: 'ana-sayfa', currentPreviewAnchor: '', viewport: 'desktop' }
  };

  SBS.assets.DEFAULT_STATE = DEFAULT_STATE;
});
