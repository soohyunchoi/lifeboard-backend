"""Makes the Lambda code runnable in-process on a developer machine.

Configures the same environment variables the CDK stack sets in AWS, but
points storage at a local directory instead of S3.
"""

from __future__ import annotations

import os
import sys
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parent.parent
LAMBDA_ROOT = REPO_ROOT / "lambdas"
RENDERER_ROOT = REPO_ROOT / "renderer"
FIXTURES_DIR = REPO_ROOT / "tests" / "fixtures" / "widgets"
DEFAULT_LOCAL_ROOT = REPO_ROOT / ".local" / "bucket"
ENV_FILE = REPO_ROOT / ".env.local"

# Mirrors the Lambda code root, so `lifeboard.*` imports resolve as in AWS.
if str(LAMBDA_ROOT) not in sys.path:
    sys.path.insert(0, str(LAMBDA_ROOT))


def load_env_file(path: Path = ENV_FILE) -> None:
    """Load ``KEY=VALUE`` lines into the environment, without overriding existing values.

    Supports blank lines, ``#`` comments, and optionally quoted values; nothing more.
    """
    if not path.exists():
        return
    for raw_line in path.read_text().splitlines():
        line = raw_line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        key, value = line.split("=", 1)
        os.environ.setdefault(key.strip(), value.strip().strip("'\""))


def configure_local_env(local_root: Path = DEFAULT_LOCAL_ROOT) -> Path:
    """Set up the process environment for local runs and return the store root."""
    # Imported here because it starts the CDK (jsii) runtime, which is slow.
    from infra.lifeboard_stack import render_environment

    load_env_file()
    local_root.mkdir(parents=True, exist_ok=True)
    os.environ["LIFEBOARD_STORE"] = f"local:{local_root}"
    os.environ.setdefault("TIMEZONE", "America/New_York")
    for key, value in render_environment().items():
        os.environ.setdefault(key, value)
    return local_root
