"""Reduce one run's source results into the published surf document (``SurfData``).

``build_data`` is pure: it reads only its arguments, so the same bundle, clock and
previous payload always produce the same document.

Source precedence, field by field (the first source with a sane value wins):

=====================  ===================================================================
surf now               Surfline, NYC Surf Co, then the face-height heuristic on the swells
surf by half-day       Surfline, NYC Surf Co, then the heuristic on Open-Meteo hours
call (now, half-day)   NYC Surf Co, Surfline (mapped onto ``Call``), then the computed score
best window            NYC Surf Co hourly calls, Surfline hourly calls, then scored
                       Open-Meteo hours
swells, water          NDBC buoy, Surfline, NYC Surf Co, then Open-Meteo
wind, air              NWS KJFK, Surfline, then Open-Meteo
sky                    NWS hourly forecast, NWS KJFK, then Open-Meteo cloud cover
visibility             NWS KJFK, then Open-Meteo
tide (and its curve)   NOAA CO-OPS, then Surfline tides
buoy                   NDBC significant height, dominant period and mean direction; the
                       model height beside it from Open-Meteo, requested model then blend
sun                    computed locally
dawn surf              Surfline hourly, NYC Surf Co hourly, then the heuristic on Open-Meteo
dawn call              NYC Surf Co hourly, Surfline hourly (mapped), then the computed score
dawn swell             Surfline hourly, NYC Surf Co hourly, then Open-Meteo swell partition
dawn wind              NWS hourly forecast, Surfline hourly, then Open-Meteo
dawn tide              the published tide (above), interpolated at dawn
=====================  ===================================================================

The buoy has no secondary swell partition, so with buoy swells the SECONDARY row comes from
Surfline, NYC Surf Co, then Open-Meteo. Forecast rows use the requested wave ``model`` where
a source publishes more than one model; Open-Meteo hours fall back to its best-match blend.

Dawn is the forecast for the hour containing the next first light after now. It is
published on every run; the renderer decides from its own clock when to show it. A field
is ``None`` when no source covers that hour.

Best window: ``None`` when the best call it would show is DON'T BOTHER, so a flat day
doesn't advertise the whole of daylight as its "best" window.

Spot isolation: "Surfline" and "NYC Surf Co" above mean the spot's own report. A spot never
borrows another spot's report, so a spot whose forecaster failed falls through to the
shared buoy and model data rather than showing another beach's call under its name.
Shared conditions (water, air, tide) may use any spot's report, default spot first.

Freshness: an observation older than ``OBSERVATION_FRESH_FOR`` loses its precedence, so a
buoy that stopped reporting yields to a fresher lower-ranked source. It is still used when
nothing fresher has a value.

Hostile data: every number is checked against ``_LIMITS`` before use, so one implausible
value falls through to the next source. A section whose code fails on malformed data is
logged and treated as having no live data, which costs that section only.

Carry-forward: when no live source yields a section, it is copied from ``previous`` (the
last published ``data``) while it is still young enough, and the failed sources that feed
it are reported as ``"carried"``:

- a spot's ``now``, while its ``as_of`` is within ``NOW_CARRY_MAX_AGE`` (marked stale);
- a spot's ``days``, while the forecast was issued at most ``FORECAST_CARRY_MAX_AGE_DAYS``
  ago, with days that have passed dropped;
- a spot's ``best_window``, while it has not ended;
- a spot's ``dawn``, while its time is still ahead (marked stale);
- ``tide``, while the carried highs and lows or hourly curve still cover now (predictions
  don't age, so coverage is the limit). Height, trend and next extreme are recomputed from
  them, and the curve keeps the hours still inside its span;
- ``buoy``, while its ``as_of`` is within ``BUOY_MAX_AGE``.

Water, air, sky and visibility carry no timestamp in the payload, so their age can't be bounded and
they are not carried; they show as unknown instead.
"""

from __future__ import annotations

import logging
import math
import re
from collections.abc import Callable, Collection, Iterable, Mapping, Sequence
from dataclasses import dataclass, replace
from datetime import UTC, date, datetime, time, timedelta
from typing import Any, Literal, cast

from lifeboard.widgets.surf.config import (
    FORECAST_DAYS,
    FORECAST_MODEL,
    SOURCE_TZ,
    SPOTS,
    TIDE_STATION_NAMES,
    ModelVariant,
    Spot,
)
from lifeboard.widgets.surf.derive import (
    BestWindow,
    Daylight,
    ForecastHourScore,
    ScoredHour,
    best_window,
    computed_call_score,
    descriptor,
    norm_deg,
    payload_deg,
    round_half,
    round_int,
    round_to,
    score_forecast_hour,
    score_to_call,
    surf_face_height,
    tide_at,
    tide_between_extremes,
    tide_trend,
    wetsuit,
    wind_relation,
)
from lifeboard.widgets.surf.models import (
    Call,
    DayOutlook,
    HalfDayOutlook,
    ModelForecast,
    OpenMeteoHour,
    SourceBundle,
    SourceMeta,
    SpotSources,
    SurfHour,
    SurfRange,
    SurfReport,
    SwellComponent,
    SwellRole,
    TideExtreme,
    TidePoint,
    WindReading,
)
from lifeboard.widgets.surf.payload import (
    BuoyData,
    CallLabel,
    ConditionsData,
    DawnData,
    DawnTideData,
    DayData,
    HalfDayData,
    SourceStatus,
    SpotData,
    SpotNowData,
    SunData,
    SurfData,
    SurfRangeData,
    SwellData,
    TideCurvePoint,
    TideData,
    TideExtremeData,
    WetsuitData,
    WindData,
    WindowData,
)

log = logging.getLogger(__name__)

# ---------- Tunables ----------

OBSERVATION_FRESH_FOR = timedelta(hours=3)
"""An observation older than this yields precedence to a fresher source. The buoy and KJFK
report at least hourly, so three missed reports means the station is stuck."""

NOW_CARRY_MAX_AGE = timedelta(hours=3)
"""Longest a spot's current conditions are carried forward. Past this a dash is more
honest than conditions that may have changed completely."""

BUOY_MAX_AGE = timedelta(hours=6)
"""Longest a buoy reading is published, live or carried. Older, it says nothing about the
sea the forecast describes."""

TIDE_CURVE_DAYS = 2
"""Local days the published tide curve spans, from local midnight today."""

FORECAST_CARRY_MAX_AGE_DAYS = 1
"""Longest, in calendar days, a forecast is carried forward: yesterday's outlook is still
useful today, but not the day after."""

SECONDARY_SWELL_MIN_FT = 0.1
"""Open-Meteo reports a secondary swell of a few hundredths of a foot rather than none."""

HALF_DAY_HOURS: dict[Literal["AM", "PM"], tuple[int, int]] = {"AM": (6, 12), "PM": (12, 18)}
"""Local hours ``[start, end)`` a computed half-day is drawn from."""

CALL_SCORES: dict[Call, float] = {
    Call.DONT_BOTHER: 20,
    Call.WORTH_A_LOOK: 45,
    Call.GO_SURF: 65,
    Call.FIRING: 82,
    Call.ALL_TIME: 95,
}
"""A representative score per call, so a forecaster's hourly calls can drive the best
window. Each maps back to its own call, and adjacent calls sit more than the window
tolerance apart, so a window never spans two calls."""

SKY_MAX_CHARS = 24
MAX_WARNINGS = 20

