from datetime import UTC, datetime

import pytest

from lifeboard.common.contract import WidgetPayload
from lifeboard.common.storage import (
    Audience,
    LocalStore,
    S3Store,
    frame_image_key,
    frame_manifest_key,
    read_widget_payload,
    spot_index_key,
    store_from_env,
    write_widget_payload,
)


def test_local_store_round_trip(local_store):
    local_store.put("a/b.json", b"{}", content_type="application/json")

    assert local_store.get("a/b.json") == b"{}"
    assert (local_store.root / "a" / "b.json").exists()


def test_local_store_missing_key_returns_none(local_store):
    assert local_store.get("nope.json") is None


def test_local_store_rejects_keys_outside_root(local_store):
    with pytest.raises(ValueError, match="escapes"):
        local_store.put("../outside.txt", b"x", content_type="text/plain")


def test_store_from_env_selects_backend(tmp_path, monkeypatch):
    monkeypatch.setenv("LIFEBOARD_STORE", f"local:{tmp_path}")
    assert isinstance(store_from_env(), LocalStore)

    monkeypatch.delenv("LIFEBOARD_STORE")
    monkeypatch.setenv("BUCKET_NAME", "bucket")
    assert isinstance(store_from_env(), S3Store)


def test_widget_payload_round_trip(local_store):
    payload = WidgetPayload(
        widget="surf", generated_at=datetime(2026, 1, 1, tzinfo=UTC), data={"spot": "x"}
    )

    write_widget_payload(local_store, payload)

    assert read_widget_payload(local_store, "surf") == payload
    assert read_widget_payload(local_store, "subway") is None


def test_frame_keys_follow_display_contract():
    assert frame_image_key(Audience.PUBLIC) == "display/public/latest.png"
    assert frame_manifest_key(Audience.DEVICE) == "display/device/frame.json"
    assert frame_image_key(Audience.PUBLIC, "b67") == "display/public/spots/b67/latest.png"
    assert frame_manifest_key(Audience.DEVICE, "b90") == "display/device/spots/b90/frame.json"
    assert spot_index_key(Audience.PUBLIC) == "display/public/spots.json"
