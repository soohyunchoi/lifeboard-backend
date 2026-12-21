"""Tests for ``reduce.build_data``: precedence, isolation, carry-forward and statuses.

Bundles are built in code from small model instances, so these tests don't depend on any
parser. ``bundle()`` returns a run where every source is live; each test removes or
replaces the parts it is about.
"""

from __future__ import annotations

import json
import math
from collections.abc import Mapping
from dataclasses import replace
from datetime import UTC, date, datetime, timedelta
from pathlib import Path
from typing import Any, cast

import pytest

from lifeboard.widgets.surf.config import FORECAST_DAYS, SOURCE_TZ, SPOTS
from lifeboard.widgets.surf.derive import (
    computed_call_score,
    descriptor,
    round_to,
    score_forecast_hour,
    surf_face_height,
    tide_at,
    tide_between_extremes,
    tide_trend,
    wind_relation,
)
from lifeboard.widgets.surf.models import (
    Call,
    CoopsTidePredictions,
    DayOutlook,
    HalfDayOutlook,
    ModelForecast,
    NdbcBuoyObservation,
    NdbcSpectralPart,
    NwsHourlyForecast,
    NwsHourlyPeriod,
    NwsObservation,
    OpenMeteoForecast,
    OpenMeteoHour,
    SourceBundle,
    SourceMeta,
    SpotSources,
    SunTimes,
    SurfHour,
    SurfNow,
    SurfRange,
    SurfReport,
    SwellComponent,
    TideExtreme,
    TidePoint,
    Timed,
    WindReading,
)
from lifeboard.widgets.surf.payload import SurfData
from lifeboard.widgets.surf.reduce import (
    BUOY_MAX_AGE,
    FORECAST_CARRY_MAX_AGE_DAYS,
    NOW_CARRY_MAX_AGE,
    OBSERVATION_FRESH_FOR,
    NoSurfDataError,
    _tide_curve,
    build_data,
)

SAMPLE_PAYLOAD = Path(__file__).resolve().parent.parent / "fixtures" / "widgets" / "surf.json"

# 16:30 EST on Friday 2026-12-11, half an hour before last light.
NOW = datetime(2026, 12, 11, 21, 30, tzinfo=UTC)
TODAY = date(2026, 12, 11)
B90, B67 = SPOTS
NORMALS = {s.id: s.shore_normal_deg for s in SPOTS}


def local(day: date, hour: int, minute: int = 0) -> datetime:
    return datetime(day.year, day.month, day.day, hour, minute, tzinfo=SOURCE_TZ)


def meta(source: str, warnings: tuple[str, ...] = ()) -> SourceMeta:
    return SourceMeta(source=source, fetched_at=NOW - timedelta(minutes=1), warnings=warnings)


# ---------- Source factories ----------


def buoy(observed: datetime = NOW - timedelta(minutes=20), **overrides: Any) -> NdbcBuoyObservation:
    """Swell 1.3 ft at 11 s from SE, wind wave 0.7 ft at 4 s from SSW, water 53.4 °F."""
    fields: dict[str, Any] = {
        "meta": meta("ndbc"),
        "station": "44065",
        "latest_time": observed,
        "wave_height_ft": Timed(1.6, observed),
        "dominant_period_s": Timed(11, observed),
        "average_period_s": Timed(6, observed),
        "mean_wave_from_deg": Timed(135, observed),
        "water_temp_f": Timed(53.4, observed),
        "air_temp_f": Timed(46, observed),
        "wind_from_deg": Timed(240, observed),
        "wind_mph": Timed(12, observed),
        "gust_mph": Timed(15, observed),
        "swell": NdbcSpectralPart(1.3, 11, 135, observed),
        "wind_wave": NdbcSpectralPart(0.7, 4, 202.5, observed),
    }
    return NdbcBuoyObservation(**{**fields, **overrides})


def nws_obs(**overrides: Any) -> NwsObservation:
    """KJFK: 45 °F feeling 41, SW 7 mph gusting 12, sunny."""
    fields: dict[str, Any] = {
        "meta": meta("nws-obs"),
        "station": "KJFK",
        "time": NOW - timedelta(minutes=10),
        "text": "Sunny",
        "air_f": 45.4,
        "wind_from_deg": 230,
        "wind_mph": 7.2,
        "gust_mph": 12,
        "feels_f": 40.6,
        "visibility_mi": 10.0,
    }
    return NwsObservation(**{**fields, **overrides})


def nws_hourly(short_forecast: str = "Mostly Sunny then Chance Light Rain") -> NwsHourlyForecast:
    start = NOW.replace(minute=0)
    period = NwsHourlyPeriod(
        start, start + timedelta(hours=1), True, 45, 7.5, 230, short_forecast, 10
    )
    return NwsHourlyForecast(meta("nws-hourly"), (period,))


# A synthetic semidiurnal tide: 2 ± 2 ft, high at local midnight today.
TIDE_PERIOD = timedelta(hours=12, minutes=25)
TIDE_START = local(TODAY, 0)


def tide_height(t: datetime) -> float:
    return 2 + 2 * math.cos(2 * math.pi * ((t - TIDE_START) / TIDE_PERIOD))


def tide_extremes() -> tuple[TideExtreme, ...]:
    return tuple(
        TideExtreme(TIDE_START + k * TIDE_PERIOD / 2, 4.0 if k % 2 == 0 else 0.0,
                    "HI" if k % 2 == 0 else "LO")
        for k in range(11)
    )  # fmt: skip


def tide_points() -> tuple[TidePoint, ...]:
    return tuple(
        TidePoint(t, tide_height(t)) for t in (TIDE_START + timedelta(hours=h) for h in range(72))
    )


def coops() -> CoopsTidePredictions:
    return CoopsTidePredictions(meta("coops"), "8516881", tide_extremes(), tide_points())


def om_hour(t: datetime, **overrides: Any) -> OpenMeteoHour:
    """3 ft at 8 s from ESE with a light NW wind: a clean, small day."""
    fields: dict[str, Any] = {
        "time": t,
        "wave_ft": 3.0,
        "wave_from_deg": 120,
        "wave_period_s": 8,
        "swell_ft": 2.0,
        "swell_from_deg": 125,
        "swell_period_s": 9,
        "secondary_swell_ft": 0.6,
        "secondary_swell_from_deg": 170,
        "secondary_swell_period_s": 6,
        "wind_wave_ft": 0.5,
        "wind_wave_from_deg": 300,
        "wind_wave_period_s": 3,
        "sea_temp_f": 50.2,
        "air_f": 43.6,
        "feels_f": 38.2,
        "wind_mph": 8,
        "gust_mph": 14,
        "wind_from_deg": 320,
        "cloud_pct": 10,
        "visibility_mi": 9.34,
    }
    return OpenMeteoHour(**{**fields, **overrides})


def open_meteo(**overrides: Any) -> OpenMeteoForecast:
    """A full outlook of hours from local midnight today; the US model reads a foot smaller."""
    times = [TIDE_START + timedelta(hours=h) for h in range(24 * FORECAST_DAYS)]
    blend = tuple(om_hour(t, **overrides) for t in times)
    us = tuple(replace(h, wave_ft=h.wave_ft - 1 if h.wave_ft else None) for h in blend)
    return OpenMeteoForecast(meta("open-meteo"), blend, {"euro": blend, "us": us})


def days(
    call: Call, surf: SurfRange, wind: WindReading, n: int = FORECAST_DAYS
) -> tuple[DayOutlook, ...]:
    return tuple(
        DayOutlook(
            TODAY + timedelta(days=i),
            HalfDayOutlook("AM", surf, wind, call),
            HalfDayOutlook("PM", surf, wind, call),
        )
        for i in range(n)
    )


