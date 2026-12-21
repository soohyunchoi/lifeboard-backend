"""Surf panel body: conditions at the default spot, the outlook, and the other spots.

Reads the document described by ``lifeboard.widgets.surf.payload.SurfData``. The
renderer never imports the widget, so this module treats the data as untrusted JSON:
every field is type-checked where it is read, and anything missing or of the wrong
type is shown as a dash instead of raising.

Rows are drawn in priority order from the top, and the optional rows at the bottom
(day outlook, other spots) are skipped when the body box is too short for them.

Overnight (from sunset until the next first light) the panel shows the forecast for
dawn instead of current conditions, since that is the session worth planning for. The
switch is decided from the frame's render time and the published sun times, so the
frame changes exactly twice a day, at sunset and at dawn.
"""

from __future__ import annotations

import math
from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from datetime import UTC, date, datetime
from typing import Any
from zoneinfo import ZoneInfo

from PIL import ImageDraw

from lifeboard.render.palette import SPECTRA6_PALETTE
from lifeboard.render.panels.base import Box
from lifeboard.render.text import Font, fit_text, font

# Pillow's bundled font has no en or em dash glyph, so ranges and missing values
# both use a plain hyphen.
DASH = "-"

BLACK = SPECTRA6_PALETTE["black"]
WHITE = SPECTRA6_PALETTE["white"]
RED = SPECTRA6_PALETTE["red"]
BLUE = SPECTRA6_PALETTE["blue"]
YELLOW = SPECTRA6_PALETTE["yellow"]

Rgb = tuple[int, int, int]


@dataclass(frozen=True)
class ChipStyle:
    fill: Rgb
    ink: Rgb
    outline: Rgb | None = None


# Call levels run red -> yellow -> green -> blue -> black, the same ramp the surf
# dashboard design uses, so a glance at the color is enough to read the call.
CALL_STYLES: dict[str, ChipStyle] = {
    "DON'T BOTHER": ChipStyle(RED, WHITE),
    "WORTH A LOOK": ChipStyle(SPECTRA6_PALETTE["yellow"], BLACK),
    "GO SURF": ChipStyle(SPECTRA6_PALETTE["green"], BLACK),
    "FIRING": ChipStyle(BLUE, WHITE),
    "ALL-TIME": ChipStyle(BLACK, WHITE),
}
UNKNOWN_CALL_STYLE = ChipStyle(WHITE, BLACK, outline=BLACK)
STALE_STYLE = ChipStyle(RED, WHITE)
STALE_LABEL = "STALE"

COMPASS_POINTS = (
    "N", "NNE", "NE", "ENE", "E", "ESE", "SE", "SSE",
    "S", "SSW", "SW", "WSW", "W", "WNW", "NW", "NNW",
)  # fmt: skip

# Spelled out rather than strftime("%a"), which follows the process locale.
WEEKDAYS = ("MON", "TUE", "WED", "THU", "FRI", "SAT", "SUN")

DAWN_LABEL = "DAWN"

# Type sizes (px) chosen for legibility at arm's length on a 13.3" e-ink panel.
SPOT_SIZE = 34
RANGE_SIZE = 64
DESCRIPTOR_SIZE = 32
CALL_SIZE = 34
LABEL_SIZE = 22
VALUE_SIZE = 29
STRIP_LABEL_SIZE = 22
STRIP_VALUE_SIZE = 22
MARKER_SIZE = 20

HERO_HEIGHT = 104
# Overnight, the hero's title row sits in a black band so the mode reads at a glance.
NIGHT_BAND_HEIGHT = 42
CALL_CHIP_HEIGHT = 64
FIELD_ROW_HEIGHT = 40
FIELD_LABEL_WIDTH = 92
COLUMN_GAP = 28
SECTION_GAP = 8
STRIP_HEIGHT = 40
STRIP_DAY_WIDTH = 60
STRIP_MIN_CELL_WIDTH = 180
OTHERS_HEIGHT = 34


# --- Defensive accessors --------------------------------------------------------


def _mapping(value: Any) -> Mapping[str, Any]:
    return value if isinstance(value, Mapping) else {}


def _mappings(value: Any) -> list[Mapping[str, Any]]:
    if not isinstance(value, Sequence) or isinstance(value, str):
        return []
    return [item for item in value if isinstance(item, Mapping)]


