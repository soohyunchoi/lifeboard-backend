"""Surfline forecast and spot report, from its KBYG JSON API.

One request per endpoint (wave, wind, rating, tides, weather, conditions, reports). Each
endpoint fails on its own: the failure becomes a warning and the report is built from
whatever came back. ``wave`` goes first and alone, because the API sits behind bot
protection: when that first request is refused (403) or rate-limited (429), the other six
are skipped instead of sent to a host that is refusing us.

An optional access token (a Surfline session token) unlocks a longer forecast. It is sent
as the ``accessToken`` query parameter, as surfline.com itself does, and is redacted from
``meta.urls``, warnings, and error messages.

Response shapes follow public Surfline API responses as documented by open-source clients.
Every field is treated as possibly missing, null, or of the wrong type, and every value
passes a plausibility limit. Units are converted from whatever ``associated.units`` says,
even though the request asks for feet, mph, and °F.
"""

from __future__ import annotations

import html
import math
import re
import urllib.parse
from collections.abc import Iterable, Mapping, Sequence
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass
from datetime import UTC, date, datetime, timedelta
from typing import Any, Final, Literal

from lifeboard.common.http import BodyFormatError, Fetcher, HttpError
from lifeboard.widgets.surf.config import SOURCE_TZ, Spot
from lifeboard.widgets.surf.models import (
    Call,
    DayOutlook,
    HalfDayOutlook,
    SourceMeta,
    SurfHour,
    SurfNow,
    SurfRange,
    SurfReport,
    SwellComponent,
    TideExtreme,
    TidePoint,
    WindReading,
)
from lifeboard.widgets.surf.sources._units import (
    KMH_TO_MPH,
    KN_TO_MPH,
    M_TO_FT,
    MAX_TEXT,
    MS_TO_MPH,
    as_number,
    c_to_f,
    clean_text,
    within,
)

API_BASE = "https://services.surfline.com/kbyg"

Endpoint = Literal["wave", "wind", "rating", "tides", "weather", "conditions", "reports"]
ENDPOINTS: Final[tuple[Endpoint, ...]] = (
    "wave",
    "wind",
    "rating",
    "tides",
    "weather",
    "conditions",
    "reports",
)

# Forecast days to request, today included: the most Surfline serves anonymously, and
# one more with a token.
ANONYMOUS_DAYS = 6
TOKEN_DAYS = 7

# Units to ask for, per endpoint.
_UNITS: Final[dict[str, str]] = {
    "swellHeight": "FT",
    "waveHeight": "FT",
    "tideHeight": "FT",
    "windSpeed": "MPH",
    "temperature": "F",
}
_UNIT_PARAMS: Final[dict[Endpoint, tuple[str, ...]]] = {
    "wave": ("swellHeight", "waveHeight"),
    "wind": ("windSpeed",),
    "rating": (),
    "tides": ("tideHeight",),
    "weather": ("temperature",),
    "conditions": ("waveHeight",),
    "reports": ("swellHeight", "waveHeight", "tideHeight", "windSpeed", "temperature"),
}


def surfline_url(
    endpoint: Endpoint, *, spot_id: str, days: int, access_token: str | None = None
) -> str:
    params = {"spotId": spot_id}
    if endpoint != "reports":
        params["days"] = str(days)
    if endpoint in ("wave", "wind", "rating", "weather"):
        params["intervalHours"] = "1"
    if endpoint == "wave":
        params["maxHeights"] = "false"
    for unit in _UNIT_PARAMS[endpoint]:
        params[f"units[{unit}]"] = _UNITS[unit]
    if access_token:
        params["accessToken"] = access_token
    path = "spots/reports" if endpoint == "reports" else f"spots/forecasts/{endpoint}"
    return f"{API_BASE}/{path}?{urllib.parse.urlencode(params)}"


_TOKEN_PARAM = re.compile(r"([?&]accessToken=)[^&\s]+")