def hourly(call: Call, best: Call | None = None) -> tuple[SurfHour, ...]:
    """Hourly calls from now through tomorrow; ``best`` for 09:00 to 11:00 tomorrow."""
    start = NOW.replace(minute=0)
    out = []
    for h in range(30):
        t = start + timedelta(hours=h)
        lt = t.astimezone(SOURCE_TZ)
        in_best = best and lt.date() == TODAY + timedelta(days=1) and 9 <= lt.hour < 11
        out.append(SurfHour(t, call=best if in_best else call, wind=WindReading(8, 320)))
    return tuple(out)


def nycsurfco(spot_id: str, call: Call = Call.WORTH_A_LOOK, **now_overrides: Any) -> SurfReport:
    """A report with both wave models: GO SURF days on Euro, FIRING days on US."""
    now_fields: dict[str, Any] = {
        "as_of": NOW - timedelta(minutes=30),
        "surf": SurfRange(1, 2),
        "call": call,
        "swells": (
            SwellComponent(1.2, 9, 140, "PRIMARY"),
            SwellComponent(0.5, 6, 175, "SECONDARY"),
        ),
        "water_f": 52,
        "air_f": 44,
    }
    wind = WindReading(10, 320)
    euro = ModelForecast(
        hourly(Call.WORTH_A_LOOK, Call.GO_SURF), days(Call.GO_SURF, SurfRange(2, 3), wind)
    )
    us = ModelForecast(hourly(Call.DONT_BOTHER), days(Call.FIRING, SurfRange(3, 4, True), wind))
    return SurfReport(
        meta=meta(f"nycsurfco-{spot_id}"),
        spot_id=spot_id,
        now=SurfNow(**{**now_fields, **now_overrides}),
        hourly=euro.hourly,
        days=euro.days,
        models={"euro": euro, "us": us},
    )


def surfline(spot_id: str = "b90", **now_overrides: Any) -> SurfReport:
    """A single-model report: 2-3 ft now, FAIR mapped to GO SURF, 3-4 ft days."""
    now_fields: dict[str, Any] = {
        "as_of": NOW - timedelta(minutes=5),
        "surf": SurfRange(2, 3),
        "call": Call.GO_SURF,
        "native_rating": "FAIR",
        "swells": (
            SwellComponent(2.1, 10, 130, "PRIMARY"),
            SwellComponent(0.8, 7, 180, "SECONDARY"),
            SwellComponent(0.4, 4, 220, "WIND WAVE"),
        ),
        "wind": WindReading(9, 250, 13),
        "water_f": 51,
        "air_f": 42,
    }
    return SurfReport(
        meta=meta(f"surfline-{spot_id}"),
        spot_id=spot_id,
        now=SurfNow(**{**now_fields, **now_overrides}),
        hourly=hourly(Call.FIRING),
        days=days(Call.WORTH_A_LOOK, SurfRange(3, 4), WindReading(15, 200)),
        tide_points=tuple(TidePoint(p.time, p.height_ft + 1) for p in tide_points()),
        tide_extremes=tide_extremes(),
    )


def sun(day: date) -> SunTimes:
    return SunTimes(
        day, local(day, 6, 47), local(day, 7, 16), local(day, 16, 28), local(day, 16, 58)
    )


def bundle(
    *,
    spots: Mapping[str, SpotSources] | None = None,
    failures: Mapping[str, str] | None = None,
    **shared: Any,
) -> SourceBundle:
    """Every source live (Surfline off), unless replaced by the arguments."""
    om = open_meteo()
    default_spots = {
        "b90": SpotSources(nycsurfco=nycsurfco("b90"), open_meteo=om),
        "b67": SpotSources(nycsurfco=nycsurfco("b67"), open_meteo=om),
    }
    fields: dict[str, Any] = {
        "buoy": buoy(),
        "nws_obs": nws_obs(),
        "nws_hourly": nws_hourly(),
        "tides": coops(),
    }
    return SourceBundle(
        fetched_at=NOW,
        spots=dict(default_spots if spots is None else spots),
        sun_today=sun(TODAY),
        sun_tomorrow=sun(TODAY + timedelta(days=1)),
        failures=dict(failures or {}),
        **{**fields, **shared},
    )


def dead_bundle(spot_ids: tuple[str, ...] = ("b90", "b67")) -> SourceBundle:
    """Every source failed."""
    failures = {name: "timeout" for name in ("ndbc", "nws-obs", "nws-hourly", "coops")}
    failures["open-meteo"] = "timeout"
    for spot_id in spot_ids:
        failures[f"nycsurfco-{spot_id}"] = "HTTP 503"
    return bundle(
        spots={s: SpotSources() for s in spot_ids},
        failures=failures,
        buoy=None,
        nws_obs=None,
        nws_hourly=None,
        tides=None,
    )


def with_spot(b: SourceBundle, spot_id: str, **changes: Any) -> SourceBundle:
    return replace(b, spots={**b.spots, spot_id: replace(b.spots[spot_id], **changes)})


def spot(data: SurfData, spot_id: str) -> Any:
    return next(s for s in data["spots"] if s["id"] == spot_id)


def sample_previous() -> SurfData:
    return cast(SurfData, json.loads(SAMPLE_PAYLOAD.read_text())["data"])


# ---------- Shape ----------


def assert_same_shape(actual: Any, expected: Any, path: str = "data") -> None:
    """Every dict has the sample's keys; lists are checked element-wise against its first."""
    if actual is None or expected is None:
        return
    if isinstance(expected, dict):
        assert isinstance(actual, dict), path
        assert set(actual) - {"warnings"} == set(expected) - {"warnings"}, path
        for key in expected:
            if key != "sources":
                assert_same_shape(actual[key], expected[key], f"{path}.{key}")
    elif isinstance(expected, list):
        assert isinstance(actual, list), path
        for i, item in enumerate(actual):
            if expected:
                assert_same_shape(item, expected[0], f"{path}[{i}]")
    elif isinstance(expected, bool):
        assert isinstance(actual, bool), path
    elif isinstance(expected, int | float):
        assert isinstance(actual, int | float) and not isinstance(actual, bool), path
    else:
        assert type(actual) is type(expected), path


def test_live_run_matches_the_sample_payload_shape() -> None:
    data = build_data(with_spot(bundle(), "b90", surfline=surfline()), NOW, None)
    assert_same_shape(data, sample_previous())
    assert [s["id"] for s in data["spots"]] == ["b90", "b67"]
    assert data["model"] == "euro"
    # Serializable as-is, and stable: the same inputs give the same document.
    assert json.loads(json.dumps(data)) == data
    assert build_data(bundle(), NOW, None) == build_data(bundle(), NOW, None)


