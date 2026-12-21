"""Normalized data types produced by the surf data sources.

Every source module parses its raw response into these types. ``reduce`` combines them
into the published payload. Conventions:

- Times are timezone-aware ``datetime``s. Calendar dates are ``date``s in ``SOURCE_TZ``.
- Directions are degrees true that the wind or swell comes FROM.
- Units are imperial (ft, mph, °F). Values are unrounded; ``reduce`` rounds for display.
- A value a source did not report is ``None``, never ``0``.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from datetime import date, datetime
from enum import StrEnum
from typing import Literal

from lifeboard.widgets.surf.config import ModelVariant


class Call(StrEnum):
    """The five-level "should I go?" scale, worst to best."""

    DONT_BOTHER = "DON'T BOTHER"
    WORTH_A_LOOK = "WORTH A LOOK"
    GO_SURF = "GO SURF"
    FIRING = "FIRING"
    ALL_TIME = "ALL-TIME"

    @property
    def rank(self) -> int:
        """0 for ``DONT_BOTHER`` through 4 for ``ALL_TIME``."""
        return list(Call).index(self)


SwellRole = Literal["PRIMARY", "SECONDARY", "WIND WAVE"]
TideType = Literal["HI", "LO"]


@dataclass(frozen=True)
class SourceMeta:
    """Where and when a source result came from.

    Attributes:
        source: Source name, e.g. ``"ndbc"`` or ``"nycsurfco"``.
        fetched_at: When the request completed.
        urls: Requested URLs, for logs. Must not contain secrets.
        warnings: Non-fatal problems found while parsing.
    """

    source: str
    fetched_at: datetime
    urls: tuple[str, ...] = ()
    warnings: tuple[str, ...] = ()


# ---------- Shared building blocks ----------


@dataclass(frozen=True)
class SwellComponent:
    height_ft: float
    period_s: float
    from_deg: float
    role: SwellRole | None = None


@dataclass(frozen=True)
class WindReading:
    mph: float
    from_deg: float
    gust_mph: float | None = None


@dataclass(frozen=True)
class SurfRange:
    """Rideable face height range; ``plus`` is the "+" suffix in "1-2+ ft"."""

    min_ft: float
    max_ft: float
    plus: bool = False


@dataclass(frozen=True)
class TidePoint:
    time: datetime
    height_ft: float


@dataclass(frozen=True)
class TideExtreme:
    time: datetime
    height_ft: float
    type: TideType


# ---------- Forecast sources (NYC Surf Co, Surfline) ----------


@dataclass(frozen=True)
class SurfHour:
    time: datetime
    surf: SurfRange | None = None
    swells: tuple[SwellComponent, ...] = ()
    wind: WindReading | None = None
    native_rating: str | None = None
    """The source's own rating, unmapped (e.g. Surfline ``"POOR_TO_FAIR"``)."""
    call: Call | None = None
    """The rating mapped onto ``Call``, when the source module can map it."""


@dataclass(frozen=True)
class HalfDayOutlook:
    period: Literal["AM", "PM"]
    surf: SurfRange | None = None
    wind: WindReading | None = None
    call: Call | None = None
    native_rating: str | None = None


@dataclass(frozen=True)
class DayOutlook:
    date: date
    am: HalfDayOutlook | None = None
    pm: HalfDayOutlook | None = None
    note: str | None = None


@dataclass(frozen=True)
class ModelForecast:
    """The forecast-derived part of a report for one wave model."""

    hourly: tuple[SurfHour, ...] = ()
    days: tuple[DayOutlook, ...] = ()


@dataclass(frozen=True)
class SurfNow:
    as_of: datetime | None = None
    surf: SurfRange | None = None
    call: Call | None = None
    native_rating: str | None = None
    note: str | None = None
    swells: tuple[SwellComponent, ...] = ()
    wind: WindReading | None = None
    water_f: float | None = None
    air_f: float | None = None


@dataclass(frozen=True)
class SunTimes:
    """Sun times for one local calendar date. Any may be ``None`` at extreme latitudes."""

    date: date
    first_light: datetime | None
    """Civil twilight begins (sun 6° below the horizon)."""
    sunrise: datetime | None
    sunset: datetime | None
    last_light: datetime | None
    """Civil twilight ends."""


@dataclass(frozen=True)
class SurfReport:
    """One forecast source's report for one spot (NYC Surf Co or Surfline).

    ``hourly`` and ``days`` are the source's own default model. ``models`` holds
    per-model forecasts when the source publishes more than one (NYC Surf Co has
    GFS and ECMWF); a single-model source leaves it empty.
    """

    meta: SourceMeta
    spot_id: str
    now: SurfNow | None = None
    hourly: tuple[SurfHour, ...] = ()
    days: tuple[DayOutlook, ...] = ()
    tide_points: tuple[TidePoint, ...] = ()
    tide_extremes: tuple[TideExtreme, ...] = ()
    forecaster_note: str | None = None
    models: dict[ModelVariant, ModelForecast] = field(default_factory=dict)


# ---------- NDBC buoy ----------


