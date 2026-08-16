from __future__ import annotations

from datetime import datetime, timezone
import hashlib
import json
import os
from pathlib import Path
import shutil
from typing import Callable
from uuid import uuid4

import pandas as pd
from pydantic import BaseModel, ValidationError

from ...contracts import ArtifactRecord, WorkerIssue, WorkerRequest, WorkerResponse
from ...errors import WorkerFailure
from ...io.artifacts import ArtifactIOError, read_tabular_artifact
from ...provenance import append_provenance_batch, build_provenance
from ...security.paths import resolve_in_task
from .clean import apply_cleaning, frame_sha256
from .contracts import QualityCleanParameters, QualityProfileParameters
from .profile import profile_quality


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


def _parameters(model: type[BaseModel], request: WorkerRequest, code: str) -> BaseModel:
    try:
        return model.model_validate(request.parameters)
    except ValidationError as exc:
        raise WorkerFailure(
            code,
            "Quality operation parameters are invalid",
            details={"errors": exc.errors(include_url=False, include_input=False)},
        ) from exc


def _input_frame(request: WorkerRequest, *, sheet: str | int | None):
    if len(request.inputs) != 1:
        raise WorkerFailure("QUALITY_INPUT_REQUIRED", "Quality operations require exactly one tabular input")
    task_root = Path(request.task_root).resolve(strict=True)
    try:
        return read_tabular_artifact(task_root, request.inputs[0].path, sheet=sheet)
    except ArtifactIOError as exc:
        raise WorkerFailure(exc.code, "Quality input could not be loaded") from exc


def _output_directory(request: WorkerRequest) -> tuple[Path, Path]:
    task_root = Path(request.task_root).resolve(strict=True)
    normalized = request.output_dir.replace("\\", "/")
    if not normalized.startswith("work/stages/"):
        raise WorkerFailure("QUALITY_OUTPUT_DIR_INVALID", "Quality outputs must stay under work/stages")
    return task_root, resolve_in_task(task_root, normalized)


def _publish_directory(
    request: WorkerRequest,
    write: Callable[[Path], None],
    provenance: dict[str, list[str]],
) -> dict[str, Path]:
    task_root, output = _output_directory(request)
    if output.exists():
        raise WorkerFailure("WORKER_OUTPUT_EXISTS", "The requested run output already exists")
    output.parent.mkdir(parents=True, exist_ok=True)
    staging = output.with_name(f".{output.name}.{uuid4().hex}.staging")
    staging.mkdir()
    published_identity: tuple[int, int] | None = None
    try:
        write(staging)
        actual = sum(path.stat().st_size for path in staging.iterdir() if path.is_file())
        if actual > request.limits.max_output_bytes:
            raise WorkerFailure(
                "WORKER_OUTPUT_LIMIT_EXCEEDED",
                "The worker operation exceeded its output size limit",
                details={"maxOutputBytes": request.limits.max_output_bytes, "actualOutputBytes": actual},
            )
        os.rename(staging, output)
        output_metadata = output.stat()
        published_identity = output_metadata.st_dev, output_metadata.st_ino
        paths = {name: output / name for name in provenance}
        append_provenance_batch(
            task_root,
            [
                build_provenance(
                    paths[name],
                    task_root=task_root,
                    source_uri=None,
                    transformations=transformations,
                )
                for name, transformations in provenance.items()
            ],
        )
        return paths
    except Exception:
        if staging.exists():
            shutil.rmtree(staging)
        if published_identity is not None:
            try:
                metadata = output.stat()
                if (metadata.st_dev, metadata.st_ino) == published_identity:
                    shutil.rmtree(output)
            except FileNotFoundError:
                pass
        raise


def reconcile_cleaning_artifacts(
    cleaned_path: Path,
    log_path: Path,
    expected_logs: list[dict[str, object]],
) -> None:
    try:
        persisted = pd.read_csv(cleaned_path, dtype="string", keep_default_na=False)
        persisted_logs = [
            json.loads(line)
            for line in log_path.read_text(encoding="utf-8").splitlines()
        ]
    except (OSError, UnicodeDecodeError, json.JSONDecodeError, pd.errors.ParserError) as exc:
        raise WorkerFailure(
            "QUALITY_ROW_RECONCILIATION_FAILED",
            "Persisted cleaning artifacts could not be read back",
        ) from exc
    if persisted_logs != expected_logs or not persisted_logs:
        raise WorkerFailure(
            "QUALITY_ROW_RECONCILIATION_FAILED",
            "Persisted cleaning audit differs from the in-memory action log",
        )
    final_log = persisted_logs[-1]
    if (
        int(final_log["rowsAfter"]) != len(persisted)
        or frame_sha256(persisted) != str(final_log["outputSha256"])
    ):
        raise WorkerFailure(
            "QUALITY_ROW_RECONCILIATION_FAILED",
            "Persisted cleaned rows or hash do not reconcile with the audit log",
        )