def test_sample_payload_is_internally_consistent() -> None:
    """The fixture stands in for a real run in tests and the dev loop, so it must add up."""
    envelope = json.loads(SAMPLE_PAYLOAD.read_text())
    generated = datetime.fromisoformat(envelope["generated_at"])
    assert generated == NOW
    data = sample_previous()

    for spot_data, cfg in zip(data["spots"], SPOTS, strict=True):
        assert spot_data["id"] == cfg.id
        assert (spot_data["lat"], spot_data["lon"]) == (cfg.location.lat, cfg.location.lon)
        assert spot_data["shore_normal_deg"] == round(cfg.shore_normal_deg)
        winds = [spot_data["now"]["wind"], spot_data["dawn"]["wind"]] + [
            half["wind"] for d in spot_data["days"] for half in (d["am"], d["pm"]) if half
        ]
        for w in winds:
            assert w["relation"] == wind_relation(w["from_deg"], cfg.shore_normal_deg)
        dates = [d["date"] for d in spot_data["days"]]
        assert dates == [(TODAY + timedelta(days=i)).isoformat() for i in range(len(dates))]
    assert len(data["spots"][0]["days"]) == FORECAST_DAYS

    tide: Any = data["conditions"]["tide"]
    points = [TidePoint(datetime.fromisoformat(p["time"]), p["height_ft"]) for p in tide["curve"]]
    assert len(points) == 49
    assert points[0].time == local(TODAY, 0)
    assert points[-1].time == local(TODAY + timedelta(days=2), 0)
    assert tide["height_ft"] == round_to(tide_at(points, NOW) or 0, 1)
    assert tide["trend"] == tide_trend(points, NOW)
    extremes = [datetime.fromisoformat(e["time"]) for e in tide["extremes"]]
    assert all(points[0].time <= t < points[-1].time for t in extremes)
    assert tide["next"] == next(
        e for e in tide["extremes"] if datetime.fromisoformat(e["time"]) > NOW
    )
    for spot_data in data["spots"]:
        dawn = datetime.fromisoformat(spot_data["dawn"]["time"])
        assert spot_data["dawn"]["tide"] == {
            "height_ft": round_to(tide_at(points, dawn) or 0, 1),
            "trend": tide_trend(points, dawn),
        }

    reading: Any = data["conditions"]["buoy"]
    assert timedelta(0) <= NOW - datetime.fromisoformat(reading["as_of"]) <= BUOY_MAX_AGE


def test_times_are_utc_iso() -> None:
    data = build_data(bundle(), NOW, None)
    b90 = spot(data, "b90")
    assert b90["now"]["as_of"] == "2026-12-11T21:10:00+00:00"
    assert data["conditions"]["sun"]["last_light"] == "2026-12-11T21:58:00+00:00"
    assert b90["best_window"]["end"].endswith("+00:00")


def test_naive_now_is_rejected() -> None:
    with pytest.raises(ValueError):
        build_data(bundle(), NOW.replace(tzinfo=None), None)


# ---------- Precedence ----------


def test_surf_now_precedence() -> None:
    b = bundle()
    live = with_spot(b, "b90", surfline=surfline())
    assert spot(build_data(live, NOW, None), "b90")["now"]["surf"] == {
        "min_ft": 2.0, "max_ft": 3.0, "plus": False,
    }  # fmt: skip
    assert spot(build_data(b, NOW, None), "b90")["now"]["surf"]["max_ft"] == 2.0
    # No forecaster at all: the heuristic on the buoy's primary swell and wind wave.
    no_reports = with_spot(b, "b90", nycsurfco=None)
    lo, hi = surf_face_height(
        [SwellComponent(1.3, 11, 135, "PRIMARY"), SwellComponent(0.7, 4, 202.5, "WIND WAVE")],
        B90.shore_normal_deg,
    )
    now = spot(build_data(no_reports, NOW, None), "b90")["now"]
    assert (now["surf"]["min_ft"], now["surf"]["max_ft"]) == (lo, hi)
    assert now["descriptor"] == "SHIN TO KNEE"


def test_call_now_precedence() -> None:
    b = with_spot(bundle(), "b90", nycsurfco=nycsurfco("b90", Call.FIRING), surfline=surfline())
    assert spot(build_data(b, NOW, None), "b90")["now"]["call"] == "FIRING"
    b = with_spot(b, "b90", nycsurfco=None)
    assert spot(build_data(b, NOW, None), "b90")["now"]["call"] == "GO SURF"
    b = with_spot(b, "b90", surfline=None)
    now = spot(build_data(b, NOW, None), "b90")["now"]
    expected = computed_call_score(
        (now["surf"]["min_ft"], now["surf"]["max_ft"]),
        shore_normal_deg=B90.shore_normal_deg,
        period_s=11,
        swell_from_deg=135,
        wind_mph=7.2,
        wind_from_deg=230,
        tide_ft=tide_at(tide_points(), NOW),
    ).call
    assert now["call"] == expected.value


def test_swells_buoy_first_with_secondary_from_the_forecaster() -> None:
    swells = spot(build_data(bundle(), NOW, None), "b90")["now"]["swells"]
    assert swells == [
        {"role": "PRIMARY", "height_ft": 1.3, "period_s": 11, "from_deg": 135},
        {"role": "SECONDARY", "height_ft": 0.5, "period_s": 6, "from_deg": 175},
        {"role": "WIND WAVE", "height_ft": 0.7, "period_s": 4, "from_deg": 203},
    ]


def test_swells_fall_through_buoy_then_reports_then_open_meteo() -> None:
    b = with_spot(bundle(buoy=None), "b90", surfline=surfline())
    assert spot(build_data(b, NOW, None), "b90")["now"]["swells"][0]["height_ft"] == 2.1
    b = with_spot(b, "b90", surfline=None)
    assert spot(build_data(b, NOW, None), "b90")["now"]["swells"][0]["height_ft"] == 1.2
    b = with_spot(b, "b90", nycsurfco=None)
    swells = spot(build_data(b, NOW, None), "b90")["now"]["swells"]
    assert [s["role"] for s in swells] == ["PRIMARY", "SECONDARY", "WIND WAVE"]
    assert swells[0]["height_ft"] == 2.0


def test_wind_precedence_and_relation_per_spot() -> None:
    b = with_spot(bundle(), "b90", surfline=surfline())
    wind = spot(build_data(b, NOW, None), "b90")["now"]["wind"]
    assert wind == {
        "mph": 7, "gust_mph": 12, "from_deg": 230,
        "relation": wind_relation(230, B90.shore_normal_deg),
    }  # fmt: skip
    b = replace(b, nws_obs=None)
    assert spot(build_data(b, NOW, None), "b90")["now"]["wind"]["from_deg"] == 250
    # B67 has no Surfline report of its own, so it skips straight to Open-Meteo.
    assert spot(build_data(b, NOW, None), "b67")["now"]["wind"]["from_deg"] == 320


def test_kjfk_gust_filled_from_the_model_when_missing() -> None:
    b = bundle(nws_obs=nws_obs(gust_mph=None))
    assert spot(build_data(b, NOW, None), "b90")["now"]["wind"]["gust_mph"] == 14


def test_calm_without_direction_borrows_one_but_a_wind_without_one_is_skipped() -> None:
    calm = bundle(nws_obs=nws_obs(wind_mph=0, wind_from_deg=None, gust_mph=None))
    assert spot(build_data(calm, NOW, None), "b90")["now"]["wind"]["mph"] == 0
    windy = bundle(nws_obs=nws_obs(wind_mph=12, wind_from_deg=None))
    assert spot(build_data(windy, NOW, None), "b90")["now"]["wind"]["mph"] == 8


def test_implausible_values_fall_through_to_the_next_source() -> None:
    b = bundle(nws_obs=nws_obs(wind_mph=999, air_f=float("nan")))
    b = with_spot(b, "b90", surfline=surfline(surf=SurfRange(-1, 2), wind=WindReading(9, 400)))
    data = build_data(b, NOW, None)
    now = spot(data, "b90")["now"]
    assert now["wind"]["from_deg"] == 320  # KJFK and Surfline winds rejected
    assert now["surf"]["max_ft"] == 2.0  # Surfline's negative range rejected
    assert data["conditions"]["air_f"] == 42  # KJFK's NaN rejected


def test_stale_observation_yields_to_a_fresher_source() -> None:
    old = NOW - OBSERVATION_FRESH_FOR - timedelta(minutes=1)
    b = with_spot(bundle(buoy=buoy(observed=old)), "b90", surfline=surfline())
    assert spot(build_data(b, NOW, None), "b90")["now"]["swells"][0]["height_ft"] == 2.1
    # With nothing fresher, the old reading still beats nothing.
    alone = with_spot(bundle(buoy=buoy(observed=old)), "b90", nycsurfco=None, open_meteo=None)
    now = spot(build_data(alone, NOW, None), "b90")["now"]
    assert now["swells"][0]["height_ft"] == 1.3
    assert now["as_of"] == old.isoformat()


