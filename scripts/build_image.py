#!/usr/bin/env python3
"""Build once, then upload the same image with bounded retries."""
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


def run_stage(name, command, timeout):
    print(f"{name}: starting (timeout {timeout:g}s)", flush=True)
    started = time.monotonic()
    with subprocess.Popen(command, start_new_session=True) as process:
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


def main():
    source = os.environ["LAZYCAT_SOURCE_DIR"]
    revision = os.environ["LAZYCAT_SOURCE_REVISION"]
    platform = os.environ["LAZYCAT_TARGET_PLATFORM"]
    image = os.environ["LAZYCAT_OUTPUT_IMAGE"]
    dockerfile = Path("image/Dockerfile")
    if not dockerfile.is_file():
        dockerfile = Path(source) / "docker/Dockerfile"

    with tempfile.TemporaryDirectory(prefix="agents-anywhere-image-") as temp:
        archive = Path(temp) / "image.tar"
        code = run_stage("Build image", [
            "docker", "buildx", "build", "--platform", platform,
            "--progress", "plain", "--provenance=false", "--sbom=false",
            "--label", f"org.opencontainers.image.revision={revision}",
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
                return 0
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
