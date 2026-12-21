"""Open-Meteo parsing: merging marine and weather by hour, wave models, units, hostile input."""

from __future__ import annotations

import copy
import json
from datetime import UTC, datetime
from typing import Any
from urllib.parse import parse_qs, urlsplit

import pytest

from lifeboard.common.http import HttpError
from lifeboard.widgets.surf.config import DEFAULT_SPOT, FORECAST_DAYS, SOURCE_TZ
from lifeboard.widgets.surf.models import OpenMeteoForecast
from lifeboard.widgets.surf.sources import open_meteo
from tests.surf.conftest import SURF_FIXTURES, FixtureFetcher

FIXTURES = SURF_FIXTURES / "public"
NOW = datetime(2026, 12, 9, 21, 45, tzinfo=UTC)
LONG = "x" * 200_000


def load(name: str) -> Any:
    return json.loads((FIXTURES / name).read_text())


MARINE = load("2026-12-09/marine.json")  # single-model (unsuffixed) reply
WEATHER = load("2026-12-09/wx.json")
MODELS_MARINE = load("models-2026-12-20/marine.json")  # blend + ECMWF + GFS columns
LIVE_WEATHER = load("live-2026-12-19/wx.json")


def fresh(body: Any) -> Any:
    return copy.deepcopy(body)


def parse(marine: Any, weather: Any) -> OpenMeteoForecast:
    return open_meteo.parse_forecast(marine, weather, fetched_at=NOW, urls=())


def local(*args: int, fold: int = 0) -> datetime:
    return datetime(*args, tzinfo=SOURCE_TZ, fold=fold).astimezone(UTC)


class TestMerge:
    def test_merges_both_replies_by_local_hour(self) -> None:
        forecast = parse(MARINE, WEATHER)
        assert forecast.meta.source == "open-meteo"
        assert len(forecast.hours) == 144
        first = forecast.hours[0]
        assert first.time == local(2026, 12, 9, 0, 0)
        assert (first.wave_ft, first.wave_from_deg, first.wave_period_s) == (1.575, 180, 5.9)
        assert first.swell_ft == 0.787
        assert (first.air_f, first.wind_mph, first.gust_mph, first.wind_from_deg) == (
            43,
            11.4,
            19.2,
            245,
        )
        assert forecast.hours[16].time == local(2026, 12, 9, 16, 0)

    def test_sea_temperature_is_converted_from_celsius(self) -> None:
        assert parse(MARINE, WEATHER).hours[0].sea_temp_f == pytest.approx(11.2 * 1.8 + 32)

    def test_null_values_stay_none_and_short_wind_wave_periods_are_noise(self) -> None:
        marine = fresh(MARINE)
        marine["hourly"]["swell_wave_height"][0] = None
        marine["hourly"]["wind_wave_period"][0] = 1.5
        hour = parse(marine, WEATHER).hours[0]
        assert hour.swell_ft is None
        assert hour.wind_wave_period_s is None
        assert hour.wind_wave_ft == 0.919

    def test_one_reply_missing_is_a_warning(self) -> None:
        forecast = parse(MARINE, None)
        assert forecast.hours[0].wave_ft == 1.575
        assert forecast.hours[0].air_f is None
        assert "forecast response missing" in forecast.meta.warnings
        # An unsuffixed reply has no per-model columns, so neither model is published.
        assert forecast.models == {}

    def test_meters_are_converted_if_the_imperial_unit_is_dropped(self) -> None:
        marine = fresh(MARINE)
        marine["hourly_units"]["wave_height"] = "m"
        marine["hourly"]["wave_height"][0] = 1
        assert parse(marine, None).hours[0].wave_ft == pytest.approx(3.28084)

    def test_visibility_is_converted_to_miles(self) -> None:
        weather = fresh(WEATHER)
        hours = len(weather["hourly"]["time"])
        weather["hourly"]["visibility"] = [8046.72] * hours
        weather["hourly_units"]["visibility"] = "m"
        assert parse(MARINE, weather).hours[0].visibility_mi == pytest.approx(5.0)
        # Without a unit the reply is in the API default, meters.
        del weather["hourly_units"]["visibility"]
        assert parse(MARINE, weather).hours[0].visibility_mi == pytest.approx(5.0)
        weather["hourly_units"]["visibility"] = "ft"
        weather["hourly"]["visibility"] = [5280] * hours
        assert parse(MARINE, weather).hours[0].visibility_mi == pytest.approx(1.0)

    def test_visibility_is_requested(self) -> None:
        _, weather_url = open_meteo.request_urls(DEFAULT_SPOT.open_meteo)
        hourly = parse_qs(urlsplit(weather_url).query)["hourly"][0].split(",")
        assert "visibility" in hourly

    def test_an_unknown_unit_raises(self) -> None:
        weather = fresh(WEATHER)
        weather["hourly_units"]["temperature_2m"] = "K"
        with pytest.raises(ValueError, match="unexpected temperature unit K"):
            parse(None, weather)

    def test_wall_clock_hours_resolve_across_dst_keeping_the_repeated_hour(self) -> None:
        times = ["2026-11-01T00:00", "2026-11-01T01:00", "2026-11-01T01:00", "2026-11-01T02:00"]
        forecast = parse(
            {"hourly_units": {}, "hourly": {"time": times, "wave_height": [1, 2, 3, 4]}},
            {"hourly_units": {}, "hourly": {"time": times, "temperature_2m": [50, 49, 48, 47]}},
        )
        assert [(h.time, h.wave_ft, h.air_f) for h in forecast.hours] == [
            (datetime(2026, 11, 1, 4, tzinfo=UTC), 1, 50),
            (datetime(2026, 11, 1, 5, tzinfo=UTC), 2, 49),
            (datetime(2026, 11, 1, 6, tzinfo=UTC), 3, 48),
            (datetime(2026, 11, 1, 7, tzinfo=UTC), 4, 47),
        ]

    def test_misaligned_axes_merge_by_time(self) -> None:
        forecast = parse(
            {"hourly": {"time": ["2026-12-09T01:00", "2026-12-09T02:00"], "wave_height": [1, 2]}},
            {"hourly": {"time": ["2026-12-09T00:00", "2026-12-09T01:00"], "cloud_cover": [5, 6]}},
        )
        assert [(h.time.hour, h.wave_ft, h.cloud_pct) for h in forecast.hours] == [
            (5, None, 5),
            (6, 1, 6),
            (7, 2, None),
        ]

    def test_live_set_parses(self) -> None:
        forecast = parse(None, LIVE_WEATHER)
        assert len(forecast.hours) == 168
        assert forecast.hours[-1].time == local(2026, 12, 25, 23, 0)


