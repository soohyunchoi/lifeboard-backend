"""NDBC realtime2 buoy data: standard meteorological (``.txt``) and spectral summary (``.spec``).

Both files are whitespace-separated tables, newest row first, timestamped in UTC, with
``MM`` for a missing value. The newest ``.txt`` row is often partial, so each field walks
back to its own latest usable row (within ``max_walk_back``) and keeps that row's time.
A value outside the sanity limits (a 999 sentinel, a negative height) is skipped like
``MM``. A swell or wind-wave partition is taken from a single ``.spec`` row so its height,
period, and direction belong together.

A reply with no data rows (an HTML error page, an empty body) or no usable field raises,
so the caller treats the source as failed instead of publishing an empty reading.
"""

from __future__ import annotations

import math
from collections.abc import Callable, Sequence
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta

from lifeboard.common.http import Fetcher
from lifeboard.widgets.surf.config import NDBC_BUOY
from lifeboard.widgets.surf.models import (
    NdbcBuoyObservation,
    NdbcSpectralPart,
    SourceMeta,
    Timed,
)
from lifeboard.widgets.surf.sources._units import (
    M_TO_FT,
    MS_TO_MPH,
    Quantity,
    c_to_f,
    compass_to_deg,
    within,
)

SOURCE = "ndbc"
BASE_URL = "https://www.ndbc.noaa.gov/data/realtime2"
DEFAULT_MAX_WALK_BACK = timedelta(hours=6)

# Columns this parser reads. A reply missing one gets a warning, which surfaces format drift.
TXT_COLUMNS = ("WDIR", "WSPD", "GST", "WVHT", "DPD", "APD", "MWD", "ATMP", "WTMP")
SPEC_COLUMNS = ("SwH", "SwP", "SwD", "WWH", "WWP", "WWD")

# A real row is about 100 characters; anything much longer is not one.
_MAX_LINE = 400
_TIME_COLUMNS = 5  # YY MM DD hh mm


@dataclass(frozen=True)
class NdbcRow:
    time: datetime
    cells: dict[str, str | None]
    """Column name to raw cell; ``None`` for ``MM`` or a short row."""


def fetch_buoy(fetcher: Fetcher, now: datetime, station: str = NDBC_BUOY) -> NdbcBuoyObservation:
    """Fetch and parse both files for ``station``. Raises if either request fails."""
    txt_url = f"{BASE_URL}/{station}.txt"
    spec_url = f"{BASE_URL}/{station}.spec"
    return parse_buoy(
        fetcher.get_text(txt_url),
        fetcher.get_text(spec_url),
        station=station,
        fetched_at=now,
        urls=(txt_url, spec_url),
    )


def parse_buoy(
    stdmet_text: str,
    spec_text: str,
    *,
    station: str,
    fetched_at: datetime,
    urls: Sequence[str],
    max_walk_back: timedelta = DEFAULT_MAX_WALK_BACK,
) -> NdbcBuoyObservation:
    """Parse the ``.txt`` and ``.spec`` files into one observation.

    One empty file is a warning; both empty, or no usable reading at all, raises
    ``ValueError``.
    """
    stdmet = parse_table(stdmet_text)
    spec = parse_table(spec_text)
    if not stdmet and not spec:
        raise ValueError(f"NDBC {station}: no data rows in .txt or .spec")

    warnings: list[str] = []
    if not stdmet:
        warnings.append("no rows in .txt")
    if not spec:
        warnings.append("no rows in .spec")
    missing = [
        *(c for c in TXT_COLUMNS if stdmet and c not in table_columns(stdmet_text)),
        *(c for c in SPEC_COLUMNS if spec and c not in table_columns(spec_text)),
    ]
    if missing:
        warnings.append(f"missing columns {' '.join(missing)}")

    stdmet_floor = stdmet[0].time - max_walk_back if stdmet else None
    spec_floor = spec[0].time - max_walk_back if spec else None

    def field(
        column: str, quantity: Quantity, convert: Callable[[float], float] = float
    ) -> Timed | None:
        def plausible(value: float) -> bool:
            return within(convert(value), quantity) is not None

        found = latest_field(stdmet, column, stdmet_floor, plausible)
        return Timed(convert(found.value), found.time) if found else None

    def part(height: str, period: str, direction: str) -> NdbcSpectralPart | None:
        row = _latest_complete(spec, (height, period, direction), spec_floor)
        if row is None:
            return None
        from_deg = compass_to_deg(row.cells[direction])
        height_m = _number(row.cells[height])
        period_s = _number(row.cells[period])
        if (
            from_deg is None
            or height_m is None
            or period_s is None
            or within(height_m * M_TO_FT, "wave_ft") is None
            or not within(period_s, "period_s")  # 0 s is "no swell": unusable here
        ):
            warnings.append(
                f"unparseable {height}/{period}/{direction} row at {row.time.isoformat()}"
            )
            return None
        return NdbcSpectralPart(height_m * M_TO_FT, period_s, from_deg, row.time)

    swell = part("SwH", "SwP", "SwD")
    wind_wave = part("WWH", "WWP", "WWD")
    readings = {
        "wave_height_ft": field("WVHT", "wave_ft", lambda m: m * M_TO_FT),
        "dominant_period_s": field("DPD", "period_s"),
        "average_period_s": field("APD", "period_s"),
        "mean_wave_from_deg": field("MWD", "deg"),
        "water_temp_f": field("WTMP", "water_f", c_to_f),
        "air_temp_f": field("ATMP", "air_f", c_to_f),
        "wind_from_deg": field("WDIR", "deg"),
        "wind_mph": field("WSPD", "wind_mph", lambda ms: ms * MS_TO_MPH),
        "gust_mph": field("GST", "gust_mph", lambda ms: ms * MS_TO_MPH),
    }
    if swell is None and wind_wave is None and all(v is None for v in readings.values()):
        hours = max_walk_back / timedelta(hours=1)
        raise ValueError(f"NDBC {station}: no usable readings within {hours:g} h of the newest row")

    return NdbcBuoyObservation(
        meta=SourceMeta(SOURCE, fetched_at, tuple(urls), tuple(warnings)),
        station=station,
        latest_time=stdmet[0].time if stdmet else None,
        swell=swell,
        wind_wave=wind_wave,
        **readings,
    )


