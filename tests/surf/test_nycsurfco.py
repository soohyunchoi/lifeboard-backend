"""NYC Surf Co source: the tRPC batch, the call and Week Ahead as the site shows them, the
per-spot request sharing, and hostile or broken replies.

``page-render-*.json`` is the text the real site rendered (headless Chrome, New York time
zone) from the same recorded batch, so it is ground truth for the Week Ahead rebuild.

The ``trpc-*batch-*.json`` recordings are verbatim except that timeline rows keep only the
fields the parser reads (each row had about 90). Stripping the rest leaves every parsed
report identical and roughly a third off the fixture size. A parser change that starts
reading a new timeline field needs that field re-recorded.
"""

from __future__ import annotations

import json
import urllib.parse
from collections.abc import Callable
from dataclasses import replace
from datetime import UTC, date, datetime, timedelta
from functools import cache
from typing import Any

import pytest

from lifeboard.common.http import BodyFormatError, HttpError, parse_json_body
from lifeboard.widgets.surf.config import SPOTS, NycSurfCoSpot
from lifeboard.widgets.surf.models import Call, SurfRange, SwellComponent, TideExtreme, WindReading
from lifeboard.widgets.surf.sources.nycsurfco import (
    BASE_URL,
    ProcedureResult,
    build_batch_url,
    build_report,
    fetch_nycsurfco,
    page_calls,
    parse_batch_response,
)
from lifeboard.widgets.surf.sources.nycsurfco_week import (
    build_week_ahead,
    choose_model,
    civil_light,
    compass_for,
    degrees_for_compass,
    group_by_day,
    height_label,
    is_dark,
    parse_height_label,
    rating_for_score,
    to_call,
    upper_label_for_score,
)
from tests.surf.conftest import SURF_FIXTURES, FixtureFetcher

FIXTURES = SURF_FIXTURES / "nycsurfco"
B90, B67 = SPOTS
PIECES = ("timeline", "breaking", "forSpot", "overrides", "banner")
PAGE_PATHS = [
    "forecasts.getTimeline",
    "buoy.getBreakingHeightsForSpots",
    "forecasts.getForSpot",
    "forecasts.getSpotOverrides",
    "forecasts.getBannerOverride",
]
PER_SPOT = {"forecasts.getTimeline", "forecasts.getForSpot"}


@cache
def _load(name: str) -> str:
    return (FIXTURES / name).read_text()


def b90_batch() -> list[Any]:
    """Reply to Rockaway 90th's page batch, recorded 2026-12-20T02:48Z (21:48 EST Sat)."""
    return json.loads(_load("trpc-batch-2026-12-20T0248Z.json"))


def b67_batch() -> list[Any]:
    """Raw reply to Rockaway 67th's page batch, recorded a day later."""
    return json.loads(_load("trpc-b67-batch-2026-12-21T0210Z.json"))


PAGE = json.loads(_load("page-render-2026-12-20T0250Z.json"))
NOW = datetime.fromtimestamp(PAGE["renderedAt"] / 1000, UTC)


def parse_batch_url(url: str) -> list[tuple[str, Any]]:
    """(procedure path, input) for each call in a tRPC batch GET URL."""
    parts = urllib.parse.urlsplit(url)
    paths = urllib.parse.unquote(parts.path.removeprefix("/api/trpc/")).split(",")
    batch_input = json.loads(dict(urllib.parse.parse_qsl(parts.query))["input"])
    return [(path, batch_input[str(i)].get("json")) for i, path in enumerate(paths)]


def recorded_reply(url: str) -> list[Any]:
    """The reply the recordings give for any batch URL, per procedure and spot id.

    Spot-independent procedures and spot 2 come from the B90 recording, spot 10 from the
    B67 one; anything else gets a tRPC NOT_FOUND entry, as the site answers.
    """
    b90, b67 = b90_batch(), b67_batch()
    out: list[Any] = []
    for path, call_input in parse_batch_url(url):
        spot_id = call_input.get("spotId") if isinstance(call_input, dict) else None
        source = b90 if path not in PER_SPOT or spot_id == 2 else b67 if spot_id == 10 else None
        if path not in PAGE_PATHS or source is None:
            out.append(trpc_error(path, "NOT_FOUND"))
        else:
            out.append(source[PAGE_PATHS.index(path)])
    return out


