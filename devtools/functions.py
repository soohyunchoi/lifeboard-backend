"""Discovers and invokes Lambda handlers in-process."""

from __future__ import annotations

import importlib
import sys
from collections.abc import Callable
from typing import Any

from infra.lifeboard_stack import RENDER, WIDGETS, FunctionSpec

FUNCTIONS: dict[str, FunctionSpec] = {spec.name: spec for spec in (*WIDGETS, RENDER)}


def resolve_handler(spec: FunctionSpec) -> Callable[[dict[str, Any], Any], Any]:
    module_name, _, attr = spec.handler.rpartition(".")
    return getattr(importlib.import_module(module_name), attr)


def invoke(name: str, event: dict[str, Any] | None = None) -> Any:
    """Run one function's handler as Lambda would, with no context object."""
    try:
        spec = FUNCTIONS[name]
    except KeyError:
        raise SystemExit(f"unknown function {name!r}; choose from {sorted(FUNCTIONS)}") from None
    return resolve_handler(spec)(event or {}, None)


def reload_lambda_code() -> None:
    """Drop every cached ``lifeboard`` module so the next invoke picks up edits.

    A full purge, rather than ``importlib.reload``, also refreshes modules that
    other modules imported by name.
    """
    for module_name in [m for m in sys.modules if m == "lifeboard" or m.startswith("lifeboard.")]:
        del sys.modules[module_name]
