"""Pure surf derivations: angles, wind relation, face height, call score, best window, tide.

Nothing here does I/O or reads the clock; every function takes the instants it needs. Each
direction is degrees true that the wind or swell comes FROM, and every shore-relative value
takes the spot's shore normal (degrees true, pointing out to sea).

The face-height heuristic and the call score are uncalibrated models of what a surfer at
the Rockaways would see. They are the last fallback, used only when no forecaster's
number is available, and their tuning lives in the module-level tables so it can be
adjusted against real reports without touching the logic.
"""

from __future__ import annotations

import math
from collections.abc import Iterable, Sequence
from dataclasses import dataclass
from datetime import datetime, timedelta, tzinfo
from decimal import ROUND_HALF_UP, Decimal
from typing import Literal

from lifeboard.widgets.surf.config import SOURCE_TZ
from lifeboard.widgets.surf.models import Call, SwellComponent, TideExtreme, TidePoint

# ---------- Rounding ----------


def round_to(x: float, digits: int = 0) -> float:
    """Round half away from zero on the exact binary value of ``x``.

    Python's ``round`` rounds exact ties to even (``round(2.5) == 2``), which makes a
    displayed number depend on its parity. This rounds 2.5 to 3 and -2.5 to -3, while
    values that only look like ties (0.225 is stored as 0.22500000000000000555) still
    round by their true value. Never returns negative zero.
    """
    if not math.isfinite(x):
        return x
    quantum = Decimal(1).scaleb(-digits)
    return float(Decimal(x).quantize(quantum, rounding=ROUND_HALF_UP)) + 0.0


def round_int(x: float) -> int:
    """``round_to(x)`` as an ``int``."""
    return int(round_to(x))


def round_half(x: float) -> float:
    """Round to the nearest half unit, ties up (surf ranges are quoted in half feet)."""
    return math.floor(x * 2 + 0.5) / 2 + 0.0


# ---------- Angles and compass ----------

COMPASS_16: tuple[str, ...] = (
    "N", "NNE", "NE", "ENE", "E", "ESE", "SE", "SSE",
    "S", "SSW", "SW", "WSW", "W", "WNW", "NW", "NNW",
)  # fmt: skip


def norm_deg(deg: float) -> float:
    """Normalize a bearing to [0, 360)."""
    return deg % 360.0 + 0.0


def angle_diff(a: float, b: float) -> float:
    """Smallest angle between two bearings, 0 to 180."""
    d = abs(norm_deg(a) - norm_deg(b))
    return 360.0 - d if d > 180 else d


def payload_deg(deg: float) -> int:
    """Whole degrees in [0, 360) for the payload (359.6 becomes 0, not 360)."""
    return round_int(norm_deg(deg)) % 360


def compass16(deg: float) -> str:
    """16-point compass name for a bearing; each point owns a 22.5° sector centered on it."""
    return COMPASS_16[math.floor(norm_deg(deg) / 22.5 + 0.5) % 16]


def compass_to_deg(name: str) -> float | None:
    """Center bearing of a 16-point compass name (``"SE"`` is 135), or ``None`` if not one."""
    key = name.strip().upper()
    return COMPASS_16.index(key) * 22.5 if key in COMPASS_16 else None


# ---------- Wind relation ----------

WindRelation = Literal["offshore", "cross-offshore", "cross-shore", "cross-onshore", "onshore"]

# Wind within this many degrees of the shore normal blows straight in; within this many of
# the landward normal it blows straight out. Both edges are inclusive. The call score uses
# the same two edges, so "onshore" and "offshore" mean the same thing on screen and in the
# score.
ONSHORE_MAX_DEG = 45.0
OFFSHORE_MIN_DEG = 135.0
# The 90° between them splits into thirds: leaning onshore, side-on, leaning offshore.
CROSS_SHORE_MIN_DEG = 75.0
CROSS_SHORE_MAX_DEG = 105.0