def redact_token(s: str, token: str | None = None) -> str:
    """``s`` with any access token replaced, for URLs and messages that may be logged."""
    out = _TOKEN_PARAM.sub(r"\1REDACTED", s)
    if token:
        for form in {token, urllib.parse.quote_plus(token), urllib.parse.quote(token)}:
            out = out.replace(form, "REDACTED")
    return out


class SurflineUnavailableError(Exception):
    """Every Surfline endpoint failed. The message lists why, with any token redacted."""

    def __init__(self, warnings: Sequence[str]) -> None:
        super().__init__(f"Surfline returned no data: {'; '.join(warnings)}")
        self.warnings = tuple(warnings)


# ---------- Fetch ----------


def fetch_surfline(
    fetcher: Fetcher, spot: Spot, now: datetime, *, access_token: str | None
) -> SurfReport:
    """Fetches every endpoint for the spot and normalizes them into one report.

    Raises:
        ValueError: The spot has no Surfline id.
        SurflineUnavailableError: No endpoint returned data.
    """
    if not spot.surfline_spot_id:
        raise ValueError(f"surfline: spot {spot.id!r} has no Surfline id")
    token = access_token or None
    days = TOKEN_DAYS if token else ANONYMOUS_DAYS
    url_for = {
        e: surfline_url(e, spot_id=spot.surfline_spot_id, days=days, access_token=token)
        for e in ENDPOINTS
    }
    raw: dict[str, Any] = {}
    urls: list[str] = []
    warnings: list[str] = []

    def fetch_one(endpoint: Endpoint) -> tuple[Any, str | None, bool]:
        """(body, warning, refused) for one endpoint; never raises."""
        try:
            body = fetcher.get_json(url_for[endpoint])
        except Exception as exc:  # noqa: BLE001 - each endpoint fails on its own
            # The HTTP client does not expose response headers, so a bot-protection 403
            # cannot be told apart from an API 403; either way the host is refusing us.
            refused = isinstance(exc, HttpError) and exc.status in (403, 429)
            reason = _describe_error(exc, url_for[endpoint])
            return None, redact_token(f"{endpoint}: {reason}", token), refused
        if not isinstance(body, dict):
            return None, f"{endpoint}: response is not a JSON object", False
        return body, None, False

    def record(endpoint: Endpoint, outcome: tuple[Any, str | None, bool]) -> None:
        urls.append(redact_token(url_for[endpoint], token))
        body, warning, _ = outcome
        if body is not None:
            raw[endpoint] = body
        if warning:
            warnings.append(warning)

    first, *rest = ENDPOINTS
    outcome = fetch_one(first)
    record(first, outcome)
    if outcome[2]:
        warnings.append(f"skipped {', '.join(rest)} after {first} was refused")
    else:
        with ThreadPoolExecutor(max_workers=len(rest)) as pool:
            for endpoint, result in zip(rest, pool.map(fetch_one, rest), strict=True):
                record(endpoint, result)

    if not raw:
        # Raised outside any ``except`` block, so no chained exception (whose message
        # could hold the request URL) travels with it.
        raise SurflineUnavailableError(warnings)
    return normalize_surfline(
        raw, spot_id=spot.id, now=now, days=days, urls=urls, warnings=warnings
    )


def _describe_error(exc: Exception, url: str) -> str:
    """A short reason for a failed request, without the request URL."""
    if isinstance(exc, HttpError) and exc.status is not None:
        return {
            401: "HTTP 401 (access token rejected)",
            403: "HTTP 403 (refused, likely bot protection)",
            429: "HTTP 429 (rate limited)",
        }.get(exc.status, f"HTTP {exc.status}")
    message = str(exc)
    for marker in (f" for {url}", f" from {url}", url):
        message = message.replace(marker, "")
    if isinstance(exc, HttpError | BodyFormatError):
        return clean_text(message, 160) or type(exc).__name__
    return clean_text(f"{type(exc).__name__}: {message}", 160) or type(exc).__name__


# ---------- Ratings ----------

