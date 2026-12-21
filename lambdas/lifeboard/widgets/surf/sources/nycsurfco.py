"""NYC Surf Co (nycsurfco.com) forecast and current call for one or more spots.

The site is a single-page app backed by a tRPC endpoint (superjson transformer) on the
same origin. Every query used here is public; no cookie or login is involved::

    GET https://www.nycsurfco.com/api/trpc/<proc>,<proc>,...?batch=1&input=<urlencoded JSON>
    input = {"0": {"json": <input>}, "1": {"json": null, "meta": {"values": ["undefined"], "v": 1}}}
    reply = [{"result": {"data": {"json": <value>}}} | {"error": {"json": {"message", "code"}}}]

superjson only adds type tags (dates arrive as ISO strings in ``json``), so reading
``json`` is enough.

Requests: the spot page makes five queries, and three of them are not per spot
(breaking heights cover every spot, overrides cover every spot id, the banner covers the
region). So the first spot's request is the page's own five-query batch, and every other
spot asks only for its own timeline and spot forecast, borrowing the shared three. That is
one GET per spot, nothing asked twice, all in parallel. A spot whose own request fails
loses only its own report. If the first request fails, the other spots are built without
the shared pieces (their call then comes from their own data) and say so in a warning.

Models: every timeline row carries both GFS-Wave ("gfs*" fields) and ECMWF ("ecmwf*")
numbers; the site's toggle only switches which it reads. So one batch yields both:
``report.models["us"]`` and ``report.models["euro"]`` hold each model's Week Ahead and
hourly rows, while ``report.days`` and ``report.hourly`` follow the site's default pick.

Hostile input: a reply about a different spot id than the one asked for is ignored, never
shown under the wrong spot's name. Every number passes a plausibility limit by field name
(999 mph, negative heights, and NaN become missing fields) and every string is cleaned and
clamped before use.
"""

from __future__ import annotations

import json
import re
import urllib.parse
from collections.abc import Mapping, Sequence
from concurrent.futures import Future, ThreadPoolExecutor
from dataclasses import dataclass, field
from datetime import datetime, timedelta
from typing import Any, Final

from lifeboard.common.http import Fetcher
from lifeboard.widgets.surf.config import ModelVariant, Spot
from lifeboard.widgets.surf.models import (
    Call,
    DayOutlook,
    HalfDayOutlook,
    ModelForecast,
    SourceMeta,
    SurfHour,
    SurfNow,
    SurfReport,
    SwellComponent,
    SwellRole,
    TideExtreme,
    TideType,
    WindReading,
)
from lifeboard.widgets.surf.sources._units import (
    LIMITS,
    Quantity,
    as_number,
    clean_text,
    parse_instant,
    within,
)
from lifeboard.widgets.surf.sources.nycsurfco_week import (
    HalfDay,
    ModelKey,
    Row,
    WeekDay,
    breaking_ft_for,
    build_week_ahead,
    choose_model,
    degrees_for_compass,
    has_model_data,
    height_label,
    num,
    parse_height_label,
    rating_for,
    rating_for_score,
    row_time,
    score_for,
    text,
    to_call,
    wind_for,
)

BASE_URL = "https://www.nycsurfco.com"
# Region whose forecaster banner applies to the Rockaways.
BANNER_REGION = "south-shore"
TIMELINE_HOURS = 240
TIMELINE_LOOKBACK_HOURS = 24
# Per-model hourly rows kept; the best-window search only looks at today and tomorrow.
MODEL_HOURLY_HOURS = 72
# Site coordinates for Rockaway, used for the daylight filter when a reply has no spot record.
_FALLBACK_LAT = 40.5834
_FALLBACK_LNG = -73.8168

# The site's key for each wave model variant.
MODEL_KEYS: Final[dict[ModelVariant, ModelKey]] = {"euro": "euro", "us": "gfs"}

# ---------- tRPC batch protocol ----------

_VOID: Final = object()
_VOID_INPUT = {"json": None, "meta": {"values": ["undefined"], "v": 1}}


@dataclass(frozen=True)
class ProcedureCall:
    path: str
    input: Any = _VOID
    """The procedure's input; left unset for a void-input procedure."""


@dataclass(frozen=True)
class ProcedureResult:
    """One procedure's outcome in a batch: ``data`` when ``error`` is ``None``."""

    data: Any = None
    error: str | None = None

    @property
    def ok(self) -> bool:
        return self.error is None


