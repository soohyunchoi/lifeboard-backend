"""Tests for the pure surf derivations."""

from __future__ import annotations

import math
from datetime import UTC, datetime

import pytest

from lifeboard.widgets.surf.config import SOURCE_TZ
from lifeboard.widgets.surf.derive import (
    DIRECTION_CURVE,
    PERIOD_CURVE,
    SIZE_CURVE,
    UNKNOWN_PERIOD_POINTS,
    UNKNOWN_TIDE_POINTS,
    UNKNOWN_WIND_POINTS,
    WIND_OFFSHORE_CURVE,
    CallScore,
    Daylight,
    ScoredHour,
    WindRelation,
    angle_diff,
    best_window,
    compass16,
    compass_to_deg,
    computed_call_score,
    descriptor,
    face_height_ft,
    face_height_range,
    interp_curve,
    next_extreme,
    norm_deg,
    payload_deg,
    round_half,
    round_int,
    round_to,
    score_forecast_hour,
    score_to_call,
    surf_face_height,
    tide_at,
    tide_between_extremes,
    tide_trend,
    wetsuit,
    wind_relation,
)
from lifeboard.widgets.surf.models import Call, SwellComponent, TideExtreme, TidePoint

M_TO_FT = 3.28084
B90_NORMAL = 164.0


def local(hhmm: str, day: int = 9) -> datetime:
    """A wall-clock time on 2026-12-``day`` at the spots."""
    hour, minute = map(int, hhmm.split(":"))
    return datetime(2026, 12, day, hour, minute, tzinfo=SOURCE_TZ)


# ---------- Rounding ----------


@pytest.mark.parametrize(
    ("x", "digits", "expected"),
    [(0.225, 2, 0.23), (2.485, 2, 2.48), (2.5, 0, 3.0), (-2.5, 0, -3.0), (1.25, 1, 1.3)],
)
def test_round_to_rounds_half_away_from_zero_on_the_exact_value(
    x: float, digits: int, expected: float
) -> None:
    assert round_to(x, digits) == expected


def test_round_to_never_returns_negative_zero() -> None:
    assert math.copysign(1, round_to(-0.04, 1)) == 1.0


def test_round_int_and_round_half() -> None:
    assert round_int(52.5) == 53
    assert isinstance(round_int(1.2), int)
    assert [round_half(x) for x in (0.24, 0.25, 1.26, 2.24, 2.75)] == [0.0, 0.5, 1.5, 2.0, 3.0]


# ---------- Angles and compass ----------


def test_angle_helpers() -> None:
    assert norm_deg(-10) == 350
    assert norm_deg(720) == 0
    assert math.copysign(1, norm_deg(-0.0)) == 1.0
    assert angle_diff(350, 10) == 20
    assert angle_diff(10, 190) == 180
    assert payload_deg(359.6) == 0
    assert payload_deg(-45) == 315
    assert payload_deg(202.5) == 203


@pytest.mark.parametrize(
    ("deg", "name"),
    [
        (0, "N"), (11.24, "N"), (11.25, "NNE"), (135, "SE"), (173, "S"), (202.5, "SSW"),
        (230, "SW"), (337.5, "NNW"), (348.75, "N"), (359.9, "N"), (-22.5, "NNW"), (360, "N"),
    ],
)  # fmt: skip
def test_compass16(deg: float, name: str) -> None:
    assert compass16(deg) == name


def test_compass_to_deg_is_the_sector_center_and_rejects_junk() -> None:
    assert compass_to_deg("SE") == 135
    assert compass_to_deg(" ssw ") == 202.5
    assert compass_to_deg("N") == 0
    assert compass_to_deg("MM") is None


# ---------- Wind relation ----------


@pytest.mark.parametrize(
    ("deg", "relation"),
    [
        # onshore: within 45° of the 164° normal, edges inclusive (119 to 209)
        (164, "onshore"), (119, "onshore"), (209, "onshore"),
        (118, "cross-onshore"), (210, "cross-onshore"), (230, "cross-onshore"),
        # side-on: 75° to 105° off the normal
        (74, "cross-shore"), (89, "cross-shore"), (250, "cross-shore"), (269, "cross-shore"),
        (270, "cross-offshore"), (298, "cross-offshore"), (30, "cross-offshore"),
        # offshore: within 45° of the landward normal (299 to 29)
        (299, "offshore"), (29, "offshore"), (344, "offshore"), (0, "offshore"), (360, "offshore"),
        (-61, "offshore"),
    ],
)  # fmt: skip
def test_wind_relation_bands_at_b90(deg: float, relation: str) -> None:
    assert wind_relation(deg, B90_NORMAL) == relation


