import os
import re
import stat
import subprocess
import unittest

ROOT_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))


class TestDebian13AndCi(unittest.TestCase):
    def test_githooks_portable_and_executable(self):
        for name in ('pre-commit', 'commit-msg', 'pre-push'):
            path = os.path.join(ROOT_DIR, '.githooks', name)
            self.assertTrue(os.path.isfile(path))
            mode = stat.S_IMODE(os.stat(path).st_mode)
            self.assertTrue(bool(mode & stat.S_IXUSR), msg=f'{name} must be executable')
            with open(path, 'r', encoding='utf-8') as f:
                txt = f.read()
            self.assertIn('git rev-parse --show-toplevel', txt)

    def test_ci_release_gitattributes_license(self):
        for rel in (
            '.github/workflows/ci.yml',
            '.github/workflows/release.yml',
            '.github/pull_request_template.md',
            '.gitattributes',
            'LICENSE',
            'deploy/debian13/nginx-512mb.conf',
            'deploy/debian13/nginx-site.conf.template',
            'deploy/debian13/cloudflared-512mb.conf',
            'deploy/debian13/kurulum-github-sync.sh',
            'deploy/debian13/github-sync.env.example',
            'deploy/debian13/site-github-sync@.path',
            'deploy/debian13/site-github-sync@.service',
        ):
            self.assertTrue(os.path.isfile(os.path.join(ROOT_DIR, *rel.split('/'))), msg=f'Missing {rel}')

        with open(os.path.join(ROOT_DIR, 'LICENSE'), 'r', encoding='utf-8') as f:
            lic = f.read()
        self.assertIn('GNU GENERAL PUBLIC LICENSE', lic)
        self.assertIn('Version 3', lic)

        sh_path = os.path.join(ROOT_DIR, 'deploy', 'debian13', 'kurulum-github-sync.sh')
        with open(sh_path, 'r', encoding='utf-8') as f:
            sh_txt = f.read()
        self.assertIn('salihberatyercel.info.tr', sh_txt)
        proc = subprocess.run(['bash', '-n', sh_path], capture_output=True, text=True)
        self.assertEqual(proc.returncode, 0, msg=f'bash -n failed: {proc.stderr}')

    def test_debian13_templates_match_guide_ssot(self):
        with open(os.path.join(ROOT_DIR, 'deploy', 'debian13', 'nginx-512mb.conf'), encoding='utf-8') as f:
            nginx_512 = f.read()
        active_lines = [ln.strip() for ln in nginx_512.splitlines() if ln.strip() and not ln.strip().startswith('#')]
        active_joined = '\n'.join(active_lines)
        for dup in ('sendfile', 'tcp_nopush', 'gzip', 'server_tokens'):
            self.assertNotRegex(
                active_joined,
                rf'\b{dup}\b',
                msg=f'nginx-512mb.conf must not duplicate stock Debian 13 directive: {dup}',
            )
        self.assertIn('open_file_cache max=256 inactive=60s;', active_joined)

        with open(os.path.join(ROOT_DIR, 'deploy', 'debian13', 'nginx-site.conf.template'), encoding='utf-8') as f:
            nginx_site = f.read()
        self.assertIn("script-src 'none'", nginx_site)
        self.assertIn('error_page 404 /404.html;', nginx_site)
        self.assertIn('location = /404.html', nginx_site)
        self.assertIn(r'location ~* \.pdf$', nginx_site)
        self.assertNotIn('return 301', nginx_site)

        with open(os.path.join(ROOT_DIR, 'deploy', 'debian13', 'cloudflared-512mb.conf'), encoding='utf-8') as f:
            cf_512 = f.read()
        for token in ('GOMEMLIMIT=96MiB', 'GOGC=50', 'MemoryHigh=112M', 'MemoryMax=140M', 'MemorySwapMax=64M', 'TasksMax=64', 'Nice=5'):
            self.assertIn(token, cf_512)

        with open(os.path.join(ROOT_DIR, 'js', 'guides', 'publish-guide-content.js'), encoding='utf-8') as f:
            guide_js = f.read()
        for required in (
            'cloudflared.sources',
            'Signed-By: /usr/share/keyrings/cloudflare-main.gpg',
            'TUNEL_UUID',
            '--overwrite-dns',
            'code: 1003',
            '512mb-limit.conf',
            'GOMEMLIMIT=96MiB',
            'MemoryMax=140M',
            '99-rockpis-512mb.conf',
            'directive is duplicate',
            'error_page 404 /404.html;',
            'Email Address Obfuscation',
            'Always Use HTTPS',
            'return 301',
            'site-github-sync@',
            'rsync kod 11',
            'Start with a Zone policy',
            "without \\'workflow\\' scope",
            'cert.pem',
            'MEVCUT_TUNEL_UUID',
            'cfargotunnel.com',
            'CNAME flattening',
            'Email Protection',
            'email-decode.min.js',
            'Real User Monitoring',
            'beacon.min.js',
            'Disable automatic setup',
        ):
            self.assertIn(required, guide_js, msg=f'publish-guide-content.js missing critical topic: {required}')

        with open(os.path.join(ROOT_DIR, 'js', 'guides', 'secrets-guide-content.js'), encoding='utf-8') as f:
            secrets_js = f.read()
        secrets_body = secrets_js.split('registerModule(', 1)[-1]
        self.assertIn('st.site && st.site.publicRepoUrl', secrets_body)
        self.assertNotIn('st.about', secrets_body)
        forbidden_terms = (
            'kara' + 'purcek',
            'maha' + 'lle',
            'muh' + 'tar',
            'dile' + 'kce',
            'iletisim.html',
            'Kara' + 'purcekStudio',
            'kent sorunu',
            'otobüs saha gözlem',
        )
        for forbidden_term in forbidden_terms:
            self.assertIsNone(re.search(re.escape(forbidden_term), guide_js, re.IGNORECASE), msg=f'Leak in publish-guide-content.js: {forbidden_term}')
            self.assertIsNone(re.search(re.escape(forbidden_term), secrets_js, re.IGNORECASE), msg=f'Leak in secrets-guide-content.js: {forbidden_term}')


if __name__ == '__main__':
    unittest.main()