def build_batch_url(base_url: str, calls: Sequence[ProcedureCall]) -> str:
    """The GET URL for one tRPC batch, encoded the way the site's own client does it."""
    batch_input = {
        str(i): _VOID_INPUT if c.input is _VOID else {"json": c.input} for i, c in enumerate(calls)
    }
    encoded = urllib.parse.quote(json.dumps(batch_input, separators=(",", ":")), safe="-_.!~*'()")
    paths = ",".join(c.path for c in calls)
    return f"{base_url.rstrip('/')}/api/trpc/{paths}?batch=1&input={encoded}"


def parse_batch_response(body: Any, calls: Sequence[ProcedureCall]) -> list[ProcedureResult]:
    """Splits a batch reply into one result per call, in call order.

    Malformed entries become errors rather than exceptions, so one broken procedure never
    hides the others.
    """
    if not isinstance(body, list):
        return [ProcedureResult(error="batch reply is not an array") for _ in calls]
    results: list[ProcedureResult] = []
    for i, call in enumerate(calls):
        entry = body[i] if i < len(body) else None
        if not isinstance(entry, dict):
            results.append(ProcedureResult(error=f"{call.path}: missing from batch reply"))
            continue
        if entry.get("error"):
            results.append(ProcedureResult(error=_trpc_error(call.path, entry["error"])))
            continue
        result = entry.get("result")
        data = result.get("data") if isinstance(result, dict) else None
        if not isinstance(data, dict) or "json" not in data:
            results.append(ProcedureResult(error=f"{call.path}: reply has no result.data.json"))
            continue
        results.append(ProcedureResult(data=data["json"]))
    return results


def _trpc_error(path: str, error: Any) -> str:
    shape = error.get("json") if isinstance(error, dict) else None
    shape = shape if isinstance(shape, dict) else {}
    data = shape.get("data") if isinstance(shape.get("data"), dict) else {}
    code = data.get("code") or shape.get("code") or "error"
    message = clean_text(shape.get("message"), 200) or ""
    return clean_text(f"{path}: {code} {message}", 300) or path


# ---------- Queries ----------

# Pieces asked once per spot, and pieces whose answer covers every spot.
_SPOT_PIECES: Final = ("timeline", "forSpot")
_SHARED_PIECES: Final = ("breaking", "overrides", "banner")


def spot_calls(site_spot_id: int) -> dict[str, ProcedureCall]:
    """The two per-spot queries."""
    return {
        "timeline": ProcedureCall(
            "forecasts.getTimeline",
            {
                "spotId": site_spot_id,
                "hours": TIMELINE_HOURS,
                "lookbackHours": TIMELINE_LOOKBACK_HOURS,
            },
        ),
        "forSpot": ProcedureCall("forecasts.getForSpot", {"spotId": site_spot_id}),
    }


def page_calls(site_spot_id: int, region: str = BANNER_REGION) -> dict[str, ProcedureCall]:
    """The spot page's five queries, in the page's order."""
    own = spot_calls(site_spot_id)
    return {
        "timeline": own["timeline"],
        "breaking": ProcedureCall("buoy.getBreakingHeightsForSpots"),
        "forSpot": own["forSpot"],
        "overrides": ProcedureCall("forecasts.getSpotOverrides"),
        "banner": ProcedureCall("forecasts.getBannerOverride", {"region": region}),
    }


@dataclass(frozen=True)
class _BatchReply:
    url: str
    results: dict[str, ProcedureResult]


def _request(fetcher: Fetcher, calls: Mapping[str, ProcedureCall]) -> _BatchReply:
    keys = list(calls)
    ordered = [calls[k] for k in keys]
    url = build_batch_url(BASE_URL, ordered)
    parsed = parse_batch_response(fetcher.get_json(url), ordered)
    return _BatchReply(url, dict(zip(keys, parsed, strict=True)))


# ---------- Fetch ----------


@dataclass(frozen=True)
class NycSurfCoResult:
    """Per-spot outcome, keyed by ``Spot.id``. Every requested spot is in exactly one map."""

    reports: dict[str, SurfReport] = field(default_factory=dict)
    errors: dict[str, Exception] = field(default_factory=dict)