SHARED_SOURCES: tuple[str, ...] = ("ndbc", "nws-obs", "nws-hourly", "coops", "open-meteo")


class NoSurfDataError(Exception):
    """No source, live or carried forward, produced anything worth publishing.

    Raised by ``build_data`` only when every spot lacks both current conditions and an
    outlook and there is no tide. The caller should keep the previously published payload
    rather than replace it with an empty one.
    """


# ---------- Sanity limits ----------

Quantity = Literal["wave_ft", "period_s", "deg", "wind_mph", "gust_mph", "air_f", "feels_f",
                   "water_f", "tide_ft", "pct", "visibility_mi"]  # fmt: skip

_LIMITS: dict[Quantity, tuple[float, float]] = {
    "wave_ft": (0, 60),
    "period_s": (0, 30),
    "deg": (0, 360),
    "wind_mph": (0, 150),
    "gust_mph": (0, 200),
    "air_f": (-40, 130),
    "feels_f": (-80, 150),
    "water_f": (26, 95),
    "tide_ft": (-10, 15),
    "pct": (0, 100),
    "visibility_mi": (0, 100),
}
"""Inclusive plausible range per quantity, in the units ``models`` uses."""


def _within(v: float | None, quantity: Quantity) -> float | None:
    """``v`` if it is a finite number inside the quantity's limits, else ``None``."""
    if v is None or isinstance(v, bool) or not isinstance(v, int | float) or not math.isfinite(v):
        return None
    lo, hi = _LIMITS[quantity]
    return float(v) if lo <= v <= hi else None


def _sane_swell(s: SwellComponent) -> bool:
    height = _within(s.height_ft, "wave_ft")
    period = _within(s.period_s, "period_s")
    return (
        height is not None
        and height > 0
        and period is not None
        and period > 0
        and _within(s.from_deg, "deg") is not None
    )


def _sane_range(r: SurfRange | None) -> SurfRange | None:
    if r is None:
        return None
    lo, hi = _within(r.min_ft, "wave_ft"), _within(r.max_ft, "wave_ft")
    if lo is None or hi is None:
        return None
    return SurfRange(min(lo, hi), max(lo, hi), bool(r.plus))


def _sane_wind(w: WindReading | None) -> WindReading | None:
    if w is None:
        return None
    mph, from_deg = _within(w.mph, "wind_mph"), _within(w.from_deg, "deg")
    if mph is None or from_deg is None:
        return None
    return WindReading(mph, from_deg, _within(w.gust_mph, "gust_mph"))


def _sane_points[P: (TidePoint, TideExtreme)](points: Iterable[P]) -> list[P]:
    """Points with an aware time and a plausible height, in time order."""
    kept = [
        p
        for p in points
        if p.time.tzinfo is not None and _within(p.height_ft, "tide_ft") is not None
    ]
    return sorted(kept, key=lambda p: p.time)


def _valid_call(c: object) -> Call | None:
    return c if isinstance(c, Call) else None


# ---------- Output formatting ----------


def _iso(t: datetime) -> str:
    # Minute precision: the display never shows seconds, and computed times (sun,
    # window bounds) would otherwise change the payload, and the frame, every run.
    return t.astimezone(UTC).replace(second=0, microsecond=0).isoformat()


def _call_label(call: Call) -> CallLabel:
    return cast(CallLabel, call.value)


def _range_data(r: SurfRange) -> SurfRangeData:
    lo, hi = round_half(r.min_ft), round_half(r.max_ft)
    return {"min_ft": lo, "max_ft": max(lo, hi), "plus": r.plus}


def _wind_data(w: WindReading, shore_normal_deg: float) -> WindData:
    return {
        "mph": round_int(w.mph),
        "gust_mph": round_int(w.gust_mph) if w.gust_mph is not None else None,
        "from_deg": payload_deg(w.from_deg),
        "relation": wind_relation(w.from_deg, shore_normal_deg),
    }


def _swell_data(s: SwellComponent) -> SwellData:
    return {
        "role": s.role or "PRIMARY",
        "height_ft": round_to(s.height_ft, 1),
        "period_s": round_int(s.period_s),
        "from_deg": payload_deg(s.from_deg),
    }


def _extreme_data(e: TideExtreme) -> TideExtremeData:
    return {"type": e.type, "time": _iso(e.time), "height_ft": round_to(e.height_ft, 1)}


# ---------- Small helpers ----------


def _hour_at[H: (OpenMeteoHour, SurfHour)](hours: Iterable[H], t: datetime) -> H | None:
    """The hour containing ``t``; hours cover ``[time, time + 1 h)``. Naive times never match."""
    return next(
        (
            h
            for h in hours
            if h.time.tzinfo is not None and h.time <= t < h.time + timedelta(hours=1)
        ),
        None,
    )


def _forecast(report: SurfReport | None, model: ModelVariant) -> ModelForecast:
    """The report's rows for ``model`` when it publishes per-model rows, else its default."""
    if report is None:
        return ModelForecast()
    return report.models.get(model) or ModelForecast(report.hourly, report.days)


def _assign_roles(swells: Iterable[SwellComponent]) -> list[SwellComponent]:
    """At most one PRIMARY, SECONDARY and WIND WAVE, in that order.

    A source that labels nothing gets its first component promoted to PRIMARY and the
    next to SECONDARY. A lone wind wave stays a wind wave.
    """
    pool = [s for s in swells if _sane_swell(s)]

    def take(match: Callable[[SwellComponent], bool]) -> SwellComponent | None:
        for i, s in enumerate(pool):
            if match(s):
                return pool.pop(i)
        return None

    primary = take(lambda s: s.role == "PRIMARY") or take(lambda s: s.role != "WIND WAVE")
    secondary = take(lambda s: s.role == "SECONDARY") or take(lambda s: s.role is None)
    wind_wave = take(lambda s: s.role == "WIND WAVE")
    out: list[SwellComponent] = []
    if primary:
        out.append(replace(primary, role="PRIMARY"))
    if secondary:
        out.append(replace(secondary, role="SECONDARY"))
    if wind_wave:
        out.append(wind_wave)
    return out


def _mean_wind(hours: Iterable[OpenMeteoHour]) -> WindReading | None:
    """Plain mean speed and speed-weighted circular mean direction."""
    x = y = speed = 0.0
    n = 0
    for h in hours:
        mph, from_deg = _within(h.wind_mph, "wind_mph"), _within(h.wind_from_deg, "deg")
        if mph is None or from_deg is None:
            continue
        x += mph * math.sin(math.radians(from_deg))
        y += mph * math.cos(math.radians(from_deg))
        speed += mph
        n += 1
    if n == 0:
        return None
    return WindReading(speed / n, norm_deg(math.degrees(math.atan2(x, y))))


def _sky_text(text: str | None) -> str | None:
    """``"Chance Light Rain then Patchy Fog"`` becomes ``"CHANCE LIGHT RAIN"``.

    Only the first clause counts; "then ..." describes later hours.
    """
    if not text:
        return None
    first = re.split(r"\s+then\s+", text, maxsplit=1, flags=re.IGNORECASE)[0]
    words = "".join(c for c in first if c.isprintable()).upper().split()
    out = ""
    for word in words:
        candidate = f"{out} {word}" if out else word
        if len(candidate) > SKY_MAX_CHARS:
            break
        out = candidate
    return out or None