# ---------- Per-spot isolation ----------


def test_a_spot_never_borrows_another_spots_report() -> None:
    failed_b67 = with_spot(bundle(), "b67", nycsurfco=None)
    failed_b67 = replace(failed_b67, failures={"nycsurfco-b67": "HTTP 503"})
    rich_b90 = with_spot(
        failed_b67, "b90", nycsurfco=nycsurfco("b90", Call.ALL_TIME), surfline=surfline()
    )
    bare_b90 = with_spot(failed_b67, "b90", nycsurfco=None, surfline=None)

    data = build_data(rich_b90, NOW, None)
    assert spot(data, "b90")["now"]["call"] == "ALL-TIME"
    # B67 is built only from shared sources, whatever B90's reports say.
    assert spot(data, "b67") == spot(build_data(bare_b90, NOW, None), "b67")
    assert spot(data, "b67")["now"]["call"] != "ALL-TIME"
    assert spot(data, "b67")["now"]["swells"][1]["height_ft"] == 0.6  # Open-Meteo's secondary
    assert data["sources"]["nycsurfco-b67"] == "failed"


# ---------- Outlook ----------


def test_days_follow_the_requested_model() -> None:
    euro = spot(build_data(bundle(), NOW, None), "b90")["days"]
    us = spot(build_data(bundle(), NOW, None, model="us"), "b90")["days"]
    assert len(euro) == FORECAST_DAYS
    assert [d["date"] for d in euro] == [
        (TODAY + timedelta(days=i)).isoformat() for i in range(FORECAST_DAYS)
    ]
    assert euro[1]["am"]["call"] == "GO SURF"
    assert us[1]["am"] == {
        "surf": {"min_ft": 3.0, "max_ft": 4.0, "plus": True},
        "call": "FIRING",
        "wind": {"mph": 10, "gust_mph": None, "from_deg": 320,
                 "relation": wind_relation(320, B90.shore_normal_deg)},
    }  # fmt: skip
    assert build_data(bundle(), NOW, None, model="us")["model"] == "us"


def test_days_surf_from_surfline_and_call_from_nycsurfco() -> None:
    b = with_spot(bundle(), "b90", surfline=surfline())
    half = spot(build_data(b, NOW, None), "b90")["days"][0]["pm"]
    assert half["surf"]["max_ft"] == 4.0  # Surfline
    assert half["wind"]["from_deg"] == 200  # wind from the same source as the surf
    assert half["call"] == "GO SURF"  # NYC Surf Co


def test_days_computed_from_open_meteo_without_a_forecaster() -> None:
    b = with_spot(bundle(), "b67", nycsurfco=None)
    euro = spot(build_data(b, NOW, None), "b67")["days"]
    us = spot(build_data(b, NOW, None, model="us"), "b67")["days"]
    assert len(euro) == FORECAST_DAYS
    assert euro[2]["am"]["call"] in {c.value for c in Call}
    assert euro[2]["am"]["wind"]["from_deg"] == 320
    # The US model reads a foot smaller, so its faces are smaller.
    assert us[2]["am"]["surf"]["max_ft"] < euro[2]["am"]["surf"]["max_ft"]


def test_trailing_days_without_data_are_dropped() -> None:
    short = replace(nycsurfco("b90"), models={})
    short = replace(short, days=short.days[:2])
    b = with_spot(bundle(), "b90", nycsurfco=short, open_meteo=None)
    assert len(spot(build_data(b, NOW, None), "b90")["days"]) == 2


def test_best_window_from_forecaster_calls() -> None:
    # After last light today, so the window comes from tomorrow's GO SURF hours.
    later = NOW + timedelta(hours=1)
    window = spot(build_data(bundle(), later, None), "b90")["best_window"]
    assert window == {
        "start": local(TODAY + timedelta(days=1), 9).astimezone(UTC).isoformat(),
        "end": local(TODAY + timedelta(days=1), 11).astimezone(UTC).isoformat(),
        "call": "GO SURF",
        "note": window["note"],
    }
    assert window["note"].startswith("TOMORROW")


def test_no_best_window_when_the_best_call_is_dont_bother() -> None:
    # The US model's hourly calls are DON'T BOTHER all day: no window, and nothing carried.
    data = build_data(bundle(), NOW + timedelta(hours=1), sample_previous(), model="us")
    assert spot(data, "b90")["best_window"] is None
    assert not any("best window" in w for w in data.get("warnings", []))
    # A flat Open-Meteo day without a forecaster is suppressed the same way.
    flat = OpenMeteoForecast(
        meta("open-meteo"),
        tuple(om_hour(TIDE_START + timedelta(hours=h), wave_ft=0.2) for h in range(48)),
    )
    b = with_spot(bundle(), "b67", nycsurfco=None, open_meteo=flat)
    assert spot(build_data(b, NOW, None), "b67")["best_window"] is None


def test_best_window_from_open_meteo_without_a_forecaster() -> None:
    b = with_spot(bundle(), "b67", nycsurfco=None)
    window = spot(build_data(b, NOW, None), "b67")["best_window"]
    assert window["start"] == NOW.isoformat()
    assert window["end"] == "2026-12-11T21:58:00+00:00"
    assert window["note"].startswith("LAST LIGHT")


# ---------- Dawn ----------

# Tomorrow's first light in the test sun table, and the forecast hour containing it.
DAWN = local(TODAY + timedelta(days=1), 6, 47)
DAWN_HOUR = local(TODAY + timedelta(days=1), 6)


def at_dawn(**fields: Any) -> tuple[SurfHour, ...]:
    """One forecast hour covering dawn; hours an hour either side carry decoys."""
    decoy = SurfHour(DAWN_HOUR, surf=SurfRange(9, 10), call=Call.ALL_TIME)
    return (
        replace(decoy, time=DAWN_HOUR - timedelta(hours=1)),
        SurfHour(DAWN_HOUR, **fields),
        replace(decoy, time=DAWN_HOUR + timedelta(hours=1)),
    )


def with_hourly(report: SurfReport, hours: tuple[SurfHour, ...]) -> SurfReport:
    """``report`` with ``hours`` as its default and every per-model hourly forecast."""
    models = {k: replace(v, hourly=hours) for k, v in report.models.items()}
    return replace(report, hourly=hours, models=models)


def nws_hourly_at(start: datetime, mph: float, from_deg: float) -> NwsHourlyForecast:
    period = NwsHourlyPeriod(
        start, start + timedelta(hours=1), False, 38, mph, from_deg, "Clear", 0
    )
    return NwsHourlyForecast(meta("nws-hourly"), (period,))


def dawn_of(b: SourceBundle, spot_id: str = "b90", **kwargs: Any) -> Any:
    now = kwargs.pop("now", NOW)
    return spot(build_data(b, now, kwargs.pop("previous", None), **kwargs), spot_id)["dawn"]


def om_dawn_score(spot_id: str, wave_ft: float = 3.0) -> Any:
    """What the Open-Meteo heuristic makes of the test hour at dawn."""
    return score_forecast_hour(
        wave_ft,
        8,
        120,
        shore_normal_deg=NORMALS[spot_id],
        wind_mph=8,
        wind_from_deg=320,
        tide_ft=tide_at(tide_points(), DAWN_HOUR),
    )


@pytest.mark.parametrize(
    ("now", "expected"),
    [
        (local(TODAY, 5), local(TODAY, 6, 47)),  # before first light: this morning
        (local(TODAY, 6, 47), DAWN),  # at first light: strictly after, so tomorrow
        (local(TODAY, 12), DAWN),  # during the day
        (NOW, DAWN),  # after sunset, before last light
        (local(TODAY, 22), DAWN),  # night
    ],
)
def test_dawn_time_is_the_next_first_light(now: datetime, expected: datetime) -> None:
    assert dawn_of(bundle(), now=now)["time"] == expected.astimezone(UTC).isoformat()


