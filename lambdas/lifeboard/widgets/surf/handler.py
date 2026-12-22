"""Surf widget: publishes conditions, tides, and a short outlook for the configured spots.

Each run fetches every source in parallel under one overall deadline, so a slow or
failing source costs only its own section, never the whole payload:

- NDBC buoy, NWS observation and hourly forecast, and NOAA CO-OPS tides (shared by every
  spot).
- Open-Meteo marine and weather forecast, once per distinct grid point.
- NYC Surf Co for every spot it covers, and Surfline for spots with a Surfline id (off
  unless ``SURFLINE_ENABLED=true``; its API sits behind bot protection).
- Sun times, computed locally for today and tomorrow.

NYC Surf Co and Surfline are third-party sites, so their requests are capped per hour
across runs (``config.REQUEST_LIMITS``, enforced by ``lifeboard.common.ratelimit``). A
run that would exceed a cap skips that source, which then fails like any other source
and is carried forward.

``reduce.build_data`` turns the results into the published document. It also receives
the previous payload, so a section whose every source failed this run can be carried
forward (marked stale) rather than dropped. Widgets may read only their own payload, so
that previous payload is the only cache there is.
"""

from __future__ import annotations

import json
import logging
import os
import re
import time
from collections.abc import Callable, Collection, Iterable, Mapping, Sequence
from concurrent.futures import Future, ThreadPoolExecutor, wait
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from typing import Any, cast

from lifeboard.common.contract import WidgetPayload
from lifeboard.common.http import Fetcher, HttpClient
from lifeboard.common.ratelimit import (
    Allocation,
    Demand,
    MeteredFetcher,
    RateLimitedError,
    RequestBudget,
)
from lifeboard.common.secrets import MissingSecretError, get_secret
from lifeboard.common.storage import (
    BlobStore,
    read_widget_payload,
    store_from_env,
    write_widget_payload,
)
from lifeboard.widgets.surf import reduce
from lifeboard.widgets.surf.config import (
    DEFAULT_SPOT,
    REQUEST_LIMITS,
    SOURCE_TZ,
    SPOTS,
    LatLon,
    Spot,
)
from lifeboard.widgets.surf.models import (
    CoopsTidePredictions,
    NdbcBuoyObservation,
    NwsHourlyForecast,
    NwsObservation,
    OpenMeteoForecast,
    SourceBundle,
    SpotSources,
    SurfReport,
)
from lifeboard.widgets.surf.payload import SurfData
from lifeboard.widgets.surf.sources import coops, ndbc, nws, nycsurfco, open_meteo, sun, surfline

WIDGET_NAME = "surf"

logger = logging.getLogger(__name__)
logger.setLevel(logging.INFO)

SURFLINE_ENABLED_ENV_VAR = "SURFLINE_ENABLED"
SURFLINE_TOKEN_SECRET = "surfline-access-token"
_TRUTHY = frozenset({"true", "1", "yes", "on"})

# Overall time allowed for fetching. The Lambda timeout (infra/lifeboard_stack.py) is
# set above this, leaving room to read the previous payload, reduce, and publish. When
# Lambda reports less time remaining than that, the deadline shrinks to match.
FETCH_DEADLINE_S = 40.0
PUBLISH_RESERVE_S = 10.0
MIN_FETCH_DEADLINE_S = 1.0

# Keeps one failure message to a single readable log line.
_MAX_FAILURE_CHARS = 240
# Token-like query parameters, scrubbed from failure messages because HTTP errors quote
# the request URL.
_TOKEN_QUERY_PARAM = re.compile(r"(?i)((?:access_?)?token=)[^&\s]+")

# Task key for the single NYC Surf Co request that covers every spot; its result fans out
# into one ``nycsurfco-<spot id>`` source per spot.
_NYCSURFCO_TASK = "nycsurfco"


# ---------- Configuration ----------


def surfline_enabled(env: Mapping[str, str]) -> bool:
    """True when ``SURFLINE_ENABLED`` is ``true``, ``1``, ``yes`` or ``on`` (any case)."""
    return env.get(SURFLINE_ENABLED_ENV_VAR, "").strip().lower() in _TRUTHY


def fetch_deadline_s(remaining_ms: int | None) -> float:
    """Seconds to allow for fetching, given the invocation's remaining time if known."""
    if remaining_ms is None:
        return FETCH_DEADLINE_S
    available = remaining_ms / 1000 - PUBLISH_RESERVE_S
    return max(MIN_FETCH_DEADLINE_S, min(FETCH_DEADLINE_S, available))


# ---------- Source plan ----------