def test_wind_relation_follows_the_spot_normal() -> None:
    # B67 faces 166°: every edge shifts 2° clockwise from B90.
    assert wind_relation(210, 164) == "cross-onshore"
    assert wind_relation(210, 166) == "onshore"
    assert wind_relation(300, 164) == "offshore"
    assert wind_relation(300, 166) == "cross-offshore"


# ---------- Face height and descriptor ----------

# A buoy reading: swell 0.4 m at 10.8 s from SE, wind wave 0.2 m at 3.6 s from SSW.
SAMPLE_SWELLS = (
    SwellComponent(0.4 * M_TO_FT, 10.8, 135, "PRIMARY"),
    SwellComponent(0.2 * M_TO_FT, 3.6, 202.5, "WIND WAVE"),
)


def test_surf_face_height_from_buoy_partitions() -> None:
    assert surf_face_height(SAMPLE_SWELLS, 162) == (1.0, 1.5)
    assert surf_face_height(SAMPLE_SWELLS, B90_NORMAL) == (1.0, 1.5)


def test_face_height_formula() -> None:
    hs_eff = math.sqrt((0.4 * M_TO_FT) ** 2 + 0.5 * (0.2 * M_TO_FT) ** 2)
    expected = hs_eff * (0.55 + 0.05 * 10.8) * math.sqrt(math.cos(math.radians(29)))
    assert face_height_ft(hs_eff, 10.8, 135, B90_NORMAL) == pytest.approx(expected)


def test_face_height_clamps_period_and_floors_direction() -> None:
    assert face_height_ft(2, 3, 164, B90_NORMAL) == pytest.approx(2 * 0.85)
    assert face_height_ft(2, 20, 164, B90_NORMAL) == pytest.approx(2 * 1.25)
    # Swell from behind the beach still wraps in at 35%.
    assert face_height_ft(2, 10, 344, B90_NORMAL) == pytest.approx(2 * 1.05 * 0.35)
    assert face_height_ft(0, 10, 164, B90_NORMAL) == 0


def test_face_height_range_half_feet_with_minimum_spread() -> None:
    assert face_height_range(0, 10, 164, B90_NORMAL) == (0, 0)
    lo, hi = face_height_range(3, 9, 150, B90_NORMAL)
    assert lo * 2 == int(lo * 2) and hi * 2 == int(hi * 2) and hi > lo
    # f = 0.425: lo rounds to 0.5 and hi is forced half a foot above; f = 0.34: no spread.
    assert face_height_range(0.5, 6, 164, B90_NORMAL) == (0.5, 1.0)
    assert face_height_range(0.4, 6, 164, B90_NORMAL) == (0.5, 0.5)


def test_surf_face_height_without_roles_and_without_swell() -> None:
    assert surf_face_height([SwellComponent(0.4 * M_TO_FT, 10.8, 135)], 162) == (1.0, 1.5)
    assert surf_face_height([], B90_NORMAL) == (0, 0)


def test_face_height_depends_on_the_shore_normal() -> None:
    # SE swell is 29° off B90 and 31° off B67; SSE swell is 6° off B90 and 4° off B67.
    assert face_height_ft(3, 11, 135, 164) > face_height_ft(3, 11, 135, 166)
    assert face_height_ft(3, 11, 170, 166) > face_height_ft(3, 11, 170, 164)


@pytest.mark.parametrize(
    ("hi", "word"),
    [
        (0, "ANKLE"), (0.99, "ANKLE"), (1, "SHIN TO KNEE"), (1.5, "SHIN TO KNEE"),
        (1.6, "KNEE TO WAIST"), (2.5, "KNEE TO WAIST"), (2.6, "WAIST TO CHEST"),
        (3.5, "WAIST TO CHEST"), (3.6, "HEAD HIGH"), (4.99, "HEAD HIGH"), (5, "OVERHEAD+"),
    ],
)  # fmt: skip
def test_descriptor_bands(hi: float, word: str) -> None:
    assert descriptor(hi) == word