def trpc_error(path: str, code: str = "INTERNAL_SERVER_ERROR") -> dict[str, Any]:
    return {"error": {"json": {"message": "boom", "code": -32603, "data": {"code": code}}}}


class RoutedFetcher:
    """Answers any batch URL from the recordings; ``fail`` picks URLs that get a 503."""

    def __init__(
        self,
        fail: Callable[[str], bool] = lambda _: False,
        edit: Callable[[list[Any]], None] | None = None,
    ) -> None:
        self.fail = fail
        self.edit = edit
        self.requested: list[str] = []

    def get_text(self, url: str, *, headers: Any = None) -> str:
        self.requested.append(url)
        if self.fail(url):
            raise HttpError(f"HTTP 503 for {url}", url, 503)
        reply = recorded_reply(url)
        if self.edit:
            self.edit(reply)
        return json.dumps(reply)

    def get_json(self, url: str, *, headers: Any = None) -> Any:
        return parse_json_body(self.get_text(url), url)


B67_MARK = urllib.parse.quote('"spotId":10')


def edited(edit: Callable[[list[Any]], None]) -> FixtureFetcher:
    """A fetcher answering every URL with the B90 recording after ``edit``."""
    batch = b90_batch()
    edit(batch)
    return FixtureFetcher({"": json.dumps(batch)})


def with_entry(piece: str, entry: Any) -> Callable[[list[Any]], None]:
    def edit(batch: list[Any]) -> None:
        batch[PIECES.index(piece)] = entry

    return edit


def ok(value: Any) -> dict[str, Any]:
    return {"result": {"data": {"json": value}}}


def b90_report(fetcher: Any = None, now: datetime = NOW):
    fetcher = fetcher or FixtureFetcher({"": _load("trpc-batch-2026-12-20T0248Z.json")})
    result = fetch_nycsurfco(fetcher, [B90], now)
    assert not result.errors, result.errors
    return result.reports["b90"]


def b90_error(fetcher: Any) -> Exception:
    result = fetch_nycsurfco(fetcher, [B90], NOW)
    assert not result.reports
    return result.errors["b90"]


def timeline_rows(batch: list[Any]) -> list[dict[str, Any]]:
    return batch[0]["result"]["data"]["json"]["timeline"]


def utc(iso_local_est: str) -> datetime:
    return datetime.fromisoformat(f"{iso_local_est}-05:00").astimezone(UTC)


# ---------- Labels and daylight ----------


class TestLabels:
    def test_to_call_maps_every_spelling(self) -> None:
        assert to_call("Don't Bother") is Call.DONT_BOTHER
        assert to_call("DON’T BOTHER") is Call.DONT_BOTHER
        assert to_call("  worth  a look ") is Call.WORTH_A_LOOK
        assert to_call("Go Surf") is Call.GO_SURF
        assert to_call("Firing") is Call.FIRING
        assert to_call("ALL–TIME") is Call.ALL_TIME
        assert to_call("All Time") is Call.ALL_TIME
        for label in ("N/A", "Fair", "", None):
            assert to_call(label) is None

    def test_rating_for_score_uses_the_site_cut_offs_rounding_half_up(self) -> None:
        assert rating_for_score(35.4) == "Don't Bother"
        assert rating_for_score(35.5) == "Worth a Look"
        assert rating_for_score(55) == "Worth a Look"
        assert rating_for_score(56) == "Go Surf"
        assert rating_for_score(76) == "Firing"
        assert rating_for_score(90.4) == "Firing"
        assert rating_for_score(91) == "All-Time"
        assert upper_label_for_score(36) == "WORTH A LOOK"
        assert upper_label_for_score(None) == "N/A"

    def test_height_labels(self) -> None:
        cases = {
            None: "Flat",
            0.49: "Flat",
            0.5: "<1 ft",
            1.1: "1 ft",
            1.3: "1 ft+",
            1.8: "1-2 ft",
            2.2: "1-2+ ft",
            3.6: "3-4 ft",
            5.2: "4-6 ft",
            10: "8-12 ft",
            20: "15 ft+",
        }
        for ft, label in cases.items():
            assert height_label(ft) == label

    def test_parse_height_label(self) -> None:
        assert parse_height_label("Flat") == SurfRange(0, 0)
        assert parse_height_label("<1 ft") == SurfRange(0, 1)
        assert parse_height_label("1 ft+") == SurfRange(1, 1, plus=True)
        assert parse_height_label("1-2 ft") == SurfRange(1, 2)
        assert parse_height_label("1-2+ ft") == SurfRange(1, 2, plus=True)
        assert parse_height_label("15 ft+") == SurfRange(15, 15, plus=True)
        assert parse_height_label("big") is None

    def test_compass(self) -> None:
        assert [compass_for(d) for d in (0, 11, 12, 340, 354, -10)] == [
            "N", "N", "NNE", "NNW", "N", "N",
        ]  # fmt: skip
        assert degrees_for_compass("nnw") == 337.5
        assert degrees_for_compass("X") is None