def fetch_nycsurfco(fetcher: Fetcher, spots: Sequence[Spot], now: datetime) -> NycSurfCoResult:
    """Fetches and builds one report per spot, failing per spot.

    The first spot with NYC Surf Co identifiers carries the shared queries. A spot without
    identifiers gets a ``ValueError``; a spot whose request fails gets that error; a spot
    whose reply has nothing usable gets a ``ValueError``.
    """
    reports: dict[str, SurfReport] = {}
    errors: dict[str, Exception] = {}
    covered: list[Spot] = []
    for spot in dict.fromkeys(spots):
        if spot.nycsurfco is None:
            errors[spot.id] = ValueError(f"nycsurfco: spot {spot.id!r} has no NYC Surf Co id")
        elif all(s.id != spot.id for s in covered):
            covered.append(spot)
    if not covered:
        return NycSurfCoResult(reports, errors)

    lead, *rest = covered
    assert lead.nycsurfco is not None
    lead_calls = page_calls(lead.nycsurfco.spot_id)
    with ThreadPoolExecutor(max_workers=len(covered)) as pool:
        lead_future = pool.submit(_request, fetcher, lead_calls)
        own_futures: dict[str, Future[_BatchReply]] = {}
        for spot in rest:
            assert spot.nycsurfco is not None
            own_futures[spot.id] = pool.submit(
                _request, fetcher, spot_calls(spot.nycsurfco.spot_id)
            )

        lead_reply: _BatchReply | None = None
        try:
            lead_reply = lead_future.result()
            reports[lead.id] = build_report(
                lead_reply.results, spot=lead, now=now, urls=[lead_reply.url]
            )
        except Exception as exc:  # noqa: BLE001 - a spot's failure is reported, not raised
            errors[lead.id] = exc

        if lead_reply is not None:
            shared = {k: lead_reply.results[k] for k in _SHARED_PIECES}
        else:
            reason = f"shared request failed: {_describe(lead_future.exception())}"
            shared = {
                k: ProcedureResult(error=f"{lead_calls[k].path}: not fetched ({reason})")
                for k in _SHARED_PIECES
            }
        for spot in rest:
            try:
                own = own_futures[spot.id].result()
                urls = [own.url, lead_reply.url] if lead_reply else [own.url]
                reports[spot.id] = build_report(
                    {**own.results, **shared}, spot=spot, now=now, urls=urls
                )
            except Exception as exc:  # noqa: BLE001
                errors[spot.id] = exc
    return NycSurfCoResult(reports, errors)


def _describe(exc: BaseException | None) -> str:
    return f"{type(exc).__name__}: {exc}" if exc else "no reply"


# ---------- Build (pure) ----------


