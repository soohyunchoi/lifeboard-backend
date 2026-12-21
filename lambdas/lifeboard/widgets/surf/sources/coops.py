"""NOAA CO-OPS tide predictions: highs and lows plus an hourly curve, in feet above MLLW.

Requested with ``time_zone=lst_ldt``, so timestamps are local wall-clock times in
``SOURCE_TZ`` with DST applied by NOAA; they are resolved through the zone, keeping the
repeated hour when DST ends. Predictions are harmonic and never change for a given date.

CO-OPS reports errors as HTTP 200 with an ``{"error": {...}}`` body. Rows with an
unreadable time or an implausible height are dropped. The hourly curve is required: a
reply without at least two usable hourly points raises. The hi/lo product only labels the
curve, so when it fails the highs and lows are estimated from the hourly points instead.
"""

from __future__ import annotations

import math
from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from datetime import datetime, timedelta
from typing import Any
from urllib.parse import urlencode

from lifeboard.common.http import BodyFormatError, Fetcher, HttpError
from lifeboard.widgets.surf.config import COOPS_TIDE_STATION, SOURCE_TZ
from lifeboard.widgets.surf.models import (
    CoopsTidePredictions,
    SourceMeta,
    TideExtreme,
    TidePoint,
    TideType,
)
from lifeboard.widgets.surf.sources._units import parse_local_series, within

SOURCE = "coops"
BASE_URL = "https://api.tidesandcurrents.noaa.gov/api/prod/datagetter"
# CO-OPS asks callers to name their application; generic on purpose.
APPLICATION = "lifeboard"
# Today plus this many whole local days (``end_date`` is inclusive). Two reaches past local
# midnight after tomorrow, where the published tide curve ends.
DAYS_AHEAD = 2

_HOUR = timedelta(hours=1)
_ERROR_TEXT_MAX = 200
_HILO_TYPES: dict[str, TideType] = {"H": "HI", "HH": "HI", "L": "LO", "LL": "LO"}


def fetch_tides(
    fetcher: Fetcher, now: datetime, station: str = COOPS_TIDE_STATION
) -> CoopsTidePredictions:
    """Predictions for local today through today + ``DAYS_AHEAD``.

    A failed hourly request raises; a failed hi/lo request only costs the exact extremes.
    """
    hilo_url = request_url(station, now, "hilo")
    hourly_url = request_url(station, now, "h")
    hilo_body: Any = None
    hilo_error: str | None = None
    try:
        hilo_body = fetcher.get_json(hilo_url)
    except (HttpError, BodyFormatError) as exc:
        hilo_error = str(exc)
    hourly_body = fetcher.get_json(hourly_url)
    return parse_tides(
        hilo_body,
        hourly_body,
        station=station,
        fetched_at=now,
        urls=(hilo_url, hourly_url),
        hilo_error=hilo_error,
    )


def request_url(station: str, now: datetime, interval: str) -> str:
    """The datagetter URL for ``interval`` (``"hilo"`` or ``"h"``) covering the request window."""
    begin = now.astimezone(SOURCE_TZ).date()
    end = begin + timedelta(days=DAYS_AHEAD)
    query = {
        "product": "predictions",
        "station": station,
        "begin_date": begin.strftime("%Y%m%d"),
        "end_date": end.strftime("%Y%m%d"),
        "datum": "MLLW",
        "units": "english",
        "time_zone": "lst_ldt",
        "format": "json",
        "interval": interval,
        "application": APPLICATION,
    }
    return f"{BASE_URL}?{urlencode(query)}"


