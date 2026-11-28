"""HTTP server exposing locally rendered frames at the same paths as the CDN.

``http://localhost:8787/public/frame.json`` locally corresponds to
``<DisplayBaseUrl>/public/frame.json`` in production. Unlike production, the
device key is not enforced and any origin is allowed.
"""

from __future__ import annotations

import logging
import threading
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

logger = logging.getLogger(__name__)


class _FrameRequestHandler(SimpleHTTPRequestHandler):
    def end_headers(self) -> None:
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Expose-Headers", "ETag")
        # Always serve the newest file; the client controls polling.
        self.send_header("Cache-Control", "no-store")
        super().end_headers()

    def log_message(self, format: str, *args: object) -> None:
        logger.debug("%s - %s", self.address_string(), format % args)


def start_frame_server(
    display_root: Path, port: int, host: str = "127.0.0.1"
) -> ThreadingHTTPServer:
    """Serve ``display_root`` on a daemon thread and return the server."""
    display_root.mkdir(parents=True, exist_ok=True)
    handler = partial(_FrameRequestHandler, directory=str(display_root))
    server = ThreadingHTTPServer((host, port), handler)
    threading.Thread(target=server.serve_forever, name="frame-server", daemon=True).start()
    return server
