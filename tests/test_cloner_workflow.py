import json
import os
from pathlib import Path
import subprocess
import tempfile
import unittest
import hashlib
import yaml

ROOT = Path(__file__).resolve().parents[1]


class ClonerWorkflowTest(unittest.TestCase):
    def test_build_only_and_candidate_identity(self):
        workflow = yaml.safe_load((ROOT / '.github/workflows/cloner-build.yml').read_text())
        steps = workflow['jobs']['build']['steps']
        candidate = next(step for step in steps if step.get('id') == 'candidate')
        self.assertEqual(candidate['with']['operation'], 'check')
        self.assertEqual(candidate['env']['LZC_API_HOST'], '${{ secrets.LZC_API_HOST }}')
        self.assertEqual(candidate['env']['LZC_API_TOKEN'], '${{ secrets.LZC_API_TOKEN }}')
        self.assertTrue(candidate['with']['force-rebuild'])
        self.assertEqual(workflow['permissions']['contents'], 'read')
        self.assertFalse(any('publish-official' in str(step) for step in steps))
        strategy = next(step['run'] for step in steps if step.get('name', '').startswith('Select build-only'))
        prepare = next(step['run'] for step in steps if step.get('name', '').startswith('Prepare verified'))
        with tempfile.TemporaryDirectory() as td:
            target = Path(td)
            (target / 'lazycat-action.yml').write_bytes((ROOT / 'lazycat-action.yml').read_bytes())
            subprocess.run(['bash', '-e', '-c', strategy], cwd=td, check=True)
            self.assertEqual(yaml.safe_load((target / 'cloner-action.yml').read_text())['update']['strategy'], 'pull')
            data = b'candidate lpk bytes'
            lpk = target / 'candidate.lpk'
            lpk.write_bytes(data)
            env = dict(os.environ, CANDIDATE_LPK=str(lpk), CANDIDATE_SHA256=hashlib.sha256(data).hexdigest(),
                       CANDIDATE_PACKAGE='cloud.lazycat.app.agentsanywhere', CANDIDATE_VERSION='2.2.3',
                       CANDIDATE_SOURCE=json.dumps(dict(revision='a' * 40, version='2.2.0')),
                       CANDIDATE_IMAGES='[]', CANDIDATE_FINGERPRINT='b' * 64,
                       CLONER_REQUEST_ID='cloner-unique', GITHUB_RUN_ID='42',
                       GITHUB_REPOSITORY='lazycat-adapter/agents-anywhere-adapter', GITHUB_SHA='c' * 40)
            subprocess.run(['bash', '-e', '-c', prepare], cwd=td, env=env, check=True)
            manifest = json.loads((target / 'cloner-output/build.json').read_text())
            self.assertEqual(manifest['request_id'], 'cloner-unique')
            self.assertEqual(manifest['run_id'], 42)
            self.assertEqual(manifest['repository_commit'], 'c' * 40)
            self.assertEqual((target / 'cloner-output/application.lpk').read_bytes(), data)
            env['CANDIDATE_SHA256'] = '0' * 64
            failed = subprocess.run(['bash', '-e', '-c', prepare], cwd=td, env=env, capture_output=True)
            self.assertNotEqual(failed.returncode, 0)