LAT, LNG = 40.5834, -73.8168


class TestDaylight:
    def test_civil_light_is_within_minutes_of_published_twilight(self) -> None:
        first, last = civil_light(LAT, LNG, datetime(2026, 12, 19, 17, tzinfo=UTC))
        # Published civil twilight for NYC on 2026-12-19: about 06:46 to 17:02 EST.
        assert abs(first - utc("2026-12-19T06:46:00")) <= timedelta(minutes=4)
        assert abs(last - utc("2026-12-19T17:02:00")) <= timedelta(minutes=4)

    def test_dark_hours(self) -> None:
        assert is_dark(utc("2026-12-19T06:00:00"), LAT, LNG)
        assert not is_dark(utc("2026-12-19T07:00:00"), LAT, LNG)
        assert not is_dark(utc("2026-12-19T16:00:00"), LAT, LNG)
        assert is_dark(utc("2026-12-19T18:00:00"), LAT, LNG)


# ---------- Week Ahead on synthetic timelines ----------


def gfs_row(local: str, score: float | None, ft: float | None = 2, wind=(10, 0)) -> dict:
    return {
        "forecastTimestamp": utc(local).isoformat(),
        "gfsAvailable": True,
        "gfsQualityScore": score,
        "gfsBreakingWaveHeightFt": ft,
        "gfsWindSpeedMph": wind[0],
        "gfsWindDirectionDeg": wind[1],
        "confidenceBand": "High",
    }


def gfs_day(day: str, scores: dict[int, float], rest: float = 10) -> list[dict]:
    return [gfs_row(f"{day}T{h:02d}:00:00", scores.get(h, rest)) for h in range(24)]


WEEK_NOW = utc("2026-12-21T15:00:00")  # Monday 3 PM EST


