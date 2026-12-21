"""Surfline source: requests, normalization, ratings, failure handling, and hostile input.

The fixtures are synthetic (Surfline's API refuses automated clients), with field names and
nesting taken from real KBYG responses and values chosen so tests can assert exact numbers.
"""

from __future__ import annotations

import json
import math
import urllib.parse
from datetime import UTC, date, datetime, timedelta
from pathlib import Path
from typing import Any

import pytest

from lifeboard.common.http import HttpError
from lifeboard.widgets.surf.config import DEFAULT_SPOT, SPOTS
from lifeboard.widgets.surf.models import (
    Call,
    SurfRange,
    SwellComponent,
    TideExtreme,
    WindReading,
)
from lifeboard.widgets.surf.sources.surfline import (
    ENDPOINTS,
    SurflineUnavailableError,
    fetch_surfline,
    html_to_text,
    normalize_surfline,
    rating_key,
    rating_to_call,
    rating_value,
    redact_token,
    representative_wind,
)
from tests.surf.conftest import SURF_FIXTURES, FixtureFetcher

FIXTURES = SURF_FIXTURES / "surfline"
NY = DEFAULT_SPOT  # Beach 90th has a Surfline id
NOW = datetime(2026, 12, 19, 15, 30, tzinfo=UTC)  # 10:30 EST


def utc(iso_local_est: str) -> datetime:
    """An EST wall time (``-05:00``) as an aware UTC datetime."""
    return datetime.fromisoformat(f"{iso_local_est}-05:00").astimezone(UTC)


def endpoint_pattern(endpoint: str) -> str:
    return r"/spots/reports\?" if endpoint == "reports" else rf"/spots/forecasts/{endpoint}\?"


def routes(**overrides: Path | str | Exception | None) -> dict[str, Path | str | Exception]:
    """Every endpoint served from its fixture; an override of ``None`` leaves it unrouted (404)."""
    out: dict[str, Path | str | Exception] = {}
    for endpoint in ENDPOINTS:
        target = overrides.get(endpoint, FIXTURES / f"{endpoint}.json")
        if target is not None:
            out[endpoint_pattern(endpoint)] = target
    return out


def raw() -> dict[str, Any]:
    return {e: json.loads((FIXTURES / f"{e}.json").read_text()) for e in ENDPOINTS}


def fetch(fetcher: FixtureFetcher, token: str | None = None):
    return fetch_surfline(fetcher, NY, NOW, access_token=token)


class TestRequests:
    def test_requests_every_endpoint_in_feet_mph_and_hourly_steps(self) -> None:
        fetcher = FixtureFetcher(routes())
        report = fetch(fetcher)
        assert len(fetcher.requested) == 7
        assert sorted(report.meta.urls) == sorted(fetcher.requested)

        def query(endpoint: str) -> dict[str, str]:
            url = next(u for u in fetcher.requested if f"/{endpoint}?" in u)
            return dict(urllib.parse.parse_qsl(urllib.parse.urlsplit(url).query))

        wave = query("wave")
        assert wave["spotId"] == NY.surfline_spot_id
        assert wave["days"] == "6"
        assert wave["intervalHours"] == "1"
        assert wave["units[waveHeight]"] == "FT"
        assert wave["units[swellHeight]"] == "FT"
        assert query("wind")["units[windSpeed]"] == "MPH"
        assert query("tides")["units[tideHeight]"] == "FT"
        assert query("weather")["units[temperature]"] == "F"
        assert "days" not in query("reports")
        assert all("accessToken" not in u for u in fetcher.requested)

    def test_sends_the_access_token_but_never_reports_it(self) -> None:
        token = "abc123SECRET/token+="
        fetcher = FixtureFetcher(routes(tides=HttpError("HTTP 500 for x", "x", 500)))
        report = fetch(fetcher, token)
        sent = [
            dict(urllib.parse.parse_qsl(urllib.parse.urlsplit(u).query)) for u in fetcher.requested
        ]
        assert all(q["accessToken"] == token for q in sent)
        assert sent[0]["days"] == "7"
        reported = repr(report.meta)
        assert token not in reported
        assert urllib.parse.quote_plus(token) not in reported
        assert "accessToken=REDACTED" in report.meta.urls[0]
        assert report.meta.warnings == ("tides: HTTP 500",)

    def test_a_token_in_an_error_message_is_redacted(self) -> None:
        token = "abc123SECRETtoken"

        class Leaky(FixtureFetcher):
            def get_json(self, url: str, *, headers: Any = None) -> Any:
                if "/forecasts/tides" in url:
                    raise RuntimeError(f"socket died talking to {url} with {token}")
                return super().get_json(url, headers=headers)

        report = fetch(Leaky(routes()), token)
        assert token not in repr(report.meta)
        assert any(w.startswith("tides: RuntimeError") for w in report.meta.warnings)

    def test_a_spot_without_a_surfline_id_is_a_value_error(self) -> None:
        no_id = next(s for s in SPOTS if s.surfline_spot_id is None)
        with pytest.raises(ValueError, match="no Surfline id"):
            fetch_surfline(FixtureFetcher({}), no_id, NOW, access_token=None)

    def test_redact_token(self) -> None:
        url = "https://x/kbyg?spotId=1&accessToken=s3cret&days=2"
        assert redact_token(url) == "https://x/kbyg?spotId=1&accessToken=REDACTED&days=2"
        assert redact_token("boom s3cret", "s3cret") == "boom REDACTED"