def _texts(value: Any) -> list[str]:
    if not isinstance(value, list):
        return []
    return [text for item in value if (text := _text(item))]


def _number(value: Any) -> float | None:
    # bool is an int subclass; a stray true/false must not render as 1/0.
    if isinstance(value, bool) or not isinstance(value, int | float):
        return None
    return float(value) if math.isfinite(value) else None


def _text(value: Any) -> str | None:
    if not isinstance(value, str):
        return None
    return value.strip() or None


def _instant(value: Any) -> datetime | None:
    """Parse an ISO 8601 timestamp; naive values are taken as UTC, per the payload contract."""
    text = _text(value)
    if text is None:
        return None
    try:
        parsed = datetime.fromisoformat(text)
    except ValueError:
        return None
    return parsed if parsed.tzinfo is not None else parsed.replace(tzinfo=UTC)


# --- Formatting (pure) ------------------------------------------------------------


def format_number(value: Any) -> str:
    """``1.0 -> "1"``, ``1.5 -> "1.5"``; the payload has already rounded for display."""
    number = _number(value)
    return DASH if number is None else f"{round(number, 1):g}"


def format_surf_range(surf: Any) -> str:
    """``{"min_ft": 1, "max_ft": 1.5, "plus": false} -> "1-1.5 ft"``."""
    surf = _mapping(surf)
    low, high = _number(surf.get("min_ft")), _number(surf.get("max_ft"))
    if low is None and high is None:
        return DASH
    plus = "+" if surf.get("plus") is True else ""
    if low is None or high is None or low == high:
        return f"{format_number(high if low is None else low)}{plus} ft"
    return f"{format_number(low)}-{format_number(high)}{plus} ft"


def format_clock(value: Any, tz: ZoneInfo) -> str:
    """A UTC timestamp as a compact local clock time, e.g. ``"7:49p"``."""
    instant = _instant(value)
    if instant is None:
        return DASH
    local = instant.astimezone(tz)
    hour = local.hour % 12 or 12
    return f"{hour}:{local.minute:02d}{'a' if local.hour < 12 else 'p'}"


def compass(degrees: Any) -> str:
    """Degrees true to a 16-point compass name, e.g. ``230 -> "SW"``."""
    value = _number(degrees)
    if value is None:
        return DASH
    return COMPASS_POINTS[round((value % 360) / 22.5) % 16]


def format_swell(swell: Any) -> str:
    """``"1.3 ft 11s SE"``."""
    swell = _mapping(swell)
    if not swell:
        return DASH
    period = format_number(swell.get("period_s"))
    period_text = DASH if period == DASH else f"{period}s"
    height = format_number(swell.get("height_ft"))
    return f"{height} ft {period_text} {compass(swell.get('from_deg'))}"


def format_wind(wind: Any) -> str:
    """``"SW 7 g12 mph · cross-shore"``; the gust is omitted when unknown."""
    wind = _mapping(wind)
    if not wind:
        return DASH
    speed = format_number(wind.get("mph"))
    gust = _number(wind.get("gust_mph"))
    gust_text = f" g{format_number(gust)}" if gust is not None else ""
    text = f"{compass(wind.get('from_deg'))} {speed}{gust_text} mph"
    relation = _text(wind.get("relation"))
    return f"{text} · {relation}" if relation else text


def _feet(value: Any) -> str | None:
    number = _number(value)
    return None if number is None else f"{format_number(number)} ft"


def format_tide(tide: Any, tz: ZoneInfo) -> str:
    """``"1.5 ft rising · HI 7:49p 3.6 ft"``; unknown parts are left out."""
    tide = _mapping(tide)
    now = " ".join(filter(None, (_feet(tide.get("height_ft")), _text(tide.get("trend")))))
    parts = [now or DASH]
    upcoming = _mapping(tide.get("next"))
    # An upcoming extreme is only useful with its time; without one it is omitted.
    if _instant(upcoming.get("time")) is not None:
        when = format_clock(upcoming.get("time"), tz)
        kind, height = _text(upcoming.get("type")), _feet(upcoming.get("height_ft"))
        parts.append(" ".join(filter(None, (kind, when, height))))
    return " · ".join(parts)


