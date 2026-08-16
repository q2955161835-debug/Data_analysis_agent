from __future__ import annotations

from contextlib import contextmanager
from http.client import HTTPConnection
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import socket
import threading
import time
from typing import Iterator

import httpx
import pytest

from da_worker.capabilities.acquisition.contracts import AcquisitionError
from da_worker.capabilities.acquisition.http_client import HttpFetcher, NetworkPolicy, PinnedNetworkBackend
from da_worker.capabilities.acquisition.html_extract import extract_next_url


PUBLIC_IPS = ["93.184.216.34"]


def _resolver(_: str) -> list[str]:
    return PUBLIC_IPS


class LocalServerTransport(httpx.BaseTransport):
    def __init__(self, port: int):
        self.port = port

    def handle_request(self, request: httpx.Request) -> httpx.Response:
        timeouts = request.extensions.get("timeout", {})
        read_timeout = float(timeouts.get("read", 2)) if isinstance(timeouts, dict) else 2.0
        connection = HTTPConnection("127.0.0.1", self.port, timeout=read_timeout)
        try:
            target = request.url.raw_path.decode("ascii")
            connection.request(request.method, target, headers={"Host": request.url.host})
            response = connection.getresponse()
            return httpx.Response(
                response.status,
                headers=response.getheaders(),
                content=response.read(),
                request=request,
            )
        except socket.timeout as exc:
            raise httpx.ReadTimeout("local fixture timed out", request=request) from exc
        finally:
            connection.close()


@contextmanager
def _local_server() -> Iterator[int]:
    class Handler(BaseHTTPRequestHandler):
        def do_GET(self) -> None:  # noqa: N802
            body = b"<html><body>fixture</body></html>"
            self.send_response(200)
            self.send_header("Content-Type", "text/html; charset=utf-8")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

        def log_message(self, *_args: object) -> None:
            return

    server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    try:
        yield server.server_port
    finally:
        server.shutdown()
        server.server_close()
        thread.join(timeout=2)


@contextmanager
def _scenario_server() -> Iterator[tuple[int, dict[str, int]]]:
    attempts: dict[str, int] = {}

    class Handler(BaseHTTPRequestHandler):
        def _send(self, status: int, body: bytes, content_type: str = "text/html", **headers: str) -> None:
            self.send_response(status)
            self.send_header("Content-Type", content_type)
            self.send_header("Content-Length", str(len(body)))
            for name, value in headers.items():
                self.send_header(name.replace("_", "-"), value)
            self.end_headers()
            try:
                self.wfile.write(body)
            except (BrokenPipeError, ConnectionResetError):
                pass

        def do_GET(self) -> None:  # noqa: N802
            attempts[self.path] = attempts.get(self.path, 0) + 1
            if self.path == "/page-1":
                self._send(200, b"<html><a class='next' href='/page-2'>next</a></html>")
            elif self.path == "/page-2":
                self._send(200, b"<html>done</html>")
            elif self.path == "/retry":
                if attempts[self.path] == 1:
                    self._send(429, b"retry", Retry_After="0")
                else:
                    self._send(200, b"ok")
            elif self.path == "/unavailable":
                self._send(503, b"down")
            elif self.path == "/slow":
                time.sleep(0.1)
                self._send(200, b"late")
            elif self.path == "/redirect-private":
                self._send(302, b"", Location="http://169.254.169.254/latest/meta-data")
            elif self.path == "/binary":
                self._send(200, b"x", "application/octet-stream")
            elif self.path == "/oversized":
                self._send(200, b"x" * 128)
            else:
                self._send(404, b"missing", "text/plain")

        def log_message(self, *_args: object) -> None:
            return

    server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    try:
        yield server.server_port, attempts
    finally:
        server.shutdown()
        server.server_close()
        thread.join(timeout=2)


def _policy(url: str = "https://public.example/data") -> NetworkPolicy:
    return NetworkPolicy.from_urls([url], resolver=_resolver)


def test_test_only_transport_reaches_local_fixture_without_allowing_localhost() -> None:
    with _local_server() as port:
        url = f"http://public.example:{port}/fixture"
        fetcher = HttpFetcher(
            _policy(url),
            transport=LocalServerTransport(port),
            sleep=lambda _: None,
        )

        page = fetcher.fetch(url, requests_per_minute=60, max_retries=0, max_bytes=1024)

    assert page.status_code == 200
    assert b"fixture" in page.content
    with pytest.raises(AcquisitionError, match="ACQUISITION_PRIVATE_ADDRESS"):
        NetworkPolicy.from_urls([f"http://127.0.0.1:{port}/fixture"], resolver=_resolver)


