from __future__ import annotations

import json
import threading
from datetime import UTC, datetime, timedelta
from typing import Any

import pytest

from lifeboard.common.ratelimit import (
    LEDGER_STATE_FIELD,
    Demand,
    LedgerEntry,
    MeteredFetcher,
    RequestBudget,
    RequestBudgetError,
    RequestLedger,
    RequestLimit,
    allocate,
)
from lifeboard.common.storage import LocalStore, read_widget_state, widget_state_key

NOW = datetime(2026, 12, 21, 15, 0, tzinfo=UTC)
LIMITS = {"site": RequestLimit(max_requests=4)}


def _ledger(*entries: tuple[str, timedelta, int]) -> RequestLedger:
    ledger = RequestLedger()
    for source, ago, requests in entries:
        ledger = ledger.with_entry(source, LedgerEntry(NOW - ago, requests))
    return ledger


# ---------- RequestLimit ----------


def test_limit_rejects_negative_counts_and_empty_windows():
    with pytest.raises(ValueError):
        RequestLimit(max_requests=-1)
    with pytest.raises(ValueError):
        RequestLimit(max_requests=1, window=timedelta(0))


# ---------- allocate ----------


def test_allocate_grants_within_the_limit_and_reserves_it():
    allocation = allocate(RequestLedger(), LIMITS, {"a": Demand("site", 3)}, NOW)

    assert allocation.granted == {"a": 3}
    assert allocation.denied == {}
    assert allocation.ledger.used("site", LIMITS["site"], NOW) == 3


def test_allocate_is_all_or_nothing_per_task_in_order():
    demands = {"a": Demand("site", 3), "b": Demand("site", 2), "c": Demand("site", 1)}

    allocation = allocate(RequestLedger(), LIMITS, demands, NOW)

    # b would take the total to 5, so it gets nothing; c still fits
    assert allocation.granted == {"a": 3, "c": 1}
    assert allocation.denied == {"b": "site: needs 2 requests, 3 of 4 used in the last hour"}


def test_allocate_counts_only_requests_inside_the_sliding_window():
    ledger = _ledger(("site", timedelta(minutes=61), 4), ("site", timedelta(minutes=59), 2))

    allocation = allocate(ledger, LIMITS, {"a": Demand("site", 2), "b": Demand("site", 1)}, NOW)

    assert allocation.granted == {"a": 2}
    assert set(allocation.denied) == {"b"}


def test_allocate_passes_uncapped_sources_through_unrecorded():
    allocation = allocate(RequestLedger(), LIMITS, {"x": Demand("other", 50)}, NOW)

    assert allocation.granted == {"x": 50}
    assert allocation.reservations == {}
    assert allocation.ledger == RequestLedger()


def test_allocate_denies_a_task_larger_than_its_whole_limit():
    allocation = allocate(RequestLedger(), LIMITS, {"a": Demand("site", 5)}, NOW)

    assert allocation.granted == {}
    assert allocation.denied == {"a": "site: needs 5 requests, 0 of 4 used in the last hour"}


# ---------- RequestLedger ----------


def test_ledger_round_trips_through_json():
    ledger = _ledger(("site", timedelta(minutes=5), 2), ("other", timedelta(0), 1))

    assert RequestLedger.from_dict(json.loads(json.dumps(ledger.to_dict()))) == ledger


@pytest.mark.parametrize(
    "raw",
    [
        None,
        {"version": 2, "sources": {}},
        {"version": 1},
        {"version": 1, "sources": {"site": "nope"}},
        {"version": 1, "sources": {"site": [{"at": "2026-12-21T15:00:00", "requests": 1}]}},
        {"version": 1, "sources": {"site": [{"at": "2026-12-21T15:00:00+00:00", "requests": -1}]}},
    ],
)
def test_ledger_rejects_anything_but_its_own_format(raw):
    with pytest.raises(ValueError):
        RequestLedger.from_dict(raw)


def test_pruning_drops_expired_entries_and_unconfigured_sources():
    ledger = _ledger(
        ("site", timedelta(minutes=61), 1),
        ("site", timedelta(minutes=1), 2),
        ("retired", timedelta(minutes=1), 9),
    )

    assert ledger.pruned(LIMITS, NOW) == _ledger(("site", timedelta(minutes=1), 2))


# ---------- RequestBudget ----------


def _saved(store: LocalStore) -> RequestLedger:
    state = read_widget_state(store, "w")
    assert state is not None
    return RequestLedger.from_dict(state[LEDGER_STATE_FIELD])


def test_reserve_saves_the_grant_before_anything_is_fetched(local_store):
    budget = RequestBudget.load(local_store, "w", LIMITS, NOW)

    budget.reserve({"a": Demand("site", 3)})

    assert _saved(local_store).used("site", LIMITS["site"], NOW) == 3


def test_grants_accumulate_across_runs_until_the_limit(local_store):
    first = RequestBudget.load(local_store, "w", LIMITS, NOW).reserve({"a": Demand("site", 2)})
    later = NOW + timedelta(minutes=10)
    second = RequestBudget.load(local_store, "w", LIMITS, later).reserve({"a": Demand("site", 2)})
    third = RequestBudget.load(local_store, "w", LIMITS, later).reserve({"a": Demand("site", 2)})

    assert (first.granted, second.granted, third.granted) == ({"a": 2}, {"a": 2}, {})


