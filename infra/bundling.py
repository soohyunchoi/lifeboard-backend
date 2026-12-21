"""Packages Lambda code.

- Python widgets: the shared ``lifeboard`` package plus per-function dependencies,
  installed as prebuilt wheels for the Lambda platform (manylinux aarch64), which pip
  can download on any host OS. Docker is only a fallback for hosts where that fails.
- The Node renderer (``renderer/``): one esbuild bundle of its Lambda entry point, plus
  the parts esbuild cannot inline: the native ``@resvg/resvg-js`` rasterizer, installed
  for linux-arm64 (glibc) at the lockfile's version, and the ``assets/`` folder (fonts,
  backgrounds, map) that the template reads at runtime. Bundling runs locally with the
  renderer's own esbuild and npm, so it needs ``make install`` but never Docker.
"""

from __future__ import annotations

import json
import shutil
import subprocess
import sys
from pathlib import Path

import jsii
from aws_cdk import BundlingOptions, ILocalBundling
from aws_cdk import aws_lambda as lambda_

REPO_ROOT = Path(__file__).resolve().parent.parent
LAMBDA_ROOT = REPO_ROOT / "lambdas"
PACKAGE_DIR = "lifeboard"
REQUIREMENTS_DIR = "requirements"

RENDERER_ROOT = REPO_ROOT / "renderer"
RENDERER_ENTRY = "src/lambda/handler.ts"
# Lambda resolves ``index.handler`` to index.mjs and loads it as an ES module.
RENDERER_BUNDLE = "index.mjs"
RENDERER_ASSETS_DIR = "assets"
RESVG_PACKAGE = "@resvg/resvg-js"
RESVG_LAMBDA_BINARY = Path(
    "node_modules/@resvg/resvg-js-linux-arm64-gnu/resvgjs.linux-arm64-gnu.node"
)

# Lets bundled CommonJS dependencies call require() inside the ES module bundle. The
# import is aliased because a bundled dependency declares its own top-level
# ``createRequire``, which esbuild keeps verbatim.
ESM_REQUIRE_BANNER = (
    "import { createRequire as __lifeboardCreateRequire } from 'node:module';"
    " const require = __lifeboardCreateRequire(import.meta.url);"
)

# Source files that never reach the bundle; excluded from the asset fingerprint so
# editing them does not trigger a redeploy.
RENDERER_SOURCE_EXCLUDES = ["node_modules", "test", "scripts", "*.md", "vitest.config.ts"]


def _pip_args(runtime: lambda_.Runtime, requirements: str, target: str) -> list[str]:
    return [
        "install",
        "--quiet",
        "--no-cache-dir",
        "--target",
        target,
        "--platform",
        "manylinux2014_aarch64",
        "--implementation",
        "cp",
        "--python-version",
        runtime.name.removeprefix("python"),
        "--only-binary=:all:",
        "-r",
        requirements,
    ]


@jsii.implements(ILocalBundling)
class _LocalPipBundling:
    def __init__(self, runtime: lambda_.Runtime, name: str) -> None:
        self._runtime = runtime
        self._name = name

    def try_bundle(self, output_dir: str, *, image, **_options) -> bool:
        requirements = LAMBDA_ROOT / REQUIREMENTS_DIR / f"{self._name}.txt"
        result = subprocess.run(
            [sys.executable, "-m", "pip", *_pip_args(self._runtime, str(requirements), output_dir)],
            check=False,
        )
        if result.returncode != 0:
            return False  # Let CDK fall back to Docker.
        shutil.copytree(
            LAMBDA_ROOT / PACKAGE_DIR,
            Path(output_dir) / PACKAGE_DIR,
            ignore=shutil.ignore_patterns("__pycache__"),
            dirs_exist_ok=True,
        )
        return True


