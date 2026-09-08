from __future__ import annotations

import hashlib
import json
from pathlib import Path

import pytest

from da_worker.capabilities.acquisition.browser_extract import BrowserNavigator, BrowserPage
from da_worker.capabilities.acquisition.contracts import AcquisitionError, CrawlParams
from da_worker.capabilities.acquisition.http_client import FetchedPage
from da_worker.capabilities.acquisition.service import crawl
from da_worker.contracts import WorkerRequest
from da_worker.operations import create_default_registry


FIXTURES = Path(__file__).resolve().parents[4] / "tests" / "fixtures" / "web"


class FakeFetcher:
    def __init__(self, pages: dict[str, bytes], *, fail_once: str | None = None, robots: bool = True):
        self.pages = pages
        self.fail_once = fail_once
        self.robots = robots
        self.calls: list[str] = []

    def robots_allowed(self, url: str, *, requests_per_minute: int) -> bool:
        return self.robots

    def fetch(self, url: str, **_kwargs: object) -> FetchedPage:
        self.calls.append(url)
        if self.fail_once == url:
            self.fail_once = None
            raise AcquisitionError("ACQUISITION_TIMEOUT", "fixture timeout", retryable=True)
        content = self.pages[url]
        return FetchedPage(
            url=url,
            status_code=200,
            headers={"content-type": "text/html"},
            content=content,
            sha256=hashlib.sha256(content).hexdigest(),
            retries=0,
        )


def _request(
    tmp_path: Path,
    run_id: str = "run-001",
    *,
    output_dir: str | None = None,
) -> WorkerRequest:
    return WorkerRequest.model_validate(
        {
            "schemaVersion": "1.0",
            "taskRoot": str(tmp_path),
            "stageId": "S001-acquisition-crawl",
            "runId": run_id,
            "capability": "acquisition",
            "operation": "acquisition.crawl",
            "inputs": [],
            "parameters": {},
            "outputDir": output_dir or f"work/stages/S001-acquisition-crawl/runs/{run_id}",
            "limits": {"timeoutSeconds": 30, "maxOutputBytes": 2_000_000},
        }
    )


def _params(mode: str = "static") -> CrawlParams:
    return CrawlParams.model_validate(
        {
            "urls": ["https://public.example/page-1"],
            "mode": mode,
            "selectors": {"__row__": ".record", "id": ".id", "name": ".name"},
            "next_selector": "a.next",
            "dedupe_fields": ["id"],
            "max_pages": 3,
            "requests_per_minute": 30,
            "snapshot_html": True,
        }
    )


def _pages() -> dict[str, bytes]:
    return {
        "https://public.example/page-1": (FIXTURES / "paginated-page-1.html").read_bytes(),
        "https://public.example/page-2": (FIXTURES / "paginated-page-2.html").read_bytes(),
    }


def test_crawl_paginates_deduplicates_snapshots_and_records_sources(tmp_path: Path) -> None:
    fetcher = FakeFetcher(_pages())

    response = crawl(_request(tmp_path), _params(), fetcher=fetcher)

    assert response.status == "ok"
    output = tmp_path / "work" / "stages" / "S001-acquisition-crawl" / "runs" / "run-001"
    records = json.loads((output / "records.json").read_text(encoding="utf-8"))
    sources = json.loads((output / "sources.json").read_text(encoding="utf-8"))
    assert records == [{"id": "001", "name": "甲公司"}, {"id": "002", "name": "乙公司"}]
    assert sources["planned"] == 1
    assert sources["attempted"] == 2
    assert sources["succeeded"] == 2
    assert all(page["status_code"] == 200 and page["retries"] == 0 for page in sources["pages"])
    assert all(page["retrieved_at"].endswith("Z") for page in sources["pages"])
    snapshots = sorted((tmp_path / "work" / "acquisition" / "snapshots" / "run-001").glob("*.html"))
    assert len(snapshots) == 2
    assert all(path.stem.split("-")[-1] in {hashlib.sha256(content).hexdigest() for content in _pages().values()} for path in snapshots)
    assert {artifact.media_type for artifact in response.artifacts} >= {
        "application/vnd.da.acquisition-records+json",
        "application/vnd.da.acquisition-sources+json",
        "text/html",
    }
    output_prefix = "work/stages/S001-acquisition-crawl/runs/run-001/"
    assert all(artifact.path.startswith(output_prefix) for artifact in response.artifacts)
    published_snapshots = sorted((output / "snapshots").glob("*.html"))
    assert len(published_snapshots) == 2
    assert all(page["snapshot_path"].startswith(output_prefix) for page in sources["pages"])
    provenance = [
        json.loads(line)
        for line in (tmp_path / "work" / "provenance" / "artifacts.jsonl").read_text(encoding="utf-8").splitlines()
    ]
    snapshot_records = [record for record in provenance if record["source_uri"] is not None]
    assert len(snapshot_records) == 4
    assert all(record["retrieved_at"] is not None for record in snapshot_records)
    assert sum(record["transformations"] == ["publish:snapshot-link"] for record in snapshot_records) == 2