@pytest.fixture(scope="module")
def report():
    return fetch(FixtureFetcher(routes()))


class TestReport:
    def test_meta(self, report) -> None:
        assert report.meta.source == "surfline-b90"
        assert report.spot_id == "b90"
        assert report.meta.fetched_at == NOW
        assert len(report.meta.urls) == 7
        assert report.meta.warnings == ()
        assert report.models == {}

    def test_now_from_the_spot_report_and_the_current_hour(self, report) -> None:
        now = report.now
        assert now.as_of == utc("2026-12-19T10:00:00")
        assert now.surf == SurfRange(1, 2, plus=True)
        assert now.native_rating == "POOR_TO_FAIR"
        assert now.call is Call.WORTH_A_LOOK
        assert now.note == "Small SE windswell, clean on the NNW breeze"
        assert now.swells == (
            SwellComponent(2.1, 8, 135, "PRIMARY"),
            SwellComponent(0.8, 11, 121, "SECONDARY"),
            SwellComponent(1.2, 5, 200, "WIND WAVE"),
        )
        # The wind fixture answers in knots: 10.4 kt is 12.0 mph, 13.9 kt is 16.0 mph.
        assert now.wind == WindReading(mph=12, from_deg=330, gust_mph=16)
        assert now.water_f == 47
        assert now.air_f == 36.6

    def test_hourly_in_utc_with_mph_wind(self, report) -> None:
        assert len(report.hourly) == 72
        assert report.hourly[0].time == utc("2026-12-19T00:00:00")
        assert report.hourly[-1].time == utc("2026-12-21T23:00:00")
        six = report.hourly[6]
        assert six.time == utc("2026-12-19T06:00:00")
        assert six.surf == SurfRange(1, 2)
        assert six.wind == WindReading(mph=12, from_deg=330, gust_mph=16)
        assert (six.native_rating, six.call) == ("POOR", Call.DONT_BOTHER)
        assert len(six.swells) == 3  # zero-height swell slots are dropped

    def test_missing_fields_stay_unset(self, report) -> None:
        by_time = {h.time: h for h in report.hourly}
        gap = by_time[utc("2026-12-21T20:00:00")]
        assert gap.surf is None
        assert gap.swells == ()
        assert gap.wind == WindReading(mph=15, from_deg=20)
        no_rating = by_time[utc("2026-12-21T21:00:00")]
        assert (no_rating.native_rating, no_rating.call) == (None, None)

    def test_days_split_am_06_to_12_and_pm_12_to_18(self, report) -> None:
        assert len(report.days) == 3  # the fixtures cover three days
        d1, d2, d3 = report.days[:3]
        assert d1.date == date(2026, 12, 19)
        assert d1.note == "Small SE windswell, clean on the NNW breeze"
        assert d1.am.surf == SurfRange(1, 3, plus=True)
        assert d1.am.wind == WindReading(mph=12, from_deg=333, gust_mph=16)
        assert (d1.am.native_rating, d1.am.call) == ("FAIR", Call.GO_SURF)
        assert d1.pm.surf == SurfRange(1, 2)
        assert (d1.pm.native_rating, d1.pm.call) == ("POOR", Call.DONT_BOTHER)
        assert d2.date == date(2026, 12, 20)
        assert d2.note == "SE swell builds through the day"
        assert d2.am.surf == SurfRange(2, 3)
        assert d2.pm.call is Call.GO_SURF and d2.pm.native_rating == "FAIR_TO_GOOD"
        assert d3.note is None
        # One GOOD hour at 14:00 makes the half FIRING; gusts are missing all day.
        assert (d3.pm.native_rating, d3.pm.call) == ("GOOD", Call.FIRING)
        assert d3.pm.surf == SurfRange(4, 5, plus=True)
        assert d3.pm.wind.gust_mph is None

    def test_tides_in_feet_sorted(self, report) -> None:
        first, second = report.tide_extremes[:2]
        assert first == TideExtreme(utc("2026-12-19T03:10:00"), 4.6, "HI")
        assert second.type == "LO" and math.isclose(second.height_ft, 0.2, abs_tol=0.01)
        types = [e.type for e in report.tide_extremes]
        assert all(a != b for a, b in zip(types, types[1:], strict=False))
        # Hourly points plus the extremes, in time order.
        assert len(report.tide_points) == 73 + len(report.tide_extremes)
        times = [p.time for p in report.tide_points]
        assert times == sorted(times)

    def test_the_spot_report_body_is_the_forecaster_note(self, report) -> None:
        assert report.forecaster_note == (
            "Knee-high and clean at 90th this morning.\nBest on the incoming tide."
        )