def format_water(water_f: Any, wetsuit: Any) -> str:
    """``"53°F · 4/3 + boots, gloves"``."""
    water = _number(water_f)
    parts = [DASH if water is None else f"{format_number(water)}°F"]
    wetsuit = _mapping(wetsuit)
    suit = _text(wetsuit.get("suit"))
    if suit:
        extras = [extra.lower() for extra in _texts(wetsuit.get("extras"))]
        parts.append(f"{suit} + {', '.join(extras)}" if extras else suit)
    return " · ".join(parts)


def format_window(window: Any, tz: ZoneInfo) -> str:
    """``"4:30p-4:58p · last light · rising"``; the call is drawn separately as a chip."""
    window = _mapping(window)
    if not window:
        return DASH
    start, end = format_clock(window.get("start"), tz), format_clock(window.get("end"), tz)
    if start == DASH and end == DASH:
        return DASH
    text = f"{start}-{end}"
    note = _text(window.get("note"))
    return f"{text} · {note.lower()}" if note else text


def format_dawn_label(value: Any, tz: ZoneInfo) -> str:
    """The overnight headline label, e.g. ``"DAWN · SAT 6:47a"``."""
    instant = _instant(value)
    if instant is None:
        return DAWN_LABEL
    weekday = WEEKDAYS[instant.astimezone(tz).weekday()]
    return f"{DAWN_LABEL} · {weekday} {format_clock(value, tz)}"


def format_dawn_tide(tide: Any) -> str:
    """``"3.9 ft falling at dawn"``; the tide row says when, since the rest is a forecast."""
    tide = _mapping(tide)
    parts = " ".join(filter(None, (_feet(tide.get("height_ft")), _text(tide.get("trend")))))
    return f"{parts} at dawn" if parts else DASH


def weekday_label(value: Any) -> str:
    """A ``YYYY-MM-DD`` local date as ``"FRI"``. Dates are already local, so no tz applies."""
    text = _text(value)
    try:
        return WEEKDAYS[date.fromisoformat(text).weekday()] if text else DASH
    except ValueError:
        return DASH


def call_style(call: Any) -> ChipStyle:
    return CALL_STYLES.get(_text(call) or "", UNKNOWN_CALL_STYLE)


# --- Mode selection (pure) --------------------------------------------------------


def overnight_dawn(data: Mapping[str, Any], now: datetime) -> Mapping[str, Any] | None:
    """The default spot's ``dawn`` section if the panel should show it at ``now``, else None.

    Overnight runs from sunset until first light and ends at the forecast dawn itself.
    The sun times are the widget's "today", which after local midnight may be either
    the day just ended (``now >= sunset``) or the day about to start (``now <
    first_light``); either way it is night. A dawn that is missing or already past (a
    payload carried over from an earlier night, say) keeps the normal view, as do
    missing or unparseable sun times: showing current conditions is never wrong,
    while showing a stale forecast would be.
    """
    now = _aware(now)
    spots = _mappings(data.get("spots"))
    dawn = _mapping(spots[0].get("dawn")) if spots else {}
    dawn_time = _instant(dawn.get("time"))
    if dawn_time is None or dawn_time <= now:
        return None
    sun = _mapping(_mapping(data.get("conditions")).get("sun"))
    sunset, first_light = _instant(sun.get("sunset")), _instant(sun.get("first_light"))
    if sunset is None or first_light is None:
        return None
    return dawn if now >= sunset or now < first_light else None


def current_window(spot: Mapping[str, Any], now: datetime) -> Mapping[str, Any]:
    """The spot's best window, or an empty mapping if there is none or it has ended.

    The widget runs only hourly, so the latest payload can still hold a window that
    closed since; showing it would point at a session that is already over. A window
    whose end cannot be parsed is kept, and its unknown end is drawn as a dash.
    """
    window = _mapping(spot.get("best_window"))
    end = _instant(window.get("end"))
    return {} if end is not None and end <= _aware(now) else window


def _aware(now: datetime) -> datetime:
    """``now`` with a time zone; a naive render time is taken as UTC, like payload times."""
    return now if now.tzinfo is not None else now.replace(tzinfo=UTC)


# --- Drawing ----------------------------------------------------------------------


Field = tuple[str, str, bool]
"""``(label, value, stale)`` for one detail row cell."""


