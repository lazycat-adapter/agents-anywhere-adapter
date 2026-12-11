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
else:
    event['archive'] = Path(args[-2]).read_text()
    attempt = 1 + sum(e['tool'] == 'crane' for e in events)
    code = 1 if attempt <= int(os.environ['PUSH_FAILURES']) else 0
events.append(event)
capture.write_text(json.dumps(events))
sys.exit(code)
"""


class BuildImageTest(unittest.TestCase):
    def run_build(self, push_failures, build_exit=0):
        with tempfile.TemporaryDirectory() as temp:
            temp = Path(temp)
            for tool in ("docker", "crane"):
                path = temp / tool
                path.write_text(FAKE_TOOL)
                path.chmod(0o755)
            capture = temp / "events.json"
            env = dict(PATH=str(temp) + os.pathsep + os.environ["PATH"],
                       TOOL_CAPTURE=str(capture), PUSH_FAILURES=str(push_failures), BUILD_EXIT=str(build_exit),
                       LAZYCAT_SOURCE_DIR="/selected upstream", LAZYCAT_SOURCE_REVISION="a" * 40,
                       LAZYCAT_TARGET_PLATFORM="linux/amd64", LAZYCAT_OUTPUT_IMAGE="ttl.sh/test:24h")
            with patch.dict(os.environ, env), patch.object(build_image.time, "sleep"), redirect_stdout(io.StringIO()):
                result = build_image.main()
            events = json.loads(capture.read_text())
            archives = [e["args"][-2] for e in events if e["tool"] == "crane"]
            self.assertTrue(all(not Path(p).exists() for p in archives), "temporary archive leaked")
            return result, events

    def test_retry_reuses_the_built_archive(self):
        code, events = self.run_build(push_failures=2)
        self.assertEqual(code, 0)
        self.assertEqual([e["tool"] for e in events], ["docker", "crane", "crane", "crane"])
        pushes = events[1:]
        self.assertEqual(len({e["args"][-2] for e in pushes}), 1)
        self.assertTrue(all(e["archive"] == "built once" for e in pushes))

    def test_upload_failure_stops_packaging_after_bounded_attempts(self):
        code, events = self.run_build(push_failures=99)
        self.assertNotEqual(code, 0)
        self.assertEqual([e["tool"] for e in events], ["docker", "crane", "crane", "crane"])

    def test_build_failure_does_not_upload(self):
        code, events = self.run_build(push_failures=0, build_exit=9)
        self.assertEqual(code, 9)
        self.assertEqual([e["tool"] for e in events], ["docker"])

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