def test_dawn_time_is_truncated_to_the_minute() -> None:
    tomorrow = sun(TODAY + timedelta(days=1))
    b = replace(bundle(), sun_tomorrow=replace(tomorrow, first_light=DAWN + timedelta(seconds=59)))
    assert dawn_of(b)["time"] == "2026-12-12T11:47:00+00:00"


def test_no_dawn_without_a_future_first_light() -> None:
    after_both = local(TODAY + timedelta(days=1), 8)
    assert dawn_of(bundle(), now=after_both) is None
    b = replace(bundle(), sun_tomorrow=replace(sun(TODAY + timedelta(days=1)), first_light=None))
    assert dawn_of(b) is None


def test_dawn_from_the_default_run() -> None:
    expected = om_dawn_score("b90")
    lo, hi = expected.surf_ft
    assert dawn_of(bundle()) == {
        "time": "2026-12-12T11:47:00+00:00",
        "surf": {"min_ft": lo, "max_ft": hi, "plus": False},  # Open-Meteo heuristic
        "descriptor": descriptor(hi),
        "call": "WORTH A LOOK",  # NYC Surf Co's Euro hour
        "swell": {"role": "PRIMARY", "height_ft": 2.0, "period_s": 9, "from_deg": 125},
        "wind": {"mph": 8, "gust_mph": 14, "from_deg": 320,
                 "relation": wind_relation(320, B90.shore_normal_deg)},
        "tide": {
            "height_ft": round_to(tide_at(tide_points(), DAWN) or 0, 1),
            "trend": tide_trend(tide_points(), DAWN),
        },
        "stale": False,
    }  # fmt: skip


def test_dawn_surf_precedence() -> None:
    sl = with_hourly(surfline(), at_dawn(surf=SurfRange(3, 4, True)))
    nsc = with_hourly(nycsurfco("b90"), at_dawn(surf=SurfRange(2, 3)))
    b = with_spot(bundle(), "b90", surfline=sl, nycsurfco=nsc)
    dawn = dawn_of(b)
    assert dawn["surf"] == {"min_ft": 3.0, "max_ft": 4.0, "plus": True}
    assert dawn["descriptor"] == descriptor(4.0)
    b = with_spot(b, "b90", surfline=None)
    assert dawn_of(b)["surf"] == {"min_ft": 2.0, "max_ft": 3.0, "plus": False}
    # An implausible forecaster range falls through to the heuristic.
    b = with_spot(b, "b90", nycsurfco=with_hourly(nsc, at_dawn(surf=SurfRange(-1, 3))))
    assert dawn_of(b)["surf"]["max_ft"] == om_dawn_score("b90").surf_ft[1]


def test_dawn_open_meteo_follows_the_model_then_the_blend() -> None:
    b = with_spot(bundle(), "b90", nycsurfco=None)
    euro, us = dawn_of(b), dawn_of(b, model="us")
    assert euro["surf"]["max_ft"] == om_dawn_score("b90", 3.0).surf_ft[1]
    assert us["surf"]["max_ft"] == om_dawn_score("b90", 2.0).surf_ft[1]
    assert us["call"] == om_dawn_score("b90", 2.0).score.call.value
    # Without per-model hours, the best-match blend fills in.
    om = open_meteo()
    blend_only = with_spot(b, "b90", open_meteo=replace(om, models={}))
    assert dawn_of(blend_only, model="us")["surf"] == euro["surf"]


def test_dawn_call_precedence() -> None:
    sl = with_hourly(surfline(), at_dawn(call=Call.GO_SURF))
    nsc = with_hourly(nycsurfco("b90"), at_dawn(call=Call.FIRING))
    b = with_spot(bundle(), "b90", surfline=sl, nycsurfco=nsc)
    assert dawn_of(b)["call"] == "FIRING"
    b = with_spot(b, "b90", nycsurfco=None)
    assert dawn_of(b)["call"] == "GO SURF"
    b = with_spot(b, "b90", surfline=None)
    assert dawn_of(b)["call"] == om_dawn_score("b90").score.call.value
    # The requested model's hourly call: NYC Surf Co's US hours are DON'T BOTHER.
    assert dawn_of(bundle(), model="us")["call"] == "DON'T BOTHER"


def test_dawn_swell_precedence() -> None:
    sl = with_hourly(
        surfline(),
        at_dawn(swells=(SwellComponent(0.5, 4, 220, "WIND WAVE"),
                        SwellComponent(2.4, 12, 140, "PRIMARY"))),
    )  # fmt: skip
    nsc = with_hourly(nycsurfco("b90"), at_dawn(swells=(SwellComponent(1.6, 10, 150),)))
    b = with_spot(bundle(), "b90", surfline=sl, nycsurfco=nsc)
    assert dawn_of(b)["swell"] == {
        "role": "PRIMARY", "height_ft": 2.4, "period_s": 12, "from_deg": 140,
    }  # fmt: skip
    # An unlabelled first component is promoted to PRIMARY.
    b = with_spot(b, "b90", surfline=None)
    assert dawn_of(b)["swell"] == {
        "role": "PRIMARY", "height_ft": 1.6, "period_s": 10, "from_deg": 150,
    }  # fmt: skip
    # A lone wind wave is not a primary swell, so Open-Meteo's partition fills in.
    lone = at_dawn(swells=(SwellComponent(0.5, 4, 220, "WIND WAVE"),))
    b = with_spot(b, "b90", nycsurfco=with_hourly(nsc, lone))
    assert dawn_of(b)["swell"]["height_ft"] == 2.0


def test_dawn_wind_precedence_and_relation_per_spot() -> None:
    sl = with_hourly(surfline(), at_dawn(wind=WindReading(14, 200, 20)))
    b = with_spot(bundle(nws_hourly=nws_hourly_at(DAWN_HOUR, 6, 239)), "b90", surfline=sl)
    data = build_data(b, NOW, None)
    # 239° is exactly 75° off B90's normal but 73° off B67's.
    assert spot(data, "b90")["dawn"]["wind"] == {
        "mph": 6, "gust_mph": None, "from_deg": 239, "relation": "cross-shore",
    }  # fmt: skip
    assert spot(data, "b67")["dawn"]["wind"]["relation"] == "cross-onshore"
    # NWS covers a different hour: Surfline, then (for B67, which has none) Open-Meteo.
    b = replace(b, nws_hourly=nws_hourly_at(DAWN_HOUR - timedelta(hours=1), 6, 239))
    data = build_data(b, NOW, None)
    assert spot(data, "b90")["dawn"]["wind"]["from_deg"] == 200
    assert spot(data, "b90")["dawn"]["wind"]["gust_mph"] == 20
    assert spot(data, "b67")["dawn"]["wind"]["from_deg"] == 320
    # An implausible NWS wind falls through too.
    b = replace(b, nws_hourly=nws_hourly_at(DAWN_HOUR, 400, 239))
    assert dawn_of(b)["wind"]["from_deg"] == 200


def test_dawn_tide_from_the_published_tide() -> None:
    # CO-OPS hourly heights, interpolated at dawn itself rather than at the hour.
    tide = dawn_of(bundle())["tide"]
    assert tide == {
        "height_ft": round_to(tide_at(tide_points(), DAWN) or 0, 1),
        "trend": tide_trend(tide_points(), DAWN),
    }
    # Without CO-OPS, the tide the payload publishes (here Surfline's) is used.
    b = with_spot(bundle(tides=None), "b90", surfline=surfline())
    assert dawn_of(b)["tide"]["height_ft"] == round_to((tide_at(tide_points(), DAWN) or 0) + 1, 1)