def parse_tides(
    hilo_body: Any,
    hourly_body: Any,
    *,
    station: str,
    fetched_at: datetime,
    urls: Sequence[str],
    hilo_error: str | None = None,
) -> CoopsTidePredictions:
    """Parse the hi/lo and hourly responses.

    ``hilo_error`` says why the hi/lo request failed when it did (``hilo_body`` is then
    ignored); the extremes are then estimated from the hourly curve, with a warning.
    Raises ``ValueError`` when the hourly response is unusable.
    """
    hourly = parse_hourly(hourly_body)
    if len(hourly) < 2:
        raise ValueError(f"CO-OPS {station}: no usable hourly predictions")

    warnings: list[str] = []
    try:
        if hilo_error is not None:
            raise ValueError(hilo_error)
        extremes = parse_hilo(hilo_body)
    except ValueError as exc:
        extremes = extremes_from_hourly(hourly)
        warnings.append(
            f"hilo: {exc}; {len(extremes)} highs and lows estimated from the hourly curve"
        )
    return CoopsTidePredictions(
        meta=SourceMeta(SOURCE, fetched_at, tuple(urls), tuple(warnings)),
        station=station,
        extremes=tuple(extremes),
        hourly=tuple(hourly),
    )


def parse_hilo(body: Any) -> list[TideExtreme]:
    """Highs and lows from an ``interval=hilo`` response.

    Raises ``ValueError`` on an error reply.
    """
    return [
        TideExtreme(row.time, row.height_ft, _HILO_TYPES[row.type])
        for row in _predictions(body, "hilo")
        if row.type in _HILO_TYPES
    ]


def parse_hourly(body: Any) -> list[TidePoint]:
    """Points from an ``interval=h`` response.

    Raises ``ValueError`` on an error reply.
    """
    return [TidePoint(row.time, row.height_ft) for row in _predictions(body, "hourly")]


def extremes_from_hourly(hourly: Sequence[TidePoint]) -> list[TideExtreme]:
    """Highs and lows estimated from an hourly curve.

    Every strict local extreme of three consecutive, evenly spaced hourly points is
    refined to the vertex of the parabola through them. For a semidiurnal tide this lands
    within about 10 minutes and 0.05 ft of the published hi/lo product.
    """
    out: list[TideExtreme] = []
    for a, b, c in zip(hourly, hourly[1:], hourly[2:], strict=False):
        if b.time - a.time != _HOUR or c.time - b.time != _HOUR:
            continue
        is_high = a.height_ft <= b.height_ft > c.height_ft
        is_low = a.height_ft >= b.height_ft < c.height_ft
        if not is_high and not is_low:
            continue
        curvature = a.height_ft - 2 * b.height_ft + c.height_ft
        offset_h = (
            0.0
            if curvature == 0
            else max(-0.5, min(0.5, 0.5 * (a.height_ft - c.height_ft) / curvature))
        )
        height = b.height_ft - 0.25 * (a.height_ft - c.height_ft) * offset_h
        time = _round_to_minute(b.time + offset_h * _HOUR)
        out.append(TideExtreme(time, round(height, 3), "HI" if is_high else "LO"))
    return out


@dataclass(frozen=True)
class _Prediction:
    time: datetime
    height_ft: float
    type: str | None


def _predictions(body: Any, what: str) -> list[_Prediction]:
    """Usable rows of a predictions response: readable local time, plausible height."""
    if isinstance(body, Mapping) and body.get("error") is not None:
        error = body["error"]
        message = error.get("message") if isinstance(error, Mapping) else None
        raise ValueError(f"CO-OPS {what}: {str(message or 'error')[:_ERROR_TEXT_MAX]}")
    rows = body.get("predictions") if isinstance(body, Mapping) else None
    if not isinstance(rows, list):
        raise ValueError(f"CO-OPS {what}: no predictions")

    candidates = [
        (row.get("t"), height, row.get("type"))
        for row in rows
        if isinstance(row, Mapping)
        and (height := within(_height(row.get("v")), "tide_ft")) is not None
    ]
    times = parse_local_series([t for t, _, _ in candidates], SOURCE_TZ)
    return [
        _Prediction(time, height, kind if isinstance(kind, str) else None)
        for time, (_, height, kind) in zip(times, candidates, strict=True)
        if time is not None
    ]


def _height(value: object) -> float | None:
    """CO-OPS sends heights as strings (``"0.289"``); accept a bare number too."""
    if isinstance(value, str):
        try:
            number = float(value)
        except ValueError:
            return None
        return number if math.isfinite(number) else None
    return within(value, "tide_ft")


def _round_to_minute(time: datetime) -> datetime:
    seconds = time.timestamp()
    return datetime.fromtimestamp(round(seconds / 60) * 60, tz=time.tzinfo)
