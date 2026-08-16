from __future__ import annotations

import pytest
from pydantic import ValidationError

from da_worker.capabilities.acquisition.browser_extract import (
    BrowserPage,
    ResponseBudget,
    load_browser_html,
    read_bounded_response_body,
)
from da_worker.capabilities.acquisition.contracts import AcquisitionError, CrawlParams


class FakeNavigator:
    def __init__(self) -> None:
        self.calls: list[tuple[str, int]] = []

    def navigate(self, url: str, timeout_ms: int) -> BrowserPage:
        self.calls.append((url, timeout_ms))
        return BrowserPage(url=url, html="<html><body><div class='record'>ok</div></body></html>")


def test_browser_navigation_only_receives_url_and_timeout() -> None:
    navigator = FakeNavigator()

    page = load_browser_html(
        "https://public.example/page",
        timeout_seconds=3,
        navigator=navigator,
        url_validator=lambda value: value,
        max_bytes=1024,
    )

    assert "record" in page.html
    assert page.url == "https://public.example/page"
    assert navigator.calls == [("https://public.example/page", 3000)]


def test_missing_browser_dependency_is_explicit() -> None:
    def missing_loader() -> object:
        raise ModuleNotFoundError("playwright")

    with pytest.raises(AcquisitionError, match="ACQUISITION_BROWSER_DEPENDENCY_MISSING"):
        load_browser_html(
            "https://public.example/page",
            timeout_seconds=3,
            playwright_loader=missing_loader,
            url_validator=lambda value: value,
            max_bytes=1024,
        )


def test_browser_parameters_forbid_arbitrary_javascript() -> None:
    with pytest.raises(ValidationError):
        CrawlParams.model_validate(
            {
                "urls": ["https://public.example/page"],
                "mode": "browser",
                "selectors": {"__row__": ".record", "name": ".name"},
                "max_pages": 1,
                "requests_per_minute": 10,
                "javascript": "document.cookie",
            }
        )


class FakeResponse:
    def __init__(self, body: bytes, content_length: str | None = None) -> None:
        self._body = body
        self.headers = {} if content_length is None else {"content-length": content_length}
        self.body_called = False

    def body(self) -> bytes:
        self.body_called = True
        return self._body


def test_browser_subresources_enforce_declared_and_streamless_body_budgets() -> None:
    declared = FakeResponse(b"small", content_length="2048")
    with pytest.raises(AcquisitionError, match="ACQUISITION_RESPONSE_TOO_LARGE"):
        read_bounded_response_body(declared, ResponseBudget(max_bytes=1024))
    assert declared.body_called is False

    chunked = FakeResponse(b"x" * 2048)
    with pytest.raises(AcquisitionError, match="ACQUISITION_RESPONSE_TOO_LARGE"):
        read_bounded_response_body(chunked, ResponseBudget(max_bytes=1024))
    assert chunked.body_called is True