# ---------- Computed call ----------


@pytest.mark.parametrize(
    ("score", "call"),
    [
        (0, Call.DONT_BOTHER), (34.9, Call.DONT_BOTHER), (35, Call.WORTH_A_LOOK),
        (54, Call.WORTH_A_LOOK), (55, Call.GO_SURF), (74, Call.GO_SURF), (75, Call.FIRING),
        (89, Call.FIRING), (90, Call.ALL_TIME), (100, Call.ALL_TIME),
    ],
)  # fmt: skip
def test_score_to_call_thresholds(score: float, call: Call) -> None:
    assert score_to_call(score) is call


def score(
    surf: tuple[float, float] = (4.0, 6.0),
    *,
    swell_from_deg: float = 120.0,
    wind_mph: float = 5.0,
    wind_from_deg: float = 340.0,
    tide_ft: float | None = 3.0,
) -> CallScore:
    """Score with ideal conditions (9 s ESE swell, light N wind, mid tide) unless overridden."""
    return computed_call_score(
        surf,
        shore_normal_deg=B90_NORMAL,
        period_s=9.0,
        swell_from_deg=swell_from_deg,
        wind_mph=wind_mph,
        wind_from_deg=wind_from_deg,
        tide_ft=tide_ft,
    )


def test_ideal_conditions_score_every_maximum() -> None:
    s = score()
    assert (s.size, s.period, s.direction, s.wind, s.tide) == (35, 20, 15, 25, 5)
    assert s.size_gate == 1
    assert s.total == 100
    assert s.call is Call.ALL_TIME


def test_curve_maxima_add_up_to_100() -> None:
    def top(curve: tuple[tuple[float, float], ...]) -> float:
        return max(y for _, y in curve)

    assert top(SIZE_CURVE) + top(PERIOD_CURVE) + top(DIRECTION_CURVE) == 70
    assert top(WIND_OFFSHORE_CURVE) == 25


def test_onshore_over_15_mph_caps_at_dont_bother() -> None:
    at15, at16 = score(wind_mph=15, wind_from_deg=164), score(wind_mph=16, wind_from_deg=164)
    assert at15.wind == 0 and at15.cap is None
    assert at16.cap == 34 and at16.call is Call.DONT_BOTHER


def test_strong_wind_caps() -> None:
    cross = score(wind_mph=22, wind_from_deg=270)
    assert cross.cap == 54 and cross.call is Call.WORTH_A_LOOK
    gale = score(wind_mph=32, wind_from_deg=340)
    assert gale.cap == 34 and gale.call is Call.DONT_BOTHER
    assert score(wind_mph=22, wind_from_deg=340).cap is None


def test_side_wind_leaning_offshore_beats_leaning_onshore() -> None:
    assert score(wind_mph=8, wind_from_deg=270).wind > score(wind_mph=8, wind_from_deg=230).wind


def test_size_gate_keeps_tiny_surf_down() -> None:
    assert score((0, 0.5)).call is Call.DONT_BOTHER
    assert score((1, 1)).call is Call.WORTH_A_LOOK


def test_direction_follows_the_swell_window() -> None:
    assert score(swell_from_deg=100).direction == 15
    assert score(swell_from_deg=135).direction == 15
    assert score(swell_from_deg=170).direction == pytest.approx(7.5)
    assert score(swell_from_deg=60).direction == 0
    assert score(swell_from_deg=230).direction == 0


def test_tide_steps() -> None:
    assert score(tide_ft=0.2).tide == 1
    assert score(tide_ft=1.5).tide == 3
    assert score(tide_ft=2).tide == 5
    assert score(tide_ft=None).tide == UNKNOWN_TIDE_POINTS


def test_small_se_swell_with_sw_breeze_is_worth_a_look() -> None:
    s = computed_call_score(
        (1, 1.5),
        shore_normal_deg=B90_NORMAL,
        period_s=10.8,
        swell_from_deg=135,
        wind_mph=7,
        wind_from_deg=230,
        tide_ft=1.5,
    )
    assert s.call is Call.WORTH_A_LOOK


