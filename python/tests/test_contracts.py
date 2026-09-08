from __future__ import annotations

from copy import deepcopy

import pytest
from pydantic import ValidationError

from da_worker.contracts import WorkerRequest


def valid_request_payload() -> dict[str, object]:
    return {
        "schemaVersion": "1.0",
        "taskRoot": "D:/tasks/20260816-smoke",
        "stageId": "S001-quality",
        "runId": "run-001",
        "capability": "quality",
        "operation": "quality.profile",
        "inputs": [{"path": "input/data.csv", "mediaType": "text/csv"}],
        "parameters": {"columns": ["score"]},
        "outputDir": "work/stages/S001-quality/runs/run-001",
        "limits": {"timeoutSeconds": 30, "maxOutputBytes": 1024},
    }


def test_worker_request_roundtrips_camel_case_aliases() -> None:
    payload = valid_request_payload()

    request = WorkerRequest.model_validate(payload)

    assert request.schema_version == "1.0"
    assert request.task_root == "D:/tasks/20260816-smoke"
    assert request.model_dump(mode="json", by_alias=True, exclude_none=True) == {
        **payload,
        "limits": {**payload["limits"], "maxMemoryBytes": 2 * 1024**3},
    }


def test_worker_request_rejects_unknown_fields() -> None:
    payload = valid_request_payload()
    payload["unexpected"] = True

    with pytest.raises(ValidationError, match="extra_forbidden"):
        WorkerRequest.model_validate(payload)


@pytest.mark.parametrize(
    ("field", "outside_path"),
    [
        ("input", "../outside.csv"),
        ("input", "C:/secrets/data.csv"),
        ("input", "/etc/passwd"),
        ("output", "../outside"),
        ("output", "C:/outside"),
    ],
)
def test_worker_request_rejects_paths_outside_task_root(field: str, outside_path: str) -> None:
    payload = deepcopy(valid_request_payload())
    if field == "input":
        payload["inputs"] = [{"path": outside_path, "mediaType": "text/csv"}]
    else:
        payload["outputDir"] = outside_path

    with pytest.raises(ValidationError, match="CONTRACT_PATH_INVALID"):
        WorkerRequest.model_validate(payload)
