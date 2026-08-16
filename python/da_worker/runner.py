from __future__ import annotations

from collections.abc import Callable, Mapping
from time import perf_counter

from .contracts import WorkerRequest, WorkerResponse
from .errors import WorkerFailure


OperationKey = tuple[str, str]
OperationHandler = Callable[[WorkerRequest], WorkerResponse]
DEFAULT_OPERATIONS: dict[OperationKey, OperationHandler] = {}


def _default_operations() -> Mapping[OperationKey, OperationHandler]:
    if not DEFAULT_OPERATIONS:
        from .capabilities.statistics.service import run_survey

        DEFAULT_OPERATIONS[("statistics", "survey.analyze")] = run_survey
    return DEFAULT_OPERATIONS


def _elapsed_ms(started: float) -> int:
    return max(0, round((perf_counter() - started) * 1000))


def _error_response(
    *,
    code: str,
    message: str,
    retryable: bool,
    elapsed_ms: int,
    details: dict[str, object] | None = None,
) -> WorkerResponse:
    error: dict[str, object] = {
        "code": code,
        "message": message,
        "retryable": retryable,
    }
    if details is not None:
        error["details"] = details
    return WorkerResponse.model_validate(
        {
            "schemaVersion": "1.0",
            "status": "error",
            "artifacts": [],
            "warnings": [],
            "error": error,
            "metrics": {"elapsedMs": elapsed_ms},
        }
    )


def run(
    request: WorkerRequest,
    *,
    operations: Mapping[OperationKey, OperationHandler] | None = None,
) -> WorkerResponse:
    started = perf_counter()
    registry = _default_operations() if operations is None else operations
    handler = registry.get((request.capability, request.operation))
    if handler is None:
        return _error_response(
            code="WORKER_OPERATION_UNSUPPORTED",
            message="The requested worker operation is not registered",
            retryable=False,
            elapsed_ms=_elapsed_ms(started),
            details={"capability": request.capability, "operation": request.operation},
        )

    try:
        response = handler(request)
    except WorkerFailure as exc:
        return _error_response(
            code=exc.code,
            message=exc.message,
            retryable=exc.retryable,
            details=exc.details,
            elapsed_ms=_elapsed_ms(started),
        )
    except Exception:
        return _error_response(
            code="WORKER_INTERNAL_ERROR",
            message="The worker operation failed",
            retryable=False,
            elapsed_ms=_elapsed_ms(started),
        )

    elapsed_ms = _elapsed_ms(started)
    if elapsed_ms > request.limits.timeout_seconds * 1000:
        return _error_response(
            code="WORKER_TIMEOUT",
            message="The worker operation exceeded its time limit",
            retryable=True,
            elapsed_ms=elapsed_ms,
        )

    total_bytes = sum(artifact.bytes for artifact in response.artifacts)
    if total_bytes > request.limits.max_output_bytes:
        return _error_response(
            code="WORKER_OUTPUT_LIMIT_EXCEEDED",
            message="The worker operation exceeded its output size limit",
            retryable=False,
            elapsed_ms=elapsed_ms,
            details={
                "maxOutputBytes": request.limits.max_output_bytes,
                "actualOutputBytes": total_bytes,
            },
        )

    return response.model_copy(
        update={"metrics": response.metrics.model_copy(update={"elapsed_ms": elapsed_ms})}
    )
