from __future__ import annotations

from dataclasses import dataclass
from datetime import datetime, timezone
from email.utils import parsedate_to_datetime
import ipaddress
import socket
import time
from collections.abc import Callable, Iterable
from typing import Any
from urllib.parse import urljoin, urlsplit, urlunsplit
from urllib.robotparser import RobotFileParser

import httpcore
import httpx

from ...security.hashing import sha256_bytes
from .contracts import AcquisitionError


Resolver = Callable[[str], list[str]]


def _default_resolver(host: str) -> list[str]:
    try:
        return sorted({item[4][0] for item in socket.getaddrinfo(host, None, type=socket.SOCK_STREAM)})
    except socket.gaierror as exc:
        raise AcquisitionError("ACQUISITION_DNS_FAILED", "approved host could not be resolved", retryable=True) from exc


def _origin(url: str) -> str:
    parsed = urlsplit(url)
    if parsed.scheme.lower() not in {"http", "https"} or not parsed.hostname:
        raise AcquisitionError("ACQUISITION_URL_INVALID", "only absolute HTTP(S) URLs are allowed")
    default_port = 443 if parsed.scheme == "https" else 80
    try:
        port = parsed.port or default_port
    except ValueError as exc:
        raise AcquisitionError("ACQUISITION_URL_INVALID", "URL port is invalid") from exc
    return f"{parsed.scheme.lower()}://{(parsed.hostname or '').lower()}:{port}"


def _addresses(host: str, resolver: Resolver) -> list[ipaddress.IPv4Address | ipaddress.IPv6Address]:
    try:
        return [ipaddress.ip_address(host)]
    except ValueError:
        resolved = resolver(host)
        if not resolved:
            raise AcquisitionError("ACQUISITION_DNS_FAILED", "approved host resolved to no addresses", retryable=True)
        try:
            return [ipaddress.ip_address(value) for value in resolved]
        except ValueError as exc:
            raise AcquisitionError("ACQUISITION_DNS_INVALID", "resolver returned an invalid address") from exc


class NetworkPolicy:
    def __init__(self, origins: set[str], resolver: Resolver):
        self._origins = frozenset(origins)
        self._resolver = resolver

    @classmethod
    def from_urls(cls, urls: Iterable[str], *, resolver: Resolver | None = None) -> "NetworkPolicy":
        values = list(urls)
        policy = cls({_origin(value) for value in values}, resolver or _default_resolver)
        for value in values:
            policy.validate(value)
        return policy

    def validate(self, url: str) -> str:
        parsed = urlsplit(url)
        if parsed.scheme.lower() not in {"http", "https"} or not parsed.hostname:
            raise AcquisitionError("ACQUISITION_URL_INVALID", "only absolute HTTP(S) URLs are allowed")
        if parsed.username is not None or parsed.password is not None:
            raise AcquisitionError("ACQUISITION_URL_CREDENTIALS_FORBIDDEN", "URL credentials are forbidden")
        if _origin(url) not in self._origins:
            raise AcquisitionError("ACQUISITION_HOST_NOT_ALLOWED", "URL origin was not approved")
        self.connection_address(parsed.hostname)
        return urlunsplit((parsed.scheme.lower(), parsed.netloc.lower(), parsed.path or "/", parsed.query, ""))

    def connection_address(self, host: str) -> str:
        addresses = _addresses(host, self._resolver)
        if any(not address.is_global for address in addresses):
            raise AcquisitionError(
                "ACQUISITION_PRIVATE_ADDRESS",
                "localhost, private, metadata, and reserved addresses are forbidden",
            )
        return str(addresses[0])

    def host_pins(self, urls: Iterable[str]) -> dict[str, str]:
        pins: dict[str, str] = {}
        for url in urls:
            approved = self.validate(url)
            host = urlsplit(approved).hostname
            if host is not None:
                pins[host] = self.connection_address(host)
        return pins


