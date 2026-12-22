"""Static configuration for the surf widget: spots, stations, and source identifiers.

Spot positions are the OpenStreetMap Rockaway Boardwalk point nearest the south end of
each spot's street. Shore normals come from a least-squares line fit to the OSM ocean
coastline within 600 m of that point, taken toward the ocean and rounded to whole
degrees. Every shore-relative derivation (wind relation, face height, computed call,
best window) depends on the shore normal.

Sources per spot:

- NYC Surf Co has both spots, each with its own timeline and forecast.
- Surfline has a spot id for Beach 90th only. Its API sits behind bot protection, so it
  is disabled unless ``SURFLINE_ENABLED=true``.
- Open-Meteo is asked once for both spots: their coordinates snap to the same grid cells.
- NDBC buoy 44065, NWS KJFK and its forecast grid cell, NOAA CO-OPS 8516881, and sun
  times are shared by both spots.
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import Literal
from zoneinfo import ZoneInfo

from lifeboard.common.ratelimit import RequestLimit

# The zone the sources themselves use for local times (NYC Surf Co labels, CO-OPS
# "lst_ldt" timestamps, local calendar dates). This is a property of the data, not of
# the display; the renderer converts to its own TIMEZONE when drawing.
SOURCE_TZ = ZoneInfo("America/New_York")

ModelVariant = Literal["euro", "us"]

# The wave model that drives forecast fields: "euro" is ECMWF WAM, "us" is NOAA
# GFS-Wave (WaveWatch III). Observations (buoy, KJFK, tide) are the same for both.
FORECAST_MODEL: ModelVariant = "euro"

# Days of outlook to publish, today included. Also the number of days Open-Meteo is asked
# for. Every forecast source covers a week (Surfline's anonymous tier six days), so a
# shorter outlook means the sources ran out, not that days were left blank on purpose.
FORECAST_DAYS = 7


@dataclass(frozen=True)
class LatLon:
    lat: float
    lon: float


@dataclass(frozen=True)
class NycSurfCoSpot:
    """A spot's identifiers on nycsurfco.com (``spots.list`` id, display name, URL slug)."""

    spot_id: int
    name: str
    slug: str


@dataclass(frozen=True)
class Spot:
    """One surf spot.

    Attributes:
        id: Stable identifier used in the payload, e.g. ``"b90"``.
        name: Display name, e.g. ``"Rockaway 90th"``.
        short: Short code for compact layouts, e.g. ``"B90"``.
        location: Boardwalk point.
        shore_normal_deg: Degrees true, pointing out to sea.
        nycsurfco: NYC Surf Co identifiers, if the site covers the spot.
        surfline_spot_id: Surfline spot id, if known.
        open_meteo: Point Open-Meteo is asked for; spots sharing a point share a request.
    """

    id: str
    name: str
    short: str
    location: LatLon
    shore_normal_deg: float
    nycsurfco: NycSurfCoSpot | None
    surfline_spot_id: str | None
    open_meteo: LatLon


ROCKAWAY_OPEN_METEO = LatLon(40.5842, -73.8122)

SPOTS: tuple[Spot, ...] = (
    Spot(
        id="b90",
        name="Rockaway 90th",
        short="B90",
        location=LatLon(40.5842, -73.8122),
        shore_normal_deg=164,
        nycsurfco=NycSurfCoSpot(2, "Rockaway 90th", "rockaway-90th"),
        surfline_spot_id="5842041f4e65fad6a7708852",
        open_meteo=ROCKAWAY_OPEN_METEO,
    ),
    Spot(
        id="b67",
        name="Rockaway 67th",
        short="B67",
        location=LatLon(40.5873, -73.7955),
        shore_normal_deg=166,
        nycsurfco=NycSurfCoSpot(10, "Rockaway 67th", "rockaway-67th"),
        surfline_spot_id=None,
        open_meteo=ROCKAWAY_OPEN_METEO,
    ),
)

# The spot shown most prominently; always first in ``SPOTS`` and in the payload.
DEFAULT_SPOT = SPOTS[0]

# Hourly request caps for the third-party sites, which would block a client that
# hammers them. A run that would go over a cap skips that source, and its sections carry
# forward from the last payload. The scheduled run (hourly) uses 2 NYC Surf Co requests
# (one per spot) and 7 Surfline requests (one per endpoint, Beach 90th only), so these
# allow two NYC Surf Co fetches an hour and three Surfline fetches, leaving room for a
# manual or dev run alongside the schedule. The government APIs and Open-Meteo are not
# capped. Keys are source families, as ``handler.plan_demands`` names them.
REQUEST_LIMITS: dict[str, RequestLimit] = {
    "nycsurfco": RequestLimit(max_requests=4),
    "surfline": RequestLimit(max_requests=21),
}

# Shared stations.
NDBC_BUOY = "44065"  # NY Harbor Entrance, ~15 nm SE of the Rockaways
NWS_OBSERVATION_STATION = "KJFK"
NWS_GRIDPOINT = ("OKX", 41, 37)  # office, x, y; both spots fall in this cell
COOPS_TIDE_STATION = "8516881"  # East Rockaway Inlet, ocean side

TIDE_STATION_NAMES: dict[str, str] = {
    "8516881": "E Rockaway Inlet",
    "8518750": "The Battery",
    "8531680": "Sandy Hook",
}
