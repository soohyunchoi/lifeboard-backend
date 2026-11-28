"""Surf widget: publishes a short forecast for configured surf spots.

Candidate source: Open-Meteo Marine API (free, no API key) for wave height,
period, and direction, plus its weather API for wind.
"""

from __future__ import annotations

from typing import Any

WIDGET_NAME = "surf"


def handler(event: dict[str, Any], context: Any) -> None:
    """Scheduled entry point.

    TODO:
        1. Read spot coordinates from configuration.
        2. Fetch the hourly marine and wind forecast for the next ~24-48 hours.
        3. Reduce it to what the display shows (e.g. current conditions plus the
           best window today and tomorrow).
        4. Publish a ``WidgetPayload`` with ``storage.write_widget_payload(store_from_env(), ...)``.
    """
    raise NotImplementedError(f"{WIDGET_NAME} widget is not implemented yet")
