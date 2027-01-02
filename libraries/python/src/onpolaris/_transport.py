"""One HTTP call: the key, the address (and its older form), timeout and retries."""

from __future__ import annotations

import http.client
import json
import os
import random
import re
import time
import urllib.error
import urllib.request
from email.message import Message
from email.utils import parsedate_to_datetime
from typing import IO, Any
from urllib.parse import urlsplit

from ._errors import PolarError, PolarTimeoutError, UnavailableError, error_for

#: Longest ``Retry-After`` slept on; a longer one is the caller's to handle.
MOST_WAIT = 60.0

def resolve_address(value: str) -> tuple[str, str | None]:
    """The base every path is added to, and the one an older server answers."""
    parts = urlsplit(value.strip())
    if parts.scheme not in ("http", "https") or not parts.netloc:
        raise ValueError("base_url must be a full http or https address.")
    if "@" in parts.netloc:
        raise ValueError("base_url must not carry a user name or password.")
    path = parts.path.rstrip("/")
    if not re.search(r"/v1(/t/[^/]+)?$", path):
        if path.endswith("/polar"):
            path += "/v1"
        elif path.endswith("/api"):
            path += "/polar/v1"
        else:
            api_host = (parts.hostname or "").startswith("api.")
            path += "/polar/v1" if api_host else "/api/polar/v1"
    origin = f"{parts.scheme}://{parts.netloc}"
    modern = re.match(r"^(.*?)(?:/api)?/polar/v1(/t/[^/]+)?$", path)
    legacy = f"{origin}{modern[1]}/api/v1{modern[2] or ''}" if modern else None
    return origin + path, legacy

def redact_address(address: str) -> str:
    return re.sub(r"/t/[^/?#]+", "/t/***", address)

class _NoRedirect(urllib.request.HTTPRedirectHandler):
    """A redirect would carry the key to wherever it points."""

    def redirect_request(
        self,
        req: urllib.request.Request,
        fp: IO[bytes],
        code: int,
        msg: str,
        headers: Message,
        newurl: str,
    ) -> None:
        return None

def _retry_after(headers: Message) -> float | None:
    raw = headers.get("retry-after")
    if not raw:
        return None
    try:
        return max(0.0, float(raw))
    except ValueError:
        try:
            return max(0.0, parsedate_to_datetime(raw).timestamp() - time.time())
        except (TypeError, ValueError):
            return None

def _refusal(raw: bytes, status: int) -> tuple[str, str | None, str | None]:
    """Message, type and code. A type means the gateway itself answered."""
    try:
        error = json.loads(raw).get("error")
    except (ValueError, AttributeError):
        error = None
    if isinstance(error, dict):
        message, kind, code = error.get("message"), error.get("type"), error.get("code")
        return (
            message if isinstance(message, str) else f"Polaris answered {status}.",
            kind if isinstance(kind, str) else None,
            code if isinstance(code, str) else None,
        )
    return error if isinstance(error, str) else f"Polaris answered {status}.", None, None

class Transport:
    def __init__(
        self,
        base_url: str | None = None,
        api_key: str | None = None,
        *,
        timeout: float = 120.0,
        max_retries: int = 2,
        headers: dict[str, str] | None = None,
    ) -> None:
        address = base_url or os.environ.get("POLARIS_URL")
        if not address:
            raise ValueError("Set base_url or POLARIS_URL to the address of your Polaris.")
        self._base, self._legacy = resolve_address(address)
        self._key = api_key or os.environ.get("POLAR_API_KEY") or os.environ.get("POLARIS_API_KEY")
        if not self._key and not re.search(r"/t/[^/]+$", self._base):
            raise ValueError("Set api_key, POLAR_API_KEY or POLARIS_API_KEY.")
        self._headers = dict(headers or {})
        self._timeout = timeout
        self._max_retries = max_retries
        self._old = False
        self._opener = urllib.request.build_opener(_NoRedirect())

    @property
    def base_url(self) -> str:
        """The address calls go to, without any URL token."""
        return redact_address(self._legacy if self._old and self._legacy else self._base)

    def __repr__(self) -> str:
        return f"Transport({self.base_url!r})"

    def _redact(self, text: str) -> str:
        return redact_address(text.replace(self._key, "***") if self._key else text)

    def open(
        self,
        path: str,
        *,
        method: str = "POST",
        body: Any = None,
        data: bytes | None = None,
        headers: dict[str, str] | None = None,
        timeout: float | None = None,
        idempotent: bool | None = None,
    ) -> http.client.HTTPResponse:
        """The successful answer, still open, or the typed refusal."""
        safe_to_repeat = method == "GET" if idempotent is None else idempotent
        sent = {**self._headers, **(headers or {})}
        if self._key:
            sent["authorization"] = f"Bearer {self._key}"
        if body is not None:
            data = json.dumps(body).encode()
            sent["content-type"] = "application/json"
        old = self._old
        retry = 0
        while True:
            base = self._legacy if old and self._legacy else self._base
            request = urllib.request.Request(f"{base}/{path}", data=data, headers=sent, method=method)
            try:
                response: http.client.HTTPResponse = self._opener.open(
                    request, timeout=timeout or self._timeout
                )
                self._old = old
                return response
            except urllib.error.HTTPError as caught:
                status = caught.code
                raw = caught.read(65536)
                reply = caught.headers
                caught.close()
            except (OSError, http.client.HTTPException) as caught:
                # The request may have arrived, so only a read is sent again.
                failure = self.failure(caught)
                if not safe_to_repeat or retry >= self._max_retries:
                    raise failure from None
                time.sleep(_backoff(retry))
                retry += 1
                continue
            if 300 <= status < 400:
                raise PolarError("Polaris answered with a redirect. Check base_url.", status=status)
            message, kind, code = _refusal(raw, status)
            # A 404 that is not the gateway's own envelope is a server without this address.
            if status == 404 and kind is None and not old and self._legacy:
                old = True
                continue
            if old and (status != 404 or kind is not None):
                self._old = True
            retry_after = _retry_after(reply)
            error = error_for(
                self._redact(message), status=status, type=kind, code=code, retry_after=retry_after
            )
            # 429, 503 and 529 say nothing ran, so even a POST is safe to send again.
            safe = status in (429, 503, 529) or (safe_to_repeat and status >= 500)
            if not safe or retry >= self._max_retries or (retry_after or 0) > MOST_WAIT:
                raise error
            time.sleep(_backoff(retry) if retry_after is None else retry_after)
            retry += 1

    def failure(self, caught: BaseException) -> PolarError:
        """What to raise for a network failure."""
        reason = getattr(caught, "reason", caught)
        if isinstance(reason, TimeoutError):
            return PolarTimeoutError("No answer from Polaris in time.")
        return UnavailableError(f"Could not reach Polaris ({type(reason).__name__}).")

    def read(self, path: str, **request: Any) -> tuple[bytes, Message]:
        response = self.open(path, **request)
        try:
            with response:
                return response.read(), response.headers
        except (OSError, http.client.HTTPException) as caught:
            raise self.failure(caught) from None

    def json(self, path: str, **request: Any) -> tuple[Any, Message]:
        raw, headers = self.read(path, **request)
        try:
            return json.loads(raw), headers
        except ValueError:
            raise UnavailableError(
                "Polaris answered something that is not JSON. Check base_url."
            ) from None

def _backoff(retry: int) -> float:
    """0.5 s, 1 s, 2 s ... at most 8 s, with jitter."""
    return min(8.0, 0.5 * 2**retry) * (0.75 + random.random() / 4)