def run_profile(request: WorkerRequest) -> WorkerResponse:
    parameters = _parameters(QualityProfileParameters, request, "QUALITY_PARAMETERS_INVALID")
    assert isinstance(parameters, QualityProfileParameters)
    artifact = _input_frame(request, sheet=parameters.sheet)
    try:
        report = profile_quality(artifact.frame, parameters.fields, parameters.rules)
    except ValueError as exc:
        code = str(exc).split(":", 1)[0]
        raise WorkerFailure(code, "Quality profile could not be evaluated") from exc

    def write(staging: Path) -> None:
        (staging / "quality-report.json").write_text(
            json.dumps(report, ensure_ascii=False, allow_nan=False, indent=2) + "\n",
            encoding="utf-8",
        )

    paths = _publish_directory(
        request,
        write,
        {"quality-report.json": ["quality:profile", "quality:rules"]},
    )
    violations = sum(int(item["violations"]["count"]) for item in report["rules"])  # type: ignore[index]
    warnings = []
    if violations:
        warnings.append(
            WorkerIssue(
                code="QUALITY_ISSUES_FOUND",
                message="One or more declared quality rules reported violations",
                retryable=False,
                details={"violations": violations},
            )
        )
    task_root = Path(request.task_root).resolve(strict=True)
    created_at = datetime.now(timezone.utc).isoformat().replace("+00:00", "Z")
    return WorkerResponse(
        schemaVersion="1.0",
        status="ok",
        artifacts=[
            _artifact(
                task_root,
                paths["quality-report.json"],
                "application/vnd.da.quality-report+json",
                created_at,
            )
        ],
        warnings=warnings,
        metrics={"elapsedMs": 0, "rowsRead": len(artifact.frame)},
    )


def run_clean(request: WorkerRequest) -> WorkerResponse:
    parameters = _parameters(QualityCleanParameters, request, "QUALITY_PARAMETERS_INVALID")
    assert isinstance(parameters, QualityCleanParameters)
    high_impact = [
        action.kind
        for action in parameters.actions
        if action.kind in {"impute", "drop_exact_duplicates"}
    ]
    if high_impact and parameters.approval_ref is None:
        raise WorkerFailure(
            "QUALITY_APPROVAL_REQUIRED",
            "Imputation and row deletion require a bound approvalRef",
            details={"actions": high_impact},
        )
    artifact = _input_frame(request, sheet=parameters.sheet)
    try:
        cleaned, logs = apply_cleaning(artifact.frame, parameters.actions)
    except ValueError as exc:
        code = str(exc).split(":", 1)[0]
        raise WorkerFailure(code, "Quality cleaning could not be applied") from exc
    if logs and int(logs[-1]["rowsAfter"]) != len(cleaned):
        raise WorkerFailure("QUALITY_ROW_RECONCILIATION_FAILED", "Cleaning audit did not reconcile output rows")

    def write(staging: Path) -> None:
        cleaned.to_csv(staging / "cleaned.csv", index=False, encoding="utf-8-sig")
        (staging / "cleaning-log.jsonl").write_text(
            "".join(
                json.dumps(item, ensure_ascii=False, allow_nan=False, separators=(",", ":")) + "\n"
                for item in logs
            ),
            encoding="utf-8",
        )
        reconcile_cleaning_artifacts(
            staging / "cleaned.csv",
            staging / "cleaning-log.jsonl",
            logs,
        )

    paths = _publish_directory(
        request,
        write,
        {
            "cleaned.csv": ["quality:clean", "serialize:csv:utf-8-sig"],
            "cleaning-log.jsonl": ["quality:audit-log"],
        },
    )
    task_root = Path(request.task_root).resolve(strict=True)
    created_at = datetime.now(timezone.utc).isoformat().replace("+00:00", "Z")
    return WorkerResponse(
        schemaVersion="1.0",
        status="ok",
        artifacts=[
            _artifact(task_root, paths["cleaned.csv"], "text/csv", created_at),
            _artifact(task_root, paths["cleaning-log.jsonl"], "application/x-ndjson", created_at),
        ],
        warnings=[],
        metrics={"elapsedMs": 0, "rowsRead": len(artifact.frame), "rowsWritten": len(cleaned)},
    )