def test_local_server_covers_pagination_retry_timeout_redirect_and_response_limits() -> None:
    with _scenario_server() as (port, attempts):
        base = f"http://public.example:{port}"
        fetcher = HttpFetcher(
            _policy(f"{base}/page-1"),
            transport=LocalServerTransport(port),
            sleep=lambda _: None,
            timeout_seconds=0.02,
        )

        first = fetcher.fetch(f"{base}/page-1", requests_per_minute=60, max_retries=0, max_bytes=1024)
        next_url = extract_next_url(first.content.decode(), first.url, "a.next")
        assert next_url == f"{base}/page-2"
        assert fetcher.fetch(next_url, requests_per_minute=60, max_retries=0, max_bytes=1024).content == b"<html>done</html>"

        retried = fetcher.fetch(f"{base}/retry", requests_per_minute=60, max_retries=1, max_bytes=1024)
        assert retried.retries == 1
        assert attempts["/retry"] == 2

        with pytest.raises(AcquisitionError, match="ACQUISITION_RETRY_EXHAUSTED"):
            fetcher.fetch(f"{base}/unavailable", requests_per_minute=60, max_retries=1, max_bytes=1024)
        assert attempts["/unavailable"] == 2

        with pytest.raises(AcquisitionError, match="ACQUISITION_TIMEOUT"):
            fetcher.fetch(f"{base}/slow", requests_per_minute=60, max_retries=0, max_bytes=1024)
        with pytest.raises(AcquisitionError, match="ACQUISITION_HOST_NOT_ALLOWED"):
            fetcher.fetch(f"{base}/redirect-private", requests_per_minute=60, max_retries=0, max_bytes=1024)
        with pytest.raises(AcquisitionError, match="ACQUISITION_CONTENT_TYPE_UNSUPPORTED"):
            fetcher.fetch(f"{base}/binary", requests_per_minute=60, max_retries=0, max_bytes=1024)
        with pytest.raises(AcquisitionError, match="ACQUISITION_RESPONSE_TOO_LARGE"):
            fetcher.fetch(f"{base}/oversized", requests_per_minute=60, max_retries=0, max_bytes=64)


def test_network_policy_rejects_private_metadata_and_unapproved_hosts() -> None:
    with pytest.raises(AcquisitionError, match="ACQUISITION_PRIVATE_ADDRESS"):
        NetworkPolicy.from_urls(["http://169.254.169.254/latest/meta-data"], resolver=_resolver)
    policy = _policy()
    with pytest.raises(AcquisitionError, match="ACQUISITION_HOST_NOT_ALLOWED"):
        policy.validate("https://other.example/data")


def test_dns_is_rechecked_and_rebinding_is_blocked_before_request() -> None:
    resolutions = iter([["93.184.216.34"], ["127.0.0.1"]])
    policy = NetworkPolicy.from_urls(
        ["https://public.example/data"],
        resolver=lambda _: next(resolutions),
    )
    called = False

    def handler(request: httpx.Request) -> httpx.Response:
        nonlocal called
        called = True
        return httpx.Response(200, headers={"Content-Type": "text/html"}, content=b"ok", request=request)

    with pytest.raises(AcquisitionError, match="ACQUISITION_PRIVATE_ADDRESS"):
        HttpFetcher(policy, transport=httpx.MockTransport(handler), sleep=lambda _: None).fetch(
            "https://public.example/data", requests_per_minute=60, max_retries=0, max_bytes=100,
        )
    assert called is False


def test_connection_backend_uses_the_validated_ip_instead_of_resolving_the_hostname() -> None:
    class RecordingBackend:
        def __init__(self) -> None:
            self.hosts: list[str] = []

        def connect_tcp(self, host: str, port: int, **_kwargs: object) -> object:
            self.hosts.append(host)
            return object()

        def connect_unix_socket(self, *_args: object, **_kwargs: object) -> object:
            raise AssertionError("unix sockets are not supported")

        def sleep(self, _seconds: float) -> None:
            return

    recorder = RecordingBackend()
    policy = _policy()
    backend = PinnedNetworkBackend(policy, backend=recorder)

    backend.connect_tcp("public.example", 443)

    assert recorder.hosts == ["93.184.216.34"]