class TestFailures:
    def test_now_falls_back_to_the_forecast_hour_without_a_spot_report(self) -> None:
        report = fetch(FixtureFetcher(routes(reports=None)))
        assert report.now.surf == SurfRange(2, 3, plus=True)
        assert report.now.call is Call.WORTH_A_LOOK
        assert report.now.water_f is None
        assert report.meta.warnings == ("reports: HTTP 404",)
        assert report.forecaster_note == (
            "Small mix of SE windswell and leftover E energy.\n"
            "NNW wind 10-15 mph keeps it clean & best on the push."
        )

    def test_one_endpoint_failing_keeps_the_rest(self) -> None:
        fetcher = FixtureFetcher(routes(tides=None, weather="<html>oops</html>"))
        report = fetch(fetcher)
        assert len(fetcher.requested) == 7
        assert report.tide_points == () and report.tide_extremes == ()
        assert report.now.air_f == 37  # the spot report's temperature
        assert len(report.hourly) == 72
        assert report.meta.warnings == ("tides: HTTP 404", "weather: HTML instead of JSON")

    @pytest.mark.parametrize("status", [403, 429])
    def test_a_refused_first_request_stops_the_run(self, status: int) -> None:
        refusal = HttpError(f"HTTP {status} for x", "x", status)
        fetcher = FixtureFetcher(routes(wave=refusal))
        with pytest.raises(SurflineUnavailableError) as info:
            fetch(fetcher)
        assert len(fetcher.requested) == 1
        assert info.value.warnings[0].startswith(f"wave: HTTP {status}")
        assert "skipped wind, rating, tides, weather, conditions, reports" in info.value.warnings[1]
        assert info.value.__cause__ is None and info.value.__context__ is None

    @pytest.mark.parametrize("body", ['{"data": {"wave": [', "<html>blocked</html>", "", "[1]"])
    def test_unreadable_bodies_everywhere_are_unavailable(self, body: str) -> None:
        fetcher = FixtureFetcher({"": body})
        with pytest.raises(SurflineUnavailableError):
            fetch(fetcher)
        assert len(fetcher.requested) == 7

    def test_permission_violations_become_warnings(self) -> None:
        data = raw()
        data["wave"]["permissions"] = {
            "violations": [{"code": 1001, "message": "Premium required for more than 6 days"}]
        }
        report = normalize_surfline(data, spot_id="b90", now=NOW, days=3)
        assert report.meta.warnings == ("wave: Premium required for more than 6 days",)

    def test_warns_when_the_spot_is_not_on_new_york_time(self) -> None:
        data = raw()
        for entry in data["wave"]["data"]["wave"]:
            entry["utcOffset"] = -8
        report = normalize_surfline(data, spot_id="b90", now=NOW, days=3)
        assert report.meta.warnings[0].startswith("utcOffset -8 differs from America/New_York (-5)")
        assert report.hourly[0].time == utc("2026-12-19T00:00:00")


