"""nycsurfco.com's own labels, daylight test, and "THE WEEK AHEAD", rebuilt from its timeline.

The site computes its Week Ahead in the browser from ``forecasts.getTimeline``. This module
reproduces that computation (day grouping, daylight filter, per-day and AM/PM verdicts,
and the AM/PM row text) so the widget shows the same calls the site does, without a
browser. The rules, cut-offs, and rounding here are the site's, including its quirks: its
sunrise routine is a low-precision almanac, not the NOAA algorithm, and it rounds halves
up. Matching it matters more than being more accurate than it.

Timeline rows are the sanitized ``dict``s ``nycsurfco`` produces: every number has passed
its plausibility limit, so a value here is either a usable number, ``None``, or (for a
field the server sent with the wrong type) something the accessors below ignore.
"""

from __future__ import annotations

import math
import re
from collections import Counter
from collections.abc import Iterable, Mapping, Sequence
from dataclasses import dataclass
from datetime import UTC, date, datetime, timedelta
from typing import Any, Literal

from lifeboard.widgets.surf.config import SOURCE_TZ
from lifeboard.widgets.surf.models import Call, SurfRange
from lifeboard.widgets.surf.sources._units import COMPASS_16, as_number, parse_instant

Row = Mapping[str, Any]
ModelKey = Literal["gfs", "euro"]

# ---------- Small helpers ----------


def js_round(x: float) -> int:
    """Round half up, like the site's ``Math.round`` (Python's ``round`` rounds half to even)."""
    return math.floor(x + 0.5)


def num(row: Row, key: str) -> float | None:
    """A numeric field, or ``None`` when it is missing or not a finite number."""
    return as_number(row.get(key))


def text(row: Row, key: str) -> str | None:
    value = row.get(key)
    return value if isinstance(value, str) else None


def row_time(row: Row) -> datetime:
    """The row's ``forecastTimestamp``; rows without a valid one are dropped before this runs."""
    parsed = parse_instant(row.get("forecastTimestamp"))
    assert parsed is not None
    return parsed


def local(when: datetime) -> datetime:
    return when.astimezone(SOURCE_TZ)


# ---------- Labels ----------

# Score (0-100) cut-offs from the site: Worth a Look, Go Surf, Firing, All-Time.
SCORE_WORTH_A_LOOK = 36
SCORE_GO_SURF = 56
SCORE_FIRING = 76
SCORE_ALL_TIME = 91


def rating_for_score(score: float) -> str:
    """The site's rating word for a 0-100 score, e.g. ``"Go Surf"``."""
    s = js_round(score)
    if s >= SCORE_ALL_TIME:
        return "All-Time"
    if s >= SCORE_FIRING:
        return "Firing"
    if s >= SCORE_GO_SURF:
        return "Go Surf"
    if s >= SCORE_WORTH_A_LOOK:
        return "Worth a Look"
    return "Don't Bother"


def upper_label_for_score(score: float | None) -> str:
    """The upper-case label the Week Ahead prints (``"N/A"`` without a score)."""
    return "N/A" if score is None else rating_for_score(score).upper()


_CALL_BY_KEY: dict[str, Call] = {
    "DON'T BOTHER": Call.DONT_BOTHER,
    "DONT BOTHER": Call.DONT_BOTHER,
    "WORTH A LOOK": Call.WORTH_A_LOOK,
    "GO SURF": Call.GO_SURF,
    "GO": Call.GO_SURF,
    "FIRING": Call.FIRING,
    "ALL-TIME": Call.ALL_TIME,
    "ALL TIME": Call.ALL_TIME,
}
_APOSTROPHES = re.compile("[‘’ʼ`]")
_DASHES = re.compile("[‐-―]")
_WHITESPACE = re.compile(r"\s+")


def to_call(label: str | None) -> Call | None:
    """Any of the site's rating spellings ("Don't Bother", "WORTH A LOOK", curly quotes, ...)
    as a ``Call``, or ``None`` for anything else (e.g. ``"N/A"``)."""
    if not label:
        return None
    key = _WHITESPACE.sub(" ", _DASHES.sub("-", _APOSTROPHES.sub("'", label.strip().upper())))
    return _CALL_BY_KEY.get(key)