class TestWeekAhead:
    def test_grouping_keeps_today_from_5am_and_caps_at_10_days(self) -> None:
        start = date(2026, 12, 20)
        rows = [r for i in range(14) for r in gfs_day((start + timedelta(days=i)).isoformat(), {})]
        groups = group_by_day(reversed(rows), WEEK_NOW)
        assert len(groups) == 10
        assert groups[0].date == date(2026, 12, 21)
        assert len(groups[0].points) == 19  # 05:00 through 23:00, past hours included
        assert len(groups[1].points) == 24  # tomorrow keeps its pre-dawn hours

    def test_gfs_half_uses_the_second_best_hour(self) -> None:
        rows = gfs_day("2026-12-21", {}) + gfs_day("2026-12-22", {8: 85, 9: 60, 13: 90, 14: 20})
        _, tue = build_week_ahead(rows, now=WEEK_NOW, lat=LAT, lng=LNG, model="gfs")
        assert (tue.am.verdict.label, tue.am.verdict.score) == ("GO SURF", 60)
        assert tue.pm.verdict.label == "DON'T BOTHER"

    def test_dark_hours_do_not_count(self) -> None:
        rows = gfs_day("2026-12-21", {}) + gfs_day("2026-12-22", {6: 99, 18: 99, 19: 99})
        _, tue = build_week_ahead(rows, now=WEEK_NOW, lat=LAT, lng=LNG, model="gfs")
        assert tue.am.verdict.label == tue.pm.verdict.label == "DON'T BOTHER"
        assert tue.am.hours == 5  # 07-11

    def test_euro_rule(self) -> None:
        def euro_day(day: str, scores: dict[int, float]) -> list[dict]:
            return [
                {
                    "forecastTimestamp": utc(f"{day}T{h:02d}:00:00").isoformat(),
                    "ecmwfAvailable": True,
                    "ecmwfQualityScore": scores.get(h, 10),
                    "ecmwfBreakingWaveHeightFt": 2,
                    "ecmwfWindSpeedMph": 8,
                    "ecmwfWindDirectionDeg": 315,
                }
                for h in range(24)
            ]

        rows = euro_day("2026-12-21", {}) + euro_day("2026-12-22", {9: 77, 14: 40})
        _, tue = build_week_ahead(rows, now=WEEK_NOW, lat=LAT, lng=LNG, model="euro")
        assert tue.am.verdict.label == "FIRING"
        assert (tue.pm.verdict.label, tue.pm.verdict.score) == ("WORTH A LOOK", 50)
        assert tue.am.row.wind_label == "8mph NW"

    def test_row_text_averages_height_and_wind_on_the_circle(self) -> None:
        rows = gfs_day("2026-12-21", {}) + [
            gfs_row("2026-12-22T08:00:00", 40, 1.0, (10, 350)),
            gfs_row("2026-12-22T09:00:00", 40, 1.6, (14, 10)),
        ]
        _, tue = build_week_ahead(rows, now=WEEK_NOW, lat=LAT, lng=LNG, model="gfs")
        assert (tue.am.row.height_label, tue.am.row.wind_label) == ("1 ft+", "12mph N")
        assert tue.pm.row is None

    def test_choose_model(self) -> None:
        assert choose_model({"recommendedModel": {"model": "gfs"}, "gfsStatus": "ok"}) == "gfs"
        assert choose_model({"recommendedModel": {"model": "euro"}}) == "euro"
        assert choose_model({"recommendedModel": None}) == "gfs"
        assert choose_model({"gfsStatus": "unavailable"}) == "euro"
        assert choose_model({"gfsStatus": "refresh_failed", "gfsPointCount": 40}) == "gfs"
        assert choose_model({"gfsStatus": "refresh_failed", "gfsPointCount": 0}) == "euro"


# ---------- One spot, recorded reply ----------


class TestRequest:
    def test_one_batch_get_with_the_spot_page_inputs(self) -> None:
        fetcher = FixtureFetcher({"": _load("trpc-batch-2026-12-20T0248Z.json")})
        fetch_nycsurfco(fetcher, [B90], NOW)
        assert len(fetcher.requested) == 1
        url = fetcher.requested[0]
        assert url.startswith("https://www.nycsurfco.com/api/trpc/")
        assert "batch=1" in url
        calls = parse_batch_url(url)
        assert [path for path, _ in calls] == PAGE_PATHS
        assert calls[0][1] == {"spotId": 2, "hours": 240, "lookbackHours": 24}
        assert calls[1][1] is None
        assert calls[2][1] == {"spotId": 2}
        assert calls[4][1] == {"region": "south-shore"}
        query = dict(urllib.parse.parse_qsl(urllib.parse.urlsplit(url).query))
        assert json.loads(query["input"])["1"] == {
            "json": None,
            "meta": {"values": ["undefined"], "v": 1},
        }

    def test_config_matches_the_sites_spot_list(self) -> None:
        listed = json.loads(_load("trpc-spots-list-2026-12-20.json"))[0]["result"]["data"]["json"]
        by_id = {s["id"]: s for s in listed}
        for spot in SPOTS:
            assert spot.nycsurfco is not None
            site = by_id[spot.nycsurfco.spot_id]
            assert (site["name"], site["slug"]) == (spot.nycsurfco.name, spot.nycsurfco.slug)


@pytest.fixture(scope="module")
def report():
    return b90_report(FixtureFetcher({"": _load("trpc-batch-2026-12-20T0248Z.json")}))


