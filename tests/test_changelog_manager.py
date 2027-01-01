import os
import tempfile
import unittest

import changelog_manager as cm


class TestChangelogManager(unittest.TestCase):
    def test_append_parse_and_100kb_rotation(self):
        with tempfile.TemporaryDirectory() as tmp:
            active = os.path.join(tmp, 'DEGISIKLIKLER.md')
            archive_dir = os.path.join(tmp, 'Arşiv', 'Değişiklikler')

            r1 = cm.append_changelog_entry(
                active, archive_dir,
                version='V1.0.0', kind='FEATURE',
                summary='İlk sürüm', files=['Editör.html'],
                description='Temel şasi kuruldu.',
                max_bytes=1200, root_dir=tmp,
            )
            self.assertTrue(r1['ok'])
            self.assertFalse(r1['rotated'])
            self.assertEqual(r1['entry']['id'], 'CHG-000001')

            r2 = cm.append_changelog_entry(
                active, archive_dir,
                version='V1.0.1', kind='BUGFIX',
                summary='İkinci kayıt ile rotasyon testi', files=['baslat.py'],
                description='A' * 900,
                max_bytes=1200, root_dir=tmp,
            )
            self.assertTrue(r2['ok'])
            self.assertTrue(r2['rotated'])
            self.assertEqual(r2['entry']['id'], 'CHG-000002')
            self.assertTrue(os.path.isfile(r2['archivePath']))

            unsynced = cm.collect_unsynced_entries(
                active, archive_dir,
                checkpoint={'lastSyncedSeq': 1, 'lastSyncedId': 'CHG-000001'},
                root_dir=tmp,
            )
            self.assertEqual([e['id'] for e in unsynced['entries']], ['CHG-000002'])
            self.assertEqual(unsynced['usedArchives'], [])

    def test_release_notes_extracts_version(self):
        with tempfile.TemporaryDirectory() as tmp:
            active = os.path.join(tmp, 'DEGISIKLIKLER.md')
            archive_dir = os.path.join(tmp, 'Arşiv', 'Değişiklikler')
            cm.append_changelog_entry(
                active, archive_dir,
                version='V1.0.0', kind='FEATURE',
                summary='Salih Berat YERCEL platform ilk sürümü',
                files=['Editör.html', 'contract.md'],
                description='Sıfır-JS kişisel düşünce platformu kuruldu.',
                root_dir=tmp,
            )
            rel = cm.build_release_notes_for_tag('v1.0.0', active, archive_dir, root_dir=tmp)
            self.assertTrue(rel['found'])
            self.assertIn('Salih Berat YERCEL', rel['notes'])
            self.assertIn('CHG-000001', rel['notes'])


if __name__ == '__main__':
    unittest.main()
