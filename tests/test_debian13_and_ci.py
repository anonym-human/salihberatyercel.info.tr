import os
import stat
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
        ):
            self.assertTrue(os.path.isfile(os.path.join(ROOT_DIR, *rel.split('/'))), msg=f'Missing {rel}')

        with open(os.path.join(ROOT_DIR, 'LICENSE'), 'r', encoding='utf-8') as f:
            lic = f.read()
        self.assertIn('GNU GENERAL PUBLIC LICENSE', lic)
        self.assertIn('Version 3', lic)

        with open(os.path.join(ROOT_DIR, 'deploy', 'debian13', 'kurulum-github-sync.sh'), 'r', encoding='utf-8') as f:
            sh_txt = f.read()
        self.assertIn('salihberatyercel.info.tr', sh_txt)


if __name__ == '__main__':
    unittest.main()
