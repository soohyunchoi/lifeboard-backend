"""Subway widget: publishes upcoming arrivals for configured stations.

Source: MTA GTFS-Realtime feeds (free, no API key). Feeds are protobuf, decoded
with ``gtfs-realtime-bindings``.
"""

from __future__ import annotations

from typing import Any

WIDGET_NAME = "subway"


def handler(event: dict[str, Any], context: Any) -> None:
    """Scheduled entry point.

    TODO:
        1. Read the stop IDs and line feeds to watch from configuration.
        2. Fetch and decode the relevant GTFS-RT feeds.
        3. For each stop and direction, keep the next few arrivals as epoch seconds,
           so the renderer can compute "minutes away" at draw time.
        4. Publish a ``WidgetPayload`` with ``storage.write_widget_payload(store_from_env(), ...)``.
    """
    raise NotImplementedError(f"{WIDGET_NAME} widget is not implemented yet")
