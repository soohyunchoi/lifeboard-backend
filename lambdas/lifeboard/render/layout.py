"""Placeholder frame layout.

Draws one panel per widget with its status and a plain-text dump of its data.
This exists to exercise the full pipeline (widgets, render, CDN, display, and
simulator) until real per-widget layouts replace it.

The frame shows absolute times ("as of 14:02") rather than a live clock or
relative ages. Its pixels then change only when the data does, so unchanged
frames skip the upload and never trigger a needless e-ink refresh.
"""

from __future__ import annotations

import json
import math
from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from datetime import datetime
from zoneinfo import ZoneInfo

from PIL import Image, ImageDraw, ImageFont

from lifeboard.common.contract import WidgetPayload
from lifeboard.render.palette import (
    DISPLAY_HEIGHT,
    DISPLAY_WIDTH,
    SPECTRA6_PALETTE,
    quantize_to_palette,
)

BLACK = SPECTRA6_PALETTE["black"]
WHITE = SPECTRA6_PALETTE["white"]

MARGIN = 40
GUTTER = 24
HEADER_HEIGHT = 110
FOOTER_HEIGHT = 70
BODY_LINE_LIMIT = 12
PANEL_PADDING = 24


@dataclass(frozen=True)
class WidgetStatus:
    label: str
    color: tuple[int, int, int]


def _font(size: int) -> ImageFont.FreeTypeFont | ImageFont.ImageFont:
    # Pillow's bundled scalable font, so the Lambda package needs no font files.
    return ImageFont.load_default(size=size)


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


def _fit_text(
    draw: ImageDraw.ImageDraw, text: str, font: ImageFont.FreeTypeFont, max_width: float
) -> str:
    """Truncate ``text`` with an ellipsis so it renders no wider than ``max_width``."""
    if draw.textlength(text, font=font) <= max_width:
        return text
    while text and draw.textlength(text + "…", font=font) > max_width:
        text = text[:-1]
    return text + "…"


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

    columns = 2 if len(widgets) > 1 else 1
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
            draw,
            (x0, y0, x0 + cell_w, y0 + cell_h),
            name,
            payloads.get(name),
            widget_status(payloads.get(name), stale_after_s.get(name, math.inf), now),
            tz,
        )

    _draw_palette_strip(draw)
    return quantize_to_palette(image)


def _draw_widget_panel(
    draw: ImageDraw.ImageDraw,
    box: tuple[int, int, int, int],
    name: str,
    payload: WidgetPayload | None,
    status: WidgetStatus,
    tz: ZoneInfo,
) -> None:
    x0, y0, x1, _ = box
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

    if payload is not None:
        body_font = _font(28)
        max_width = x1 - x0 - 2 * PANEL_PADDING
        for line_no, line in enumerate(_body_lines(payload)):
            draw.text(
                (x0 + PANEL_PADDING, y0 + 100 + line_no * 38),
                _fit_text(draw, line, body_font, max_width),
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
