from __future__ import annotations

from datetime import datetime, timezone
import json
from pathlib import Path

import pandas as pd
from pydantic import BaseModel, ValidationError

from ...contracts import WorkerIssue, WorkerRequest, WorkerResponse
from ...errors import WorkerFailure
from ...io.artifacts import ArtifactIOError, read_tabular_artifact
from ..artifact_bundle import artifact_record, publish_directory
from ..tabular_json import json_safe
from .cohort import cohort_analysis
from .contracts import CohortParams, KpiParams, VarianceParams
from .metrics import compute_metrics


def _parameters(model: type[BaseModel], request: WorkerRequest) -> BaseModel:
    try:
        return model.model_validate(request.parameters)
    except ValidationError as exc:
        raise WorkerFailure(
            "ENTERPRISE_PARAMETERS_INVALID",
            "Enterprise analysis parameters are invalid",
            details={"errors": exc.errors(include_url=False, include_input=False)},
        ) from exc


def _inputs(request: WorkerRequest, count: int) -> list[pd.DataFrame]:
    if len(request.inputs) != count:
        raise WorkerFailure("ENTERPRISE_INPUT_COUNT_INVALID", f"Enterprise operation requires exactly {count} tabular inputs")
    task_root = Path(request.task_root).resolve(strict=True)
    try:
        return [read_tabular_artifact(task_root, item.path, expected_sha256=item.sha256).frame for item in request.inputs]
    except ArtifactIOError as exc:
        raise WorkerFailure(exc.code, "Enterprise input could not be loaded") from exc


def _publish(
    request: WorkerRequest,
    *,
    contract: dict[str, object],
    table: pd.DataFrame,
    analysis: dict[str, object],
    rows_read: int,
) -> WorkerResponse:
    if table.empty:
        raise WorkerFailure("ENTERPRISE_RESULT_EMPTY", "Enterprise analysis produced no metric rows")

    def write(staging: Path) -> None:
        (staging / "metric-contract.json").write_text(
            json.dumps(json_safe(contract), ensure_ascii=False, allow_nan=False, indent=2) + "\n",
            encoding="utf-8",
        )
        table.to_csv(staging / "metric-table.csv", index=False, encoding="utf-8-sig")
        (staging / "analysis.json").write_text(
            json.dumps(json_safe(analysis), ensure_ascii=False, allow_nan=False, indent=2) + "\n",
            encoding="utf-8",
        )
        try:
            json.loads((staging / "metric-contract.json").read_text(encoding="utf-8"))
            json.loads((staging / "analysis.json").read_text(encoding="utf-8"))
            persisted = pd.read_csv(staging / "metric-table.csv", dtype="string")
        except (OSError, UnicodeDecodeError, json.JSONDecodeError, pd.errors.ParserError) as exc:
            raise WorkerFailure("ENTERPRISE_ARTIFACT_READBACK_FAILED", "Enterprise artifacts could not be read back") from exc
        if len(persisted) != len(table):
            raise WorkerFailure("ENTERPRISE_ARTIFACT_READBACK_FAILED", "Persisted metric rows do not match the analysis result")

    paths = publish_directory(
        request,
        write,
        {
            "metric-contract.json": [f"enterprise:{request.operation}:contract"],
            "metric-table.csv": [f"enterprise:{request.operation}:table", "serialize:csv:utf-8-sig"],
            "analysis.json": [f"enterprise:{request.operation}:analysis"],
        },
        error_prefix="ENTERPRISE",
    )
    task_root = Path(request.task_root).resolve(strict=True)
    created_at = datetime.now(timezone.utc).isoformat().replace("+00:00", "Z")
    warnings = [
        WorkerIssue(
            code=str(item["code"]),
            message=str(item["message"]),
            retryable=bool(item.get("retryable", False)),
        )
        for item in analysis.get("warnings", [])
        if isinstance(item, dict) and "code" in item and "message" in item
    ]
    return WorkerResponse(
        schemaVersion="1.0",
        status="ok",
        artifacts=[
            artifact_record(task_root, paths["metric-contract.json"], "application/vnd.da.metric-contract+json", created_at),
            artifact_record(task_root, paths["metric-table.csv"], "text/csv", created_at),
            artifact_record(task_root, paths["analysis.json"], "application/vnd.da.enterprise-analysis+json", created_at),
        ],
        warnings=warnings,
        metrics={"elapsedMs": 0, "rowsRead": rows_read, "rowsWritten": len(table)},
    )


def run_kpi(request: WorkerRequest) -> WorkerResponse:
    parameters = _parameters(KpiParams, request)
    assert isinstance(parameters, KpiParams)
    frame = _inputs(request, 1)[0]
    try:
        table = compute_metrics(frame, parameters.definitions)
    except ValueError as exc:
        raise WorkerFailure(str(exc).split(":", 1)[0], "KPI calculation could not be completed") from exc
    status_counts = {str(key): int(value) for key, value in table["status"].value_counts().items()}
    warnings = []
    if any(status != "ok" for status in status_counts):
        warnings.append(
            {
                "code": "KPI_NON_OK_STATUS",
                "message": "One or more metric rows have an explicit no-data or denominator-zero status",
                "retryable": False,
            }
        )
    analysis = {
        "operation": "enterprise.kpi",
        "statusCounts": status_counts,
        "warnings": warnings,
        "explanations": [
            {"kind": "observed", "text": "Metric values are direct aggregations under the stored metric contract."},
            {"kind": "inference", "text": "Differences across dimensions identify patterns for investigation and are not causal conclusions."},
            {"kind": "assumption", "text": "Source rows use comparable units, coverage, identifiers, and timestamps."},
        ],
    }
    return _publish(
        request,
        contract={"operation": "enterprise.kpi", **parameters.model_dump(mode="json")},
        table=table,
        analysis=analysis,
        rows_read=len(frame),
    )


def run_cohort(request: WorkerRequest) -> WorkerResponse:
    parameters = _parameters(CohortParams, request)
    assert isinstance(parameters, CohortParams)
    frame = _inputs(request, 1)[0]
    try:
        result = cohort_analysis(frame, **parameters.model_dump())
    except ValueError as exc:
        raise WorkerFailure(str(exc).split(":", 1)[0], "Cohort analysis could not be completed") from exc
    table = pd.DataFrame(result["retention"])
    analysis = {key: value for key, value in result.items() if key != "retention"}
    return _publish(
        request,
        contract={"operation": "enterprise.cohort", **parameters.model_dump(mode="json")},
        table=table,
        analysis=analysis,
        rows_read=len(frame),
    )


def run_variance(request: WorkerRequest) -> WorkerResponse:
    # Load statistical dependencies only for the operation that needs them.
    from .variance import variance_analysis

    parameters = _parameters(VarianceParams, request)
    assert isinstance(parameters, VarianceParams)
    actual, comparison = _inputs(request, 2)
    try:
        result = variance_analysis(actual, comparison, **parameters.model_dump())
    except ValueError as exc:
        raise WorkerFailure(str(exc).split(":", 1)[0], "Variance analysis could not be completed") from exc
    table = pd.DataFrame(result["rows"])
    analysis = {key: value for key, value in result.items() if key != "rows"}
    return _publish(
        request,
        contract={"operation": "enterprise.variance", **parameters.model_dump(mode="json")},
        table=table,
        analysis=analysis,
        rows_read=len(actual) + len(comparison),
    )
