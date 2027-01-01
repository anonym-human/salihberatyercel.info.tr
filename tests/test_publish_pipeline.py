import os
import re
import tempfile
import unittest

import publish_pipeline as pp


class TestPublishPipeline(unittest.TestCase):
    def test_four_ssot_version_anchors_are_consistent(self):
        res = pp.verify_project_version_anchors(root_dir=pp.ROOT_DIR)
        self.assertTrue(res['ok'], msg=f'Version anchor mismatches: {res}')
        self.assertEqual(res['anchorsCount'], 10)
        self.assertEqual(res['mismatches'], [])
        self.assertRegex(res['version'], r'^V\d+\.\d+\.\d+$')
        self.assertEqual(res['version'], pp.detect_project_version(pp.ROOT_DIR))

    def test_local_copy_deploy_copies_clean_files_and_prunes_orphans(self):
        with tempfile.TemporaryDirectory() as src, tempfile.TemporaryDirectory() as dst:
            os.makedirs(os.path.join(src, 'assets'), exist_ok=True)
            with open(os.path.join(src, 'index.html'), 'w', encoding='utf-8') as f:
                f.write('<!DOCTYPE html><html><body>Salih Berat YERCEL</body></html>')
            with open(os.path.join(src, 'assets', 'site.css'), 'w', encoding='utf-8') as f:
                f.write('body { margin: 0; }')
            with open(os.path.join(dst, 'orphan.html'), 'w', encoding='utf-8') as f:
                f.write('stale')

            res = pp._deploy_via_local_copy(src, dst)
            self.assertTrue(res['ok'], msg=str(res))
            self.assertTrue(os.path.isfile(os.path.join(dst, 'index.html')))
            self.assertTrue(os.path.isfile(os.path.join(dst, 'assets', 'site.css')))
            self.assertFalse(os.path.exists(os.path.join(dst, 'orphan.html')))

    def test_bump_patch_version(self):
        self.assertEqual(pp.bump_patch_version('V1.0.0'), 'V1.0.1')
        self.assertEqual(pp.bump_patch_version('V2.3.9'), 'V2.3.10')


if __name__ == '__main__':
    unittest.main()