def test_settle_records_what_was_actually_sent(local_store):
    budget = RequestBudget.load(local_store, "w", LIMITS, NOW)
    budget.reserve({"a": Demand("site", 3), "b": Demand("site", 1)})

    budget.settle({"a": 1, "b": 0})

    assert _saved(local_store).used("site", LIMITS["site"], NOW) == 1


def test_settle_keeps_the_reservation_of_a_task_that_may_still_be_sending(local_store):
    budget = RequestBudget.load(local_store, "w", LIMITS, NOW)
    budget.reserve({"a": Demand("site", 3)})

    budget.settle({})

    assert _saved(local_store).used("site", LIMITS["site"], NOW) == 3


def test_reserve_keeps_other_state_fields(local_store):
    local_store.put(widget_state_key("w"), b'{"other": 1}', content_type="application/json")

    RequestBudget.load(local_store, "w", LIMITS, NOW).reserve({"a": Demand("site", 1)})

    assert read_widget_state(local_store, "w")["other"] == 1


class _FailingStore:
    """A store whose reads or writes of every key raise, as an S3 outage would."""

    def __init__(self, inner: LocalStore, *, get: bool = False, put: bool = False) -> None:
        self._inner = inner
        self._get = get
        self._put = put

    def get(self, key: str) -> bytes | None:
        if self._get:
            raise ConnectionError("store unreachable")
        return self._inner.get(key)

    def put(self, key: str, body: bytes, **kwargs: Any) -> None:
        if self._put:
            raise ConnectionError("store unreachable")
        self._inner.put(key, body, **kwargs)


def test_unreadable_ledger_refuses_capped_sources_only(local_store, caplog):
    store = _FailingStore(local_store, get=True)
    demands = {"a": Demand("site", 1), "x": Demand("other", 1)}

    allocation = RequestBudget.load(store, "w", LIMITS, NOW).reserve(demands)

    assert allocation.granted == {"x": 1}
    assert allocation.denied == {"a": "site: request ledger unreadable"}
    assert "request ledger unreadable" in caplog.text


def test_unsaveable_reservation_refuses_capped_sources(local_store):
    store = _FailingStore(local_store, put=True)

    allocation = RequestBudget.load(store, "w", LIMITS, NOW).reserve({"a": Demand("site", 1)})

    assert allocation.granted == {}
    assert allocation.denied == {"a": "site: request ledger could not be saved"}


def test_malformed_ledger_is_replaced_rather_than_blocking_forever(local_store, caplog):
    state = json.dumps({LEDGER_STATE_FIELD: {"version": 99}}).encode()
    local_store.put(widget_state_key("w"), state, content_type="application/json")

    allocation = RequestBudget.load(local_store, "w", LIMITS, NOW).reserve({"a": Demand("site", 1)})

    assert allocation.granted == {"a": 1}
    assert _saved(local_store).used("site", LIMITS["site"], NOW) == 1
    assert "replacing malformed request ledger" in caplog.text


# ---------- MeteredFetcher ----------


class _CountingFetcher:
    def __init__(self) -> None:
        self.calls = 0
        self._lock = threading.Lock()

    def get_text(self, url: str, *, headers=None) -> str:
        with self._lock:
            self.calls += 1
        return ""

    def get_json(self, url: str, *, headers=None) -> Any:
        with self._lock:
            self.calls += 1
        return {}


def test_metered_fetcher_refuses_requests_beyond_its_allowance():
    inner = _CountingFetcher()
    fetcher = MeteredFetcher(inner, allowance=2, source="site")

    fetcher.get_json("https://a.test")
    fetcher.get_text("https://a.test")
    with pytest.raises(RequestBudgetError, match="request 3 exceeds the 2 granted"):
        fetcher.get_json("https://a.test")

    assert (fetcher.sent, inner.calls) == (2, 2)


def test_metered_fetcher_counts_exactly_under_concurrency():
    inner = _CountingFetcher()
    fetcher = MeteredFetcher(inner, allowance=50, source="site")
    refused: list[Exception] = []

    def call() -> None:
        try:
            fetcher.get_json("https://a.test")
        except RequestBudgetError as exc:
            refused.append(exc)

    threads = [threading.Thread(target=call) for _ in range(80)]
    for t in threads:
        t.start()
    for t in threads:
        t.join()

    assert (fetcher.sent, inner.calls, len(refused)) == (50, 50, 30)


def test_state_that_is_not_json_is_replaced(local_store, caplog):
    local_store.put(widget_state_key("w"), b"{truncated", content_type="application/json")

    allocation = RequestBudget.load(local_store, "w", LIMITS, NOW).reserve({"a": Demand("site", 1)})

    assert allocation.granted == {"a": 1}
    assert _saved(local_store).used("site", LIMITS["site"], NOW) == 1
    assert "replacing malformed widget state" in caplog.text