# Breaking height (ft) upper bounds and the site's label for each bucket.
_HEIGHT_BUCKETS: tuple[tuple[float, str], ...] = (
    (0.5, "Flat"),
    (0.75, "<1 ft"),
    (1.15, "1 ft"),
    (1.5, "1 ft+"),
    (2.15, "1-2 ft"),
    (2.5, "1-2+ ft"),
    (3.05, "2-3 ft"),
    (3.5, "2-3+ ft"),
    (4.05, "3-4 ft"),
    (4.5, "3-4+ ft"),
    (5.05, "4-5 ft"),
    (5.5, "4-6 ft"),
    (7.05, "5-7 ft"),
    (9, "6-8 ft"),
    (12, "8-12 ft"),
    (15, "10-15 ft"),
)


def height_label(ft: float | None) -> str:
    """The site's surf height label for a breaking-wave height, e.g. 1.7 -> ``"1-2 ft"``."""
    if ft is None:
        return "Flat"
    for upper, label in _HEIGHT_BUCKETS:
        if ft < upper:
            return label
    return "15 ft+"


_NUMBER = r"(\d+(?:\.\d+)?)"
_LESS_THAN = re.compile(rf"^<\s*{_NUMBER}\s*(?:ft)?$")
_RANGE = re.compile(rf"^{_NUMBER}\s*-\s*{_NUMBER}\s*(\+)?\s*(?:ft)?\s*(\+)?$")
_SINGLE = re.compile(rf"^{_NUMBER}\s*(\+)?\s*(?:ft)?\s*(\+)?$")


def parse_height_label(label: str | None) -> SurfRange | None:
    """A site height label as a range: ``"Flat"`` -> 0-0, ``"<1 ft"`` -> 0-1,
    ``"1-2+ ft"`` -> 1-2+, ``"15 ft+"`` -> 15-15+. ``None`` if unrecognized."""
    if not label:
        return None
    s = label.strip().lower().replace("–", "-").replace("—", "-")
    if s == "flat":
        return SurfRange(0.0, 0.0)
    if m := _LESS_THAN.match(s):
        return SurfRange(0.0, float(m[1]))
    if m := _RANGE.match(s):
        return SurfRange(float(m[1]), float(m[2]), plus=bool(m[3] or m[4]))
    if m := _SINGLE.match(s):
        return SurfRange(float(m[1]), float(m[1]), plus=bool(m[2] or m[3]))
    return None


def compass_for(degrees: float) -> str:
    """16-point compass name for a bearing, rounding like the site."""
    return COMPASS_16[js_round(degrees / 22.5) % 16]


def degrees_for_compass(point: str) -> float | None:
    """Bearing of a 16-point compass name (``"WNW"`` -> 292.5), or ``None``."""
    try:
        return COMPASS_16.index(point.strip().upper()) * 22.5
    except ValueError:
        return None


# ---------- Daylight (the site's almanac routine; zenith 96° is civil twilight) ----------

_ZENITH_CIVIL = 96.0


def _sun_event(lat: float, lng: float, when: datetime, *, rising: bool) -> datetime:
    """Civil first (``rising``) or last light for the New York calendar day containing ``when``."""
    day = local(when).date()
    anchor = datetime(day.year, day.month, day.day, tzinfo=UTC)
    n = day.timetuple().tm_yday
    lng_hour = lng / 15
    t = n + ((6 if rising else 18) - lng_hour) / 24
    mean_anomaly = 0.9856 * t - 3.289
    true_long = (
        mean_anomaly
        + 1.916 * math.sin(math.radians(mean_anomaly))
        + 0.02 * math.sin(math.radians(2 * mean_anomaly))
        + 282.634
    ) % 360
    ra = math.degrees(math.atan(0.91764 * math.tan(math.radians(true_long)))) % 360
    ra = (ra + (math.floor(true_long / 90) * 90 - math.floor(ra / 90) * 90)) / 15
    sin_dec = 0.39782 * math.sin(math.radians(true_long))
    cos_dec = math.cos(math.asin(sin_dec))
    cos_h = (math.cos(math.radians(_ZENITH_CIVIL)) - sin_dec * math.sin(math.radians(lat))) / (
        cos_dec * math.cos(math.radians(lat))
    )
    if not -1 <= cos_h <= 1:
        # The sun never reaches the zenith today: the whole UTC day counts as light.
        return anchor if rising else anchor + timedelta(hours=23, minutes=59)
    h = (360 - math.degrees(math.acos(cos_h)) if rising else math.degrees(math.acos(cos_h))) / 15
    local_mean = (h + ra - 0.06571 * t - 6.622) % 24
    ut = local_mean - lng_hour
    day_shift = math.floor(ut / 24)
    ut -= day_shift * 24
    hours = math.floor(ut)
    return anchor + timedelta(days=day_shift, hours=hours, minutes=js_round((ut - hours) * 60))