class PinnedNetworkBackend(httpcore.NetworkBackend):
    """Resolve through NetworkPolicy and connect to that exact approved address."""

    def __init__(self, policy: NetworkPolicy, *, backend: Any | None = None):
        self._policy = policy
        self._backend = backend or httpcore.SyncBackend()

    def connect_tcp(
        self,
        host: str,
        port: int,
        timeout: float | None = None,
        local_address: str | None = None,
        socket_options: Iterable[tuple[Any, ...]] | None = None,
    ) -> httpcore.NetworkStream:
        approved_address = self._policy.connection_address(host)
        return self._backend.connect_tcp(
            approved_address,
            port,
            timeout=timeout,
            local_address=local_address,
            socket_options=socket_options,
        )

    def connect_unix_socket(self, *args: Any, **kwargs: Any) -> httpcore.NetworkStream:
        raise RuntimeError("UNIX sockets are forbidden for acquisition")

    def sleep(self, seconds: float) -> None:
        self._backend.sleep(seconds)


class PinnedHTTPTransport(httpx.HTTPTransport):
    """HTTPX transport whose socket destination is pinned after policy validation."""

    def __init__(self, policy: NetworkPolicy):
        super().__init__(trust_env=False)
        self._pool.close()
        self._pool = httpcore.ConnectionPool(
            ssl_context=httpx.create_ssl_context(trust_env=False),
            network_backend=PinnedNetworkBackend(policy),
        )


@dataclass(frozen=True, slots=True)
class FetchedPage:
    url: str
    status_code: int
    headers: dict[str, str]
    content: bytes
    sha256: str
    retries: int


