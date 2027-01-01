import os
import re
import unittest

import sync_security as ss


ROOT_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))


class TestSyncSecurity(unittest.TestCase):
    def test_zero_js_audit_rejects_script_handlers_and_dangerous_uris(self):
        samples = [
            '<html><body><script>alert(1)</script></body></html>',
            '<html><body><a onclick="x()">Hi</a></body></html>',
            '<html><body><a href="javascript:alert(1)">Hi</a></body></html>',
            '<html><body><iframe srcdoc="<p>x</p>"></iframe></body></html>',
            '<html><body><object data="x"></object></body></html>',
            '<svg><a xlink:href="javascript:alert(1)">x</a></svg>',
            '<html><head><meta http-equiv="refresh" content="0;url=javascript:alert(1)"></head></html>',
        ]
        for html in samples:
            hits = ss.audit_zero_js_content(html)
            self.assertTrue(len(hits) > 0, msg=f'Should reject: {html}')

    def test_zero_js_audit_accepts_clean_editorial_html(self):
        clean_html = (
            '<!DOCTYPE html><html lang="tr"><head><meta charset="UTF-8">'
            '<meta name="color-scheme" content="light"><title>Salih Berat YERCEL</title>'
            '<link rel="stylesheet" href="assets/site.css?v=12345678"></head>'
            '<body><main><h1>Salih Berat YERCEL</h1>'
            '<input type="radio" name="f" id="f1" checked><label for="f1">Politika</label>'
            '</main></body></html>'
        )
        self.assertEqual(ss.audit_zero_js_content(clean_html), [])

    def test_validate_son_hal_bundle_rejects_js_and_secrets(self):
        with self.assertRaises(ValueError):
            ss.validate_son_hal_bundle([
                {'path': 'index.html', 'content': '<html><body>ok</body></html>'},
                {'path': 'assets/app.js', 'content': 'console.log(1);'},
            ])
        fake_tok = 'ghp' + '_' + ('1234567890' * 3)
        with self.assertRaises(ValueError):
            ss.validate_son_hal_bundle([
                {'path': 'index.html', 'content': f'<html><body>{fake_tok}</body></html>'},
            ])

    def test_placeholder_detection_exact_vs_real_entropy(self):
        self.assertTrue(ss.is_placeholder_value(''))
        self.assertTrue(ss.is_placeholder_value('BURAYA_TOKEN_YAZIN'))
        self.assertTrue(ss.is_placeholder_value('<token>'))
        self.assertTrue(ss.is_placeholder_value('xxxxxxxx'))
        self.assertFalse(ss.is_placeholder_value('aB9xXx7KpQ2mN5vR8tL3wZ'))

    def test_sensitive_path_guard(self):
        self.assertIsNotNone(ss.check_sensitive_path('otomasyon-ayarlari.yerel.json'))
        self.assertIsNotNone(ss.check_sensitive_path('.env'))
        self.assertIsNotNone(ss.check_sensitive_path('id_ed25519'))
        self.assertIsNone(ss.check_sensitive_path('.env.example'))
        self.assertIsNone(ss.check_sensitive_path('otomasyon-ayarlari.json'))

    def test_zero_donor_contamination_in_target_repo(self):
        forbidden = re.compile(
            r'karapurcek|karapürçek|kpm-|altındağ|altindag|dilekce|dilekçe|cimer|'
            r'yurttas-etkinlikleri|kamusal-dosyalar|csv-observation-importer|petition-warning',
            re.IGNORECASE,
        )
        # V1.2.0: Kullanıcı talebiyle ana sayfadaki "Yönettiğim Web Siteleri" alanına eklenen
        # meşru bağlantı/kayıt kimliği (`karapurcekmahallesi.org.tr`, `site-karapurcek`) ve
        # kullanıcının kendi profil kaydına yazdığı üyelik açıklaması izinli;
        # diğer tüm bağlamlarda donor sızıntı taraması tam fail-closed sürer.
        allowed_managed_site_re = re.compile(
            r'(?:https?://)?karapurcekmahallesi\.org\.tr/?|\bsite-karapurcek\b|Ankara / Altındağ örgütündeyim\.',
            re.IGNORECASE,
        )
        hits = []
        for dp, dns, fns in os.walk(ROOT_DIR):
            dns[:] = [d for d in dns if d not in ('.git', '__pycache__', 'kayıtlar')]
            for fn in fns:
                if fn in ('test_sync_security.py', 'DEGISIKLIKLER.md'):
                    continue
                if os.path.splitext(fn)[1].lower() in ('.png', '.ico', '.webp', '.jpg', '.jpeg', '.gif', '.pyc'):
                    continue
                fp = os.path.join(dp, fn)
                rel = os.path.relpath(fp, ROOT_DIR).replace(os.sep, '/')
                try:
                    with open(fp, 'r', encoding='utf-8') as f:
                        txt = f.read()
                except (OSError, UnicodeDecodeError):
                    continue
                sanitized_txt = allowed_managed_site_re.sub('', txt)
                m = forbidden.search(sanitized_txt)
                if m:
                    hits.append(f'{rel}: {m.group(0)}')
        self.assertEqual(hits, [], msg=f'Donor contamination detected: {hits}')

    def test_exported_son_hal_zero_js_and_zero_inline_style(self):
        son_hal = os.path.join(ROOT_DIR, 'son-hal')
        if not os.path.isdir(son_hal):
            return
        inline_style_re = re.compile(r'\sstyle\s*=', re.IGNORECASE)
        for dp, _, fns in os.walk(son_hal):
            for fn in sorted(fns):
                self.assertFalse(fn.lower().endswith('.js'), msg=f'Forbidden JS file: {fn}')
                if fn.lower().endswith(('.html', '.svg')):
                    fp = os.path.join(dp, fn)
                    with open(fp, 'r', encoding='utf-8') as f:
                        txt = f.read()
                    self.assertEqual(ss.audit_zero_js_content(txt), [], msg=f'Zero-JS violation in {fn}')
                    if fn.lower().endswith('.html'):
                        self.assertIsNone(inline_style_re.search(txt), msg=f'CSP inline style in {fn}')


if __name__ == '__main__':
    unittest.main()
