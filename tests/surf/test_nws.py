"""NWS observation and hourly forecast parsing: unit handling, sanity limits, hostile input."""

from __future__ import annotations

import copy
import json
from datetime import UTC, datetime
from typing import Any

import pytest

from lifeboard.widgets.surf.models import NwsHourlyForecast, NwsObservation
from lifeboard.widgets.surf.sources import nws
from tests.surf.conftest import SURF_FIXTURES, FixtureFetcher

FIXTURES = SURF_FIXTURES / "public"
NOW = datetime(2026, 12, 9, 21, 31, tzinfo=UTC)
LONG = "x" * 200_000


def load(name: str) -> Any:
    return json.loads((FIXTURES / name).read_text())


def observation(body: Any) -> NwsObservation:
    return nws.parse_observation(body, station="KJFK", fetched_at=NOW, urls=())


def hourly(body: Any) -> NwsHourlyForecast:
    return nws.parse_hourly(body, fetched_at=NOW, urls=())


def period(**fields: Any) -> dict[str, Any]:
    return {
        "startTime": "2026-12-09T16:00:00-05:00",
        "endTime": "2026-12-09T17:00:00-05:00",
        **fields,
    }


class TestObservation:
    KJFK = load("2026-12-09/kjfk.json")

    def kjfk(self) -> dict[str, Any]:
        return copy.deepcopy(self.KJFK)

    def test_converts_kmh_to_mph_and_c_to_f(self) -> None:
        obs = observation(self.kjfk())
        assert obs.meta.source == "nws-obs"
        assert obs.station == "KJFK"
        assert obs.time == datetime(2026, 12, 9, 21, 30, tzinfo=UTC)
        assert obs.wind_mph == pytest.approx(11.124 * 0.621371)
        assert obs.wind_from_deg == 230
        assert round(obs.air_f or 0) == 45
        assert round(obs.feels_f or 0) == 41
        assert obs.text == "Clear"
        assert obs.visibility_mi == pytest.approx(10.0)

    def test_a_null_gust_stays_none_not_zero(self) -> None:
        assert observation(self.kjfk()).gust_mph is None

    def test_feels_like_falls_back_to_air_temperature(self) -> None:
        body = self.kjfk()
        body["properties"]["windChill"]["value"] = None
        obs = observation(body)
        assert obs.feels_f == obs.air_f

    def test_null_values_stay_none_and_unknown_units_warn(self) -> None:
        body = self.kjfk()
        props = body["properties"]
        props["temperature"]["value"] = None
        props["windDirection"]["value"] = None
        props["windSpeed"]["unitCode"] = "wmoUnit:furlong_fortnight-1"
        obs = observation(body)
        assert (obs.air_f, obs.wind_from_deg, obs.wind_mph) == (None, None, None)
        assert obs.meta.warnings[0].startswith("unknown speed unit")

    def test_quantitative_value_speed_units(self) -> None:
        assert nws.qv_speed_mph({"unitCode": "wmoUnit:m_s-1", "value": 10}) == pytest.approx(
            22.36936
        )
        assert nws.qv_speed_mph({"unitCode": "wmoUnit:km_h-1", "value": None}) is None

    def test_quantitative_value_distance_units(self) -> None:
        assert nws.qv_distance_mi({"unitCode": "wmoUnit:m", "value": 1609.344}) == pytest.approx(1)
        assert nws.qv_distance_mi({"unitCode": "wmoUnit:km", "value": 8}) == pytest.approx(4.97097)
        assert nws.qv_distance_mi({"unitCode": "wmoUnit:m", "value": None}) is None

    def test_visibility_in_an_unknown_unit_or_implausible_is_dropped(self) -> None:
        body = self.kjfk()
        body["properties"]["visibility"]["unitCode"] = "wmoUnit:league"
        obs = observation(body)
        assert obs.visibility_mi is None
        assert "unknown distance unit wmoUnit:league" in obs.meta.warnings
        body = self.kjfk()
        body["properties"]["visibility"]["value"] = 1e9
        assert observation(body).visibility_mi is None

    def test_live_set_parses(self) -> None:
        obs = observation(load("live-2026-12-19/kjfk.json"))
        assert obs.time == datetime(2026, 12, 20, 1, 51, tzinfo=UTC)
        assert obs.wind_from_deg == 340
        assert obs.gust_mph is None

    @pytest.mark.parametrize("body", [{}, None, "<html>", []])
    def test_no_properties_raises(self, body: Any) -> None:
        with pytest.raises(ValueError, match="no properties"):
            observation(body)

    def test_no_usable_values_raises(self) -> None:
        with pytest.raises(ValueError, match="no usable values"):
            observation({"properties": {}})

    def test_implausible_values_are_dropped_and_the_rest_kept(self) -> None:
        body = self.kjfk()
        body["properties"]["windSpeed"] = {"unitCode": "wmoUnit:km_h-1", "value": 1600}
        body["properties"]["temperature"] = {"unitCode": "wmoUnit:degC", "value": 800}
        obs = observation(body)
        assert obs.wind_mph is None
        assert obs.air_f is None
        assert obs.wind_from_deg is not None
        assert any(w.startswith("implausible wind speed") for w in obs.meta.warnings)

    def test_nan_and_numeric_strings_are_not_numbers(self) -> None:
        body = self.kjfk()
        body["properties"]["temperature"] = {"unitCode": "wmoUnit:degC", "value": "NaN"}
        body["properties"]["windDirection"] = {"unitCode": "wmoUnit:degree_(angle)", "value": "230"}
        body["properties"]["windGust"] = {"unitCode": "wmoUnit:km_h-1", "value": float("nan")}
        obs = observation(body)
        assert (obs.air_f, obs.wind_from_deg, obs.gust_mph) == (None, None, None)

    def test_an_unknown_temperature_unit_is_a_warning_not_a_conversion(self) -> None:
        body = self.kjfk()
        body["properties"]["temperature"] = {"unitCode": "wmoUnit:degK", "value": 275}
        obs = observation(body)
        assert obs.air_f is None
        assert "unknown temperature unit wmoUnit:degK" in obs.meta.warnings

    def test_long_hostile_text_is_cleaned_and_clamped(self) -> None:
        body = self.kjfk()
        body["properties"]["textDescription"] = f"Mostly\u0000 Cloudy‮​ {LONG}"
        body["properties"]["timestamp"] = "not a time"
        obs = observation(body)
        assert obs.text is not None
        assert obs.text.startswith("Mostly Cloudy x")
        assert len(obs.text) <= nws.SKY_TEXT_MAX
        assert obs.time is None

    def test_a_timestamp_without_offset_is_rejected(self) -> None:
        body = self.kjfk()
        body["properties"]["timestamp"] = "2026-12-09T21:30:00"
        assert observation(body).time is None


