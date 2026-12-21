"""NDBC buoy parsing: per-field walk-back over "MM", spectral partitions, hostile input."""

from __future__ import annotations

from datetime import UTC, datetime, timedelta

import pytest

from lifeboard.common.http import HttpError
from lifeboard.widgets.surf.models import NdbcBuoyObservation, Timed
from lifeboard.widgets.surf.sources import ndbc
from tests.surf.conftest import SURF_FIXTURES, FixtureFetcher

FIXTURES = SURF_FIXTURES / "public"
NOW = datetime(2026, 12, 9, 21, 30, tzinfo=UTC)

TXT_HEAD = (
    "#YY MM DD hh mm WDIR WSPD GST WVHT DPD APD MWD PRES ATMP WTMP DEWP VIS PTDY TIDE\n"
    "#yr mo dy hr mn degT m/s m/s m sec sec degT hPa degC degC degC nmi hPa ft\n"
)
SPEC_HEAD = (
    "#YY  MM DD hh mm WVHT  SwH  SwP  WWH  WWP SwD WWD  STEEPNESS  APD MWD\n"
    "#yr  mo dy hr mn    m    m  sec    m  sec  -  degT     -      sec degT\n"
)
# Newest two rows have no wave data; the oldest wind row is more than 6 h before the newest.
TXT = TXT_HEAD + (
    "2026 12 20 02 10 350 7.0 10.0 MM MM MM MM 1016.5 4.2 10.4 -4.4 MM MM MM\n"
    "2026 12 20 02 00 350 8.0 10.0 MM MM MM MM 1016.3 4.5 MM -3.3 MM +0.0 MM\n"
    "2026 12 20 01 50 340 9.0 10.0 0.8 12 4.0 131 1016.3 4.4 10.4 -3.6 MM MM MM\n"
    "2026 12 19 18 00 MM MM MM 0.9 13 4.0 140 1016.3 4.4 10.4 -3.6 MM MM MM\n"
    "2026 12 19 17 00 300 3.0 4.0 0.9 13 4.0 140 1016.3 4.4 10.4 -3.6 MM MM MM\n"
)
SPEC = SPEC_HEAD + (
    "2026 12 20 02 10  0.9   MM   MM  0.7  3.7  MM NNW    AVERAGE  4.1 136\n"
    "2026 12 20 01 40  0.8  0.6 12.1  0.5  2.9  SE  NW        N/A  4.0 131\n"
)


def utc(*args: int) -> datetime:
    return datetime(*args, tzinfo=UTC)


def parse(txt: str, spec: str, **kwargs: object) -> NdbcBuoyObservation:
    return ndbc.parse_buoy(txt, spec, station="44065", fetched_at=NOW, urls=(), **kwargs)  # type: ignore[arg-type]


def read(name: str) -> str:
    return (FIXTURES / name).read_text()


@pytest.fixture(scope="module")
def obs() -> NdbcBuoyObservation:
    return parse(read("2026-12-09/44065.txt"), read("2026-12-09/44065.spec"))


class TestRecordedFiles:
    def test_newest_row_values_are_converted(self, obs: NdbcBuoyObservation) -> None:
        assert obs.meta.source == "ndbc"
        assert obs.latest_time == utc(2026, 12, 9, 21, 10)
        assert obs.wave_height_ft is not None
        assert obs.wave_height_ft.value == pytest.approx(0.5 * 3.28084)
        assert obs.mean_wave_from_deg == Timed(126, utc(2026, 12, 9, 21, 10))
        assert obs.water_temp_f is not None
        assert obs.water_temp_f.value == pytest.approx(53.42)
        assert obs.wind_mph is not None
        assert obs.wind_mph.value == pytest.approx(4 * 2.236936)

    def test_a_field_walks_back_to_its_own_row_and_time(self, obs: NdbcBuoyObservation) -> None:
        assert obs.dominant_period_s == Timed(10, utc(2026, 12, 9, 20, 40))

    def test_spectral_partitions_use_compass_sector_centers(self, obs: NdbcBuoyObservation) -> None:
        assert obs.swell is not None
        assert obs.swell.period_s == 10.8
        assert obs.swell.from_deg == 135
        assert obs.swell.height_ft == pytest.approx(0.4 * 3.28084)
        assert obs.swell.time == utc(2026, 12, 9, 21, 10)
        assert obs.wind_wave is not None
        assert (obs.wind_wave.period_s, obs.wind_wave.from_deg) == (3.6, 202.5)

    def test_live_set_parses(self) -> None:
        obs = parse(read("live-2026-12-19/44065.txt"), read("live-2026-12-19/44065.spec"))
        assert obs.latest_time == utc(2026, 12, 20, 2, 10)
        assert obs.wave_height_ft is not None
        assert obs.wave_height_ft.time == utc(2026, 12, 20, 1, 50)
        assert obs.dominant_period_s is not None
        assert obs.dominant_period_s.value == 12
        assert obs.swell is not None
        assert (obs.swell.period_s, obs.swell.from_deg) == (12.1, 135)