class TestRecordedReport:
    def test_meta(self, report) -> None:
        assert report.meta.source == "nycsurfco-b90"
        assert report.spot_id == "b90"
        assert report.meta.fetched_at == NOW
        assert report.meta.warnings == ()

    def test_current_conditions_match_the_page(self, report) -> None:
        now = report.now
        assert PAGE["current"]["call"] == "Go Surf"
        assert (now.call, now.native_rating) == (Call.GO_SURF, "Go Surf")
        assert now.note == PAGE["current"]["buoyCheck"] == report.forecaster_note
        assert PAGE["current"]["surfHeight"] == "1-2 ft"
        assert now.surf == SurfRange(1, 2)
        assert PAGE["current"]["asOf"] == "9:00 PM"
        assert now.as_of == utc("2026-12-19T21:00:00")
        assert now.wind == WindReading(mph=12, from_deg=340, gust_mph=14)
        assert now.water_f == 49.5
        assert [s.role for s in now.swells] == ["PRIMARY", "SECONDARY", "WIND WAVE"]
        assert now.swells[0] == SwellComponent(1.5, 12, 136, "PRIMARY")

    def test_week_ahead_reproduces_the_page_for_all_10_days(self, report) -> None:
        assert len(report.days) == len(PAGE["weekAhead"]) == 10
        for day, want in zip(report.days, PAGE["weekAhead"], strict=True):
            for half, expected in ((day.am, want["am"]), (day.pm, want["pm"])):
                assert half.surf == parse_height_label(expected["surf"])
                speed, compass = expected["wind"].split("mph ")
                assert half.wind == WindReading(int(speed), degrees_for_compass(compass))
                assert half.call is to_call(expected["call"])
                assert half.native_rating == expected["call"]

    def test_days_are_new_york_dates(self, report) -> None:
        # Today is Sat 12/19 in New York although UTC is already 12/20.
        assert [d.date for d in report.days] == [
            date(2026, 12, 19) + timedelta(days=i) for i in range(10)
        ]

    def test_week_extras_match_the_page(self) -> None:
        rows = timeline_rows(b90_batch())
        week = build_week_ahead(rows, now=NOW, lat=LAT, lng=LNG, model="gfs")
        assert [d.confidence_pct for d in week] == [w["confidencePct"] for w in PAGE["weekAhead"]]
        assert PAGE["weekAhead"][2]["surfableCallout"] == "2hr surfable"
        assert (week[2].surfable_hours, week[2].verdict.label) == (2, "DON'T BOTHER")

    def test_hourly_and_tides(self, report) -> None:
        first = report.hourly[0]
        assert first.time == utc("2026-12-19T21:00:00")
        assert (first.call, first.native_rating) == (Call.GO_SURF, "Go Surf")
        assert first.surf == SurfRange(1, 2)
        assert report.tide_extremes[1] == TideExtreme(utc("2026-12-20T03:45:00"), 4.733, "HI")

    def test_both_models_are_published(self, report) -> None:
        assert set(report.models) == {"euro", "us"}
        for forecast in report.models.values():
            assert len(forecast.days) == 10
            assert all(h.time <= NOW + timedelta(hours=72) for h in forecast.hourly)
        # The site recommends GFS here, so the default pick is the "us" model.
        assert report.days == report.models["us"].days