# Surfline's 7-step scale, lowest first. The index is the numeric ``rating.value`` it sends
# next to the key (fractional when averaged over an interval, e.g. FAIR at 2.67).
RATING_SCALE: Final = (
    "VERY_POOR",
    "POOR",
    "POOR_TO_FAIR",
    "FAIR",
    "FAIR_TO_GOOD",
    "GOOD",
    "EPIC",
)
# Keys from Surfline's older 10-step human-report scale, placed on the scale above.
_LEGACY_RATING_VALUES: Final = {"FLAT": 0.0, "VERY_GOOD": 5.0, "GOOD_TO_EPIC": 5.5}

# Seven Surfline steps fold into five calls: the bottom steps all mean "stay home",
# POOR_TO_FAIR is rideable on the right board and tide, FAIR and FAIR_TO_GOOD are clearly
# surfable, GOOD is quality surf (rare at Rockaway), and the top of the scale is all-time.
_CALL_BY_RATING: Final[dict[str, Call]] = {
    "FLAT": Call.DONT_BOTHER,
    "VERY_POOR": Call.DONT_BOTHER,
    "POOR": Call.DONT_BOTHER,
    "POOR_TO_FAIR": Call.WORTH_A_LOOK,
    "FAIR": Call.GO_SURF,
    "FAIR_TO_GOOD": Call.GO_SURF,
    "GOOD": Call.FIRING,
    "VERY_GOOD": Call.FIRING,
    "GOOD_TO_EPIC": Call.ALL_TIME,
    "EPIC": Call.ALL_TIME,
}
_KEY_SEPARATORS = re.compile(r"[\s-]+")


def rating_key(rating: Any) -> str | None:
    """Surfline's rating key for a bare key, a ``{key, value}`` pair, or a number.

    An unknown key in a pair falls back to the numeric value on the 7-step scale.
    """
    if rating is None:
        return None
    if isinstance(rating, str):
        key = _KEY_SEPARATORS.sub("_", rating.strip().upper())
        return key if key and key != "NONE" else None
    if as_number(rating) is not None:
        return _key_for_value(rating)
    if not isinstance(rating, Mapping):
        return None
    value = rating.get("value")
    if isinstance(rating.get("key"), str):
        key = rating_key(rating["key"])
        if key in _CALL_BY_RATING:
            return key
        return (_key_for_value(value) if as_number(value) is not None else None) or key
    return _key_for_value(value) if as_number(value) is not None else None


def _key_for_value(value: float) -> str:
    return RATING_SCALE[min(len(RATING_SCALE) - 1, max(0, _js_round(value)))]


def rating_value(rating: Any) -> float | None:
    """Position of a rating on the 0-6 scale, for picking the best hour; ``None`` if unknown."""
    if isinstance(rating, Mapping) and as_number(rating.get("value")) is not None:
        return float(rating["value"])
    if as_number(rating) is not None:
        return float(rating)
    key = rating_key(rating)
    if key is None:
        return None
    if key in RATING_SCALE:
        return float(RATING_SCALE.index(key))
    return _LEGACY_RATING_VALUES.get(key)


def rating_to_call(rating: Any) -> Call | None:
    """A Surfline rating as a ``Call``; ``None`` when missing or unmappable."""
    key = rating_key(rating)
    return _CALL_BY_RATING.get(key) if key else None


# ---------- Normalize (pure) ----------

# AM is 06:00-11:59 local and PM is 12:00-17:59.
_AM_HOURS = range(6, 12)
_PM_HOURS = range(12, 18)
# The forecast hour used for "now" must be within this of the clock.
_NOW_MAX_GAP = timedelta(hours=3)
# Non-primary swell trains shorter than this are labeled as wind wave.
_WIND_WAVE_MAX_PERIOD_S = 7
_MAX_SWELLS = 3
_MPH_PER: Final = {
    "MPH": 1.0,
    "KTS": KN_TO_MPH,
    "KT": KN_TO_MPH,
    "KPH": KMH_TO_MPH,
    "KMH": KMH_TO_MPH,
    "KM/H": KMH_TO_MPH,
    "MPS": MS_TO_MPH,
    "M/S": MS_TO_MPH,
}