def build_report(
    results: Mapping[str, ProcedureResult], *, spot: Spot, now: datetime, urls: Sequence[str]
) -> SurfReport:
    """Turns the per-procedure results for one spot into a ``SurfReport``.

    Every piece fails on its own and adds a warning. Raises ``ValueError`` only when no
    piece yielded anything usable (no current call or conditions, and no Week Ahead).
    """
    if spot.nycsurfco is None:
        raise ValueError(f"nycsurfco: spot {spot.id!r} has no NYC Surf Co id")
    site_id = spot.nycsurfco.spot_id
    site_name = spot.nycsurfco.name
    warnings: list[str] = []

    def take(key: str, what: str, *, null_ok: bool = False) -> dict[str, Any] | None:
        result = results.get(key)
        if result is None or not result.ok:
            warnings.append(result.error if result and result.error else f"{what}: not fetched")
            return None
        if not isinstance(result.data, dict):
            if result.data is not None:
                warnings.append(f"{what}: unexpected shape")
            elif not null_ok:
                warnings.append(f"{what}: empty reply")
            return None
        return result.data

    raw_timeline = take("timeline", "forecasts.getTimeline")
    if raw_timeline is not None and not isinstance(raw_timeline.get("timeline"), list):
        warnings.append("forecasts.getTimeline: unexpected shape")
        raw_timeline = None
    timeline = _own_spot(
        _sane_timeline(raw_timeline, warnings), site_id, "forecasts.getTimeline", warnings
    )
    breaking_all = take("breaking", "buoy.getBreakingHeightsForSpots")
    for_spot = _own_spot(
        _sane_for_spot(take("forSpot", "forecasts.getForSpot")),
        site_id,
        "forecasts.getForSpot",
        warnings,
    )
    overrides = take("overrides", "forecasts.getSpotOverrides")
    banner = _sane_flat(take("banner", "forecasts.getBannerOverride", null_ok=True), 200)

    timeline_spot = _record(timeline.get("spot")) if timeline else None
    if timeline_spot and timeline_spot.get("name") not in (None, site_name):
        warnings.append(f'timeline is for "{timeline_spot["name"]}", expected "{site_name}"')
    breaking = _sane_breaking(breaking_all.get(site_name) if breaking_all else None)
    if breaking_all is not None and breaking is None:
        warnings.append(f'buoy.getBreakingHeightsForSpots has no "{site_name}"')

    override = _sane_flat(overrides.get(str(site_id)) if overrides else None, 200)
    if override and _is_expired(override.get("expiresAt"), now):
        override = None
    banner_note = _banner_text(banner) if banner else None
    if banner and _is_expired(banner.get("expiresAt"), now):
        banner_note = None
    forecast = _record(for_spot.get("forecast")) if for_spot else None

    rows: list[Row] = timeline["timeline"] if timeline else []
    current = _current_row(rows, now)
    tracking_line = _tracking_line(timeline)
    surf_now = _build_now(override, breaking, current, forecast, tracking_line, warnings)

    hourly: tuple[SurfHour, ...] = ()
    days: tuple[DayOutlook, ...] = ()
    models: dict[ModelVariant, ModelForecast] = {}
    extremes: tuple[TideExtreme, ...] = ()
    if timeline:
        model = choose_model(timeline)
        lat = _coord(timeline_spot.get("latitude") if timeline_spot else None, 90, _FALLBACK_LAT)
        lng = _coord(timeline_spot.get("longitude") if timeline_spot else None, 180, _FALLBACK_LNG)
        upcoming = [p for p in rows if row_time(p) >= now - timedelta(hours=1)]

        def for_model(key: ModelKey, warn: list[str]) -> ModelForecast:
            week = build_week_ahead(rows, now=now, lat=lat, lng=lng, model=key)
            return ModelForecast(
                hourly=tuple(_surf_hour(p, key) for p in upcoming),
                days=_week_to_days(week, warn),
            )

        picked = for_model(model, warnings)
        hourly, days = picked.hourly, picked.days
        if not days:
            warnings.append("week ahead: no days with forecast rows")
        horizon = now + timedelta(hours=MODEL_HOURLY_HOURS)
        for variant, key in MODEL_KEYS.items():
            if not any(has_model_data(p, key) for p in rows):
                warnings.append(f"{variant} model ({key}): no timeline rows")
                continue
            own: list[str] = []
            forecast_for_model = picked if key == model else for_model(key, own)
            # The default model's warnings are already in; the other model's get a prefix.
            warnings.extend(f"{variant} model: {w}" for w in own)
            model_hourly = tuple(h for h in forecast_for_model.hourly if h.time <= horizon)
            if forecast_for_model.days or model_hourly:
                models[variant] = ModelForecast(hourly=model_hourly, days=forecast_for_model.days)
        extremes = _tide_extremes(timeline.get("todaysTides"))

    if surf_now is None and not days:
        raise ValueError(f"nycsurfco: no usable data ({'; '.join(warnings) or 'empty reply'})")

    return SurfReport(
        meta=SourceMeta(
            source=f"nycsurfco-{spot.id}",
            fetched_at=now,
            urls=tuple(urls),
            warnings=tuple(warnings),
        ),
        spot_id=spot.id,
        now=surf_now,
        hourly=hourly,
        days=days,
        tide_extremes=extremes,
        forecaster_note=banner_note or tracking_line,
        models=models,
    )