class TestMissingPieces:
    def test_the_buoy_call_survives_a_failed_timeline(self) -> None:
        r = b90_report(edited(with_entry("timeline", trpc_error("forecasts.getTimeline"))))
        assert (r.days, r.hourly, r.models) == ((), (), {})
        assert r.now.call is Call.GO_SURF
        assert r.now.note is None
        assert r.meta.warnings[0].startswith("forecasts.getTimeline: INTERNAL_SERVER_ERROR")

    def test_the_timeline_hour_stands_in_for_failed_breaking_heights(self) -> None:
        r = b90_report(edited(with_entry("breaking", trpc_error("buoy"))))
        assert r.now.call is Call.GO_SURF
        assert r.now.surf == SurfRange(1, 2)  # the timeline's 1.8 ft
        assert r.now.swells[0] == SwellComponent(2.4, 12, 136, "PRIMARY")
        assert len(r.days) == 10
        assert len(r.meta.warnings) == 1

    def test_an_empty_timeline_warns_but_an_empty_banner_does_not(self) -> None:
        r = b90_report(edited(with_entry("timeline", ok(None))))
        assert r.meta.warnings == ("forecasts.getTimeline: empty reply",)

    def test_warns_when_the_spot_is_missing_from_breaking_heights(self) -> None:
        r = b90_report(edited(with_entry("breaking", ok({}))))
        assert 'buoy.getBreakingHeightsForSpots has no "Rockaway 90th"' in r.meta.warnings

    def test_a_live_override_wins_and_an_expired_one_is_ignored(self) -> None:
        live = ok({"2": {"score": 80, "waveHeightFt": 3.2, "expiresAt": "2026-12-20T04:59Z"}})
        r = b90_report(edited(with_entry("overrides", live)))
        assert r.now.call is Call.FIRING
        assert r.now.surf == SurfRange(2, 3, plus=True)
        expired = ok({"2": {"score": 10, "expiresAt": "2026-12-19T12:00:00.000Z"}})
        assert b90_report(edited(with_entry("overrides", expired))).now.call is Call.GO_SURF

    def test_the_forecaster_banner_is_the_note(self) -> None:
        banner = ok({"statusWord": "GO", "description": "Clean lines all morning", "detail": None})
        r = b90_report(edited(with_entry("banner", banner)))
        assert r.forecaster_note == "GO — Clean lines all morning"
        assert r.now.note == PAGE["current"]["buoyCheck"]
        expired = ok({"statusWord": "GO", "expiresAt": "2026-12-19T00:00:00Z"})
        r = b90_report(edited(with_entry("banner", expired)))
        assert r.forecaster_note == PAGE["current"]["buoyCheck"]

    def test_failed_override_and_banner_are_tolerated(self) -> None:
        def edit(batch: list[Any]) -> None:
            with_entry("overrides", trpc_error("o"))(batch)
            with_entry("banner", trpc_error("b"))(batch)

        r = b90_report(edited(edit))
        assert r.now.call is Call.GO_SURF
        assert len(r.days) == 10
        assert len(r.meta.warnings) == 2

    def test_warns_when_the_timeline_names_another_spot(self) -> None:
        renamed = replace(B90, nycsurfco=NycSurfCoSpot(2, "Rockaway 67th", "rockaway-67th"))
        results = dict(
            zip(
                PIECES, parse_batch_response(b90_batch(), list(page_calls(2).values())), strict=True
            )
        )
        r = build_report(results, spot=renamed, now=NOW, urls=[])
        assert 'timeline is for "Rockaway 90th", expected "Rockaway 67th"' in r.meta.warnings

    def test_nothing_usable_is_a_value_error(self) -> None:
        error = b90_error(
            edited(lambda b: b.__setitem__(slice(None), [trpc_error(p) for p in PIECES]))
        )
        assert isinstance(error, ValueError)
        assert "nycsurfco: no usable data" in str(error)
        error = b90_error(FixtureFetcher({"": '{"not": "a batch"}'}))
        assert "batch reply is not an array" in str(error)

    def test_http_failures_are_reported_per_spot(self) -> None:
        error = b90_error(FixtureFetcher({"": HttpError("HTTP 503 for x", "x", 503)}))
        assert isinstance(error, HttpError)

    def test_parse_batch_response_flags_malformed_entries(self) -> None:
        calls = list(page_calls(2).values())
        results = parse_batch_response([ok(1), "junk", {"result": {}}], calls)
        assert results[0] == ProcedureResult(data=1)
        assert results[1].error == "buoy.getBreakingHeightsForSpots: missing from batch reply"
        assert results[2].error == "forecasts.getForSpot: reply has no result.data.json"
        assert results[3].error == "forecasts.getSpotOverrides: missing from batch reply"


# ---------- Two spots ----------