def _sky_from_cloud(cloud_pct: float, daytime: bool) -> str:
    if cloud_pct < 20:
        return "SUNNY" if daytime else "CLEAR"
    if cloud_pct < 50:
        return "MOSTLY SUNNY" if daytime else "PARTLY CLOUDY"
    if cloud_pct < 80:
        return "PARTLY CLOUDY"
    return "CLOUDY"


def _parse_time(value: object) -> datetime:
    if not isinstance(value, str):
        raise ValueError(f"not a timestamp: {value!r}")
    t = datetime.fromisoformat(value)
    if t.tzinfo is None:
        raise ValueError(f"timestamp without offset: {value!r}")
    return t


@dataclass(frozen=True)
class _Candidate[T]:
    """One source's offer for a field. ``get`` runs only if earlier candidates have no value."""

    source: str
    fresh: bool
    as_of: datetime
    """When the value describes; becomes ``as_of`` on the payload."""
    get: Callable[[], T | None]


@dataclass(frozen=True)
class _Picked[T]:
    source: str
    fresh: bool
    as_of: datetime
    value: T


@dataclass(frozen=True)
class _HalfCandidate:
    surf: SurfRange | None = None
    wind: WindReading | None = None
    call: Call | None = None


@dataclass(frozen=True)
class _Tide:
    data: TideData
    points: tuple[TidePoint, ...]
    """Hourly heights, empty when the tide was carried forward."""
    extremes: tuple[TideExtreme, ...]


# ---------- Build ----------


def build_data(
    bundle: SourceBundle,
    now: datetime,
    previous: SurfData | None,
    *,
    model: ModelVariant = FORECAST_MODEL,
    disabled: Collection[str] = (),
) -> SurfData:
    """Combine one run's source results into the published document.

    Args:
        bundle: Everything this run fetched.
        now: The run's clock; must be timezone-aware.
        previous: The last published ``data``, for carrying forward sections whose every
            source failed this run. ``None`` on the first run; ignored where malformed.
        model: The wave model that drives forecast fields.
        disabled: Source names switched off by configuration.

    Raises:
        NoSurfDataError: When there is nothing at all to publish.
        ValueError: When ``now`` is naive.
    """
    if now.tzinfo is None:
        raise ValueError("now must be timezone-aware")
    return _Reducer(bundle, now.astimezone(UTC), previous, model).build(disabled)