def nycsurfco_source(spot: Spot) -> str:
    return f"nycsurfco-{spot.id}"


def surfline_source(spot: Spot) -> str:
    return f"surfline-{spot.id}"


@dataclass(frozen=True)
class OpenMeteoPoint:
    """One Open-Meteo request and the spots that share its result."""

    source: str
    point: LatLon
    spot_ids: tuple[str, ...]


@dataclass(frozen=True)
class SourcePlan:
    """Which requests one run makes.

    Attributes:
        nycsurfco_spots: Spots NYC Surf Co covers, fetched together in one task.
        surfline_spots: Spots with a Surfline id, when Surfline is enabled.
        open_meteo: One entry per distinct Open-Meteo point.
        disabled: Source names switched off by configuration.
    """

    nycsurfco_spots: tuple[Spot, ...]
    surfline_spots: tuple[Spot, ...]
    open_meteo: tuple[OpenMeteoPoint, ...]
    disabled: tuple[str, ...]


def plan_sources(spots: Sequence[Spot], *, surfline_on: bool) -> SourcePlan:
    """Decide which per-spot requests to make. Pure, so it can be tested without I/O.

    Spots that share an Open-Meteo point share one request. That request is named
    ``open-meteo`` when there is a single point, which is the common case; with several,
    each is named after the first spot it serves so their failures stay distinguishable.
    """
    points: dict[LatLon, list[str]] = {}
    for spot in spots:
        points.setdefault(spot.open_meteo, []).append(spot.id)
    open_meteo_points = tuple(
        OpenMeteoPoint(
            source="open-meteo" if len(points) == 1 else f"open-meteo-{spot_ids[0]}",
            point=point,
            spot_ids=tuple(spot_ids),
        )
        for point, spot_ids in points.items()
    )

    with_surfline = tuple(spot for spot in spots if spot.surfline_spot_id)
    return SourcePlan(
        nycsurfco_spots=tuple(spot for spot in spots if spot.nycsurfco is not None),
        surfline_spots=with_surfline if surfline_on else (),
        open_meteo=open_meteo_points,
        disabled=() if surfline_on else tuple(surfline_source(spot) for spot in with_surfline),
    )


def plan_demands(plan: SourcePlan) -> dict[str, Demand]:
    """The HTTP requests each third-party task will make, keyed like ``build_tasks``.

    NYC Surf Co sends one batched request per spot; Surfline one request per endpoint per
    spot. Uncapped sources are left out.
    """
    demands: dict[str, Demand] = {}
    if plan.nycsurfco_spots:
        demands[_NYCSURFCO_TASK] = Demand("nycsurfco", len(plan.nycsurfco_spots))
    for spot in plan.surfline_spots:
        demands[surfline_source(spot)] = Demand("surfline", len(surfline.ENDPOINTS))
    return demands


def metered_fetchers(
    allocation: Allocation, demands: Mapping[str, Demand]
) -> dict[str, MeteredFetcher]:
    """One request-counting fetcher per granted task.

    Each wraps a client that never retries, so every call is one request on the wire and
    a refused or failing site is left alone until the next run.
    """
    client = HttpClient(retries=0)
    return {
        task: MeteredFetcher(client, granted, demands[task].source)
        for task, granted in allocation.granted.items()
        if task in demands
    }


# ---------- Fetching ----------


class FetchDeadlineError(TimeoutError):
    """A source did not finish within the run's fetch deadline."""


def build_tasks(
    plan: SourcePlan,
    fetcher: Fetcher,
    now: datetime,
    *,
    surfline_token: str | None,
    fetchers: Mapping[str, Fetcher] | None = None,
    skip: Collection[str] = (),
) -> dict[str, Callable[[], object]]:
    """One zero-argument callable per request, keyed by source name (or task key).

    ``fetchers`` overrides the fetcher for individual tasks (the metered ones), and tasks
    named in ``skip`` are left out.
    """
    own = fetchers or {}

    def via(task: str) -> Fetcher:
        return own.get(task, fetcher)

    tasks: dict[str, Callable[[], object]] = {
        "ndbc": lambda: ndbc.fetch_buoy(fetcher, now),
        "nws-obs": lambda: nws.fetch_observation(fetcher, now),
        "nws-hourly": lambda: nws.fetch_hourly(fetcher, now),
        "coops": lambda: coops.fetch_tides(fetcher, now),
    }
    for entry in plan.open_meteo:
        tasks[entry.source] = lambda p=entry.point: open_meteo.fetch_forecast(fetcher, now, p)
    if plan.nycsurfco_spots:
        tasks[_NYCSURFCO_TASK] = lambda: nycsurfco.fetch_nycsurfco(
            via(_NYCSURFCO_TASK), plan.nycsurfco_spots, now
        )
    for spot in plan.surfline_spots:
        tasks[surfline_source(spot)] = lambda s=spot: surfline.fetch_surfline(
            via(surfline_source(s)), s, now, access_token=surfline_token
        )
    return {key: task for key, task in tasks.items() if key not in skip}


