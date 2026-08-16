from __future__ import annotations

from datetime import datetime, timezone
import hashlib
import json
import os
from pathlib import Path
import shutil
from typing import Protocol
from urllib.parse import urlsplit
from uuid import uuid4

from pydantic import ValidationError

from ...contracts import ArtifactRecord, WorkerIssue, WorkerRequest, WorkerResponse
from ...errors import WorkerFailure
from ...provenance import append_provenance, build_provenance
from ...security.paths import resolve_in_task
from .browser_extract import BrowserNavigator, load_browser_html
from .checkpoint import (
    CrawlCheckpoint,
    PageCheckpoint,
    checkpoint_signature,
    load_checkpoint,
    run_storage_id,
    save_checkpoint,
)
from .contracts import AcquisitionError, CrawlParams
from .html_extract import deduplicate_records, detect_block_page, extract_next_url, extract_records
from .http_client import FetchedPage, HttpFetcher, NetworkPolicy


class Fetcher(Protocol):
    def robots_allowed(self, url: str, *, requests_per_minute: int) -> bool: ...
    def fetch(self, url: str, **kwargs: object) -> FetchedPage: ...


def _origin(url: str) -> tuple[str, str, int]:
    parsed = urlsplit(url)
    return parsed.scheme.lower(), (parsed.hostname or "").lower(), parsed.port or (443 if parsed.scheme == "https" else 80)


def _assert_approved_origin(url: str, approved: set[tuple[str, str, int]]) -> None:
    if _origin(url) not in approved:
        raise AcquisitionError("ACQUISITION_HOST_NOT_ALLOWED", "pagination left the approved URL origins")