def normalize_surfline(
    raw: Mapping[str, Any],
    *,
    spot_id: str,
    now: datetime,
    days: int,
    urls: Sequence[str] = (),
    warnings: Sequence[str] = (),
) -> SurfReport:
    """Raw Surfline endpoint bodies, keyed by endpoint, as one report.

    A missing or malformed endpoint just leaves its fields unset. ``warnings`` collected
    while fetching come first in ``meta.warnings``; parse warnings follow.
    """
    out_warnings = list(warnings)

    def warn_once(message: str) -> None:
        if message not in out_warnings:
            out_warnings.append(message)

    for endpoint, body in raw.items():
        for violation in _list(_get(_get(body, "permissions"), "violations")):
            message = _get(violation, "message") or _get(_get(violation, "permission"), "name")
            if cleaned := clean_text(message, 160):
                warn_once(f"{endpoint}: {cleaned}")

    offset_checked = False

    def check_offset(when: datetime, utc_offset: Any) -> None:
        """Warn once if Surfline's local offset disagrees with New York (wrong spot id?)."""
        nonlocal offset_checked
        if offset_checked or as_number(utc_offset) is None:
            return
        offset_checked = True
        ny_offset = when.astimezone(SOURCE_TZ).utcoffset()
        ny_hours = ny_offset.total_seconds() / 3600 if ny_offset else 0
        if abs(ny_hours - utc_offset) > 1e-6:
            warn_once(
                f"utcOffset {utc_offset:g} differs from America/New_York ({ny_hours:g}) "
                f"at {_local(when).isoformat()}; check the spot id"
            )

    def units(endpoint: str) -> _Units:
        return _Units(_get(_get(raw.get(endpoint), "associated"), "units"), warn_once)

    # ---- Hourly: wave, wind, and rating joined on timestamp ----
    hours: dict[datetime, _Hour] = {}

    def at(when: datetime) -> _Hour:
        return hours.setdefault(when, _Hour(when))

    wave_units = units("wave")
    wave_offset = _get(_get(raw.get("wave"), "associated"), "utcOffset")
    for entry in _entries(raw, "wave", "wave"):
        if (when := _instant(_get(entry, "timestamp"))) is None:
            continue
        check_offset(when, _first(_get(entry, "utcOffset"), wave_offset))
        hour = at(when)
        if surf := _surf_range(_get(entry, "surf"), wave_units):
            hour.surf = surf
        swells = _swell_list(_get(entry, "swells"), wave_units)
        if swells is not None:
            hour.swells = swells

    wind_units = units("wind")
    wind_offset = _get(_get(raw.get("wind"), "associated"), "utcOffset")
    for entry in _entries(raw, "wind", "wind"):
        if (when := _instant(_get(entry, "timestamp"))) is None:
            continue
        check_offset(when, _first(_get(entry, "utcOffset"), wind_offset))
        if wind := _wind_reading(entry, wind_units):
            at(when).wind = wind

    for entry in _entries(raw, "rating", "rating"):
        when = _instant(_get(entry, "timestamp"))
        rating = _get(entry, "rating")
        if when is None or not rating:
            continue
        check_offset(when, _get(entry, "utcOffset"))
        if (key := rating_key(rating)) is None:
            continue
        hour = at(when)
        hour.native_rating = clean_text(key, 40)
        hour.call = rating_to_call(key)
        hour.rating_value = rating_value(rating)

    ordered = [hours[t] for t in sorted(hours)]

    # ---- Weather: hourly air temperature ----
    weather_units = units("weather")
    air_by_time: dict[datetime, float] = {}
    for entry in _entries(raw, "weather", "weather"):
        when = _instant(_get(entry, "timestamp"))
        temp = _get(entry, "temperature")
        air = (
            within(_round1(weather_units.temp(temp)), "air_f")
            if as_number(temp) is not None
            else None
        )
        if when is not None and air is not None:
            air_by_time[when] = air

    # ---- Tides ----
    tide_units = units("tides")
    points: dict[datetime, TidePoint] = {}
    extremes: list[TideExtreme] = []
    for entry in _entries(raw, "tides", "tides"):
        when = _instant(_get(entry, "timestamp"))
        height = _get(entry, "height")
        ft = (
            within(_round2(tide_units.height(height, "tideHeight")), "tide_ft")
            if as_number(height) is not None
            else None
        )
        if when is None or ft is None or when in points:
            continue
        check_offset(when, _get(entry, "utcOffset"))
        points[when] = TidePoint(time=when, height_ft=ft)
        kind = str(_get(entry, "type") or "").upper()
        if kind in ("HIGH", "LOW"):
            extremes.append(
                TideExtreme(time=when, height_ft=ft, type="HI" if kind == "HIGH" else "LO")
            )

    # ---- Forecaster conditions: a headline and observation per day ----
    today = _local(now).date()
    forecaster_days = [_forecaster_day(c) for c in _entries(raw, "conditions", "conditions")]
    forecaster_today = next((d for d in forecaster_days if d.date == today), None)

    # ---- Spot report: the spot page's "right now" block ----
    report = raw.get("reports")
    rep_units = units("reports")
    rep_forecast = _get(report, "forecast")
    rep_surf = _surf_range(_get(rep_forecast, "waveHeight"), rep_units)
    rep_conditions = _get(rep_forecast, "conditions")
    # An expired human rating is yesterday's call; the model hour is better.
    rep_rating = (
        rating_key(_get(rep_conditions, "value"))
        if rep_conditions and _get(rep_conditions, "expired") is not True
        else None
    )
    water = _get(rep_forecast, "waterTemp")
    water_lo = _temp_within(_get(water, "min"), rep_units, "water_f")
    water_hi = _temp_within(_get(water, "max"), rep_units, "water_f")
    water_f = (
        _round1((water_lo + water_hi) / 2)
        if water_lo is not None and water_hi is not None
        else _first(water_hi, water_lo)
    )
    rep_air = _temp_within(_get(_get(rep_forecast, "weather"), "temperature"), rep_units, "air_f")
    report_body = html_to_text(_get(_get(report, "report"), "body"))
    reported_at = _instant(_get(_get(report, "report"), "timestamp"))

    # ---- Now ----
    now_hour = _pick_now(ordered, now)
    native_rating = clean_text(_first(rep_rating, now_hour and now_hour.native_rating), 40)
    hour_swells = now_hour.swells if now_hour else ()
    surf_now = SurfNow(
        as_of=now_hour.time if now_hour else reported_at,
        surf=_first(rep_surf, now_hour and now_hour.surf),
        call=rating_to_call(native_rating),
        native_rating=native_rating,
        note=_first(
            forecaster_today and forecaster_today.headline,
            html_to_text(_get(rep_forecast, "note")),
        ),
        swells=hour_swells
        or _first(_swell_list(_get(rep_forecast, "swells"), rep_units), hour_swells),
        wind=_first(
            now_hour and now_hour.wind, _wind_reading(_get(rep_forecast, "wind"), rep_units)
        ),
        water_f=water_f,
        air_f=_first(_nearest(air_by_time, now), rep_air),
    )

    notes = {d.date: d.headline or d.observation for d in forecaster_days if d.date}
    forecaster_note = _first(
        report_body,
        forecaster_today and forecaster_today.observation,
        forecaster_days[0].observation if forecaster_days else None,
    )
    return SurfReport(
        meta=SourceMeta(
            source=f"surfline-{spot_id}",
            fetched_at=now,
            urls=tuple(urls),
            warnings=tuple(out_warnings),
        ),
        spot_id=spot_id,
        now=None if surf_now == SurfNow() else surf_now,
        hourly=tuple(h.to_surf_hour() for h in ordered),
        days=_build_days(ordered, today, days, notes),
        tide_points=tuple(points[t] for t in sorted(points)),
        tide_extremes=tuple(sorted(extremes, key=lambda e: e.time)),
        forecaster_note=forecaster_note or None,
    )