def sec(when: datetime) -> float:
    return when.timestamp()


class TestNormalize:
    def test_dst_offsets_and_the_am_split_on_a_dst_day(self) -> None:
        start = datetime(2027, 3, 14, 5, tzinfo=UTC)  # 00:00 EST
        wave = [
            {
                "timestamp": sec(start + timedelta(hours=i)),
                "utcOffset": -5 if i < 2 else -4,
                "surf": {"min": 1, "max": 3 if 6 <= i < 11 else 2, "plus": False},
                "swells": [],
            }
            for i in range(23)
        ]
        now = datetime(2027, 3, 14, 16, tzinfo=UTC)  # 12:00 EDT
        report = normalize_surfline(
            {"wave": {"data": {"wave": wave}}}, spot_id="s", now=now, days=1
        )
        assert report.meta.warnings == ()
        # Local 06:00-11:00 EDT are UTC entries 5-10.
        assert report.days[0].am.surf == SurfRange(1, 3)
        assert report.now.as_of == now

    def test_converts_metres_kph_and_celsius(self) -> None:
        ts = sec(datetime(2026, 12, 19, 15, tzinfo=UTC))
        data = {
            "wave": {
                "associated": {"units": {"waveHeight": "M", "swellHeight": "M"}},
                "data": {
                    "wave": [
                        {
                            "timestamp": ts,
                            "surf": {"min": 0.3, "max": 0.6, "plus": True},
                            "swells": [
                                {"height": 0.65, "period": 9, "direction": 140, "impact": 1}
                            ],
                        }
                    ]
                },
            },
            "wind": {
                "associated": {"units": {"windSpeed": "KPH"}},
                "data": {"wind": [{"timestamp": ts, "speed": 20, "gust": 30, "direction": 330}]},
            },
            "weather": {
                "associated": {"units": {"temperature": "C"}},
                "data": {"weather": [{"timestamp": ts, "temperature": 5}]},
            },
            "tides": {
                "associated": {"units": {"tideHeight": "M"}},
                "data": {"tides": [{"timestamp": ts, "type": "HIGH", "height": 1.5}]},
            },
        }
        report = normalize_surfline(data, spot_id="s", now=NOW, days=3)
        assert report.now.surf == SurfRange(1, 2, plus=True)
        assert report.now.swells == (SwellComponent(2.1, 9, 140, "PRIMARY"),)
        assert report.now.wind == WindReading(mph=12.4, from_deg=330, gust_mph=18.6)
        assert report.now.air_f == 41
        assert report.tide_extremes == (TideExtreme(datetime.fromtimestamp(ts, UTC), 4.92, "HI"),)

    def test_warns_once_about_an_unknown_unit(self) -> None:
        ts = sec(NOW)
        wave = [{"timestamp": ts + i * 3600, "surf": {"min": 1, "max": 2}} for i in range(2)]
        data = {"wave": {"associated": {"units": {"waveHeight": "CUBITS"}}, "data": {"wave": wave}}}
        report = normalize_surfline(data, spot_id="s", now=NOW, days=3)
        assert report.meta.warnings == ('unknown waveHeight unit "CUBITS", assumed FT',)
        assert report.hourly[0].surf == SurfRange(1, 2)

    def test_empty_data_is_an_empty_report(self) -> None:
        data = {"wave": {"data": None}, "rating": {"data": {"rating": None}}}
        report = normalize_surfline(data, spot_id="s", now=NOW, days=3)
        assert (report.now, report.hourly, report.days) == (None, (), ())

    def test_ignores_a_forecast_hour_more_than_3_hours_from_now(self) -> None:
        ts = sec(NOW - timedelta(hours=4))
        data = {"wave": {"data": {"wave": [{"timestamp": ts, "surf": {"min": 1, "max": 2}}]}}}
        report = normalize_surfline(data, spot_id="s", now=NOW, days=3)
        assert report.now is None
        assert len(report.hourly) == 1

    def test_skips_past_days_and_stops_at_the_day_count(self) -> None:
        start = datetime(2026, 12, 18, 5, tzinfo=UTC)
        wave = [
            {"timestamp": sec(start + timedelta(hours=i)), "surf": {"min": 1, "max": 2}}
            for i in range(24 * 4)
        ]
        report = normalize_surfline(
            {"wave": {"data": {"wave": wave}}}, spot_id="s", now=NOW, days=2
        )
        assert [d.date for d in report.days] == [date(2026, 12, 19), date(2026, 12, 20)]

    def test_accepts_millisecond_timestamps(self) -> None:
        ms = datetime(2026, 12, 19, 15, tzinfo=UTC).timestamp() * 1000
        data = {"wind": {"data": {"wind": [{"timestamp": ms, "speed": 5, "direction": 10}]}}}
        report = normalize_surfline(data, spot_id="s", now=NOW, days=3)
        assert report.hourly[0].time == datetime(2026, 12, 19, 15, tzinfo=UTC)

    def test_representative_wind_is_a_circular_mean(self) -> None:
        winds = [WindReading(10, 350, 14), WindReading(10, 10)]
        assert representative_wind(winds) == WindReading(10, 0, 14)
        assert representative_wind([]) is None
        assert representative_wind([WindReading(0, 90), WindReading(0, 90)]).from_deg == 90

    def test_html_to_text(self) -> None:
        markup = "<p>Clean &amp; small</p><p>Best&nbsp;early&#8212;go</p>"
        assert html_to_text(markup) == "Clean & small\nBest early—go"
        assert html_to_text("") is None
        assert html_to_text("<br/>") is None
        assert html_to_text("&#38;lt;") == "&lt;"  # decoded once, not twice


