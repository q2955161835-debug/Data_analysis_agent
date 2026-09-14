from __future__ import annotations

from datetime import datetime, timezone
import json
from pathlib import Path

import pandas as pd
from pydantic import BaseModel, ValidationError

from ...contracts import WorkerIssue, WorkerRequest, WorkerResponse
from ...errors import WorkerFailure
from ...io.artifacts import ArtifactIOError, read_tabular_artifact
from ...io.schema_inference import infer_schema
from ..artifact_bundle import artifact_record, publish_directory
from .clean import apply_cleaning, frame_sha256
from .contracts import QualityCleanParameters, QualityProfileParameters
from .profile import profile_quality


def _parameters(model: type[BaseModel], request: WorkerRequest, code: str) -> BaseModel:
    try:
        return model.model_validate(request.parameters)
    except ValidationError as exc:
        raise WorkerFailure(
            code,
            "Quality operation parameters are invalid",
            details={"errors": exc.errors(include_url=False, include_input=False)},
        ) from exc


def _input_frame(request: WorkerRequest, *, sheet: str | int | None, preserve_text: bool = False):
    if len(request.inputs) != 1:
        raise WorkerFailure("QUALITY_INPUT_REQUIRED", "Quality operations require exactly one tabular input")
    task_root = Path(request.task_root).resolve(strict=True)
    try:
        return read_tabular_artifact(task_root, request.inputs[0].path, sheet=sheet, preserve_text=preserve_text,
                                     expected_sha256=request.inputs[0].sha256)
    except ArtifactIOError as exc:
        raise WorkerFailure(exc.code, "Quality input could not be loaded") from exc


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
    artifact = _input_frame(request, sheet=parameters.sheet, preserve_text=parameters.infer_fields)
    try:
        fields = infer_schema(artifact.frame, []) if parameters.infer_fields else parameters.fields
        assert fields is not None
        report = profile_quality(artifact.frame, fields, parameters.rules)
        if parameters.infer_fields:
            report["schemaSource"] = "inferred"
            report["schemaDrift"]["baselineAvailable"] = False
    except ValueError as exc:
        code = str(exc).split(":", 1)[0]
        raise WorkerFailure(code, "Quality profile could not be evaluated") from exc

    def write(staging: Path) -> None:
        (staging / "quality-report.json").write_text(
            json.dumps(report, ensure_ascii=False, allow_nan=False, indent=2) + "\n",
            encoding="utf-8",
        )

    paths = publish_directory(
        request,
        write,
        {"quality-report.json": ["quality:profile", "quality:rules"]},
        error_prefix="QUALITY",
    )
    violations = sum(int(item["violations"]["count"]) for item in report["rules"])  # type: ignore[index]
    warnings = []
    if parameters.infer_fields:
        warnings.append(WorkerIssue(code="QUALITY_SCHEMA_INFERRED", message="Field types were inferred from input; no declared schema baseline was supplied", retryable=False))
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
            artifact_record(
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
    # Preserve Excel's original scalar types before recoding so text identifiers
    # such as "01" cannot be inferred as numeric categories.
    artifact = _input_frame(request, sheet=parameters.sheet, preserve_text=True)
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

    paths = publish_directory(
        request,
        write,
        {
            "cleaned.csv": ["quality:clean", "serialize:csv:utf-8-sig"],
            "cleaning-log.jsonl": ["quality:audit-log"],
        },
        error_prefix="QUALITY",
    )
    task_root = Path(request.task_root).resolve(strict=True)
    created_at = datetime.now(timezone.utc).isoformat().replace("+00:00", "Z")
    return WorkerResponse(
        schemaVersion="1.0",
        status="ok",
        artifacts=[
            artifact_record(task_root, paths["cleaned.csv"], "text/csv", created_at),
            artifact_record(task_root, paths["cleaning-log.jsonl"], "application/x-ndjson", created_at),
        ],
        warnings=[],
        metrics={"elapsedMs": 0, "rowsRead": len(artifact.frame), "rowsWritten": len(cleaned)},
    )