class TestModels:
    def test_each_wave_model_gets_its_own_hours(self) -> None:
        forecast = parse(MODELS_MARINE, None)
        assert set(forecast.models) == {"euro", "us"}
        blend, euro, us = forecast.hours[0], forecast.models["euro"][0], forecast.models["us"][0]
        assert blend.time == euro.time == us.time
        assert (blend.wave_ft, euro.wave_ft, us.wave_ft) == (1.575, 2.756, 2.297)
        # ECMWF WAM has only the combined sea; GFS-Wave has partitions.
        assert euro.swell_ft is None
        assert us.swell_ft == 2.034
        # Sea temperature comes only from the blend.
        assert blend.sea_temp_f is not None
        assert euro.sea_temp_f is None

    def test_model_hours_share_the_weather_fields(self) -> None:
        marine = fresh(MODELS_MARINE)
        weather = {
            "hourly": {
                "time": marine["hourly"]["time"],
                "temperature_2m": [40] * len(marine["hourly"]["time"]),
            }
        }
        forecast = parse(marine, weather)
        assert forecast.hours[0].air_f == forecast.models["euro"][0].air_f == 40

    def test_one_model_missing_falls_back_with_a_warning(self) -> None:
        marine = fresh(MODELS_MARINE)
        marine["hourly"]["wave_height_ecmwf_wam025_renamed"] = marine["hourly"].pop(
            "wave_height_ecmwf_wam025"
        )
        forecast = parse(marine, None)
        assert set(forecast.models) == {"us"}
        assert any("no usable ecmwf_wam025 wave_height" in w for w in forecast.meta.warnings)


