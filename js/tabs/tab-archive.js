/**
 * @fileoverview "Yedek & Arşiv" (`tab-archive`) editör sekmesi:
 * `kayıtlar/` anlık yedek yönetimi, taşınabilir JSON içe/dışa aktarım ve
 * varsayılan başlangıç verilerine sıfırlama işlemlerini sunar.
 */
window.SalihBeratStudio.registerModule('tabs/tab-archive', function (SBS) {
  'use strict';

  const { escapeHtml, formatTimeShort } = SBS.utils;

  function renderArchiveTab() {
    const p = SBS.persistence;
    const notes = Array.isArray(SBS.state.notes) ? SBS.state.notes : [];
    const activeNotes = notes.filter(n => n && n.suspended !== true).length;
    const meta = SBS.state.__editorMeta || {};

    const channelLabel = p.serverSavesAvailable
      ? 'Yerel Sunucu (/api/saves -> kayıtlar/)'
      : ((p.savesDirHandle && p.savesDirPermissionGranted)
          ? ('File System Access (' + p.savesDirHandle.name + '/)')
          : 'Tarayıcı Belleği (localStorage + IndexedDB)');

    return `
      <div class="section-title">
        <span>Yedekleme ve Kayıt Arşivi</span>
        <span class="history-badge">Rev #${Number(meta.revision) || 1}</span>
      </div>

      <div class="card-box">
        <div class="card-box-header">
          <span>Aktif Kalıcılık Kanalı</span>
          <span class="history-badge ${p.serverSavesAvailable ? 'latest' : ''}">${escapeHtml(channelLabel)}</span>
        </div>
        <p class="hint-box" style="margin-bottom:12px;">
          Şu anda <strong>${notes.length}</strong> not (${activeNotes} aktif), <strong>${(SBS.state.principles || []).length}</strong> ilke ve ${SBS.state.portraitPhoto && SBS.state.portraitPhoto.src ? '<strong>özel portre fotoğrafı</strong>' : '<strong>SVG portre yer tutucusu</strong>'} kayıtlıdır.
          ${p.lastJsonSaveName ? (' Son anlık kayıt: <code>' + escapeHtml(p.lastJsonSaveName) + '</code> (' + escapeHtml(formatTimeShort(p.lastJsonSaveTime)) + ').') : ''}
        </p>
        <div style="display:flex; flex-wrap:wrap; gap:8px;">
          <button type="button" class="action-btn amber" onclick="saveEditorSnapshot()">kayıtlar/ Anlık Kayıt Al (Ctrl+S)</button>
          <button type="button" class="action-btn" onclick="openSavesHistoryModal()">Geçmiş Kayıtları Aç</button>
          <button type="button" class="action-btn" onclick="linkSavesDirectory(false)">kayıtlar/ Klasörü Bağla</button>
        </div>
      </div>

      <div class="card-box">
        <div class="card-box-header">
          <span>Taşınabilir JSON Yedekleme</span>
          <span class="history-badge">Sır İçermez</span>
        </div>
        <p class="hint-box" style="margin-bottom:12px;">
          Dışa aktarılan JSON yedeği hiçbir gizli anahtar, PAT veya sunucu kimlik bilgisi içermez; başka bir bilgisayara güvenle taşıyabilirsiniz.
        </p>
        <div style="display:flex; flex-wrap:wrap; gap:8px; align-items:center;">
          <button type="button" class="action-btn primary" onclick="exportJsonBackup()">JSON Yedeği İndir</button>
          <label class="action-btn" style="cursor:pointer;">
            JSON Yedeği İçe Aktar
            <input type="file" accept="application/json,.json" style="display:none;" onchange="importJsonBackup(event)">
          </label>
        </div>
      </div>

      <div class="card-box">
        <div class="card-box-header">
          <span>Başlangıç Verilerine Sıfırla</span>
        </div>
        <p class="hint-box" style="margin-bottom:12px;">
          Tarayıcı belleğindeki mevcut içeriği temizleyip Salih Berat YERCEL başlangıç şablonuna döner (<code>kayıtlar/</code> içindeki eski dosyalar silinmez).
        </p>
        <button type="button" class="btn-sm btn-danger" onclick="resetStateToDefault()">Varsayılan Verilere Sıfırla</button>
      </div>
    `;
  }

  SBS.tabs['tab-archive'] = renderArchiveTab;
});
