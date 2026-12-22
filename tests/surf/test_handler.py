"""Surf handler orchestration: every source and ``build_data`` is faked, so no I/O but storage."""

from __future__ import annotations

import json
import logging
import threading
import time
from dataclasses import dataclass, field
from datetime import UTC, date, datetime, timedelta
from typing import Any

import boto3
import pytest
from botocore.stub import Stubber

from lifeboard.common import ratelimit, secrets
from lifeboard.common.contract import WidgetPayload
from lifeboard.common.http import HttpError
from lifeboard.common.ratelimit import LEDGER_STATE_FIELD, Demand, LedgerEntry, RequestLedger
from lifeboard.common.secrets import MissingSecretError
from lifeboard.common.storage import (
    LocalStore,
    S3Store,
    read_widget_payload,
    read_widget_state,
    widget_key,
    widget_state_key,
    write_widget_state,
)
from lifeboard.widgets.surf import handler as surf_handler
from lifeboard.widgets.surf import reduce
from lifeboard.widgets.surf.config import REQUEST_LIMITS, SPOTS, LatLon, Spot
from lifeboard.widgets.surf.handler import (
    FETCH_DEADLINE_S,
    MIN_FETCH_DEADLINE_S,
    FetchDeadlineError,
    describe_failure,
    fetch_deadline_s,
    plan_demands,
    plan_sources,
    run_parallel,
    surfline_enabled,
)
from lifeboard.widgets.surf.models import SourceBundle, SunTimes
from lifeboard.widgets.surf.sources import coops, ndbc, nws, nycsurfco, open_meteo, sun, surfline

TOKEN = "s3cr3t-surfline-token"
PUBLISHED = {"spots": [], "marker": "fresh"}


# ---------- Pure helpers ----------


@pytest.mark.parametrize(
    ("value", "expected"),
    [("true", True), ("TRUE", True), (" yes ", True), ("1", True), ("on", True)]
    + [("false", False), ("", False), ("0", False), ("enabled", False)],
)
def test_surfline_enabled_parses_common_truthy_values(value, expected):
    assert surfline_enabled({"SURFLINE_ENABLED": value}) is expected


def test_surfline_is_off_when_unset():
    assert surfline_enabled({}) is False


def test_fetch_deadline_fits_the_remaining_invocation_time():
    assert fetch_deadline_s(None) == FETCH_DEADLINE_S
    assert fetch_deadline_s(60_000) == FETCH_DEADLINE_S
    assert fetch_deadline_s(30_000) == pytest.approx(30 - surf_handler.PUBLISH_RESERVE_S)
    assert fetch_deadline_s(500) == MIN_FETCH_DEADLINE_S


def test_plan_shares_one_open_meteo_request_and_disables_surfline_by_default():
    plan = plan_sources(SPOTS, surfline_on=False)

    (point,) = plan.open_meteo
    assert point.source == "open-meteo"
    assert point.spot_ids == tuple(spot.id for spot in SPOTS)
    assert plan.surfline_spots == ()
    assert plan.disabled == ("surfline-b90",)
    assert [spot.id for spot in plan.nycsurfco_spots] == ["b90", "b67"]


def test_plan_requests_surfline_only_for_spots_with_an_id():
    plan = plan_sources(SPOTS, surfline_on=True)

    assert [spot.id for spot in plan.surfline_spots] == ["b90"]
    assert plan.disabled == ()


def test_plan_names_each_open_meteo_point_after_its_first_spot_when_there_are_several():
    elsewhere = Spot(
        id="lb",
        name="Long Beach",
        short="LB",
        location=LatLon(40.58, -73.66),
        shore_normal_deg=170,
        nycsurfco=None,
        surfline_spot_id=None,
        open_meteo=LatLon(40.58, -73.66),
    )

    plan = plan_sources((*SPOTS, elsewhere), surfline_on=False)

    assert [(p.source, p.spot_ids) for p in plan.open_meteo] == [
        ("open-meteo-b90", ("b90", "b67")),
        ("open-meteo-lb", ("lb",)),
    ]
    assert [spot.id for spot in plan.nycsurfco_spots] == ["b90", "b67"]