def test_dawn_tide_from_carried_extremes() -> None:
    previous = sample_previous()
    for s in previous["spots"]:
        s["dawn"] = None
    prev_tide: Any = previous["conditions"]["tide"]
    b = with_spot(dead_bundle(), "b90", open_meteo=open_meteo())
    now = datetime(2026, 12, 11, 22, 0, tzinfo=UTC)
    # The carried curve covers dawn, so it gives the height and trend there.
    points = [
        TidePoint(datetime.fromisoformat(p["time"]), p["height_ft"]) for p in prev_tide["curve"]
    ]
    dawn = datetime.fromisoformat(spot(build_data(b, now, previous), "b90")["dawn"]["time"])
    assert spot(build_data(b, now, previous), "b90")["dawn"]["tide"] == {
        "height_ft": round_to(tide_at(points, dawn) or 0, 1),
        "trend": tide_trend(points, dawn),
    }
    # Without a curve, extremes that end before dawn leave the dawn tide unknown.
    prev_tide["curve"] = []
    prev_tide["extremes"] = [
        e for e in prev_tide["extremes"] if datetime.fromisoformat(e["time"]) < dawn
    ][:4]
    data = build_data(b, now, previous)
    assert data["conditions"]["tide"]["stale"] is True
    assert spot(data, "b90")["dawn"]["tide"] is None
    # Extremes that bracket dawn give the half-cosine height and the trend toward the next.
    prev_tide["extremes"] = [
        {"type": e.type, "time": e.time.isoformat(), "height_ft": e.height_ft}
        for e in tide_extremes()
    ]
    tide = spot(build_data(b, now, previous), "b90")["dawn"]["tide"]
    nxt = next(e for e in tide_extremes() if e.time > DAWN)
    assert tide == {
        "height_ft": round_to(tide_between_extremes(tide_extremes(), DAWN) or 0, 1),
        "trend": "rising" if nxt.type == "HI" else "falling",
    }


def test_dawn_fields_are_none_where_nothing_covers_them() -> None:
    # B67 with no forecaster, no model and no NWS hourly: only the tide is known.
    b = with_spot(bundle(nws_hourly=None), "b67", nycsurfco=None, open_meteo=None)
    dawn = dawn_of(b, "b67")
    assert {k: dawn[k] for k in ("surf", "descriptor", "call", "swell", "wind")} == dict.fromkeys(
        ("surf", "descriptor", "call", "swell", "wind")
    )
    assert dawn["tide"] is not None
    assert dawn["stale"] is False
    # Without a tide either there is nothing to say.
    assert dawn_of(replace(b, tides=None), "b67") is None
    # A forecaster that only covers other hours leaves the dawn hour uncovered.
    far = with_hourly(
        nycsurfco("b67"), (SurfHour(DAWN_HOUR + timedelta(hours=3), call=Call.FIRING),)
    )
    assert dawn_of(with_spot(b, "b67", nycsurfco=far), "b67")["call"] is None


def test_dawn_is_isolated_per_spot() -> None:
    rich = with_hourly(
        nycsurfco("b90", Call.ALL_TIME),
        at_dawn(surf=SurfRange(6, 8), call=Call.ALL_TIME, wind=WindReading(5, 320)),
    )
    b67_bare = with_spot(bundle(), "b67", nycsurfco=None)
    with_rich_b90 = with_spot(b67_bare, "b90", nycsurfco=rich, surfline=surfline())
    with_bare_b90 = with_spot(b67_bare, "b90", nycsurfco=None)
    assert dawn_of(with_rich_b90)["call"] == "ALL-TIME"
    assert dawn_of(with_rich_b90, "b67") == dawn_of(with_bare_b90, "b67")
    assert dawn_of(with_rich_b90, "b67")["call"] != "ALL-TIME"


def test_dawn_carried_forward_while_ahead() -> None:
    previous = sample_previous()
    now = NOW + timedelta(minutes=30)
    data = build_data(dead_bundle(), now, previous)
    for i, spot_id in enumerate(("b90", "b67")):
        assert spot(data, spot_id)["dawn"] == {**previous["spots"][i]["dawn"], "stale": True}
    assert data["sources"]["nws-hourly"] == "carried"
    assert any(w == "b90 dawn: no live source; carried forward" for w in data["warnings"])
    # Once the carried dawn has passed it is dropped.
    prev_dawn = datetime.fromisoformat(previous["spots"][0]["dawn"]["time"])  # type: ignore[index]
    assert spot(build_data(dead_bundle(), prev_dawn, previous), "b90")["dawn"] is None


def test_carried_dawn_beats_a_tide_only_dawn() -> None:
    previous = sample_previous()
    b = replace(dead_bundle(), tides=coops(), failures={})
    dawn = spot(build_data(b, NOW, previous), "b90")["dawn"]
    assert dawn["stale"] is True
    assert dawn["call"] == previous["spots"][0]["dawn"]["call"]  # type: ignore[index]


def test_malformed_previous_dawn_is_not_carried() -> None:
    previous = sample_previous()
    previous["spots"][0]["dawn"] = cast(Any, {"time": "not a time"})
    previous["conditions"]["tide"] = None  # a carried tide would publish a tide-only dawn
    data = build_data(dead_bundle(), NOW, previous)
    assert spot(data, "b90")["dawn"] is None
    assert "b90 dawn: previous payload unreadable; not carried" in data["warnings"]


def test_bad_forecast_data_costs_only_the_dawn_section() -> None:
    naive = DAWN_HOUR.replace(tzinfo=None)
    broken = with_hourly(nycsurfco("b90"), (SurfHour(naive, call=Call.FIRING),))
    dawn = dawn_of(with_spot(bundle(), "b90", nycsurfco=broken))
    # The naive hour is skipped; the computed score fills the call.
    assert dawn["call"] == om_dawn_score("b90").score.call.value


# ---------- Tide and conditions ----------


def test_tide_from_coops() -> None:
    tide = build_data(bundle(), NOW, None)["conditions"]["tide"]
    assert tide["station"] == "8516881"
    assert tide["station_name"] == "E Rockaway Inlet"
    assert tide["height_ft"] == round_to(tide_at(tide_points(), NOW) or 0, 1)
    assert tide["stale"] is False
    nxt = next(e for e in tide_extremes() if e.time > NOW)
    # Published times are truncated to the minute.
    expected_next = nxt.time.astimezone(UTC).replace(second=0, microsecond=0)
    assert tide["next"]["time"] == expected_next.isoformat()
    assert tide["trend"] == ("rising" if nxt.type == "HI" else "falling")
    shown = {
        datetime.fromisoformat(e["time"]).astimezone(SOURCE_TZ).date() for e in tide["extremes"]
    }
    assert shown == {TODAY, TODAY + timedelta(days=1)}
    assert len(tide["extremes"]) < len(tide_extremes())  # the third day is left out


def test_tide_falls_back_to_surfline() -> None:
    b = with_spot(bundle(tides=None), "b90", surfline=surfline())
    tide = build_data(b, NOW, None)["conditions"]["tide"]
    assert tide["station"] == "surfline"
    assert tide["height_ft"] == round_to((tide_at(tide_points(), NOW) or 0) + 1, 1)


def test_conditions() -> None:
    c = build_data(bundle(), NOW, None)["conditions"]
    assert (c["water_f"], c["air_f"], c["feels_f"]) == (53, 45, 41)
    assert c["wetsuit"] == {"suit": "4/3", "extras": ["BOOTS", "GLOVES"]}
    assert c["sky"] == "MOSTLY SUNNY"


def test_conditions_fall_back_to_reports_and_open_meteo() -> None:
    b = bundle(buoy=None, nws_obs=None, nws_hourly=None)
    c = build_data(b, NOW, None)["conditions"]
    assert c["water_f"] == 52  # NYC Surf Co
    assert (c["air_f"], c["feels_f"]) == (44, 38)  # Open-Meteo
    assert c["sky"] == "CLEAR"  # Open-Meteo cloud cover, after the 16:28 sunset


