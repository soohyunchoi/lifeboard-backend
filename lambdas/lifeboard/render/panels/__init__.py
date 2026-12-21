"""Per-widget panel bodies.

A widget with an entry in ``PANEL_DRAWERS`` gets a purpose-built body inside its
panel; any other widget keeps the layout's generic placeholder body. The layout
owns the panel frame, title, and status badge, so a drawer only fills the body box
it is given.

A drawer receives the widget's ``WidgetPayload.data`` exactly as read from storage.
That data comes from another function and may be partial, older, or malformed, so
a drawer should degrade field by field (show a dash) where it can. If it raises
anyway, the layout logs the error and falls back to the placeholder body.
"""

from __future__ import annotations

from lifeboard.render.panels.base import Box, PanelDrawer
from lifeboard.render.panels.surf import draw_surf

PANEL_DRAWERS: dict[str, PanelDrawer] = {
    "surf": draw_surf,
}

__all__ = ["PANEL_DRAWERS", "Box", "PanelDrawer"]
