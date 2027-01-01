/**
 * @fileoverview "Hassas Bilgiler" sekmesi için istemci-tarafı biçim doğrulama,
 * güvenli yerel enjeksiyon (`POST /api/automation-config/inject`), durum rozeti
 * eşitlemesi ve sızdırmaz DOM/bellek temizliği (`scrubSensitiveFormMemory`)
 * işlemlerini yönetir (`V1.0.0`).
 *
 * Sızdırmazlık garantileri:
 * - Girilen hiçbir hassas değer `SBS.state`, `localStorage`, `sessionStorage`,
 *   `IndexedDB`, çerez, URL sorgusu veya `console.*` çıktısına yazılmaz.
 * - Enjeksiyon tamamlandığında veya kullanıcı sekmeden/sayfadan ayrıldığında
 *   tüm form alanları sıfırlanır ve yeniden maskelenir (`type="password"`).
 * - Yalnızca editör katmanında çalışır; dışa aktarılan Zero-JS statik siteye sızmaz.
 */
window.SalihBeratStudio.registerModule('storage/secrets-injector', function (SBS) {
  'use strict';

  const { showToast } = SBS.utils;

  let isInjectingSecrets = false;

  const HOST_RE = /^[A-Za-z0-9.\-:\[\]]{1,253}$/;
  const CLOUDFLARE_ZONE_RE = /^[A-Za-z0-9]{16,64}$/;
  const SHELL_META_RE = /[;&|`$<>\\'"\r\n\u0000-\u001f\u007f]/;
  /* [TESPİT EDİLEN SÜRÜM: V9.28.2] -> [DÜZELTİLEN SÜRÜM: V9.29.0]
   * [HATA NEDENİ] `isLikelyPlaceholder` alt-dize araması (`xxx`, `<`) kullandığı için içinde `xxx` veya
   * `<` geçen gerçek yüksek entropili belirteçleri istemci tarafında yanlışlıkla yer tutucu sanıp reddediyordu.
   * [ÇÖZÜM VE ÖNLEM] `sync_security.py` `is_placeholder_value` kurallarıyla birebir tam eşleşme, ön-ek
   * (`startsWith`) ve sıkı regex doğrulamasına eşitlendi. */
  const PLACEHOLDER_EXACT = new Set([
    'true', 'false', 'none', 'null', 'undefined', 'empty',
    'changeme', 'placeholder', 'todo', 'tbd',
    'degistir', 'degistirin', 'kullanici', 'kullanici_adi', 'ornek', 'example'
  ]);
  const PLACEHOLDER_PREFIXES = [
    'buraya_', 'your_', 'ornek_', 'example_', 'degistir_',
    'sunucu_', 'kullanici_', 'placeholder_', 'changeme_', 'replace_', 'sample_'
  ];
  const PLACEHOLDER_ANGLE_FULL_RE = /^<[^<>\s]{1,64}>$/;
  const PLACEHOLDER_REPEAT_X_RE = /^x{4,}(?:[-_]x{4,})*$/;
  const PLACEHOLDER_URL_TEMPLATE_RE = /<(?:kullanici|kullanici[_-]?adi|depo|alan|alan[_-]?adi|sunucu|sunucu[_-]?adresi|host|user|username|repo|owner|token|api[_-]?token|zone[_-]?id|parola|sifre|anahtar|domain)>/;
  const FORBIDDEN_LOCAL_ROOTS = new Set([
    '/', '/etc', '/usr', '/bin', '/sbin', '/var', '/var/www', '/home', '/root'
  ]);

  function isLikelyPlaceholder(val) {
    const low = String(val || '').replace(/[\r\n\u0000-\u001f\u007f]+/g, '').trim().toLowerCase();
    if (!low) return false;
    if (PLACEHOLDER_EXACT.has(low)) return true;
    if (PLACEHOLDER_PREFIXES.some(prefix => low.startsWith(prefix))) return true;
    if (PLACEHOLDER_ANGLE_FULL_RE.test(low)) return true;
    if (PLACEHOLDER_REPEAT_X_RE.test(low)) return true;
    if (PLACEHOLDER_URL_TEMPLATE_RE.test(low)) return true;
    return false;
  }

  /**
   * Tek bir hassas alan değerini sunucu sözleşmesiyle tutarlı biçimde doğrular.
   * Hata mesajları kullanıcının girdiği ham değeri ASLA geri yansıtmaz.
   * @param {string} section - Kanal adı (`githubSync`, `cloudflare`, `serverDeploy`)
   * @param {string} key - Alan adı
   * @param {string} rawValue - Kullanıcının girdiği değer
   * @returns {{ ok: boolean, value: string, error: string }} Doğrulama sonucu
   */
  function validateSingleSensitiveField(section, key, rawValue) {
    const raw = String(rawValue == null ? '' : rawValue);
    if (/[\r\n\u0000]/.test(raw)) {
      return { ok: false, value: '', error: 'Değer satır sonu veya kontrol karakteri içeremez.' };
    }
    const cleaned = raw.replace(/[\r\n\u0000-\u001f\u007f]+/g, '').trim();
    if (!cleaned) {
      return { ok: true, value: '', error: '' };
    }
    if (cleaned.length > 512) {
      return { ok: false, value: '', error: 'Değer en fazla 512 karakter olabilir.' };
    }
    if (isLikelyPlaceholder(cleaned)) {
      return { ok: false, value: '', error: 'Örnek yer tutucu yerine gerçek yapılandırma değerini girin.' };
    }

    if (section === 'serverDeploy' && key === 'sshHost') {
      if (cleaned.startsWith('-') || !HOST_RE.test(cleaned)) {
        return {
          ok: false,
          value: '',
          error: 'Sunucu adresi yalnızca geçerli IP adresi veya alan adı olmalıdır (tire ile başlayamaz, boşluk içeremez).'
        };
      }
      return { ok: true, value: cleaned, error: '' };
    }

    if (
      (section === 'serverDeploy' && (key === 'sshKeyPath' || key === 'sshKnownHosts')) ||
      (section === 'githubSync' && (key === 'sshKeyPath' || key === 'sshKnownHosts'))
    ) {
      if (SHELL_META_RE.test(cleaned)) {
        return { ok: false, value: '', error: 'Dosya yolu kabuk veya kontrol karakteri içeremez.' };
      }
      if (!(cleaned.startsWith('/') || cleaned.startsWith('~/'))) {
        return { ok: false, value: '', error: 'Yol mutlak (/...) veya ev dizini (~/...) biçiminde olmalıdır.' };
      }
      const segs = cleaned.split('/').filter(Boolean);
      if (segs.includes('..') || segs.includes('.')) {
        return { ok: false, value: '', error: 'Dosya yolu üst dizin geçişi (..) içeremez.' };
      }
      return { ok: true, value: cleaned, error: '' };
    }

    if (section === 'serverDeploy' && key === 'agentUrl') {
      if (/\s/.test(cleaned)) {
        return { ok: false, value: '', error: 'Deploy uç nokta adresi boşluk içeremez.' };
      }
      try {
        const parsed = new URL(cleaned);
        const proto = String(parsed.protocol || '').toLowerCase();
        const host = String(parsed.hostname || '').toLowerCase();
        if (!host || parsed.username || parsed.password) {
          return { ok: false, value: '', error: 'URL içinde kullanıcı adı veya parola bulunmamalıdır.' };
        }
        const isLoopback = host === '127.0.0.1' || host === 'localhost' || host === '[::1]' || host === '::1';
        if (proto === 'https:' || (proto === 'http:' && isLoopback)) {
          return { ok: true, value: cleaned, error: '' };
        }
        return {
          ok: false,
          value: '',
          error: 'Uzak uç nokta https:// ile başlamalıdır (http:// yalnız localhost/127.0.0.1 içindir).'
        };
      } catch (e) {
        return { ok: false, value: '', error: 'Geçerli bir URL girin (ör. https://yayin.ornek.org/deploy).' };
      }
    }

    if (section === 'serverDeploy' && key === 'deployToken') {
      if (/\s/.test(cleaned) || cleaned.length < 6) {
        return { ok: false, value: '', error: 'Deploy güvenlik belirteci boşluksuz en az 6 karakter olmalıdır.' };
      }
      return { ok: true, value: cleaned, error: '' };
    }

    if (section === 'serverDeploy' && key === 'localWebRoot') {
      if (SHELL_META_RE.test(cleaned)) {
        return { ok: false, value: '', error: 'Dizin yolu kabuk veya kontrol karakteri içeremez.' };
      }
      if (!cleaned.startsWith('/')) {
        return { ok: false, value: '', error: 'Yerel web kökü mutlaka / ile başlayan mutlak dizin yolu olmalıdır.' };
      }
      const segs = cleaned.split('/').filter(Boolean);
      if (segs.includes('..') || segs.includes('.')) {
        return { ok: false, value: '', error: 'Dizin yolu üst dizin geçişi (..) içeremez.' };
      }
      const norm = cleaned.length > 1 ? cleaned.replace(/\/+$/, '') : cleaned;
      if (FORBIDDEN_LOCAL_ROOTS.has(norm)) {
        return { ok: false, value: '', error: 'Korumalı sistem kök dizini hedef olarak kullanılamaz.' };
      }
      return { ok: true, value: cleaned, error: '' };
    }

    if (section === 'cloudflare' && key === 'zoneId') {
      if (!CLOUDFLARE_ZONE_RE.test(cleaned)) {
        return {
          ok: false,
          value: '',
          error: 'Cloudflare Zone ID yalnızca 16–64 karakterlik harf ve rakamlardan oluşmalıdır.'
        };
      }
      return { ok: true, value: cleaned, error: '' };
    }

    if (section === 'cloudflare' && key === 'apiToken') {
      if (/\s/.test(cleaned) || cleaned.length < 16) {
        return { ok: false, value: '', error: 'Cloudflare API Token boşluksuz en az 16 karakter olmalıdır.' };
      }
      return { ok: true, value: cleaned, error: '' };
    }

    if (section === 'githubSync' && key === 'token') {
      if (/\s/.test(cleaned) || cleaned.length < 12) {
        return { ok: false, value: '', error: 'GitHub erişim belirteci boşluksuz en az 12 karakter olmalıdır.' };
      }
      return { ok: true, value: cleaned, error: '' };
    }

    return { ok: false, value: '', error: 'Alan doğrulanamadı.' };
  }

  /**
   * Formdaki tüm alan hata metinlerini temizler.
   */
  function clearSensitiveFieldErrors() {
    document.querySelectorAll('[data-sensitive-error]').forEach(el => {
      el.textContent = '';
      el.style.display = 'none';
    });
    document.querySelectorAll('.secrets-field-block.has-error').forEach(el => {
      el.classList.remove('has-error');
    });
  }

  /**
   * Belirli bir alan için satır içi hata metnini (ham gizli değer basmadan) gösterir.
   *
   * [TESPİT EDİLEN SÜRÜM: V1.0.0] -> [DÜZELTİLEN SÜRÜM: V9.9.1]
   * [HATA NEDENİ] Sunucu yanıtından gelen `dotPath` metni CSS öznitelik seçicisine ham olarak eklendiğinde tırnak/köşeli parantez içeren değerlerde `DOMException` fırlatabiliyordu.
   * [ÇÖZÜM VE ÖNLEM] `querySelector` birleştirmesi kaldırılarak `getAttribute('data-sensitive-error')` ile birebir dize karşılaştırmasına geçildi.
   * @param {string} dotPath - `kanal.alan` kimliği
   * @param {string} message - Hata mesajı
   */
  function setSensitiveFieldError(dotPath, message) {
    const targetPath = String(dotPath || '');
    const errEl = Array.from(document.querySelectorAll('[data-sensitive-error]'))
      .find(el => el.getAttribute('data-sensitive-error') === targetPath) || null;
    if (errEl) {
      errEl.textContent = String(message || '');
      errEl.style.display = message ? 'block' : 'none';
      const block = errEl.closest('.secrets-field-block');
      if (block) block.classList.toggle('has-error', Boolean(message));
    }
  }

  /**
   * "Hassas Bilgiler" sayfasındaki durum kutusunu günceller.
   * @param {'idle'|'working'|'success'|'warning'|'error'} tone - Geri bildirim tonu
   * @param {string} message - Sır içermeyen yalın Türkçe geri bildirim
   */
  function setSecretsInjectStatus(tone, message) {
    const statusEl = document.getElementById('secretsInjectStatus');
    if (!statusEl) return;
    statusEl.className = tone === 'idle'
      ? 'son-hal-inline-status'
      : ('son-hal-inline-status is-' + tone);
    statusEl.textContent = String(message || '');
  }

  /**
   * Formdaki tüm geçici hassas giriş değerlerini DOM ve bellekten sıfırlar,
   * şifre maskelemesini (`type="password"`) ve onay kutularını güvenli başlangıç durumuna döndürür.
   * Enjeksiyon sonrası, "Formu Temizle" tıklandığında, sekmeden çıkıldığında ve sayfa kapanırken çağrılır.
   * @param {boolean} [showFeedback] - Kullanıcı elle temizlediyse bildirim gösterilsin mi
   */
  function scrubSensitiveFormMemory(showFeedback) {
    const form = document.getElementById('secretsInjectionForm');
    if (form) {
      form.querySelectorAll('input[data-sensitive-field]').forEach(input => {
        input.value = '';
        input.type = 'password';
      });
      form.querySelectorAll('button[data-toggle-secret-input]').forEach(btn => {
        btn.setAttribute('aria-pressed', 'false');
        btn.textContent = 'Göster';
      });
      form.querySelectorAll('input[data-clear-sensitive-field]').forEach(cb => {
        cb.checked = false;
      });
    }
    clearSensitiveFieldErrors();
    if (showFeedback) {
      setSecretsInjectStatus('idle', 'Form girişleri temizlendi ve maskelendi; kayıtlı yerel dosya değiştirilmedi.');
      showToast('Hassas bilgi form alanları temizlendi.');
    }
  }

  /**
   * Kullanıcının formda yazmakta olduğu veriyi silmeden yalnızca kayıtlılık/güvenlik
   * rozetlerini en güncel `SBS.persistence.automationConfigStatus` verisine göre günceller.
   */
  function refreshSecretsStatusBadges() {
    const form = document.getElementById('secretsInjectionForm');
    if (!form) return;
    const ac = SBS.persistence.automationConfigStatus ||
      (SBS.persistence.publishStatus && SBS.persistence.publishStatus.automationConfig) ||
      null;
    const presence = (ac && ac.sensitivePresence) || {};
    const sources = (ac && ac.sensitiveFieldSources) || {};
    const specs = (SBS.guides && typeof SBS.guides.getAllSensitiveFieldSpecs === 'function')
      ? SBS.guides.getAllSensitiveFieldSpecs(SBS.state)
      : [];

    const serverAvailable = Boolean(SBS.persistence.serverSonHalAvailable);
    const serverBadge = document.getElementById('secretsServerBadge');
    if (serverBadge) {
      serverBadge.className = 'history-badge' + (serverAvailable ? ' latest' : '');
      serverBadge.textContent = serverAvailable ? 'Yerel Sunucu Bağlı' : 'Çevrimdışı';
    }
    const statusBox = document.getElementById('secretsInjectStatus');
    if (statusBox && serverAvailable && statusBox.className === 'son-hal-inline-status' && statusBox.textContent.indexOf('bekleniyor') !== -1) {
      statusBox.textContent = 'Hazır: Yalnızca güncellemek istediğiniz hassas alanları doldurup "Bilgileri enjekte et" düğmesine basın; enjeksiyon sonrası form otomatik temizlenir.';
    }

    const guardPill = document.getElementById('secretsGuardPill');
    if (guardPill && ac) {
      const ok = ac.secretGuardOk !== false && ac.ok !== false;
      guardPill.className = 'secrets-shield-pill ' + (ok ? 'is-ok' : 'is-error');
      guardPill.textContent = ok ? 'Güvenlik Kapısı: Temiz' : 'GÜVENLİK ENGELİ';
    }

    const permsPill = document.getElementById('secretsPermsPill');
    if (permsPill && ac) {
      if (!ac.hasLocalConfigFile) {
        permsPill.className = 'secrets-shield-pill is-warn';
        permsPill.textContent = 'Yerel Dosya: Enjeksiyonda Oluşturulacak';
      } else if (ac.localConfigPermsOk) {
        permsPill.className = 'secrets-shield-pill is-ok';
        permsPill.textContent = 'chmod 600 • Hazır';
      } else {
        permsPill.className = 'secrets-shield-pill is-warn';
        permsPill.textContent = 'İzin Sıkılaştırılacak (600)';
      }
    }

    const allBadges = Array.from(document.querySelectorAll('[data-presence-badge]'));
    const allClearWraps = Array.from(document.querySelectorAll('[data-clear-wrap]'));
    specs.forEach(spec => {
      const isSet = Boolean(presence[spec.presenceKey]);
      const src = sources[spec.dotPath] || '';
      const badge = allBadges.find(el => el.getAttribute('data-presence-badge') === spec.dotPath) || null;
      if (badge) {
        if (!isSet) {
          badge.className = 'secrets-presence-badge';
          badge.textContent = 'Boş';
        } else if (src === 'env') {
          badge.className = 'secrets-presence-badge is-env';
          badge.textContent = 'Kayıtlı • Ortam (env)';
        } else if (src === 'legacy_env') {
          badge.className = 'secrets-presence-badge is-env';
          badge.textContent = 'Kayıtlı • .env';
        } else {
          badge.className = 'secrets-presence-badge is-set';
          badge.textContent = 'Kayıtlı • Yerel (0600)';
        }
      }
      const clearWrap = allClearWraps.find(el => el.getAttribute('data-clear-wrap') === spec.dotPath) || null;
      if (clearWrap) {
        clearWrap.style.display = (isSet && src === 'local') ? 'inline-flex' : 'none';
      }
    });
  }

  /**
   * İlgili maskeli giriş alanını geçici olarak gösterir veya tekrar gizler.
   * @param {HTMLButtonElement} btn - Tıklanan göster/gizle düğmesi
   */
  function toggleSecretInputVisibility(btn) {
    if (!btn) return;
    const targetId = btn.getAttribute('data-toggle-secret-input');
    if (!targetId) return;
    const input = document.getElementById(targetId);
    if (!input) return;
    const shouldReveal = input.type === 'password';
    input.type = shouldReveal ? 'text' : 'password';
    btn.setAttribute('aria-pressed', shouldReveal ? 'true' : 'false');
    btn.textContent = shouldReveal ? 'Gizle' : 'Göster';
  }

  /**
   * Formdaki hassas bilgi alanlarını doğrular ve yerel sunucunun güvenli enjeksiyon
   * uç noktasına (`POST /api/automation-config/inject`) göndererek yalnızca `.gitignore`
   * + `chmod 600` korumalı `otomasyon-ayarlari.yerel.json` dosyasına yazar.
   * @param {Event} [event] - Form submit olayı
   * @returns {Promise<Object|null>} Sunucu yanıtı veya hata durumunda null
   */
  async function submitSensitiveInjection(event) {
    if (event && typeof event.preventDefault === 'function') {
      event.preventDefault();
    }
    if (isInjectingSecrets) return null;

    const form = document.getElementById('secretsInjectionForm');
    if (!form) return null;

    clearSensitiveFieldErrors();

    const updates = {
      serverDeploy: {},
      cloudflare: {},
      githubSync: {}
    };
    const clearFields = [];
    let updateCount = 0;
    let firstErrorField = null;

    form.querySelectorAll('input[data-sensitive-field]').forEach(input => {
      const dotPath = String(input.getAttribute('data-sensitive-field') || '').trim();
      const parts = dotPath.split('.');
      if (parts.length !== 2) return;
      const sec = parts[0];
      const key = parts[1];
      const rawVal = input.value;
      if (rawVal === '') return;

      const check = validateSingleSensitiveField(sec, key, rawVal);
      if (!check.ok) {
        setSensitiveFieldError(dotPath, check.error);
        if (!firstErrorField) firstErrorField = input;
      } else if (check.value) {
        updates[sec][key] = check.value;
        updateCount += 1;
      }
    });

    form.querySelectorAll('input[data-clear-sensitive-field]').forEach(cb => {
      if (!cb.checked) return;
      const dotPath = String(cb.getAttribute('data-clear-sensitive-field') || '').trim();
      const parts = dotPath.split('.');
      if (parts.length !== 2) return;
      if (updates[parts[0]] && Object.prototype.hasOwnProperty.call(updates[parts[0]], parts[1])) {
        return;
      }
      clearFields.push(dotPath);
    });

    if (firstErrorField) {
      setSecretsInjectStatus(
        'error',
        'Bazı alanlarda biçim veya güvenlik doğrulaması başarısız oldu; lütfen işaretli alanları düzeltin.'
      );
      if (typeof firstErrorField.focus === 'function') {
        firstErrorField.focus();
      }
      return null;
    }

    if (updateCount === 0 && clearFields.length === 0) {
      setSecretsInjectStatus(
        'warning',
        'Enjekte edilecek en az bir hassas bilgi alanı doldurun veya temizlenecek kayıtlı alan seçin.'
      );
      return null;
    }

    if (SBS.persistence.serverSonHalAvailable === null && typeof SBS.api.detectSonHalEndpoint === 'function') {
      await SBS.api.detectSonHalEndpoint();
    }
    if (!SBS.persistence.serverSonHalAvailable) {
      const offlineMsg =
        'Yerel dosyaya doğrudan enjeksiyon için editörü python3 baslat.py ile başlatın (çevrimdışı file:// modunda tarayıcı yerel dosyaya yazamaz).';
      setSecretsInjectStatus('error', offlineMsg);
      showToast('Yerel sunucu (baslat.py) aktif değil.');
      return null;
    }

    const submitBtn = document.getElementById('injectSecretsBtn');
    isInjectingSecrets = true;
    if (submitBtn) {
      submitBtn.disabled = true;
      submitBtn.textContent = 'Güvenli Enjeksiyon Yapılıyor...';
    }
    setSecretsInjectStatus(
      'working',
      'Hassas bilgiler doğrulanıyor ve 0600 korumalı otomasyon-ayarlari.yerel.json dosyasına enjekte ediliyor...'
    );

    try {
      const res = await fetch('/api/automation-config/inject', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        cache: 'no-store',
        body: JSON.stringify({
          sensitive: updates,
          clearFields: clearFields
        })
      });
      const data = await res.json().catch(() => ({}));

      // Geçici JS bellek referanslarını yanıt geldikten hemen sonra temizle
      updates.serverDeploy = {};
      updates.cloudflare = {};
      updates.githubSync = {};

      if (!res.ok) {
        throw new Error((data && (data.message || data.error)) || ('HTTP ' + res.status));
      }

      if (!data.ok) {
        if (Array.isArray(data.fieldErrors)) {
          data.fieldErrors.forEach(fe => {
            if (fe && fe.field && fe.message) {
              setSensitiveFieldError(fe.field, fe.message);
            }
          });
        }
        setSecretsInjectStatus(
          data.status === 'empty' ? 'warning' : 'error',
          data.message || 'Enjeksiyon doğrulaması tamamlanamadı.'
        );
        return data;
      }

      if (data.configStatus) {
        SBS.persistence.automationConfigStatus = data.configStatus;
      }

      // Başarılı enjeksiyonda tüm gizli girişleri DOM ve bellekten anında temizle
      scrubSensitiveFormMemory(false);
      refreshSecretsStatusBadges();
      setSecretsInjectStatus(
        'success',
        data.message || 'Hassas bilgiler 0600 korumalı otomasyon-ayarlari.yerel.json dosyasına güvenle enjekte edildi.'
      );
      showToast('Hassas bilgiler otomasyon-ayarlari.yerel.json dosyasına enjekte edildi.');

      if (typeof SBS.api.detectPublishPipelineStatus === 'function') {
        SBS.api.detectPublishPipelineStatus().then(() => {
          if (SBS.ui && SBS.ui.activeTab === 'tab-secrets') {
            refreshSecretsStatusBadges();
          }
        }).catch(() => null);
      }
      return data;
    } catch (err) {
      updates.serverDeploy = {};
      updates.cloudflare = {};
      updates.githubSync = {};
      const errMsg = (err && err.message) ? err.message : 'Enjeksiyon isteği tamamlanamadı.';
      setSecretsInjectStatus('error', 'Enjeksiyon hatası: ' + errMsg);
      showToast('Enjeksiyon tamamlanamadı.');
      return null;
    } finally {
      if (submitBtn) {
        submitBtn.disabled = false;
        submitBtn.textContent = 'Bilgileri enjekte et';
      }
      isInjectingSecrets = false;
    }
  }

  SBS.exportGlobals({
    submitSensitiveInjection,
    scrubSensitiveFormMemory,
    refreshSecretsStatusBadges,
    toggleSecretInputVisibility
  });
});