class TestHourly:
    def test_parses_periods_with_aware_times_and_compass_wind(self) -> None:
        forecast = hourly(load("2026-12-09/nwsh.json"))
        assert forecast.meta.source == "nws-hourly"
        assert len(forecast.periods) == 24
        first = forecast.periods[0]
        assert first.start == datetime(2026, 12, 9, 21, tzinfo=UTC)
        assert first.end == datetime(2026, 12, 9, 22, tzinfo=UTC)
        assert first.is_daytime is True
        assert (first.temp_f, first.wind_mph, first.wind_from_deg) == (50, 7, 270)
        assert (first.short_forecast, first.precip_pct) == ("Sunny", 0)

    def test_live_set_parses(self) -> None:
        forecast = hourly(load("live-2026-12-19/nwsh.json"))
        assert forecast.periods[0].start == datetime(2026, 12, 20, 2, tzinfo=UTC)

    @pytest.mark.parametrize(
        ("text", "expected"),
        [
            ("7 mph", (7, 7)),
            ("5 to 10 mph", (5, 10)),
            ("10 kt", (pytest.approx(11.50779), pytest.approx(11.50779))),
            ("", None),
            ("calm", None),
            (None, None),
            ("7 mph ", (7, 7)),
        ],
    )
    def test_wind_speed_text(self, text: Any, expected: Any) -> None:
        assert nws.parse_wind_speed(text) == expected

    def test_a_wind_range_becomes_its_midpoint(self) -> None:
        forecast = hourly(
            {"properties": {"periods": [period(windSpeed="5 to 10 mph", windDirection="NNW")]}}
        )
        assert forecast.periods[0].wind_mph == 7.5
        assert forecast.periods[0].wind_from_deg == 337.5

    def test_quantitative_value_temperature_and_wind(self) -> None:
        forecast = hourly(
            {
                "properties": {
                    "periods": [
                        period(
                            temperature={"unitCode": "wmoUnit:degC", "value": 10},
                            windSpeed={"unitCode": "wmoUnit:km_h-1", "value": 20},
                        ),
                        period(temperature=10, temperatureUnit="C"),
                    ]
                }
            }
        )
        assert forecast.periods[0].temp_f == 50
        assert forecast.periods[0].wind_mph == pytest.approx(20 * 0.621371)
        assert forecast.periods[1].temp_f == 50

    @pytest.mark.parametrize("body", [{"properties": {}}, {"properties": {"periods": "x"}}, None])
    def test_no_periods_raises(self, body: Any) -> None:
        with pytest.raises(ValueError, match="no periods"):
            hourly(body)

    def test_no_period_with_valid_times_raises(self) -> None:
        body = {"properties": {"periods": [{"startTime": "soon", "endTime": "later"}, "junk"]}}
        with pytest.raises(ValueError, match="no usable periods"):
            hourly(body)

    def test_bad_periods_are_dropped_bad_values_nulled_long_text_clamped(self) -> None:
        body = load("live-2026-12-19/nwsh.json")
        periods = body["properties"]["periods"]
        periods[0]["startTime"] = "garbage"
        periods[1].update(windSpeed="999 mph", temperature=-500, shortForecast=f"Sunny\u0007{LONG}")
        forecast = hourly(body)
        assert len(forecast.periods) == len(periods) - 1
        assert "dropped 1 period(s) without valid start/end times" in forecast.meta.warnings
        first = forecast.periods[0]
        assert first.wind_mph is None
        assert first.temp_f is None
        assert len(first.short_forecast) <= nws.SKY_TEXT_MAX
        assert "\u0007" not in first.short_forecast