def _build_now(
    override: Row | None,
    breaking: Row | None,
    current: Row | None,
    forecast: Row | None,
    note: str | None,
    warnings: list[str],
) -> SurfNow | None:
    """The "Current Conditions" block, using the site's precedence for each field."""
    score = next(
        (
            s
            for s in (
                _num_of(override, "score"),
                _num_of(breaking, "score"),
                _num_of(current, "quality_score"),
                _num_of(forecast, "qualityScore"),
            )
            if s is not None
        ),
        None,
    )
    rating = rating_for_score(score) if score is not None else None
    if rating is None:
        warnings.append("now: no score for the current call")

    tenths = _num_of(forecast, "waveHeightTenthsFt")
    height = next(
        (
            h
            for h in (
                _num_of(override, "waveHeightFt"),
                _num_of(breaking, "height"),
                _num_of(current, "breakingWaveHeightFt"),
                tenths / 10 if tenths is not None else None,
            )
            if h is not None
        ),
        None,
    )
    as_of = parse_instant((current or {}).get("forecastTimestamp")) or parse_instant(
        (forecast or {}).get("createdAt")
    )
    partitions = (breaking or {}).get("partitions")
    swells = _partitions_to_swells(partitions) if isinstance(partitions, list) else ()
    if not swells and current:
        swells = _swells(
            current,
            ("waveHeightFt", "wavePeriodSec", "waveDirectionDeg"),
            ("secondarySwellHeightFt", "secondarySwellPeriodS", "secondarySwellDirectionDeg"),
            ("windWaveHeightFt", "windWavePeriodS", "windWaveDirectionDeg"),
        )
    wind = _reading(
        _num_of(current, "windSpeedMph"),
        _num_of(current, "windGustsMph"),
        _num_of(current, "windDirectionDeg"),
    ) or _reading(_num_of(forecast, "windSpeedMph"), None, _num_of(forecast, "windDirectionDeg"))
    surf_now = SurfNow(
        as_of=as_of,
        surf=parse_height_label(height_label(height)) if height is not None else None,
        call=to_call(rating),
        native_rating=rating,
        note=note,
        swells=swells,
        wind=wind,
        water_f=_num_of(current, "waterTempF"),
        air_f=_num_of(current, "airTempF"),
    )
    return None if surf_now == SurfNow() else surf_now


def _surf_hour(p: Row, model: ModelKey) -> SurfHour:
    ft = breaking_ft_for(p, model)
    wind = wind_for(p, model)
    score = score_for(p, model)
    prefix = "ecmwf" if model == "euro" else "gfs"
    return SurfHour(
        time=row_time(p),
        surf=parse_height_label(height_label(ft)) if ft is not None else None,
        swells=_swells(
            p,
            (
                f"{prefix}PrimarySwellHeightFt",
                f"{prefix}PrimarySwellPeriodS",
                f"{prefix}PrimarySwellDirectionDeg",
            ),
            (
                f"{prefix}SecondarySwellHeightFt",
                f"{prefix}SecondarySwellPeriodS",
                f"{prefix}SecondarySwellDirectionDeg",
            ),
            (
                f"{prefix}WindWaveHeightFt",
                f"{prefix}WindWavePeriodS",
                f"{prefix}WindWaveDirectionDeg",
            ),
        ),  # fmt: skip
        wind=_reading(wind.speed_mph, wind.gusts_mph, wind.direction_deg),
        native_rating=rating_for(p, model),
        call=to_call(rating_for_score(score)) if score is not None else None,
    )


_ROLES: Final[tuple[SwellRole, ...]] = ("PRIMARY", "SECONDARY", "WIND WAVE")
_PARTITION_ROLES: Final[dict[str, SwellRole]] = {"primary": "PRIMARY", "secondary": "SECONDARY"}
_TIDE_TYPES: Final[dict[str, TideType]] = {"H": "HI", "L": "LO"}


def _swells(p: Row, *fields: tuple[str, str, str]) -> tuple[SwellComponent, ...]:
    """Swell rows from (height, period, direction) field names, one per role in order."""
    out: list[SwellComponent] = []
    for role, (h_key, t_key, d_key) in zip(_ROLES, fields, strict=True):
        h, t, d = num(p, h_key), num(p, t_key), num(p, d_key)
        if h is not None and t is not None and d is not None:
            out.append(SwellComponent(height_ft=h, period_s=t, from_deg=d, role=role))
    return tuple(out)