def test_describe_failure_is_one_line_and_never_contains_a_token():
    error = HttpError(
        f"HTTP 403 for https://example.test/kbyg?spotId=1&accessToken={TOKEN}&days=5\nbody",
        "https://example.test",
        403,
    )

    text = describe_failure(error, secrets=(TOKEN,))

    assert (
        text == "HttpError: HTTP 403 for https://example.test/kbyg?spotId=1&accessToken=***&days=5"
    )
    assert describe_failure(HttpError("x?token=abc", "u")) == "HttpError: x?token=***"
    assert describe_failure(TimeoutError()) == "TimeoutError"
    assert len(describe_failure(ValueError("x" * 1000))) <= 240


def test_run_parallel_cuts_off_a_hung_task_without_waiting_for_it():
    release = threading.Event()

    def hung() -> str:
        release.wait(5)
        return "late"

    def broken() -> str:
        raise ValueError("bad data")

    started = time.monotonic()
    try:
        results, errors = run_parallel({"ok": lambda: 1, "hung": hung, "bad": broken}, 0.2)
        elapsed = time.monotonic() - started
    finally:
        release.set()

    assert results == {"ok": 1}
    assert isinstance(errors["hung"], FetchDeadlineError)
    assert isinstance(errors["bad"], ValueError)
    assert elapsed < 2


# ---------- Handler ----------


@dataclass
class FakeSources:
    """Records calls to every faked source and lets a test make any of them fail."""

    fail: dict[str, Exception] = field(default_factory=dict)
    nycsurfco_spot_errors: dict[str, Exception] = field(default_factory=dict)
    calls: list[str] = field(default_factory=list)
    surfline_tokens: list[str | None] = field(default_factory=list)
    open_meteo_points: list[LatLon] = field(default_factory=list)

    def result(self, name: str) -> str:
        self.calls.append(name)
        if name in self.fail:
            raise self.fail[name]
        return f"<{name}>"


@dataclass
class BuildDataSpy:
    calls: list[dict[str, Any]] = field(default_factory=list)
    error: Exception | None = None

    def __call__(self, bundle, now, previous, **kwargs) -> dict[str, Any]:
        self.calls.append({"bundle": bundle, "now": now, "previous": previous, **kwargs})
        if self.error is not None:
            raise self.error
        return PUBLISHED

    @property
    def bundle(self) -> SourceBundle:
        (call,) = self.calls
        return call["bundle"]


def _sun(day: date, location: LatLon) -> SunTimes:
    noon = datetime(day.year, day.month, day.day, 17, tzinfo=UTC)
    return SunTimes(date=day, first_light=noon, sunrise=noon, sunset=noon, last_light=noon)


@pytest.fixture
def sources(monkeypatch) -> FakeSources:
    fake = FakeSources()

    def fetch_nycsurfco(fetcher, spots, now):
        # one batched request per spot, as the real source sends
        for spot in spots:
            fetcher.get_json(f"https://nycsurfco.test/{spot.id}")
        fake.result("nycsurfco")
        return nycsurfco.NycSurfCoResult(
            reports={
                s.id: f"<nycsurfco-{s.id}>" for s in spots if s.id not in fake.nycsurfco_spot_errors
            },
            errors=dict(fake.nycsurfco_spot_errors),
        )

    def fetch_forecast(fetcher, now, point):
        fake.open_meteo_points.append(point)
        return fake.result("open-meteo")

    def fetch_surfline(fetcher, spot, now, *, access_token):
        for endpoint in surfline.ENDPOINTS:
            fetcher.get_json(f"https://surfline.test/{endpoint}")
        fake.surfline_tokens.append(access_token)
        return fake.result(f"surfline-{spot.id}")

    monkeypatch.setattr(ndbc, "fetch_buoy", lambda fetcher, now: fake.result("ndbc"))
    monkeypatch.setattr(nws, "fetch_observation", lambda fetcher, now: fake.result("nws-obs"))
    monkeypatch.setattr(nws, "fetch_hourly", lambda fetcher, now: fake.result("nws-hourly"))
    monkeypatch.setattr(coops, "fetch_tides", lambda fetcher, now: fake.result("coops"))
    monkeypatch.setattr(open_meteo, "fetch_forecast", fetch_forecast)
    monkeypatch.setattr(nycsurfco, "fetch_nycsurfco", fetch_nycsurfco)
    monkeypatch.setattr(surfline, "fetch_surfline", fetch_surfline)
    monkeypatch.setattr(sun, "sun_times", _sun)
    monkeypatch.setattr(surf_handler, "HttpClient", _OfflineHttp)
    monkeypatch.delenv("SURFLINE_ENABLED", raising=False)
    return fake