@dataclass
class _Hour:
    """One forecast hour while the endpoints are being joined."""

    time: datetime
    surf: SurfRange | None = None
    swells: tuple[SwellComponent, ...] = ()
    wind: WindReading | None = None
    native_rating: str | None = None
    call: Call | None = None
    rating_value: float | None = None

    def to_surf_hour(self) -> SurfHour:
        return SurfHour(
            time=self.time,
            surf=self.surf,
            swells=self.swells,
            wind=self.wind,
            native_rating=self.native_rating,
            call=self.call,
        )


@dataclass(frozen=True)
class _ForecasterDay:
    date: date | None
    headline: str | None
    observation: str | None


def _forecaster_day(condition: Any) -> _ForecasterDay:
    day = _get(condition, "forecastDay")
    parsed: date | None = None
    if isinstance(day, str):
        try:
            parsed = date.fromisoformat(day[:10])
        except ValueError:
            parsed = None
    if parsed is None and (when := _instant(_get(condition, "timestamp"))) is not None:
        parsed = _local(when).date()
    return _ForecasterDay(
        date=parsed,
        headline=html_to_text(_get(condition, "headline")),
        observation=html_to_text(_get(condition, "observation")),
    )


class _Units:
    """Converts using the unit a response declares; warns once per unknown unit."""

    def __init__(self, declared: Any, warn: Any) -> None:
        self._declared = declared if isinstance(declared, Mapping) else {}
        self._warn = warn

    def _unit(self, kind: str) -> str | None:
        unit = self._declared.get(kind)
        return unit.upper() if isinstance(unit, str) and unit else None

    def height(self, value: float, kind: str) -> float:
        unit = self._unit(kind)
        if unit in (None, "FT"):
            return value
        if unit == "M":
            return value * M_TO_FT
        self._warn(f'unknown {kind} unit "{clean_text(unit, 16)}", assumed FT')
        return value

    def speed(self, value: float) -> float:
        unit = self._unit("windSpeed")
        if unit is None:
            return value
        if unit in _MPH_PER:
            return value * _MPH_PER[unit]
        self._warn(f'unknown windSpeed unit "{clean_text(unit, 16)}", assumed MPH')
        return value

    def temp(self, value: float) -> float:
        unit = self._unit("temperature")
        if unit in (None, "F"):
            return value
        if unit == "C":
            return c_to_f(value)
        self._warn(f'unknown temperature unit "{clean_text(unit, 16)}", assumed F')
        return value