class TestFetch:
    def test_observation_url_and_geojson_accept(self) -> None:
        fetcher = RecordingFetcher(
            {r"/stations/KJFK/observations/latest$": FIXTURES / "2026-12-09/kjfk.json"}
        )
        obs = nws.fetch_observation(fetcher, NOW)
        assert fetcher.requested == ["https://api.weather.gov/stations/KJFK/observations/latest"]
        assert fetcher.headers == [{"Accept": "application/geo+json"}]
        assert obs.meta.urls == tuple(fetcher.requested)
        assert obs.meta.fetched_at == NOW

    def test_hourly_gridpoint_url(self) -> None:
        fetcher = RecordingFetcher(
            {r"/gridpoints/OKX/41,37/forecast/hourly$": FIXTURES / "2026-12-09/nwsh.json"}
        )
        forecast = nws.fetch_hourly(fetcher, NOW)
        assert fetcher.requested == ["https://api.weather.gov/gridpoints/OKX/41,37/forecast/hourly"]
        assert fetcher.headers == [{"Accept": "application/geo+json"}]
        assert len(forecast.periods) == 24


class RecordingFetcher(FixtureFetcher):
    """``FixtureFetcher`` that also records the headers each JSON request sent."""

    def __init__(self, routes: Any) -> None:
        super().__init__(routes)
        self.headers: list[dict[str, str]] = []

    def get_json(self, url: str, *, headers: Any = None) -> Any:
        self.headers.append(dict(headers or {}))
        return super().get_json(url, headers=headers)