def _sha256(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as stream:
        for chunk in iter(lambda: stream.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def _artifact(task_root: Path, path: Path, media_type: str, created_at: str) -> ArtifactRecord:
    return ArtifactRecord(
        path=path.relative_to(task_root).as_posix(),
        sha256=_sha256(path),
        mediaType=media_type,
        bytes=path.stat().st_size,
        createdAt=created_at,
    )


def _write_snapshot(
    task_root: Path,
    run_id: str,
    index: int,
    page: FetchedPage,
    *,
    retrieved_at: datetime,
) -> Path:
    relative = f"work/acquisition/snapshots/{run_storage_id(run_id)}/{index:03d}-{page.sha256}.html"
    path = resolve_in_task(task_root, relative)
    if path.exists():
        if _sha256(path) != page.sha256:
            raise AcquisitionError("ACQUISITION_SNAPSHOT_CONFLICT", "snapshot path already contains different content")
        return path
    path.parent.mkdir(parents=True, exist_ok=True)
    temporary = path.with_name(f".{path.stem}.{uuid4().hex}.tmp.html")
    try:
        temporary.write_bytes(page.content)
        os.link(temporary, path)
        temporary.unlink()
    except FileExistsError:
        temporary.unlink(missing_ok=True)
        if not path.exists() or _sha256(path) != page.sha256:
            raise AcquisitionError("ACQUISITION_SNAPSHOT_CONFLICT", "snapshot was concurrently changed")
    except Exception:
        temporary.unlink(missing_ok=True)
        raise
    append_provenance(
        task_root,
        build_provenance(
            path,
            task_root=task_root,
            source_uri=page.url,
            transformations=["snapshot:html"],
            retrieved_at=retrieved_at,
        ),
    )
    return path


def _publish_outputs(
    task_root: Path,
    output_relative: str,
    records: list[dict[str, str | None]],
    sources: dict[str, object],
    snapshot_sources: list[Path],
) -> tuple[Path, Path, list[Path]]:
    output = resolve_in_task(task_root, output_relative)
    if output.exists():
        raise AcquisitionError("WORKER_OUTPUT_EXISTS", "acquisition run output already exists")
    output.parent.mkdir(parents=True, exist_ok=True)
    staging = output.with_name(f".{output.name}.{uuid4().hex}.staging")
    staging.mkdir()
    try:
        (staging / "records.json").write_text(
            json.dumps(records, ensure_ascii=False, allow_nan=False, indent=2) + "\n",
            encoding="utf-8",
        )
        (staging / "sources.json").write_text(
            json.dumps(sources, ensure_ascii=False, allow_nan=False, indent=2) + "\n",
            encoding="utf-8",
        )
        if snapshot_sources:
            snapshot_directory = staging / "snapshots"
            snapshot_directory.mkdir()
            for source in snapshot_sources:
                os.link(source, snapshot_directory / source.name)
        os.rename(staging, output)
    except Exception:
        if staging.exists():
            shutil.rmtree(staging)
        raise
    published_snapshots = [output / "snapshots" / source.name for source in snapshot_sources]
    return output / "records.json", output / "sources.json", published_snapshots


def crawl(
    request: WorkerRequest,
    params: CrawlParams,
    *,
    fetcher: Fetcher | None = None,
    browser_navigator: BrowserNavigator | None = None,
) -> WorkerResponse:
    task_root = Path(request.task_root).resolve(strict=True)
    normalized_output = request.output_dir.replace("\\", "/")
    if not normalized_output.startswith("work/stages/"):
        raise AcquisitionError("ACQUISITION_OUTPUT_DIR_INVALID", "acquisition outputDir must stay under work/stages")
    urls = [str(value) for value in params.urls]
    approved_origins = {_origin(url) for url in urls}
    policy: NetworkPolicy | None = None
    if fetcher is None:
        policy = NetworkPolicy.from_urls(urls)
        fetcher = HttpFetcher(policy, timeout_seconds=min(params.request_timeout_seconds, request.limits.timeout_seconds))

    def validate_url(value: str) -> str:
        _assert_approved_origin(value, approved_origins)
        return policy.validate(value) if policy is not None else value

    signature = checkpoint_signature(params)
    checkpoint = load_checkpoint(task_root, request.run_id, signature)
    if checkpoint is None:
        checkpoint = CrawlCheckpoint(signature=signature, pending_urls=urls, pages=[], records=[])
    completed = {page.url for page in checkpoint.pages}

    while checkpoint.pending_urls and len(checkpoint.pages) < params.max_pages:
        url = checkpoint.pending_urls[0]
        if url in completed:
            checkpoint.pending_urls.pop(0)
            continue
        validate_url(url)
        if not fetcher.robots_allowed(url, requests_per_minute=params.requests_per_minute):
            raise AcquisitionError("ACQUISITION_ROBOTS_DENIED", "robots.txt denies collection for this URL")
        if params.mode == "static":
            page = fetcher.fetch(
                url,
                requests_per_minute=params.requests_per_minute,
                max_retries=params.max_retries,
                max_bytes=params.max_response_bytes,
            )
            html = page.content.decode("utf-8", errors="replace")
        else:
            browser_page = load_browser_html(
                url,
                timeout_seconds=min(params.request_timeout_seconds, request.limits.timeout_seconds),
                url_validator=validate_url,
                max_bytes=params.max_response_bytes,
                navigator=browser_navigator,
                host_pins=policy.host_pins(urls) if policy is not None else None,
            )
            html = browser_page.html
            content = html.encode("utf-8")
            page = FetchedPage(
                url=browser_page.url,
                status_code=200,
                headers={"content-type": "text/html; charset=utf-8"},
                content=content,
                sha256=hashlib.sha256(content).hexdigest(),
                retries=0,
            )
        detect_block_page(html)
        page_records = extract_records(html, params.selectors)
        next_url = extract_next_url(html, page.url, params.next_selector)
        retrieved_at = datetime.now(timezone.utc)
        snapshot_path: str | None = None
        if params.snapshot_html:
            snapshot = _write_snapshot(
                task_root,
                request.run_id,
                len(checkpoint.pages) + 1,
                page,
                retrieved_at=retrieved_at,
            )
            snapshot_path = snapshot.relative_to(task_root).as_posix()
        checkpoint.pending_urls.pop(0)
        checkpoint.records = deduplicate_records(
            [*checkpoint.records, *page_records],
            keys=params.dedupe_fields or None,
        )
        checkpoint.pages.append(
            PageCheckpoint(
                url=url,
                sha256=page.sha256,
                snapshot_path=snapshot_path,
                record_count=len(page_records),
                status_code=page.status_code,
                retries=page.retries,
                retrieved_at=retrieved_at,
            )
        )
        completed.add(url)
        if next_url is not None and next_url not in completed and next_url not in checkpoint.pending_urls:
            validate_url(next_url)
            checkpoint.pending_urls.append(next_url)
        save_checkpoint(task_root, request.run_id, checkpoint)

    snapshot_sources = [
        resolve_in_task(task_root, page.snapshot_path, must_exist=True)
        for page in checkpoint.pages
        if page.snapshot_path is not None
    ]
    published_snapshot_paths = iter(
        f"{normalized_output.rstrip('/')}/snapshots/{source.name}" for source in snapshot_sources
    )
    source_pages: list[dict[str, object]] = []
    for page in checkpoint.pages:
        payload = page.model_dump(mode="json")
        if page.snapshot_path is not None:
            payload["snapshot_path"] = next(published_snapshot_paths)
        source_pages.append(payload)
    sources: dict[str, object] = {
        "planned": len(urls),
        "attempted": len(checkpoint.pages),
        "succeeded": len(checkpoint.pages),
        "failed": 0,
        "complete": not checkpoint.pending_urls,
        "pendingUrls": checkpoint.pending_urls,
        "pages": source_pages,
    }
    records_path, sources_path, published_snapshots = _publish_outputs(
        task_root,
        request.output_dir,
        checkpoint.records,
        sources,
        snapshot_sources,
    )
    for path, transformations in [
        (records_path, ["extract:declared-css", "deduplicate:declared-fields"]),
        (sources_path, ["summarize:acquisition-sources"]),
    ]:
        append_provenance(
            task_root,
            build_provenance(path, task_root=task_root, source_uri=None, transformations=transformations),
        )
    snapshot_pages = [page for page in checkpoint.pages if page.snapshot_path is not None]
    for path, page in zip(published_snapshots, snapshot_pages, strict=True):
        append_provenance(
            task_root,
            build_provenance(
                path,
                task_root=task_root,
                source_uri=page.url,
                transformations=["publish:snapshot-link"],
                retrieved_at=page.retrieved_at,
            ),
        )
    created_at = datetime.now(timezone.utc).isoformat().replace("+00:00", "Z")
    artifacts = [
        _artifact(task_root, records_path, "application/vnd.da.acquisition-records+json", created_at),
        _artifact(task_root, sources_path, "application/vnd.da.acquisition-sources+json", created_at),
    ]
    artifacts.extend(_artifact(task_root, path, "text/html", created_at) for path in published_snapshots)
    warnings = []
    if checkpoint.pending_urls:
        warnings.append(
            WorkerIssue(
                code="ACQUISITION_PARTIAL",
                message="acquisition stopped at the configured page budget with URLs still pending",
                retryable=False,
                details={"pendingUrls": len(checkpoint.pending_urls)},
            )
        )
    return WorkerResponse(
        schemaVersion="1.0",
        status="ok",
        artifacts=artifacts,
        warnings=warnings,
        metrics={"elapsedMs": 0, "rowsWritten": len(checkpoint.records)},
    )


def _parameters(request: WorkerRequest) -> CrawlParams:
    try:
        return CrawlParams.model_validate(request.parameters)
    except ValidationError as exc:
        raise WorkerFailure(
            "ACQUISITION_PARAMETERS_INVALID",
            "acquisition parameters are invalid",
            details={"errors": exc.errors(include_url=False, include_input=False)},
        ) from exc


def run_crawl(request: WorkerRequest) -> WorkerResponse:
    try:
        return crawl(request, _parameters(request))
    except AcquisitionError as exc:
        raise WorkerFailure(exc.code, exc.message, retryable=exc.retryable) from exc


def run_http_table(request: WorkerRequest) -> WorkerResponse:
    params = _parameters(request)
    if params.mode != "static":
        raise WorkerFailure("ACQUISITION_MODE_INVALID", "http_table only supports static mode")
    try:
        return crawl(request, params)
    except AcquisitionError as exc:
        raise WorkerFailure(exc.code, exc.message, retryable=exc.retryable) from exc