def _partitions_to_swells(parts: Sequence[Any]) -> tuple[SwellComponent, ...]:
    """Buoy spectral partitions as the site classifies them.

    "primary" and "secondary" keep their role, and the largest remaining partition becomes
    the wind wave. Land-shadowed ("blocked") partitions are dropped.
    """
    usable = [
        p
        for p in parts
        if isinstance(p, dict)
        and p.get("blocked") is not True
        and all(num(p, k) is not None for k in ("heightFt", "periodSec", "directionDeg"))
    ]
    others = [p for p in usable if p.get("role") not in _PARTITION_ROLES]
    wind_wave = max(others, key=lambda p: p["heightFt"], default=None)
    ranked: list[tuple[int, SwellComponent]] = []
    for p in usable:
        role = _PARTITION_ROLES.get(str(p.get("role")))
        if role is None and p is wind_wave:
            role = "WIND WAVE"
        if role is not None:
            swell = SwellComponent(p["heightFt"], p["periodSec"], p["directionDeg"], role)
            ranked.append((_ROLES.index(role), swell))
    return tuple(swell for _, swell in sorted(ranked, key=lambda item: item[0]))


def _week_to_days(week: Sequence[WeekDay], warnings: list[str]) -> tuple[DayOutlook, ...]:
    days: list[DayOutlook] = []
    empty: list[str] = []
    for d in week:
        am = _to_half("AM", d.am, warnings, d)
        pm = _to_half("PM", d.pm, warnings, d)
        if am is None and pm is None:
            empty.append(d.date.isoformat())
        else:
            days.append(DayOutlook(date=d.date, am=am, pm=pm))
    if empty:
        warnings.append(f"week ahead: no AM/PM rows for {', '.join(empty)}")
    return tuple(days)


def _to_half(
    period: str, half: HalfDay, warnings: list[str], day: WeekDay
) -> HalfDayOutlook | None:
    """One AM/PM row, present only when the site would print it (it needs a height)."""
    row = half.row
    if row is None or row.height_label is None:
        return None
    wind = None
    if row.wind_mph is not None and row.wind_compass is not None:
        from_deg = degrees_for_compass(row.wind_compass)
        if from_deg is not None:
            wind = WindReading(mph=row.wind_mph, from_deg=from_deg)
    label = half.verdict.label
    call: Call | None = to_call(label)
    if label and call is None:
        warnings.append(f'week ahead {day.date.isoformat()} {period}: unknown call "{label}"')
    return HalfDayOutlook(
        period="AM" if period == "AM" else "PM",
        surf=parse_height_label(row.height_label),
        wind=wind,
        call=call,
        native_rating=label,
    )


def _tide_extremes(raw: Any) -> tuple[TideExtreme, ...]:
    out: list[TideExtreme] = []
    for t in raw if isinstance(raw, list) else ():
        if not isinstance(t, dict):
            continue
        kind = _TIDE_TYPES.get(str(t.get("type")))
        height = within(t.get("heightFt"), "tide_ft")
        when = parse_instant(t.get("time"))
        if kind is not None and height is not None and when is not None:
            out.append(TideExtreme(time=when, height_ft=height, type=kind))
    return tuple(out)


# ---------- Helpers ----------


def _record(value: Any) -> dict[str, Any] | None:
    return value if isinstance(value, dict) else None


def _num_of(row: Row | None, key: str) -> float | None:
    return num(row, key) if row else None


def _reading(mph: float | None, gust: float | None, from_deg: float | None) -> WindReading | None:
    if mph is None or from_deg is None:
        return None
    return WindReading(mph=mph, from_deg=from_deg, gust_mph=gust)


def _own_spot(
    reply: dict[str, Any] | None, site_spot_id: int, what: str, warnings: list[str]
) -> dict[str, Any] | None:
    """The reply, unless its spot record names a different site spot id (then a warning)."""
    spot = _record(reply.get("spot")) if reply else None
    reply_id = spot.get("id") if spot else None
    if as_number(reply_id) is None or reply_id == site_spot_id:
        return reply
    warnings.append(f"{what}: reply is for spot {reply_id:g}, expected {site_spot_id}; ignored")
    return None


def _coord(value: Any, limit: float, fallback: float) -> float:
    """A latitude or longitude the API sends as a string, or ``fallback`` when unusable."""
    try:
        parsed = float(str(value).strip())
    except ValueError:
        return fallback
    return parsed if as_number(parsed) is not None and abs(parsed) <= limit else fallback


def _is_expired(expires_at: Any, now: datetime) -> bool:
    when = parse_instant(expires_at)
    return when is not None and when <= now


