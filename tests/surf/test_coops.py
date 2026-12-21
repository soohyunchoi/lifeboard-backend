"""CO-OPS tide prediction parsing: local times across DST, error replies, hi/lo fallback."""

from __future__ import annotations

import copy
import json
from datetime import UTC, datetime, timedelta
from typing import Any
from urllib.parse import parse_qs, urlsplit

import pytest

from lifeboard.common.http import HttpError
from lifeboard.widgets.surf.config import SOURCE_TZ
from lifeboard.widgets.surf.models import CoopsTidePredictions, TideExtreme, TidePoint
from lifeboard.widgets.surf.sources import coops
from tests.surf.conftest import SURF_FIXTURES, FixtureFetcher

FIXTURES = SURF_FIXTURES / "public"
NOW = datetime(2026, 12, 10, 3, tzinfo=UTC)  # still the 9th in New York


def load(name: str) -> Any:
    return json.loads((FIXTURES / name).read_text())


def local(*args: int, fold: int = 0) -> datetime:
    return datetime(*args, tzinfo=SOURCE_TZ, fold=fold).astimezone(UTC)


def parse(hilo: Any, hourly: Any, **kwargs: Any) -> CoopsTidePredictions:
    return coops.parse_tides(hilo, hourly, station="8516881", fetched_at=NOW, urls=(), **kwargs)


HILO = load("2026-12-09/tide_8516881_hilo.json")
HOURLY = load("2026-12-09/tide_8516881_predictions.json")
LIVE_HILO = load("live-2026-12-19/tide_8516881_hilo.json")
LIVE_HOURLY = load("live-2026-12-19/tide_8516881_predictions.json")


class TestParse:
    def test_hilo_extremes_with_local_times_and_numeric_heights(self) -> None:
        tides = parse(HILO, HOURLY)
        assert tides.meta.source == "coops"
        assert tides.meta.warnings == ()
        assert tides.extremes[0] == TideExtreme(local(2026, 12, 9, 0, 55), 0.289, "LO")
        assert tides.extremes[3] == TideExtreme(local(2026, 12, 9, 19, 49), 3.599, "HI")

    def test_three_days_of_hourly_points(self) -> None:
        tides = parse(HILO, HOURLY)
        assert len(tides.hourly) == 72
        assert tides.hourly[0] == TidePoint(local(2026, 12, 9, 0, 0), 0.526)
        assert tides.hourly[-1].time == local(2026, 12, 11, 23, 0)

    def test_live_set_parses(self) -> None:
        tides = parse(LIVE_HILO, LIVE_HOURLY)
        assert tides.extremes[0] == TideExtreme(local(2026, 12, 19, 2, 52), 4.425, "HI")
        assert len(tides.hourly) == 72

    def test_repeated_dst_hour_keeps_both_instants(self) -> None:
        points = coops.parse_hourly(
            {
                "predictions": [
                    {"t": "2026-11-01 00:00", "v": "1.0"},
                    {"t": "2026-11-01 01:00", "v": "1.5"},
                    {"t": "2026-11-01 01:00", "v": "2.0"},
                    {"t": "2026-11-01 02:00", "v": "2.5"},
                ]
            }
        )
        assert [p.time for p in points] == [
            datetime(2026, 11, 1, 4, tzinfo=UTC),
            datetime(2026, 11, 1, 5, tzinfo=UTC),
            datetime(2026, 11, 1, 6, tzinfo=UTC),
            datetime(2026, 11, 1, 7, tzinfo=UTC),
        ]

    def test_summer_times_use_daylight_offset(self) -> None:
        summer = coops.parse_hilo(
            {"predictions": [{"t": "2026-07-04 13:05", "v": "-0.3", "type": "L"}]}
        )
        assert summer == [TideExtreme(datetime(2026, 7, 4, 17, 5, tzinfo=UTC), -0.3, "LO")]