class TestRatings:
    @pytest.mark.parametrize(
        ("key", "call"),
        [
            ("FLAT", Call.DONT_BOTHER),
            ("VERY_POOR", Call.DONT_BOTHER),
            ("POOR", Call.DONT_BOTHER),
            ("POOR_TO_FAIR", Call.WORTH_A_LOOK),
            ("FAIR", Call.GO_SURF),
            ("FAIR_TO_GOOD", Call.GO_SURF),
            ("GOOD", Call.FIRING),
            ("VERY_GOOD", Call.FIRING),
            ("GOOD_TO_EPIC", Call.ALL_TIME),
            ("EPIC", Call.ALL_TIME),
        ],
    )
    def test_every_key_maps_to_a_call(self, key: str, call: Call) -> None:
        assert rating_to_call(key) is call

    def test_pairs_lower_case_and_spaced_keys(self) -> None:
        assert rating_to_call({"key": "FAIR", "value": 2.67}) is Call.GO_SURF
        assert rating_to_call("poor to fair") is Call.WORTH_A_LOOK
        assert rating_to_call("Fair-To-Good") is Call.GO_SURF

    def test_falls_back_to_the_numeric_value(self) -> None:
        assert rating_to_call({"key": "SOMETHING_NEW", "value": 5}) is Call.FIRING
        assert rating_to_call({"value": 1.6}) is Call.WORTH_A_LOOK
        assert rating_to_call(6) is Call.ALL_TIME
        assert rating_to_call(-3) is Call.DONT_BOTHER

    @pytest.mark.parametrize(
        "rating", [None, "", "NONE", {"key": None, "value": None}, "SOMETHING_NEW", math.nan, True]
    )
    def test_missing_or_unmappable_is_none(self, rating: Any) -> None:
        assert rating_to_call(rating) is None

    def test_values_and_keys(self) -> None:
        assert rating_value("VERY_POOR") == 0
        assert rating_value("POOR_TO_FAIR") == 2
        assert rating_value("EPIC") == 6
        assert rating_value("GOOD_TO_EPIC") == 5.5
        assert rating_value({"key": "FAIR", "value": 2.67}) == 2.67
        assert rating_value("NOPE") is None
        assert rating_key({"key": "fair", "value": 3}) == "FAIR"
        assert rating_key(3.4) == "FAIR"
        assert rating_key({"key": "MYSTERY"}) == "MYSTERY"


