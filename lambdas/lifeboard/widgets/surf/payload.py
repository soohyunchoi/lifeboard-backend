"""Shape of the surf widget's ``WidgetPayload.data``.

The surf widget produces this document (``reduce.build_data``), and the renderer
consumes it (``render/panels/surf.py``). The two meet only through storage, so treat
this module as the interface between them: change both sides together, and keep
``tests/fixtures/widgets/surf.json`` valid against it.

Conventions:

- Times are UTC ISO 8601 strings. The renderer converts them to ``TIMEZONE`` for display.
- Dates are ``YYYY-MM-DD`` local calendar dates at the spots.
- Directions are degrees true the wind or swell comes FROM.
- Numbers are already rounded for display (heights to 0.5 ft for ranges, 0.1 ft otherwise;
  temperatures, speeds, and directions to whole units), so a frame changes only when what
  it shows changes.
- ``None`` means the value is unknown. The renderer shows a dash rather than guessing.
- ``stale`` on a section means every live source for it failed this run, and the section
  was carried forward from the previous payload.
"""

from __future__ import annotations

from typing import Literal, NotRequired, TypedDict

CallLabel = Literal["DON'T BOTHER", "WORTH A LOOK", "GO SURF", "FIRING", "ALL-TIME"]
SourceStatus = Literal["live", "carried", "failed", "disabled"]


class SurfRangeData(TypedDict):
    min_ft: float
    max_ft: float
    plus: bool


class SwellData(TypedDict):
    role: Literal["PRIMARY", "SECONDARY", "WIND WAVE"]
    height_ft: float
    period_s: int
    from_deg: int


class WindData(TypedDict):
    mph: int
    gust_mph: int | None
    from_deg: int
    relation: Literal["offshore", "cross-offshore", "cross-shore", "cross-onshore", "onshore"]


class SpotNowData(TypedDict):
    """Current conditions at one spot."""

    as_of: str
    surf: SurfRangeData | None
    descriptor: str | None
    """Body-relative size, e.g. ``"SHIN TO KNEE"``."""
    call: CallLabel | None
    swells: list[SwellData]
    """Up to three, ordered PRIMARY, SECONDARY, WIND WAVE."""
    wind: WindData | None
    stale: bool


class WindowData(TypedDict):
    """The best surfable window in daylight over the next day."""

    start: str
    end: str
    call: CallLabel | None
    note: str | None
    """Short reason, e.g. ``"LAST LIGHT · RISING"``."""


class HalfDayData(TypedDict):
    surf: SurfRangeData | None
    call: CallLabel | None
    wind: WindData | None


class DayData(TypedDict):
    date: str
    am: HalfDayData | None
    pm: HalfDayData | None


class DawnTideData(TypedDict):
    height_ft: float
    trend: Literal["rising", "falling"]


class DawnData(TypedDict):
    """Forecast for the next first light at one spot.

    Published on every run, whatever the time of day. The renderer decides from its own
    clock when to show it (from sunset until first light), so the overnight view switches
    on time even though the widget runs only hourly.
    """

    time: str
    """The next first light (civil dawn) after the widget ran."""
    surf: SurfRangeData | None
    descriptor: str | None
    call: CallLabel | None
    swell: SwellData | None
    """The primary forecast swell."""
    wind: WindData | None
    tide: DawnTideData | None
    stale: bool


class SpotData(TypedDict):
    id: str
    name: str
    short: str
    now: SpotNowData | None
    dawn: DawnData | None
    best_window: WindowData | None
    """``None`` also when the best the day offers is ``"DON'T BOTHER"``."""
    days: list[DayData]
    """Today onward, up to ``config.FORECAST_DAYS`` entries."""


class TideExtremeData(TypedDict):
    type: Literal["HI", "LO"]
    time: str
    height_ft: float


class TideData(TypedDict):
    station: str
    station_name: str | None
    height_ft: float
    """Predicted height now, relative to MLLW."""
    trend: Literal["rising", "falling"]
    next: TideExtremeData | None
    extremes: list[TideExtremeData]
    """Highs and lows from local midnight today through the end of tomorrow."""
    stale: bool


class WetsuitData(TypedDict):
    suit: str
    """Thickness in mm, e.g. ``"4/3"``, or ``"TRUNKS"``."""
    extras: list[str]
    """e.g. ``["BOOTS", "GLOVES", "HOOD"]``."""


class SunData(TypedDict):
    first_light: str | None
    sunrise: str | None
    sunset: str | None
    last_light: str | None


class ConditionsData(TypedDict):
    """Conditions shared by every spot."""

    tide: TideData | None
    water_f: int | None
    wetsuit: WetsuitData | None
    air_f: int | None
    feels_f: int | None
    sky: str | None
    """Short sky description, e.g. ``"MOSTLY CLOUDY"``."""
    sun: SunData


class SurfData(TypedDict):
    model: Literal["euro", "us"]
    """The wave model that drove the forecast fields."""
    spots: list[SpotData]
    """Default spot first."""
    conditions: ConditionsData
    sources: dict[str, SourceStatus]
    """Status of every source this run, keyed by source name."""
    warnings: NotRequired[list[str]]