class TestHostileInput:
    @pytest.mark.parametrize(
        ("marine", "message"),
        [
            ("<html>", "not an object"),
            ([1, 2], "not an object"),
            ({"error": True, "reason": LONG}, r"Open-Meteo marine: x{200}$"),
            ({"hourly": {}}, "no hourly.time"),
            ({"hourly": {"time": "now"}}, "no hourly.time"),
        ],
    )
    def test_malformed_replies_raise(self, marine: Any, message: str) -> None:
        with pytest.raises(ValueError, match=message):
            parse(marine, None)

    def test_no_replies_raises(self) -> None:
        with pytest.raises(ValueError, match="no responses"):
            parse(None, None)

    def test_every_column_renamed_counts_as_missing(self) -> None:
        marine = fresh(MODELS_MARINE)
        marine["hourly"] = {
            (k if k == "time" else f"x_{k}"): v for k, v in marine["hourly"].items()
        }
        forecast = parse(marine, LIVE_WEATHER)
        assert "marine response has no usable values" in forecast.meta.warnings
        assert forecast.hours[0].wave_ft is None
        assert forecast.hours[0].air_f is not None
        with pytest.raises(ValueError, match="no usable values"):
            parse(marine, None)

    def test_implausible_values_become_none_and_neighbors_stay(self) -> None:
        marine = fresh(MODELS_MARINE)
        marine["hourly"]["wave_height_marine_best_match"][0] = -3
        marine["hourly"]["wave_height_ncep_gfswave025"][0] = 999
        marine["hourly"]["wave_period_marine_best_match"][1] = float("nan")
        forecast = parse(marine, None)
        assert forecast.hours[0].wave_ft is None
        assert forecast.models["us"][0].wave_ft is None
        assert forecast.models["euro"][0].wave_ft is not None
        assert forecast.hours[1].wave_period_s is None
        assert forecast.hours[1].wave_ft is not None

        weather = fresh(LIVE_WEATHER)
        weather["hourly"]["wind_speed_10m"][0] = 999
        weather["hourly"]["temperature_2m"][0] = "hot"
        weather["hourly"]["cloud_cover"][0] = 250
        first, second = parse(None, weather).hours[:2]
        assert (first.wind_mph, first.air_f, first.cloud_pct) == (None, None, None)
        assert second.wind_mph is not None

    def test_unreadable_times_drop_only_those_hours(self) -> None:
        weather = fresh(LIVE_WEATHER)
        weather["hourly"]["time"][3] = "not-a-time"
        weather["hourly"]["time"][4] = LONG
        weather["hourly"]["time"][5] = 12
        forecast = parse(None, weather)
        assert len(forecast.hours) == len(weather["hourly"]["time"]) - 3
        assert "dropped 3 hour(s) with an unreadable time" in forecast.meta.warnings


class TestFetch:
    def test_requests_both_apis_for_the_point(self) -> None:
        fetcher = FixtureFetcher(
            {
                r"^https://marine-api\.open-meteo\.com/v1/marine\?": FIXTURES
                / "models-2026-12-20/marine.json",
                r"^https://api\.open-meteo\.com/v1/forecast\?": FIXTURES
                / "live-2026-12-19/wx.json",
            }
        )
        forecast = open_meteo.fetch_forecast(fetcher, NOW, DEFAULT_SPOT.open_meteo)
        marine_url, weather_url = fetcher.requested
        marine = {k: v[0] for k, v in parse_qs(urlsplit(marine_url).query).items()}
        weather = {k: v[0] for k, v in parse_qs(urlsplit(weather_url).query).items()}
        common = {
            "latitude": "40.5842",
            "longitude": "-73.8122",
            "timezone": "America/New_York",
            "forecast_days": str(FORECAST_DAYS),
        }
        assert marine.items() >= {**common, "length_unit": "imperial"}.items()
        assert marine["models"] == "best_match,ecmwf_wam025,ncep_gfswave025"
        assert "secondary_swell_wave_period" in marine["hourly"].split(",")
        assert (
            weather.items()
            >= {
                **common,
                "wind_speed_unit": "mph",
                "temperature_unit": "fahrenheit",
            }.items()
        )
        assert "cloud_cover" in weather["hourly"].split(",")
        assert forecast.meta.urls == (marine_url, weather_url)
        assert set(forecast.models) == {"euro", "us"}

    def test_one_failed_request_is_survived(self) -> None:
        fetcher = FixtureFetcher(
            {
                r"marine-api": "<!doctype html><p>502</p>",
                r"api\.open-meteo\.com/v1/forecast": FIXTURES / "2026-12-09/wx.json",
            }
        )
        forecast = open_meteo.fetch_forecast(fetcher, NOW, DEFAULT_SPOT.open_meteo)
        assert forecast.meta.warnings == ("marine response missing",)
        assert forecast.hours[0].wave_ft is None
        assert forecast.hours[0].air_f == 43

    def test_both_failed_requests_raise(self) -> None:
        fetcher = FixtureFetcher({".": HttpError("HTTP 503", "u", 503)})
        with pytest.raises(HttpError):
            open_meteo.fetch_forecast(fetcher, NOW, DEFAULT_SPOT.open_meteo)
