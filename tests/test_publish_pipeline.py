import json
import os
import shutil
import stat
import subprocess
import tempfile
import threading
import unittest
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from unittest import mock

import automation_config as ac
import github_repo_bridge as grb
import publish_pipeline as pp


def _copy_anchor_files(dst_root):
    rel_files = (
        'Editör.html',
        'js/core/namespace.js',
        'js/core/defaults.js',
        'contract.md',
        'README.md',
        'DEGISIKLIKLER.md',
    )
    for rel in rel_files:
        src_p = os.path.join(pp.ROOT_DIR, *rel.split('/'))
        dst_p = os.path.join(dst_root, *rel.split('/'))
        os.makedirs(os.path.dirname(dst_p), exist_ok=True)
        shutil.copyfile(src_p, dst_p)


class _MockGitHubApiState:
    def __init__(self, description='', status_get=200, status_patch=200, fail_message=''):
        self.description = description
        self.status_get = status_get
        self.status_patch = status_patch
        self.fail_message = fail_message
        self.calls = []


def _start_mock_github_api(state):
    class Handler(BaseHTTPRequestHandler):
        def log_message(self, fmt, *args):
            return

        def _send_json(self, code, payload):
            raw = json.dumps(payload, ensure_ascii=False).encode('utf-8')
            self.send_response(code)
            self.send_header('Content-Type', 'application/json; charset=utf-8')
            self.send_header('Content-Length', str(len(raw)))
            self.end_headers()
            self.wfile.write(raw)

        def do_GET(self):
            state.calls.append(('GET', self.path, None))
            if state.status_get != 200:
                self._send_json(state.status_get, {'message': state.fail_message or 'forbidden'})
                return
            self._send_json(200, {'description': state.description, 'full_name': 'salihberatyercel/salihberatyercel.info.tr'})

        def do_PATCH(self):
            length = int(self.headers.get('Content-Length') or 0)
            body = json.loads(self.rfile.read(length).decode('utf-8')) if length else {}
            state.calls.append(('PATCH', self.path, body))
            if state.status_patch != 200:
                self._send_json(state.status_patch, {'message': state.fail_message or 'insufficient scope'})
                return
            if 'description' in body:
                state.description = body['description']
            self._send_json(200, {'description': state.description, 'full_name': 'salihberatyercel/salihberatyercel.info.tr'})

    server = ThreadingHTTPServer(('127.0.0.1', 0), Handler)
    port = server.server_address[1]
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    return server, f'http://127.0.0.1:{port}'


