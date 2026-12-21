"""Unit conversions, plausibility limits, and input cleaning shared by the surf sources.

Every parser runs what it reads through ``within``, so a hostile or broken reply (999 mph,
a negative wave height, NaN, a megabyte of text, control characters) turns into a missing
field instead of a wrong number on the display.

Public API:

- Conversion factors (``M_TO_FT``, ``MS_TO_MPH``, ``KMH_TO_MPH``, ``KN_TO_MPH``,
  ``M_PER_MI``) and ``c_to_f``.
- ``as_number``: a finite real number from untrusted JSON, else ``None``.
- ``LIMITS`` / ``within``: plausibility limits per physical quantity.
- ``compass_to_deg``: center bearing of a 16-point compass name.
- ``clean_text``: display-safe, length-bounded text.
- ``parse_instant``: an ISO 8601 timestamp with an offset, as an aware UTC datetime.
- ``parse_local_series``: wall-clock strings in ``SOURCE_TZ`` as aware UTC datetimes,
  keeping a repeated DST hour.
"""

from __future__ import annotations

import math
import re
import unicodedata
from collections.abc import Sequence
from datetime import UTC, datetime
from typing import Literal
from zoneinfo import ZoneInfo

from lifeboard.widgets.surf.config import SOURCE_TZ

# ---------- Units ----------

M_TO_FT = 3.28084
MS_TO_MPH = 2.236936
KMH_TO_MPH = 0.621371
KN_TO_MPH = 1.150779
M_PER_MI = 1609.344


def c_to_f(celsius: float) -> float:
    return celsius * 9 / 5 + 32


def as_number(value: object) -> float | None:
    """``value`` as a float if it is a finite int or float (not a bool), else ``None``.

    Strings are not numbers here: a source that sends ``"NaN"`` or ``"12"`` where it
    documents a number has changed its format, and guessing would hide that.
    """
    if isinstance(value, bool) or not isinstance(value, int | float):
        return None
    number = float(value)
    return number if math.isfinite(number) else None


# ---------- Plausibility limits ----------

Quantity = Literal[
    "wave_ft",
    "period_s",
    "deg",
    "wind_mph",
    "gust_mph",
    "air_f",
    "feels_f",
    "water_f",
    "tide_ft",
    "pct",
    "score",
    "visibility_mi",
]

LIMITS: dict[Quantity, tuple[float, float]] = {
    # Surf face, swell, or significant wave height.
    "wave_ft": (0, 60),
    # Wave or swell period. Some feeds use 0 for "no swell", so callers that need a real
    # period also require > 0.
    "period_s": (0, 30),
    # A bearing; 360 is accepted and means north.
    "deg": (0, 360),
    "wind_mph": (0, 150),
    "gust_mph": (0, 200),
    "air_f": (-40, 130),
    # Wind chill or heat index.
    "feels_f": (-80, 150),
    "water_f": (26, 95),
    # Tide height above MLLW at an ocean station.
    "tide_ft": (-10, 15),
    "pct": (0, 100),
    # A 0-100 quality score, as some forecast sites publish.
    "score": (0, 100),
    # Horizontal visibility; stations cap their reports at 10 mi, models at about 15.
    "visibility_mi": (0, 100),
}
"""Inclusive ``(min, max)`` per quantity, in the units ``models`` uses: ft, s, °, mph, °F,
%, and mi."""


def within(value: object, quantity: Quantity) -> float | None:
    """``value`` if it is a finite number within the quantity's limits, else ``None``."""
    number = as_number(value)
    if number is None:
        return None
    low, high = LIMITS[quantity]
    return number if low <= number <= high else None


# ---------- Compass ----------

COMPASS_16: tuple[str, ...] = (
    "N", "NNE", "NE", "ENE", "E", "ESE", "SE", "SSE",
    "S", "SSW", "SW", "WSW", "W", "WNW", "NW", "NNW",
)  # fmt: skip


def compass_to_deg(name: object) -> float | None:
    """Center bearing of a 16-point compass name (``"SSW"`` is 202.5), else ``None``."""
    if not isinstance(name, str):
        return None
    try:
        return COMPASS_16.index(name.strip().upper()) * 22.5
    except ValueError:
        return None


