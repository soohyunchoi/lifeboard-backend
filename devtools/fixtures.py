"""Seeds the local store with sample widget payloads, so render can run offline."""

from __future__ import annotations

from collections.abc import Iterable
from dataclasses import replace
from datetime import UTC, datetime
from pathlib import Path

from devtools.environment import FIXTURES_DIR


def available_fixtures(fixtures_dir: Path = FIXTURES_DIR) -> list[str]:
    return sorted(path.stem for path in fixtures_dir.glob("*.json"))


def seed(
    root: Path,
    widgets: Iterable[str] | None = None,
    *,
    now: datetime | None = None,
    fixtures_dir: Path = FIXTURES_DIR,
) -> list[str]:
    """Write fixture payloads into the local store at ``root``. Returns the widgets seeded.

    Each payload's ``generated_at`` is set to ``now`` so it renders as fresh.
    """
    from lifeboard.common.contract import WidgetPayload
    from lifeboard.common.storage import LocalStore, write_widget_payload

    store = LocalStore(root)
    now = now or datetime.now(UTC)
    seeded = []
    for name in widgets if widgets is not None else available_fixtures(fixtures_dir):
        path = fixtures_dir / f"{name}.json"
        if not path.exists():
            continue
        payload = WidgetPayload.from_json(path.read_text())
        write_widget_payload(store, replace(payload, generated_at=now))
        seeded.append(name)
    return seeded
