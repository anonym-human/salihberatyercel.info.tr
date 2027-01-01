import json
import os
import stat
import tempfile
import unittest

import automation_config as ac


class TestAutomationConfig(unittest.TestCase):
    def test_schema_version_and_tracked_public_config_clean(self):
        self.assertEqual(ac.SCHEMA_VERSION, 'sby-automation-config/v1')
        status = ac.get_automation_config_status(root_dir=ac.ROOT_DIR)
        self.assertTrue(status['ok'], msg=str(status))
        self.assertTrue(status['secretGuardOk'])
        self.assertEqual(status['publicSummary']['domain'], 'salihberatyercel.info.tr')
        self.assertFalse(status['publicSummary']['autoPurgeOnExport'])
        self.assertFalse(status['publicSummary']['autoSyncOnExport'])

    def test_tracked_sensitive_field_blocks_fail_closed(self):
        bad_doc = ac.build_tracked_public_document()
        bad_doc['sensitive']['cloudflare']['apiToken'] = 'real_secret_token_value_123456'
        findings = ac.inspect_tracked_public_config_for_secrets(bad_doc)
        self.assertTrue(len(findings) >= 1)
        self.assertEqual(findings[0]['rule'], 'RULE_TRACKED_CONFIG_SECRET')
        self.assertNotIn('real_secret_token_value_123456', findings[0]['message'])

    def test_inject_local_sensitive_values_creates_0600_and_never_leaks(self):
        with tempfile.TemporaryDirectory() as tmp:
            pub_path = os.path.join(tmp, ac.PUBLIC_CONFIG_FILENAME)
            with open(pub_path, 'w', encoding='utf-8') as f:
                json.dump(ac.build_tracked_public_document(), f, ensure_ascii=False, indent=2)

            res = ac.inject_local_sensitive_values(
                root_dir=tmp,
                updates={
                    'cloudflare': {
                        'zoneId': 'a1b2c3d4e5f6g7h8i9j0k1l2',
                        'apiToken': 'cf_test_token_value_9876543210',
                    },
                    'serverDeploy': {
                        'localWebRoot': '/tmp/sby-unit-webroot',
                    },
                },
            )
            self.assertTrue(res['ok'], msg=str(res))
            self.assertNotIn('cf_test_token_value_9876543210', json.dumps(res))

            local_path = os.path.join(tmp, ac.LOCAL_CONFIG_FILENAME)
            self.assertTrue(os.path.isfile(local_path))
            mode = stat.S_IMODE(os.stat(local_path).st_mode)
            self.assertEqual(mode, 0o600)

            with open(pub_path, 'r', encoding='utf-8') as f:
                pub_after = json.load(f)
            self.assertEqual(pub_after['sensitive']['cloudflare']['apiToken'], '')

    def test_update_public_rejects_sensitive_keys_and_secrets(self):
        with tempfile.TemporaryDirectory() as tmp:
            pub_path = os.path.join(tmp, ac.PUBLIC_CONFIG_FILENAME)
            with open(pub_path, 'w', encoding='utf-8') as f:
                json.dump(ac.build_tracked_public_document(), f, ensure_ascii=False, indent=2)

            fake_gh_token = 'ghp' + '_' + ('1234567890' * 3)
            res = ac.update_public_automation_config(
                root_dir=tmp,
                updates={'sensitive': {'githubSync': {'token': fake_gh_token}}},
            )
            self.assertFalse(res['ok'])
            self.assertIn(res['status'], ('security_error', 'secret_blocked'))

    def test_redact_secrets_masks_runtime_values(self):
        secret = 'ghp' + '_' + 'SuperSecretTokenValue1234567890'
        out = ac.redact_secrets(f'Header Bearer {secret} failed', (secret,))
        self.assertNotIn(secret, out)
        self.assertIn('***', out)


if __name__ == '__main__':
    unittest.main()