class _Reducer:
    """State for one ``build_data`` call: the inputs, warnings, and what was carried."""

    def __init__(
        self,
        bundle: SourceBundle,
        now: datetime,
        previous: SurfData | None,
        model: ModelVariant,
    ) -> None:
        self.bundle = bundle
        self.now = now
        self.today = now.astimezone(SOURCE_TZ).date()
        self.previous: Mapping[str, Any] = cast(Mapping[str, Any], previous or {})
        self.model = model
        self.warnings: list[str] = []
        self.carried: set[tuple[str, str]] = set()
        """Carried sections as ``(section, spot id)``; the spot id is ``""`` for tide."""
        self.tide: _Tide | None = None

    def build(self, disabled: Collection[str]) -> SurfData:
        self.tide = self._guard("tide", self._live_tide, None) or self._carried_tide()
        spots = [self._spot(spot) for spot in SPOTS]
        if self.tide is None and not any(s["now"] or s["days"] for s in spots):
            raise NoSurfDataError("no spot has conditions or an outlook, and there is no tide")

        data: SurfData = {
            "model": self.model,
            "spots": spots,
            "conditions": self._conditions(),
            "sources": self._statuses(disabled),
        }
        warnings = self._all_warnings()
        if warnings:
            data["warnings"] = warnings
        return data

    # ----- plumbing -----

    def _warn(self, message: str) -> None:
        self.warnings.append(message)

    def _guard[T](self, section: str, build: Callable[[], T], fallback: T) -> T:
        """Run one section's builder; malformed data costs only that section."""
        try:
            return build()
        except Exception:
            log.exception("surf: building %s failed; treating it as having no live data", section)
            self._warn(f"{section}: could not be built from this run's data")
            return fallback

    def _fresh(self, t: datetime | None) -> bool:
        return t is not None and self.now - t <= OBSERVATION_FRESH_FOR

    def _report_candidate[T](
        self, name: str, report: SurfReport | None, get: Callable[[SurfReport], T | None]
    ) -> _Candidate[T]:
        """A forecaster's report: fresh by fetch time, described as of its own report time."""
        if report is None:
            return _Candidate(name, False, self.now, lambda: None)
        as_of = (report.now.as_of if report.now else None) or report.meta.fetched_at
        return _Candidate(name, self._fresh(report.meta.fetched_at), as_of, lambda: get(report))

    def _pick[T](self, candidates: Iterable[_Candidate[T]]) -> _Picked[T] | None:
        """The first fresh candidate with a value; else the first with any value."""
        stale: _Picked[T] | None = None
        for c in candidates:
            try:
                value = c.get()
            except Exception:
                log.exception("surf: %s skipped for a field", c.source)
                self._warn(f"{c.source}: skipped for a field after a data error")
                continue
            if value is None:
                continue
            picked = _Picked(c.source, c.fresh, c.as_of, value)
            if c.fresh:
                return picked
            stale = stale or picked
        return stale

    def _tide_height(self, t: datetime) -> float | None:
        if self.tide is None:
            return None
        return _tide_height(self.tide.points, self.tide.extremes, t)

    def _shared_reports[T](
        self, kind: Literal["surfline", "nycsurfco"], get: Callable[[SurfReport], T | None]
    ) -> list[_Candidate[T]]:
        """Every spot's report of one kind, default spot first, for shared conditions."""
        return [
            self._report_candidate(f"{kind}-{spot.id}", getattr(src, kind), get)
            for spot in SPOTS
            if (src := self.bundle.spots.get(spot.id)) is not None
        ]

    def _shared_open_meteo_hour(self) -> tuple[OpenMeteoHour | None, datetime]:
        for spot in SPOTS:
            src = self.bundle.spots.get(spot.id)
            if src and src.open_meteo:
                return _hour_at(src.open_meteo.hours, self.now), src.open_meteo.meta.fetched_at
        return None, self.now

    def _previous_spot(self, spot_id: str) -> Mapping[str, Any] | None:
        try:
            return next(s for s in self.previous.get("spots", ()) if s.get("id") == spot_id)
        except (StopIteration, AttributeError, TypeError):
            return None

    # ----- spots -----

    def _spot(self, spot: Spot) -> SpotData:
        src = self.bundle.spots.get(spot.id) or SpotSources()
        now = self._guard(f"{spot.id} now", lambda: self._spot_now(spot, src), None)
        if now is None:
            now = self._carried_now(spot)
        days = self._guard(f"{spot.id} days", lambda: self._days(spot, src), [])
        if not days:
            days = self._carried_days(spot)
        hours = self._guard(f"{spot.id} best window", lambda: self._window_hours(spot, src), [])
        window = self._window(hours) if hours else self._carried_window(spot)
        return {
            "id": spot.id,
            "name": spot.name,
            "short": spot.short,
            "lat": spot.location.lat,
            "lon": spot.location.lon,
            "shore_normal_deg": round_int(spot.shore_normal_deg),
            "now": now,
            "dawn": self._dawn(spot, src),
            "best_window": window,
            "days": days,
        }

    def _spot_now(self, spot: Spot, src: SpotSources) -> SpotNowData | None:
        om = src.open_meteo
        om_hour = _hour_at(om.hours, self.now) if om else None
        om_fetched = om.meta.fetched_at if om else None
        swells = self._swells(spot, src, om_hour, om_fetched)
        wind = self._wind(spot, src, om_hour, om_fetched)
        surf = self._surf_now(spot, src, swells)
        if swells is None and surf is None and wind is None:
            return None
        call = self._call_now(spot, src, swells, surf, wind)
        as_of = next(p.as_of for p in (swells, surf, wind) if p is not None)
        surf_data = _range_data(surf.value) if surf else None
        return {
            "as_of": _iso(as_of),
            "surf": surf_data,
            "descriptor": descriptor(surf_data["max_ft"]) if surf_data else None,
            "call": _call_label(call.value) if call else None,
            "swells": [_swell_data(s) for s in swells.value] if swells else [],
            "wind": _wind_data(wind.value, spot.shore_normal_deg) if wind else None,
            "stale": False,
        }

    def _swells(
        self,
        spot: Spot,
        src: SpotSources,
        om_hour: OpenMeteoHour | None,
        om_fetched: datetime | None,
    ) -> _Picked[list[SwellComponent]] | None:
        buoy = self.bundle.buoy
        buoy_time = buoy.swell.time if buoy and buoy.swell else None

        def from_buoy() -> list[SwellComponent] | None:
            if buoy is None or buoy.swell is None:
                return None
            part = buoy.swell
            primary = SwellComponent(part.height_ft, part.period_s, part.from_deg, "PRIMARY")
            if not _sane_swell(primary):
                return None
            out = [primary]
            secondary = self._secondary_swell(spot, src, om_hour, om_fetched)
            if secondary is not None:
                out.append(secondary)
            if buoy.wind_wave is not None:
                ww = buoy.wind_wave
                wind_wave = SwellComponent(ww.height_ft, ww.period_s, ww.from_deg, "WIND WAVE")
                if _sane_swell(wind_wave):
                    out.append(wind_wave)
            return out

        def from_report(r: SurfReport) -> list[SwellComponent] | None:
            return (_assign_roles(r.now.swells) if r.now else None) or None

        def from_open_meteo() -> list[SwellComponent] | None:
            return (_assign_roles(_open_meteo_swells(om_hour)) if om_hour else None) or None

        return self._pick(
            [
                _Candidate("ndbc", self._fresh(buoy_time), buoy_time or self.now, from_buoy),
                self._report_candidate(f"surfline-{spot.id}", src.surfline, from_report),
                self._report_candidate(f"nycsurfco-{spot.id}", src.nycsurfco, from_report),
                _Candidate(
                    "open-meteo", self._fresh(om_fetched), om_fetched or self.now, from_open_meteo
                ),
            ]
        )

    def _secondary_swell(
        self,
        spot: Spot,
        src: SpotSources,
        om_hour: OpenMeteoHour | None,
        om_fetched: datetime | None,
    ) -> SwellComponent | None:
        def from_report(r: SurfReport) -> SwellComponent | None:
            swells = _assign_roles(r.now.swells) if r.now else []
            return next((s for s in swells if s.role == "SECONDARY"), None)

        def from_open_meteo() -> SwellComponent | None:
            swells = _assign_roles(_open_meteo_swells(om_hour)) if om_hour else []
            return next((s for s in swells if s.role == "SECONDARY"), None)

        picked = self._pick(
            [
                self._report_candidate(f"surfline-{spot.id}", src.surfline, from_report),
                self._report_candidate(f"nycsurfco-{spot.id}", src.nycsurfco, from_report),
                _Candidate(
                    "open-meteo", self._fresh(om_fetched), om_fetched or self.now, from_open_meteo
                ),
            ]
        )
        return picked.value if picked else None

    def _surf_now(
        self, spot: Spot, src: SpotSources, swells: _Picked[list[SwellComponent]] | None
    ) -> _Picked[SurfRange] | None:
        def from_report(r: SurfReport) -> SurfRange | None:
            return _sane_range(r.now.surf) if r.now else None

        candidates = [
            self._report_candidate(f"surfline-{spot.id}", src.surfline, from_report),
            self._report_candidate(f"nycsurfco-{spot.id}", src.nycsurfco, from_report),
        ]
        if swells is not None:
            # The heuristic is defined on the primary swell plus a half-weighted wind wave.
            parts = [s for s in swells.value if s.role != "SECONDARY"]
            lo, hi = surf_face_height(parts, spot.shore_normal_deg)
            candidates.append(
                _Candidate(swells.source, swells.fresh, swells.as_of, lambda: SurfRange(lo, hi))
            )
        return self._pick(candidates)

    def _wind(
        self,
        spot: Spot,
        src: SpotSources,
        om_hour: OpenMeteoHour | None,
        om_fetched: datetime | None,
    ) -> _Picked[WindReading] | None:
        obs = self.bundle.nws_obs

        def from_kjfk() -> WindReading | None:
            if obs is None:
                return None
            mph = _within(obs.wind_mph, "wind_mph")
            if mph is None:
                return None
            from_deg = _within(obs.wind_from_deg, "deg")
            if from_deg is None:
                # A calm report carries no direction, so borrow the nearest other one. A
                # real wind without a direction is unusable; let the next source fill in.
                if mph >= 1:
                    return None
                from_deg = _calm_direction(src, om_hour)
                if from_deg is None:
                    return None
            gust = _within(obs.gust_mph, "gust_mph")
            om_gust = _within(om_hour.gust_mph, "gust_mph") if om_hour else None
            # KJFK omits gusts it doesn't consider notable; the model's gust fills in when it
            # is at least the sustained speed, so it never reads below the wind itself.
            if gust is None and om_gust is not None and round_int(om_gust) >= round_int(mph):
                gust = om_gust
            return WindReading(mph, from_deg, gust)

        def from_report(r: SurfReport) -> WindReading | None:
            return _sane_wind(r.now.wind) if r.now else None

        def from_open_meteo() -> WindReading | None:
            return _open_meteo_wind(om_hour) if om_hour else None

        obs_time = obs.time if obs else None
        return self._pick(
            [
                _Candidate("nws-obs", self._fresh(obs_time), obs_time or self.now, from_kjfk),
                self._report_candidate(f"surfline-{spot.id}", src.surfline, from_report),
                _Candidate(
                    "open-meteo", self._fresh(om_fetched), om_fetched or self.now, from_open_meteo
                ),
            ]
        )

    def _call_now(
        self,
        spot: Spot,
        src: SpotSources,
        swells: _Picked[list[SwellComponent]] | None,
        surf: _Picked[SurfRange] | None,
        wind: _Picked[WindReading] | None,
    ) -> _Picked[Call] | None:
        def from_report(r: SurfReport) -> Call | None:
            return _valid_call(r.now.call) if r.now else None

        candidates = [
            self._report_candidate(f"nycsurfco-{spot.id}", src.nycsurfco, from_report),
            self._report_candidate(f"surfline-{spot.id}", src.surfline, from_report),
        ]
        if surf is not None:
            primary = (
                next((s for s in swells.value if s.role == "PRIMARY"), None) if swells else None
            )
            w = wind.value if wind else None

            def computed() -> Call:
                return computed_call_score(
                    (surf.value.min_ft, surf.value.max_ft),
                    shore_normal_deg=spot.shore_normal_deg,
                    plus=surf.value.plus,
                    period_s=primary.period_s if primary else None,
                    swell_from_deg=primary.from_deg if primary else None,
                    wind_mph=w.mph if w else None,
                    wind_from_deg=w.from_deg if w else None,
                    tide_ft=self._tide_height(self.now),
                ).call

            candidates.append(_Candidate(surf.source, surf.fresh, surf.as_of, computed))
        return self._pick(candidates)

    def _carried_now(self, spot: Spot) -> SpotNowData | None:
        prev = self._previous_spot(spot.id)
        try:
            prev_now = prev.get("now") if prev else None
            if not prev_now:
                return None
            age = self.now - _parse_time(prev_now["as_of"])
        except (KeyError, TypeError, ValueError, AttributeError):
            self._warn(f"{spot.id} now: previous payload unreadable; not carried")
            return None
        if age > NOW_CARRY_MAX_AGE:
            return None
        self.carried.add(("now", spot.id))
        self._warn(f"{spot.id} now: no live source; carried forward")
        return cast(SpotNowData, {**prev_now, "stale": True})

    # ----- outlook -----

    def _days(self, spot: Spot, src: SpotSources) -> list[DayData]:
        sl_days = _days_by_date(_forecast(src.surfline, self.model).days)
        nsc_days = _days_by_date(_forecast(src.nycsurfco, self.model).days)
        om = src.open_meteo
        model_hours = _group_half_days(om.models.get(self.model, ()) if om else ())
        blend_hours = _group_half_days(om.hours if om else ())

        days: list[DayData] = []
        for offset in range(FORECAST_DAYS):
            day = self.today + timedelta(days=offset)
            halves: dict[str, HalfDayData | None] = {}
            for period in ("AM", "PM"):
                key = (day, period)
                halves[period] = self._half_day(
                    spot,
                    surfline=_report_half(sl_days.get(day), period),
                    nycsurfco=_report_half(nsc_days.get(day), period),
                    model=self._computed_half(spot, model_hours.get(key, [])),
                    blend=self._computed_half(spot, blend_hours.get(key, [])),
                )
            days.append({"date": day.isoformat(), "am": halves["AM"], "pm": halves["PM"]})
        while days and days[-1]["am"] is None and days[-1]["pm"] is None:
            days.pop()
        return days

    def _half_day(
        self,
        spot: Spot,
        *,
        surfline: _HalfCandidate,
        nycsurfco: _HalfCandidate,
        model: _HalfCandidate,
        blend: _HalfCandidate,
    ) -> HalfDayData | None:
        size_order = (surfline, nycsurfco, model, blend)
        call_order = (nycsurfco, surfline, model, blend)
        surf_from = next((c for c in size_order if c.surf), None)
        # Keep surf and wind from one source when it has both, so the cell is consistent.
        wind = (surf_from.wind if surf_from else None) or next(
            (c.wind for c in size_order if c.wind), None
        )
        call = next((c.call for c in call_order if c.call), None)
        if surf_from is None and wind is None and call is None:
            return None
        return {
            "surf": _range_data(surf_from.surf) if surf_from and surf_from.surf else None,
            "call": _call_label(call) if call else None,
            "wind": _wind_data(wind, spot.shore_normal_deg) if wind else None,
        }

    def _computed_half(self, spot: Spot, hours: Sequence[OpenMeteoHour]) -> _HalfCandidate:
        """A half-day from model hours, represented by its second-best hour.

        One lucky hour shouldn't make the half, so the runner-up stands for it.
        """
        scored = sorted(
            (s for h in hours if (s := self._score_hour(spot, h)) is not None),
            key=lambda s: s.score.total,
            reverse=True,
        )
        if not scored:
            return _HalfCandidate(wind=_mean_wind(hours))
        rep = scored[min(1, len(scored) - 1)]
        return _HalfCandidate(SurfRange(*rep.surf_ft), _mean_wind(hours), rep.score.call)

    def _score_hour(self, spot: Spot, h: OpenMeteoHour) -> ForecastHourScore | None:
        wave_ft = _within(h.wave_ft, "wave_ft")
        period = _within(h.wave_period_s, "period_s")
        from_deg = _within(h.wave_from_deg, "deg")
        if wave_ft is None or period is None or period <= 0 or from_deg is None:
            return None
        return score_forecast_hour(
            wave_ft,
            period,
            from_deg,
            shore_normal_deg=spot.shore_normal_deg,
            wind_mph=_within(h.wind_mph, "wind_mph"),
            wind_from_deg=_within(h.wind_from_deg, "deg"),
            tide_ft=self._tide_height(h.time),
        )

    def _carried_days(self, spot: Spot) -> list[DayData]:
        prev = self._previous_spot(spot.id)
        try:
            prev_days = list(prev.get("days") or ()) if prev else []
            if not prev_days:
                return []
            # Days run from the issue date, so the last date bounds the issue date from
            # below: the estimate is exact for a full outlook and early (so the carry
            # expires sooner) for a short one. Carrying preserves the last date, so the
            # bound holds across repeated carries.
            last = date.fromisoformat(prev_days[-1]["date"])
            issued = last - timedelta(days=FORECAST_DAYS - 1)
            kept = [d for d in prev_days if date.fromisoformat(d["date"]) >= self.today]
        except (KeyError, TypeError, ValueError, AttributeError):
            self._warn(f"{spot.id} days: previous payload unreadable; not carried")
            return []
        if (self.today - issued).days > FORECAST_CARRY_MAX_AGE_DAYS or not kept:
            return []
        self.carried.add(("days", spot.id))
        self._warn(f"{spot.id} days: no live source; carried forward")
        return cast(list[DayData], kept)

    # ----- best window -----

    def _window_hours(self, spot: Spot, src: SpotSources) -> list[ScoredHour]:
        """Scored hours from the highest-precedence source that has any."""

        def from_report(report: SurfReport | None) -> list[ScoredHour]:
            hours = []
            for h in _forecast(report, self.model).hourly:
                call = _valid_call(h.call)
                if call is None or h.time.tzinfo is None:
                    continue
                w = _sane_wind(h.wind)
                relation = wind_relation(w.from_deg, spot.shore_normal_deg) if w else None
                hours.append(ScoredHour(h.time, CALL_SCORES[call], relation))
            return hours

        def from_open_meteo(hours: Sequence[OpenMeteoHour]) -> list[ScoredHour]:
            out = []
            for h in hours:
                s = self._score_hour(spot, h)
                if s is None:
                    continue
                from_deg = _within(h.wind_from_deg, "deg")
                relation = (
                    wind_relation(from_deg, spot.shore_normal_deg) if from_deg is not None else None
                )
                out.append(ScoredHour(h.time, s.score.total, relation))
            return out

        om = src.open_meteo
        order: list[Callable[[], list[ScoredHour]]] = [
            lambda: from_report(src.nycsurfco),
            lambda: from_report(src.surfline),
            lambda: from_open_meteo(om.models.get(self.model, ()) if om else ()),
            lambda: from_open_meteo(om.hours if om else ()),
        ]
        return next((hours for get in order if (hours := get())), [])

    def _window(self, hours: list[ScoredHour]) -> WindowData | None:
        daylight = [
            Daylight(sun.first_light, sun.last_light)
            for sun in (self.bundle.sun_today, self.bundle.sun_tomorrow)
            if sun.first_light and sun.last_light
        ]
        tide_points = self.tide.points if self.tide else ()
        w: BestWindow | None = best_window(self.now, hours, daylight, tide_points)
        if w is None:
            return None
        call = score_to_call(w.score)
        if call is Call.DONT_BOTHER:
            # On a flat day every hour ties, so the "best" block would be all of daylight.
            return None
        return {
            "start": _iso(w.start),
            "end": _iso(w.end),
            "call": _call_label(call),
            "note": w.note,
        }

    def _carried_window(self, spot: Spot) -> WindowData | None:
        prev = self._previous_spot(spot.id)
        try:
            window = prev.get("best_window") if prev else None
            if not window or _parse_time(window["end"]) <= self.now:
                return None
        except (KeyError, TypeError, ValueError, AttributeError):
            return None
        self.carried.add(("window", spot.id))
        self._warn(f"{spot.id} best window: no live source; carried forward")
        return cast(WindowData, dict(window))

    # ----- dawn -----

    def _next_first_light(self) -> datetime | None:
        """The first first-light strictly after now, today's or tomorrow's."""
        ahead = [
            sun.first_light
            for sun in (self.bundle.sun_today, self.bundle.sun_tomorrow)
            if sun.first_light is not None and sun.first_light > self.now
        ]
        return min(ahead, default=None)

    def _dawn(self, spot: Spot, src: SpotSources) -> DawnData | None:
        """The forecast at the next first light, live where possible, else carried.

        A dawn with only a tide (every forecast source failed and nothing to carry) is
        still published, since tide predictions are a forecast too.
        """
        t = self._next_first_light()
        if t is None:
            return None
        live = self._guard(f"{spot.id} dawn", lambda: self._live_dawn(spot, src, t), None)
        if live is not None and any(live[k] is not None for k in ("surf", "call", "swell", "wind")):
            return live
        carried = self._carried_dawn(spot)
        if carried is not None:
            return carried
        return live if live is not None and live["tide"] is not None else None

    def _live_dawn(self, spot: Spot, src: SpotSources, t: datetime) -> DawnData:
        """Every dawn field from this run's sources; each is ``None`` where nothing covers it."""
        sl = _hour_at(_forecast(src.surfline, self.model).hourly, t)
        nsc = _hour_at(_forecast(src.nycsurfco, self.model).hourly, t)
        om = src.open_meteo
        # The requested model's hour first, then the best-match blend, as in the outlook.
        om_hours = [
            h
            for hours in ((om.models.get(self.model, ()), om.hours) if om else ())
            if (h := _hour_at(hours, t)) is not None
        ]
        om_scored = [s for h in om_hours if (s := self._score_hour(spot, h)) is not None]

        surf = _first(
            [
                _sane_range(sl.surf) if sl else None,
                _sane_range(nsc.surf) if nsc else None,
                *(SurfRange(*s.surf_ft) for s in om_scored),
            ]
        )
        call = _first(
            [
                _valid_call(nsc.call) if nsc else None,
                _valid_call(sl.call) if sl else None,
                *(s.score.call for s in om_scored),
            ]
        )
        swell = _first(
            [
                _primary_swell(sl.swells) if sl else None,
                _primary_swell(nsc.swells) if nsc else None,
                *(_primary_swell(_open_meteo_swells(h)) for h in om_hours),
            ]
        )
        wind = _first(
            [
                self._nws_hourly_wind(t),
                _sane_wind(sl.wind) if sl else None,
                *(_open_meteo_wind(h) for h in om_hours),
            ]
        )
        surf_data = _range_data(surf) if surf else None
        return {
            "time": _iso(t),
            "surf": surf_data,
            "descriptor": descriptor(surf_data["max_ft"]) if surf_data else None,
            "call": _call_label(call) if call else None,
            "swell": _swell_data(swell) if swell else None,
            "wind": _wind_data(wind, spot.shore_normal_deg) if wind else None,
            "tide": self._tide_point(t),
            "stale": False,
        }

    def _nws_hourly_wind(self, t: datetime) -> WindReading | None:
        hourly = self.bundle.nws_hourly
        period = next((p for p in hourly.periods if p.start <= t < p.end), None) if hourly else None
        if period is None or period.wind_mph is None or period.wind_from_deg is None:
            return None
        return _sane_wind(WindReading(period.wind_mph, period.wind_from_deg))

    def _tide_point(self, t: datetime) -> DawnTideData | None:
        """Height and trend at ``t`` from the published tide's points, else its extremes."""
        height = self._tide_height(t)
        if self.tide is None or height is None:
            return None
        return {
            "height_ft": round_to(height, 1),
            "trend": _tide_trend_at(self.tide.points, self.tide.extremes, t),
        }

    def _carried_dawn(self, spot: Spot) -> DawnData | None:
        prev = self._previous_spot(spot.id)
        try:
            dawn = prev.get("dawn") if prev else None
            if not dawn or _parse_time(dawn["time"]) <= self.now:
                return None
        except (KeyError, TypeError, ValueError, AttributeError):
            self._warn(f"{spot.id} dawn: previous payload unreadable; not carried")
            return None
        self.carried.add(("dawn", spot.id))
        self._warn(f"{spot.id} dawn: no live source; carried forward")
        return cast(DawnData, {**dawn, "stale": True})

    # ----- tide -----

    def _live_tide(self) -> _Tide | None:
        coops = self.bundle.tides
        if coops is not None:
            points = _sane_points(coops.hourly)
            if tide_at(points, self.now) is not None:
                return self._tide_from(
                    points,
                    _sane_points(coops.extremes),
                    coops.station,
                    TIDE_STATION_NAMES.get(coops.station),
                )
        for spot in SPOTS:
            src = self.bundle.spots.get(spot.id)
            report = src.surfline if src else None
            if report is None:
                continue
            points = _sane_points(report.tide_points)
            if tide_at(points, self.now) is not None:
                return self._tide_from(
                    points, _sane_points(report.tide_extremes), "surfline", "Surfline"
                )
        return None

    def _tide_from(
        self,
        points: list[TidePoint],
        extremes: list[TideExtreme],
        station: str,
        station_name: str | None,
        *,
        stale: bool = False,
    ) -> _Tide | None:
        height = _tide_height(points, extremes, self.now)
        if height is None:
            return None
        upcoming = [e for e in extremes if e.time > self.now]
        nxt = upcoming[0] if upcoming else None
        trend = _tide_trend_at(points, extremes, self.now)
        shown_days = {self.today, self.today + timedelta(days=1)}
        data: TideData = {
            "station": station,
            "station_name": station_name,
            "height_ft": round_to(height, 1),
            "trend": trend,
            "next": _extreme_data(nxt) if nxt else None,
            "extremes": [
                _extreme_data(e)
                for e in extremes
                if e.time.astimezone(SOURCE_TZ).date() in shown_days
            ],
            "curve": _tide_curve(points, self.today),
            "stale": stale,
        }
        return _Tide(data, tuple(points), tuple(extremes))

    def _carried_tide(self) -> _Tide | None:
        try:
            prev = (self.previous.get("conditions") or {}).get("tide")
            if not prev:
                return None
            extremes = _sane_points(
                TideExtreme(_parse_time(e["time"]), float(e["height_ft"]), e["type"])
                for e in prev["extremes"]
            )
            # Payloads written before the curve existed have none; the extremes suffice.
            points = _sane_points(
                TidePoint(_parse_time(p["time"]), float(p["height_ft"]))
                for p in prev.get("curve") or ()
            )
            station, station_name = str(prev["station"]), prev.get("station_name")
        except (KeyError, TypeError, ValueError, AttributeError):
            self._warn("tide: previous payload unreadable; not carried")
            return None
        tide = self._tide_from(points, extremes, station, station_name, stale=True)
        if tide is not None:
            self.carried.add(("tide", ""))
            self._warn("tide: no live source; carried forward")
        return tide

    # ----- shared conditions -----

    def _conditions(self) -> ConditionsData:
        water = self._guard("water", self._water, None)
        air = self._guard("air", self._air, None)
        suit = wetsuit(water) if water is not None else None
        return {
            "tide": self.tide.data if self.tide else None,
            "water_f": round_int(water) if water is not None else None,
            "wetsuit": cast(WetsuitData, {"suit": suit.suit, "extras": list(suit.extras)})
            if suit
            else None,
            "air_f": round_int(air[0]) if air else None,
            "feels_f": round_int(air[1]) if air else None,
            "sky": self._guard("sky", self._sky, None),
            "visibility_mi": self._guard("visibility", self._visibility, None),
            "buoy": self._guard("buoy", self._live_buoy, None) or self._carried_buoy(),
            "sun": self._sun(),
        }

    def _water(self) -> float | None:
        buoy = self.bundle.buoy
        reading = buoy.water_temp_f if buoy else None
        om_hour, om_fetched = self._shared_open_meteo_hour()

        def report_water(r: SurfReport) -> float | None:
            return _within(r.now.water_f, "water_f") if r.now else None

        picked = self._pick(
            [
                _Candidate(
                    "ndbc",
                    self._fresh(reading.time if reading else None),
                    reading.time if reading else self.now,
                    lambda: _within(reading.value, "water_f") if reading else None,
                ),
                *self._shared_reports("surfline", report_water),
                *self._shared_reports("nycsurfco", report_water),
                _Candidate(
                    "open-meteo",
                    self._fresh(om_fetched),
                    om_fetched,
                    lambda: _within(om_hour.sea_temp_f, "water_f") if om_hour else None,
                ),
            ]
        )
        return picked.value if picked else None

    def _air(self) -> tuple[float, float] | None:
        """Air and feels-like temperature, from the same source where it has both."""
        obs = self.bundle.nws_obs
        om_hour, om_fetched = self._shared_open_meteo_hour()
        om_feels = _within(om_hour.feels_f, "feels_f") if om_hour else None

        def from_kjfk() -> tuple[float, float] | None:
            air = _within(obs.air_f, "air_f") if obs else None
            if obs is None or air is None:
                return None
            return air, _within(obs.feels_f, "feels_f") or air

        def report_air(r: SurfReport) -> tuple[float, float] | None:
            air = _within(r.now.air_f, "air_f") if r.now else None
            return (air, om_feels if om_feels is not None else air) if air is not None else None

        def from_open_meteo() -> tuple[float, float] | None:
            air = _within(om_hour.air_f, "air_f") if om_hour else None
            return (air, om_feels if om_feels is not None else air) if air is not None else None

        obs_time = obs.time if obs else None
        picked = self._pick(
            [
                _Candidate("nws-obs", self._fresh(obs_time), obs_time or self.now, from_kjfk),
                *self._shared_reports("surfline", report_air),
                _Candidate("open-meteo", self._fresh(om_fetched), om_fetched, from_open_meteo),
            ]
        )
        return picked.value if picked else None

    def _sky(self) -> str | None:
        hourly, obs = self.bundle.nws_hourly, self.bundle.nws_obs
        period = (
            next((p for p in hourly.periods if p.start <= self.now < p.end), None)
            if hourly
            else None
        )
        om_hour, om_fetched = self._shared_open_meteo_hour()
        sun = self.bundle.sun_today

        def from_cloud() -> str | None:
            cloud = _within(om_hour.cloud_pct, "pct") if om_hour else None
            if cloud is None:
                return None
            daytime = bool(sun.sunrise and sun.sunset and sun.sunrise <= self.now < sun.sunset)
            return _sky_from_cloud(cloud, daytime)

        obs_time = obs.time if obs else None
        picked = self._pick(
            [
                _Candidate(
                    "nws-hourly",
                    self._fresh(hourly.meta.fetched_at if hourly else None),
                    period.start if period else self.now,
                    lambda: _sky_text(period.short_forecast) if period else None,
                ),
                _Candidate(
                    "nws-obs",
                    self._fresh(obs_time),
                    obs_time or self.now,
                    lambda: _sky_text(obs.text) if obs else None,
                ),
                _Candidate("open-meteo", self._fresh(om_fetched), om_fetched, from_cloud),
            ]
        )
        return picked.value if picked else None

    def _visibility(self) -> float | None:
        obs = self.bundle.nws_obs
        om_hour, om_fetched = self._shared_open_meteo_hour()
        obs_time = obs.time if obs else None
        picked = self._pick(
            [
                _Candidate(
                    "nws-obs",
                    self._fresh(obs_time),
                    obs_time or self.now,
                    lambda: _within(obs.visibility_mi, "visibility_mi") if obs else None,
                ),
                _Candidate(
                    "open-meteo",
                    self._fresh(om_fetched),
                    om_fetched,
                    lambda: _within(om_hour.visibility_mi, "visibility_mi") if om_hour else None,
                ),
            ]
        )
        return round_to(picked.value, 1) if picked else None

    def _live_buoy(self) -> BuoyData | None:
        buoy = self.bundle.buoy
        wave = buoy.wave_height_ft if buoy else None
        if buoy is None or wave is None or wave.time.tzinfo is None:
            return None
        height = _within(wave.value, "wave_ft")
        if height is None or not timedelta(0) <= self.now - wave.time <= BUOY_MAX_AGE:
            return None
        period, direction = buoy.dominant_period_s, buoy.mean_wave_from_deg
        period_s = _within(period.value, "period_s") if period else None
        from_deg = _within(direction.value, "deg") if direction else None
        model = self._model_wave_height(wave.time)
        return {
            "station": buoy.station,
            "as_of": _iso(wave.time),
            "height_ft": round_to(height, 1),
            # A period of 0 s is how some feeds say "no swell".
            "period_s": round_int(period_s) if period_s else None,
            "from_deg": payload_deg(from_deg) if from_deg is not None else None,
            "model_height_ft": round_to(model, 1) if model is not None else None,
        }

    def _model_wave_height(self, t: datetime) -> float | None:
        """Open-Meteo significant wave height for the hour containing ``t``.

        The requested wave model first, then the blend, from the first spot with a
        forecast; spots share the offshore grid cell the buoy is compared against.
        """
        for spot in SPOTS:
            src = self.bundle.spots.get(spot.id)
            om = src.open_meteo if src else None
            if om is None:
                continue
            for hours in (om.models.get(self.model, ()), om.hours):
                hour = _hour_at(hours, t)
                height = _within(hour.wave_ft, "wave_ft") if hour else None
                if height is not None:
                    return height
            return None
        return None

    def _carried_buoy(self) -> BuoyData | None:
        try:
            prev = (self.previous.get("conditions") or {}).get("buoy")
            if not prev:
                return None
            age = self.now - _parse_time(prev["as_of"])
            float(prev["height_ft"])
        except (KeyError, TypeError, ValueError, AttributeError):
            self._warn("buoy: previous payload unreadable; not carried")
            return None
        if not timedelta(0) <= age <= BUOY_MAX_AGE:
            return None
        self.carried.add(("buoy", ""))
        self._warn("buoy: no live reading; carried forward")
        return cast(BuoyData, dict(prev))

    def _sun(self) -> SunData:
        sun = self.bundle.sun_today

        def iso(t: datetime | None) -> str | None:
            return _iso(t) if t else None

        return {
            "first_light": iso(sun.first_light),
            "sunrise": iso(sun.sunrise),
            "sunset": iso(sun.sunset),
            "last_light": iso(sun.last_light),
        }

    # ----- sources and warnings -----

    def _source_metas(self) -> dict[str, SourceMeta]:
        """Every source name this run has data from, with its metadata."""
        b = self.bundle
        metas: dict[str, SourceMeta] = {}
        for name, result in (
            ("ndbc", b.buoy),
            ("nws-obs", b.nws_obs),
            ("nws-hourly", b.nws_hourly),
            ("coops", b.tides),
        ):
            if result is not None:
                metas[name] = result.meta
        for spot_id, src in b.spots.items():
            if src.open_meteo is not None:
                metas.setdefault("open-meteo", src.open_meteo.meta)
            if src.nycsurfco is not None:
                metas[f"nycsurfco-{spot_id}"] = src.nycsurfco.meta
            if src.surfline is not None:
                metas[f"surfline-{spot_id}"] = src.surfline.meta
        return metas

    def _feeders(self, section: str, spot_id: str) -> set[str]:
        """Source names whose data a section is built from."""
        if section == "tide":
            return {"coops"} | {f"surfline-{s.id}" for s in SPOTS}
        if section == "buoy":
            return {"ndbc"}
        forecast = {"open-meteo", f"nycsurfco-{spot_id}", f"surfline-{spot_id}"}
        if section == "now":
            return forecast | {"ndbc", "nws-obs"}
        if section == "dawn":
            return forecast | {"nws-hourly"}
        return forecast

    def _statuses(self, disabled: Collection[str]) -> dict[str, SourceStatus]:
        names = list(SHARED_SOURCES)
        for spot in SPOTS:
            if spot.nycsurfco is not None:
                names.append(f"nycsurfco-{spot.id}")
            if spot.surfline_spot_id is not None:
                names.append(f"surfline-{spot.id}")
        names += sorted((set(self.bundle.failures) | set(disabled)) - set(names))

        live = set(self._source_metas()) - set(self.bundle.failures)
        carried = set().union(*(self._feeders(s, spot_id) for s, spot_id in self.carried))
        statuses: dict[str, SourceStatus] = {}
        for name in names:
            if name in disabled:
                statuses[name] = "disabled"
            elif name in live:
                statuses[name] = "live"
            elif name in carried:
                statuses[name] = "carried"
            else:
                statuses[name] = "failed"
        return statuses

    def _all_warnings(self) -> list[str]:
        source_warnings = [
            f"{name}: {w}" for name, meta in self._source_metas().items() for w in meta.warnings
        ]
        unique = list(dict.fromkeys([*self.warnings, *source_warnings]))
        if len(unique) > MAX_WARNINGS:
            dropped = len(unique) - (MAX_WARNINGS - 1)
            unique = [*unique[: MAX_WARNINGS - 1], f"... and {dropped} more"]
        return unique