def wind_relation(wind_from_deg: float, shore_normal_deg: float) -> WindRelation:
    """Where the wind blows relative to the beach.

    At a 164° normal: onshore 119° to 209°, offshore 299° to 29°, and the cross-shore band
    (74° to 119° and 209° to 299°) split into cross-onshore, cross-shore, and
    cross-offshore thirds.
    """
    d = angle_diff(wind_from_deg, shore_normal_deg)
    if d <= ONSHORE_MAX_DEG:
        return "onshore"
    if d >= OFFSHORE_MIN_DEG:
        return "offshore"
    if d < CROSS_SHORE_MIN_DEG:
        return "cross-onshore"
    if d > CROSS_SHORE_MAX_DEG:
        return "cross-offshore"
    return "cross-shore"


# ---------- Surf face height ----------
#
#   face_ft = Hs_eff * (0.55 + 0.05 * clamp(T, 6, 14)) * max(0.35, sqrt(cos(angle off normal)))
#   Hs_eff  = sqrt(swell² + 0.5 * wind_wave²) for buoy partitions; total Hs for model hours
#   range   = ±20%, in half feet
#
# Longer periods shoal into bigger faces; swell arriving at an angle loses size, but even
# swell from behind the beach wraps in at about a third.

FtRange = tuple[float, float]


def face_height_ft(
    hs_ft: float, period_s: float, from_deg: float, shore_normal_deg: float
) -> float:
    """Point estimate of face height in feet from one wave height, period and direction."""
    if not hs_ft > 0:
        return 0.0
    period = min(max(period_s, 6.0), 14.0)
    angle = min(angle_diff(from_deg, shore_normal_deg), 89.0)
    dir_factor = max(0.35, math.sqrt(math.cos(math.radians(angle))))
    return hs_ft * (0.55 + 0.05 * period) * dir_factor


def face_height_range(
    hs_ft: float, period_s: float, from_deg: float, shore_normal_deg: float
) -> FtRange:
    """Face height ``(lo, hi)`` in half feet; at least half a foot apart once there is surf."""
    f = face_height_ft(hs_ft, period_s, from_deg, shore_normal_deg)
    lo = max(0.0, round_half(f * 0.8))
    hi = max(lo + 0.5 if f > 0.4 else lo, round_half(f * 1.2))
    return lo, hi


def surf_face_height(swells: Sequence[SwellComponent], shore_normal_deg: float) -> FtRange:
    """Face height range from swell partitions, ``(0, 0)`` when there is no swell.

    Period and direction come from the PRIMARY swell (or the first component that is not
    wind wave); the WIND WAVE component adds energy at half weight. Other components are
    ignored, because a buoy's secondary partition is mostly the same energy counted twice.
    """
    primary = next((s for s in swells if s.role == "PRIMARY"), None) or next(
        (s for s in swells if s.role != "WIND WAVE"), None
    )
    wind_wave = next((s for s in swells if s.role == "WIND WAVE"), None)
    base = primary or wind_wave
    if base is None:
        return 0.0, 0.0
    sw = primary.height_ft if primary else 0.0
    ww = wind_wave.height_ft if wind_wave else 0.0
    hs_eff = math.sqrt(sw * sw + 0.5 * ww * ww)
    return face_height_range(hs_eff, base.period_s, base.from_deg, shore_normal_deg)


# Upper bound (exclusive, in feet of face at the top of the range) for each size word.
_DESCRIPTOR_BANDS: tuple[tuple[float, str], ...] = (
    (1.0, "ANKLE"),
    (1.6, "SHIN TO KNEE"),
    (2.6, "KNEE TO WAIST"),
    (3.6, "WAIST TO CHEST"),
    (5.0, "HEAD HIGH"),
)


def descriptor(surf_hi_ft: float) -> str:
    """Body-relative size from the top of the surf range, e.g. ``"SHIN TO KNEE"``."""
    for below, word in _DESCRIPTOR_BANDS:
        if surf_hi_ft < below:
            return word
    return "OVERHEAD+"


