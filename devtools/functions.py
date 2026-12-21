"""Discovers and invokes Lambda handlers locally.

Python handlers run in-process. Node handlers (the renderer) run as a child
process through their local CLI entry point, which inherits this process's
environment, so both see the same store and configuration.
"""

from __future__ import annotations

import importlib
import json
import os
import subprocess
import sys
from collections.abc import Callable
from pathlib import Path
from typing import Any

from devtools.environment import RENDERER_ROOT
from infra.lifeboard_stack import RENDER, WIDGETS, FunctionSpec

FUNCTIONS: dict[str, FunctionSpec] = {spec.name: spec for spec in (*WIDGETS, RENDER)}

# Runs the renderer's TypeScript directly, so edits apply on the next invocation.
NODE_RUNNER = RENDERER_ROOT / "node_modules" / ".bin" / "tsx"
NODE_ENTRY_POINTS: dict[str, Path] = {RENDER.name: RENDERER_ROOT / "src" / "lambda" / "cli.ts"}


def resolve_handler(spec: FunctionSpec) -> Callable[[dict[str, Any], Any], Any]:
    module_name, _, attr = spec.handler.rpartition(".")
    return getattr(importlib.import_module(module_name), attr)


def node_command(spec: FunctionSpec) -> list[str]:
    """Command that runs a Node function once outside Lambda."""
    if spec.name not in NODE_ENTRY_POINTS:
        raise SystemExit(f"no local entry point for Node function {spec.name!r}")
    if not NODE_RUNNER.exists():
        raise SystemExit("renderer dependencies are not installed; run `make install`")
    return [str(NODE_RUNNER), str(NODE_ENTRY_POINTS[spec.name])]


def _invoke_node(spec: FunctionSpec) -> Any:
    """Run a Node function's CLI; it prints its result as JSON on the last stdout line.

    Its structured logs go to stderr, which passes straight through to the terminal.
    """
    result = subprocess.run(
        node_command(spec),
        cwd=RENDERER_ROOT,
        env=os.environ.copy(),
        stdout=subprocess.PIPE,
        text=True,
        check=False,
    )
    if result.returncode != 0:
        raise RuntimeError(f"{spec.name} exited with status {result.returncode}; see its log above")
    lines = result.stdout.strip().splitlines()
    return json.loads(lines[-1]) if lines else None


def invoke(name: str, event: dict[str, Any] | None = None) -> Any:
    """Run one function's handler as Lambda would, with no context object.

    Node functions are scheduled jobs that ignore their event, so none is passed.
    """
    try:
        spec = FUNCTIONS[name]
    except KeyError:
        raise SystemExit(f"unknown function {name!r}; choose from {sorted(FUNCTIONS)}") from None
    if spec.is_node:
        return _invoke_node(spec)
    return resolve_handler(spec)(event or {}, None)


def reload_lambda_code() -> None:
    """Drop every cached ``lifeboard`` module so the next invoke picks up edits.

    A full purge, rather than ``importlib.reload``, also refreshes modules that
    other modules imported by name. Node functions need nothing here: each
    invocation is a fresh process.
    """
    for module_name in [m for m in sys.modules if m == "lifeboard" or m.startswith("lifeboard.")]:
        del sys.modules[module_name]
