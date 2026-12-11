#!/usr/bin/env python3
"""Build once, then upload the same image with bounded retries."""
import json
import os
from pathlib import Path
import signal
import subprocess
import tempfile
import time

BUILD_TIMEOUT = 30 * 60
PUSH_TIMEOUT = 10 * 60
PUSH_ATTEMPTS = 3
HEARTBEAT = 15
RETRY_DELAY = 5
CHECK_TIMEOUT = 60
SOURCE_REPOSITORY = "https://github.com/lazycat-adapter/agents-anywhere-adapter"
PACKAGE_SETTINGS = "https://github.com/orgs/lazycat-adapter/packages/container/agents-anywhere-adapter/settings"


def stop(process):
    try:
        os.killpg(process.pid, signal.SIGTERM)
        process.wait(timeout=10)
    except (ProcessLookupError, subprocess.TimeoutExpired):
        pass
    finally:
        # Also stop children if the parent exited before they did.
        try:
            os.killpg(process.pid, signal.SIGKILL)
        except ProcessLookupError:
            pass
        process.wait()


def run_stage(name, command, timeout, environment=None):
    print(f"{name}: starting (timeout {timeout:g}s)", flush=True)
    started = time.monotonic()
    with subprocess.Popen(command, start_new_session=True, env=environment) as process:
        try:
            while True:
                elapsed = time.monotonic() - started
                remaining = timeout - elapsed
                if remaining <= 0:
                    print(f"{name}: timed out after {elapsed:.0f}s", flush=True)
                    stop(process)
                    return 124
                try:
                    code = process.wait(timeout=min(HEARTBEAT, remaining))
                    elapsed = time.monotonic() - started
                    print(f"{name}: exited {code} after {elapsed:.0f}s", flush=True)
                    return code
                except subprocess.TimeoutExpired:
                    elapsed = time.monotonic() - started
                    print(f"{name}: still running, elapsed {elapsed:.0f}s", flush=True)
        except BaseException:
            stop(process)
            raise


def reuse_published_image(image, platform, revision, fingerprint):
    print(f"Checking for an existing image: {image}", flush=True)
    try:
        result = subprocess.run(
            ["crane", "config", "--platform", platform, image],
            capture_output=True, text=True, timeout=CHECK_TIMEOUT,
        )
    except subprocess.TimeoutExpired:
        print("Existing image lookup timed out; continuing with a fresh build", flush=True)
        return False
    if result.returncode:
        return False
    metadata = json.loads(result.stdout)
    labels = metadata.get("config", {}).get("Labels", {})
    expected = {
        "org.opencontainers.image.source": SOURCE_REPOSITORY,
        "org.opencontainers.image.revision": revision,
        "io.lazycat.build.fingerprint": fingerprint,
    }
    if (f"{metadata.get('os')}/{metadata.get('architecture')}" != platform
            or any(labels.get(key) != value for key, value in expected.items())):
        raise ValueError("Existing image has different build metadata; refusing to overwrite it")
    print("Reusing the published image with matching source, fingerprint and platform", flush=True)
    return True


def verify_public_image(image, platform):
    with tempfile.TemporaryDirectory(prefix="agents-anywhere-anonymous-") as temp:
        (Path(temp) / "config.json").write_text("{}")
        environment = dict(os.environ, DOCKER_CONFIG=temp)
        code = run_stage("Verify anonymous GHCR pull", [
            "crane", "digest", "--platform", platform, image,
        ], CHECK_TIMEOUT, environment)
    if code:
        print(
            "Unable to verify anonymous access. GHCR packages are private on first publish.\n"
            f"Set this package to Public if needed: {PACKAGE_SETTINGS}\n"
            "Then run the workflow on main again; it can reuse the uploaded image. "
            "Check registry connectivity if the package is already public. "
            "LazyCat copy and packaging have not started.",
            flush=True,
        )
    return code


def main():
    source = os.environ["LAZYCAT_SOURCE_DIR"]
    revision = os.environ["LAZYCAT_SOURCE_REVISION"]
    platform = os.environ["LAZYCAT_TARGET_PLATFORM"]
    image = os.environ["LAZYCAT_OUTPUT_IMAGE"]
    fingerprint = os.environ["LAZYCAT_BUILD_FINGERPRINT"]
    ghcr = image.startswith("ghcr.io/")
    if ghcr:
        try:
            if reuse_published_image(image, platform, revision, fingerprint):
                return verify_public_image(image, platform)
        except (ValueError, TypeError) as error:
            print(str(error), flush=True)
            return 2
    dockerfile = Path("image/Dockerfile")
    if not dockerfile.is_file():
        dockerfile = Path(source) / "docker/Dockerfile"

    with tempfile.TemporaryDirectory(prefix="agents-anywhere-image-") as temp:
        archive = Path(temp) / "image.tar"
        code = run_stage("Build image", [
            "docker", "buildx", "build", "--platform", platform,
            "--progress", "plain", "--provenance=false", "--sbom=false",
            "--label", f"org.opencontainers.image.revision={revision}",
            "--label", f"org.opencontainers.image.source={SOURCE_REPOSITORY}",
            "--label", f"io.lazycat.build.fingerprint={fingerprint}",
            "--tag", image, "--output", f"type=docker,dest={archive}",
            "-f", str(dockerfile), source,
        ], BUILD_TIMEOUT)
        if code:
            return code

        print(f"Image archive ready: {archive.stat().st_size} bytes; uploading to {image}", flush=True)
        for attempt in range(1, PUSH_ATTEMPTS + 1):
            code = run_stage(f"Upload image {attempt}/{PUSH_ATTEMPTS}", [
                "crane", "push", str(archive), image,
            ], PUSH_TIMEOUT)
            if code == 0:
                return verify_public_image(image, platform) if ghcr else 0
            if attempt < PUSH_ATTEMPTS:
                print(f"Upload failed; retrying the existing archive in {RETRY_DELAY}s", flush=True)
                time.sleep(RETRY_DELAY)
        print("Image upload failed after all attempts; packaging must not continue", flush=True)
        return code


if __name__ == "__main__":
    def terminate(signum, _frame):
        raise SystemExit(128 + signum)

    signal.signal(signal.SIGTERM, terminate)
    raise SystemExit(main())