class TestTwoSpots:
    def test_one_request_per_spot_and_shared_queries_asked_once(self) -> None:
        fetcher = RoutedFetcher()
        result = fetch_nycsurfco(fetcher, SPOTS, NOW)
        assert result.errors == {}
        assert len(fetcher.requested) == 2
        lead_url = next(u for u in fetcher.requested if B67_MARK not in u)
        own_url = next(u for u in fetcher.requested if B67_MARK in u)
        assert [path for path, _ in parse_batch_url(lead_url)] == PAGE_PATHS
        assert parse_batch_url(own_url) == [
            ("forecasts.getTimeline", {"spotId": 10, "hours": 240, "lookbackHours": 24}),
            ("forecasts.getForSpot", {"spotId": 10}),
        ]
        b67 = result.reports["b67"]
        assert b67.meta.source == "nycsurfco-b67"
        assert b67.meta.urls == (own_url, lead_url)
        assert b67.now.call is Call.GO_SURF  # from "Rockaway 67th" in the shared heights
        assert len(b67.days) >= 7
        assert set(b67.models) == {"euro", "us"}
        assert not any("ignored" in w or "expected" in w for w in b67.meta.warnings)

    def test_each_spot_reads_its_own_entry_in_the_shared_breaking_heights(self) -> None:
        def edit(reply: list[Any]) -> None:
            for entry in reply:
                heights = entry.get("result", {}).get("data", {}).get("json")
                if isinstance(heights, dict) and "Rockaway 67th" in heights:
                    heights["Rockaway 67th"]["score"] = 95

        result = fetch_nycsurfco(RoutedFetcher(edit=edit), SPOTS, NOW)
        assert result.reports["b67"].now.call is Call.ALL_TIME
        assert result.reports["b90"].now.call is Call.GO_SURF

    def test_a_spot_fetched_alone_sends_the_page_batch_for_itself(self) -> None:
        fetcher = RoutedFetcher()
        result = fetch_nycsurfco(fetcher, [B67], NOW)
        assert set(result.reports) == {"b67"}
        assert len(fetcher.requested) == 1
        assert [path for path, _ in parse_batch_url(fetcher.requested[0])] == PAGE_PATHS
        assert B67_MARK in fetcher.requested[0]

    def test_b67_failing_loses_only_b67(self) -> None:
        result = fetch_nycsurfco(RoutedFetcher(fail=lambda u: B67_MARK in u), SPOTS, NOW)
        assert set(result.reports) == {"b90"}
        assert isinstance(result.errors["b67"], HttpError)

    def test_b90_failing_still_builds_b67_without_the_shared_pieces(self) -> None:
        result = fetch_nycsurfco(RoutedFetcher(fail=lambda u: B67_MARK not in u), SPOTS, NOW)
        assert isinstance(result.errors["b90"], HttpError)
        b67 = result.reports["b67"]
        assert any(
            w.startswith(
                "buoy.getBreakingHeightsForSpots: not fetched (shared request failed: HttpError"
            )
            for w in b67.meta.warnings
        )
        # No breaking heights: the call comes from B67's own spot forecast (score 11).
        assert b67.now.call is Call.DONT_BOTHER
        assert len(b67.days) >= 7
        assert len(b67.meta.urls) == 1

    def test_a_reply_about_another_spot_id_is_ignored(self) -> None:
        calls = page_calls(10)
        reply = recorded_reply(build_batch_url(BASE_URL, list(page_calls(2).values())))
        results = dict(zip(calls, parse_batch_response(reply, list(calls.values())), strict=True))
        r = build_report(results, spot=B67, now=NOW, urls=[])
        assert "forecasts.getTimeline: reply is for spot 2, expected 10; ignored" in r.meta.warnings
        assert "forecasts.getForSpot: reply is for spot 2, expected 10; ignored" in r.meta.warnings
        assert (r.days, r.models) == ((), {})
        # Breaking heights are keyed by name, so B67's own entry is still used.
        assert r.now.call is Call.GO_SURF

    def test_a_spot_without_nycsurfco_ids_is_an_error(self) -> None:
        bare = replace(B67, id="nowhere", nycsurfco=None)
        result = fetch_nycsurfco(RoutedFetcher(), [B90, bare], NOW)
        assert set(result.reports) == {"b90"}
        assert isinstance(result.errors["nowhere"], ValueError)


# ---------- Hostile and broken replies ----------