def bundled_code(runtime: lambda_.Runtime, name: str) -> lambda_.Code:
    """Asset for Python function ``name``, using ``lambdas/requirements/<name>.txt``."""
    docker_pip = " ".join(
        ["pip", *_pip_args(runtime, f"{REQUIREMENTS_DIR}/{name}.txt", "/asset-output")]
    )
    return lambda_.Code.from_asset(
        str(LAMBDA_ROOT),
        exclude=["**/__pycache__"],
        bundling=BundlingOptions(
            image=runtime.bundling_image,
            command=["bash", "-c", f"{docker_pip} && cp -r {PACKAGE_DIR} /asset-output/"],
            local=_LocalPipBundling(runtime, name),
        ),
    )


def locked_version(lock_file: Path, package: str) -> str:
    """The version of ``package`` pinned in an npm lockfile."""
    lock = json.loads(lock_file.read_text())
    version = lock.get("packages", {}).get(f"node_modules/{package}", {}).get("version")
    if not version:
        raise RuntimeError(f"{package} is not pinned in {lock_file}")
    return version


def esbuild_args(output_dir: Path) -> list[str]:
    return [
        RENDERER_ENTRY,
        "--bundle",
        "--platform=node",
        "--target=node22",
        "--format=esm",
        f"--outfile={output_dir / RENDERER_BUNDLE}",
        f"--external:{RESVG_PACKAGE}",
        f"--banner:js={ESM_REQUIRE_BANNER}",
        "--legal-comments=none",
        "--log-level=warning",
    ]


def resvg_install_args(output_dir: Path, version: str) -> list[str]:
    # The --os/--cpu/--libc overrides make npm pick the Lambda's prebuilt binary
    # whatever the host platform. No package.json or lockfile lands in the asset, and
    # install scripts stay off because the binary is prebuilt.
    return [
        "install",
        f"{RESVG_PACKAGE}@{version}",
        "--prefix",
        str(output_dir),
        "--os=linux",
        "--cpu=arm64",
        "--libc=glibc",
        "--omit=dev",
        "--no-save",
        "--no-package-lock",
        "--ignore-scripts",
        "--no-audit",
        "--no-fund",
        "--loglevel=error",
    ]


def _run(args: list[str], *, cwd: Path) -> None:
    result = subprocess.run(args, cwd=cwd, check=False)
    if result.returncode != 0:
        raise RuntimeError(
            f"renderer bundling failed: {' '.join(args[:2])} exited {result.returncode}"
        )


@jsii.implements(ILocalBundling)
class _LocalRendererBundling:
    def try_bundle(self, output_dir: str, *, image, **_options) -> bool:
        # Failures raise instead of returning False: there is no Docker fallback, and
        # a clear error beats a confusing Docker one.
        out = Path(output_dir)
        esbuild = RENDERER_ROOT / "node_modules" / ".bin" / "esbuild"
        if not esbuild.exists():
            raise RuntimeError("renderer dependencies are not installed; run `make install`")

        _run([str(esbuild), *esbuild_args(out)], cwd=RENDERER_ROOT)
        version = locked_version(RENDERER_ROOT / "package-lock.json", RESVG_PACKAGE)
        _run(["npm", *resvg_install_args(out, version)], cwd=out)
        if not (out / RESVG_LAMBDA_BINARY).is_file():
            raise RuntimeError(
                f"linux-arm64 resvg binary missing from the bundle: {RESVG_LAMBDA_BINARY}"
            )
        (out / "node_modules" / ".package-lock.json").unlink(missing_ok=True)
        shutil.copytree(RENDERER_ROOT / RENDERER_ASSETS_DIR, out / RENDERER_ASSETS_DIR)
        return True


def renderer_code() -> lambda_.Code:
    """Asset for the Node render function, built from ``renderer/``."""
    return lambda_.Code.from_asset(
        str(RENDERER_ROOT),
        exclude=RENDERER_SOURCE_EXCLUDES,
        bundling=BundlingOptions(
            # Required by the API but never used: local bundling either succeeds or raises.
            image=lambda_.Runtime.NODEJS_22_X.bundling_image,
            local=_LocalRendererBundling(),
        ),
    )
