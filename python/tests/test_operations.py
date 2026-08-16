from __future__ import annotations

from pathlib import Path

from pydantic import BaseModel, ConfigDict

from da_worker.contracts import WorkerRequest, WorkerResponse
from da_worker.operations import create_default_registry
from da_worker.registry import OperationDefinition, OperationRegistry
from da_worker.runner import run


class StrictParameters(BaseModel):
    model_config = ConfigDict(extra="forbid")

    column: str


def _request(
    task_root: Path,
    *,
    media_type: str = "text/csv",
    parameters: dict[str, object] | None = None,
) -> WorkerRequest:
    return WorkerRequest.model_validate(
        {
            "schemaVersion": "1.0",
            "taskRoot": str(task_root),
            "stageId": "S001-quality-profile",
            "runId": "run-001",
            "capability": "quality",
            "operation": "quality.profile",
            "inputs": [{"path": "input/data.csv", "mediaType": media_type}],
            "parameters": parameters or {"column": "value"},
            "outputDir": "work/stages/S001-quality-profile/runs/run-001",
            "limits": {"timeoutSeconds": 30, "maxOutputBytes": 1024},
        }
    )


def _response() -> WorkerResponse:
    return WorkerResponse.model_validate(
        {
            "schemaVersion": "1.0",
            "status": "ok",
            "artifacts": [
                {
                    "path": "work/stages/S001-quality-profile/runs/run-001/result.json",
                    "sha256": "a" * 64,
                    "mediaType": "application/json",
                    "bytes": 10,
                    "createdAt": "2026-08-16T00:00:00Z",
                }
            ],
            "warnings": [],
            "metrics": {"elapsedMs": 0},
        }
    )


def _registry(handler) -> OperationRegistry:
    registry = OperationRegistry()
    registry.register(
        OperationDefinition(
            capability="quality",
            operation="quality.profile",
            parameter_model=StrictParameters,
            input_media_types=("text/csv",),
            output_media_types=("application/json",),
            required_skills=("data-quality-provenance",),
            default_risks=("read",),
            handler=handler,
        )
    )
    return registry


def test_default_registry_preserves_the_existing_survey_operation() -> None:
    catalog = create_default_registry().catalog()

    assert "statistics/survey.analyze" in [f"{item['capability']}/{item['operation']}" for item in catalog]


def test_runner_rejects_unknown_parameter_fields_before_handler(tmp_path: Path) -> None:
    called = False

    def handler(_: WorkerRequest) -> WorkerResponse:
        nonlocal called
        called = True
        return _response()

    response = run(
        _request(tmp_path, parameters={"column": "value", "unexpected": True}),
        operations=_registry(handler),
    )

    assert response.error is not None
    assert response.error.code == "WORKER_PARAMETERS_INVALID"
    assert called is False


def test_runner_rejects_input_media_type_mismatch_before_handler(tmp_path: Path) -> None:
    called = False

    def handler(_: WorkerRequest) -> WorkerResponse:
        nonlocal called
        called = True
        return _response()

    response = run(_request(tmp_path, media_type="image/png"), operations=_registry(handler))

    assert response.error is not None
    assert response.error.code == "WORKER_INPUT_MEDIA_TYPE_UNSUPPORTED"
    assert called is False


def test_runner_normalizes_unexpected_handler_errors(tmp_path: Path) -> None:
    def handler(_: WorkerRequest) -> WorkerResponse:
        raise RuntimeError("secret internal detail")

    response = run(_request(tmp_path), operations=_registry(handler))

    assert response.error is not None
    assert response.error.code == "WORKER_INTERNAL_ERROR"
    assert "secret internal detail" not in response.error.message


def test_runner_rejects_undeclared_output_media_type(tmp_path: Path) -> None:
    response = run(
        _request(tmp_path),
        operations=_registry(lambda _: _response().model_copy(
            update={"artifacts": [_response().artifacts[0].model_copy(update={"media_type": "text/plain"})]},
        )),
    )

    assert response.error is not None
    assert response.error.code == "WORKER_OUTPUT_MEDIA_TYPE_UNSUPPORTED"


def test_runner_rejects_artifacts_outside_the_declared_stage_output(tmp_path: Path) -> None:
    response = run(
        _request(tmp_path),
        operations=_registry(lambda _: _response().model_copy(
            update={
                "artifacts": [
                    _response().artifacts[0].model_copy(
                        update={"path": "work/acquisition/snapshots/leaked.html"},
                    )
                ]
            },
        )),
    )

    assert response.error is not None
    assert response.error.code == "WORKER_OUTPUT_PATH_INVALID"