# ---------- Text ----------

MAX_TEXT = 400
"""Longest upstream string kept anywhere; display fields clamp further."""

# C0/C1 controls except \n, DEL, zero-width and bidi controls, the BOM, and lone surrogates
# (which json.loads produces from a "\ud800" escape).
_CONTROL = re.compile("[\x00-\x09\x0b-\x1f\x7f-\x9f​-‏ -‮⁠-⁩﻿\ud800-\udfff]")
# Everything the display fonts cannot draw: keep Basic Latin, Latin-1, Latin Extended-A,
# and the typographic punctuation and arrows the layout uses.
_UNPRINTABLE = re.compile("[^\n\x20-\x7e\xa0-ſ‐-―‘-‟•…′″←-↓]")
_SPACES = re.compile(r"[ \t\xa0]+")
_WHITESPACE = re.compile(r"\s+")


def clean_text(value: object, max_len: int = MAX_TEXT, *, multiline: bool = False) -> str | None:
    """Display-safe text, or ``None`` if nothing printable is left.

    The result is NFC-normalized, has no control, zero-width, or bidi characters, holds
    only characters the display fonts can draw, has whitespace runs collapsed, and is cut
    to ``max_len`` characters with an ellipsis. With ``multiline`` single line breaks are
    kept (blank lines are dropped); otherwise every line break becomes a space.
    """
    if not isinstance(value, str):
        return None
    # Bound the work on a huge string before any regex runs over it.
    text = value[: max_len * 4 + 64]
    text = _CONTROL.sub(" ", text.replace("\r\n", "\n").replace("\r", "\n"))
    text = unicodedata.normalize("NFC", text)
    if not multiline:
        text = text.replace("\n", " ")
    text = _UNPRINTABLE.sub("", text)
    if multiline:
        lines = (_SPACES.sub(" ", line).strip() for line in text.split("\n"))
        text = "\n".join(line for line in lines if line)
    else:
        text = _WHITESPACE.sub(" ", text).strip()
    if not text:
        return None
    if len(text) <= max_len:
        return text
    return text[: max(0, max_len - 1)].rstrip() + "…"


# ---------- Times ----------

_MAX_TIME_TEXT = 64
_LOCAL_DATETIME = re.compile(r"(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2}))?")


def parse_instant(value: object) -> datetime | None:
    """An ISO 8601 timestamp that carries an offset, as an aware UTC datetime, else ``None``.

    A timestamp without an offset is rejected rather than guessed at.
    """
    if not isinstance(value, str) or len(value) > _MAX_TIME_TEXT:
        return None
    try:
        parsed = datetime.fromisoformat(value.strip())
    except ValueError:
        return None
    if parsed.tzinfo is None:
        return None
    return parsed.astimezone(UTC)


def parse_local_series(values: Sequence[object], tz: ZoneInfo = SOURCE_TZ) -> list[datetime | None]:
    """Wall-clock strings (``"2026-12-09 07:21"`` or ``"2026-12-09T07:00"``) as UTC instants.

    The output is aligned with the input; an unreadable entry is ``None``. Entries are
    expected in time order: when DST ends the repeated hour appears twice, and an entry
    that would not come after the previous one resolves to the later of its two instants,
    so both copies are kept and the series stays increasing.
    """
    out: list[datetime | None] = []
    previous: datetime | None = None
    for value in values:
        instant = _parse_local(value, tz, fold=0)
        if instant is not None and previous is not None and instant <= previous:
            instant = _parse_local(value, tz, fold=1)
        out.append(instant)
        if instant is not None:
            previous = instant
    return out


def _parse_local(value: object, tz: ZoneInfo, *, fold: int) -> datetime | None:
    if not isinstance(value, str) or len(value) > _MAX_TIME_TEXT:
        return None
    match = _LOCAL_DATETIME.fullmatch(value.strip())
    if match is None:
        return None
    year, month, day, hour, minute = (int(part) for part in match.group(1, 2, 3, 4, 5))
    second = int(match.group(6) or 0)
    try:
        local = datetime(year, month, day, hour, minute, second, tzinfo=tz, fold=fold)
    except ValueError:
        return None
    return local.astimezone(UTC)
