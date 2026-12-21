"""Removes private data before a frame is rendered for the public audience.

Redaction happens on the payload data, before drawing, so private text never
reaches the public image regardless of how the layout evolves.
"""

from __future__ import annotations

from collections.abc import Callable
from dataclasses import replace
from typing import Any

from lifeboard.common.contract import WidgetPayload

Redactor = Callable[[dict[str, Any]], dict[str, Any]]


def _redact_todos(data: dict[str, Any]) -> dict[str, Any]:
    # Task titles are private; the number of open tasks is not.
    return {"count": len(data.get("items", []))}


# Widgets whose data may contain private information. A widget not listed here
# is published unchanged, so add an entry before shipping any widget with
# personal content.
# surf has no entry on purpose: it shows only public forecasts for public beaches.
PUBLIC_REDACTORS: dict[str, Redactor] = {
    "todos": _redact_todos,
}


def redact_for_public(payload: WidgetPayload) -> WidgetPayload:
    redactor = PUBLIC_REDACTORS.get(payload.widget)
    if redactor is None:
        return payload
    return replace(payload, data=redactor(payload.data))
