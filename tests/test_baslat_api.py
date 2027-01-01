import http.client
import json
import os
import tempfile
import threading
import unittest
from http.server import ThreadingHTTPServer

import baslat


class TestBaslatApi(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.orig_saves = baslat.SAVES_DIR
        cls.orig_son_hal = baslat.SON_HAL_DIR
        cls.tmp = tempfile.TemporaryDirectory()
        baslat.SAVES_DIR = os.path.join(cls.tmp.name, 'kayıtlar')
        baslat.SON_HAL_DIR = os.path.join(cls.tmp.name, 'son-hal')
        cls.server = ThreadingHTTPServer(('127.0.0.1', 0), baslat.EditorRequestHandler)
        cls.port = cls.server.server_address[1]
        cls.thread = threading.Thread(target=cls.server.serve_forever, daemon=True)
        cls.thread.start()

    @classmethod
    def tearDownClass(cls):
        cls.server.shutdown()
        cls.server.server_close()
        baslat.SAVES_DIR = cls.orig_saves
        baslat.SON_HAL_DIR = cls.orig_son_hal
        cls.tmp.cleanup()

    def _req(self, method, path, body=None):
        conn = http.client.HTTPConnection('127.0.0.1', self.port, timeout=5)
        try:
            headers = {
                'Host': f'127.0.0.1:{self.port}',
                'Origin': f'http://127.0.0.1:{self.port}',
            }
            data = None
            if body is not None:
                data = json.dumps(body).encode('utf-8')
                headers['Content-Type'] = 'application/json'
            conn.request(method, path, body=data, headers=headers)
            resp = conn.getresponse()
            raw = resp.read()
            return resp.status, dict(resp.getheaders()), raw
        finally:
            conn.close()

    def test_default_port_is_8767(self):
        self.assertEqual(baslat.DEFAULT_PORT, 8767)

    def test_sensitive_root_files_blocked_404(self):
        for secret_path in ('/otomasyon-ayarlari.json', '/otomasyon-ayarlari.yerel.json', '/baslat.py', '/.env', '/contract.md'):
            code, _, _ = self._req('GET', secret_path)
            self.assertEqual(code, 404, msg=f'Expected 404 for {secret_path}, got {code}')

    def test_preview_css_and_export_son_hal_zero_js(self):
        code, _, raw = self._req('POST', '/api/preview/site.css', {'css': 'body{color:#111}'})
        self.assertEqual(code, 200)
        parsed = json.loads(raw.decode('utf-8'))
        self.assertTrue(parsed['ok'])
        self.assertTrue(parsed['url'].startswith('/api/preview/site.css?v='))

        # Reject <script> in /api/export-son-hal
        bad_code, _, _ = self._req('POST', '/api/export-son-hal', {
            'files': [{'path': 'index.html', 'content': '<html><body><script>1</script></body></html>'}]
        })
        self.assertEqual(bad_code, 400)

        # Accept clean Zero-JS bundle
        ok_code, _, ok_raw = self._req('POST', '/api/export-son-hal', {
            'files': [
                {'path': 'index.html', 'content': '<!DOCTYPE html><html><body><h1>Salih Berat YERCEL</h1></body></html>'},
                {'path': 'assets/site.css', 'content': 'body{background:#FAF8F4;}'},
            ]
        })
        self.assertEqual(ok_code, 200)
        ok_data = json.loads(ok_raw.decode('utf-8'))
        self.assertTrue(ok_data['ok'])

        # Serve /son-hal/index.html with strict script-src 'none' CSP
        get_code, headers, html_bytes = self._req('GET', '/son-hal/index.html')
        self.assertEqual(get_code, 200)
        self.assertIn(b'Salih Berat YERCEL', html_bytes)
        csp = headers.get('Content-Security-Policy') or headers.get('content-security-policy') or ''
        self.assertIn("script-src 'none'", csp)

    def test_saves_roundtrip(self):
        payload = {
            'filename': 'kayit_2027-01-01_12-00-00.json',
            'payload': {
                'format': 'salihberatyercel-save-v1',
                'version': 'V1.0.0',
                'savedAt': 1798800000000,
                'revision': 2,
                'notesCount': 4,
                'principlesCount': 4,
                'state': {'notes': [{}, {}, {}, {}], 'principles': [{}, {}, {}, {}]},
            },
        }
        c_post, _, _ = self._req('POST', '/api/saves', payload)
        self.assertEqual(c_post, 200)
        c_list, _, raw_list = self._req('GET', '/api/saves')
        self.assertEqual(c_list, 200)
        listed = json.loads(raw_list.decode('utf-8'))
        self.assertEqual(listed['saves'][0]['notesCount'], 4)


if __name__ == '__main__':
    unittest.main()