def test_tide_curve_spans_two_local_days_hourly() -> None:
    curve = build_data(bundle(), NOW, None)["conditions"]["tide"]["curve"]
    times = [datetime.fromisoformat(p["time"]) for p in curve]
    assert len(curve) == 49
    assert times[0] == local(TODAY, 0)
    assert times[-1] == local(TODAY + timedelta(days=2), 0)
    assert all(b - a == timedelta(hours=1) for a, b in zip(times, times[1:], strict=False))
    assert all(p["time"].endswith("+00:00") for p in curve)
    assert [p["height_ft"] for p in curve] == [round_to(tide_height(t), 2) for t in times]


def test_tide_curve_follows_the_published_tide_source() -> None:
    b = with_spot(bundle(tides=None), "b90", surfline=surfline())
    curve = build_data(b, NOW, None)["conditions"]["tide"]["curve"]
    assert curve[0]["height_ft"] == round_to(tide_height(local(TODAY, 0)) + 1, 2)


@pytest.mark.parametrize(
    ("day", "points"),
    [(date(2026, 3, 8), 48), (date(2026, 11, 1), 50), (date(2026, 12, 11), 49)],
)
def test_tide_curve_is_hourly_across_dst_changes(day: date, points: int) -> None:
    start = local(day, 0) - timedelta(hours=1)
    series = [TidePoint(start + timedelta(hours=h), 1.0) for h in range(60)]
    curve = _tide_curve(series, day)
    assert len(curve) == points
    assert datetime.fromisoformat(curve[-1]["time"]) == local(day + timedelta(days=2), 0)


def test_tide_curve_leaves_out_hours_no_source_covers() -> None:
    short = [p for p in tide_points() if p.time < local(TODAY + timedelta(days=1), 6)]
    b = bundle(tides=CoopsTidePredictions(meta("coops"), "8516881", tide_extremes(), tuple(short)))
    curve = build_data(b, NOW, None)["conditions"]["tide"]["curve"]
    assert len(curve) == 24 + 6
    assert datetime.fromisoformat(curve[-1]["time"]) == local(TODAY + timedelta(days=1), 5)


def test_spot_identity_comes_from_config() -> None:
    for spot_data, cfg in zip(build_data(bundle(), NOW, None)["spots"], SPOTS, strict=True):
        assert (spot_data["lat"], spot_data["lon"]) == (cfg.location.lat, cfg.location.lon)
        assert spot_data["shore_normal_deg"] == round(cfg.shore_normal_deg)
        assert isinstance(spot_data["shore_normal_deg"], int)


def test_buoy_reading_with_the_model_beside_it() -> None:
    assert build_data(bundle(), NOW, None)["conditions"]["buoy"] == {
        "station": "44065",
        "as_of": "2026-12-11T21:10:00+00:00",
        "height_ft": 1.6,
        "period_s": 11,
        "from_deg": 135,
        "model_height_ft": 3.0,
    }
    # The US model reads a foot smaller; without the requested model, the blend stands in.
    assert (
        build_data(bundle(), NOW, None, model="us")["conditions"]["buoy"]["model_height_ft"] == 2.0
    )
    om = replace(open_meteo(), models={})
    b = bundle(spots={"b90": SpotSources(open_meteo=om), "b67": SpotSources(open_meteo=om)})
    assert build_data(b, NOW, None, model="us")["conditions"]["buoy"]["model_height_ft"] == 3.0


def test_buoy_fields_are_optional_but_its_height_is_not() -> None:
    b = bundle(buoy=buoy(dominant_period_s=None, mean_wave_from_deg=Timed(400, NOW)))
    reading = build_data(b, NOW, None)["conditions"]["buoy"]
    assert (reading["period_s"], reading["from_deg"]) == (None, None)
    no_model = bundle(spots={"b90": SpotSources(), "b67": SpotSources(nycsurfco=nycsurfco("b67"))})
    assert build_data(no_model, NOW, None)["conditions"]["buoy"]["model_height_ft"] is None
    assert (
        build_data(bundle(buoy=buoy(wave_height_ft=None)), NOW, None)["conditions"]["buoy"] is None
    )
    assert build_data(bundle(buoy=None), NOW, None)["conditions"]["buoy"] is None


def test_old_buoy_reading_is_not_published() -> None:
    old = NOW - BUOY_MAX_AGE - timedelta(minutes=1)
    assert build_data(bundle(buoy=buoy(old)), NOW, None)["conditions"]["buoy"] is None
    edge = NOW - BUOY_MAX_AGE
    assert build_data(bundle(buoy=buoy(edge)), NOW, None)["conditions"]["buoy"] is not None


def test_visibility_from_kjfk_then_open_meteo() -> None:
    assert build_data(bundle(), NOW, None)["conditions"]["visibility_mi"] == 10.0
    no_vis = bundle(nws_obs=nws_obs(visibility_mi=None))
    assert build_data(no_vis, NOW, None)["conditions"]["visibility_mi"] == 9.3
    om = open_meteo(visibility_mi=None)
    b = bundle(
        nws_obs=None,
        spots={"b90": SpotSources(open_meteo=om), "b67": SpotSources(open_meteo=om)},
    )
    assert build_data(b, NOW, None)["conditions"]["visibility_mi"] is None


# ---------- Carry-forward ----------


def test_now_carried_forward_when_every_source_fails() -> None:
    previous = sample_previous()
    for s in previous["spots"]:
        s["dawn"] = None  # the carried dawn would mark nws-hourly as carried
    now = NOW + timedelta(minutes=30)
    data = build_data(dead_bundle(), now, previous)
    b90 = spot(data, "b90")
    assert b90["now"] == {**previous["spots"][0]["now"], "stale": True}
    assert data["sources"]["ndbc"] == "carried"
    assert data["sources"]["nycsurfco-b90"] == "carried"
    assert data["sources"]["nws-hourly"] == "failed"  # feeds nothing that was carried
    assert any("carried forward" in w for w in data.get("warnings", []))


def test_carried_now_expires() -> None:
    previous = sample_previous()
    b90_now: Any = previous["spots"][0]["now"]
    as_of = datetime.fromisoformat(b90_now["as_of"])
    late = as_of + NOW_CARRY_MAX_AGE + timedelta(minutes=1)
    data = build_data(dead_bundle(), late, previous)
    assert spot(data, "b90")["now"] is None
    assert spot(data, "b90")["days"]  # the outlook lasts longer


def test_days_carried_forward_dropping_past_days() -> None:
    previous = sample_previous()
    next_morning = local(TODAY + timedelta(days=1), 9)
    days_ = spot(build_data(dead_bundle(), next_morning, previous), "b90")["days"]
    assert [d["date"] for d in days_] == [
        (TODAY + timedelta(days=i)).isoformat() for i in range(1, FORECAST_DAYS)
    ]
    too_late = local(TODAY + timedelta(days=FORECAST_CARRY_MAX_AGE_DAYS + 1), 9)
    with pytest.raises(NoSurfDataError):
        build_data(dead_bundle(), too_late, previous)


def test_repeated_carries_do_not_extend_the_forecast_age() -> None:
    previous = sample_previous()
    day2 = build_data(dead_bundle(), local(TODAY + timedelta(days=1), 9), previous)
    assert spot(day2, "b90")["days"]
    day3 = local(TODAY + timedelta(days=2), 9)
    with pytest.raises(NoSurfDataError):
        build_data(dead_bundle(), day3, day2)


