"""Open-Meteo marine and weather forecasts (free tier, no key), merged by hour.

Both requests use ``timezone=America/New_York``, so hourly times are local wall-clock
strings with no offset. They are resolved through ``SOURCE_TZ`` (DST-safe, keeping the
repeated hour) rather than through the reply's single ``utc_offset_seconds``. Units are
read from ``hourly_units`` rather than assumed.

The marine request asks for several wave models at once. Open-Meteo then suffixes every
column with the model name (``wave_height_ecmwf_wam025``; ``_marine_best_match`` for its
blend). A reply without suffixes (a single-model reply) is read as the blend. ECMWF WAM
has only the combined sea (height, direction, period); GFS-Wave also has the swell
partitions; neither has sea temperature, which comes from the blend.

Values outside the sanity limits become ``None``. One reply missing or unusable is a
warning; both raise.
"""

from __future__ import annotations

from collections.abc import Callable, Mapping, Sequence
from dataclasses import dataclass
from datetime import datetime
from typing import Any, Literal
from urllib.parse import urlencode

from lifeboard.common.http import BodyFormatError, Fetcher, HttpError
from lifeboard.widgets.surf.config import FORECAST_DAYS, SOURCE_TZ, LatLon, ModelVariant
from lifeboard.widgets.surf.models import OpenMeteoForecast, OpenMeteoHour, SourceMeta
from lifeboard.widgets.surf.sources._units import (
    KMH_TO_MPH,
    KN_TO_MPH,
    M_PER_MI,
    M_TO_FT,
    MS_TO_MPH,
    Quantity,
    as_number,
    c_to_f,
    parse_local_series,
    within,
)

SOURCE = "open-meteo"
MARINE_URL = "https://marine-api.open-meteo.com/v1/marine"
WEATHER_URL = "https://api.open-meteo.com/v1/forecast"

# Open-Meteo marine model ids per wave-model variant, and the blend ``hours`` uses.
MARINE_MODELS: dict[ModelVariant, str] = {"euro": "ecmwf_wam025", "us": "ncep_gfswave025"}
MARINE_BLEND = "best_match"
# Column suffixes Open-Meteo has used for the blend when several models are requested.
_BLEND_SUFFIXES = ("", "_marine_best_match", "_best_match")

# Wind-wave periods under this are model noise, not a sea anyone would describe.
_MIN_WIND_WAVE_PERIOD_S = 2.0
_REASON_TEXT_MAX = 200

Kind = Literal["length", "distance", "temperature", "speed", "plain"]
"""How a field's unit converts: ``length`` to feet (wave heights), ``distance`` to statute
miles (visibility), ``temperature`` to °F, ``speed`` to mph; ``plain`` is unitless."""


@dataclass(frozen=True)
class _Field:
    """One ``OpenMeteoHour`` attribute and the Open-Meteo variable it is read from."""

    attr: str
    variable: str
    quantity: Quantity
    kind: Kind = "plain"


MARINE_FIELDS: tuple[_Field, ...] = (
    _Field("wave_ft", "wave_height", "wave_ft", "length"),
    _Field("wave_from_deg", "wave_direction", "deg"),
    _Field("wave_period_s", "wave_period", "period_s"),
    _Field("swell_ft", "swell_wave_height", "wave_ft", "length"),
    _Field("swell_from_deg", "swell_wave_direction", "deg"),
    _Field("swell_period_s", "swell_wave_period", "period_s"),
    _Field("secondary_swell_ft", "secondary_swell_wave_height", "wave_ft", "length"),
    _Field("secondary_swell_from_deg", "secondary_swell_wave_direction", "deg"),
    _Field("secondary_swell_period_s", "secondary_swell_wave_period", "period_s"),
    _Field("wind_wave_ft", "wind_wave_height", "wave_ft", "length"),
    _Field("wind_wave_from_deg", "wind_wave_direction", "deg"),
    _Field("wind_wave_period_s", "wind_wave_period", "period_s"),
    _Field("sea_temp_f", "sea_surface_temperature", "water_f", "temperature"),
)

WEATHER_FIELDS: tuple[_Field, ...] = (
    _Field("air_f", "temperature_2m", "air_f", "temperature"),
    _Field("feels_f", "apparent_temperature", "feels_f", "temperature"),
    _Field("wind_mph", "wind_speed_10m", "wind_mph", "speed"),
    _Field("gust_mph", "wind_gusts_10m", "gust_mph", "speed"),
    _Field("wind_from_deg", "wind_direction_10m", "deg"),
    _Field("cloud_pct", "cloud_cover", "pct"),
    _Field("visibility_mi", "visibility", "visibility_mi", "distance"),
)

Row = dict[str, float | None]


# ---------- Fetch ----------