# ---------- Outlook helpers ----------


def _days_by_date(days: Iterable[DayOutlook]) -> dict[date, DayOutlook]:
    return {d.date: d for d in days}


def _report_half(day: DayOutlook | None, period: str) -> _HalfCandidate:
    half: HalfDayOutlook | None = (day.am if period == "AM" else day.pm) if day else None
    if half is None:
        return _HalfCandidate()
    return _HalfCandidate(_sane_range(half.surf), _sane_wind(half.wind), _valid_call(half.call))


def _group_half_days(
    hours: Iterable[OpenMeteoHour],
) -> dict[tuple[date, str], list[OpenMeteoHour]]:
    """Hours keyed by (local date, ``"AM"``/``"PM"``); hours outside both halves are dropped."""
    groups: dict[tuple[date, str], list[OpenMeteoHour]] = {}
    for h in hours:
        local = h.time.astimezone(SOURCE_TZ)
        for period, (start, end) in HALF_DAY_HOURS.items():
            if start <= local.hour < end:
                groups.setdefault((local.date(), period), []).append(h)
    return groups


def _open_meteo_swells(h: OpenMeteoHour) -> list[SwellComponent]:
    """The hour's swell partitions, labelled; a negligible secondary swell is left out."""
    rows: tuple[tuple[float | None, float | None, float | None, SwellRole], ...] = (
        (h.swell_ft, h.swell_period_s, h.swell_from_deg, "PRIMARY"),
        (h.secondary_swell_ft, h.secondary_swell_period_s, h.secondary_swell_from_deg, "SECONDARY"),
        (h.wind_wave_ft, h.wind_wave_period_s, h.wind_wave_from_deg, "WIND WAVE"),
    )
    return [
        SwellComponent(height, period, from_deg, role)
        for height, period, from_deg, role in rows
        if height is not None
        and period is not None
        and from_deg is not None
        and not (role == "SECONDARY" and height < SECONDARY_SWELL_MIN_FT)
    ]