def table_columns(text: str) -> list[str]:
    """Column names from the first ``#`` header line near the top, or ``[]``."""
    for line in text.splitlines()[:5]:
        if line.strip().startswith("#"):
            return line.strip()[1:].split()
    return []


def parse_table(text: str) -> list[NdbcRow]:
    """Parse an NDBC realtime2 table into rows, newest first.

    Column names come from the first ``#`` line; the second (units) line is skipped. Rows
    before a header, rows with an impossible timestamp, and overlong lines are skipped.
    """
    names: list[str] | None = None
    rows: list[NdbcRow] = []
    for raw in text.splitlines():
        if len(raw) > _MAX_LINE:
            continue
        line = raw.strip()
        if not line:
            continue
        if line.startswith("#"):
            if names is None:
                names = line[1:].split()
            continue
        if names is None:
            continue
        parts = line.split()
        time = _row_time(parts)
        if time is None:
            continue
        cells = {
            name: (parts[i] if i < len(parts) and parts[i] != "MM" else None)
            for i, name in enumerate(names)
            if i >= _TIME_COLUMNS
        }
        rows.append(NdbcRow(time, cells))
    rows.sort(key=lambda row: row.time, reverse=True)
    return rows


def latest_field(
    rows: Sequence[NdbcRow],
    column: str,
    floor: datetime | None = None,
    accept: Callable[[float], bool] = lambda _: True,
) -> Timed | None:
    """The newest raw numeric value of ``column`` no older than ``floor``, with its row time.

    Rows where the cell is missing, not a number, or rejected by ``accept`` are walked
    over. ``rows`` must be newest first, as ``parse_table`` returns them.
    """
    for row in rows:
        if floor is not None and row.time < floor:
            break
        value = _number(row.cells.get(column))
        if value is not None and accept(value):
            return Timed(value, row.time)
    return None


def _latest_complete(
    rows: Sequence[NdbcRow], columns: Sequence[str], floor: datetime | None
) -> NdbcRow | None:
    for row in rows:
        if floor is not None and row.time < floor:
            break
        if all(row.cells.get(c) is not None for c in columns):
            return row
    return None


def _row_time(parts: Sequence[str]) -> datetime | None:
    if len(parts) < _TIME_COLUMNS:
        return None
    try:
        year, month, day, hour, minute = (int(p) for p in parts[:_TIME_COLUMNS])
        if not 2000 <= year <= 2200:
            return None
        return datetime(year, month, day, hour, minute, tzinfo=UTC)
    except ValueError:
        return None


def _number(cell: str | None) -> float | None:
    if cell is None:
        return None
    try:
        value = float(cell)
    except ValueError:
        return None
    return value if math.isfinite(value) else None
