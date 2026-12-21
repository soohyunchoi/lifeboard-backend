"""Surf panel drawing: formatting, day/night selection, robustness, and the drawer hook."""

from __future__ import annotations

import copy
import logging
from datetime import UTC, datetime, timedelta
from typing import Any
from zoneinfo import ZoneInfo

import pytest
from PIL import Image, ImageDraw

from lifeboard.common.contract import WidgetPayload
from lifeboard.render import panels
from lifeboard.render.layout import compose_frame
from lifeboard.render.palette import SPECTRA6_PALETTE
from lifeboard.render.panels.surf import (
    compass,
    current_window,
    draw_surf,
    format_clock,
    format_dawn_label,
    format_dawn_tide,
    format_surf_range,
    format_tide,
    format_water,
    format_wind,
    format_window,
    overnight_dawn,
    weekday_label,
)

from .conftest import FIXTURES_DIR

# The fixture's sun times are for Fri 2026-12-11: first light 6:47a, sunset 4:28p local,
# and its dawn forecast is for Sat 6:47a, the next first light.
DAY = datetime(2026, 12, 11, 19, 0, tzinfo=UTC)  # 2:00p local
NIGHT = datetime(2026, 12, 12, 3, 0, tzinfo=UTC)  # 10:00p local
SUNSET = datetime(2026, 12, 11, 21, 28, tzinfo=UTC)
DAWN = datetime(2026, 12, 12, 11, 47, tzinfo=UTC)
TZ = ZoneInfo("America/New_York")
# Roughly the body box of one of three stacked panels on the portrait frame.
BODY_SIZE = (1072, 329)


def _surf_payload(data: dict[str, Any] | None = None, now: datetime = DAY) -> WidgetPayload:
    fixture = WidgetPayload.from_json((FIXTURES_DIR / "surf.json").read_text())
    return WidgetPayload("surf", now, fixture.data if data is None else data)


def _fixture_data() -> dict[str, Any]:
    return copy.deepcopy(_surf_payload().data)


def _frame(payload: WidgetPayload | None, now: datetime = DAY) -> Image.Image:
    widgets = ["todos", "subway", "surf"]
    return compose_frame(widgets, {"surf": payload}, {}, now=now, tz=TZ).convert("RGB")


def _body(data: Any, now: datetime = DAY) -> Image.Image:
    image = Image.new("RGB", BODY_SIZE, SPECTRA6_PALETTE["white"])
    draw_surf(ImageDraw.Draw(image), (0, 0, *BODY_SIZE), data, TZ, now)
    return image


def _count(image: Image.Image, color: str) -> int:
    rgb = SPECTRA6_PALETTE[color]
    return sum(n for n, c in image.getcolors(maxcolors=1 << 20) if c == rgb)


# --- Formatting -------------------------------------------------------------------


@pytest.mark.parametrize(
    ("surf", "expected"),
    [
        ({"min_ft": 1.0, "max_ft": 1.5, "plus": False}, "1-1.5 ft"),
        ({"min_ft": 2, "max_ft": 3, "plus": True}, "2-3+ ft"),
        ({"min_ft": 2.0, "max_ft": 2.0, "plus": False}, "2 ft"),
        ({"min_ft": None, "max_ft": 4}, "4 ft"),
        ({"min_ft": "big", "max_ft": True}, "-"),
        (None, "-"),
    ],
)
def test_format_surf_range(surf, expected):
    assert format_surf_range(surf) == expected


def test_times_are_absolute_and_local():
    assert format_clock("2026-12-12T00:49:00+00:00", TZ) == "7:49p"
    assert format_clock("2026-12-11T12:02:00+00:00", TZ) == "7:02a"
    assert format_clock("2026-12-11T17:00:00", TZ) == "12:00p"  # naive is UTC
    assert format_clock("tomorrow-ish", TZ) == "-"
    assert format_clock(None, TZ) == "-"


@pytest.mark.parametrize(
    ("degrees", "expected"), [(0, "N"), (230, "SW"), (359, "N"), (-90, "W"), (None, "-")]
)
def test_compass(degrees, expected):
    assert compass(degrees) == expected


