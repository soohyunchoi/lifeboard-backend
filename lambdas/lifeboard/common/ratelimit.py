"""Per-source request caps that hold across Lambda invocations.

Some sources are third-party sites that tolerate a personal dashboard but would block a
client that hammers them. Each invocation is a fresh process, so a cap needs state that
outlives it: a small ledger of recent requests per source, stored in the widget's own
state object (``widget-state/<name>.json``).

A run uses it in three steps:

1. ``RequestBudget.load`` reads the ledger.
2. ``reserve`` grants each task its full request count, or nothing, against a sliding
   window per source, and saves the grant *before* any request is made. A run that
   crashes mid-fetch therefore still counts, and a source is never half-fetched.
3. ``settle`` replaces each grant with what was actually sent, once fetching is done.

The budget fails closed: if the ledger cannot be read or the reservation cannot be saved,
every capped source is skipped for that run, because a request that is not recorded could
break the cap. A ledger that is present but unparseable is the one exception: it is
logged and replaced, since refusing forever would be worse than one uncounted window.

``MeteredFetcher`` enforces a grant within the run, so a source that makes more requests
than it declared fails loudly instead of quietly exceeding the cap.

Two overlapping runs can both read the ledger before either writes it, so the cap is
exact only when runs do not overlap. Scheduled widgets run well apart and their Lambdas
do not retry, which keeps that window to manual runs.
"""

from __future__ import annotations

import logging
import threading
from collections.abc import Iterable, Mapping
from dataclasses import dataclass, field
from datetime import UTC, datetime, timedelta
from typing import Any

from lifeboard.common.http import Fetcher
from lifeboard.common.storage import BlobStore, read_widget_state, write_widget_state

logger = logging.getLogger(__name__)

LEDGER_VERSION = 1
LEDGER_STATE_FIELD = "request_ledger"


class RateLimitedError(Exception):
    """A task was not run because its source has used its request allowance."""


class RequestBudgetError(RuntimeError):
    """A task tried to make more requests than it was granted."""


@dataclass(frozen=True)
class RequestLimit:
    """At most ``max_requests`` HTTP requests to one source in any ``window``."""

    max_requests: int
    window: timedelta = timedelta(hours=1)

    def __post_init__(self) -> None:
        if self.max_requests < 0:
            raise ValueError(f"max_requests must be >= 0, got {self.max_requests}")
        if self.window <= timedelta(0):
            raise ValueError(f"window must be positive, got {self.window}")


@dataclass(frozen=True)
class Demand:
    """What one task needs: ``requests`` HTTP requests to ``source``."""

    source: str
    requests: int


# ---------- Ledger (pure) ----------


@dataclass(frozen=True)
class LedgerEntry:
    at: datetime
    requests: int


