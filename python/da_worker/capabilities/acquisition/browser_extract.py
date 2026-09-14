from __future__ import annotations

from collections.abc import Callable
from dataclasses import dataclass
from typing import Any, Protocol

from .contracts import AcquisitionError


@dataclass(frozen=True, slots=True)
class BrowserPage:
    url: str
    html: str


class BrowserNavigator(Protocol):
    def navigate(self, url: str, timeout_ms: int) -> BrowserPage: ...


def _default_loader() -> object:
    from playwright.sync_api import sync_playwright

    return sync_playwright


@dataclass(slots=True)
class ResponseBudget:
    max_bytes: int
    consumed_bytes: int = 0


def read_bounded_response_body(response: Any, budget: ResponseBudget) -> bytes:
    declared = response.headers.get("content-length")
    remaining = budget.max_bytes - budget.consumed_bytes
    if declared is not None:
        try:
            declared_bytes = int(declared)
        except ValueError as exc:
            raise AcquisitionError("ACQUISITION_CONTENT_LENGTH_INVALID", "browser Content-Length is invalid") from exc
        if declared_bytes < 0 or declared_bytes > remaining:
            raise AcquisitionError("ACQUISITION_RESPONSE_TOO_LARGE", "browser response exceeds the byte budget")
    body = bytes(response.body())
    if len(body) > remaining:
        raise AcquisitionError("ACQUISITION_RESPONSE_TOO_LARGE", "browser response exceeds the byte budget")
    budget.consumed_bytes += len(body)
    return body


def load_browser_html(
    url: str,
    *,
    timeout_seconds: int,
    url_validator: Callable[[str], str],
    max_bytes: int,
    navigator: BrowserNavigator | None = None,
    playwright_loader: Callable[[], object] | None = None,
    host_pins: dict[str, str] | None = None,
) -> BrowserPage:
    if navigator is not None:
        result = navigator.navigate(url, timeout_seconds * 1000)
        url_validator(result.url)
        if len(result.html.encode("utf-8")) > max_bytes:
            raise AcquisitionError("ACQUISITION_RESPONSE_TOO_LARGE", "browser HTML exceeds the byte budget")
        return result
    try:
        loader = playwright_loader or _default_loader
        factory = loader()
    except (ImportError, ModuleNotFoundError) as exc:
        raise AcquisitionError(
            "ACQUISITION_BROWSER_DEPENDENCY_MISSING",
            "browser mode requires the project Playwright optional dependency",
        ) from exc
    if not host_pins:
        raise AcquisitionError(
            "ACQUISITION_BROWSER_PINNING_REQUIRED",
            "browser mode requires approved host-to-address pins",
        )
    try:
        with factory() as playwright:  # type: ignore[operator]
            resolver_rules = ", ".join(f"MAP {host} {address}" for host, address in sorted(host_pins.items()))
            browser = playwright.chromium.launch(
                headless=True,
                args=[f"--host-resolver-rules={resolver_rules}"],
            )
            try:
                context = browser.new_context()
                blocked: list[AcquisitionError] = []
                response_budget = ResponseBudget(max_bytes=max_bytes)

                def route_request(route: object) -> None:
                    request_url = str(route.request.url)  # type: ignore[attr-defined]
                    if request_url.startswith(("data:", "blob:", "about:")):
                        route.continue_()  # type: ignore[attr-defined]
                        return
                    try:
                        url_validator(request_url)
                        response = route.fetch(  # type: ignore[attr-defined]
                            timeout=timeout_seconds * 1000,
                            max_redirects=0,
                        )
                        url_validator(str(response.url))
                        body = read_bounded_response_body(response, response_budget)
                    except AcquisitionError as exc:
                        blocked.append(exc)
                        route.abort()  # type: ignore[attr-defined]
                        return
                    route.fulfill(response=response, body=body)  # type: ignore[attr-defined]

                context.route("**/*", route_request)
                page = context.new_page()
                try:
                    page.goto(url, wait_until="domcontentloaded", timeout=timeout_seconds * 1000)
                except Exception:
                    if blocked:
                        raise blocked[0]
                    raise
                if blocked:
                    raise blocked[0]
                final_url = str(page.url)
                url_validator(final_url)
                html = str(page.content())
                if len(html.encode("utf-8")) > max_bytes:
                    raise AcquisitionError("ACQUISITION_RESPONSE_TOO_LARGE", "browser HTML exceeds the byte budget")
                return BrowserPage(url=final_url, html=html)
            finally:
                browser.close()
    except AcquisitionError:
        raise
    except Exception as exc:
        message = str(exc).lower()
        if "executable doesn't exist" in message or "browser" in message and "install" in message:
            raise AcquisitionError(
                "ACQUISITION_BROWSER_DEPENDENCY_MISSING",
                "Playwright browser runtime is not installed in the project environment",
            ) from exc
        raise AcquisitionError("ACQUISITION_BROWSER_FAILED", "browser navigation failed", retryable=True) from exc