def run_parallel(
    tasks: Mapping[str, Callable[[], object]], deadline_s: float
) -> tuple[dict[str, object], dict[str, BaseException]]:
    """Run every task on its own thread and wait at most ``deadline_s`` for all of them.

    Returns results and errors keyed like ``tasks``. A task still running at the deadline
    is reported as a ``FetchDeadlineError``. Its thread cannot be interrupted, so it is
    abandoned rather than joined; the HTTP client's per-request timeout bounds how long
    it can linger.
    """
    if not tasks:
        return {}, {}
    executor = ThreadPoolExecutor(max_workers=len(tasks), thread_name_prefix="surf-source")
    try:
        futures: dict[Future[object], str] = {executor.submit(fn): key for key, fn in tasks.items()}
        done, not_done = wait(futures, timeout=deadline_s)
    finally:
        executor.shutdown(wait=False, cancel_futures=True)

    results: dict[str, object] = {}
    errors: dict[str, BaseException] = {}
    for future in done:
        key = futures[future]
        error = future.exception()
        if error is None:
            results[key] = future.result()
        else:
            errors[key] = error
    for future in not_done:
        errors[futures[future]] = FetchDeadlineError(f"no response within {deadline_s:.0f} s")
    return results, errors


def describe_failure(error: BaseException, secrets: Iterable[str] = ()) -> str:
    """One line naming the error, with secrets and token query parameters scrubbed."""
    lines = str(error).strip().splitlines()
    text = f"{type(error).__name__}: {lines[0]}" if lines else type(error).__name__
    for secret in secrets:
        if secret:
            text = text.replace(secret, "***")
    text = _TOKEN_QUERY_PARAM.sub(r"\1***", text)
    if len(text) > _MAX_FAILURE_CHARS:
        text = text[: _MAX_FAILURE_CHARS - 1] + "…"
    return text


def assemble_bundle(
    plan: SourcePlan,
    spots: Sequence[Spot],
    results: Mapping[str, object],
    errors: Mapping[str, BaseException],
    *,
    fetched_at: datetime,
    secrets: Collection[str] = (),
) -> SourceBundle:
    """Combine task results into a ``SourceBundle``, recording every failed source."""
    failures = {
        key: describe_failure(error, secrets)
        for key, error in errors.items()
        if key != _NYCSURFCO_TASK
    }

    # NYC Surf Co reports per spot. If the shared request failed outright, every spot it
    # covers failed with that error.
    nsc_reports: dict[str, SurfReport] = {}
    if plan.nycsurfco_spots:
        if _NYCSURFCO_TASK in errors:
            whole = describe_failure(errors[_NYCSURFCO_TASK], secrets)
            for spot in plan.nycsurfco_spots:
                failures[nycsurfco_source(spot)] = whole
        else:
            result = cast(nycsurfco.NycSurfCoResult, results[_NYCSURFCO_TASK])
            for spot in plan.nycsurfco_spots:
                if spot.id in result.reports:
                    nsc_reports[spot.id] = result.reports[spot.id]
                else:
                    error = result.errors.get(spot.id) or LookupError("no report for spot")
                    failures[nycsurfco_source(spot)] = describe_failure(error, secrets)

    forecast_by_spot: dict[str, OpenMeteoForecast] = {}
    for entry in plan.open_meteo:
        forecast = results.get(entry.source)
        if forecast is not None:
            for spot_id in entry.spot_ids:
                forecast_by_spot[spot_id] = cast(OpenMeteoForecast, forecast)

    local_today = fetched_at.astimezone(SOURCE_TZ).date()
    return SourceBundle(
        fetched_at=fetched_at,
        spots={
            spot.id: SpotSources(
                nycsurfco=nsc_reports.get(spot.id),
                surfline=cast(SurfReport | None, results.get(surfline_source(spot))),
                open_meteo=forecast_by_spot.get(spot.id),
            )
            for spot in spots
        },
        buoy=cast(NdbcBuoyObservation | None, results.get("ndbc")),
        nws_obs=cast(NwsObservation | None, results.get("nws-obs")),
        nws_hourly=cast(NwsHourlyForecast | None, results.get("nws-hourly")),
        tides=cast(CoopsTidePredictions | None, results.get("coops")),
        sun_today=sun.sun_times(local_today, DEFAULT_SPOT.location),
        sun_tomorrow=sun.sun_times(local_today + timedelta(days=1), DEFAULT_SPOT.location),
        failures=failures,
    )