class TestPublishPipeline(unittest.TestCase):
    def test_five_ssot_version_anchors_are_consistent(self):
        res = pp.verify_project_version_anchors(root_dir=pp.ROOT_DIR)
        self.assertTrue(res['ok'], msg=f'Version anchor mismatches: {res}')
        self.assertEqual(res['anchorsCount'], 11)
        self.assertIn('README.md::header_version', res['anchors'])
        self.assertEqual(res['anchors']['README.md::header_version'], res['version'])
        self.assertEqual(res['mismatches'], [])
        self.assertRegex(res['version'], r'^V\d+\.\d+\.\d+$')
        self.assertEqual(res['version'], pp.detect_project_version(pp.ROOT_DIR))

    def test_verify_versions_detects_readme_and_editor_drift(self):
        with tempfile.TemporaryDirectory() as tmp:
            _copy_anchor_files(tmp)
            readme_p = os.path.join(tmp, 'README.md')
            with open(readme_p, 'r', encoding='utf-8') as f:
                orig_readme = f.read()
            drifted_readme = orig_readme.replace(f'`{pp.detect_project_version(tmp)}`', '`V1.2.0`', 1)
            with open(readme_p, 'w', encoding='utf-8') as f:
                f.write(drifted_readme)

            res = pp.verify_project_version_anchors(root_dir=tmp)
            self.assertFalse(res['ok'])
            self.assertTrue(any('README.md::header_version' in mm for mm in res['mismatches']), msg=str(res))

            # Restore README, break Editör.html badge
            with open(readme_p, 'w', encoding='utf-8') as f:
                f.write(orig_readme)
            ed_p = os.path.join(tmp, 'Editör.html')
            with open(ed_p, 'r', encoding='utf-8') as f:
                orig_ed = f.read()
            with open(ed_p, 'w', encoding='utf-8') as f:
                f.write(orig_ed.replace(f'• {pp.detect_project_version(tmp)}</span>', '• V1.0.0</span>', 1))

            res2 = pp.verify_project_version_anchors(root_dir=tmp)
            self.assertFalse(res2['ok'])
            self.assertTrue(any('Editör.html::badge' in mm for mm in res2['mismatches']), msg=str(res2))

    def test_atomic_version_bump_and_rollback_on_mid_failure(self):
        with tempfile.TemporaryDirectory() as tmp:
            _copy_anchor_files(tmp)
            anchor_paths = [
                os.path.join(tmp, 'Editör.html'),
                os.path.join(tmp, 'js', 'core', 'namespace.js'),
                os.path.join(tmp, 'js', 'core', 'defaults.js'),
                os.path.join(tmp, 'contract.md'),
                os.path.join(tmp, 'README.md'),
            ]
            before_map = {}
            for p in anchor_paths:
                with open(p, 'r', encoding='utf-8') as f:
                    before_map[p] = f.read()

            old_ver = pp.detect_project_version(tmp)
            next_ver = pp.bump_patch_version(old_ver)

            # Happy path: all 5 anchors updated consistently
            snapshots = pp.sync_project_version_anchors(tmp, next_ver)
            self.assertEqual(len(snapshots), 5)
            ver_after = pp.verify_project_version_anchors(tmp)
            self.assertTrue(ver_after['ok'], msg=str(ver_after))
            self.assertEqual(ver_after['version'], next_ver)
            self.assertEqual(ver_after['anchors']['README.md::header_version'], next_ver)

            # Rollback restores all 5 files byte-for-byte
            pp._restore_file_snapshots(snapshots)
            for p, old_txt in before_map.items():
                with open(p, 'r', encoding='utf-8') as f:
                    self.assertEqual(f.read(), old_txt, msg=f'Rollback mismatch for {p}')

            # Mid-flight write failure triggers automatic rollback
            real_atomic = pp._atomic_write_text
            calls = {'n': 0}

            def fail_on_third(filepath, content_str):
                calls['n'] += 1
                if calls['n'] == 3:
                    raise OSError('simulated disk full')
                return real_atomic(filepath, content_str)

            with mock.patch.object(pp, '_atomic_write_text', side_effect=fail_on_third):
                with self.assertRaises(OSError):
                    pp.sync_project_version_anchors(tmp, next_ver)

            for p, old_txt in before_map.items():
                with open(p, 'r', encoding='utf-8') as f:
                    self.assertEqual(f.read(), old_txt, msg=f'Mid-failure rollback mismatch for {p}')

    def test_repo_metadata_sync_patch_idempotency_dry_run_and_secret_masking(self):
        fake_token = 'ghp' + '_' + ('TestSecretToken9876543210' * 1)
        with tempfile.TemporaryDirectory() as tmp:
            pub_path = os.path.join(tmp, ac.PUBLIC_CONFIG_FILENAME)
            with open(pub_path, 'w', encoding='utf-8') as f:
                doc = ac.build_tracked_public_document()
                doc['public']['githubSync']['remoteUrl'] = 'https://github.com/salihberatyercel/salihberatyercel.info.tr'
                json.dump(doc, f, ensure_ascii=False, indent=2)
            local_path = os.path.join(tmp, ac.LOCAL_CONFIG_FILENAME)
            local_doc = ac.build_local_config_document(
                public_section=doc['public'],
                sensitive_section={'githubSync': {'token': fake_token}},
            )
            with open(local_path, 'w', encoding='utf-8') as f:
                json.dump(local_doc, f, ensure_ascii=False, indent=2)
            os.chmod(local_path, stat.S_IRUSR | stat.S_IWUSR)

            # 1) Existing description with V1.2.0 -> dry_run does GET only, no PATCH
            state = _MockGitHubApiState(description='Platform açıklaması (V1.2.0)')
            server, api_base = _start_mock_github_api(state)
            try:
                dry_res = grb.sync_github_repo_metadata(
                    root_dir=tmp,
                    version='V1.2.5',
                    dry_run=True,
                    api_base=api_base,
                )
                self.assertEqual(dry_res['status'], 'dry_run')
                self.assertTrue(dry_res['wouldUpdate'])
                self.assertFalse(dry_res['updated'])
                self.assertEqual([c[0] for c in state.calls], ['GET'])

                # 2) Live update sends PATCH
                state.calls.clear()
                upd_res = grb.sync_github_repo_metadata(
                    root_dir=tmp,
                    version='V1.2.5',
                    dry_run=False,
                    api_base=api_base,
                )
                self.assertEqual(upd_res['status'], 'updated')
                self.assertTrue(upd_res['updated'])
                self.assertEqual(state.description, 'Platform açıklaması (V1.2.5)')
                self.assertEqual([c[0] for c in state.calls], ['GET', 'PATCH'])
                self.assertNotIn(fake_token, json.dumps(upd_res))

                # 3) Idempotency: re-running with same version sends NO PATCH
                state.calls.clear()
                idem_res = grb.sync_github_repo_metadata(
                    root_dir=tmp,
                    version='V1.2.5',
                    dry_run=False,
                    api_base=api_base,
                )
                self.assertEqual(idem_res['status'], 'already_synced')
                self.assertFalse(idem_res['updated'])
                self.assertEqual([c[0] for c in state.calls], ['GET'])

                # 4) Description without version & without template -> noop, no PATCH
                state.description = 'Açıklamada sürüm yok.'
                state.calls.clear()
                noop_res = grb.sync_github_repo_metadata(
                    root_dir=tmp,
                    version='V1.2.5',
                    dry_run=False,
                    api_base=api_base,
                )
                self.assertEqual(noop_res['status'], 'noop')
                self.assertEqual([c[0] for c in state.calls], ['GET'])

                # 5) Explicit template with {version} -> PATCH sent
                state.calls.clear()
                tpl_res = grb.sync_github_repo_metadata(
                    root_dir=tmp,
                    version='V1.2.5',
                    description_template='Salih Berat YERCEL ({version}) — Zero-JS',
                    dry_run=False,
                    api_base=api_base,
                )
                self.assertEqual(tpl_res['status'], 'updated')
                self.assertEqual(state.description, 'Salih Berat YERCEL (V1.2.5) — Zero-JS')
                self.assertEqual([c[0] for c in state.calls], ['GET', 'PATCH'])
            finally:
                server.shutdown()
                server.server_close()

            # 6) Insufficient token scope (403) + secret leak check
            state_403 = _MockGitHubApiState(
                description='Platform (V1.2.0)',
                status_get=200,
                status_patch=403,
                fail_message=f'Forbidden for token {fake_token}',
            )
            server_403, api_base_403 = _start_mock_github_api(state_403)
            try:
                perm_res = grb.sync_github_repo_metadata(
                    root_dir=tmp,
                    version='V1.2.5',
                    dry_run=False,
                    api_base=api_base_403,
                )
                self.assertTrue(perm_res['ok'])
                self.assertTrue(perm_res['nonBlocking'])
                self.assertEqual(perm_res['status'], 'insufficient_permission')
                self.assertNotIn(fake_token, json.dumps(perm_res))
            finally:
                server_403.shutdown()
                server_403.server_close()

    def test_end_to_end_pipeline_with_bare_git_repo_and_mock_github_api(self):
        with tempfile.TemporaryDirectory() as tmp:
            project_dir = os.path.join(tmp, 'proj')
            bare_dir = os.path.join(tmp, 'remote.git')
            local_web = os.path.join(tmp, 'webroot')
            os.makedirs(project_dir, exist_ok=True)
            _copy_anchor_files(project_dir)

            # Minimal son-hal output
            son_hal = os.path.join(project_dir, 'son-hal')
            os.makedirs(os.path.join(son_hal, 'assets'), exist_ok=True)
            with open(os.path.join(son_hal, 'index.html'), 'w', encoding='utf-8') as f:
                f.write('<!DOCTYPE html><html lang="tr"><body><h1>Salih Berat YERCEL</h1></body></html>')
            with open(os.path.join(son_hal, 'assets', 'site.css'), 'w', encoding='utf-8') as f:
                f.write('body { margin: 0; }')

            # Initialize bare remote
            subprocess.run(['git', 'init', '--bare', '--initial-branch=main', bare_dir], check=True, capture_output=True)

            # Configure automation files (public + 0600 local)
            fake_token = 'ghp' + '_' + 'PipelineMockToken1234567890'
            pub_doc = ac.build_tracked_public_document()
            pub_doc['public']['serverDeploy']['method'] = 'local_copy'
            pub_doc['public']['cloudflare']['purgeOnPublish'] = False
            pub_doc['public']['githubSync']['remoteUrl'] = 'https://github.com/salihberatyercel/salihberatyercel.info.tr'
            pub_doc['public']['githubSync']['autoTagReleases'] = False
            pub_doc['public']['publishOptions']['syncRepoMetadataOnPublish'] = True
            with open(os.path.join(project_dir, ac.PUBLIC_CONFIG_FILENAME), 'w', encoding='utf-8') as f:
                json.dump(pub_doc, f, ensure_ascii=False, indent=2)

            local_doc = ac.build_local_config_document(
                public_section=pub_doc['public'],
                sensitive_section={
                    'serverDeploy': {'localWebRoot': local_web},
                    'githubSync': {'token': fake_token},
                },
            )
            local_cfg_path = os.path.join(project_dir, ac.LOCAL_CONFIG_FILENAME)
            with open(local_cfg_path, 'w', encoding='utf-8') as f:
                json.dump(local_doc, f, ensure_ascii=False, indent=2)
            os.chmod(local_cfg_path, stat.S_IRUSR | stat.S_IWUSR)

            old_ver = pp.detect_project_version(project_dir)
            state = _MockGitHubApiState(description='Test Platform (V1.2.0)')
            server, api_base = _start_mock_github_api(state)
            try:
                # Seed mock repo by calling pipeline with github_overrides pointing to bare repo
                # Force isolated worktree remote to bare_dir via env override
                with mock.patch.dict(os.environ, {'GITHUB_SYNC_REMOTE_URL': bare_dir}), \
                        mock.patch.object(grb, 'parse_github_owner_repo', return_value=('salihberatyercel', 'salihberatyercel.info.tr')):
                    res = pp.run_full_publish_pipeline(
                        root_dir=project_dir,
                        son_hal_dir=son_hal,
                        skip_cloudflare_purge=True,
                        github_overrides={
                            'remote_url': bare_dir,
                            'allow_local_remote': True,
                            'no_tag': True,
                        },
                        github_api_base=api_base,
                    )
                self.assertTrue(res['ok'], msg=str(res))
                self.assertEqual(res['overallStatus'], 'success', msg=str(res))
                self.assertTrue(os.path.isfile(os.path.join(local_web, 'index.html')))
                ver_after = pp.verify_project_version_anchors(project_dir)
                self.assertTrue(ver_after['ok'], msg=str(ver_after))
                self.assertEqual(ver_after['anchors']['README.md::header_version'], res['version'])
                self.assertEqual(res['stages']['github']['repoMetadata']['status'], 'updated', msg=str(res['stages']['github']))
                self.assertEqual(state.description, f"Test Platform ({res['version']})")
                self.assertEqual([c[0] for c in state.calls], ['GET', 'PATCH'])
                self.assertNotIn(fake_token, json.dumps(res))
            finally:
                server.shutdown()
                server.server_close()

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
