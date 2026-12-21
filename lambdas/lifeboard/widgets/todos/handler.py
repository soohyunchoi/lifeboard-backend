"""Todos widget: publishes today's open tasks.

The task source is not chosen yet. Its credentials are read with
``lifeboard.common.secrets.get_secret("todos", ...)``.

Payload data shape (the public redactor in ``renderer/src/lambda/redaction.ts``
depends on it)::

    {"items": [{"title": str, "due": "YYYY-MM-DD"}, ...]}
"""

from __future__ import annotations

from typing import Any

WIDGET_NAME = "todos"


def handler(event: dict[str, Any], context: Any) -> None:
    """Scheduled entry point.

    TODO:
        1. Load source credentials with ``secrets.get_secret``.
        2. Fetch open tasks due today or overdue; cap the list to what fits on screen.
        3. Publish a ``WidgetPayload`` with ``storage.write_widget_payload(store_from_env(), ...)``.
    """
    raise NotImplementedError(f"{WIDGET_NAME} widget is not implemented yet")