class TestBrokenReplies:
    @pytest.mark.parametrize(
        ("body", "message"),
        [
            (None, "invalid JSON"),
            ("<!DOCTYPE html><title>Attention Required</title>", "HTML instead of JSON"),
            ("", "empty body"),
        ],
    )
    def test_unreadable_bodies_are_errors(self, body: str | None, message: str) -> None:
        text = _load("trpc-batch-2026-12-20T0248Z.json")[:5000] if body is None else body
        error = b90_error(FixtureFetcher({"": text}))
        assert isinstance(error, BodyFormatError)
        assert message in str(error)

    def test_renamed_timeline_fields_lose_the_week_but_keep_the_buoy_call(self) -> None:
        def edit(batch: list[Any]) -> None:
            for row in timeline_rows(batch):
                for key in [k for k in row if k != "forecastTimestamp"]:
                    row[f"{key}V2"] = row.pop(key)

        r = b90_report(edited(edit))
        assert r.now.call is not None and r.now.surf is not None
        assert (r.days, r.models) == ((), {})
        assert "euro model (euro): no timeline rows" in r.meta.warnings

    def test_rows_without_a_valid_timestamp_are_dropped(self) -> None:
        def edit(batch: list[Any]) -> None:
            rows = timeline_rows(batch)
            rows[0]["forecastTimestamp"] = "soon"
            rows[1]["forecastTimestamp"] = 12345
            rows[2] = "not a row"

        r = b90_report(edited(edit))
        assert (
            "forecasts.getTimeline: dropped 3 row(s) without a valid forecastTimestamp"
            in r.meta.warnings
        )
        assert len(r.days) > 5


class TestAbsurdValues:
    def test_absurd_model_numbers_never_reach_the_week(self) -> None:
        def edit(batch: list[Any]) -> None:
            for row in timeline_rows(batch):
                row.update(
                    gfsBreakingWaveHeightFt=999,
                    ecmwfBreakingWaveHeightFt=-4,
                    gfsWindSpeedMph=999,
                    ecmwfWindSpeedMph="NaN",
                    gfsQualityScore=1e9,
                )

        r = b90_report(edited(edit))
        for forecast in r.models.values():
            for day in forecast.days:
                for half in (day.am, day.pm):
                    assert half is None or (half.surf.max_ft <= 60 and half.wind.mph <= 150)
        assert all(h.surf is None for h in r.models.get("us", None).hourly)

    def test_an_absurd_buoy_reading_falls_through_to_the_timeline(self) -> None:
        def edit(batch: list[Any]) -> None:
            buoy = batch[1]["result"]["data"]["json"]["Rockaway 90th"]
            buoy.update(height=999, score=-50)
            buoy["partitions"] = [
                {"heightFt": 1e6, "periodSec": 12, "directionDeg": 136, "role": "primary"}
            ]

        r = b90_report(edited(edit))
        assert r.now.surf == SurfRange(1, 2)  # the timeline's 1.8 ft
        assert r.now.call is Call.GO_SURF  # the timeline hour's score
        assert all(s.height_ft < 60 for s in r.now.swells)

    def test_implausible_tide_extremes_are_dropped(self) -> None:
        def edit(batch: list[Any]) -> None:
            tides = batch[0]["result"]["data"]["json"]["todaysTides"]
            tides[0]["heightFt"] = 400
            tides[1]["time"] = "later"

        assert len(b90_report(edited(edit)).tide_extremes) == 2


class TestHostileStrings:
    def test_the_tracking_line_and_banner_are_cleaned_and_clamped(self) -> None:
        long = "y" * 100_000

        def edit(batch: list[Any]) -> None:
            tracking = batch[0]["result"]["data"]["json"]["modelTracking"]
            tracking["line"] = f"Tracking\u0000 GFS‮ \U0001f30a {long}"
            batch[4] = ok({"statusWord": "GO\u0007", "description": long, "detail": "<b>x</b>"})

        r = b90_report(edited(edit))
        assert r.now.note.startswith("Tracking GFS y")
        assert len(r.now.note) <= 200
        assert len(r.forecaster_note) <= 400
        assert not any(c in r.forecaster_note for c in "\u0000\u0007‮")

    def test_an_unknown_rating_word_is_kept_as_native_but_is_not_a_call(self) -> None:
        def edit(batch: list[Any]) -> None:
            for row in timeline_rows(batch):
                row["gfsQualityRating"] = "EPIC!!!"

        r = b90_report(edited(edit))
        for hour in r.models["us"].hourly:
            assert hour.call is None or isinstance(hour.call, Call)
            assert hour.native_rating == "EPIC!!!"
