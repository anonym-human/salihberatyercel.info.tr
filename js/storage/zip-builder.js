/**
 * @fileoverview Sıfır harici bağımlılıklı, `TextEncoder` UTF-8 bayt uzunluklu,
 * IEEE 802.3 CRC-32 doğrulamalı ve `0x0800` UTF-8 bayraklı PKZIP STORE
 * (yöntem 0) `.zip` arşiv üreticisini sağlar.
 */
window.SalihBeratStudio.registerModule('storage/zip-builder', function (SBS) {
  'use strict';

  const CRC32_TABLE = (function buildCrc32Table() {
    const table = new Uint32Array(256);
    for (let i = 0; i < 256; i++) {
      let c = i;
      for (let k = 0; k < 8; k++) {
        c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
      }
      table[i] = c >>> 0;
    }
    return table;
  })();

  /**
   * Bayt dizisi için IEEE 802.3 CRC-32 sağlama toplamını hesaplar.
   * @param {Uint8Array} bytes - Girdi baytları
   * @returns {number} İşaretsiz 32-bit CRC değeri
   */
  function computeCrc32(bytes) {
    let crc = 0xffffffff;
    for (let i = 0; i < bytes.length; i++) {
      crc = CRC32_TABLE[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
    }
    return (crc ^ 0xffffffff) >>> 0;
  }

  /**
   * Tarih nesnesini PKZIP MS-DOS zaman ve tarih ikilisine çevirir.
   * @param {Date} [dateObj] - Tarih nesnesi
   * @returns {{dosTime: number, dosDate: number}} DOS zaman/tarih alanları
   */
  function toDosDateTime(dateObj) {
    const d = (dateObj instanceof Date && !isNaN(dateObj.getTime())) ? dateObj : new Date();
    const year = Math.max(1980, d.getFullYear());
    const month = d.getMonth() + 1;
    const day = d.getDate();
    const hours = d.getHours();
    const minutes = d.getMinutes();
    const seconds = Math.floor(d.getSeconds() / 2);
    const dosTime = ((hours & 0x1f) << 11) | ((minutes & 0x3f) << 5) | (seconds & 0x1f);
    const dosDate = (((year - 1980) & 0x7f) << 9) | ((month & 0x0f) << 5) | (day & 0x1f);
    return { dosTime, dosDate };
  }

  /**
   * ZIP içi göreli dosya yolunu güvenli biçimde normalleştirir (`../` ve mutlak yolları eler).
   * @param {string} rawPath - Ham dosya yolu
   * @returns {string} Güvenli göreli yol
   */
  function normalizeZipEntryPath(rawPath) {
    const segments = String(rawPath || '')
      .replace(/\\/g, '/')
      .replace(/^\/+/, '')
      .split('/')
      .filter(seg => seg && seg !== '.' && seg !== '..');
    if (!segments.length) {
      throw new Error('Geçersiz ZIP girdi yolu: ' + String(rawPath));
    }
    return segments.join('/');
  }

  /**
   * Verilen dosya girdilerinden standart PKZIP STORE `.zip` ikili tamponunu üretir.
   * @param {Array<{path: string, content: string|Uint8Array}>} entries - Paketlenecek dosyalar
   * @returns {Uint8Array} Tam `.zip` dosyası bayt dizisi
   */
  function createZipBytes(entries) {
    const list = Array.isArray(entries) ? entries : [];
    const encoder = new TextEncoder();
    const { dosTime, dosDate } = toDosDateTime(new Date());

    const localChunks = [];
    const centralChunks = [];
    const seenPaths = new Set();
    let localOffset = 0;

    list.forEach(entry => {
      if (!entry) return;
      const cleanPath = normalizeZipEntryPath(entry.path);
      if (seenPaths.has(cleanPath)) return;
      seenPaths.add(cleanPath);

      const nameBytes = encoder.encode(cleanPath);
      let dataBytes;
      if (entry.content instanceof Uint8Array) {
        dataBytes = entry.content;
      } else if (entry.encoding === 'base64') {
        if (SBS.assets && typeof SBS.assets.base64ToUint8Array === 'function') {
          dataBytes = SBS.assets.base64ToUint8Array(entry.content);
        } else {
          const bin = atob(String(entry.content || ''));
          dataBytes = new Uint8Array(bin.length);
          for (let i = 0; i < bin.length; i++) dataBytes[i] = bin.charCodeAt(i);
        }
      } else {
        dataBytes = encoder.encode(String(entry.content || ''));
      }
      const crc = computeCrc32(dataBytes);
      const size = dataBytes.length >>> 0;

      // Local File Header (30 bayt + dosya adı)
      const localHeader = new Uint8Array(30 + nameBytes.length);
      const lv = new DataView(localHeader.buffer);
      lv.setUint32(0, 0x04034b50, true); // Local file header signature
      lv.setUint16(4, 20, true);         // Version needed to extract (2.0)
      lv.setUint16(6, 0x0800, true);     // UTF-8 filename flag
      lv.setUint16(8, 0, true);          // Compression method: STORE
      lv.setUint16(10, dosTime, true);
      lv.setUint16(12, dosDate, true);
      lv.setUint32(14, crc, true);
      lv.setUint32(18, size, true);
      lv.setUint32(22, size, true);
      lv.setUint16(26, nameBytes.length, true);
      lv.setUint16(28, 0, true);         // Extra field length
      localHeader.set(nameBytes, 30);

      localChunks.push(localHeader, dataBytes);

      // Central Directory Header (46 bayt + dosya adı)
      const centralHeader = new Uint8Array(46 + nameBytes.length);
      const cv = new DataView(centralHeader.buffer);
      cv.setUint32(0, 0x02014b50, true); // Central file header signature
      cv.setUint16(4, 0x031e, true);     // Version made by (Unix / 3.0)
      cv.setUint16(6, 20, true);         // Version needed
      cv.setUint16(8, 0x0800, true);     // UTF-8 flag
      cv.setUint16(10, 0, true);         // STORE
      cv.setUint16(12, dosTime, true);
      cv.setUint16(14, dosDate, true);
      cv.setUint32(16, crc, true);
      cv.setUint32(20, size, true);
      cv.setUint32(24, size, true);
      cv.setUint16(28, nameBytes.length, true);
      cv.setUint16(30, 0, true);         // Extra field length
      cv.setUint16(32, 0, true);         // Comment length
      cv.setUint16(34, 0, true);         // Disk number start
      cv.setUint16(36, 0, true);         // Internal file attrs
      cv.setUint32(38, (0o100644 << 16) >>> 0, true); // External file attrs
      cv.setUint32(42, localOffset >>> 0, true);
      centralHeader.set(nameBytes, 46);

      centralChunks.push(centralHeader);
      localOffset += localHeader.length + dataBytes.length;
    });

    const centralOffset = localOffset;
    let centralSize = 0;
    centralChunks.forEach(chunk => { centralSize += chunk.length; });

    // End of Central Directory Record (22 bayt)
    const eocd = new Uint8Array(22);
    const ev = new DataView(eocd.buffer);
    const entryCount = centralChunks.length;
    ev.setUint32(0, 0x06054b50, true);
    ev.setUint16(4, 0, true);
    ev.setUint16(6, 0, true);
    ev.setUint16(8, entryCount, true);
    ev.setUint16(10, entryCount, true);
    ev.setUint32(12, centralSize >>> 0, true);
    ev.setUint32(16, centralOffset >>> 0, true);
    ev.setUint16(20, 0, true);

    const totalBytes = centralOffset + centralSize + eocd.length;
    const out = new Uint8Array(totalBytes);
    let cursor = 0;
    localChunks.forEach(chunk => {
      out.set(chunk, cursor);
      cursor += chunk.length;
    });
    centralChunks.forEach(chunk => {
      out.set(chunk, cursor);
      cursor += chunk.length;
    });
    out.set(eocd, cursor);
    return out;
  }

  /**
   * Verilen dosya girdilerinden `application/zip` MIME tipli `Blob` üretir.
   * @param {Array<{path: string, content: string|Uint8Array}>} entries - Paketlenecek dosyalar
   * @returns {Blob} İndirmeye hazır ZIP ikili nesnesi
   */
  function createZipBlob(entries) {
    const zipBytes = createZipBytes(entries);
    return new Blob([zipBytes], { type: 'application/zip' });
  }

  SBS.zip.computeCrc32 = computeCrc32;
  SBS.zip.createZipBytes = createZipBytes;
  SBS.zip.createZipBlob = createZipBlob;
});
