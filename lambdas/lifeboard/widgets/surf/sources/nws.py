"""National Weather Service (api.weather.gov): latest station observation and hourly forecast.

The API wants a User-Agent (``HttpClient`` sends one) and serves ``application/geo+json``.
Observation values are "quantitative values" (``{"unitCode": "wmoUnit:degC", "value": 7}``);
units are read, never assumed, and an unknown unit is a warning and a ``None`` rather than
a guessed conversion. Values outside the sanity limits become ``None`` and text is cleaned
and clamped. An observation with no usable value, or a forecast with no usable period,
raises so the caller treats the source as failed.
"""

from __future__ import annotations

import re
from collections.abc import Callable, Mapping, Sequence
from datetime import datetime
from typing import Any

from lifeboard.common.http import Fetcher
from lifeboard.widgets.surf.config import NWS_GRIDPOINT, NWS_OBSERVATION_STATION
from lifeboard.widgets.surf.models import (
    NwsHourlyForecast,
    NwsHourlyPeriod,
    NwsObservation,
    SourceMeta,
)
from lifeboard.widgets.surf.sources._units import (
    KMH_TO_MPH,
    KN_TO_MPH,
    M_PER_MI,
    MS_TO_MPH,
    Quantity,
    as_number,
    c_to_f,
    clean_text,
    compass_to_deg,
    parse_instant,
    within,
)

OBSERVATION_SOURCE = "nws-obs"
HOURLY_SOURCE = "nws-hourly"
BASE_URL = "https://api.weather.gov"
GEOJSON_HEADERS = {"Accept": "application/geo+json"}

# Longest sky text kept; NWS writes e.g. "Chance Light Rain then Patchy Fog".
SKY_TEXT_MAX = 80

Warn = Callable[[str], None]


def _ignore(_: str) -> None:
    pass


# ---------- Fetch ----------


def fetch_observation(fetcher: Fetcher, now: datetime) -> NwsObservation:
    """The latest observation at ``NWS_OBSERVATION_STATION``."""
    station = NWS_OBSERVATION_STATION
    url = f"{BASE_URL}/stations/{station}/observations/latest"
    body = fetcher.get_json(url, headers=GEOJSON_HEADERS)
    return parse_observation(body, station=station, fetched_at=now, urls=(url,))


def fetch_hourly(fetcher: Fetcher, now: datetime) -> NwsHourlyForecast:
    """The hourly forecast for the ``NWS_GRIDPOINT`` cell."""
    office, x, y = NWS_GRIDPOINT
    url = f"{BASE_URL}/gridpoints/{office}/{x},{y}/forecast/hourly"
    body = fetcher.get_json(url, headers=GEOJSON_HEADERS)
    return parse_hourly(body, fetched_at=now, urls=(url,))


# ---------- Quantitative values ----------


def _unit(qv: Mapping[str, Any]) -> str:
    code = qv.get("unitCode")
    return re.sub(r"^(wmoUnit|unit):", "", code) if isinstance(code, str) else ""


def _qv_number(qv: object) -> float | None:
    return as_number(qv.get("value")) if isinstance(qv, Mapping) else None


def qv_temp_f(qv: object, warn: Warn = _ignore) -> float | None:
    """A temperature quantitative value in °F."""
    value = _qv_number(qv)
    if value is None or not isinstance(qv, Mapping):
        return None
    unit = _unit(qv)
    if unit == "degC":
        return c_to_f(value)
    if unit == "degF":
        return value
    warn(f"unknown temperature unit {qv.get('unitCode')}")
    return None


_SPEED_TO_MPH = {
    "km_h-1": KMH_TO_MPH,
    "m_s-1": MS_TO_MPH,
    "mi_h-1": 1.0,
    "mph": 1.0,
    "kn": KN_TO_MPH,
    "kt": KN_TO_MPH,
}


def qv_speed_mph(qv: object, warn: Warn = _ignore) -> float | None:
    """A speed quantitative value in mph."""
    value = _qv_number(qv)
    if value is None or not isinstance(qv, Mapping):
        return None
    factor = _SPEED_TO_MPH.get(_unit(qv))
    if factor is None:
        warn(f"unknown speed unit {qv.get('unitCode')}")
        return None
    return value * factor


_LENGTH_TO_MI = {
    "m": 1 / M_PER_MI,
    "km": 1000 / M_PER_MI,
    "mi": 1.0,
}


def qv_distance_mi(qv: object, warn: Warn = _ignore) -> float | None:
    """A distance quantitative value in statute miles."""
    value = _qv_number(qv)
    if value is None or not isinstance(qv, Mapping):
        return None
    factor = _LENGTH_TO_MI.get(_unit(qv))
    if factor is None:
        warn(f"unknown distance unit {qv.get('unitCode')}")
        return None
    return value * factor


# ---------- Observation ----------


