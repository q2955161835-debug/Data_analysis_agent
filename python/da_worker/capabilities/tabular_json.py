from __future__ import annotations

from datetime import datetime, timezone
import hashlib
import json
import math
import os
from pathlib import Path
from typing import Any, Callable
from uuid import uuid4

import numpy as np
import pandas as pd
from pydantic import BaseModel, ValidationError

from ..contracts import ArtifactRecord, WorkerIssue, WorkerRequest, WorkerResponse
from ..errors import WorkerFailure
from ..io.artifacts import ArtifactIOError, read_tabular_artifact
from ..provenance import append_provenance, build_provenance
from ..security.paths import resolve_in_task


def json_safe(value: Any) -> Any:
    if isinstance(value, dict):
        return {str(key): json_safe(item) for key, item in value.items()}
    if isinstance(value, (list, tuple)):
        return [json_safe(item) for item in value]
    if isinstance(value, np.generic):
        return json_safe(value.item())
    if isinstance(value, float):
        return value if math.isfinite(value) else None
    return value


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


def run_tabular_json_operation(
    request: WorkerRequest,
    model: type[BaseModel],
    analyze: Callable[[pd.DataFrame, BaseModel], dict[str, object]],
    *,
    error_prefix: str,
    result_filename: str,
    media_type: str,
    transformation_prefix: str,
) -> WorkerResponse:
    try:
        parameters = model.model_validate(request.parameters)
    except ValidationError as exc:
        raise WorkerFailure(
            f"{error_prefix}_PARAMETERS_INVALID",
            "Analysis parameters are invalid",
            details={"errors": exc.errors(include_url=False, include_input=False)},
        ) from exc
    if len(request.inputs) != 1:
        raise WorkerFailure(f"{error_prefix}_INPUT_REQUIRED", "Analysis requires exactly one tabular input")
    task_root = Path(request.task_root).resolve(strict=True)
    try:
        frame = read_tabular_artifact(task_root, request.inputs[0].path).frame
    except ArtifactIOError as exc:
        raise WorkerFailure(exc.code, "Analysis input could not be loaded") from exc
    try:
        result = analyze(frame, parameters)
    except ValueError as exc:
        code = str(exc).split(":", 1)[0]
        raise WorkerFailure(code, "Analysis could not be completed") from exc

    normalized_output = request.output_dir.replace("\\", "/")
    if not normalized_output.startswith("work/stages/"):
        raise WorkerFailure(f"{error_prefix}_OUTPUT_DIR_INVALID", "Analysis outputs must stay under work/stages")
    output_directory = resolve_in_task(task_root, normalized_output)
    output = output_directory / result_filename
    if output.exists():
        raise WorkerFailure("WORKER_OUTPUT_EXISTS", "The requested run output already exists")
    output_directory.mkdir(parents=True, exist_ok=True)
    temporary = output_directory / f".{result_filename}.{uuid4().hex}.tmp"
    published_identity: tuple[int, int] | None = None
    try:
        temporary.write_text(
            json.dumps(json_safe(result), ensure_ascii=False, allow_nan=False, indent=2) + "\n",
            encoding="utf-8",
        )
        if temporary.stat().st_size > request.limits.max_output_bytes:
            raise WorkerFailure("WORKER_OUTPUT_LIMIT_EXCEEDED", "Analysis result exceeds the output byte limit")
        identity = temporary.stat()
        try:
            os.link(temporary, output)
        except FileExistsError as exc:
            raise WorkerFailure("WORKER_OUTPUT_EXISTS", "The requested run output already exists") from exc
        published_identity = identity.st_dev, identity.st_ino
        temporary.unlink()
        append_provenance(
            task_root,
            build_provenance(
                output,
                task_root=task_root,
                source_uri=None,
                transformations=[f"{transformation_prefix}:{request.operation}"],
            ),
        )
    except Exception:
        temporary.unlink(missing_ok=True)
        if published_identity is not None:
            try:
                metadata = output.stat()
                if (metadata.st_dev, metadata.st_ino) == published_identity:
                    output.unlink()
            except FileNotFoundError:
                pass
        try:
            output_directory.rmdir()
        except OSError:
            pass
        raise

    warnings = [
        WorkerIssue(
            code=str(item["code"]),
            message=str(item["message"]),
            retryable=bool(item.get("retryable", False)),
        )
        for item in result.get("warnings", [])
        if isinstance(item, dict) and "code" in item and "message" in item
    ]
    created_at = datetime.now(timezone.utc).isoformat().replace("+00:00", "Z")
    return WorkerResponse(
        schemaVersion="1.0",
        status="ok",
        artifacts=[_artifact(task_root, output, media_type, created_at)],
        warnings=warnings,
        metrics={"elapsedMs": 0, "rowsRead": len(frame)},
    )
