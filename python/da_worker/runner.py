from __future__ import annotations

from collections.abc import Callable, Mapping
from pathlib import PurePosixPath
from time import perf_counter

from pydantic import ValidationError

from .contracts import WorkerRequest, WorkerResponse
from .errors import WorkerFailure
from .registry import OperationDefinition, OperationRegistry
from .security.resources import ResourceGuardError


OperationKey = tuple[str, str]
OperationHandler = Callable[[WorkerRequest], WorkerResponse]
DEFAULT_OPERATIONS: OperationRegistry | None = None


def _default_operations() -> OperationRegistry:
    global DEFAULT_OPERATIONS
    if DEFAULT_OPERATIONS is None:
        from .operations import create_default_registry

        DEFAULT_OPERATIONS = create_default_registry()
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
    operations: Mapping[OperationKey, OperationHandler] | OperationRegistry | None = None,
) -> WorkerResponse:
    started = perf_counter()
    registry = _default_operations() if operations is None else operations
    definition: OperationDefinition | None = None
    if isinstance(registry, OperationRegistry):
        try:
            definition = registry.get(request.capability, request.operation)
        except KeyError:
            return _error_response(
                code="WORKER_OPERATION_UNSUPPORTED",
                message="The requested worker operation is not registered",
                retryable=False,
                elapsed_ms=_elapsed_ms(started),
                details={"capability": request.capability, "operation": request.operation},
            )
        try:
            definition.parameter_model.model_validate(request.parameters)
        except ValidationError as exc:
            return _error_response(
                code="WORKER_PARAMETERS_INVALID",
                message="The requested worker operation parameters are invalid",
                retryable=False,
                elapsed_ms=_elapsed_ms(started),
                details={"errors": exc.errors(include_url=False, include_input=False, include_context=False)},
            )
        unsupported_inputs = [
            {"path": item.path, "mediaType": item.media_type}
            for item in request.inputs
            if item.media_type not in definition.input_media_types
        ]
        if unsupported_inputs:
            return _error_response(
                code="WORKER_INPUT_MEDIA_TYPE_UNSUPPORTED",
                message="One or more worker inputs use an unsupported media type",
                retryable=False,
                elapsed_ms=_elapsed_ms(started),
                details={
                    "inputs": unsupported_inputs,
                    "supportedMediaTypes": sorted(definition.input_media_types),
                },
            )
        handler = definition.handler
    else:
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
    except ResourceGuardError:
        return _error_response(code="WORKER_SUBPROCESS_DENIED", message="The worker attempted an unsupported subprocess",
                               retryable=False, elapsed_ms=_elapsed_ms(started))
    except MemoryError:
        return _error_response(code="WORKER_MEMORY_LIMIT_EXCEEDED", message="The worker memory limit was exceeded",
                               retryable=False, elapsed_ms=_elapsed_ms(started))
    except Exception:
        return _error_response(
            code="WORKER_INTERNAL_ERROR",
            message="The worker operation failed",
            retryable=False,
            elapsed_ms=_elapsed_ms(started),
        )

    elapsed_ms = _elapsed_ms(started)
    if definition is not None:
        unsupported_outputs = [
            {"path": artifact.path, "mediaType": artifact.media_type}
            for artifact in response.artifacts
            if artifact.media_type not in definition.output_media_types
        ]
        if unsupported_outputs:
            return _error_response(
                code="WORKER_OUTPUT_MEDIA_TYPE_UNSUPPORTED",
                message="One or more worker outputs use an undeclared media type",
                retryable=False,
                elapsed_ms=elapsed_ms,
                details={
                    "artifacts": unsupported_outputs,
                    "declaredMediaTypes": sorted(definition.output_media_types),
                },
            )
        output_root = PurePosixPath(request.output_dir.replace("\\", "/"))
        escaped_outputs = []
        for artifact in response.artifacts:
            artifact_path = PurePosixPath(artifact.path.replace("\\", "/"))
            try:
                artifact_path.relative_to(output_root)
            except ValueError:
                escaped_outputs.append({"path": artifact.path, "mediaType": artifact.media_type})
        if escaped_outputs:
            return _error_response(
                code="WORKER_OUTPUT_PATH_INVALID",
                message="One or more worker outputs escaped the declared stage output directory",
                retryable=False,
                elapsed_ms=elapsed_ms,
                details={
                    "artifacts": escaped_outputs,
                    "outputDir": request.output_dir,
                },
            )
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
        update={"metrics": response.metrics.model_copy(update={"elapsed_ms": elapsed_ms}),
                "warnings": response.warnings + _local_attributes(request, response, definition is not None)}
    )


def _local_attributes(request: WorkerRequest, response: WorkerResponse, registered: bool):
    if not registered:
        return []
    from .local_metadata import attach_local_identity

    issue = attach_local_identity(request, response)
    return [issue] if issue else []
