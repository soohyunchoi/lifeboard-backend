"""Frame layout: a header, one panel per widget, and a palette strip.

Each panel has a title and a status badge. Its body is drawn by the widget's
entry in ``lifeboard.render.panels.PANEL_DRAWERS``; widgets without one get a
plain-text dump of their data as a placeholder.

The frame shows absolute times ("as of 14:02") rather than a live clock or
relative ages. Its pixels then change only when the data does, so unchanged
frames skip the upload and never trigger a needless e-ink refresh.
"""

from __future__ import annotations

import json
import logging
import math
from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from datetime import datetime
from zoneinfo import ZoneInfo

from PIL import Image, ImageDraw

from lifeboard.common.contract import WidgetPayload
from lifeboard.render.palette import (
    DISPLAY_HEIGHT,
    DISPLAY_WIDTH,
    SPECTRA6_PALETTE,
    quantize_to_palette,
)
from lifeboard.render.panels import PANEL_DRAWERS
from lifeboard.render.text import fit_text
from lifeboard.render.text import font as _font

logger = logging.getLogger(__name__)

BLACK = SPECTRA6_PALETTE["black"]
WHITE = SPECTRA6_PALETTE["white"]

MARGIN = 40
GUTTER = 24
HEADER_HEIGHT = 110
FOOTER_HEIGHT = 70
BODY_LINE_LIMIT = 12
PANEL_PADDING = 24
# Body box offsets inside a panel: below the title row, and clear of the border.
BODY_TOP = 96
BODY_BOTTOM_PADDING = 16


@dataclass(frozen=True)
class WidgetStatus:
    label: str
    color: tuple[int, int, int]


def widget_status(
    payload: WidgetPayload | None, stale_after_s: float, now: datetime
) -> WidgetStatus:
    if payload is None:
        return WidgetStatus("NO DATA", SPECTRA6_PALETTE["yellow"])
    if payload.age_seconds(now) > stale_after_s:
        return WidgetStatus("STALE", SPECTRA6_PALETTE["red"])
    return WidgetStatus("LIVE", SPECTRA6_PALETTE["green"])


def _body_lines(payload: WidgetPayload) -> list[str]:
    lines = []
    for key, value in payload.data.items():
        text = value if isinstance(value, str) else json.dumps(value, separators=(", ", ": "))
        lines.append(f"{key}: {text}")
    return lines[:BODY_LINE_LIMIT] or ["(empty)"]