# ---------- Computed call ----------
#
# The fallback when no forecaster gives a call. Points out of 100: size 35, period 20,
# swell direction 15, wind 25, tide 5. The curves follow what a good day at the Rockaways
# looks like: ESE to SE swell (100° to 135°), 4 to 6 ft faces at 7 to 10 s, N to NW wind,
# mid to high tide. Two rules keep small or blown-out surf honest:
#
# - size gate: the non-size points scale by 0.35 + 0.25 × mid face height (capped at 1),
#   so ankle-high surf can't reach GO SURF on clean conditions alone;
# - wind caps: onshore over 15 mph or any wind of 30 mph or more caps the score at
#   DON'T BOTHER, and any non-offshore wind of 20 mph or more caps it at WORTH A LOOK.

Curve = tuple[tuple[float, float], ...]

SIZE_CURVE: Curve = (
    (0, 0), (0.5, 2), (1, 6), (1.5, 11), (2, 16), (2.5, 20), (3, 24),
    (4, 31), (5, 35), (6, 35), (8, 30), (10, 22), (14, 12),
)  # fmt: skip
"""Mid face height (ft) to 0..35; peaks at 5 to 6 ft and falls off as it closes out."""

PERIOD_CURVE: Curve = ((4, 0), (5, 4), (6, 10), (7, 20), (10, 20), (13, 17), (18, 15))
"""Period (s) to 0..20; best at 7 to 10 s."""

DIRECTION_CURVE: Curve = ((70, 0), (100, 15), (135, 15), (205, 0))
"""Swell from (deg) to 0..15. Long Island shadows E and ENE; New Jersey shadows SSW and west."""

WIND_OFFSHORE_CURVE: Curve = ((0, 25), (12, 25), (15, 23), (20, 17), (25, 11), (30, 6), (40, 0))
WIND_CROSS_OFFSHORE_CURVE: Curve = (
    (0, 22), (8, 20), (12, 16), (15, 12), (20, 8), (25, 5), (30, 2), (35, 0),
)  # fmt: skip
WIND_CROSS_ONSHORE_CURVE: Curve = ((0, 18), (5, 14), (10, 8), (15, 2), (18, 0))
WIND_ONSHORE_CURVE: Curve = ((0, 14), (5, 10), (10, 4), (15, 0))

TIDE_STEPS: tuple[tuple[float, float], ...] = ((2.0, 5.0), (1.0, 3.0))
"""(minimum ft above MLLW, points), first match wins; lower tides score ``TIDE_LOW_POINTS``."""
TIDE_LOW_POINTS = 1.0

UNKNOWN_PERIOD_POINTS = 10.0
UNKNOWN_DIRECTION_POINTS = 7.0
UNKNOWN_WIND_POINTS = 12.0
UNKNOWN_TIDE_POINTS = 3.0

CAP_DONT_BOTHER = 34.0
CAP_WORTH_A_LOOK = 54.0

# Lowest score for each call, best first.
_CALL_THRESHOLDS: tuple[tuple[float, Call], ...] = (
    (90, Call.ALL_TIME),
    (75, Call.FIRING),
    (55, Call.GO_SURF),
    (35, Call.WORTH_A_LOOK),
)


def score_to_call(score: float) -> Call:
    """Map a 0..100 score onto the call scale."""
    for minimum, call in _CALL_THRESHOLDS:
        if score >= minimum:
            return call
    return Call.DONT_BOTHER


def interp_curve(curve: Curve, x: float) -> float:
    """Piecewise-linear lookup, flat beyond both ends."""
    if x <= curve[0][0]:
        return float(curve[0][1])
    for (x0, y0), (x1, y1) in zip(curve, curve[1:], strict=False):
        if x <= x1:
            return y0 + (x - x0) / (x1 - x0) * (y1 - y0)
    return float(curve[-1][1])


@dataclass(frozen=True)
class CallScore:
    """A computed call and the points behind it."""

    total: int
    """0..100 after the size gate and any wind cap."""
    call: Call
    size: float
    period: float
    direction: float
    wind: float
    tide: float
    size_gate: float
    """Multiplier applied to period + direction + wind + tide."""
    cap: float | None
    """Score ceiling a wind cap applied, if any."""


