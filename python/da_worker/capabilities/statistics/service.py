from __future__ import annotations

from datetime import datetime, timezone
import hashlib
import json
import math
import os
from pathlib import Path
from typing import Any
from uuid import uuid4

import numpy as np
import pandas as pd
from pydantic import AliasChoices, BaseModel, ConfigDict, Field, ValidationError

from ...contracts import ArtifactRecord, WorkerIssue, WorkerRequest, WorkerResponse
from ...errors import WorkerFailure
from ...io.tabular import TabularInputError, load_dataframe
from ...security.paths import resolve_in_task
from ..delivery.docx_report import build_survey_report
from ..tabular_json import run_tabular_json_operation
from .common import correlation_analysis, descriptive_analysis, group_compare, regression_analysis
from .contracts import (
    CorrelationParams,
    DescriptiveParams,
    FactorDiagnosticsParams,
    GroupCompareParams,
    RegressionParams,
)
from .factor import kmo_bartlett
from .survey import correlations, cronbach_alpha, descriptives, group_test, normality, ols_regression, profile


class SurveyParameters(BaseModel):
    model_config = ConfigDict(populate_by_name=True, extra="forbid")

    title: str = "问卷分析报告"
    likert_items: list[str] = Field(default_factory=list, validation_alias=AliasChoices("likertItems", "likert_items"))
    dependent_variable: str | None = Field(
        default=None,
        validation_alias=AliasChoices("dependentVariable", "dependent_variable", "dv"),
    )
    independent_variables: list[str] = Field(
        default_factory=list,
        validation_alias=AliasChoices("independentVariables", "independent_variables", "ivs"),
    )
    group_columns: list[str] = Field(
        default_factory=list,
        validation_alias=AliasChoices("groupColumns", "group_columns", "group_cols"),
    )
    correlation_columns: list[str] | None = Field(
        default=None,
        validation_alias=AliasChoices("correlationColumns", "correlation_columns"),
    )


def _unique(values: list[str]) -> list[str]:
    return list(dict.fromkeys(values))


def _json_safe(value: Any) -> Any:
    if isinstance(value, dict):
        return {str(key): _json_safe(item) for key, item in value.items()}
    if isinstance(value, (list, tuple)):
        return [_json_safe(item) for item in value]
    if isinstance(value, np.generic):
        return _json_safe(value.item())
    if isinstance(value, float):
        return value if math.isfinite(value) else None
    return value


def _descriptive_records(frame: pd.DataFrame) -> list[dict[str, object]]:
    records: list[dict[str, object]] = []
    for name, row in frame.iterrows():
        records.append(
            {
                "variable": str(name),
                "count": int(row["count"]) if pd.notna(row["count"]) else 0,
                "mean": _json_safe(row["mean"]),
                "std": _json_safe(row["std"]),
                "min": _json_safe(row["min"]),
                "max": _json_safe(row["max"]),
                "skew": _json_safe(row["skew"]),
                "kurtosis": _json_safe(row["kurtosis"]),
            }
        )
    return records


def _warning(code: str, message: str) -> WorkerIssue:
    return WorkerIssue(code=code, message=message, retryable=False)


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


def _build_analysis(frame: pd.DataFrame, parameters: SurveyParameters) -> tuple[dict[str, object], list[WorkerIssue]]:
    result: dict[str, object] = {"profile": profile(frame)}
    warnings: list[WorkerIssue] = []

    if len(parameters.likert_items) >= 2:
        try:
            result["alpha"] = cronbach_alpha(frame[parameters.likert_items])
        except ValueError:
            result["alpha"] = None
            warnings.append(_warning("SURVEY_ALPHA_UNAVAILABLE", "Reliability could not be computed for the supplied items"))

    numeric_columns = list(frame.select_dtypes(include=[np.number]).columns)
    if numeric_columns:
        descriptive_frame = descriptives(frame, numeric_columns)
        result["descriptives"] = _descriptive_records(descriptive_frame)

    if parameters.dependent_variable:
        result["normality"] = normality(frame[parameters.dependent_variable])
        group_results = []
        for column in parameters.group_columns:
            try:
                comparison = group_test(frame, parameters.dependent_variable, column)
                group_results.append({"label": column, **comparison})
            except ValueError:
                warnings.append(_warning("SURVEY_GROUP_TEST_UNAVAILABLE", f"Group comparison could not be computed for {column}"))
        if group_results:
            result["group_tests"] = group_results

    correlation_columns = parameters.correlation_columns
    if correlation_columns is None:
        correlation_columns = _unique(
            [*parameters.independent_variables, *([parameters.dependent_variable] if parameters.dependent_variable else [])]
        )
    if len(correlation_columns) >= 2:
        result["correlations"] = correlations(frame, correlation_columns)

    if parameters.dependent_variable and parameters.independent_variables:
        try:
            result["regression"] = ols_regression(
                frame,
                parameters.dependent_variable,
                parameters.independent_variables,
            )
        except (ValueError, np.linalg.LinAlgError):
            warnings.append(_warning("SURVEY_REGRESSION_UNAVAILABLE", "Regression could not be computed for the supplied columns"))
    return _json_safe(result), warnings