def civil_light(lat: float, lng: float, when: datetime) -> tuple[datetime, datetime]:
    """(first light, last light) for the New York calendar day containing ``when``."""
    return _sun_event(lat, lng, when, rising=True), _sun_event(lat, lng, when, rising=False)


def is_dark(when: datetime, lat: float, lng: float) -> bool:
    """True before first light or after last light: the site's "dark hour" test."""
    first, last = civil_light(lat, lng, when)
    return when < first or when > last


# ---------- Per-model field access ----------

_GFS_PRESENCE = (
    "gfsQualityScore",
    "gfsQualityRating",
    "gfsBreakingWaveHeightFt",
    "gfsDominantSwellHeightFt",
    "gfsWaveHeightFt",
    "gfsWindSpeedMph",
    "gfsWindDirectionDeg",
    "gfsWindType",
)


def _has_gfs(p: Row) -> bool:
    return p.get("gfsAvailable") is True or any(p.get(k) is not None for k in _GFS_PRESENCE)


def _first(*values: Any) -> Any:
    """The first value that is not ``None`` (``??`` chaining)."""
    return next((v for v in values if v is not None), None)


def score_for(p: Row, model: ModelKey) -> float | None:
    if model == "euro":
        fallback = num(p, "euroQualityScore") if p.get("ecmwfAvailable") is True else None
        return _first(num(p, "ecmwfQualityScore"), fallback)
    return _first(num(p, "gfsQualityScore"), num(p, "quality_score")) if _has_gfs(p) else None


def rating_for(p: Row, model: ModelKey) -> str | None:
    if model == "euro":
        fallback = text(p, "euroQualityRating") if p.get("ecmwfAvailable") is True else None
        return _first(text(p, "ecmwfQualityRating"), fallback)
    return _first(text(p, "gfsQualityRating"), text(p, "quality_rating")) if _has_gfs(p) else None


def breaking_ft_for(p: Row, model: ModelKey) -> float | None:
    if model == "euro":
        return num(p, "ecmwfBreakingWaveHeightFt")
    return num(p, "gfsBreakingWaveHeightFt") if _has_gfs(p) else None


@dataclass(frozen=True)
class ModelWind:
    speed_mph: float | None
    gusts_mph: float | None
    direction_deg: float | None


def wind_for(p: Row, model: ModelKey) -> ModelWind:
    prefix = "ecmwf" if model == "euro" else "gfs"
    if model == "gfs" and not _has_gfs(p):
        return ModelWind(None, None, None)
    return ModelWind(
        num(p, f"{prefix}WindSpeedMph"),
        num(p, f"{prefix}WindGustsMph"),
        num(p, f"{prefix}WindDirectionDeg"),
    )


def has_model_data(p: Row, model: ModelKey) -> bool:
    if model == "euro":
        return p.get("ecmwfAvailable") is True or any(
            p.get(k) is not None
            for k in ("ecmwfWaveHeightFt", "ecmwfQualityScore", "euroQualityScore")
        )
    return p.get("gfsAvailable") is True or breaking_ft_for(p, "gfs") is not None


def choose_model(timeline: Row) -> ModelKey:
    """The model the site shows by default: the server's ``recommendedModel`` (else GFS),
    switched to Euro when GFS data is missing."""
    recommended = timeline.get("recommendedModel")
    rec = recommended.get("model") if isinstance(recommended, Mapping) else None
    wanted: ModelKey = "euro" if isinstance(rec, str) and rec.lower() == "euro" else "gfs"
    status = timeline.get("gfsStatus")
    if wanted != "gfs" or not status or status == "ok":
        return wanted
    coverage = timeline.get("gfsCoverageHours")
    points = timeline.get("gfsPointCount")
    some_gfs = (as_number(coverage) or 0) > 0 or (as_number(points) or 0) > 0
    partial = status in ("insufficient_coverage", "refresh_failed")
    return "gfs" if some_gfs and partial else "euro"