def _known(v: float | None) -> float | None:
    """``v`` if it is a finite number, else ``None``."""
    return v if v is not None and math.isfinite(v) else None


def _wind_points(mph: float, from_deg: float, normal: float) -> float:
    d = angle_diff(from_deg, normal)
    if d >= OFFSHORE_MIN_DEG:
        return interp_curve(WIND_OFFSHORE_CURVE, mph)
    if d <= ONSHORE_MAX_DEG:
        return 0.0 if mph > 15 else interp_curve(WIND_ONSHORE_CURVE, mph)
    # Side-on wind is cleaner when it leans offshore (more than 90° off the normal).
    if d > 90:
        return interp_curve(WIND_CROSS_OFFSHORE_CURVE, mph)
    return interp_curve(WIND_CROSS_ONSHORE_CURVE, mph)


def _wind_cap(mph: float, from_deg: float, normal: float) -> float | None:
    d = angle_diff(from_deg, normal)
    if mph >= 30:
        return CAP_DONT_BOTHER
    if d <= ONSHORE_MAX_DEG and mph > 15:
        return CAP_DONT_BOTHER
    if d < OFFSHORE_MIN_DEG and mph >= 20:
        return CAP_WORTH_A_LOOK
    return None


def _tide_points(ft: float) -> float:
    for minimum, points in TIDE_STEPS:
        if ft >= minimum:
            return points
    return TIDE_LOW_POINTS


def computed_call_score(
    surf_ft: FtRange,
    *,
    shore_normal_deg: float,
    plus: bool = False,
    period_s: float | None = None,
    swell_from_deg: float | None = None,
    wind_mph: float | None = None,
    wind_from_deg: float | None = None,
    tide_ft: float | None = None,
) -> CallScore:
    """Score conditions 0..100 and map the score to a call.

    Unknown inputs score neutral points rather than zero, so a missing tide or wind
    reading doesn't sink an otherwise good day. A "+" range counts its top a quarter foot
    higher.
    """
    lo, hi = surf_ft
    mid = max(0.0, (lo + hi + (0.25 if plus else 0.0)) / 2)
    size = interp_curve(SIZE_CURVE, mid)

    period_known = _known(period_s)
    period = (
        UNKNOWN_PERIOD_POINTS if period_known is None else interp_curve(PERIOD_CURVE, period_known)
    )
    swell_known = _known(swell_from_deg)
    direction = (
        UNKNOWN_DIRECTION_POINTS
        if swell_known is None
        else interp_curve(DIRECTION_CURVE, norm_deg(swell_known))
    )
    mph, wind_from = _known(wind_mph), _known(wind_from_deg)
    if mph is not None and wind_from is not None:
        wind = _wind_points(mph, wind_from, shore_normal_deg)
        cap = _wind_cap(mph, wind_from, shore_normal_deg)
    else:
        wind, cap = UNKNOWN_WIND_POINTS, None
    tide_known = _known(tide_ft)
    tide = UNKNOWN_TIDE_POINTS if tide_known is None else _tide_points(tide_known)
    size_gate = min(1.0, 0.35 + 0.25 * mid)

    raw = size + size_gate * (period + direction + wind + tide)
    if cap is not None:
        raw = min(raw, cap)
    total = round_int(max(0.0, min(100.0, raw)))
    return CallScore(
        total=total,
        call=score_to_call(total),
        size=size,
        period=period,
        direction=direction,
        wind=wind,
        tide=tide,
        size_gate=size_gate,
        cap=cap,
    )


@dataclass(frozen=True)
class ForecastHourScore:
    surf_ft: FtRange
    score: CallScore


def score_forecast_hour(
    hs_ft: float,
    period_s: float,
    from_deg: float,
    *,
    shore_normal_deg: float,
    wind_mph: float | None = None,
    wind_from_deg: float | None = None,
    tide_ft: float | None = None,
) -> ForecastHourScore:
    """Face height and computed call for one forecast hour, from the model's total Hs."""
    surf_ft = face_height_range(hs_ft, period_s, from_deg, shore_normal_deg)
    score = computed_call_score(
        surf_ft,
        shore_normal_deg=shore_normal_deg,
        period_s=period_s,
        swell_from_deg=from_deg,
        wind_mph=wind_mph,
        wind_from_deg=wind_from_deg,
        tide_ft=tide_ft,
    )
    return ForecastHourScore(surf_ft, score)