def _surf_range(surf: Any, units: _Units) -> SurfRange | None:
    lo, hi = _get(surf, "min"), _get(surf, "max")
    if as_number(lo) is None or as_number(hi) is None:
        return None
    a = within(_round1(units.height(lo, "waveHeight")), "wave_ft")
    b = within(_round1(units.height(hi, "waveHeight")), "wave_ft")
    if a is None or b is None:
        return None
    return SurfRange(min_ft=min(a, b), max_ft=max(a, b), plus=_get(surf, "plus") is True)


def _swell_list(swells: Any, units: _Units) -> tuple[SwellComponent, ...] | None:
    """The biggest few swell trains, or ``None`` when the field is missing entirely.

    Surfline's six swell slots are partitions, not a ranking, so they are ranked here by
    Surfline's own impact score when every slot has one, else by energy (H² × T).
    """
    if not isinstance(swells, list):
        return None
    live = [
        s
        for s in swells
        if as_number(h := _get(s, "height")) is not None
        and h > 0
        and within(units.height(h, "swellHeight"), "wave_ft") is not None
        and as_number(t := _get(s, "period")) is not None
        and t > 0
        and within(t, "period_s") is not None
        and as_number(_get(s, "direction")) is not None
    ]
    by_impact = all(as_number(s.get("impact")) is not None for s in live)

    def strength(s: Mapping[str, Any]) -> float:
        return s["impact"] if by_impact else s["height"] ** 2 * s["period"]

    ranked = sorted(live, key=strength, reverse=True)[:_MAX_SWELLS]
    return tuple(
        SwellComponent(
            height_ft=_round1(units.height(s["height"], "swellHeight")),
            period_s=_js_round(s["period"]),
            from_deg=_js_round(s["direction"]) % 360,
            role="PRIMARY"
            if i == 0
            else "WIND WAVE"
            if s["period"] < _WIND_WAVE_MAX_PERIOD_S
            else "SECONDARY",
        )
        for i, s in enumerate(ranked)
    )