def draw_surf(
    draw: ImageDraw.ImageDraw,
    box: Box,
    data: Mapping[str, Any],
    tz: ZoneInfo,
    now: datetime,
) -> None:
    """Draw the surf panel body for ``data`` (a ``SurfData`` document) into ``box``.

    ``now`` is the frame's render time; it selects the daytime or overnight view.
    """
    x0, y0, x1, y1 = box
    spots = _mappings(data.get("spots"))
    spot = spots[0] if spots else {}
    conditions = _mapping(data.get("conditions"))
    dawn = overnight_dawn(data, now)
    hero_box = (x0, y0, x1, y0 + HERO_HEIGHT)
    water: Field = (
        "WATER",
        format_water(conditions.get("water_f"), conditions.get("wetsuit")),
        False,
    )

    # (left, right) field pairs per row.
    rows: list[tuple[Field, Field]]
    if dawn is not None:
        y = _draw_hero(draw, hero_box, spot, dawn, dawn_label=format_dawn_label(dawn["time"], tz))
        rows = [
            (
                ("SWELL", format_swell(dawn.get("swell")), False),
                ("WIND", format_wind(dawn.get("wind")), False),
            ),
            (("TIDE", format_dawn_tide(dawn.get("tide")), False), water),
        ]
    else:
        now_section = _mapping(spot.get("now"))
        y = _draw_hero(draw, hero_box, spot, now_section)
        tide = _mapping(conditions.get("tide"))
        swells = _mappings(now_section.get("swells"))
        rows = [
            (
                ("SWELL", format_swell(swells[0] if swells else None), False),
                ("WIND", format_wind(now_section.get("wind")), False),
            ),
            (("TIDE", format_tide(tide, tz), tide.get("stale") is True), water),
        ]
    y += SECTION_GAP

    column_w = (x1 - x0 - COLUMN_GAP) // 2
    right_x = x0 + column_w + COLUMN_GAP
    for left, right in rows:
        _draw_field(draw, x0, y, column_w, *left)
        _draw_field(draw, right_x, y, column_w, *right)
        y += FIELD_ROW_HEIGHT
    window = current_window(spot, now)
    _draw_field(draw, x0, y, x1 - x0, "BEST", format_window(window, tz), False, window.get("call"))
    y += FIELD_ROW_HEIGHT + SECTION_GAP

    days = _mappings(spot.get("days"))
    if days and y + STRIP_HEIGHT <= y1:
        _draw_outlook(draw, (x0, y, x1, y + STRIP_HEIGHT), days)
        y += STRIP_HEIGHT + SECTION_GAP

    if len(spots) > 1 and y + OTHERS_HEIGHT <= y1:
        section = "dawn" if dawn is not None else "now"
        _draw_other_spots(draw, (x0, y, x1, y + OTHERS_HEIGHT), spots[1:], section)