class _OfflineHttp:
    """Stands in for ``HttpClient`` so the faked sources' requests never leave the test."""

    def __init__(self, **kwargs: Any) -> None:
        pass

    def get_text(self, url: str, *, headers=None) -> str:
        return ""

    def get_json(self, url: str, *, headers=None) -> Any:
        return {}


@pytest.fixture
def build_data(monkeypatch) -> BuildDataSpy:
    spy = BuildDataSpy()
    monkeypatch.setattr(reduce, "build_data", spy)
    return spy


@pytest.fixture
def secret_reads(monkeypatch) -> list[tuple[str, str]]:
    reads: list[tuple[str, str]] = []

    def get_secret(widget: str, name: str) -> str:
        reads.append((widget, name))
        return TOKEN

    monkeypatch.setattr(surf_handler, "get_secret", get_secret)
    return reads


def _published(store: LocalStore) -> WidgetPayload:
    payload = read_widget_payload(store, "surf")
    assert payload is not None
    return payload


def test_publishes_build_data_result_to_its_own_key(local_store, sources, build_data):
    summary = surf_handler.handler({}, None)

    payload = _published(local_store)
    assert local_store.path_for(widget_key("surf")).is_file()
    assert payload.widget == "surf"
    assert payload.data == PUBLISHED
    assert payload.generated_at == build_data.calls[0]["now"]
    assert summary["outcome"] == "published"
    assert summary["failures"] == {}


def test_bundle_holds_every_source_and_sun_for_today_and_tomorrow(local_store, sources, build_data):
    surf_handler.handler({}, None)

    bundle = build_data.bundle
    assert (bundle.buoy, bundle.nws_obs, bundle.nws_hourly, bundle.tides) == (
        "<ndbc>",
        "<nws-obs>",
        "<nws-hourly>",
        "<coops>",
    )
    assert {spot_id: s.nycsurfco for spot_id, s in bundle.spots.items()} == {
        "b90": "<nycsurfco-b90>",
        "b67": "<nycsurfco-b67>",
    }
    assert all(s.open_meteo == "<open-meteo>" for s in bundle.spots.values())
    assert sources.open_meteo_points == [SPOTS[0].open_meteo]
    assert (bundle.sun_tomorrow.date - bundle.sun_today.date).days == 1


def test_one_failing_source_does_not_affect_the_others(local_store, sources, build_data):
    sources.fail["ndbc"] = HttpError("HTTP 503 for https://ndbc.test", "https://ndbc.test", 503)
    sources.fail["open-meteo"] = TimeoutError("read timed out")
    sources.nycsurfco_spot_errors["b67"] = ValueError("no forecast table")

    summary = surf_handler.handler({}, None)

    bundle = build_data.bundle
    assert bundle.failures == {
        "ndbc": "HttpError: HTTP 503 for https://ndbc.test",
        "open-meteo": "TimeoutError: read timed out",
        "nycsurfco-b67": "ValueError: no forecast table",
    }
    assert bundle.buoy is None
    assert bundle.tides == "<coops>"
    assert bundle.spots["b90"].nycsurfco == "<nycsurfco-b90>"
    assert bundle.spots["b67"].nycsurfco is None
    assert all(s.open_meteo is None for s in bundle.spots.values())
    assert summary["failures"] == bundle.failures
    assert "nycsurfco-b90" in summary["fetched"]
    assert "ndbc" not in summary["fetched"]


def test_whole_nycsurfco_failure_fails_every_spot_it_covers(local_store, sources, build_data):
    sources.fail["nycsurfco"] = HttpError("HTTP 403 for https://nsc.test", "https://nsc.test", 403)

    surf_handler.handler({}, None)

    failures = build_data.bundle.failures
    assert (
        failures["nycsurfco-b90"]
        == failures["nycsurfco-b67"]
        == ("HttpError: HTTP 403 for https://nsc.test")
    )
    assert "nycsurfco" not in failures


def test_disabled_surfline_makes_no_request_and_reads_no_secret(
    local_store, sources, build_data, secret_reads
):
    surf_handler.handler({}, None)

    assert not any(call.startswith("surfline") for call in sources.calls)
    assert secret_reads == []
    assert build_data.calls[0]["disabled"] == ("surfline-b90",)
    assert build_data.bundle.spots["b90"].surfline is None


