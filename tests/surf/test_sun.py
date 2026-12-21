"""Sun times from the NOAA algorithm: known values, local dates across DST, polar cases."""

from __future__ import annotations

from datetime import UTC, date, datetime

import pytest

from lifeboard.widgets.surf.config import DEFAULT_SPOT, SOURCE_TZ, LatLon
from lifeboard.widgets.surf.models import SunTimes
from lifeboard.widgets.surf.sources.sun import ZENITH_OFFICIAL, sun_event, sun_times

ROCKAWAY = DEFAULT_SPOT.location


def events(times: SunTimes) -> list[datetime]:
    found = [times.first_light, times.sunrise, times.sunset, times.last_light]
    assert all(t is not None for t in found)
    return [t.astimezone(SOURCE_TZ) for t in found if t is not None]


def clocks(times: SunTimes) -> list[str]:
    return [t.strftime("%H:%M") for t in events(times)]


def test_known_winter_day() -> None:
    times = sun_times(date(2026, 12, 9), ROCKAWAY)
    assert times.date == date(2026, 12, 9)
    assert clocks(times) == ["06:36", "07:06", "16:28", "16:58"]


def test_times_are_aware_utc() -> None:
    times = sun_times(date(2026, 12, 9), ROCKAWAY)
    assert times.sunrise is not None
    assert times.sunrise.tzinfo is UTC


def test_summer_last_light_after_utc_midnight_stays_on_the_local_day() -> None:
    first_light, _, sunset, last_light = events(sun_times(date(2026, 6, 21), ROCKAWAY))
    assert last_light.date() == date(2026, 6, 21)
    assert last_light.strftime("%H:%M").startswith("21:0")
    assert first_light.strftime("%H:%M").startswith("04:5")
    assert sunset.strftime("%H:%M")[:4] in {"20:2", "20:3"}
    assert last_light.utcoffset() == first_light.utcoffset()  # EDT all day


@pytest.mark.parametrize(
    "day",
    [date(2026, 3, 7), date(2026, 3, 8), date(2026, 3, 9), date(2026, 10, 31), date(2026, 11, 1)],
)
def test_events_are_ordered_and_on_the_local_day_through_dst_changes(day: date) -> None:
    found = events(sun_times(day, ROCKAWAY))
    assert found == sorted(found)
    assert all(t.date() == day for t in found)


def test_sunrise_offset_follows_dst() -> None:
    before = events(sun_times(date(2026, 3, 7), ROCKAWAY))[1]
    after = events(sun_times(date(2026, 3, 8), ROCKAWAY))[1]
    assert before.strftime("%z") == "-0500"
    assert after.strftime("%z") == "-0400"


def test_polar_night_has_no_sunrise() -> None:
    arctic = LatLon(80, 0)
    assert sun_event(date(2026, 12, 21), arctic, rising=True, zenith_deg=ZENITH_OFFICIAL) is None
    times = sun_times(date(2026, 12, 21), arctic)
    assert (times.sunrise, times.sunset) == (None, None)
