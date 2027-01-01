/**
 * @fileoverview Salih Berat YERCEL (`salihberatyercel.info.tr`) Editör ve Yayınlama
 * Kılavuzu içerik modülü (yalnız editör katmanında çalışır; statik siteye sızmaz).
 */
window.SalihBeratStudio.registerModule('guides/publish-guide-content', function (SBS) {
  'use strict';

  function buildPublishGuideContext(state) {
    const st = state || SBS.state || {};
    const domain = (st.site && st.site.domain) || 'salihberatyercel.info.tr';
    const title = (st.site && st.site.title) || 'Salih Berat YERCEL';
    const repoUrl = (st.site && st.site.publicRepoUrl) || 'https://github.com/salihberatyercel/salihberatyercel.info.tr';
    return { domain, title, repoUrl };
  }

  function buildPublishGuideSections(ctx) {
    const c = ctx || buildPublishGuideContext(SBS.state);
    const dom = c.domain;
    return [
      {
        id: 'genel-bakis',
        title: '1. Platform Mimarisi ve Zero-JS İlkesi',
        blocks: [
          {
            type: 'p',
            text: '**' + c.title + '** (' + dom + ') editörü, iki keskin katmanla çalışır: yalnızca yerel makinenizde çalışan karanlık temalı editör stüdyosu ve ziyaretçilere sunulan %100 **Zero-JS** (HTML5 + CSS3) aydınlık Açık-Matbaa statik sitesi.'
          },
          {
            type: 'list',
            items: [
              'Üretilen {{son-hal/}} ve {{.zip}} paketinde tek bir {{.js}} dosyası, {{<script>}} etiketi, inline {{on*}} niteliği veya harici CDN/font isteği bulunmaz.',
              'Ana sayfa ({{index.html}}) kimlik, seküler ve demokrat sosyal liberal düşünsel çerçeve ve **tam 1 adet portre fotoğrafı** sunar.',
              'Notlar sayfası ({{notlar.html}}) saf CSS3 {{:has()}} ile sıfır JavaScript kullanarak kategori süzgeci ve canlı sayaç sağlar; her aktif not kendi kalıcı {{<not-slug>.html}} okuma sayfasına derlenir.'
            ]
          }
        ]
      },
      {
        id: 'kimlik-portre',
        title: '2. Kimlik, İlkeler ve Tekil Portre Fotoğrafı',
        blocks: [
          {
            type: 'p',
            text: 'Sol paneldeki **Kimlik & Portre** sekmesinden ana sayfadaki tanıtım metinlerini, temel ilkeleri, iletişim bağlantılarını ve tekil portre fotoğrafını yönetebilirsiniz.'
          },
          {
            type: 'list',
            items: [
              'Portre fotoğrafı yüklediğinizde {{son-hal/}} çıktısında içerik-hash sürümlü {{assets/salih-berat-yercel-<hash8>.<ext>}} dosyasına çıkarılır.',
              'Fotoğraf henüz yüklenmemişse kırık görsel yerine yerel yüksek kontrastlı {{assets/salih-berat-yercel-portre.svg}} yer tutucusu üretilir.',
              'Açık {{width}} / {{height}} ve {{aspect-ratio: 4 / 5}} ile **CLS = 0** düzen kararlılığı garanti edilir.'
            ]
          }
        ]
      },
      {
        id: 'notlar-yayinciligi',
        title: '3. Notlar, Süzgeç, Kalın Metin ve Satır-İçi Bağlantılar',
        blocks: [
          {
            type: 'p',
            text: '**Notlar** sekmesinde politika önerileri ve düşünsel yazılarınızı ekleyebilir, sürükle-bırak veya ↑/↓ düğmeleriyle sıralayabilir, silmeden **Askıya Al** ile geçici olarak yayından gizleyebilirsiniz.'
          },
          {
            type: 'list',
            items: [
              'Kalın vurgu için {{**kalın metin**}} veya {{*kalın metin*}} kullanın; derleyici güvenli {{<strong>}} etiketi üretir.',
              'İç sayfa bağlantısı eklemek için araç çubuğundaki ortam-bağımsız sayfa seçiciyi kullanın: {{[Notlar](notlar.html)}}.',
              'İsteğe bağlı satır-içi görsel yükleyip metin içinde {{#gorsel-adi#}} belirteciyle tam istediğiniz paragraf arasına yerleştirebilirsiniz.'
            ]
          }
        ]
      },
      {
        id: 'yerel-sunucu',
        title: '4. Yerel Sunucu (baslat.py) ve Kayıtlar',
        blocks: [
          {
            type: 'p',
            text: 'Editörü tam özellikli (otomatik {{kayıtlar/}} anlık yedekleme, {{son-hal/}} testi, Hassas Bilgiler enjeksiyonu ve tek tıkla Yayınla) çalıştırmak için proje kökünde şu komutu yürütün:'
          },
          {
            type: 'code',
            label: 'Yerel Editör Sunucusunu Başlat (Port 8767)',
            content: 'python3 baslat.py --port 8767'
          },
          {
            type: 'note',
            tone: 'info',
            text: 'Sunucu yalnızca {{127.0.0.1}} yerel geri döngü arayüzüne bağlanır; {{8767..8787}} aralığında boş port bularak güvenle çalışır.'
          }
        ]
      },
      {
        id: 'hassas-bilgiler',
        title: '5. Hassas Bilgiler ve Sızdırmazlık',
        blocks: [
          {
            type: 'p',
            text: 'GitHub PAT/SSH anahtarı, Cloudflare Zone ID/API Token ve sunucu IP/SSH yolları yalnızca {{.gitignore}} + {{chmod 600}} korumalı {{otomasyon-ayarlari.yerel.json}} dosyasına yazılır.'
          },
          {
            type: 'note',
            tone: 'warn',
            text: 'Takip edilen {{otomasyon-ayarlari.json}} dosyasındaki {{sensitive}} bölümü daima boş ("") kalmalıdır. Sır tespit edilirse güvenlik kapısı tüm yayını fail-closed durdurur.'
          }
        ]
      },
      {
        id: 'tek-tik-yayin',
        title: '6. Tek Tıkla Yayınla ve Yayın Kipleri',
        blocks: [
          {
            type: 'p',
            text: 'Üst çubuktaki **Yayınla** düğmesi SSE canlı aşama akışıyla sırasıyla güvenlik kapısı → Zero-JS derleme → sunucu yükleme → Cloudflare Purge → sürüm numaralı GitHub gönderimi yürütür.'
          },
          {
            type: 'code',
            label: 'CLI Deneme (Dry-Run) ve Sürüm Doğrulama',
            content: 'python3 publish_pipeline.py --verify-versions\npython3 publish_pipeline.py --dry-run'
          }
        ]
      },
      {
        id: 'debian13-barindirma',
        title: '7. Debian 13 (512 MB RAM) + Nginx + Cloudflared Kurulumu',
        blocks: [
          {
            type: 'p',
            text: '{{deploy/debian13/}} klasöründeki şablonlar 512 MB RAM düşük kaynaklı Debian 13 sunucular için hazırlanmıştır. Web kökünü oluşturup {{nginx-site.conf.template}} şablonunu alan adınızla etkinleştirin:'
          },
          {
            type: 'code',
            label: 'Debian 13 Web Kökü ve Nginx Hazırlığı',
            content: 'sudo mkdir -p /var/www/' + dom + '/html\nsudo chown -R yayinci:yayinci /var/www/' + dom + '/html\nsed "s/__DOMAIN__/' + dom + '/g; s/__LOG_PREFIX__/salihberatyercel/g" deploy/debian13/nginx-site.conf.template | sudo tee /etc/nginx/sites-available/' + dom + '.conf >/dev/null\nsudo ln -sf /etc/nginx/sites-available/' + dom + '.conf /etc/nginx/sites-enabled/\nsudo nginx -t && sudo systemctl reload nginx'
          }
        ]
      }
    ];
  }

  SBS.guides.buildPublishGuideContext = buildPublishGuideContext;
  SBS.guides.buildPublishGuideSections = buildPublishGuideSections;
});