def run_survey(request: WorkerRequest) -> WorkerResponse:
    if not request.inputs:
        raise WorkerFailure("SURVEY_INPUT_REQUIRED", "Survey analysis requires one tabular input")
    try:
        parameters = SurveyParameters.model_validate(request.parameters)
    except ValidationError as exc:
        raise WorkerFailure(
            "SURVEY_PARAMETERS_INVALID",
            "Survey analysis parameters are invalid",
            details={"errors": exc.errors(include_url=False, include_input=False)},
        ) from exc

    task_root = Path(request.task_root).resolve(strict=True)
    input_path = resolve_in_task(task_root, request.inputs[0].path, must_exist=True)
    try:
        frame = load_dataframe(input_path)
    except TabularInputError as exc:
        raise WorkerFailure(exc.code, "Survey input could not be loaded") from exc

    referenced = _unique(
        [
            *parameters.likert_items,
            *parameters.independent_variables,
            *parameters.group_columns,
            *(parameters.correlation_columns or []),
            *([parameters.dependent_variable] if parameters.dependent_variable else []),
        ]
    )
    missing = [column for column in referenced if column not in frame.columns]
    if missing:
        raise WorkerFailure(
            "SURVEY_COLUMN_MISSING",
            "One or more referenced columns are missing",
            details={"columns": missing},
        )

    analysis, warnings = _build_analysis(frame, parameters)
    output_directory = resolve_in_task(task_root, request.output_dir)
    analysis_path = output_directory / "analysis.json"
    report_path = output_directory / "report.docx"
    if analysis_path.exists() or report_path.exists():
        raise WorkerFailure("WORKER_OUTPUT_EXISTS", "The requested run output already exists")
    output_directory.mkdir(parents=True, exist_ok=True)
    temporary_analysis = output_directory / f".analysis.{uuid4().hex}.tmp"
    temporary_report = output_directory / f".report.{uuid4().hex}.tmp.docx"
    try:
        temporary_analysis.write_text(
            json.dumps(analysis, ensure_ascii=False, allow_nan=False, indent=2) + "\n",
            encoding="utf-8",
        )
        report_result = dict(analysis)
        if "descriptives" in report_result:
            report_result["descriptives"] = pd.DataFrame(report_result["descriptives"]).set_index("variable")
        build_survey_report(report_result, temporary_report, title=parameters.title)
        total_bytes = temporary_analysis.stat().st_size + temporary_report.stat().st_size
        if total_bytes > request.limits.max_output_bytes:
            raise WorkerFailure(
                "WORKER_OUTPUT_LIMIT_EXCEEDED",
                "The worker operation exceeded its output size limit",
                details={"maxOutputBytes": request.limits.max_output_bytes, "actualOutputBytes": total_bytes},
            )
        os.replace(temporary_analysis, analysis_path)
        os.replace(temporary_report, report_path)
    except Exception:
        temporary_analysis.unlink(missing_ok=True)
        temporary_report.unlink(missing_ok=True)
        analysis_path.unlink(missing_ok=True)
        report_path.unlink(missing_ok=True)
        try:
            output_directory.rmdir()
        except OSError:
            pass
        raise

    created_at = datetime.now(timezone.utc).isoformat().replace("+00:00", "Z")
    artifacts = [
        _artifact(task_root, analysis_path, "application/json", created_at),
        _artifact(
            task_root,
            report_path,
            "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
            created_at,
        ),
    ]
    return WorkerResponse(
        schemaVersion="1.0",
        status="ok",
        artifacts=artifacts,
        warnings=warnings,
        metrics={"elapsedMs": 0, "rowsRead": len(frame)},
    )


def _run_json_operation(
    request: WorkerRequest,
    model: type[BaseModel],
    analyze,
) -> WorkerResponse:
    return run_tabular_json_operation(
        request,
        model,
        analyze,
        error_prefix="STAT",
        result_filename="statistics-result.json",
        media_type="application/vnd.da.statistics+json",
        transformation_prefix="statistics",
    )


def run_descriptive(request: WorkerRequest) -> WorkerResponse:
    return _run_json_operation(
        request,
        DescriptiveParams,
        lambda frame, params: descriptive_analysis(frame, params.fields),
    )


def run_group_compare(request: WorkerRequest) -> WorkerResponse:
    return _run_json_operation(request, GroupCompareParams, group_compare)


def run_correlation(request: WorkerRequest) -> WorkerResponse:
    return _run_json_operation(
        request,
        CorrelationParams,
        lambda frame, params: correlation_analysis(frame, params.fields, params.method),
    )


def run_regression(request: WorkerRequest) -> WorkerResponse:
    return _run_json_operation(
        request,
        RegressionParams,
        lambda frame, params: regression_analysis(frame, params.dependent, params.predictors),
    )


def run_factor_diagnostics(request: WorkerRequest) -> WorkerResponse:
    def analyze(frame: pd.DataFrame, params: FactorDiagnosticsParams) -> dict[str, object]:
        missing = [field for field in params.items if field not in frame.columns]
        if missing:
            raise ValueError(f"STAT_COLUMN_MISSING: {', '.join(missing)}")
        return kmo_bartlett(frame[params.items])

    return _run_json_operation(
        request,
        FactorDiagnosticsParams,
        analyze,
    )