class TestHostileInput:
    def test_an_error_reply_raises_with_its_message(self) -> None:
        with pytest.raises(ValueError, match="No data was found"):
            coops.parse_hilo(load("2026-12-09/wt_8516881.json"))
        with pytest.raises(ValueError, match="No Predictions"):
            parse(HILO, {"error": {"message": "No Predictions data was found"}})

    @pytest.mark.parametrize("body", [{}, "<html>", None, {"predictions": "x"}])
    def test_no_predictions_raises(self, body: Any) -> None:
        with pytest.raises(ValueError, match="no predictions"):
            parse(HILO, body)

    def test_too_few_hourly_points_raises(self) -> None:
        with pytest.raises(ValueError, match="no usable hourly"):
            parse(HILO, {"predictions": []})

    def test_rows_with_garbage_times_or_heights_are_dropped(self) -> None:
        hourly = copy.deepcopy(LIVE_HOURLY)
        rows = hourly["predictions"]
        rows[0] = {"t": "tomorrow-ish", "v": "1.0"}
        rows[1] = {"t": rows[1]["t"], "v": "-999"}
        rows[2] = {"t": rows[2]["t"], "v": "NaN"}
        rows[3] = {"t": rows[3]["t"], "v": ""}
        rows[4] = {"t": "2026-02-30 04:00", "v": "1.0"}
        rows[5] = "junk"
        tides = parse(LIVE_HILO, hourly)
        assert len(tides.hourly) == len(rows) - 6
        assert all(-10 < p.height_ft < 15 for p in tides.hourly)

    def test_a_failed_hilo_falls_back_to_estimates_from_the_hourly_curve(self) -> None:
        tides = parse({"error": {"message": "boom"}}, LIVE_HOURLY)
        assert len(tides.extremes) >= 10
        assert tides.meta.warnings == (
            f"hilo: CO-OPS hilo: boom; {len(tides.extremes)} highs and lows estimated"
            " from the hourly curve",
        )

    def test_estimated_extremes_match_the_published_ones(self) -> None:
        real = parse(LIVE_HILO, LIVE_HOURLY).extremes
        estimated = parse(None, LIVE_HOURLY, hilo_error="down").extremes
        window_start = estimated[0].time - timedelta(hours=1)
        window_end = estimated[-1].time + timedelta(hours=1)
        inside = [r for r in real if window_start <= r.time <= window_end]
        assert [e.type for e in estimated] == [r.type for r in inside]
        for est, published in zip(estimated, inside, strict=True):
            assert abs(est.time - published.time) <= timedelta(minutes=12)
            assert abs(est.height_ft - published.height_ft) <= 0.1

    def test_estimates_skip_gaps_in_the_hourly_curve(self) -> None:
        start = datetime(2026, 12, 9, tzinfo=UTC)
        points = [
            TidePoint(start, 1.0),
            TidePoint(start + timedelta(hours=2), 2.0),  # a missing hour
            TidePoint(start + timedelta(hours=3), 1.0),
        ]
        assert coops.extremes_from_hourly(points) == []


class TestFetch:
    def test_requests_today_through_two_days_ahead_in_local_dates(self) -> None:
        fetcher = FixtureFetcher(
            {
                r"interval=hilo": FIXTURES / "2026-12-09/tide_8516881_hilo.json",
                r"interval=h(&|$)": FIXTURES / "2026-12-09/tide_8516881_predictions.json",
            }
        )
        tides = coops.fetch_tides(fetcher, NOW)
        assert len(fetcher.requested) == 2
        intervals = []
        for url in fetcher.requested:
            parts = urlsplit(url)
            assert f"{parts.scheme}://{parts.netloc}{parts.path}" == coops.BASE_URL
            query = {k: v[0] for k, v in parse_qs(parts.query).items()}
            intervals.append(query.pop("interval"))
            assert query == {
                "product": "predictions",
                "station": "8516881",
                "begin_date": "20261209",
                "end_date": "20261211",
                "datum": "MLLW",
                "units": "english",
                "time_zone": "lst_ldt",
                "format": "json",
                "application": coops.APPLICATION,
            }
        assert sorted(intervals) == ["h", "hilo"]
        assert tides.meta.urls == tuple(fetcher.requested)
        assert tides.meta.warnings == ()

    def test_the_window_crosses_a_year_boundary(self) -> None:
        url = coops.request_url("8516881", datetime(2026, 12, 31, 12, tzinfo=UTC), "h")
        query = parse_qs(urlsplit(url).query)
        assert (query["begin_date"], query["end_date"]) == (["20261231"], ["20270102"])

    def test_a_failed_hilo_request_is_survived(self) -> None:
        fetcher = FixtureFetcher(
            {
                r"interval=hilo": "<html>busy</html>",
                r"interval=h(&|$)": FIXTURES / "live-2026-12-19/tide_8516881_predictions.json",
            }
        )
        tides = coops.fetch_tides(fetcher, NOW)
        assert tides.extremes
        assert tides.meta.warnings[0].startswith("hilo: HTML instead of JSON")
        assert tides.meta.warnings[0].endswith("estimated from the hourly curve")

    def test_a_failed_hourly_request_raises(self) -> None:
        fetcher = FixtureFetcher(
            {
                r"interval=hilo": FIXTURES / "live-2026-12-19/tide_8516881_hilo.json",
                r"interval=h(&|$)": HttpError("HTTP 503", "u", 503),
            }
        )
        with pytest.raises(HttpError):
            coops.fetch_tides(fetcher, NOW)