def _draw_hero(
    draw: ImageDraw.ImageDraw,
    box: Box,
    spot: Mapping[str, Any],
    section: Mapping[str, Any],
    *,
    dawn_label: str | None = None,
) -> int:
    """Spot name, surf range and descriptor on the left; the call chip on the right.

    ``section`` is the spot's ``now`` or ``dawn`` forecast; both carry the same surf,
    descriptor, call, and stale fields. With ``dawn_label``, the title row becomes a
    black band holding the spot name and the label, marking the overnight view.
    """
    x0, y0, x1, y1 = box
    call = _text(section.get("call"))
    chip_font = font(CALL_SIZE)
    # Capped so an unexpected label cannot crowd out the surf range.
    chip_w = min(_chip_width(draw, call or DASH, chip_font, pad=22), (x1 - x0) // 2)
    if dawn_label is None:
        chip_top = y0 + (y1 - y0 - CALL_CHIP_HEIGHT) // 2
        chip_box = (x1 - chip_w, chip_top, x1, chip_top + CALL_CHIP_HEIGHT)
    else:
        # Below the band, sharing the surf range's row.
        chip_box = (x1 - chip_w, y0 + NIGHT_BAND_HEIGHT + SECTION_GAP, x1, y1)
    _draw_chip(draw, chip_box, call or DASH, call_style(call))
    text_right = x1 - chip_w - COLUMN_GAP

    stale = section.get("stale") is True
    if dawn_label is None:
        _draw_title(draw, x0, y0 + SPOT_SIZE - 4, text_right, spot, stale, BLUE)
    else:
        _draw_night_band(draw, (x0, y0, x1, y0 + NIGHT_BAND_HEIGHT), spot, stale, dawn_label)

    range_font = font(RANGE_SIZE)
    range_text = format_surf_range(section.get("surf"))
    range_baseline = y1 - 6
    draw.text((x0, range_baseline), range_text, font=range_font, fill=BLACK, anchor="ls")
    descriptor_x = x0 + draw.textlength(range_text, font=range_font) + 24
    descriptor = _text(section.get("descriptor"))
    if descriptor:
        descriptor_font = font(DESCRIPTOR_SIZE)
        draw.text(
            (descriptor_x, range_baseline),
            fit_text(draw, descriptor.upper(), descriptor_font, text_right - descriptor_x),
            font=descriptor_font,
            fill=BLACK,
            anchor="ls",
        )
    return y1


def _draw_title(
    draw: ImageDraw.ImageDraw,
    x: int,
    baseline: int,
    right: int,
    spot: Mapping[str, Any],
    stale: bool,
    ink: Rgb,
) -> None:
    """The spot name, truncated to end before ``right``, with a stale marker if needed."""
    name_font = font(SPOT_SIZE)
    marker_w = _marker_width(draw) if stale else 0
    name = fit_text(
        draw, (_text(spot.get("name")) or DASH).upper(), name_font, right - x - marker_w
    )
    draw.text((x, baseline), name, font=name_font, fill=ink, anchor="ls")
    if marker_w:
        _draw_stale_marker(draw, x + draw.textlength(name, font=name_font) + 14, baseline)


def _draw_night_band(
    draw: ImageDraw.ImageDraw, box: Box, spot: Mapping[str, Any], stale: bool, label: str
) -> None:
    """Black band: the spot name in white on the left, the dawn label in yellow on the right."""
    x0, y0, x1, y1 = box
    inset = 14
    draw.rectangle(box, fill=BLACK)
    label_font = font(SPOT_SIZE)
    baseline = y1 - (y1 - y0 - SPOT_SIZE) // 2 - 6
    label_right = x1 - inset
    draw.text((label_right, baseline), label, font=label_font, fill=YELLOW, anchor="rs")
    label_left = label_right - draw.textlength(label, font=label_font)
    _draw_title(draw, x0 + inset, baseline, int(label_left) - COLUMN_GAP, spot, stale, WHITE)


def _draw_field(
    draw: ImageDraw.ImageDraw,
    x: int,
    y: int,
    width: int,
    label: str,
    value: str,
    stale: bool,
    call: Any = None,
) -> None:
    """One ``LABEL value`` row, with an optional call chip and stale marker after the value."""
    baseline = y + VALUE_SIZE
    draw.text((x, baseline), label, font=font(LABEL_SIZE), fill=BLUE, anchor="ls")
    value_x = x + FIELD_LABEL_WIDTH
    value_font = font(VALUE_SIZE)
    chip_font = font(STRIP_VALUE_SIZE)
    call_text = _text(call)
    chip_w = _chip_width(draw, call_text, chip_font, pad=10) + 14 if call_text else 0
    marker_w = _marker_width(draw) if stale else 0
    value = fit_text(draw, value, value_font, width - FIELD_LABEL_WIDTH - chip_w - marker_w)
    draw.text((value_x, baseline), value, font=value_font, fill=BLACK, anchor="ls")
    cursor = value_x + draw.textlength(value, font=value_font) + 14
    if call_text:
        chip_box = (int(cursor), y + 2, int(cursor + chip_w - 14), y + VALUE_SIZE + 6)
        _draw_chip(draw, chip_box, call_text, call_style(call_text), text_font=chip_font)
        cursor += chip_w
    if stale:
        _draw_stale_marker(draw, cursor, baseline)


def _draw_outlook(draw: ImageDraw.ImageDraw, box: Box, days: list[Mapping[str, Any]]) -> None:
    """One cell per day: the weekday, then AM and PM blocks colored by that half-day's call.

    Days that would make the cells too narrow to read are dropped from the end.
    """
    x0, y0, x1, y1 = box
    gap = 16
    days = days[: max(1, (x1 - x0 + gap) // (STRIP_MIN_CELL_WIDTH + gap))]
    cell_w = (x1 - x0 - gap * (len(days) - 1)) // len(days)
    half_w = (cell_w - STRIP_DAY_WIDTH - 4) // 2
    label_font = font(STRIP_LABEL_SIZE)
    value_font = font(STRIP_VALUE_SIZE)
    for index, day in enumerate(days):
        cx = x0 + index * (cell_w + gap)
        label = weekday_label(day.get("date"))
        draw.text((cx, (y0 + y1) / 2), label, font=label_font, fill=BLUE, anchor="lm")
        for half_index, key in enumerate(("am", "pm")):
            half = _mapping(day.get(key))
            bx = cx + STRIP_DAY_WIDTH + half_index * (half_w + 4)
            text = format_surf_range(half.get("surf")).removesuffix(" ft") if half else DASH
            style = call_style(half.get("call"))
            _draw_chip(draw, (bx, y0, bx + half_w, y1), text, style, text_font=value_font)


def _draw_other_spots(
    draw: ImageDraw.ImageDraw, box: Box, spots: list[Mapping[str, Any]], section: str
) -> None:
    """``B67 1-2 ft [call]`` for each non-default spot, left to right while they fit.

    ``section`` names the forecast each spot shows (``"now"`` or ``"dawn"``), so the
    line always matches the headline above it.
    """
    x0, y0, x1, y1 = box
    label_font = font(LABEL_SIZE)
    value_font = font(VALUE_SIZE)
    chip_font = font(STRIP_VALUE_SIZE)
    baseline = y0 + VALUE_SIZE
    x = x0
    for spot in spots:
        forecast = _mapping(spot.get(section))
        short = (_text(spot.get("short")) or _text(spot.get("name")) or DASH).upper()
        value = format_surf_range(forecast.get("surf"))
        call = _text(forecast.get("call")) or DASH
        short_w = draw.textlength(short, font=label_font) + 12
        value_w = draw.textlength(value, font=value_font) + 12
        chip_w = _chip_width(draw, call, chip_font, pad=10)
        marker_w = _marker_width(draw) if forecast.get("stale") is True else 0
        if x + short_w + value_w + chip_w + marker_w > x1:
            break
        draw.text((x, baseline), short, font=label_font, fill=BLUE, anchor="ls")
        draw.text((x + short_w, baseline), value, font=value_font, fill=BLACK, anchor="ls")
        chip_x = int(x + short_w + value_w)
        chip_box = (chip_x, y0 + 2, chip_x + int(chip_w), y0 + VALUE_SIZE + 6)
        _draw_chip(draw, chip_box, call, call_style(call), text_font=chip_font)
        if marker_w:
            _draw_stale_marker(draw, chip_x + chip_w + 14, baseline)
        x += short_w + value_w + chip_w + marker_w + 40


def _chip_width(draw: ImageDraw.ImageDraw, text: str, text_font: Font, *, pad: int) -> int:
    return int(math.ceil(draw.textlength(text, font=text_font))) + 2 * pad


def _draw_chip(
    draw: ImageDraw.ImageDraw,
    box: Box,
    text: str,
    style: ChipStyle,
    *,
    text_font: Font | None = None,
) -> None:
    text_font = text_font or font(CALL_SIZE)
    draw.rectangle(box, fill=style.fill, outline=style.outline, width=2)
    x0, y0, x1, y1 = box
    label = fit_text(draw, text, text_font, x1 - x0 - 8)
    draw.text(((x0 + x1) / 2, (y0 + y1) / 2), label, font=text_font, fill=style.ink, anchor="mm")


def _marker_width(draw: ImageDraw.ImageDraw) -> int:
    """Horizontal space a stale marker takes, including its leading gap."""
    return _chip_width(draw, STALE_LABEL, font(MARKER_SIZE), pad=8) + 14


def _draw_stale_marker(draw: ImageDraw.ImageDraw, x: float, baseline: int) -> None:
    """A small red ``STALE`` tag: this section was carried forward from an earlier run."""
    marker_font = font(MARKER_SIZE)
    width = _chip_width(draw, STALE_LABEL, marker_font, pad=8)
    left = int(x)
    box = (left, baseline - MARKER_SIZE - 6, left + width, baseline + 4)
    _draw_chip(draw, box, STALE_LABEL, STALE_STYLE, text_font=marker_font)
