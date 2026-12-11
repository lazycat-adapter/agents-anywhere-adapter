"""A stalled upload must be bounded and retries must not rebuild the source."""
from contextlib import redirect_stdout
import importlib.util
import io
import json
import os
from pathlib import Path
import sys
import tempfile
import time
import unittest
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location("build_image", ROOT / "scripts/build_image.py")
build_image = importlib.util.module_from_spec(spec)
spec.loader.exec_module(build_image)

FAKE_TOOL = """#!/usr/bin/env python3
import json, os, sys
from pathlib import Path
capture = Path(os.environ['TOOL_CAPTURE'])
events = json.loads(capture.read_text()) if capture.exists() else []
tool = Path(sys.argv[0]).name
args = sys.argv[1:]
event = {'tool': tool, 'args': args}
if tool == 'docker':
    Path(args[args.index('--output')+1].split('dest=', 1)[1]).write_bytes(b'built once')
    code = int(os.environ.get('BUILD_EXIT', '0'))
elif args[0] == 'config':
    code = 0 if os.environ['REUSE_IMAGE'] == '1' else 1
    if code == 0:
        print(json.dumps({'os': 'linux', 'architecture': 'amd64', 'config': {'Labels': {
            'org.opencontainers.image.source': os.environ['SOURCE_REPOSITORY'],
            'org.opencontainers.image.revision': os.environ['LAZYCAT_SOURCE_REVISION'],
            'io.lazycat.build.fingerprint': os.environ['REUSE_FINGERPRINT'],
        }}}))
elif args[0] == 'push':
    event['archive'] = Path(args[-2]).read_text()
    attempt = 1 + sum(e['args'][0] == 'push' for e in events)
    code = 1 if attempt <= int(os.environ['PUSH_FAILURES']) else 0
elif args[0] == 'digest':
    event['anonymous_config'] = json.loads((Path(os.environ['DOCKER_CONFIG'])/'config.json').read_text())
    code = int(os.environ['ANON_EXIT'])
else:
    raise AssertionError(args)
events.append(event)
capture.write_text(json.dumps(events))
sys.exit(code)
"""


class BuildImageTest(unittest.TestCase):
    def run_build(self, push_failures=0, build_exit=0, reuse=False, public=True, matching=True):
        with tempfile.TemporaryDirectory() as temp:
            temp = Path(temp)
            for tool in ("docker", "crane"):
                path = temp / tool
                path.write_text(FAKE_TOOL)
                path.chmod(0o755)
            capture = temp / "events.json"
            env = dict(PATH=str(temp) + os.pathsep + os.environ["PATH"],
                       TOOL_CAPTURE=str(capture), PUSH_FAILURES=str(push_failures), BUILD_EXIT=str(build_exit),
                       REUSE_IMAGE=str(int(reuse)), ANON_EXIT="0" if public else "1",
                       SOURCE_REPOSITORY=build_image.SOURCE_REPOSITORY,
                       REUSE_FINGERPRINT="sha256:" + ("b" if matching else "c") * 64,
                       LAZYCAT_SOURCE_DIR="/selected upstream", LAZYCAT_SOURCE_REVISION="a" * 40,
                       LAZYCAT_BUILD_FINGERPRINT="sha256:" + "b" * 64,
                       LAZYCAT_TARGET_PLATFORM="linux/amd64",
                       LAZYCAT_OUTPUT_IMAGE="ghcr.io/lazycat-adapter/agents-anywhere-adapter:2.2.2-abcdef123456")
            with patch.dict(os.environ, env), patch.object(build_image.time, "sleep"), redirect_stdout(io.StringIO()):
                result = build_image.main()
            events = json.loads(capture.read_text())
            archives = [e["args"][-2] for e in events if e["args"][0] == "push"]
            self.assertTrue(all(not Path(p).exists() for p in archives), "temporary archive leaked")
            return result, events

    def test_retry_reuses_the_built_archive(self):
        code, events = self.run_build(push_failures=2)
        self.assertEqual(code, 0)
        self.assertEqual([e["args"][0] for e in events], ["config", "buildx", "push", "push", "push", "digest"])
        pushes = [e for e in events if e["args"][0] == "push"]
        self.assertEqual(len({e["args"][-2] for e in pushes}), 1)
        self.assertTrue(all(e["archive"] == "built once" for e in pushes))
        self.assertEqual(events[-1]["anonymous_config"], {})

    def test_upload_failure_stops_packaging_after_bounded_attempts(self):
        code, events = self.run_build(push_failures=99)
        self.assertNotEqual(code, 0)
        self.assertEqual([e["args"][0] for e in events], ["config", "buildx", "push", "push", "push"])

    def test_build_failure_does_not_upload(self):
        code, events = self.run_build(push_failures=0, build_exit=9)
        self.assertEqual(code, 9)
        self.assertEqual([e["args"][0] for e in events], ["config", "buildx"])

    def test_private_package_stops_before_lazycat_copy(self):
        code, events = self.run_build(public=False)
        self.assertNotEqual(code, 0)
        self.assertEqual([e["args"][0] for e in events], ["config", "buildx", "push", "digest"])
        self.assertEqual(events[-1]["anonymous_config"], {})

    def test_public_package_retry_reuses_matching_uploaded_image(self):
        code, events = self.run_build(reuse=True)
        self.assertEqual(code, 0)
        self.assertEqual([e["args"][0] for e in events], ["config", "digest"])

    def test_existing_tag_with_different_fingerprint_is_not_overwritten(self):
        code, events = self.run_build(reuse=True, matching=False)
        self.assertEqual(code, 2)
        self.assertEqual([e["args"][0] for e in events], ["config"])

    def test_hung_process_is_terminated_with_heartbeat_and_timeout(self):
        output = io.StringIO()
        started = time.monotonic()
        with patch.object(build_image, "HEARTBEAT", 0.05), redirect_stdout(output):
            code = build_image.run_stage("Upload", [sys.executable, "-c", "import time; time.sleep(30)"], 0.2)
        self.assertEqual(code, 124)
        self.assertLess(time.monotonic() - started, 5)
        self.assertIn("still running", output.getvalue())
        self.assertIn("timed out", output.getvalue())


if __name__ == "__main__":
    unittest.main()