def _wind_reading(wind: Any, units: _Units) -> WindReading | None:
    speed, direction, gust = _get(wind, "speed"), _get(wind, "direction"), _get(wind, "gust")
    if as_number(speed) is None or as_number(direction) is None:
        return None
    mph = within(_round1(units.speed(speed)), "wind_mph")
    if mph is None:
        return None
    return WindReading(
        mph=mph,
        from_deg=_js_round(direction) % 360,
        gust_mph=within(_round1(units.speed(gust)), "gust_mph")
        if as_number(gust) is not None
        else None,
    )


def representative_wind(winds: Sequence[WindReading]) -> WindReading | None:
    """Speed-weighted circular mean of direction, mean speed, and the highest gust."""
    if not winds:
        return None
    weighted = any(w.mph > 0 for w in winds)
    x = sum((w.mph if weighted else 1) * math.sin(math.radians(w.from_deg)) for w in winds)
    y = sum((w.mph if weighted else 1) * math.cos(math.radians(w.from_deg)) for w in winds)
    gusts = [w.gust_mph for w in winds if w.gust_mph is not None]
    return WindReading(
        mph=_round1(sum(w.mph for w in winds) / len(winds)),
        from_deg=_js_round(math.degrees(math.atan2(x, y))) % 360,
        gust_mph=max(gusts) if gusts else None,
    )


def _pick_now(ordered: Sequence[_Hour], now: datetime) -> _Hour | None:
    """The latest hour with data at or before now, else the first; none if over 3 h away."""
    with_data = [h for h in ordered if h.surf or h.wind or h.native_rating]
    best = next((h for h in reversed(with_data) if h.time <= now), None)
    if best is None and with_data:
        best = with_data[0]
    return best if best and abs(best.time - now) <= _NOW_MAX_GAP else None


def _nearest(values: Mapping[datetime, float], now: datetime) -> float | None:
    if not values:
        return None
    when = min(values, key=lambda t: abs(t - now))
    return values[when] if abs(when - now) <= _NOW_MAX_GAP else None


def _half_day(period: Literal["AM", "PM"], hours: Sequence[_Hour]) -> HalfDayOutlook | None:
    surfs = [h.surf for h in hours if h.surf]
    surf = None
    if surfs:
        max_ft = max(s.max_ft for s in surfs)
        surf = SurfRange(
            min_ft=min(s.min_ft for s in surfs),
            max_ft=max_ft,
            plus=any(s.max_ft == max_ft and s.plus for s in surfs),
        )
    wind = representative_wind([h.wind for h in hours if h.wind])
    best: _Hour | None = None
    for h in hours:
        if h.rating_value is not None and (
            best is None or h.rating_value > (best.rating_value or 0)
        ):
            best = h
    native_rating = best.native_rating if best else None
    if surf is None and wind is None and native_rating is None:
        return None
    return HalfDayOutlook(
        period=period,
        surf=surf,
        wind=wind,
        call=rating_to_call(native_rating),
        native_rating=native_rating,
    )


