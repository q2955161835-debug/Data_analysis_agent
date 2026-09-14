from __future__ import annotations

from pathlib import PurePosixPath, PureWindowsPath
from typing import Any, Literal

from pydantic import BaseModel, ConfigDict, Field, field_validator


def _assert_relative_path(value: str) -> str:
    normalized_parts = value.replace("\\", "/").split("/")
    if (
        not value
        or PurePosixPath(value).is_absolute()
        or PureWindowsPath(value).is_absolute()
        or ".." in normalized_parts
    ):
        raise ValueError(f"CONTRACT_PATH_INVALID: path must stay inside taskRoot: {value}")
    return value


class ContractModel(BaseModel):
    model_config = ConfigDict(populate_by_name=True, extra="forbid")


class ArtifactRef(ContractModel):
    path: str = Field(min_length=1)
    sha256: str | None = Field(default=None, pattern=r"^[a-f0-9]{64}$")
    media_type: str | None = Field(default=None, alias="mediaType", min_length=1)

    _relative_path = field_validator("path")(_assert_relative_path)


class WorkerLimits(ContractModel):
    timeout_seconds: int = Field(alias="timeoutSeconds", ge=1)
    max_output_bytes: int = Field(alias="maxOutputBytes", ge=1)
    max_memory_bytes: int = Field(default=2 * 1024**3, alias="maxMemoryBytes", ge=64 * 1024**2, le=8 * 1024**3)


class WorkerRequest(ContractModel):
    schema_version: Literal["1.0"] = Field(alias="schemaVersion")
    task_root: str = Field(alias="taskRoot", min_length=1)
    stage_id: str = Field(alias="stageId", min_length=1)
    run_id: str = Field(alias="runId", min_length=1)
    capability: str = Field(min_length=1)
    operation: str = Field(min_length=1)
    inputs: list[ArtifactRef]
    parameters: dict[str, Any]
    output_dir: str = Field(alias="outputDir", min_length=1)
    limits: WorkerLimits

    _relative_output_dir = field_validator("output_dir")(_assert_relative_path)


class WorkerIssue(ContractModel):
    code: str = Field(min_length=1)
    message: str = Field(min_length=1)
    retryable: bool
    details: dict[str, Any] | None = None


class ArtifactRecord(ContractModel):
    path: str = Field(min_length=1)
    sha256: str = Field(pattern=r"^[a-f0-9]{64}$")
    media_type: str | None = Field(default=None, alias="mediaType", min_length=1)
    bytes: int = Field(ge=0)
    created_at: str = Field(alias="createdAt", min_length=1)

    _relative_path = field_validator("path")(_assert_relative_path)


class WorkerMetrics(ContractModel):
    elapsed_ms: int = Field(alias="elapsedMs", ge=0)
    rows_read: int | None = Field(default=None, alias="rowsRead", ge=0)
    rows_written: int | None = Field(default=None, alias="rowsWritten", ge=0)


class WorkerResponse(ContractModel):
    schema_version: Literal["1.0"] = Field(alias="schemaVersion")
    status: Literal["ok", "blocked", "error"]
    artifacts: list[ArtifactRecord]
    warnings: list[WorkerIssue]
    error: WorkerIssue | None = None
    metrics: WorkerMetrics
