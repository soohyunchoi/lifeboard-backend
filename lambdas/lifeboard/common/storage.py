"""Object storage for widget payloads and rendered frames.

Functions talk to a ``BlobStore`` rather than to S3 directly, so the same
handler code runs in Lambda (``S3Store``) and on a laptop (``LocalStore``).

Key layout (identical in both backends)::

    widgets/<name>.json                         latest WidgetPayload per widget (private)
    widget-state/<name>.json                    a widget's bookkeeping, e.g. request caps (private)
    display/<audience>/spots/<spot>/latest.png  one surf spot's rendered frame
    display/<audience>/spots/<spot>/frame.json  FrameManifest describing that latest.png
    display/<audience>/spots.json               index of the spots and their manifests
    display/<audience>/latest.png               the default spot's frame, at its original path
    display/<audience>/frame.json               FrameManifest describing it
    render-state/<audience>/<spot>.json         renderer bookkeeping (private)

The Node renderer (renderer/src/lambda/storage.ts) uses the same layout and the
same ``LIFEBOARD_STORE`` selection. Only ``display/`` is reachable through the
CDN; see docs/display-contract.md.
"""

from __future__ import annotations

import json
import os
import tempfile
from enum import StrEnum
from pathlib import Path
from typing import TYPE_CHECKING, Any, Protocol

from lifeboard.common.contract import FrameManifest, WidgetPayload

if TYPE_CHECKING:
    from mypy_boto3_s3 import S3Client

WIDGETS_PREFIX = "widgets/"
WIDGET_STATE_PREFIX = "widget-state/"
DISPLAY_PREFIX = "display/"

# Selects the storage backend. Unset means S3 (the Lambda default);
# "local:<dir>" stores objects as files under <dir>.
STORE_ENV_VAR = "LIFEBOARD_STORE"
LOCAL_STORE_SCHEME = "local:"


class Audience(StrEnum):
    """Who a rendered frame is for.

    ``DEVICE`` is the full frame shown on the physical display. ``PUBLIC`` is
    published on the open web and must never contain private data.
    """

    DEVICE = "device"
    PUBLIC = "public"


def widget_key(widget: str) -> str:
    """Key holding the latest payload for ``widget``."""
    return f"{WIDGETS_PREFIX}{widget}.json"


def widget_state_key(widget: str) -> str:
    """Key holding ``widget``'s private bookkeeping. Render never reads it."""
    return f"{WIDGET_STATE_PREFIX}{widget}.json"


def _frame_dir(audience: Audience, spot: str | None) -> str:
    base = f"{DISPLAY_PREFIX}{audience}"
    return base if spot is None else f"{base}/spots/{spot}"


def frame_image_key(audience: Audience, spot: str | None = None) -> str:
    """A spot's frame, or with no spot the audience's original path (the default spot)."""
    return f"{_frame_dir(audience, spot)}/latest.png"


def frame_manifest_key(audience: Audience, spot: str | None = None) -> str:
    """A spot's manifest, or with no spot the audience's original path (the default spot)."""
    return f"{_frame_dir(audience, spot)}/frame.json"


def spot_index_key(audience: Audience) -> str:
    return f"{DISPLAY_PREFIX}{audience}/spots.json"


class BlobStore(Protocol):
    """Minimal key/value object store used by every function."""

    def get(self, key: str) -> bytes | None:
        """Return the object's bytes, or ``None`` if it does not exist."""
        ...

    def put(
        self,
        key: str,
        body: bytes,
        *,
        content_type: str,
        cache_control: str | None = None,
    ) -> None: ...


class S3Store:
    """``BlobStore`` backed by an S3 bucket."""

    def __init__(self, bucket: str, client: S3Client | None = None) -> None:
        if client is None:
            # Imported lazily so local runs and tests never need AWS libraries.
            import boto3

            client = boto3.client("s3")
        self._bucket = bucket
        self._client = client

    def get(self, key: str) -> bytes | None:
        try:
            obj = self._client.get_object(Bucket=self._bucket, Key=key)
        except self._client.exceptions.NoSuchKey:
            return None
        return obj["Body"].read()

    def put(
        self,
        key: str,
        body: bytes,
        *,
        content_type: str,
        cache_control: str | None = None,
    ) -> None:
        extra = {"CacheControl": cache_control} if cache_control else {}
        self._client.put_object(
            Bucket=self._bucket, Key=key, Body=body, ContentType=content_type, **extra
        )


class LocalStore:
    """``BlobStore`` backed by a directory, mirroring the S3 key layout.

    Writes are atomic (temp file + rename), so a dev server reading the
    directory never serves a half-written frame.
    """

    def __init__(self, root: Path) -> None:
        self.root = root

    def path_for(self, key: str) -> Path:
        path = (self.root / key).resolve()
        if not path.is_relative_to(self.root.resolve()):
            raise ValueError(f"key escapes store root: {key!r}")
        return path

    def get(self, key: str) -> bytes | None:
        try:
            return self.path_for(key).read_bytes()
        except FileNotFoundError:
            return None

    def put(
        self,
        key: str,
        body: bytes,
        *,
        content_type: str,
        cache_control: str | None = None,
    ) -> None:
        # Content type and cache headers are an S3/CDN concern; the local dev
        # server derives them from the file extension instead.
        path = self.path_for(key)
        path.parent.mkdir(parents=True, exist_ok=True)
        with tempfile.NamedTemporaryFile(dir=path.parent, delete=False) as tmp:
            tmp.write(body)
        os.replace(tmp.name, path)


def store_from_env() -> BlobStore:
    """Build the store selected by ``LIFEBOARD_STORE``, defaulting to S3."""
    spec = os.environ.get(STORE_ENV_VAR, "")
    if spec.startswith(LOCAL_STORE_SCHEME):
        return LocalStore(Path(spec.removeprefix(LOCAL_STORE_SCHEME)))
    return S3Store(os.environ["BUCKET_NAME"])


def is_local() -> bool:
    """True when running against a ``LocalStore`` (dev tooling and tests)."""
    return os.environ.get(STORE_ENV_VAR, "").startswith(LOCAL_STORE_SCHEME)


def write_widget_payload(store: BlobStore, payload: WidgetPayload) -> None:
    store.put(
        widget_key(payload.widget),
        payload.to_json().encode(),
        content_type="application/json",
    )


def read_widget_payload(store: BlobStore, widget: str) -> WidgetPayload | None:
    """Return the widget's latest payload, or ``None`` if it has never published."""
    raw = store.get(widget_key(widget))
    return WidgetPayload.from_json(raw) if raw is not None else None


def write_widget_state(store: BlobStore, widget: str, state: dict[str, Any]) -> None:
    store.put(
        widget_state_key(widget),
        json.dumps(state, sort_keys=True).encode(),
        content_type="application/json",
    )


def read_widget_state(store: BlobStore, widget: str) -> dict[str, Any] | None:
    """Return the widget's saved state, or ``None`` if it has none.

    Raises:
        ValueError: The stored object is not a JSON object.
    """
    raw = store.get(widget_state_key(widget))
    if raw is None:
        return None
    state = json.loads(raw)
    if not isinstance(state, dict):
        raise ValueError(f"{widget_state_key(widget)} is not a JSON object")
    return state


def read_frame_manifest(
    store: BlobStore, audience: Audience, spot: str | None = None
) -> FrameManifest | None:
    raw = store.get(frame_manifest_key(audience, spot))
    return FrameManifest.from_json(raw) if raw is not None else None
