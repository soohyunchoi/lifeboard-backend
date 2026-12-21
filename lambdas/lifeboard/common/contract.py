"""Versioned JSON documents exchanged between functions and clients.

- ``WidgetPayload``: written by each widget, read by the renderer. Keeping this
  envelope small and versioned lets widgets and the renderer deploy independently.
- ``FrameManifest``: written by the renderer next to each frame, read by the
  display and the website simulator. Its shape is a public contract documented
  in docs/display-contract.md; change both together. The renderer is Node
  (renderer/src/lambda/contract.ts) and serializes it byte-for-byte like
  ``to_json`` here, which stays the reference for Python readers and tests.
"""

from __future__ import annotations

import json
from dataclasses import dataclass, field
from datetime import UTC, datetime
from typing import Any

# Bump when the envelope shape changes in a way older readers cannot handle.
SCHEMA_VERSION = 1


@dataclass(frozen=True)
class WidgetPayload:
    """A single widget's latest snapshot.

    Attributes:
        widget: Stable widget identifier, e.g. ``"subway"``. Also its S3 key stem.
        generated_at: When the data was fetched (timezone-aware, UTC).
        data: Widget-specific body. Its shape is owned by the widget and its
            matching renderer; it must be JSON-serializable.
        schema_version: Envelope version, see ``SCHEMA_VERSION``.
    """

    widget: str
    generated_at: datetime
    data: dict[str, Any] = field(default_factory=dict)
    schema_version: int = SCHEMA_VERSION

    def __post_init__(self) -> None:
        if self.generated_at.tzinfo is None:
            raise ValueError("generated_at must be timezone-aware")

    def age_seconds(self, now: datetime | None = None) -> float:
        """Seconds elapsed since the payload was generated."""
        now = now or datetime.now(UTC)
        return (now - self.generated_at).total_seconds()

    def to_json(self) -> str:
        return json.dumps(
            {
                "schema_version": self.schema_version,
                "widget": self.widget,
                "generated_at": self.generated_at.astimezone(UTC).isoformat(),
                "data": self.data,
            },
            separators=(",", ":"),
        )

    @classmethod
    def from_json(cls, raw: str | bytes) -> WidgetPayload:
        doc = json.loads(raw)
        version = doc.get("schema_version")
        if version != SCHEMA_VERSION:
            raise ValueError(f"unsupported widget schema_version: {version!r}")
        return cls(
            widget=doc["widget"],
            generated_at=datetime.fromisoformat(doc["generated_at"]),
            data=doc.get("data", {}),
            schema_version=version,
        )


# Version of the FrameManifest document; part of the public display contract.
FRAME_SCHEMA_VERSION = 1


@dataclass(frozen=True)
class FrameManifest:
    """Metadata describing the current frame for one audience.

    Attributes:
        sha256: Hex digest of the PNG. Clients refetch the image only when it changes.
        generated_at: When the image content last changed.
        rendered_at: When the renderer last ran, whether or not the image changed.
            Clients use it as a heartbeat to detect a stalled backend.
        width: Image width in pixels.
        height: Image height in pixels.
        palette: Name of the color set the image is restricted to.
        image: Image file name, relative to the manifest.
    """

    sha256: str
    generated_at: datetime
    rendered_at: datetime
    width: int
    height: int
    palette: str = "spectra6"
    image: str = "latest.png"
    schema_version: int = FRAME_SCHEMA_VERSION

    def to_json(self) -> str:
        return json.dumps(
            {
                "schema_version": self.schema_version,
                "generated_at": self.generated_at.astimezone(UTC).isoformat(),
                "rendered_at": self.rendered_at.astimezone(UTC).isoformat(),
                "sha256": self.sha256,
                "width": self.width,
                "height": self.height,
                "palette": self.palette,
                "image": self.image,
            },
            separators=(",", ":"),
        )

    @classmethod
    def from_json(cls, raw: str | bytes) -> FrameManifest:
        doc = json.loads(raw)
        version = doc.get("schema_version")
        if version != FRAME_SCHEMA_VERSION:
            raise ValueError(f"unsupported frame schema_version: {version!r}")
        return cls(
            sha256=doc["sha256"],
            generated_at=datetime.fromisoformat(doc["generated_at"]),
            rendered_at=datetime.fromisoformat(doc["rendered_at"]),
            width=doc["width"],
            height=doc["height"],
            palette=doc["palette"],
            image=doc["image"],
            schema_version=version,
        )
