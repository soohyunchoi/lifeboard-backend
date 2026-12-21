"""Local sun times from the NOAA / Almanac sunrise algorithm. No network.

First and last light are civil twilight (zenith 96°); sunrise and sunset are the upper
limb at the horizon (zenith 90.833°, which includes refraction). Accuracy is about a
minute, which is all the display shows.
"""

from __future__ import annotations

import math
from datetime import UTC, date, datetime, timedelta
from zoneinfo import ZoneInfo

from lifeboard.widgets.surf.config import SOURCE_TZ, LatLon
from lifeboard.widgets.surf.models import SunTimes

ZENITH_OFFICIAL = 90.833
ZENITH_CIVIL = 96.0


def sun_times(day: date, location: LatLon, tz: ZoneInfo = SOURCE_TZ) -> SunTimes:
    """First light, sunrise, sunset, and last light on the local calendar date ``day``.

    Times are aware UTC datetimes; each is ``None`` when the sun never crosses that
    zenith on the date (polar day or night).
    """
    return SunTimes(
        date=day,
        first_light=sun_event(day, location, rising=True, zenith_deg=ZENITH_CIVIL, tz=tz),
        sunrise=sun_event(day, location, rising=True, zenith_deg=ZENITH_OFFICIAL, tz=tz),
        sunset=sun_event(day, location, rising=False, zenith_deg=ZENITH_OFFICIAL, tz=tz),
        last_light=sun_event(day, location, rising=False, zenith_deg=ZENITH_CIVIL, tz=tz),
    )


def sun_event(
    day: date,
    location: LatLon,
    *,
    rising: bool,
    zenith_deg: float,
    tz: ZoneInfo = SOURCE_TZ,
) -> datetime | None:
    """When the sun crosses ``zenith_deg`` rising (or setting) on local date ``day``, in UTC."""
    lng_hour = location.lon / 15
    # Approximate time of the event, in days since the start of the year.
    t = day.timetuple().tm_yday + ((6 if rising else 18) - lng_hour) / 24
    mean_anomaly = 0.9856 * t - 3.289
    true_longitude = (
        mean_anomaly + 1.916 * _sin(mean_anomaly) + 0.020 * _sin(2 * mean_anomaly) + 282.634
    ) % 360
    right_ascension = math.degrees(math.atan(0.91764 * _tan(true_longitude))) % 360
    # Put the right ascension in the same quadrant as the true longitude, in hours.
    right_ascension += (true_longitude // 90) * 90 - (right_ascension // 90) * 90
    right_ascension /= 15

    sin_dec = 0.39782 * _sin(true_longitude)
    cos_dec = math.cos(math.asin(sin_dec))
    cos_hour_angle = (math.cos(math.radians(zenith_deg)) - sin_dec * _sin(location.lat)) / (
        cos_dec * _cos(location.lat)
    )
    if not -1 <= cos_hour_angle <= 1:
        return None
    hour_angle = math.degrees(math.acos(cos_hour_angle))
    hour_angle = (360 - hour_angle if rising else hour_angle) / 15

    local_mean_time = hour_angle + right_ascension - 0.06571 * t - 6.622
    ut_hours = (local_mean_time - lng_hour) % 24
    # ``ut_hours`` is only a time of day. Anchor it to the UTC date, then move by whole
    # days until the local date matches (in summer, last light in New York falls after
    # 00:00 UTC of the next day).
    instant = datetime(day.year, day.month, day.day, tzinfo=UTC) + timedelta(hours=ut_hours)
    for _ in range(2):
        local_day = instant.astimezone(tz).date()
        if local_day == day:
            break
        instant += timedelta(days=1 if local_day < day else -1)
    return instant


def _sin(degrees: float) -> float:
    return math.sin(math.radians(degrees))


def _cos(degrees: float) -> float:
    return math.cos(math.radians(degrees))


def _tan(degrees: float) -> float:
    return math.tan(math.radians(degrees))
