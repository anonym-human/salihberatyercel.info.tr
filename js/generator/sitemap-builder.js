/**
 * @fileoverview Sitemap 0.9 (`sitemap.xml`, `404.html` hariç) ve `robots.txt` üreticisi.
 */
window.SalihBeratStudio.registerModule('generator/sitemap-builder', function (SBS) {
  'use strict';

  function xmlEscape(str) {
    return String(str || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&apos;');
  }

  function buildSitemapXml(manifest) {
    const items = (Array.isArray(manifest) ? manifest : []).filter(m => m && m.filename !== '404.html');
    const urlNodes = items.map(item => `  <url>
    <loc>${xmlEscape(item.loc)}</loc>
    <lastmod>${xmlEscape(item.lastmod || '')}</lastmod>
    <changefreq>${xmlEscape(item.changefreq || 'weekly')}</changefreq>
    <priority>${xmlEscape(item.priority || '0.8')}</priority>
  </url>`).join('\n');

    return `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${urlNodes}
</urlset>
`;
  }

  function buildRobotsTxt(baseUrl) {
    const cleanBase = String(baseUrl || 'https://salihberatyercel.info.tr').replace(/\/+$/, '');
    return `User-agent: *
Allow: /

Sitemap: ${cleanBase}/sitemap.xml
`;
  }

  SBS.generator.buildSitemapXml = buildSitemapXml;
  SBS.generator.buildRobotsTxt = buildRobotsTxt;
});