def test_section_formatting():
    data = _fixture_data()
    now = data["spots"][0]["now"]
    conditions = data["conditions"]

    assert format_wind(now["wind"]) == "SW 7 g12 mph · cross-onshore"
    assert format_wind({"mph": 9, "gust_mph": None, "from_deg": 340}) == "NNW 9 mph"
    assert format_tide(conditions["tide"], TZ) == "1.5 ft rising · HI 7:49p 3.6 ft"
    assert format_water(53, conditions["wetsuit"]) == "53°F · 4/3 + boots, gloves"
    assert format_water(None, None) == "-"
    assert format_water(53, {"suit": "4/3", "extras": "BOOTS"}) == "53°F · 4/3"
    assert format_tide({"height_ft": "1.5", "next": {"time": "noon"}}, TZ) == "-"
    assert format_tide({"height_ft": 2, "trend": None, "next": None}, TZ) == "2 ft"
    assert format_window({"start": "soon", "end": None}, TZ) == "-"
    assert format_window(None, TZ) == "-"
    assert weekday_label("2026-12-11") == "FRI"
    assert weekday_label("12/11") == "-"


def test_dawn_formatting():
    dawn = _fixture_data()["spots"][0]["dawn"]

    assert format_dawn_label(dawn["time"], TZ) == "DAWN · SAT 6:47a"
    assert format_dawn_label("first thing", TZ) == "DAWN"
    assert format_dawn_tide(dawn["tide"]) == "3.9 ft falling at dawn"
    assert format_dawn_tide({"height_ft": None, "trend": None}) == "-"
    assert format_dawn_tide(None) == "-"


# --- Day/night selection ------------------------------------------------------------


def _with_sun(**sun: Any) -> dict[str, Any]:
    data = _fixture_data()
    data["conditions"]["sun"].update(sun)
    return data


@pytest.mark.parametrize(
    ("now", "overnight"),
    [
        (DAY, False),
        (SUNSET - timedelta(seconds=1), False),
        (SUNSET, True),
        (NIGHT, True),
        (datetime(2026, 12, 12, 6, 0, tzinfo=UTC), True),  # 1:00a, after local midnight
        (DAWN - timedelta(seconds=1), True),
        (DAWN, False),
        (DAWN + timedelta(hours=3), False),  # past dawn, before the widget's next run
    ],
)
def test_overnight_runs_from_sunset_until_dawn(now, overnight):
    data = _fixture_data()

    assert (overnight_dawn(data, now) is data["spots"][0]["dawn"]) is overnight


def test_overnight_after_midnight_uses_todays_first_light():
    # A run after local midnight publishes the new day's sun times, so the night is
    # recognized by now < first_light rather than by the evening's sunset.
    data = _with_sun(first_light="2026-12-12T11:47:00+00:00", sunset="2026-12-12T21:28:00+00:00")

    assert overnight_dawn(data, datetime(2026, 12, 12, 6, 0, tzinfo=UTC)) is not None
    assert overnight_dawn(data, datetime(2026, 12, 12, 11, 46, 59, tzinfo=UTC)) is not None
    assert overnight_dawn(data, datetime(2026, 12, 12, 11, 47, tzinfo=UTC)) is None
    assert overnight_dawn(data, DAY + timedelta(days=1)) is None


def test_overnight_accepts_a_naive_now_as_utc():
    assert overnight_dawn(_fixture_data(), NIGHT.replace(tzinfo=None)) is not None


def _without_dawn(data: dict[str, Any]) -> None:
    data["spots"][0]["dawn"] = None


def _without_dawn_key(data: dict[str, Any]) -> None:
    del data["spots"][0]["dawn"]


def _garbled_dawn_time(data: dict[str, Any]) -> None:
    data["spots"][0]["dawn"]["time"] = "first thing"


def _garbled_dawn(data: dict[str, Any]) -> None:
    data["spots"][0]["dawn"] = ["2026-12-12T11:47:00+00:00"]


def _without_sun(data: dict[str, Any]) -> None:
    del data["conditions"]["sun"]


def _null_sunset(data: dict[str, Any]) -> None:
    data["conditions"]["sun"]["sunset"] = None


def _garbled_first_light(data: dict[str, Any]) -> None:
    data["conditions"]["sun"]["first_light"] = 1765453620


def _without_spots(data: dict[str, Any]) -> None:
    data["spots"] = []


