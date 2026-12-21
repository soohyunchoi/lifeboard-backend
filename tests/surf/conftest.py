"""Shared helpers for surf widget tests: recorded HTTP responses, no network."""

from __future__ import annotations

import json
import re
from collections.abc import Mapping
from pathlib import Path
from typing import Any

import pytest

from lifeboard.common.http import HttpError, parse_json_body

SURF_FIXTURES = Path(__file__).resolve().parent.parent / "fixtures" / "surf"


class FixtureFetcher:
    """A ``Fetcher`` that serves files for URLs matching regex routes.

    Routes are tried in order; the first whose pattern is found in the URL wins. A route
    may map to a ``Path`` (served as its text), a ``str`` body, or an ``Exception`` to
    raise. An unrouted URL raises ``HttpError`` with status 404, so a test fails loudly
    instead of reaching the network. Every requested URL is recorded in ``requested``.
    """

    def __init__(self, routes: Mapping[str, Path | str | Exception]) -> None:
        self._routes = [(re.compile(pattern), target) for pattern, target in routes.items()]
        self.requested: list[str] = []

    def get_text(self, url: str, *, headers: Mapping[str, str] | None = None) -> str:
        self.requested.append(url)
        for pattern, target in self._routes:
            if pattern.search(url):
                if isinstance(target, Exception):
                    raise target
                return target.read_text() if isinstance(target, Path) else target
        raise HttpError(f"HTTP 404 for {url} (no fixture route)", url, 404)

    def get_json(self, url: str, *, headers: Mapping[str, str] | None = None) -> Any:
        return parse_json_body(self.get_text(url, headers=headers), url)


@pytest.fixture
def surf_fixtures() -> Path:
    return SURF_FIXTURES


def load_json(path: Path) -> Any:
    return json.loads(path.read_text())