def fetch_forecast(fetcher: Fetcher, now: datetime, point: LatLon) -> OpenMeteoForecast:
    """Marine (every wave model) and weather forecasts for ``point``.

    One request failing still returns the other's fields, with a warning; both failing
    raises the marine error.
    """
    marine_url, weather_url = request_urls(point)
    marine_body = weather_body = None
    marine_error: Exception | None = None
    try:
        marine_body = fetcher.get_json(marine_url)
    except (HttpError, BodyFormatError) as exc:
        marine_error = exc
    try:
        weather_body = fetcher.get_json(weather_url)
    except (HttpError, BodyFormatError):
        if marine_error is not None:
            raise marine_error from None
    return parse_forecast(marine_body, weather_body, fetched_at=now, urls=(marine_url, weather_url))


def request_urls(point: LatLon) -> tuple[str, str]:
    """The marine and weather request URLs for ``point``."""
    common = {
        "latitude": str(point.lat),
        "longitude": str(point.lon),
        "timezone": SOURCE_TZ.key,
        "forecast_days": str(FORECAST_DAYS),
    }
    marine = {
        **common,
        "hourly": ",".join(f.variable for f in MARINE_FIELDS),
        "models": ",".join((MARINE_BLEND, *MARINE_MODELS.values())),
        "length_unit": "imperial",
    }
    weather = {
        **common,
        "hourly": ",".join(f.variable for f in WEATHER_FIELDS),
        "wind_speed_unit": "mph",
        "temperature_unit": "fahrenheit",
    }
    return f"{MARINE_URL}?{urlencode(marine)}", f"{WEATHER_URL}?{urlencode(weather)}"


# ---------- Parse ----------


def parse_forecast(
    marine_body: Any | None,
    weather_body: Any | None,
    *,
    fetched_at: datetime,
    urls: Sequence[str],
) -> OpenMeteoForecast:
    """Merge the marine and weather replies by local hour. Either may be ``None`` (missing).

    Raises ``ValueError`` when a reply is malformed (not an object, an error reply, no
    ``hourly.time``, an unknown unit) or when neither reply has a usable value.
    """
    marine = _Reply.check(marine_body, "marine") if marine_body is not None else None
    weather = _Reply.check(weather_body, "forecast") if weather_body is not None else None
    if marine is None and weather is None:
        raise ValueError("Open-Meteo: no responses")

    warnings: list[str] = []
    blend = _Reader(marine, MARINE_FIELDS, None) if marine else None
    per_model = (
        {variant: _Reader(marine, MARINE_FIELDS, model) for variant, model in MARINE_MODELS.items()}
        if marine
        else {}
    )
    read_weather = _Reader(weather, WEATHER_FIELDS, None) if weather else None

    # A reply whose columns are all missing or implausible counts as missing, not as data.
    if (
        marine
        and blend
        and not any(
            _has_value(blend.read(i))
            or any(reader.read(i)["wave_ft"] is not None for reader in per_model.values())
            for i in range(len(marine.times))
        )
    ):
        warnings.append("marine response has no usable values")
        marine, blend, per_model = None, None, {}
    if (
        weather
        and read_weather
        and not any(_has_value(read_weather.read(i)) for i in range(len(weather.times)))
    ):
        warnings.append("forecast response has no usable values")
        weather, read_weather = None, None
    if marine is None and weather is None:
        raise ValueError(f"Open-Meteo: no usable values ({'; '.join(warnings)})")

    rows = _merge_axes(marine.times if marine else [], weather.times if weather else [])
    instants = parse_local_series([key for key, _, _ in rows])
    unreadable = sum(1 for t in instants if t is None)
    if unreadable:
        warnings.append(f"dropped {unreadable} hour(s) with an unreadable time")

    def build(reader: _Reader | None) -> tuple[OpenMeteoHour, ...]:
        hours = []
        for time, (_, mi, wi) in zip(instants, rows, strict=True):
            if time is None:
                continue
            marine_row = reader.read(mi) if reader and mi is not None else {}
            weather_row = read_weather.read(wi) if read_weather and wi is not None else {}
            hours.append(OpenMeteoHour(time=time, **marine_row, **weather_row))
        return tuple(hours)

    hours = build(blend)
    models: dict[ModelVariant, tuple[OpenMeteoHour, ...]] = {}
    if marine:
        if not any(h.wave_ft is not None for h in hours):
            warnings.append(f"marine: no {MARINE_BLEND} wave columns")
        for variant, reader in per_model.items():
            model_hours = build(reader)
            if any(h.wave_ft is not None for h in model_hours):
                models[variant] = model_hours
            else:
                warnings.append(
                    f"marine: no usable {MARINE_MODELS[variant]} wave_height"
                    f" (model {variant} falls back)"
                )

    if marine_body is None:
        warnings.append("marine response missing")
    if weather_body is None:
        warnings.append("forecast response missing")
    return OpenMeteoForecast(
        meta=SourceMeta(SOURCE, fetched_at, tuple(urls), tuple(warnings)),
        hours=hours,
        models=models,
    )