# ---------- Wetsuit ----------


@dataclass(frozen=True)
class Wetsuit:
    suit: str
    """Thickness in mm (``"4/3"``) or ``"TRUNKS"``."""
    extras: tuple[str, ...]


# (water below °F, suit, extras), coldest first.
_WETSUIT_TABLE: tuple[tuple[float, str, tuple[str, ...]], ...] = (
    (48, "6/5", ("BOOTS", "GLOVES", "HOOD")),
    (52, "5/4", ("BOOTS", "GLOVES", "HOOD")),
    (56, "4/3", ("BOOTS", "GLOVES")),
    (62, "3/2", ("BOOTS",)),
    (68, "3/2", ()),
)


def wetsuit(water_f: float) -> Wetsuit:
    """Suit for a water temperature. Pass the unrounded value: bands are "below X °F"."""
    for below, suit, extras in _WETSUIT_TABLE:
        if water_f < below:
            return Wetsuit(suit, extras)
    return Wetsuit("TRUNKS", ())


# ---------- Tide ----------


def tide_at(points: Sequence[TidePoint], t: datetime) -> float | None:
    """Tide height at ``t`` by linear interpolation; ``None`` outside the covered span.

    ``points`` must be sorted by time.
    """
    if len(points) == 1:
        return points[0].height_ft if points[0].time == t else None
    for a, b in zip(points, points[1:], strict=False):
        if a.time <= t <= b.time:
            if t == a.time:
                return a.height_ft
            span = (b.time - a.time).total_seconds()
            frac = (t - a.time).total_seconds() / span
            return a.height_ft + (b.height_ft - a.height_ft) * frac
    return None


TIDE_TREND_WINDOW = timedelta(minutes=30)


def tide_trend(
    points: Sequence[TidePoint], t: datetime, window: timedelta = TIDE_TREND_WINDOW
) -> Literal["rising", "falling"] | None:
    """Rising or falling, comparing heights ``window`` before and after ``t``.

    At the edges of the covered span the height at ``t`` stands in for the missing side.
    ``None`` when the tide is unknown at ``t`` or exactly slack.
    """
    here = tide_at(points, t)
    before = tide_at(points, t - window)
    after = tide_at(points, t + window)
    before = here if before is None else before
    after = here if after is None else after
    if before is None or after is None or before == after:
        return None
    return "rising" if after > before else "falling"


def next_extreme(extremes: Iterable[TideExtreme], now: datetime) -> TideExtreme | None:
    """The first high or low strictly after ``now``."""
    upcoming = [e for e in extremes if e.time > now]
    return min(upcoming, key=lambda e: e.time) if upcoming else None


def tide_between_extremes(extremes: Iterable[TideExtreme], t: datetime) -> float | None:
    """Tide height at ``t`` from the surrounding high and low alone.

    Follows a half cosine between the two, which is how a semidiurnal tide moves: slow at
    the turn, fastest at mid-tide. Within a few tenths of a foot of hourly predictions,
    which is good enough when only the extremes are known. ``None`` unless ``t`` lies
    between two extremes.
    """
    ordered = sorted(extremes, key=lambda e: e.time)
    for a, b in zip(ordered, ordered[1:], strict=False):
        if a.time <= t <= b.time:
            span = (b.time - a.time).total_seconds()
            frac = (t - a.time).total_seconds() / span if span > 0 else 0.0
            return a.height_ft + (b.height_ft - a.height_ft) * (1 - math.cos(math.pi * frac)) / 2
    return None


# ---------- Best window ----------

BEST_WINDOW_TOLERANCE = 5.0
"""Hours scoring within this many points of the best hour join its block."""

NOTE_MAX_CHARS = 22
"""Longest window note; reasons are dropped from the front until the note fits."""