class TestHostile:
    def test_renamed_envelopes_leave_fields_unset(self) -> None:
        data = raw()
        data["wave"] = {"associated": {}, "dataV2": {"wave": []}}
        data["wind"] = {"data": {"winds": []}}
        data["rating"] = {"data": "not a dict"}
        report = normalize_surfline(data, spot_id="s", now=NOW, days=3)
        assert not any(h.surf for h in report.hourly)
        assert report.tide_points

    def test_absurd_values_are_dropped(self) -> None:
        data = raw()
        for i, w in enumerate(data["wave"]["data"]["wave"]):
            if w.get("surf"):
                w["surf"].update({"min": -3, "max": 2} if i % 2 else {"min": 1, "max": 999})
        for w in data["wind"]["data"]["wind"]:
            w["speed"] = 999
        for w in data["weather"]["data"]["weather"]:
            w["temperature"] = math.nan
        data["tides"]["data"]["tides"][0]["height"] = 400
        data["reports"]["forecast"]["waterTemp"] = {"min": -200, "max": 900}
        report = normalize_surfline(data, spot_id="s", now=NOW, days=3)
        assert all(h.surf is None and h.wind is None for h in report.hourly)
        assert report.now.water_f is None
        assert all(p.height_ft < 15 for p in report.tide_points)

    def test_swells_with_absurd_height_or_period_are_skipped(self) -> None:
        data = raw()
        data["wave"]["data"]["wave"][0]["swells"] = [
            {"height": 1e6, "period": 12, "direction": 140, "impact": 9},
            {"height": 2, "period": 400, "direction": 140, "impact": 8},
            {"height": 2, "period": 11, "direction": 135, "impact": 1},
            "not a swell",
        ]
        report = normalize_surfline(data, spot_id="s", now=NOW, days=3)
        assert report.hourly[0].swells == (SwellComponent(2, 11, 135, "PRIMARY"),)

    def test_wrongly_typed_fields_do_not_raise(self) -> None:
        data = raw()
        data["wave"]["data"]["wave"][0] = {"timestamp": "soon", "surf": "big"}
        data["wave"]["data"]["wave"][1]["surf"] = {"min": "1", "max": [2]}
        data["wind"]["data"]["wind"][0]["timestamp"] = 1e30
        data["reports"]["forecast"]["conditions"] = ["POOR"]
        data["conditions"]["data"]["conditions"][0]["forecastDay"] = 20261219
        normalize_surfline(data, spot_id="s", now=NOW, days=3)

    def test_numeric_references_outside_unicode_or_in_controls_vanish(self) -> None:
        assert html_to_text("a&#99999999;b&#x110000;c&#7;d&#xD800;e&#65;") == "abcdeA"

    def test_controls_are_removed_and_huge_notes_clamped(self) -> None:
        long = "z" * 100_000
        note = html_to_text(f"<p>Clean\u0000 lines‮​ ahead</p><p>{long}</p>")
        assert note.startswith("Clean lines ahead\nz")
        assert len(note) <= 400