def _is_three_hourly(points: Sequence[Row], model: ModelKey) -> bool:
    """True when the model's points for the day are 3-hourly (median gap >= 2.5 h)."""
    times = sorted(row_time(p) for p in points if has_model_data(p, model))
    if len(times) < 2:
        return len(times) > 0
    gaps = sorted((b - a).total_seconds() / 3600 for a, b in zip(times, times[1:], strict=False))
    return gaps[len(gaps) // 2] >= 2.5


# ---------- Grouping ----------


@dataclass(frozen=True)
class DayGroup:
    date: date
    points: tuple[Row, ...]


def group_by_day(timeline: Iterable[Row], now: datetime, max_days: int = 10) -> list[DayGroup]:
    """Timeline rows grouped by New York date, sorted, at most ``max_days``.

    Today keeps every row from 5 AM on, past hours included; other days keep rows no
    older than an hour before ``now``.
    """
    today = local(now).date()
    cutoff = now - timedelta(hours=1)
    groups: dict[date, list[Row]] = {}
    for p in timeline:
        when = row_time(p)
        wall = local(when)
        is_today = wall.date() == today
        if (not is_today and when < cutoff) or (is_today and wall.hour < 5):
            continue
        groups.setdefault(wall.date(), []).append(p)
    return [DayGroup(d, tuple(groups[d])) for d in sorted(groups)[:max_days]]


# ---------- Verdicts ----------


@dataclass(frozen=True)
class Verdict:
    score: float | None
    label: str | None
    """Upper-case label as printed, e.g. ``"WORTH A LOOK"``."""


def _mean(xs: Sequence[float]) -> float:
    return sum(xs) / len(xs)


def _daily_verdict(
    avg: float, best: float, surfable: Sequence[float], surfable_hours: int, euro: bool
) -> Verdict:
    if euro:
        if any(s >= SCORE_GO_SURF for s in surfable):
            return Verdict(best, upper_label_for_score(best))
        if sum(1 for s in surfable if SCORE_WORTH_A_LOOK <= s < SCORE_GO_SURF) >= 2:
            return Verdict(50, "WORTH A LOOK")
    elif surfable_hours >= 5:
        if best >= SCORE_GO_SURF:
            return Verdict(best, upper_label_for_score(best))
        return Verdict(50, "WORTH A LOOK")
    elif surfable_hours >= 3:
        return Verdict(50, "WORTH A LOOK")
    return Verdict(avg, upper_label_for_score(avg))


def _half_verdict(scores: Sequence[float], euro: bool, fallback: Verdict) -> Verdict:
    if not scores:
        return fallback
    avg = js_round(_mean(scores))
    ranked = sorted(scores, reverse=True)
    if euro:
        if ranked[0] >= SCORE_GO_SURF:
            return Verdict(ranked[0], upper_label_for_score(ranked[0]))
        if ranked[0] >= SCORE_WORTH_A_LOOK:
            return Verdict(50, "WORTH A LOOK")
    elif len(ranked) >= 2 and ranked[1] >= SCORE_WORTH_A_LOOK:
        return Verdict(ranked[1], upper_label_for_score(ranked[1]))
    return Verdict(avg, upper_label_for_score(avg))


# ---------- AM/PM row text ----------


@dataclass(frozen=True)
class HalfRow:
    """What the site prints on one AM/PM row."""

    height_label: str | None
    """e.g. ``"1-2+ ft"``; ``None`` when no hour has a height (the site hides the row)."""
    height_ft: float | None
    wind_mph: int | None
    wind_compass: str | None

    @property
    def wind_label(self) -> str | None:
        """e.g. ``"16mph WNW"``; ``None`` when speed or direction is missing."""
        if self.wind_mph is None or self.wind_compass is None:
            return None
        return f"{self.wind_mph}mph {self.wind_compass}"


def _half_row(points: Sequence[Row], model: ModelKey) -> HalfRow | None:
    if not points:
        return None
    heights = [h for p in points if (h := breaking_ft_for(p, model)) is not None]
    height_ft = _mean(heights) if heights else None
    winds = [wind_for(p, model) for p in points]
    speeds = [w.speed_mph for w in winds if w.speed_mph is not None]
    dirs = [w.direction_deg for w in winds if w.direction_deg is not None]
    compass = None
    if dirs:
        sin = sum(math.sin(math.radians(d)) for d in dirs) / len(dirs)
        cos = sum(math.cos(math.radians(d)) for d in dirs) / len(dirs)
        compass = compass_for(js_round((math.degrees(math.atan2(sin, cos)) + 360) % 360))
    return HalfRow(
        height_label=height_label(height_ft) if height_ft is not None else None,
        height_ft=height_ft,
        wind_mph=js_round(_mean(speeds)) if speeds else None,
        wind_compass=compass,
    )


# ---------- Per-day builder ----------


@dataclass(frozen=True)
class HalfDay:
    verdict: Verdict
    row: HalfRow | None
    hours: int


@dataclass(frozen=True)
class WeekDay:
    date: date
    index: int
    """0 is the first day shown (today)."""
    verdict: Verdict
    am: HalfDay
    pm: HalfDay
    confidence_pct: int
    """The site's "NN% Confidence"."""
    surfable_hours: int
    """Daylight hours scoring at least Worth a Look."""


def build_week_ahead(
    timeline: Sequence[Row],
    *,
    now: datetime,
    lat: float,
    lng: float,
    model: ModelKey,
    max_days: int = 10,
) -> list[WeekDay]:
    """The site's Week Ahead for one model, from its sanitized timeline rows."""
    today = local(now).date()
    euro = model == "euro"

    def daylight(p: Row) -> bool:
        return not is_dark(row_time(p), lat, lng)

    def hour_of(p: Row) -> int:
        return local(row_time(p)).hour

    def scores_of(points: Iterable[Row]) -> list[float]:
        return [s for p in points if (s := score_for(p, model)) is not None]

    def half(points: Sequence[Row], fallback: Verdict) -> HalfDay:
        return HalfDay(
            _half_verdict(scores_of(points), euro, fallback), _half_row(points, model), len(points)
        )

    days: list[WeekDay] = []
    for index, group in enumerate(group_by_day(timeline, now, max_days)):
        with_model = [p for p in group.points if has_model_data(p, model)]
        euro_points = [p for p in with_model if p.get("ecmwfAvailable") is True]
        shown = euro_points if euro and euro_points else with_model
        three_hourly = bool(euro_points) if euro else _is_three_hourly(with_model, model)
        am_start = 5 if three_hourly else 6
        lit_points = [p for p in shown if daylight(p)]
        am_points = [p for p in lit_points if am_start <= hour_of(p) < 12]
        pm_points = [p for p in lit_points if 12 <= hour_of(p) < 20]

        every = scores_of(shown)
        lit = scores_of(lit_points)
        worth_share = sum(1 for s in lit if s >= SCORE_WORTH_A_LOOK) / len(lit) if lit else 0
        if len(lit) >= 2 and worth_share >= 0.5:
            avg: float = js_round(_mean(lit))
        else:
            avg = js_round(_mean(every)) if every else 0
        best = max(lit) if lit else max(every) if every else 0
        surfable = [s for s in lit if s >= SCORE_WORTH_A_LOOK]
        surfable_hours = len(surfable) * (3 if three_hourly else 1)
        verdict = _daily_verdict(avg, best, surfable, surfable_hours, euro)

        days.append(
            WeekDay(
                date=group.date,
                index=index,
                verdict=verdict,
                am=half(am_points, verdict),
                pm=half(pm_points, verdict),
                confidence_pct=_confidence_pct(group.date, index, today, shown),
                surfable_hours=surfable_hours,
            )
        )
    return days


_CONFIDENCE_PCT = {"High": 95, "Medium": 75, "Low": 50}


def _confidence_pct(day: date, index: int, today: date, shown: Sequence[Row]) -> int:
    if index >= 5:
        return 25
    if day in (today, today + timedelta(days=1)):
        band = "High"
    elif index == 2:
        band = "Medium"
    else:
        counts = Counter(b for p in shown if (b := p.get("confidenceBand")) in _CONFIDENCE_PCT)
        # The most common band; ties (including no bands at all) go to the higher one, as
        # the site's stable sort over High, Medium, Low does.
        band = max(_CONFIDENCE_PCT, key=lambda k: counts[k])
    return _CONFIDENCE_PCT[band]