# ---------- Storage ----------


def read_previous_data(store: BlobStore) -> SurfData | None:
    """The last published ``data``, or ``None`` if there is none usable.

    Carry-forward is best effort: an unreadable, old-schema, or unreachable previous
    payload is logged and treated as absent so it never blocks publishing fresh data.
    """
    try:
        payload = read_widget_payload(store, WIDGET_NAME)
    except Exception as exc:
        logger.warning("ignoring unusable previous payload: %s", describe_failure(exc))
        return None
    if payload is None or not isinstance(payload.data, dict):
        return None
    return cast(SurfData, payload.data)


def _surfline_token() -> str | None:
    """The optional Surfline access token. Without one, Surfline is called anonymously.

    An unset token is a supported configuration, so it never fails the run. It is still
    logged as a warning because anonymous calls get a shorter forecast.
    """
    try:
        token = get_secret(WIDGET_NAME, SURFLINE_TOKEN_SECRET).strip()
    except MissingSecretError:
        token = ""
    except Exception as exc:
        # An SSM outage or permission problem should cost Surfline its token, not the run.
        logger.warning("could not read Surfline token: %s", type(exc).__name__)
        return None
    if not token:
        logger.warning("no Surfline token configured; calling Surfline anonymously")
        return None
    return token


# ---------- Entry point ----------


def handler(event: dict[str, Any], context: Any) -> dict[str, Any]:
    """Scheduled entry point. Returns the run summary that is also logged.

    Raises whatever ``reduce.build_data`` raises when there is nothing worth publishing,
    leaving the existing payload in place (the renderer marks it stale as it ages) and
    making the failed run visible in Lambda metrics.
    """
    started = time.monotonic()
    now = datetime.now(UTC)

    plan = plan_sources(SPOTS, surfline_on=surfline_enabled(os.environ))
    token = _surfline_token() if plan.surfline_spots else None
    secrets = (token,) if token else ()

    store = store_from_env()
    demands = plan_demands(plan)
    budget = RequestBudget.load(store, WIDGET_NAME, REQUEST_LIMITS, now)
    allocation = budget.reserve(demands)
    metered = metered_fetchers(allocation, demands)

    remaining = getattr(context, "get_remaining_time_in_millis", None)
    deadline = fetch_deadline_s(remaining() if callable(remaining) else None)
    tasks = build_tasks(
        plan,
        HttpClient(),
        now,
        surfline_token=token,
        fetchers=metered,
        skip=allocation.denied.keys(),
    )
    results, errors = run_parallel(tasks, deadline)
    # A task abandoned at the deadline may still be sending, so it keeps its reservation.
    budget.settle(
        {
            task: fetcher.sent
            for task, fetcher in metered.items()
            if not isinstance(errors.get(task), FetchDeadlineError)
        }
    )
    errors.update({task: RateLimitedError(why) for task, why in allocation.denied.items()})
    bundle = assemble_bundle(plan, SPOTS, results, errors, fetched_at=now, secrets=secrets)

    previous = read_previous_data(store)

    def summary(outcome: str, **extra: Any) -> dict[str, Any]:
        return {
            "widget": WIDGET_NAME,
            "outcome": outcome,
            "fetched": sorted(_live_sources(plan, results, bundle)),
            "failures": dict(sorted(bundle.failures.items())),
            "disabled": list(plan.disabled),
            "rate_limited": dict(sorted(allocation.denied.items())),
            "previous": previous is not None,
            "duration_ms": round((time.monotonic() - started) * 1000),
            **extra,
        }

    try:
        data = reduce.build_data(bundle, now, previous, disabled=plan.disabled)
    except Exception as exc:
        logger.error(json.dumps(summary("not-published", error=describe_failure(exc, secrets))))
        raise

    write_widget_payload(store, WidgetPayload(WIDGET_NAME, now, cast(dict[str, Any], data)))
    result = summary("published")
    logger.info(json.dumps(result))
    return result


def _live_sources(
    plan: SourcePlan, results: Mapping[str, object], bundle: SourceBundle
) -> list[str]:
    """Source names that returned data this run."""
    live = [key for key in results if key != _NYCSURFCO_TASK]
    live += [
        nycsurfco_source(spot)
        for spot in plan.nycsurfco_spots
        if bundle.spots[spot.id].nycsurfco is not None
    ]
    return live