@dataclass(frozen=True)
class _Reply:
    """The parts of one Open-Meteo reply the parser reads."""

    hourly: Mapping[str, Any]
    units: Mapping[str, Any]
    times: list[str]
    """The hourly time axis; a non-string entry becomes ``""`` (unreadable)."""

    @classmethod
    def check(cls, body: Any, what: str) -> _Reply:
        if not isinstance(body, Mapping):
            raise ValueError(f"Open-Meteo {what}: reply is not an object")
        if body.get("error"):
            reason = str(body.get("reason") or "error")[:_REASON_TEXT_MAX]
            raise ValueError(f"Open-Meteo {what}: {reason}")
        hourly = body.get("hourly")
        times = hourly.get("time") if isinstance(hourly, Mapping) else None
        if not isinstance(hourly, Mapping) or not isinstance(times, list):
            raise ValueError(f"Open-Meteo {what}: no hourly.time")
        units = body.get("hourly_units")
        return cls(
            hourly=hourly,
            units=units if isinstance(units, Mapping) else {},
            times=[t if isinstance(t, str) else "" for t in times],
        )

    def column(self, variable: str, model: str | None) -> tuple[list[Any], str | None] | None:
        """The values and unit of ``variable`` for ``model`` (``None`` = the blend), if present."""
        suffixes = (f"_{model}",) if model else _BLEND_SUFFIXES
        for suffix in suffixes:
            key = variable + suffix
            values = self.hourly.get(key)
            if isinstance(values, list):
                unit = self.units.get(key)
                # Open-Meteo reports "undefined" for a column the model does not have.
                return values, unit if isinstance(unit, str) and unit != "undefined" else None
        return None


class _Reader:
    """Reads one row of ``fields`` from a reply, for one model, with units converted."""

    def __init__(self, reply: _Reply, fields: Sequence[_Field], model: str | None) -> None:
        self._columns: list[tuple[_Field, list[Any] | None, Callable[[float], float]]] = []
        for field in fields:
            found = reply.column(field.variable, model)
            values, unit = found if found else (None, None)
            self._columns.append((field, values, _converter(field.kind, unit)))

    def read(self, index: int) -> Row:
        row: Row = {}
        for field, values, convert in self._columns:
            raw = as_number(values[index]) if values is not None and index < len(values) else None
            row[field.attr] = within(convert(raw), field.quantity) if raw is not None else None
        period = row.get("wind_wave_period_s")
        if period is not None and period < _MIN_WIND_WAVE_PERIOD_S:
            row["wind_wave_period_s"] = None
        return row


def _converter(kind: Kind, unit: str | None) -> Callable[[float], float]:
    """Conversion from ``unit`` to the model's unit; a missing unit means the requested one."""

    def same(value: float) -> float:
        return value

    table: dict[str, Callable[[float], float]]
    match kind:
        case "length":
            table = {"ft": same, "m": lambda v: v * M_TO_FT}
        case "distance":
            # No request parameter sets this unit, so a missing unit is the API default, m.
            unit = unit or "m"
            table = {
                "m": lambda v: v / M_PER_MI,
                "km": lambda v: v * 1000 / M_PER_MI,
                "ft": lambda v: v / M_TO_FT / M_PER_MI,
            }
        case "temperature":
            table = {"°F": same, "°C": c_to_f}
        case "speed":
            table = {
                "mp/h": same,
                "mph": same,
                "km/h": lambda v: v * KMH_TO_MPH,
                "m/s": lambda v: v * MS_TO_MPH,
                "kn": lambda v: v * KN_TO_MPH,
            }
        case "plain":
            return same
    if unit is None:
        return same
    if unit not in table:
        raise ValueError(f"Open-Meteo: unexpected {kind} unit {unit}")
    return table[unit]


def _has_value(row: Row) -> bool:
    return any(v is not None for v in row.values())


def _merge_axes(
    marine: Sequence[str], weather: Sequence[str]
) -> list[tuple[str, int | None, int | None]]:
    """``(time key, marine index, weather index)`` per output hour.

    Both APIs normally return the same axis: merge by position, which also keeps a
    repeated wall-clock hour (DST end) intact. Otherwise merge by time string on the
    sorted union of both axes.
    """
    if not marine:
        return [(t, None, i) for i, t in enumerate(weather)]
    if not weather:
        return [(t, i, None) for i, t in enumerate(marine)]
    if list(marine) == list(weather):
        return [(t, i, i) for i, t in enumerate(marine)]

    def first_index(axis: Sequence[str]) -> dict[str, int]:
        index: dict[str, int] = {}
        for i, t in enumerate(axis):
            index.setdefault(t, i)
        return index

    m_index, w_index = first_index(marine), first_index(weather)
    keys = sorted({*marine, *weather} - {""})
    return [(k, m_index.get(k), w_index.get(k)) for k in keys]
