"""Types shared by the layout and the per-widget panel drawers."""

from __future__ import annotations

from collections.abc import Callable, Mapping
from datetime import datetime
from typing import Any
from zoneinfo import ZoneInfo

from PIL import ImageDraw

Box = tuple[int, int, int, int]
"""``(x0, y0, x1, y1)`` in pixels."""

PanelDrawer = Callable[[ImageDraw.ImageDraw, Box, Mapping[str, Any], ZoneInfo, datetime], None]
"""Draws a widget's ``WidgetPayload.data`` into a body box, showing times in the zone.

The last argument is the frame's render time. A drawer that changes with the time
of day must decide from it, never from the wall clock, so a given payload and time
always produce the same pixels.
"""