def test_enabled_surfline_uses_the_token_and_redacts_it_from_failures(
    local_store, sources, build_data, secret_reads, monkeypatch, caplog
):
    monkeypatch.setenv("SURFLINE_ENABLED", "true")
    sources.fail["surfline-b90"] = HttpError(
        f"HTTP 403 for https://surfline.test/wave?accessToken={TOKEN}", "u", 403
    )

    with caplog.at_level(logging.INFO, logger=surf_handler.__name__):
        surf_handler.handler({}, None)

    assert secret_reads == [("surf", "surfline-access-token")]
    assert sources.surfline_tokens == [TOKEN]
    assert build_data.calls[0]["disabled"] == ()
    assert TOKEN not in build_data.bundle.failures["surfline-b90"]
    assert TOKEN not in caplog.text


def test_missing_surfline_token_calls_anonymously_with_a_warning(
    local_store, sources, build_data, monkeypatch, caplog
):
    monkeypatch.setenv("SURFLINE_ENABLED", "true")

    def missing(widget: str, name: str) -> str:
        raise MissingSecretError("not configured")

    monkeypatch.setattr(surf_handler, "get_secret", missing)

    with caplog.at_level(logging.INFO, logger=surf_handler.__name__):
        summary = surf_handler.handler({}, None)

    assert sources.surfline_tokens == [None]
    assert build_data.bundle.spots["b90"].surfline == "<surfline-b90>"
    assert summary["outcome"] == "published"
    assert any(
        r.levelno == logging.WARNING and "anonymously" in r.getMessage() for r in caplog.records
    )


def test_unreadable_surfline_token_calls_anonymously(local_store, sources, build_data, monkeypatch):
    monkeypatch.setenv("SURFLINE_ENABLED", "true")

    def denied(widget: str, name: str) -> str:
        raise PermissionError("AccessDeniedException")

    monkeypatch.setattr(surf_handler, "get_secret", denied)

    summary = surf_handler.handler({}, None)

    assert sources.surfline_tokens == [None]
    assert summary["outcome"] == "published"


def test_absent_ssm_parameter_reads_as_no_token(monkeypatch):
    """In AWS the token parameter may not exist yet; that must not fail the run."""
    monkeypatch.delenv("LIFEBOARD_STORE", raising=False)
    ssm = boto3.client("ssm")
    stubber = Stubber(ssm)
    stubber.add_client_error(
        "get_parameter",
        service_error_code="ParameterNotFound",
        expected_params={"Name": "/lifeboard/surf/surfline-access-token", "WithDecryption": True},
    )
    monkeypatch.setattr(boto3, "client", lambda service, **_: ssm)
    secrets._get_ssm_parameter.cache_clear()

    with stubber:
        assert surf_handler._surfline_token() is None
    stubber.assert_no_pending_responses()


def test_surfline_refused_by_bot_protection_fails_only_its_own_source(
    local_store, sources, build_data, secret_reads, monkeypatch
):
    monkeypatch.setenv("SURFLINE_ENABLED", "true")
    sources.fail["surfline-b90"] = surfline.SurflineUnavailableError(
        [
            "wave: HTTP 403 (refused, likely bot protection)",
            "skipped wind, rating, tides, weather, conditions, reports after wave was refused",
        ]
    )

    summary = surf_handler.handler({}, None)

    assert summary["outcome"] == "published"
    assert list(summary["failures"]) == ["surfline-b90"]
    assert summary["failures"]["surfline-b90"].startswith(
        "SurflineUnavailableError: Surfline returned no data: wave: HTTP 403"
    )
    assert set(summary["fetched"]) == {
        "ndbc",
        "nws-obs",
        "nws-hourly",
        "coops",
        "open-meteo",
        "nycsurfco-b90",
        "nycsurfco-b67",
    }
    assert build_data.bundle.spots["b90"].surfline is None
    assert _published(local_store).data == PUBLISHED


class _MissingKeyS3:
    """Just enough of an S3 client to answer ``get_object`` the way S3 does.

    With ``s3:ListBucket`` on the key, S3 reports a missing object as ``NoSuchKey``;
    without it, as ``AccessDenied``.
    """

    def __init__(self, code: str) -> None:
        self._client = boto3.client("s3")
        self.exceptions = self._client.exceptions
        self._code = code

    def get_object(self, **params: Any) -> Any:
        raise self.exceptions.from_code(self._code)(
            {"Error": {"Code": self._code, "Message": self._code}}, "GetObject"
        )