class TestMissingValues:
    def test_each_field_walks_back_independently(self) -> None:
        obs = parse(TXT, SPEC)
        assert obs.latest_time == utc(2026, 12, 20, 2, 10)
        assert obs.wave_height_ft is not None
        assert obs.wave_height_ft.time == utc(2026, 12, 20, 1, 50)
        assert obs.dominant_period_s == Timed(12, utc(2026, 12, 20, 1, 50))
        assert obs.wind_from_deg == Timed(350, utc(2026, 12, 20, 2, 10))
        assert obs.water_temp_f is not None
        assert obs.water_temp_f.time == utc(2026, 12, 20, 2, 10)

    def test_walk_back_is_bounded(self) -> None:
        short = parse(TXT, SPEC, max_walk_back=timedelta(minutes=15))
        assert short.wave_height_ft is None
        assert short.dominant_period_s is None
        assert short.wind_from_deg is not None
        # Blank the recent wind: the only wind row left is 9 h old, past the default 6 h.
        no_recent_wind = TXT
        for recent in ("350 7.0 10.0", "350 8.0 10.0", "340 9.0 10.0"):
            no_recent_wind = no_recent_wind.replace(recent, "MM MM MM")
        assert parse(no_recent_wind, SPEC).wind_from_deg is None

    def test_a_spectral_partition_comes_from_one_complete_row(self) -> None:
        obs = parse(TXT, SPEC)
        assert obs.swell is not None
        assert (obs.swell.period_s, obs.swell.from_deg) == (12.1, 135)
        assert obs.swell.time == utc(2026, 12, 20, 1, 40)
        assert obs.wind_wave is not None
        assert (obs.wind_wave.period_s, obs.wind_wave.from_deg) == (3.7, 337.5)
        assert obs.wind_wave.time == utc(2026, 12, 20, 2, 10)

    def test_both_files_empty_raises(self) -> None:
        with pytest.raises(ValueError, match="no data rows"):
            parse(TXT_HEAD, SPEC_HEAD)

    def test_one_empty_file_is_a_warning(self) -> None:
        obs = parse(TXT_HEAD, SPEC)
        assert obs.latest_time is None
        assert obs.wave_height_ft is None
        assert obs.swell is not None
        assert obs.meta.warnings == ("no rows in .txt",)

    def test_parse_table_maps_mm_to_none_and_sorts_newest_first(self) -> None:
        rows = ndbc.parse_table(
            TXT_HEAD
            + "2026 12 19 17 00 300 MM 4.0 0.9 13 4.0 140 1016.3 4.4 10.4 -3.6 MM MM MM\n"
            + "2026 12 20 01 50 340 9.0 10.0 0.8 12 4.0 131 1016.3 4.4 10.4 -3.6 MM MM MM\n"
        )
        assert rows[0].time == utc(2026, 12, 20, 1, 50)
        assert rows[1].cells["WSPD"] is None
        assert ndbc.latest_field(rows, "WSPD") == Timed(9.0, utc(2026, 12, 20, 1, 50))


