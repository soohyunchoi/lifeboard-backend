"""A small, polite HTTP client for widgets that call public web APIs.

It uses only the standard library, so widgets need no extra dependencies for HTTP.

Policy:

- A generic User-Agent. Never put personal details in it.
- One timeout per attempt, and response bodies are capped, so a slow or runaway
  server cannot eat the Lambda's time or memory.
- One retry, after a short backoff, on network errors, timeouts, and 5xx responses.
  4xx responses (429 included) are not retried: the server either refused the
  request or asked us to back off.
- ``get_json`` names the failure when a server returns an HTML page (an error or
  bot-check page) or an empty body, instead of raising a bare decode error.

Widget code depends on the ``Fetcher`` protocol rather than on ``HttpClient``, so
tests can serve recorded responses without any network access.
"""

from __future__ import annotations

import json
import time
import urllib.error
import urllib.request
from collections.abc import Mapping
from typing import Any, Protocol

DEFAULT_USER_AGENT = "lifeboard/1.0 (personal e-paper display)"
DEFAULT_TIMEOUT_S = 8.0
DEFAULT_MAX_BYTES = 5 * 1024 * 1024
DEFAULT_RETRIES = 1
_RETRY_BACKOFF_S = 0.5


class HttpError(Exception):
    """The request failed: a network error, a timeout, or a non-2xx status."""

    def __init__(self, message: str, url: str, status: int | None = None) -> None:
        super().__init__(message)
        self.url = url
        self.status = status


class BodyFormatError(ValueError):
    """The response body was not what the caller asked for (HTML, empty, too large, bad JSON)."""

    def __init__(self, message: str, url: str) -> None:
        super().__init__(message)
        self.url = url


class Fetcher(Protocol):
    """What widget data sources need from an HTTP client."""

    def get_text(self, url: str, *, headers: Mapping[str, str] | None = None) -> str: ...

    def get_json(self, url: str, *, headers: Mapping[str, str] | None = None) -> Any: ...


class HttpClient:
    """``Fetcher`` backed by ``urllib``."""

    def __init__(
        self,
        *,
        user_agent: str = DEFAULT_USER_AGENT,
        timeout_s: float = DEFAULT_TIMEOUT_S,
        retries: int = DEFAULT_RETRIES,
        max_bytes: int = DEFAULT_MAX_BYTES,
    ) -> None:
        self._user_agent = user_agent
        self._timeout_s = timeout_s
        self._retries = retries
        self._max_bytes = max_bytes

    def get_text(self, url: str, *, headers: Mapping[str, str] | None = None) -> str:
        body, _ = self._get(url, headers)
        return body.decode("utf-8", errors="replace")

    def get_json(self, url: str, *, headers: Mapping[str, str] | None = None) -> Any:
        body, content_type = self._get(url, {"Accept": "application/json", **(headers or {})})
        return parse_json_body(body.decode("utf-8", errors="replace"), url, content_type)

    def _get(self, url: str, headers: Mapping[str, str] | None) -> tuple[bytes, str]:
        if not url.lower().startswith(("https://", "http://")):
            raise HttpError(f"refusing non-http(s) URL {url[:80]}", url)
        request = urllib.request.Request(
            url, headers={"User-Agent": self._user_agent, "Accept": "*/*", **(headers or {})}
        )
        last_error: Exception | None = None
        for attempt in range(self._retries + 1):
            if attempt:
                time.sleep(_RETRY_BACKOFF_S * attempt)
            try:
                with urllib.request.urlopen(request, timeout=self._timeout_s) as response:
                    return self._read_capped(response, url), response.headers.get(
                        "Content-Type", ""
                    )
            except urllib.error.HTTPError as exc:
                error = HttpError(f"HTTP {exc.code} for {url}", url, exc.code)
                exc.close()
                if exc.code < 500:
                    raise error from None
                last_error = error
            except (urllib.error.URLError, TimeoutError, ConnectionError) as exc:
                last_error = HttpError(f"{type(exc).__name__} for {url}: {exc}", url)
        assert last_error is not None
        raise last_error

    def _read_capped(self, response: Any, url: str) -> bytes:
        declared = response.headers.get("Content-Length")
        if declared and declared.isdigit() and int(declared) > self._max_bytes:
            raise BodyFormatError(
                f"body of {declared} bytes from {url} is over the {self._max_bytes}-byte cap", url
            )
        body = response.read(self._max_bytes + 1)
        if len(body) > self._max_bytes:
            raise BodyFormatError(f"body from {url} is over the {self._max_bytes}-byte cap", url)
        return body


def parse_json_body(text: str, url: str, content_type: str | None = None) -> Any:
    """``json.loads`` with a useful error for the bodies servers send instead of JSON."""
    head = text.lstrip()[:64].lower()
    if not head:
        raise BodyFormatError(f"empty body from {url}", url)
    if head.startswith("<") or "text/html" in (content_type or "").lower():
        raise BodyFormatError(f"HTML instead of JSON from {url}", url)
    try:
        return json.loads(text)
    except json.JSONDecodeError as exc:
        raise BodyFormatError(f"invalid JSON from {url}: {str(exc)[:120]}", url) from None
