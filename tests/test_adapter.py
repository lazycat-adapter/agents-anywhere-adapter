"""Regression checks for the exported Cloner adapter's two build paths."""
import json
import os
from pathlib import Path
import re
import subprocess
import tempfile
import unittest

import yaml

ROOT = Path(__file__).resolve().parents[1]


def document(name):
    return yaml.safe_load((ROOT / name).read_text())


class AdapterTest(unittest.TestCase):
    def test_local_and_ci_pack_the_same_manifest_without_source_archive(self):
        action = document("lazycat-action.yml")
        build = document("lzc-build.yml")
        self.assertEqual(action["project"]["build_config"], "lzc-build.yml")
        self.assertEqual(build["manifest"], "./lzc-manifest.yml")
        self.assertFalse(build.get("buildscript"))
        self.assertFalse(build.get("images"))
        manifest = document("lzc-manifest.yml")
        for service in ("web", "postgres", "redis"):
            self.assertTrue(manifest["services"][service]["image"].startswith("registry.lazycat.cloud/"))
        self.assertEqual(document("package.yml")["package"], "cloud.lazycat.app.agentsanywhere")

    def test_tracks_supported_stable_major_and_publishes_to_ghcr(self):
        action = document("lazycat-action.yml")
        tags = re.compile(action["source"]["select"]["tag_regex"])
        self.assertIsNotNone(tags.fullmatch("v2.2.0"))
        for tag in ("v3.0.0", "v2.3.0-beta.1", "v2.3.0-rc.1"):
            self.assertIsNone(tags.fullmatch(tag))
        image = action["build"]["prepare"]["output_image"].format(version="2.2.1", fingerprint="abcdef123456")
        self.assertEqual(image, "ghcr.io/lazycat-adapter/agents-anywhere-adapter:2.2.1-abcdef123456")
        update = document(".github/workflows/update.yml")["jobs"]["update"]
        self.assertEqual(update["permissions"]["packages"], "write")
        self.assertTrue(update["with"]["login-ghcr"])

    def test_prepare_uses_selected_upstream_context_and_adapter_dockerfile(self):
        action = document("lazycat-action.yml")
        with tempfile.TemporaryDirectory() as temp:
            temp = Path(temp)
            source = temp / "selected upstream"
            source.mkdir()
            binary = temp / "bin"
            binary.mkdir()
            docker = binary / "docker"
            docker.write_text("#!/usr/bin/env python3\nimport json,os,sys\nfrom pathlib import Path\nargs=sys.argv[1:]\nPath(os.environ['CAPTURE']).write_text(json.dumps(args))\nPath(args[args.index('--output')+1].split('dest=',1)[1]).write_bytes(b'image archive')\n")
            docker.chmod(0o755)
            crane = binary / "crane"
            crane.write_text("#!/usr/bin/env python3\nimport json,os,sys\nfrom pathlib import Path\nif sys.argv[1] == 'config': sys.exit(1)\nif sys.argv[1] == 'push': assert Path(sys.argv[2]).read_bytes() == b'image archive'\nif sys.argv[1] == 'digest': assert json.loads((Path(os.environ['DOCKER_CONFIG'])/'config.json').read_text()) == {}\n")
            crane.chmod(0o755)
            capture = temp / "command.json"
            env = dict(os.environ, PATH=str(binary) + os.pathsep + os.environ["PATH"], CAPTURE=str(capture),
                       LAZYCAT_SOURCE_DIR=str(source), LAZYCAT_SOURCE_REVISION="a" * 40,
                       LAZYCAT_TARGET_PLATFORM="linux/amd64",
                       LAZYCAT_BUILD_FINGERPRINT="sha256:" + "b" * 64,
                       LAZYCAT_OUTPUT_IMAGE="ghcr.io/lazycat-adapter/agents-anywhere-adapter:2.2.2-abcdef123456")
            env.pop("LAZYCAT_SOURCE_URL", None)
            subprocess.run(["sh", "-eu", "-c", action["build"]["prepare"]["command"]], cwd=ROOT, env=env, check=True)
            args = json.loads(capture.read_text())
            self.assertEqual(args[:2], ["buildx", "build"])
            self.assertEqual(args[-1], str(source))
            self.assertEqual(args[args.index("-f") + 1], "image/Dockerfile")
            self.assertIn("org.opencontainers.image.revision=" + "a" * 40, args)
            self.assertIn("org.opencontainers.image.source=https://github.com/lazycat-adapter/agents-anywhere-adapter", args)
            self.assertIn("io.lazycat.build.fingerprint=sha256:" + "b" * 64, args)
            self.assertNotIn("--push", args)
            self.assertTrue(args[args.index("--output") + 1].startswith("type=docker,dest="))
            workflow = (ROOT / ".github/workflows/update.yml").read_text()
            self.assertIn("enable-image-staging: true", workflow)

    def test_persistent_services_and_protected_login_integrations(self):
        manifest = document("lzc-manifest.yml")
        app, services = manifest["application"], manifest["services"]
        self.assertEqual(app["routes"], ["/=http://web:8000"])
        self.assertEqual(app["public_path"], ["/api/v2"])
        for service, bind in (("postgres", "/lzcapp/var/postgres:/var/lib/postgresql/data"),
                              ("redis", "/lzcapp/var/redis:/data"), ("web", "/lzcapp/var/files:/data")):
            self.assertIn(bind, services[service]["binds"])
        self.assertEqual(set(services["web"]["depends_on"]), {"postgres", "redis"})
        injections = {item["id"]: item for item in app["injects"]}
        for name in ("aa-setup-token-read", "aa-setup-token-commit", "aa-auth-request", "aa-auth-response", "aa-auth-browser", "lazycat-file-bridge", "open-save-chooser"):
            self.assertTrue(injections[name]["auth_required"])
        for injection in app["injects"]:
            for operation in injection["do"]:
                prefix = "file:///lzcapp/pkg/"
                src = operation.get("src", "")
                if src.startswith(prefix):
                    self.assertTrue((ROOT / src[len(prefix):]).is_file(), src)


if __name__ == "__main__":
    unittest.main()