@pytest.mark.parametrize(
    "break_data",
    [
        _without_dawn,
        _without_dawn_key,
        _garbled_dawn_time,
        _garbled_dawn,
        _without_sun,
        _null_sunset,
        _garbled_first_light,
        _without_spots,
    ],
)
def test_missing_or_garbled_dawn_or_sun_keeps_the_day_view(break_data):
    data = _fixture_data()
    break_data(data)
    # Without a best window (which ends between DAY and NIGHT), the day view at NIGHT
    # must match the one at DAY pixel for pixel.
    for spot in data["spots"]:
        spot["best_window"] = None

    assert overnight_dawn(data, NIGHT) is None
    assert _body(data, NIGHT).tobytes() == _body(data, DAY).tobytes()


# --- Drawing --------------------------------------------------------------------


def test_fixture_renders_custom_body_with_only_palette_colors(monkeypatch, caplog):
    with caplog.at_level(logging.ERROR):
        frame = _frame(_surf_payload())
    monkeypatch.delitem(panels.PANEL_DRAWERS, "surf")
    placeholder = _frame(_surf_payload())

    assert not caplog.records
    assert frame.tobytes() != placeholder.tobytes()
    colors = {rgb for _, rgb in frame.getcolors(maxcolors=1 << 20)}
    assert colors <= set(SPECTRA6_PALETTE.values())


@pytest.mark.parametrize("now", [DAY, NIGHT], ids=["day", "night"])
def test_unchanged_data_draws_an_identical_frame(now):
    first = _frame(_surf_payload(now=now), now)
    second = _frame(_surf_payload(now=now), now)

    assert first.tobytes() == second.tobytes()


def test_night_frame_shows_the_dawn_view_in_palette_colors(caplog):
    with caplog.at_level(logging.ERROR):
        night = _frame(_surf_payload(now=NIGHT), NIGHT)

    assert not caplog.records
    colors = {rgb for _, rgb in night.getcolors(maxcolors=1 << 20)}
    assert colors <= set(SPECTRA6_PALETTE.values())
    day_body, night_body = _body(_fixture_data(), DAY), _body(_fixture_data(), NIGHT)
    assert night_body.tobytes() != day_body.tobytes()
    # The black title band is the overnight cue.
    assert _count(night_body, "black") > _count(day_body, "black") + 20_000


def test_night_view_is_constant_through_the_night():
    # Apart from the best window ending, the frame changes only at sunset and dawn,
    # not every time render runs.
    data = _fixture_data()
    data["spots"][0]["best_window"] = None
    at_sunset = _body(data, SUNSET).tobytes()

    assert _body(data, NIGHT).tobytes() == at_sunset
    assert _body(data, DAWN - timedelta(minutes=1)).tobytes() == at_sunset


# The fixture's best window runs 4:30p-4:58p local on Fri.
WINDOW_END = datetime(2026, 12, 11, 21, 58, tzinfo=UTC)


@pytest.mark.parametrize(
    ("now", "shown"),
    [
        (DAY, True),
        (WINDOW_END - timedelta(seconds=1), True),
        (WINDOW_END, False),
        (NIGHT, False),
        (NIGHT.replace(tzinfo=None), False),
    ],
)
def test_best_window_is_hidden_once_it_has_ended(now, shown):
    spot = _fixture_data()["spots"][0]

    assert (current_window(spot, now) == spot["best_window"]) is shown
    assert (current_window(spot, now) == {}) is not shown


def test_best_window_with_an_unparseable_end_is_kept():
    spot = {"best_window": {"start": "2026-12-11T21:30:00+00:00", "end": "later"}}

    assert current_window(spot, NIGHT) == spot["best_window"]
    assert current_window({"best_window": None}, DAY) == {}


@pytest.mark.parametrize("now", [DAY, NIGHT], ids=["day", "night"])
def test_ended_best_window_draws_like_a_missing_one(now):
    data = _fixture_data()
    data["spots"][0]["best_window"] = None
    ended = _fixture_data()
    ended["spots"][0]["best_window"]["end"] = (now - timedelta(minutes=1)).isoformat()

    assert _body(ended, now).tobytes() == _body(data, now).tobytes()