class HttpFetcher:
    def __init__(
        self,
        policy: NetworkPolicy,
        *,
        transport: httpx.BaseTransport | None = None,
        sleep: Callable[[float], None] = time.sleep,
        monotonic: Callable[[], float] = time.monotonic,
        timeout_seconds: float = 20.0,
    ):
        self.policy = policy
        self._sleep = sleep
        self._monotonic = monotonic
        self._last_request_at: float | None = None
        self._client = httpx.Client(
            transport=transport or PinnedHTTPTransport(policy),
            timeout=httpx.Timeout(timeout_seconds),
            follow_redirects=False,
            trust_env=False,
        )
        self._robots: dict[str, RobotFileParser | None] = {}

    def _throttle(self, requests_per_minute: int) -> None:
        interval = 60.0 / requests_per_minute
        now = self._monotonic()
        if self._last_request_at is not None:
            remaining = interval - (now - self._last_request_at)
            if remaining > 0:
                self._sleep(remaining)
        self._last_request_at = self._monotonic()

    @staticmethod
    def _retry_delay(response: httpx.Response | None, retry_index: int) -> float:
        value = response.headers.get("Retry-After") if response is not None else None
        if value is not None:
            try:
                return min(30.0, max(0.0, float(value)))
            except ValueError:
                try:
                    parsed = parsedate_to_datetime(value)
                    if parsed.tzinfo is None:
                        parsed = parsed.replace(tzinfo=timezone.utc)
                    return min(30.0, max(0.0, (parsed - datetime.now(timezone.utc)).total_seconds()))
                except (TypeError, ValueError, OverflowError):
                    pass
        return min(30.0, 0.25 * (2 ** retry_index))

    def fetch(
        self,
        url: str,
        *,
        requests_per_minute: int,
        max_retries: int,
        max_bytes: int,
        accepted_statuses: set[int] | None = None,
        accepted_content_types: set[str] | None = None,
    ) -> FetchedPage:
        accepted_statuses = accepted_statuses or set()
        content_types = accepted_content_types or {
            "text/html", "text/plain", "text/csv", "application/json", "application/xml", "text/xml",
        }
        current = self.policy.validate(url)
        redirects = 0
        retries = 0
        while True:
            self.policy.validate(current)
            self._throttle(requests_per_minute)
            response: httpx.Response | None = None
            try:
                with self._client.stream("GET", current, headers={"User-Agent": "DataAnalysisAgent/0.1"}) as response:
                    if response.status_code in {301, 302, 303, 307, 308}:
                        location = response.headers.get("Location")
                        if not location:
                            raise AcquisitionError("ACQUISITION_REDIRECT_INVALID", "redirect response omitted Location")
                        redirects += 1
                        if redirects > 5:
                            raise AcquisitionError("ACQUISITION_REDIRECT_LIMIT", "redirect limit exceeded")
                        current = self.policy.validate(urljoin(current, location))
                        continue
                    if response.status_code == 429 or 500 <= response.status_code <= 599:
                        if retries >= max_retries:
                            raise AcquisitionError(
                                "ACQUISITION_RETRY_EXHAUSTED",
                                "HTTP retry budget was exhausted",
                                retryable=True,
                            )
                        delay = self._retry_delay(response, retries)
                        retries += 1
                        self._sleep(delay)
                        continue
                    if not (200 <= response.status_code <= 299 or response.status_code in accepted_statuses):
                        raise AcquisitionError("ACQUISITION_HTTP_STATUS", f"HTTP status {response.status_code} was not accepted")
                    declared_length = response.headers.get("Content-Length")
                    if declared_length is not None:
                        try:
                            if int(declared_length) > max_bytes:
                                raise AcquisitionError("ACQUISITION_RESPONSE_TOO_LARGE", "response exceeds the byte budget")
                        except ValueError:
                            raise AcquisitionError("ACQUISITION_CONTENT_LENGTH_INVALID", "Content-Length is invalid")
                    media_type = response.headers.get("Content-Type", "").split(";", 1)[0].strip().lower()
                    if response.status_code not in accepted_statuses and media_type not in content_types:
                        raise AcquisitionError("ACQUISITION_CONTENT_TYPE_UNSUPPORTED", "response content type is not approved")
                    chunks: list[bytes] = []
                    total = 0
                    for chunk in response.iter_bytes():
                        total += len(chunk)
                        if total > max_bytes:
                            raise AcquisitionError("ACQUISITION_RESPONSE_TOO_LARGE", "response exceeds the byte budget")
                        chunks.append(chunk)
                    content = b"".join(chunks)
                    return FetchedPage(
                        url=str(response.url),
                        status_code=response.status_code,
                        headers={key.lower(): value for key, value in response.headers.items()},
                        content=content,
                        sha256=sha256_bytes(content),
                        retries=retries,
                    )
            except httpx.TimeoutException as exc:
                if retries >= max_retries:
                    raise AcquisitionError("ACQUISITION_TIMEOUT", "HTTP request timed out", retryable=True) from exc
                retries += 1
                self._sleep(self._retry_delay(response, retries - 1))
            except httpx.HTTPError as exc:
                if retries >= max_retries:
                    raise AcquisitionError("ACQUISITION_NETWORK_ERROR", "HTTP request failed", retryable=True) from exc
                retries += 1
                self._sleep(self._retry_delay(response, retries - 1))

    def robots_allowed(self, url: str, *, requests_per_minute: int) -> bool:
        approved = self.policy.validate(url)
        parsed = urlsplit(approved)
        origin = _origin(approved)
        if origin not in self._robots:
            robots_url = urlunsplit((parsed.scheme, parsed.netloc, "/robots.txt", "", ""))
            response = self.fetch(
                robots_url,
                requests_per_minute=requests_per_minute,
                max_retries=1,
                max_bytes=512 * 1024,
                accepted_statuses={404},
                accepted_content_types={"text/plain"},
            )
            if response.status_code == 404:
                self._robots[origin] = None
            else:
                parser = RobotFileParser()
                parser.set_url(robots_url)
                parser.parse(response.content.decode("utf-8", errors="replace").splitlines())
                self._robots[origin] = parser
        parser = self._robots[origin]
        return True if parser is None else parser.can_fetch("DataAnalysisAgent", approved)