def _first[T](values: Iterable[T | None]) -> T | None:
    """The first value that is not ``None``."""
    return next((v for v in values if v is not None), None)


def _primary_swell(swells: Iterable[SwellComponent]) -> SwellComponent | None:
    """The PRIMARY component once roles are assigned; ``None`` for a lone wind wave."""
    return next((s for s in _assign_roles(swells) if s.role == "PRIMARY"), None)


def _open_meteo_wind(h: OpenMeteoHour) -> WindReading | None:
    if h.wind_mph is None or h.wind_from_deg is None:
        return None
    return _sane_wind(WindReading(h.wind_mph, h.wind_from_deg, h.gust_mph))


def _tide_height(
    points: Sequence[TidePoint], extremes: Iterable[TideExtreme], t: datetime
) -> float | None:
    """Height at ``t`` from hourly points where they cover it, else from the extremes."""
    height = tide_at(points, t) if points else None
    return height if height is not None else tide_between_extremes(extremes, t)


def _tide_curve(points: Sequence[TidePoint], today: date) -> list[TideCurvePoint]:
    """Hourly heights over ``TIDE_CURVE_DAYS`` local days from local midnight ``today``.

    Both ends are local midnights, so the span is 48 hours except across a DST change.
    Hours the points don't cover are left out.
    """
    start = datetime.combine(today, time(), SOURCE_TZ).astimezone(UTC)
    end = datetime.combine(today + timedelta(days=TIDE_CURVE_DAYS), time(), SOURCE_TZ)
    curve: list[TideCurvePoint] = []
    t = start
    while t <= end:
        height = tide_at(points, t) if points else None
        if height is not None:
            curve.append({"time": _iso(t), "height_ft": round_to(height, 2)})
        t += timedelta(hours=1)
    return curve


def _tide_trend_at(
    points: Sequence[TidePoint], extremes: Iterable[TideExtreme], t: datetime
) -> Literal["rising", "falling"]:
    """Trend from hourly heights where they decide it, else toward the next extreme."""
    trend = tide_trend(points, t) if points else None
    if trend is not None:
        return trend
    nxt = min((e for e in extremes if e.time > t), key=lambda e: e.time, default=None)
    return "falling" if nxt and nxt.type == "LO" else "rising"


def _calm_direction(src: SpotSources, om_hour: OpenMeteoHour | None) -> float | None:
    """A direction for a calm with none: the spot's Surfline wind, else the model hour's."""
    surfline = _sane_wind(src.surfline.now.wind) if src.surfline and src.surfline.now else None
    if surfline is not None:
        return surfline.from_deg
    return _within(om_hour.wind_from_deg, "deg") if om_hour else None