def _build_days(
    ordered: Sequence[_Hour], today: date, count: int, notes: Mapping[date | None, str | None]
) -> tuple[DayOutlook, ...]:
    """AM and PM outlooks from today on, at most ``count`` days."""
    by_date: dict[date, tuple[list[_Hour], list[_Hour]]] = {}
    for h in ordered:
        wall = _local(h.time)
        if wall.date() < today:
            continue
        am, pm = by_date.setdefault(wall.date(), ([], []))
        if wall.hour in _AM_HOURS:
            am.append(h)
        elif wall.hour in _PM_HOURS:
            pm.append(h)
    out: list[DayOutlook] = []
    for day in sorted(by_date):
        if len(out) >= count:
            break
        am = _half_day("AM", by_date[day][0])
        pm = _half_day("PM", by_date[day][1])
        if am or pm:
            out.append(DayOutlook(date=day, am=am, pm=pm, note=notes.get(day)))
    return tuple(out)


# ---------- Text ----------

_BREAK_TAGS = re.compile(r"<br\s*/?>|</(?:p|div|li|h\d)>", re.IGNORECASE)
_TAGS = re.compile(r"<[^>]*>")
_ENTITY = re.compile(r"&(?:#(\d{1,12})|#[xX]([0-9a-fA-F]{1,12})|[a-zA-Z][a-zA-Z0-9]{1,31});")


def html_to_text(markup: Any) -> str | None:
    """Forecaster HTML as display-safe plain text with line breaks kept."""
    if not isinstance(markup, str) or not markup:
        return None
    text = _TAGS.sub("", _BREAK_TAGS.sub("\n", markup[:20_000]))
    return clean_text(_ENTITY.sub(_decode_entity, text), MAX_TEXT, multiline=True)


def _decode_entity(match: re.Match[str]) -> str:
    """One character reference, decoded once. Numeric ones that are out of range,
    surrogates, or controls vanish instead of reaching the display."""
    if match[1] is None and match[2] is None:
        return html.unescape(match[0])
    n = int(match[1]) if match[1] is not None else int(match[2], 16)
    if n < 0x20 or n > 0x10FFFF or 0xD800 <= n <= 0xDFFF:
        return ""
    return chr(n)


# ---------- Small helpers ----------


def _get(obj: Any, key: str) -> Any:
    return obj.get(key) if isinstance(obj, Mapping) else None


def _list(obj: Any) -> list[Any]:
    return obj if isinstance(obj, list) else []


def _entries(raw: Mapping[str, Any], endpoint: str, key: str) -> Iterable[Any]:
    """``raw[endpoint].data[key]`` as a list, or empty when any level is missing."""
    return _list(_get(_get(raw.get(endpoint), "data"), key))


def _first(*values: Any) -> Any:
    return next((v for v in values if v is not None), None)


def _js_round(x: float) -> int:
    """Round half up (Python's ``round`` rounds half to even)."""
    return math.floor(x + 0.5)


def _round1(x: float) -> float:
    return math.floor(x * 10 + 0.5) / 10


def _round2(x: float) -> float:
    return math.floor(x * 100 + 0.5) / 100


def _temp_within(value: Any, units: _Units, quantity: Literal["air_f", "water_f"]) -> float | None:
    return within(_round1(units.temp(value)), quantity) if as_number(value) is not None else None


# Surfline timestamps are Unix seconds; anything outside this window is not a forecast time.
_EARLIEST = datetime(2000, 1, 1, tzinfo=UTC)
_LATEST = datetime(2100, 1, 1, tzinfo=UTC)


def _instant(ts: Any) -> datetime | None:
    """Unix seconds (or, defensively, milliseconds) as an aware UTC datetime."""
    if as_number(ts) is None:
        return None
    seconds = ts / 1000 if ts > 1e12 else ts
    try:
        when = datetime.fromtimestamp(seconds, UTC)
    except (OverflowError, OSError, ValueError):
        return None
    return when if _EARLIEST <= when < _LATEST else None


def _local(when: datetime) -> datetime:
    return when.astimezone(SOURCE_TZ)