def test_tide_carried_forward_and_recomputed() -> None:
    previous = sample_previous()
    now = datetime(2026, 12, 11, 22, 0, tzinfo=UTC)
    tide = build_data(dead_bundle(), now, previous)["conditions"]["tide"]
    assert tide["stale"] is True
    assert tide["next"] == {"type": "HI", "time": "2026-12-12T00:49:00+00:00", "height_ft": 3.6}
    assert tide["trend"] == "rising"
    assert 0.1 < tide["height_ft"] < 3.6
    # The carried curve stands in for the hourly predictions.
    points = [TidePoint(datetime.fromisoformat(p["time"]), p["height_ft"]) for p in tide["curve"]]
    assert tide["height_ft"] == round_to(tide_at(points, now) or 0, 1)
    assert tide["curve"] == previous["conditions"]["tide"]["curve"]  # type: ignore[index]
    # Past the end of both the carried curve and extremes the tide is unknown, so it isn't
    # carried. The forecasters are live so that there is still something to publish.
    after = datetime(2026, 12, 13, 6, 0, tzinfo=UTC)
    data = build_data(replace(bundle(), tides=None), after, previous)
    assert data["conditions"]["tide"] is None
    assert data["sources"]["coops"] == "failed"


def test_carried_curve_keeps_the_hours_still_in_its_span() -> None:
    previous = sample_previous()
    prev_curve: Any = previous["conditions"]["tide"]["curve"]  # type: ignore[index]
    next_morning = local(TODAY + timedelta(days=1), 9)
    tide = build_data(dead_bundle(), next_morning, previous)["conditions"]["tide"]
    # Tomorrow's midnight onward: the second half of the old span.
    assert tide["curve"] == prev_curve[24:]
    assert datetime.fromisoformat(tide["curve"][0]["time"]) == local(TODAY + timedelta(days=1), 0)


def test_tide_carried_from_a_payload_without_a_curve() -> None:
    previous = sample_previous()
    del previous["conditions"]["tide"]["curve"]  # type: ignore[index, misc]
    now = datetime(2026, 12, 11, 22, 0, tzinfo=UTC)
    tide = build_data(dead_bundle(), now, previous)["conditions"]["tide"]
    assert tide["stale"] is True
    assert tide["curve"] == []
    assert 0.1 < tide["height_ft"] < 3.6


def test_buoy_carried_while_young_enough() -> None:
    previous = sample_previous()
    prev_buoy: Any = previous["conditions"]["buoy"]
    as_of = datetime.fromisoformat(prev_buoy["as_of"])
    data = build_data(dead_bundle(), NOW, previous)
    assert data["conditions"]["buoy"] == prev_buoy
    assert data["sources"]["ndbc"] == "carried"
    assert "buoy: no live reading; carried forward" in data["warnings"]
    late = build_data(
        replace(bundle(), buoy=None), as_of + BUOY_MAX_AGE + timedelta(minutes=1), previous
    )
    assert late["conditions"]["buoy"] is None
    # A live buoy without a usable height still lets a recent reading through.
    live = build_data(bundle(buoy=buoy(wave_height_ft=None)), NOW, previous)
    assert live["conditions"]["buoy"] == prev_buoy


def test_malformed_previous_buoy_is_not_carried() -> None:
    previous = sample_previous()
    previous["conditions"]["buoy"] = cast(Any, {"as_of": "yesterday"})
    data = build_data(replace(bundle(), buoy=None), NOW, previous)
    assert data["conditions"]["buoy"] is None
    assert "buoy: previous payload unreadable; not carried" in data["warnings"]


def test_window_carried_until_it_ends() -> None:
    previous = sample_previous()
    during = datetime(2026, 12, 11, 21, 45, tzinfo=UTC)
    assert (
        spot(build_data(dead_bundle(), during, previous), "b90")["best_window"]
        == (previous["spots"][0]["best_window"])
    )
    after = datetime(2026, 12, 11, 22, 0, tzinfo=UTC)
    assert spot(build_data(dead_bundle(), after, previous), "b90")["best_window"] is None


def test_live_sections_are_not_carried() -> None:
    data = build_data(bundle(), NOW, sample_previous())
    assert spot(data, "b90")["now"]["stale"] is False
    assert spot(data, "b90")["dawn"]["stale"] is False
    assert data["conditions"]["tide"]["stale"] is False
    assert data["conditions"]["buoy"]["as_of"] == "2026-12-11T21:10:00+00:00"
    assert "carried" not in data["sources"].values()


def test_malformed_previous_is_ignored() -> None:
    for previous in ({"spots": "nope", "conditions": None}, {"spots": [{"id": "b90", "now": {}}]}):
        data = build_data(bundle(), NOW, cast(SurfData, previous))
        assert spot(data, "b90")["now"]["stale"] is False
    with pytest.raises(NoSurfDataError):
        build_data(dead_bundle(), NOW, cast(SurfData, {"spots": [{"id": "b90", "now": 3}]}))


# ---------- Statuses ----------


def test_statuses_cover_every_source() -> None:
    data = build_data(bundle(), NOW, None, disabled={"surfline-b90"})
    assert data["sources"] == {
        "ndbc": "live",
        "nws-obs": "live",
        "nws-hourly": "live",
        "coops": "live",
        "open-meteo": "live",
        "nycsurfco-b90": "live",
        "nycsurfco-b67": "live",
        "surfline-b90": "disabled",
    }


def test_statuses_failed_and_disabled() -> None:
    b = replace(bundle(nws_hourly=None), failures={"nws-hourly": "HTTP 500"})
    data = build_data(b, NOW, None, disabled={"surfline-b90"})
    assert data["sources"]["nws-hourly"] == "failed"
    assert data["sources"]["surfline-b90"] == "disabled"
    # A source that fails without a failure entry still isn't reported live.
    assert build_data(bundle(buoy=None), NOW, None)["sources"]["ndbc"] == "failed"


def test_source_warnings_are_surfaced() -> None:
    b = bundle(buoy=replace(buoy(), meta=meta("ndbc", ("WVHT 99.0 m out of range",))))
    assert "ndbc: WVHT 99.0 m out of range" in build_data(b, NOW, None)["warnings"]


# ---------- Robustness and rounding ----------


def test_nothing_to_publish_raises() -> None:
    with pytest.raises(NoSurfDataError):
        build_data(dead_bundle(), NOW, None)


def test_bad_data_in_one_source_costs_only_its_section() -> None:
    naive = datetime(2026, 12, 11, 16, 0)
    broken = replace(
        nycsurfco("b90"),
        models={},
        hourly=(SurfHour(naive, call=Call.FIRING),),
        days=(DayOutlook(TODAY, HalfDayOutlook("AM", SurfRange(math.nan, math.inf))),),
    )
    b = with_spot(bundle(), "b90", nycsurfco=broken)
    data = build_data(b, NOW, None)
    b90 = spot(data, "b90")
    assert b90["now"]["call"] == "WORTH A LOOK"
    assert b90["days"][0]["am"]["surf"] is not None  # NaN range fell through to Open-Meteo
    assert b90["best_window"] is not None


def test_numbers_are_rounded_for_display() -> None:
    b = bundle(
        buoy=buoy(swell=NdbcSpectralPart(1.26, 10.6, 359.7, NOW - timedelta(minutes=20))),
        nws_obs=nws_obs(wind_mph=7.5, gust_mph=12.49, wind_from_deg=229.5),
    )
    b = with_spot(b, "b90", nycsurfco=nycsurfco("b90", surf=SurfRange(1.26, 2.24, True)))
    now = spot(build_data(b, NOW, None), "b90")["now"]
    assert now["surf"] == {"min_ft": 1.5, "max_ft": 2.0, "plus": True}
    assert now["swells"][0] == {"role": "PRIMARY", "height_ft": 1.3, "period_s": 11, "from_deg": 0}
    assert (now["wind"]["mph"], now["wind"]["gust_mph"], now["wind"]["from_deg"]) == (8, 12, 230)
    assert isinstance(now["wind"]["mph"], int)
