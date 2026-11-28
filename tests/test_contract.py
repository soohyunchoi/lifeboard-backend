from datetime import UTC, datetime, timedelta

import pytest

from lifeboard.common import WidgetPayload, widget_key


def test_round_trip_preserves_payload():
    payload = WidgetPayload(
        widget="subway",
        generated_at=datetime(2026, 1, 1, 12, 0, tzinfo=UTC),
        data={"arrivals": [1767268800, 1767269100]},
    )

    assert WidgetPayload.from_json(payload.to_json()) == payload


def test_rejects_naive_timestamp():
    with pytest.raises(ValueError, match="timezone-aware"):
        WidgetPayload(widget="todos", generated_at=datetime(2026, 1, 1))


def test_rejects_unknown_schema_version():
    raw = '{"schema_version": 999, "widget": "surf", "generated_at": "2026-01-01T00:00:00+00:00"}'

    with pytest.raises(ValueError, match="schema_version"):
        WidgetPayload.from_json(raw)


def test_age_seconds():
    generated = datetime(2026, 1, 1, tzinfo=UTC)
    payload = WidgetPayload(widget="surf", generated_at=generated)

    assert payload.age_seconds(now=generated + timedelta(minutes=3)) == 180


def test_widget_key():
    assert widget_key("todos") == "widgets/todos.json"