def test_missing_best_window_draws_a_dash(caplog):
    # The fixture's window is still open at DAY; by NIGHT it has already ended.
    now = DAY
    data = _fixture_data()
    data["spots"][0]["best_window"] = None

    with caplog.at_level(logging.ERROR):
        frame = _frame(_surf_payload(data, now), now)

    assert not caplog.records
    colors = {rgb for _, rgb in frame.getcolors(maxcolors=1 << 20)}
    assert colors <= set(SPECTRA6_PALETTE.values())
    # The window's yellow call chip is gone with it.
    assert _count(_body(data, now), "yellow") < _count(_body(_fixture_data(), now), "yellow")


def _malformed_variants() -> list[Any]:
    data = _fixture_data()
    garbled = _fixture_data()
    spot = garbled["spots"][0]
    spot["name"] = 42
    spot["now"]["surf"] = {"min_ft": "big", "max_ft": float("nan")}
    spot["now"]["swells"] = [1, None, "PRIMARY"]
    spot["now"]["wind"] = ["SW", 7]
    spot["now"]["call"] = "EPIC?"
    spot["best_window"] = {"start": "soon", "end": None, "note": 5}
    spot["days"] = [None, {"date": 20261212, "am": "x", "pm": {"surf": [], "call": 3}}]
    garbled["conditions"]["tide"] = {"height_ft": "1.5", "next": {"time": "noon"}}
    garbled["conditions"]["wetsuit"] = {"suit": "4/3", "extras": "BOOTS"}
    no_now = copy.deepcopy(data)
    no_now["spots"][0]["now"] = None
    no_now["conditions"] = {"tide": None, "water_f": None, "wetsuit": None, "sun": {}}
    many_days = copy.deepcopy(data)
    many_days["spots"][0]["days"] *= 4
    garbled_dawn = copy.deepcopy(data)
    for spot in garbled_dawn["spots"]:
        spot["name"] = "Rockaway Beach 90th Street Jetty, Far Rockaway, Queens"
        spot["dawn"].update(surf=[], descriptor=7, call=None, swell="SE", wind=None, tide=[1])
    bare_dawn = copy.deepcopy(data)
    bare_dawn["spots"][0]["dawn"] = {"time": "2026-12-12T11:47:00+00:00"}
    bare_dawn["spots"][1]["dawn"] = "soon"
    return [
        {},
        {"spots": "b90", "conditions": []},
        {"spots": [{}]},
        garbled,
        no_now,
        many_days,
        garbled_dawn,
        bare_dawn,
    ]


@pytest.mark.parametrize("now", [DAY, NIGHT], ids=["day", "night"])
@pytest.mark.parametrize("data", _malformed_variants())
def test_partial_or_malformed_data_degrades_without_falling_back(data, now, caplog):
    with caplog.at_level(logging.ERROR):
        frame = _frame(_surf_payload(data, now), now)

    assert not caplog.records
    colors = {rgb for _, rgb in frame.getcolors(maxcolors=1 << 20)}
    assert colors <= set(SPECTRA6_PALETTE.values())


def test_failing_drawer_falls_back_to_placeholder_and_logs(monkeypatch, caplog):
    def explode(*_: Any) -> None:
        raise RuntimeError("boom")

    monkeypatch.delitem(panels.PANEL_DRAWERS, "surf")
    placeholder = _frame(_surf_payload())
    monkeypatch.setitem(panels.PANEL_DRAWERS, "surf", explode)
    with caplog.at_level(logging.ERROR):
        fallback = _frame(_surf_payload())

    assert fallback.tobytes() == placeholder.tobytes()
    assert "panel drawer failed for widget surf" in caplog.text


@pytest.mark.parametrize(
    ("mark_stale", "now"),
    [
        (lambda data: data["spots"][0]["now"].update(stale=True), DAY),
        (lambda data: data["conditions"]["tide"].update(stale=True), DAY),
        (lambda data: data["spots"][1]["now"].update(stale=True), DAY),
        (lambda data: data["spots"][0]["dawn"].update(stale=True), NIGHT),
        (lambda data: data["spots"][1]["dawn"].update(stale=True), NIGHT),
    ],
    ids=["spot-now", "tide", "other-spot", "dawn", "other-spot-dawn"],
)
def test_stale_sections_get_a_red_marker(mark_stale, now):
    stale = _fixture_data()
    mark_stale(stale)

    assert _count(_body(stale, now), "red") > _count(_body(_fixture_data(), now), "red")