def test_first_run_in_s3_reads_as_no_previous_payload_without_a_warning(caplog):
    store = S3Store("bucket", client=_MissingKeyS3("NoSuchKey"))

    with caplog.at_level(logging.INFO, logger=surf_handler.__name__):
        assert surf_handler.read_previous_data(store) is None

    assert not caplog.records


def test_unreadable_previous_payload_in_s3_is_logged_and_ignored(caplog):
    store = S3Store("bucket", client=_MissingKeyS3("AccessDenied"))

    with caplog.at_level(logging.INFO, logger=surf_handler.__name__):
        assert surf_handler.read_previous_data(store) is None

    (record,) = caplog.records
    assert record.levelno == logging.WARNING
    assert "AccessDenied" in record.getMessage()


def test_previous_payload_data_is_passed_to_build_data(local_store, sources, build_data):
    previous = {"spots": [], "marker": "previous"}
    local_store.put(
        widget_key("surf"),
        WidgetPayload("surf", datetime(2026, 1, 1, tzinfo=UTC), previous).to_json().encode(),
        content_type="application/json",
    )

    surf_handler.handler({}, None)

    assert build_data.calls[0]["previous"] == previous


@pytest.mark.parametrize(
    "stored",
    [
        b"not json",
        json.dumps({"schema_version": 0, "widget": "surf", "data": {}}).encode(),
        json.dumps({"schema_version": 1}).encode(),
    ],
    ids=["corrupt", "old-schema", "incomplete"],
)
def test_unusable_previous_payload_counts_as_none(local_store, sources, build_data, stored):
    local_store.put(widget_key("surf"), stored, content_type="application/json")

    surf_handler.handler({}, None)

    assert build_data.calls[0]["previous"] is None
    assert _published(local_store).data == PUBLISHED


def test_nothing_to_publish_keeps_the_existing_payload_and_raises(
    local_store, sources, build_data, caplog
):
    existing = WidgetPayload("surf", datetime(2026, 1, 1, tzinfo=UTC), {"marker": "existing"})
    local_store.put(widget_key("surf"), existing.to_json().encode(), content_type="x")
    build_data.error = RuntimeError("no live or carried data")

    with (
        caplog.at_level(logging.INFO, logger=surf_handler.__name__),
        pytest.raises(RuntimeError, match="no live or carried data"),
    ):
        surf_handler.handler({}, None)

    assert _published(local_store) == existing
    (record,) = [r for r in caplog.records if r.levelno == logging.ERROR]
    summary = json.loads(record.getMessage())
    assert summary["outcome"] == "not-published"
    assert summary["error"] == "RuntimeError: no live or carried data"


def test_logs_one_structured_summary_line(local_store, sources, build_data, caplog):
    sources.fail["coops"] = HttpError("HTTP 500 for https://coops.test", "u", 500)

    with caplog.at_level(logging.INFO, logger=surf_handler.__name__):
        surf_handler.handler({}, None)

    (line,) = [r.getMessage() for r in caplog.records if r.getMessage().startswith("{")]
    summary = json.loads(line)
    assert summary["widget"] == "surf"
    assert summary["outcome"] == "published"
    assert summary["failures"] == {"coops": "HttpError: HTTP 500 for https://coops.test"}
    assert summary["disabled"] == ["surfline-b90"]
    assert set(summary["fetched"]) == {
        "ndbc",
        "nws-obs",
        "nws-hourly",
        "open-meteo",
        "nycsurfco-b90",
        "nycsurfco-b67",
    }
    assert isinstance(summary["duration_ms"], int)


def test_deadline_shrinks_to_the_lambda_time_remaining(
    local_store, sources, build_data, monkeypatch
):
    seen: list[float] = []
    real_run_parallel = surf_handler.run_parallel

    def spy(tasks, deadline_s):
        seen.append(deadline_s)
        return real_run_parallel(tasks, deadline_s)

    monkeypatch.setattr(surf_handler, "run_parallel", spy)

    class Context:
        def get_remaining_time_in_millis(self) -> int:
            return 25_000

    surf_handler.handler({}, Context())

    assert seen == [pytest.approx(25 - surf_handler.PUBLISH_RESERVE_S)]