# How far the mid-window tide must sit above (or below) both ends to call it high (low).
_TIDE_TURN_FT = 0.2
_HOUR = timedelta(hours=1)


@dataclass(frozen=True)
class ScoredHour:
    """One forecast hour, covering ``[time, time + 1 h)``."""

    time: datetime
    score: float
    """0..100, e.g. ``CallScore.total``."""
    relation: WindRelation | None = None


@dataclass(frozen=True)
class Daylight:
    first_light: datetime
    last_light: datetime


@dataclass(frozen=True)
class BestWindow:
    start: datetime
    end: datetime
    score: float
    """Best hourly score inside the window."""
    note: str | None
    """Short reason, e.g. ``"LAST LIGHT · RISING"``; ``None`` when there's nothing to say."""


@dataclass(frozen=True)
class _Slot:
    start: datetime
    end: datetime
    score: float
    relation: WindRelation | None


def _clip_slots(hours: Iterable[ScoredHour], start: datetime, end: datetime) -> list[_Slot]:
    slots = [
        _Slot(max(h.time, start), min(h.time + _HOUR, end), h.score, h.relation)
        for h in sorted(hours, key=lambda h: h.time)
    ]
    return [s for s in slots if s.end > s.start]


def _pick_block(slots: list[_Slot], tolerance: float) -> list[_Slot]:
    best = max(range(len(slots)), key=lambda i: (slots[i].score, -i))
    floor = slots[best].score - tolerance
    a = b = best
    while a > 0 and slots[a - 1].score >= floor and slots[a - 1].end == slots[a].start:
        a -= 1
    while b < len(slots) - 1 and slots[b + 1].score >= floor and slots[b + 1].start == slots[b].end:
        b += 1
    return slots[a : b + 1]


def _tide_word(tide: Sequence[TidePoint], start: datetime, end: datetime) -> str | None:
    a = tide_at(tide, start)
    b = tide_at(tide, end)
    if a is None or b is None:
        return None
    mid = tide_at(tide, start + (end - start) / 2)
    if mid is not None and mid - max(a, b) > _TIDE_TURN_FT:
        return "HIGH TIDE"
    if mid is not None and min(a, b) - mid > _TIDE_TURN_FT:
        return "LOW TIDE"
    if a == b:
        return None
    return "RISING" if b > a else "FALLING"


def _fit_note(parts: Sequence[str | None]) -> str | None:
    kept = [p for p in parts if p]
    while kept:
        note = " · ".join(kept)
        if len(note) <= NOTE_MAX_CHARS:
            return note
        kept.pop(0)
    return None


def best_window(
    now: datetime,
    hours: Iterable[ScoredHour],
    daylight: Sequence[Daylight],
    tide: Sequence[TidePoint] = (),
    *,
    tolerance: float = BEST_WINDOW_TOLERANCE,
    tz: tzinfo = SOURCE_TZ,
) -> BestWindow | None:
    """The best contiguous block of scored hours in the remaining daylight.

    Daylight spans are tried in order (today, then tomorrow); the first with any scored
    hour left after ``now`` wins. Within it, the best hour grows into a block over
    adjacent hours that score within ``tolerance`` of it. ``None`` when no scored hour
    overlaps any remaining daylight.
    """
    hours = list(hours)
    for span in daylight:
        start_bound = max(now, span.first_light)
        if start_bound >= span.last_light:
            continue
        slots = _clip_slots(hours, start_bound, span.last_light)
        if not slots:
            continue
        block = _pick_block(slots, tolerance)
        start, end = block[0].start, block[-1].end

        reason: str | None = None
        if start.astimezone(tz).date() != now.astimezone(tz).date():
            reason = "TOMORROW"
        elif end == span.last_light:
            reason = "LAST LIGHT"
        elif start == span.first_light:
            reason = "FIRST LIGHT"
        elif all(s.relation == "offshore" for s in block):
            reason = "OFFSHORE"

        return BestWindow(
            start=start,
            end=end,
            score=max(s.score for s in block),
            note=_fit_note([reason, _tide_word(tide, start, end)]),
        )
    return None