class TestHostileInput:
    LIVE_TXT = read("live-2026-12-19/44065.txt")
    LIVE_SPEC = read("live-2026-12-19/44065.spec")
    HEAD = "\n".join(LIVE_TXT.splitlines()[:2])
    SPEC_HEAD = "\n".join(LIVE_SPEC.splitlines()[:2])

    @pytest.mark.parametrize("body", ["<html><body><h1>404 Not Found</h1></body></html>", ""])
    def test_html_or_empty_bodies_raise(self, body: str) -> None:
        with pytest.raises(ValueError, match="no data rows"):
            parse(body, body)

    def test_a_truncated_file_keeps_the_rows_it_has(self) -> None:
        cut = self.LIVE_TXT[: len(self.LIVE_TXT) // 3]
        obs = parse(cut[: cut.rfind("\n") + 20], self.LIVE_SPEC)
        assert obs.latest_time == utc(2026, 12, 20, 2, 10)

    def test_a_renamed_column_is_a_warning_and_none(self) -> None:
        obs = parse(self.LIVE_TXT.replace("WVHT", "WAVH"), self.LIVE_SPEC)
        assert obs.wave_height_ft is None
        assert "missing columns WVHT" in obs.meta.warnings
        assert obs.swell is not None

    def test_implausible_values_are_walked_over_like_mm(self) -> None:
        def row(wspd: str, wvht: str, wtmp: str, minute: str) -> str:
            return (
                f"2026 12 20 02 {minute} 350 {wspd} 10.0 {wvht} 12 5.0 140 1016.5 4.2 {wtmp}"
                " -4.4 MM MM MM"
            )

        txt = (
            f"{self.HEAD}\n{row('99.0', '-1.0', '99.0', '30')}\n{row('7.0', '0.9', '10.4', '00')}\n"
        )
        obs = parse(txt, self.LIVE_SPEC)
        assert obs.wind_mph == Timed(pytest.approx(7 * 2.236936), utc(2026, 12, 20, 2, 0))
        assert obs.wave_height_ft is not None
        assert obs.wave_height_ft.value == pytest.approx(0.9 * 3.28084)
        assert obs.water_temp_f is not None
        assert obs.water_temp_f.value == pytest.approx(10.4 * 1.8 + 32)

    def test_a_999_m_swell_row_is_dropped_with_a_warning(self) -> None:
        row = "2026 12 20 02 10 0.9 999.0 12.1 0.7 3.7 SE NNW AVERAGE 4.1 136"
        spec = f"{self.SPEC_HEAD}\n{row}\n"
        obs = parse(self.LIVE_TXT, spec)
        assert obs.swell is None
        assert any(w.startswith("unparseable SwH") for w in obs.meta.warnings)

    def test_every_value_implausible_raises(self) -> None:
        txt = (
            f"{self.HEAD}\n2026 12 20 02 10 999 999 999 999 999 999 999 9999 999 999 999 MM MM MM\n"
        )
        spec = f"{self.SPEC_HEAD}\n2026 12 20 02 10 99 99 99 99 99 XX XX X 99 999\n"
        with pytest.raises(ValueError, match="no usable readings"):
            parse(txt, spec)

    def test_garbage_dates_and_overlong_lines_are_skipped(self) -> None:
        body = "\n".join(self.LIVE_TXT.splitlines()[2:])
        txt = (
            f"{self.HEAD}\n{'1 ' * 400}\n"
            "9999 99 99 99 99 350 7.0 10.0 0.9 12 5.0 140 1016.5 4.2 10.4 -4.4 MM MM MM\n"
            f"{body}"
        )
        assert parse(txt, self.LIVE_SPEC).latest_time == utc(2026, 12, 20, 2, 10)


class TestFetch:
    def test_requests_both_files_for_the_station(self) -> None:
        fetcher = FixtureFetcher(
            {
                r"/44065\.txt$": FIXTURES / "2026-12-09/44065.txt",
                r"/44065\.spec$": FIXTURES / "2026-12-09/44065.spec",
            }
        )
        obs = ndbc.fetch_buoy(fetcher, NOW)
        expected = (
            "https://www.ndbc.noaa.gov/data/realtime2/44065.txt",
            "https://www.ndbc.noaa.gov/data/realtime2/44065.spec",
        )
        assert tuple(fetcher.requested) == expected
        assert obs.meta.urls == expected
        assert obs.meta.fetched_at == NOW
        assert obs.station == "44065"

    def test_an_html_body_raises(self) -> None:
        fetcher = FixtureFetcher({".": "<html>maintenance</html>"})
        with pytest.raises(ValueError, match="no data rows"):
            ndbc.fetch_buoy(fetcher, NOW)

    def test_http_errors_propagate(self) -> None:
        fetcher = FixtureFetcher({".": HttpError("HTTP 404", "u", 404)})
        with pytest.raises(HttpError):
            ndbc.fetch_buoy(fetcher, NOW)