def parse_observation(
    body: Any, *, station: str, fetched_at: datetime, urls: Sequence[str]
) -> NwsObservation:
    """Parse ``/stations/{id}/observations/latest``.

    Raises ``ValueError`` when there are no properties or no usable value.
    """
    props = body.get("properties") if isinstance(body, Mapping) else None
    if not isinstance(props, Mapping):
        raise ValueError("NWS observation: no properties")
    warnings: list[str] = []

    def sane(value: float | None, quantity: Quantity, what: str) -> float | None:
        if value is None:
            return None
        kept = within(value, quantity)
        if kept is None:
            warnings.append(f"implausible {what} {round(value, 1):g} dropped")
        return kept

    warn = warnings.append
    air_f = sane(qv_temp_f(props.get("temperature"), warn), "air_f", "temperature")
    wind_chill_f = sane(qv_temp_f(props.get("windChill"), warn), "feels_f", "wind chill")
    heat_index_f = sane(qv_temp_f(props.get("heatIndex"), warn), "feels_f", "heat index")
    wind_mph = sane(qv_speed_mph(props.get("windSpeed"), warn), "wind_mph", "wind speed")
    gust_mph = sane(qv_speed_mph(props.get("windGust"), warn), "gust_mph", "wind gust")
    wind_from_deg = sane(_qv_number(props.get("windDirection")), "deg", "wind direction")
    visibility_mi = sane(
        qv_distance_mi(props.get("visibility"), warn), "visibility_mi", "visibility"
    )
    text = clean_text(props.get("textDescription"), SKY_TEXT_MAX)
    feels_f = next((t for t in (wind_chill_f, heat_index_f, air_f) if t is not None), None)

    values = (text, air_f, wind_from_deg, wind_mph, gust_mph, feels_f, visibility_mi)
    if all(v is None for v in values):
        raise ValueError(f"NWS observation {station}: no usable values")
    return NwsObservation(
        meta=SourceMeta(OBSERVATION_SOURCE, fetched_at, tuple(urls), tuple(warnings)),
        station=station,
        time=parse_instant(props.get("timestamp")),
        text=text,
        air_f=air_f,
        wind_from_deg=wind_from_deg,
        wind_mph=wind_mph,
        gust_mph=gust_mph,
        feels_f=feels_f,
        visibility_mi=visibility_mi,
    )


# ---------- Hourly forecast ----------

_WIND_SPEED = re.compile(
    r"\s*(\d+(?:\.\d+)?)(?:\s*to\s*(\d+(?:\.\d+)?))?\s*(mph|km/h|kt)?\s*", re.IGNORECASE
)
_WIND_TEXT_MAX = 40
_COMPASS_TEXT_MAX = 8


def parse_wind_speed(text: object) -> tuple[float, float] | None:
    """``"7 mph"`` is ``(7, 7)``; ``"5 to 10 mph"`` is ``(5, 10)``; anything else is ``None``."""
    if not isinstance(text, str):
        return None
    match = _WIND_SPEED.fullmatch(text[:_WIND_TEXT_MAX])
    if match is None:
        return None
    unit = (match.group(3) or "mph").lower()
    factor = {"km/h": KMH_TO_MPH, "kt": KN_TO_MPH}.get(unit, 1.0)
    low = float(match.group(1))
    high = float(match.group(2)) if match.group(2) else low
    return low * factor, high * factor


def parse_hourly(body: Any, *, fetched_at: datetime, urls: Sequence[str]) -> NwsHourlyForecast:
    """Parse ``/gridpoints/{office}/{x},{y}/forecast/hourly``.

    Periods without valid start and end times are dropped with a warning. Raises
    ``ValueError`` when there is no periods list or no usable period.
    """
    props = body.get("properties") if isinstance(body, Mapping) else None
    raw_periods = props.get("periods") if isinstance(props, Mapping) else None
    if not isinstance(raw_periods, list):
        raise ValueError("NWS hourly: no periods")

    warnings: list[str] = []
    periods: list[NwsHourlyPeriod] = []
    dropped = 0
    for raw in raw_periods:
        period = _parse_period(raw, warnings.append) if isinstance(raw, Mapping) else None
        if period is None:
            dropped += 1
        else:
            periods.append(period)
    if dropped:
        warnings.append(f"dropped {dropped} period(s) without valid start/end times")
    if not periods:
        raise ValueError("NWS hourly: no usable periods")
    return NwsHourlyForecast(
        meta=SourceMeta(HOURLY_SOURCE, fetched_at, tuple(urls), tuple(warnings)),
        periods=tuple(periods),
    )


def _parse_period(raw: Mapping[str, Any], warn: Warn) -> NwsHourlyPeriod | None:
    start = parse_instant(raw.get("startTime"))
    end = parse_instant(raw.get("endTime"))
    if start is None or end is None:
        return None

    # The default format gives temperature as a number plus temperatureUnit; the
    # quantitative-value format gives a {unitCode, value} object.
    temperature = raw.get("temperature")
    temp_f: float | None
    if isinstance(temperature, Mapping):
        temp_f = qv_temp_f(temperature, warn)
    else:
        temp_f = as_number(temperature)
        if temp_f is not None and raw.get("temperatureUnit") == "C":
            temp_f = c_to_f(temp_f)

    speed = raw.get("windSpeed")
    wind_range: tuple[float, float] | None
    if isinstance(speed, Mapping):
        mph = qv_speed_mph(speed)
        wind_range = None if mph is None else (mph, mph)
    else:
        wind_range = parse_wind_speed(speed)
    if wind_range and any(within(v, "wind_mph") is None for v in wind_range):
        wind_range = None

    direction = raw.get("windDirection")
    return NwsHourlyPeriod(
        start=start,
        end=end,
        is_daytime=raw.get("isDaytime") is True,
        temp_f=within(temp_f, "air_f"),
        wind_mph=(wind_range[0] + wind_range[1]) / 2 if wind_range else None,
        wind_from_deg=(
            compass_to_deg(direction[:_COMPASS_TEXT_MAX]) if isinstance(direction, str) else None
        ),
        short_forecast=clean_text(raw.get("shortForecast"), SKY_TEXT_MAX) or "",
        precip_pct=within(_qv_number(raw.get("probabilityOfPrecipitation")), "pct"),
    )