@dataclass(frozen=True)
class Timed:
    """A reading with its own observation time. NDBC fields are read independently,
    walking back over missing ("MM") values, so each can come from a different row."""

    value: float
    time: datetime


@dataclass(frozen=True)
class NdbcSpectralPart:
    """A swell or wind-wave partition from the buoy's ``.spec`` file."""

    height_ft: float
    period_s: float
    from_deg: float
    """Center of the 16-point compass sector NDBC reports."""
    time: datetime


@dataclass(frozen=True)
class NdbcBuoyObservation:
    meta: SourceMeta
    station: str
    latest_time: datetime | None
    wave_height_ft: Timed | None
    dominant_period_s: Timed | None
    average_period_s: Timed | None
    mean_wave_from_deg: Timed | None
    water_temp_f: Timed | None
    air_temp_f: Timed | None
    wind_from_deg: Timed | None
    """Buoy anemometer: an offshore reading, not at the beach."""
    wind_mph: Timed | None
    gust_mph: Timed | None
    swell: NdbcSpectralPart | None
    wind_wave: NdbcSpectralPart | None


# ---------- NWS ----------


@dataclass(frozen=True)
class NwsObservation:
    meta: SourceMeta
    station: str
    time: datetime | None
    text: str | None
    """``textDescription``, e.g. ``"Mostly Cloudy"``."""
    air_f: float | None
    wind_from_deg: float | None
    wind_mph: float | None
    gust_mph: float | None
    feels_f: float | None
    """Wind chill, else heat index, else air temperature."""
    visibility_mi: float | None = None


@dataclass(frozen=True)
class NwsHourlyPeriod:
    start: datetime
    end: datetime
    is_daytime: bool
    temp_f: float | None
    wind_mph: float | None
    """Midpoint of the forecast range ("5 to 10 mph" is 7.5)."""
    wind_from_deg: float | None
    short_forecast: str
    precip_pct: float | None


@dataclass(frozen=True)
class NwsHourlyForecast:
    meta: SourceMeta
    periods: tuple[NwsHourlyPeriod, ...]


# ---------- NOAA CO-OPS ----------


@dataclass(frozen=True)
class CoopsTidePredictions:
    """Tide predictions relative to MLLW."""

    meta: SourceMeta
    station: str
    extremes: tuple[TideExtreme, ...]
    hourly: tuple[TidePoint, ...]


# ---------- Open-Meteo ----------


@dataclass(frozen=True)
class OpenMeteoHour:
    """One hour of marine and weather forecast, merged.

    The marine grid cell sits a few miles offshore and reads low against the buoy, so
    treat its wave numbers as a trend rather than as the size at the beach.
    """

    time: datetime
    wave_ft: float | None = None
    wave_from_deg: float | None = None
    wave_period_s: float | None = None
    swell_ft: float | None = None
    swell_from_deg: float | None = None
    swell_period_s: float | None = None
    secondary_swell_ft: float | None = None
    secondary_swell_from_deg: float | None = None
    secondary_swell_period_s: float | None = None
    wind_wave_ft: float | None = None
    wind_wave_from_deg: float | None = None
    wind_wave_period_s: float | None = None
    sea_temp_f: float | None = None
    air_f: float | None = None
    feels_f: float | None = None
    wind_mph: float | None = None
    gust_mph: float | None = None
    wind_from_deg: float | None = None
    cloud_pct: float | None = None
    visibility_mi: float | None = None


@dataclass(frozen=True)
class OpenMeteoForecast:
    """Hourly forecast from local midnight today onward.

    ``hours`` uses Open-Meteo's best-match marine blend. ``models`` holds the same hours
    with the marine fields from one wave model each; weather fields are shared. A model
    is absent when the response had no usable data for it.
    """

    meta: SourceMeta
    hours: tuple[OpenMeteoHour, ...]
    models: dict[ModelVariant, tuple[OpenMeteoHour, ...]] = field(default_factory=dict)


# ---------- Everything one run fetched ----------


@dataclass(frozen=True)
class SpotSources:
    """Per-spot source results; ``None`` where the source failed or does not cover the spot."""

    nycsurfco: SurfReport | None = None
    surfline: SurfReport | None = None
    open_meteo: OpenMeteoForecast | None = None


@dataclass(frozen=True)
class SourceBundle:
    """Every source result from one run.

    Attributes:
        fetched_at: When the run started.
        spots: Per-spot results keyed by ``Spot.id``.
        buoy, nws_obs, nws_hourly, tides: Shared results; ``None`` where the source failed.
        sun_today, sun_tomorrow: Computed locally, so always present.
        failures: Source name to a one-line error, for every source that failed.
    """

    fetched_at: datetime
    spots: dict[str, SpotSources]
    buoy: NdbcBuoyObservation | None
    nws_obs: NwsObservation | None
    nws_hourly: NwsHourlyForecast | None
    tides: CoopsTidePredictions | None
    sun_today: SunTimes
    sun_tomorrow: SunTimes
    failures: dict[str, str] = field(default_factory=dict)
