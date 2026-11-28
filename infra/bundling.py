"""Packages Lambda code: the shared ``lifeboard`` package plus per-function dependencies.

Dependencies are installed as prebuilt wheels for the Lambda platform
(manylinux aarch64), which pip can download on any host OS. That lets
bundling run locally without Docker; the Docker image is only a fallback for
hosts where the local path fails.
"""

from __future__ import annotations

import shutil
import subprocess
import sys
from pathlib import Path

import jsii
from aws_cdk import BundlingOptions, ILocalBundling
from aws_cdk import aws_lambda as lambda_

LAMBDA_ROOT = Path(__file__).resolve().parent.parent / "lambdas"
PACKAGE_DIR = "lifeboard"
REQUIREMENTS_DIR = "requirements"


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
    """Asset for function ``name``, using ``lambdas/requirements/<name>.txt``."""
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