def _banner_text(banner: Row) -> str | None:
    parts = [
        p for k in ("statusWord", "description", "detail") if (p := clean_text(banner.get(k), 160))
    ]
    return clean_text(" — ".join(parts), 400) if parts else None


def _tracking_line(timeline: Row | None) -> str | None:
    tracking = _record(timeline.get("modelTracking")) if timeline else None
    return text(tracking, "line") if tracking else None


def _current_row(rows: Sequence[Row], now: datetime) -> Row | None:
    """The site's "current" row: the latest timeline row at most an hour old."""
    best: Row | None = None
    for p in rows:
        when = row_time(p)
        if now - timedelta(hours=1) <= when <= now and (best is None or when > row_time(best)):
            best = p
    return best


# ---------- Sanitizing ----------

# Number rules by field-name suffix (case-insensitive), first match wins.
_NUMBER_RULES: Final[tuple[tuple[re.Pattern[str], Quantity | None], ...]] = tuple(
    (re.compile(pattern, re.IGNORECASE), quantity)
    for pattern, quantity in (
        (r"^tideheightft$", "tide_ft"),
        (r"(height|heightft|heightmodelft|setstoft)$", "wave_ft"),
        (r"(periods|periodsec|period)$", "period_s"),
        (r"(directiondeg|direction)$", "deg"),
        (r"gustsmph$", "gust_mph"),
        (r"speedmph$", "wind_mph"),
        (r"watertempf$", "water_f"),
        (r"tempf$", "air_f"),
        (r"score$", "score"),
    )
)
_TENTHS_FT = re.compile(r"tenthsft$", re.IGNORECASE)


def _sane_number(key: str, value: float) -> float | None:
    if _TENTHS_FT.search(key):
        tenths = as_number(value)
        return tenths if tenths is not None and 0 <= tenths <= LIMITS["wave_ft"][1] * 10 else None
    for pattern, quantity in _NUMBER_RULES:
        if pattern.search(key):
            return within(value, quantity) if quantity else None
    return as_number(value)


def _sane_flat(record: Any, max_text: int = 80) -> dict[str, Any] | None:
    """A copy of a flat API record with every number checked by field name and every string
    cleaned and clamped. Nested values are dropped."""
    if not isinstance(record, dict):
        return None
    out: dict[str, Any] = {}
    for key, value in record.items():
        if isinstance(value, bool) or value is None:
            out[key] = value
        elif isinstance(value, int | float):
            out[key] = _sane_number(key, value)
        elif isinstance(value, str):
            out[key] = clean_text(value, max_text)
    return out


def _sane_timeline(raw: dict[str, Any] | None, warnings: list[str]) -> dict[str, Any] | None:
    if raw is None:
        return None
    rows: list[Row] = []
    dropped = 0
    for p in raw["timeline"]:
        if isinstance(p, dict) and parse_instant(p.get("forecastTimestamp")) is not None:
            rows.append(_sane_flat(p) or {})
        else:
            dropped += 1
    if dropped:
        warnings.append(
            f"forecasts.getTimeline: dropped {dropped} row(s) without a valid forecastTimestamp"
        )
    recommended = _record(raw.get("recommendedModel")) or {}
    tracking = _record(raw.get("modelTracking"))
    coverage, points = raw.get("gfsCoverageHours"), raw.get("gfsPointCount")
    return {
        "timeline": rows,
        "spot": _sane_flat(raw.get("spot")),
        "todaysTides": raw.get("todaysTides"),
        "recommendedModel": {"model": clean_text(recommended.get("model"), 16)},
        "modelTracking": {"line": clean_text(tracking.get("line"), 200)} if tracking else None,
        "gfsStatus": clean_text(raw.get("gfsStatus"), 40),
        "gfsCoverageHours": coverage if as_number(coverage) is not None else None,
        "gfsPointCount": points if as_number(points) is not None else None,
    }


def _sane_breaking(raw: Any) -> dict[str, Any] | None:
    out = _sane_flat(raw)
    if out is not None and isinstance(raw.get("partitions"), list):
        out["partitions"] = [_sane_flat(p, 120) for p in raw["partitions"] if isinstance(p, dict)]
    return out


def _sane_for_spot(raw: dict[str, Any] | None) -> dict[str, Any] | None:
    if raw is None:
        return None
    return {"forecast": _sane_flat(raw.get("forecast")), "spot": _sane_flat(raw.get("spot"))}