def test_plus_counts_the_top_higher() -> None:
    plain = computed_call_score((1, 2), shore_normal_deg=B90_NORMAL)
    plus = computed_call_score((1, 2), shore_normal_deg=B90_NORMAL, plus=True)
    assert plus.size > plain.size


def test_unknown_inputs_score_neutral_points() -> None:
    s = computed_call_score((2, 3), shore_normal_deg=B90_NORMAL, wind_mph=float("nan"))
    assert s.period == UNKNOWN_PERIOD_POINTS
    assert s.wind == UNKNOWN_WIND_POINTS
    assert s.cap is None


def test_score_forecast_hour_uses_model_hs_for_the_face() -> None:
    h = score_forecast_hour(
        1.6, 5.9, 180, shore_normal_deg=B90_NORMAL, wind_mph=11, wind_from_deg=245, tide_ft=0.5
    )
    assert h.surf_ft == (1.0, 1.5)
    direct = computed_call_score(
        (1, 1.5),
        shore_normal_deg=B90_NORMAL,
        period_s=5.9,
        swell_from_deg=180,
        wind_mph=11,
        wind_from_deg=245,
        tide_ft=0.5,
    )
    assert h.score.total == direct.total


def test_interp_curve_is_flat_past_the_ends() -> None:
    curve = ((0.0, 0.0), (10.0, 10.0))
    assert interp_curve(curve, -5) == 0
    assert interp_curve(curve, 2.5) == 2.5
    assert interp_curve(curve, 50) == 10


# ---------- Wetsuit ----------


@pytest.mark.parametrize(
    ("water_f", "suit", "extras"),
    [
        (40, "6/5", ("BOOTS", "GLOVES", "HOOD")),
        (47.9, "6/5", ("BOOTS", "GLOVES", "HOOD")),
        (48, "5/4", ("BOOTS", "GLOVES", "HOOD")),
        (53.4, "4/3", ("BOOTS", "GLOVES")),
        (56, "3/2", ("BOOTS",)),
        (62, "3/2", ()),
        (68, "TRUNKS", ()),
    ],
)
def test_wetsuit_bands(water_f: float, suit: str, extras: tuple[str, ...]) -> None:
    w = wetsuit(water_f)
    assert (w.suit, w.extras) == (suit, extras)


# ---------- Tide ----------

# Rising 0.06 to 1.96 ft through the afternoon.
TIDE = (
    TidePoint(local("14:00"), 0.06),
    TidePoint(local("15:00"), 0.44),
    TidePoint(local("16:00"), 1.14),
    TidePoint(local("17:00"), 1.96),
)


def test_tide_at_interpolates_and_is_none_outside() -> None:
    assert tide_at(TIDE, local("16:30")) == pytest.approx(1.55)
    assert tide_at(TIDE, local("14:00")) == 0.06
    assert tide_at(TIDE, local("17:00")) == 1.96
    assert tide_at(TIDE, local("13:59")) is None
    assert tide_at(TIDE[:1], local("14:00")) == 0.06


def test_tide_trend() -> None:
    assert tide_trend(TIDE, local("15:30")) == "rising"
    # At the end of the covered span the height at t stands in for the missing side.
    assert tide_trend(TIDE, local("17:00")) == "rising"
    falling = tuple(TidePoint(p.time, -p.height_ft) for p in TIDE)
    assert tide_trend(falling, local("15:30")) == "falling"
    assert tide_trend(TIDE, local("12:00")) is None


EXTREMES = (
    TideExtreme(local("06:12"), 0.3, "LO"),
    TideExtreme(local("12:02"), 4.8, "HI"),
    TideExtreme(local("18:31"), 0.1, "LO"),
)


def test_next_extreme_is_strictly_after_now() -> None:
    assert next_extreme(EXTREMES, local("12:02")) == EXTREMES[2]
    assert next_extreme(reversed(EXTREMES), local("07:00")) == EXTREMES[1]
    assert next_extreme(EXTREMES, local("19:00")) is None