# ---------- Request caps ----------


def _ledger(store: LocalStore) -> RequestLedger:
    state = read_widget_state(store, "surf")
    assert state is not None
    return RequestLedger.from_dict(state[LEDGER_STATE_FIELD])


def _used(store: LocalStore, source: str) -> int:
    return _ledger(store).used(source, REQUEST_LIMITS[source], datetime.now(UTC))


def test_plan_demands_counts_each_third_party_request():
    demands = plan_demands(plan_sources(SPOTS, surfline_on=True))

    assert demands == {
        "nycsurfco": Demand("nycsurfco", 2),
        "surfline-b90": Demand("surfline", len(surfline.ENDPOINTS)),
    }


def test_a_run_records_the_requests_it_sent(
    local_store, sources, build_data, secret_reads, monkeypatch
):
    monkeypatch.setenv("SURFLINE_ENABLED", "true")

    summary = surf_handler.handler({}, None)

    assert summary["rate_limited"] == {}
    assert _used(local_store, "nycsurfco") == 2
    assert _used(local_store, "surfline") == len(surfline.ENDPOINTS)


def test_nycsurfco_over_its_hourly_cap_is_skipped_and_fails_like_a_source(
    local_store, sources, build_data
):
    runs_allowed = REQUEST_LIMITS["nycsurfco"].max_requests // 2
    for _ in range(runs_allowed):
        surf_handler.handler({}, None)
    sources.calls.clear()
    build_data.calls.clear()

    summary = surf_handler.handler({}, None)

    assert "nycsurfco" not in sources.calls
    assert set(summary["rate_limited"]) == {"nycsurfco"}
    for spot in ("b90", "b67"):
        assert summary["failures"][f"nycsurfco-{spot}"].startswith("RateLimitedError: nycsurfco")
    assert summary["outcome"] == "published"
    assert "ndbc" in summary["fetched"]
    assert _used(local_store, "nycsurfco") == REQUEST_LIMITS["nycsurfco"].max_requests


def test_surfline_gets_more_runs_an_hour_than_nycsurfco(
    local_store, sources, build_data, secret_reads, monkeypatch
):
    monkeypatch.setenv("SURFLINE_ENABLED", "true")
    surfline_runs = REQUEST_LIMITS["surfline"].max_requests // len(surfline.ENDPOINTS)
    nycsurfco_runs = REQUEST_LIMITS["nycsurfco"].max_requests // 2
    assert surfline_runs > nycsurfco_runs

    summaries = [surf_handler.handler({}, None) for _ in range(surfline_runs + 1)]

    limited = [set(s["rate_limited"]) for s in summaries]
    assert all("surfline-b90" not in names for names in limited[:surfline_runs])
    assert "surfline-b90" in limited[surfline_runs]


def test_requests_older_than_the_window_no_longer_count(local_store, sources, build_data):
    hour_ago = datetime.now(UTC) - REQUEST_LIMITS["nycsurfco"].window - timedelta(seconds=1)
    full = RequestLedger().with_entry(
        "nycsurfco", LedgerEntry(hour_ago, REQUEST_LIMITS["nycsurfco"].max_requests)
    )
    write_widget_state(local_store, "surf", {LEDGER_STATE_FIELD: full.to_dict()})

    summary = surf_handler.handler({}, None)

    assert summary["rate_limited"] == {}
    assert "nycsurfco" in sources.calls
    # the expired entry is pruned when the ledger is saved
    assert [e.requests for e in _ledger(local_store).entries["nycsurfco"]] == [2]


def test_unreadable_ledger_skips_capped_sources_but_still_publishes(
    local_store, sources, build_data, monkeypatch
):
    def unreachable(store, widget):
        raise ConnectionError("S3 unreachable")

    monkeypatch.setattr(ratelimit, "read_widget_state", unreachable)

    summary = surf_handler.handler({}, None)

    assert "nycsurfco" not in sources.calls
    assert summary["rate_limited"] == {"nycsurfco": "nycsurfco: request ledger unreadable"}
    assert summary["outcome"] == "published"


def test_ledger_lives_outside_the_payload_render_reads(local_store, sources, build_data):
    surf_handler.handler({}, None)

    assert local_store.path_for(widget_state_key("surf")).is_file()
    assert LEDGER_STATE_FIELD not in json.dumps(_published(local_store).data)