@dataclass(frozen=True)
class RequestLedger:
    """Recent requests per source. Immutable; every change returns a new ledger."""

    entries: Mapping[str, tuple[LedgerEntry, ...]] = field(default_factory=dict)

    def used(self, source: str, limit: RequestLimit, now: datetime) -> int:
        """Requests to ``source`` inside the window ending at ``now``."""
        since = now - limit.window
        return sum(e.requests for e in self.entries.get(source, ()) if e.at > since)

    def with_entry(self, source: str, entry: LedgerEntry) -> RequestLedger:
        return RequestLedger({**self.entries, source: (*self.entries.get(source, ()), entry)})

    def replacing(self, source: str, old: LedgerEntry, new: LedgerEntry) -> RequestLedger:
        """The ledger with one ``old`` entry swapped for ``new`` (dropped if ``new`` has no
        requests). Entries are values, and tasks reserved in the same run share a time, so
        only the first equal entry is replaced, never every one that looks the same."""
        kept = list(self.entries.get(source, ()))
        kept.remove(old)
        if new.requests:
            kept.append(new)
        return RequestLedger({**self.entries, source: tuple(kept)})

    def pruned(self, limits: Mapping[str, RequestLimit], now: datetime) -> RequestLedger:
        """Only entries that still count against a configured limit."""
        out: dict[str, tuple[LedgerEntry, ...]] = {}
        for source, entries in self.entries.items():
            limit = limits.get(source)
            if limit is None:
                continue
            live = tuple(e for e in entries if e.at > now - limit.window)
            if live:
                out[source] = live
        return RequestLedger(out)

    def to_dict(self) -> dict[str, Any]:
        return {
            "version": LEDGER_VERSION,
            "sources": {
                source: [
                    {"at": e.at.astimezone(UTC).isoformat(), "requests": e.requests}
                    for e in entries
                ]
                for source, entries in sorted(self.entries.items())
            },
        }

    @classmethod
    def from_dict(cls, raw: Any) -> RequestLedger:
        """Parse ``to_dict`` output. Raises ``ValueError`` on anything else."""
        if not isinstance(raw, dict) or raw.get("version") != LEDGER_VERSION:
            raise ValueError("not a version-1 request ledger")
        sources = raw.get("sources")
        if not isinstance(sources, dict):
            raise ValueError("request ledger has no sources object")
        entries: dict[str, tuple[LedgerEntry, ...]] = {}
        for source, items in sources.items():
            if not isinstance(items, list):
                raise ValueError(f"request ledger entries for {source!r} are not a list")
            parsed = []
            for item in items:
                at = datetime.fromisoformat(item["at"])
                if at.tzinfo is None:
                    raise ValueError(f"request ledger time {item['at']!r} has no timezone")
                requests = item["requests"]
                if not isinstance(requests, int) or requests < 0:
                    raise ValueError(f"request ledger count {requests!r} is not a count")
                parsed.append(LedgerEntry(at, requests))
            entries[source] = tuple(parsed)
        return cls(entries)


@dataclass(frozen=True)
class Allocation:
    """The outcome of ``allocate``: what each task may send, and why others may not."""

    granted: Mapping[str, int]
    denied: Mapping[str, str]
    ledger: RequestLedger
    reservations: Mapping[str, tuple[str, LedgerEntry]]


def allocate(
    ledger: RequestLedger,
    limits: Mapping[str, RequestLimit],
    demands: Mapping[str, Demand],
    now: datetime,
) -> Allocation:
    """Grant tasks in order, each all or nothing, without exceeding any source's limit.

    Tasks whose source has no configured limit are granted as asked and not recorded.
    """
    granted: dict[str, int] = {}
    denied: dict[str, str] = {}
    reservations: dict[str, tuple[str, LedgerEntry]] = {}
    for task, demand in demands.items():
        limit = limits.get(demand.source)
        if limit is None:
            granted[task] = demand.requests
            continue
        used = ledger.used(demand.source, limit, now)
        if used + demand.requests > limit.max_requests:
            denied[task] = (
                f"{demand.source}: needs {demand.requests} requests, "
                f"{used} of {limit.max_requests} used in the last {_describe(limit.window)}"
            )
            continue
        entry = LedgerEntry(now, demand.requests)
        ledger = ledger.with_entry(demand.source, entry)
        granted[task] = demand.requests
        reservations[task] = (demand.source, entry)
    return Allocation(granted, denied, ledger, reservations)


def _describe(window: timedelta) -> str:
    seconds = int(window.total_seconds())
    if seconds % 3600 == 0:
        hours = seconds // 3600
        return "hour" if hours == 1 else f"{hours} hours"
    return f"{seconds // 60} min"


# ---------- Budget (I/O) ----------