def test_crawl_resumes_from_checkpoint_without_refetching_completed_page(tmp_path: Path) -> None:
    pages = _pages()
    first = FakeFetcher(pages, fail_once="https://public.example/page-2")
    with pytest.raises(AcquisitionError, match="ACQUISITION_TIMEOUT"):
        crawl(_request(tmp_path), _params(), fetcher=first)
    assert first.calls == ["https://public.example/page-1", "https://public.example/page-2"]

    resumed = FakeFetcher(pages)
    response = crawl(_request(tmp_path), _params(), fetcher=resumed)

    assert response.status == "ok"
    assert resumed.calls == ["https://public.example/page-2"]


def test_crawl_stops_on_robots_captcha_and_login(tmp_path: Path) -> None:
    denied = FakeFetcher(_pages(), robots=False)
    with pytest.raises(AcquisitionError, match="ACQUISITION_ROBOTS_DENIED"):
        crawl(_request(tmp_path, "run-robots"), _params(), fetcher=denied)

    for run_id, html, code in [
        ("run-captcha", b"<html><title>captcha</title></html>", "ACQUISITION_CAPTCHA_BLOCKED"),
        ("run-login", b"<html><input type='password'></html>", "ACQUISITION_LOGIN_REQUIRED"),
    ]:
        fetcher = FakeFetcher({"https://public.example/page-1": html})
        with pytest.raises(AcquisitionError, match=code):
            crawl(_request(tmp_path, run_id), _params(), fetcher=fetcher)


class FakeBrowser(BrowserNavigator):
    def __init__(self, pages: dict[str, bytes], *, final_url: str | None = None):
        self.pages = pages
        self.final_url = final_url
        self.calls: list[str] = []

    def navigate(self, url: str, timeout_ms: int) -> BrowserPage:
        self.calls.append(url)
        return BrowserPage(url=self.final_url or url, html=self.pages[url].decode("utf-8"))


def test_browser_mode_uses_injected_navigator_without_static_fallback(tmp_path: Path) -> None:
    browser = FakeBrowser(_pages())
    fetcher = FakeFetcher({})

    response = crawl(_request(tmp_path, "run-browser"), _params("browser"), fetcher=fetcher, browser_navigator=browser)

    assert response.status == "ok"
    assert fetcher.calls == []
    assert browser.calls == ["https://public.example/page-1", "https://public.example/page-2"]


def test_browser_mode_rejects_unapproved_final_url_and_oversized_html(tmp_path: Path) -> None:
    redirecting = FakeBrowser(_pages(), final_url="https://other.example/private")
    with pytest.raises(AcquisitionError, match="ACQUISITION_HOST_NOT_ALLOWED"):
        crawl(
            _request(tmp_path, "run-browser-redirect"),
            _params("browser"),
            fetcher=FakeFetcher({}),
            browser_navigator=redirecting,
        )

    oversized = FakeBrowser({"https://public.example/page-1": b"<html>" + b"x" * 100 + b"</html>"})
    bounded = _params("browser").model_copy(update={"max_response_bytes": 32, "max_pages": 1})
    with pytest.raises(AcquisitionError, match="ACQUISITION_RESPONSE_TOO_LARGE"):
        crawl(
            _request(tmp_path, "run-browser-large"),
            bounded,
            fetcher=FakeFetcher({}),
            browser_navigator=oversized,
        )


def test_crawl_rejects_non_stage_output_before_network(tmp_path: Path) -> None:
    fetcher = FakeFetcher(_pages())

    with pytest.raises(AcquisitionError, match="ACQUISITION_OUTPUT_DIR_INVALID"):
        crawl(
            _request(tmp_path, "run-bad-output", output_dir="input/overwritten"),
            _params(),
            fetcher=fetcher,
        )

    assert fetcher.calls == []


def test_page_budget_returns_explicit_partial_warning(tmp_path: Path) -> None:
    params = _params().model_copy(update={"max_pages": 1})

    response = crawl(_request(tmp_path, "run-partial"), params, fetcher=FakeFetcher(_pages()))

    assert response.status == "ok"
    assert [warning.code for warning in response.warnings] == ["ACQUISITION_PARTIAL"]
    sources_path = tmp_path / "work" / "stages" / "S001-acquisition-crawl" / "runs" / "run-partial" / "sources.json"
    assert json.loads(sources_path.read_text(encoding="utf-8"))["complete"] is False


def test_default_catalog_registers_acquisition_statistics_and_econometrics() -> None:
    keys = [f"{item['capability']}/{item['operation']}" for item in create_default_registry().catalog()]

    assert keys == [
        "acquisition/acquisition.crawl",
        "acquisition/acquisition.http_table",
        "delivery/delivery.package",
        "econometrics/econometrics.did",
        "econometrics/econometrics.iv",
        "econometrics/econometrics.panel",
        "econometrics/econometrics.timeseries",
        "enterprise/enterprise.cohort",
        "enterprise/enterprise.kpi",
        "enterprise/enterprise.variance",
        "quality/quality.clean",
        "quality/quality.profile",
        "statistics/statistics.contingency",
        "statistics/statistics.correlation",
        "statistics/statistics.descriptive",
        "statistics/statistics.factor_diagnostics",
        "statistics/statistics.frequency",
        "statistics/statistics.group_compare",
        "statistics/statistics.logistic",
        "statistics/statistics.regression",
        "statistics/statistics.survey.analyze",
        "statistics/survey.analyze",
        "validation/validation.verify",
    ]
