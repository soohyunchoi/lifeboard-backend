import io
from datetime import UTC, datetime, timedelta
from zoneinfo import ZoneInfo

import pytest
from PIL import Image

from lifeboard.common.contract import WidgetPayload
from lifeboard.common.storage import (
    Audience,
    frame_image_key,
    read_frame_manifest,
    write_widget_payload,
)
from lifeboard.render import handler as render_handler
from lifeboard.render.layout import compose_frame, widget_status
from lifeboard.render.palette import DISPLAY_HEIGHT, DISPLAY_WIDTH, SPECTRA6_PALETTE
from lifeboard.render.publish import publish_frame
from lifeboard.render.redaction import redact_for_public

from .conftest import FIXTURES_DIR

NOW = datetime(2026, 1, 1, 12, 0, tzinfo=UTC)


def _fixture(name: str) -> WidgetPayload:
    payload = WidgetPayload.from_json((FIXTURES_DIR / f"{name}.json").read_text())
    return WidgetPayload(widget=payload.widget, generated_at=NOW, data=payload.data)


def _frame(**payloads: WidgetPayload | None) -> Image.Image:
    return compose_frame(list(payloads), payloads, {}, now=NOW, tz=ZoneInfo("America/New_York"))


def test_frame_matches_panel_and_uses_only_palette_colors():
    image = _frame(todos=_fixture("todos"), subway=_fixture("subway"), surf=None)

    assert image.size == (DISPLAY_WIDTH, DISPLAY_HEIGHT)
    colors = {rgb for _, rgb in image.convert("RGB").getcolors(maxcolors=1 << 16)}
    assert colors <= set(SPECTRA6_PALETTE.values())


def test_frame_is_portrait():
    # The display is mounted in portrait; the firmware rotates frames onto the
    # landscape-native panel (see docs/display-contract.md).
    assert (DISPLAY_WIDTH, DISPLAY_HEIGHT) == (1200, 1600)


def test_public_redaction_removes_todo_text():
    redacted = redact_for_public(_fixture("todos"))

    assert redacted.data == {"count": 3}
    assert "Renew passport" not in redacted.to_json()


def test_widgets_without_redactor_are_published_unchanged():
    surf = _fixture("surf")

    assert redact_for_public(surf) is surf


@pytest.mark.parametrize(
    ("age", "label"),
    [(None, "NO DATA"), (timedelta(minutes=1), "LIVE"), (timedelta(hours=1), "STALE")],
)
def test_widget_status(age, label):
    payload = None if age is None else WidgetPayload("subway", NOW - age)

    assert widget_status(payload, stale_after_s=360, now=NOW).label == label


def test_publish_skips_unchanged_image_but_refreshes_heartbeat(local_store):
    image = _frame(surf=_fixture("surf"))
    later = NOW + timedelta(minutes=2)

    assert publish_frame(local_store, Audience.PUBLIC, image, now=NOW) is True
    assert publish_frame(local_store, Audience.PUBLIC, image, now=later) is False

    manifest = read_frame_manifest(local_store, Audience.PUBLIC)
    assert manifest.generated_at == NOW
    assert manifest.rendered_at == later
    stored = Image.open(io.BytesIO(local_store.get(frame_image_key(Audience.PUBLIC))))
    assert stored.size == (manifest.width, manifest.height)


def test_handler_renders_both_audiences(local_store, monkeypatch):
    monkeypatch.setenv("WIDGETS", "todos,surf")
    monkeypatch.setenv("STALE_AFTER_SECONDS", '{"todos": 900, "surf": 10800}')
    write_widget_payload(local_store, _fixture("todos"))
    local_store.put("widgets/surf.json", b'{"schema_version": 99}', content_type="application/json")

    changed = render_handler.handler({}, None)

    assert changed == {"device": True, "public": True}
    device = read_frame_manifest(local_store, Audience.DEVICE)
    public = read_frame_manifest(local_store, Audience.PUBLIC)
    # Same widgets, but the todos panel differs once redacted.
    assert device.sha256 != public.sha256