def test_connection_backend_blocks_rebinding_at_the_socket_boundary() -> None:
    resolutions = iter([PUBLIC_IPS, ["127.0.0.1"]])
    policy = NetworkPolicy.from_urls(
        ["https://public.example/data"],
        resolver=lambda _: next(resolutions),
    )

    with pytest.raises(AcquisitionError, match="ACQUISITION_PRIVATE_ADDRESS"):
        PinnedNetworkBackend(policy).connect_tcp("public.example", 443)


def test_fetch_retries_429_using_bounded_retry_after() -> None:
    attempts = 0
    sleeps: list[float] = []

    def handler(request: httpx.Request) -> httpx.Response:
        nonlocal attempts
        attempts += 1
        if attempts == 1:
            return httpx.Response(429, headers={"Retry-After": "2"}, request=request)
        return httpx.Response(200, headers={"Content-Type": "text/html"}, content=b"ok", request=request)

    fetcher = HttpFetcher(_policy(), transport=httpx.MockTransport(handler), sleep=sleeps.append)

    page = fetcher.fetch("https://public.example/data", requests_per_minute=60, max_retries=2, max_bytes=100)

    assert page.content == b"ok"
    assert page.retries == 1
    assert 2.0 in sleeps


def test_fetch_stops_after_retry_budget_and_normalizes_timeout() -> None:
    attempts = 0

    def unavailable(request: httpx.Request) -> httpx.Response:
        nonlocal attempts
        attempts += 1
        return httpx.Response(503, request=request)

    fetcher = HttpFetcher(_policy(), transport=httpx.MockTransport(unavailable), sleep=lambda _: None)
    with pytest.raises(AcquisitionError, match="ACQUISITION_RETRY_EXHAUSTED"):
        fetcher.fetch("https://public.example/data", requests_per_minute=60, max_retries=2, max_bytes=100)
    assert attempts == 3

    def timeout(request: httpx.Request) -> httpx.Response:
        raise httpx.ReadTimeout("timed out", request=request)

    timed = HttpFetcher(_policy(), transport=httpx.MockTransport(timeout), sleep=lambda _: None)
    with pytest.raises(AcquisitionError, match="ACQUISITION_TIMEOUT"):
        timed.fetch("https://public.example/data", requests_per_minute=60, max_retries=0, max_bytes=100)


def test_fetch_rejects_redirect_content_type_and_size_violations() -> None:
    def redirect(request: httpx.Request) -> httpx.Response:
        return httpx.Response(302, headers={"Location": "http://169.254.169.254/secret"}, request=request)

    with pytest.raises(AcquisitionError, match="ACQUISITION_HOST_NOT_ALLOWED"):
        HttpFetcher(_policy(), transport=httpx.MockTransport(redirect), sleep=lambda _: None).fetch(
            "https://public.example/data", requests_per_minute=60, max_retries=0, max_bytes=100,
        )

    def binary(request: httpx.Request) -> httpx.Response:
        return httpx.Response(200, headers={"Content-Type": "application/octet-stream"}, content=b"x", request=request)

    with pytest.raises(AcquisitionError, match="ACQUISITION_CONTENT_TYPE_UNSUPPORTED"):
        HttpFetcher(_policy(), transport=httpx.MockTransport(binary), sleep=lambda _: None).fetch(
            "https://public.example/data", requests_per_minute=60, max_retries=0, max_bytes=100,
        )

    def oversized(request: httpx.Request) -> httpx.Response:
        return httpx.Response(200, headers={"Content-Type": "text/html", "Content-Length": "101"}, content=b"x" * 101, request=request)

    with pytest.raises(AcquisitionError, match="ACQUISITION_RESPONSE_TOO_LARGE"):
        HttpFetcher(_policy(), transport=httpx.MockTransport(oversized), sleep=lambda _: None).fetch(
            "https://public.example/data", requests_per_minute=60, max_retries=0, max_bytes=100,
        )


def test_robots_disallow_is_respected() -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.path == "/robots.txt":
            return httpx.Response(
                200,
                headers={"Content-Type": "text/plain"},
                content=b"User-agent: *\nDisallow: /private\n",
                request=request,
            )
        return httpx.Response(200, headers={"Content-Type": "text/html"}, content=b"ok", request=request)

    fetcher = HttpFetcher(_policy("https://public.example/private/data"), transport=httpx.MockTransport(handler), sleep=lambda _: None)

    assert fetcher.robots_allowed("https://public.example/private/data", requests_per_minute=60) is False
    assert fetcher.robots_allowed("https://public.example/public", requests_per_minute=60) is True
