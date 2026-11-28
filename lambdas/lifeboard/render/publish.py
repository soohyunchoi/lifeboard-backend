"""Writes rendered frames and their manifests to the store."""

from __future__ import annotations

import hashlib
import io
from dataclasses import replace
from datetime import datetime

from PIL import Image

from lifeboard.common.contract import FrameManifest
from lifeboard.common.storage import (
    Audience,
    BlobStore,
    frame_image_key,
    frame_manifest_key,
    read_frame_manifest,
)
from lifeboard.render.palette import PALETTE_NAME

# The device and simulator poll the manifest and fetch the PNG by hash, so the
# manifest must be short-lived. The PNG is also fetched without a hash by the
# device, so it cannot be cached for long either.
MANIFEST_CACHE_CONTROL = "max-age=15"
IMAGE_CACHE_CONTROL = "max-age=60"


def encode_png(image: Image.Image) -> bytes:
    buffer = io.BytesIO()
    image.save(buffer, format="PNG", optimize=True)
    return buffer.getvalue()


def publish_frame(
    store: BlobStore, audience: Audience, image: Image.Image, *, now: datetime
) -> bool:
    """Publish ``image`` for ``audience``. Returns whether the image changed.

    The PNG is written before the manifest, so a manifest never refers to an
    image that does not exist yet. An unchanged image is not re-uploaded, but
    the manifest is always rewritten so ``rendered_at`` works as a heartbeat.
    """
    png = encode_png(image)
    digest = hashlib.sha256(png).hexdigest()
    previous = read_frame_manifest(store, audience)

    if previous is not None and previous.sha256 == digest:
        manifest = replace(previous, rendered_at=now)
        changed = False
    else:
        store.put(
            frame_image_key(audience),
            png,
            content_type="image/png",
            cache_control=IMAGE_CACHE_CONTROL,
        )
        manifest = FrameManifest(
            sha256=digest,
            generated_at=now,
            rendered_at=now,
            width=image.width,
            height=image.height,
            palette=PALETTE_NAME,
        )
        changed = True

    store.put(
        frame_manifest_key(audience),
        manifest.to_json().encode(),
        content_type="application/json",
        cache_control=MANIFEST_CACHE_CONTROL,
    )
    return changed