def compose_frame(
    widgets: Sequence[str],
    payloads: Mapping[str, WidgetPayload | None],
    stale_after_s: Mapping[str, float],
    *,
    now: datetime,
    tz: ZoneInfo,
    title: str = "LIFEBOARD",
) -> Image.Image:
    """Draw the frame and return it quantized to the Spectra 6 palette."""
    image = Image.new("RGB", (DISPLAY_WIDTH, DISPLAY_HEIGHT), WHITE)
    draw = ImageDraw.Draw(image)

    # Header: title and the local date. The date changes once a day, so it does
    # not defeat the unchanged-frame upload skip.
    draw.rectangle((0, 0, DISPLAY_WIDTH, HEADER_HEIGHT), fill=BLACK)
    draw.text((MARGIN, HEADER_HEIGHT // 2), title, font=_font(64), fill=WHITE, anchor="lm")
    draw.text(
        (DISPLAY_WIDTH - MARGIN, HEADER_HEIGHT // 2),
        now.astimezone(tz).strftime("%a %b %-d"),
        font=_font(44),
        fill=SPECTRA6_PALETTE["yellow"],
        anchor="rm",
    )

    # Stack panels in a single column on a portrait frame; use two side by side
    # on a landscape frame, so panels stay roughly as wide as they are tall.
    columns = 2 if DISPLAY_WIDTH > DISPLAY_HEIGHT and len(widgets) > 1 else 1
    rows = max(1, math.ceil(len(widgets) / columns))
    top = HEADER_HEIGHT + GUTTER
    bottom = DISPLAY_HEIGHT - FOOTER_HEIGHT - GUTTER
    cell_w = (DISPLAY_WIDTH - 2 * MARGIN - (columns - 1) * GUTTER) // columns
    cell_h = (bottom - top - (rows - 1) * GUTTER) // rows

    for index, name in enumerate(widgets):
        row, col = divmod(index, columns)
        x0 = MARGIN + col * (cell_w + GUTTER)
        y0 = top + row * (cell_h + GUTTER)
        _draw_widget_panel(
            image,
            draw,
            (x0, y0, x0 + cell_w, y0 + cell_h),
            name,
            payloads.get(name),
            widget_status(payloads.get(name), stale_after_s.get(name, math.inf), now),
            tz,
            now,
        )

    _draw_palette_strip(draw)
    return quantize_to_palette(image)


def _draw_widget_panel(
    image: Image.Image,
    draw: ImageDraw.ImageDraw,
    box: tuple[int, int, int, int],
    name: str,
    payload: WidgetPayload | None,
    status: WidgetStatus,
    tz: ZoneInfo,
    now: datetime,
) -> None:
    x0, y0, x1, y1 = box
    draw.rectangle(box, outline=BLACK, width=4)
    draw.text(
        (x0 + PANEL_PADDING, y0 + 20), name.upper(), font=_font(48), fill=SPECTRA6_PALETTE["blue"]
    )

    badge_font = _font(28)
    badge = status.label
    if payload is not None:
        badge += f" · as of {payload.generated_at.astimezone(tz):%H:%M}"
    text_w = draw.textlength(badge, font=badge_font)
    draw.rectangle((x1 - text_w - 48, y0 + 24, x1 - 20, y0 + 68), fill=status.color)
    draw.text((x1 - 34, y0 + 46), badge, font=badge_font, fill=BLACK, anchor="rm")

    if payload is None:
        return
    body = (x0 + PANEL_PADDING, y0 + BODY_TOP, x1 - PANEL_PADDING, y1 - BODY_BOTTOM_PADDING)
    drawn = _draw_custom_body(name, body, payload, tz, now)
    if drawn is not None:
        image.paste(drawn, body[:2])
    else:
        _draw_placeholder_body(draw, body, payload)


def _draw_custom_body(
    name: str,
    body: tuple[int, int, int, int],
    payload: WidgetPayload,
    tz: ZoneInfo,
    now: datetime,
) -> Image.Image | None:
    """Draw the widget's own body on a scratch canvas, or return None to use the placeholder.

    Drawing off-frame means a drawer that fails partway leaves nothing behind, so
    the placeholder is never drawn over half a panel.
    """
    drawer = PANEL_DRAWERS.get(name)
    if drawer is None:
        return None
    width, height = body[2] - body[0], body[3] - body[1]
    canvas = Image.new("RGB", (width, height), WHITE)
    try:
        drawer(ImageDraw.Draw(canvas), (0, 0, width, height), payload.data, tz, now)
    except Exception:
        # Payload data comes from another function and may be malformed in ways no
        # drawer anticipated. One bad panel must not take down the whole frame.
        logger.exception("panel drawer failed for widget %s; using placeholder", name)
        return None
    return canvas


def _draw_placeholder_body(
    draw: ImageDraw.ImageDraw, body: tuple[int, int, int, int], payload: WidgetPayload
) -> None:
    x0, y0, x1, _ = body
    body_font = _font(28)
    for line_no, line in enumerate(_body_lines(payload)):
        draw.text(
            (x0, y0 + 4 + line_no * 38),
            fit_text(draw, line, body_font, x1 - x0),
            font=body_font,
            fill=BLACK,
        )


def _draw_palette_strip(draw: ImageDraw.ImageDraw) -> None:
    y0 = DISPLAY_HEIGHT - FOOTER_HEIGHT
    swatch_w = DISPLAY_WIDTH // len(SPECTRA6_PALETTE)
    for index, (name, rgb) in enumerate(SPECTRA6_PALETTE.items()):
        x0 = index * swatch_w
        draw.rectangle((x0, y0, x0 + swatch_w, DISPLAY_HEIGHT), fill=rgb)
        label_color = WHITE if name in {"black", "blue", "red"} else BLACK
        draw.text(
            (x0 + swatch_w // 2, y0 + FOOTER_HEIGHT // 2),
            name,
            font=_font(26),
            fill=label_color,
            anchor="mm",
        )
