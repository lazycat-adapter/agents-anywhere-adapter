"""Read-only readiness check for an installed Agents Anywhere instance."""
import argparse
import json
from urllib.request import urlopen


def check(origin):
    origin = origin.rstrip("/")
    def get(path):
        with urlopen(origin + path, timeout=15) as response:
            return json.load(response)

    health = get("/api/v2/health")
    if health.get("status") != "ok":
        raise RuntimeError("Application is not healthy")
    ready = get("/api/v2/health/ready")
    if ready.get("status") != "ready":
        raise RuntimeError("Application is not ready")
    for dependency in ("database", "redis", "realtime"):
        if ready.get("checks", {}).get(dependency, {}).get("status") != "ok":
            raise RuntimeError(dependency + " is not ready")
    config = get("/api/v2/auth/config")
    if not isinstance(config.get("needsBootstrap"), bool):
        raise RuntimeError("Invalid authentication configuration")
    return {"health": health, "ready": ready, "needsBootstrap": config["needsBootstrap"]}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--origin", required=True)
    print(json.dumps(check(parser.parse_args().origin), ensure_ascii=False))