def test_tide_between_extremes_follows_a_half_cosine() -> None:
    lo, hi = EXTREMES[0], EXTREMES[1]
    assert tide_between_extremes(EXTREMES, lo.time) == pytest.approx(0.3)
    assert tide_between_extremes(EXTREMES, hi.time) == pytest.approx(4.8)
    midpoint = lo.time + (hi.time - lo.time) / 2
    assert tide_between_extremes(EXTREMES, midpoint) == pytest.approx((0.3 + 4.8) / 2)
    # Slow near the turn: a tenth of the way in, well under a tenth of the range.
    tenth = lo.time + (hi.time - lo.time) / 10
    assert tide_between_extremes(EXTREMES, tenth) < 0.3 + 0.1 * 4.5
    assert tide_between_extremes(EXTREMES, local("19:00")) is None


# ---------- Best window ----------

TODAY = Daylight(local("06:36"), local("16:58"))
TOMORROW = Daylight(local("06:37", 10), local("16:58", 10))


def hours(
    scores: dict[int, float], day: int = 9, relation: WindRelation | None = None
) -> list[ScoredHour]:
    return [ScoredHour(local(f"{h:02d}:00", day), s, relation) for h, s in scores.items()]


def test_window_runs_to_last_light_from_now() -> None:
    w = best_window(local("16:30"), hours({15: 40, 16: 42, 17: 30}), [TODAY], TIDE)
    assert w is not None
    assert (w.start, w.end, w.score) == (local("16:30"), local("16:58"), 42)
    assert w.note == "LAST LIGHT · RISING"


def test_window_grows_over_neighbours_within_tolerance() -> None:
    scores = {6: 50, 7: 60, 8: 62, 9: 61, 10: 58, 11: 50, 12: 40, 13: 64, 14: 30, 15: 30, 16: 30}
    w = best_window(local("05:00"), hours(scores), [TODAY])
    assert w is not None and (w.start, w.end) == (local("13:00"), local("14:00"))
    morning = best_window(local("05:00"), hours({**scores, 13: 40}), [TODAY])
    assert morning is not None
    assert (morning.start, morning.end, morning.score) == (local("07:00"), local("11:00"), 62)


def test_window_clips_to_first_light() -> None:
    w = best_window(local("05:00"), hours({5: 70, 6: 70, 7: 70, 8: 20}), [TODAY])
    assert w is not None
    assert (w.start, w.end, w.note) == (local("06:36"), local("08:00"), "FIRST LIGHT")


def test_window_names_offshore_and_tide_shape() -> None:
    offshore = hours({14: 60, 15: 62, 16: 20}, relation="offshore")
    w = best_window(local("12:00"), offshore, [TODAY], TIDE)
    assert w is not None and w.note == "OFFSHORE · RISING"
    high = (
        TidePoint(local("14:00"), 1),
        TidePoint(local("15:00"), 3),
        TidePoint(local("16:00"), 1),
    )
    w = best_window(local("12:00"), offshore, [TODAY], high)
    assert w is not None and w.note == "OFFSHORE · HIGH TIDE"


def test_window_has_no_note_when_nothing_stands_out() -> None:
    w = best_window(local("09:00"), hours({9: 10, 10: 25, 11: 10, 12: 10}), [TODAY])
    assert w is not None
    assert (w.start, w.end, w.note) == (local("10:00"), local("11:00"), None)


def test_window_rolls_to_tomorrow_after_last_light() -> None:
    h = hours({16: 50}) + hours({7: 30, 8: 66, 9: 64, 10: 30}, day=10)
    w = best_window(local("18:00"), h, [TODAY, TOMORROW])
    assert w is not None
    assert (w.start, w.end, w.note) == (local("08:00", 10), local("10:00", 10), "TOMORROW")


def test_window_works_in_utc() -> None:
    now = local("16:30").astimezone(UTC)
    h = [ScoredHour(x.time.astimezone(UTC), x.score) for x in hours({16: 40})]
    w = best_window(now, h, [TODAY])
    assert w is not None and w.end == local("16:58")


def test_window_is_none_without_daylight_or_hours() -> None:
    assert best_window(local("18:00"), hours({16: 50}), [TODAY]) is None
    assert best_window(local("12:00"), [], [TODAY]) is None
    assert best_window(local("12:00"), hours({20: 50}), [TODAY]) is None
    assert best_window(local("12:00"), hours({12: 50}), []) is None
