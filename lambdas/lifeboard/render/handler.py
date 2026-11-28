"""Render function: composes widget payloads into the frames shown on screen.

Each run reads every widget's latest payload and renders one frame per
``Audience``: the full frame for the physical display, and a redacted frame
for the public website.
"""

from __future__ import annotations

import json
import logging
import os
from datetime import UTC, datetime
from typing import Any
from zoneinfo import ZoneInfo

from lifeboard.common.storage import Audience, read_widget_payload, store_from_env
from lifeboard.render.layout import compose_frame
from lifeboard.render.publish import publish_frame
from lifeboard.render.redaction import redact_for_public

logger = logging.getLogger(__name__)
logger.setLevel(logging.INFO)


def handler(event: dict[str, Any], context: Any) -> dict[str, bool]:
    """Scheduled entry point. Returns, per audience, whether the frame changed.

    Environment (set by the CDK stack, or by devtools locally):
        WIDGETS: comma-separated widget names, in display order.
        STALE_AFTER_SECONDS: JSON object of widget name -> max payload age.
        TIMEZONE: IANA zone used for displayed times.
    """
    widgets = [name for name in os.environ["WIDGETS"].split(",") if name]
    stale_after_s: dict[str, float] = json.loads(os.environ.get("STALE_AFTER_SECONDS", "{}"))
    tz = ZoneInfo(os.environ.get("TIMEZONE", "UTC"))
    now = datetime.now(UTC)
    store = store_from_env()

    payloads = {}
    for name in widgets:
        try:
            payloads[name] = read_widget_payload(store, name)
        except ValueError:
            # A malformed or newer-schema payload is shown as missing, not fatal,
            # so one bad widget cannot blank the whole screen.
            logger.exception("unreadable payload for widget %s", name)
            payloads[name] = None

    public_payloads = {
        name: redact_for_public(payload) if payload is not None else None
        for name, payload in payloads.items()
    }

    changed = {}
    for audience, audience_payloads in (
        (Audience.DEVICE, payloads),
        (Audience.PUBLIC, public_payloads),
    ):
        image = compose_frame(widgets, audience_payloads, stale_after_s, now=now, tz=tz)
        changed[str(audience)] = publish_frame(store, audience, image, now=now)

    logger.info("render complete", extra={"changed": changed})
    return changed