class RequestBudget:
    """One run's view of a widget's request ledger in storage."""

    def __init__(
        self,
        store: BlobStore,
        widget: str,
        limits: Mapping[str, RequestLimit],
        now: datetime,
        ledger: RequestLedger | None,
        state: dict[str, Any],
    ) -> None:
        self._store = store
        self._widget = widget
        self._limits = limits
        self._now = now
        # None means the ledger could not be read, so capped sources are refused.
        self._ledger = ledger
        self._state = state
        self._reservations: Mapping[str, tuple[str, LedgerEntry]] = {}

    @classmethod
    def load(
        cls, store: BlobStore, widget: str, limits: Mapping[str, RequestLimit], now: datetime
    ) -> RequestBudget:
        """Read the ledger. Never raises; see the module docstring for the failure policy."""
        try:
            state = read_widget_state(store, widget) or {}
        except ValueError as exc:
            # Present but not a JSON object: replace it, as with a malformed ledger.
            logger.warning("replacing malformed widget state: %s", exc)
            return cls(store, widget, limits, now, RequestLedger(), {})
        except Exception as exc:
            logger.warning("request ledger unreadable; skipping capped sources: %s", exc)
            return cls(store, widget, limits, now, None, {})
        raw = state.get(LEDGER_STATE_FIELD)
        if raw is None:
            return cls(store, widget, limits, now, RequestLedger(), state)
        try:
            ledger = RequestLedger.from_dict(raw)
        except (ValueError, KeyError, TypeError) as exc:
            logger.warning("replacing malformed request ledger: %s", exc)
            ledger = RequestLedger()
        return cls(store, widget, limits, now, ledger, state)

    def reserve(self, demands: Mapping[str, Demand]) -> Allocation:
        """Grant what the limits allow and save the grants before anything is fetched."""
        capped = {task for task, d in demands.items() if d.source in self._limits}
        if self._ledger is None:
            return self._refuse(demands, capped, "request ledger unreadable")
        allocation = allocate(self._ledger, self._limits, demands, self._now)
        if allocation.reservations:
            try:
                self._save(allocation.ledger)
            except Exception as exc:
                logger.warning("could not save request ledger; skipping capped sources: %s", exc)
                return self._refuse(demands, capped, "request ledger could not be saved")
        self._ledger = allocation.ledger
        self._reservations = allocation.reservations
        return allocation

    def settle(self, sent: Mapping[str, int]) -> None:
        """Record what each reserved task actually sent.

        A task missing from ``sent`` keeps its whole reservation: use that for a task
        that may still be sending (one abandoned at a deadline). Best effort: a failed
        save also keeps the reservations, which only errs on the side of fewer requests.
        """
        if self._ledger is None:
            return
        ledger = self._ledger
        for task, (source, entry) in self._reservations.items():
            if task not in sent:
                continue
            actual = min(sent[task], entry.requests)
            if actual != entry.requests:
                ledger = ledger.replacing(source, entry, LedgerEntry(entry.at, actual))
        if ledger == self._ledger:
            return
        try:
            self._save(ledger)
        except Exception as exc:
            logger.warning("could not settle request ledger: %s", exc)
            return
        self._ledger = ledger

    def _save(self, ledger: RequestLedger) -> None:
        pruned = ledger.pruned(self._limits, self._now)
        self._state = {**self._state, LEDGER_STATE_FIELD: pruned.to_dict()}
        write_widget_state(self._store, self._widget, self._state)

    def _refuse(self, demands: Mapping[str, Demand], capped: Iterable[str], why: str) -> Allocation:
        capped = set(capped)
        return Allocation(
            granted={t: d.requests for t, d in demands.items() if t not in capped},
            denied={t: f"{demands[t].source}: {why}" for t in capped},
            ledger=self._ledger or RequestLedger(),
            reservations={},
        )


# ---------- Enforcement within a run ----------


class MeteredFetcher:
    """A ``Fetcher`` that allows at most ``allowance`` requests and counts what it sends.

    Wrap an ``HttpClient`` built with ``retries=0`` so that each call is exactly one
    request on the wire. Thread-safe, because sources fan their requests out on threads.
    """

    def __init__(self, inner: Fetcher, allowance: int, source: str) -> None:
        self._inner = inner
        self._allowance = allowance
        self._source = source
        self._sent = 0
        self._lock = threading.Lock()

    @property
    def sent(self) -> int:
        with self._lock:
            return self._sent

    def get_text(self, url: str, *, headers: Mapping[str, str] | None = None) -> str:
        self._take()
        return self._inner.get_text(url, headers=headers)

    def get_json(self, url: str, *, headers: Mapping[str, str] | None = None) -> Any:
        self._take()
        return self._inner.get_json(url, headers=headers)

    def _take(self) -> None:
        with self._lock:
            if self._sent >= self._allowance:
                raise RequestBudgetError(
                    f"{self._source}: request {self._sent + 1} exceeds the "
                    f"{self._allowance} granted for this run"
                )
            self._sent += 1
