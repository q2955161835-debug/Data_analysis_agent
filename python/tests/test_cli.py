from __future__ import annotations

import json
import os
from pathlib import Path
import subprocess
import sys

from da_worker.contracts import WorkerRequest, WorkerResponse
from da_worker.runner import run


def request_payload(task_root: Path) -> dict[str, object]:
    return {
        "schemaVersion": "1.0",
        "taskRoot": str(task_root),
        "stageId": "S001-quality",
        "runId": "run-001",
        "capability": "quality",
        "operation": "quality.unknown",
        "inputs": [],
        "parameters": {"apiKey": "test-secret-must-not-appear"},
        "outputDir": "work/stages/S001-quality/runs/run-001",
        "limits": {"timeoutSeconds": 30, "maxOutputBytes": 1024},
    }


def test_unknown_operation_returns_stable_worker_error(tmp_path: Path) -> None:
    request = WorkerRequest.model_validate(request_payload(tmp_path))

    response = run(request)

    assert response.status == "error"
    assert response.error is not None
    assert response.error.code == "WORKER_OPERATION_UNSUPPORTED"
    assert response.error.retryable is False


def test_runner_rejects_handler_output_over_size_limit(tmp_path: Path) -> None:
    payload = request_payload(tmp_path)
    payload["capability"] = "test"
    payload["operation"] = "write.large"
    request = WorkerRequest.model_validate(payload)

    def oversized_handler(_: WorkerRequest) -> WorkerResponse:
        return WorkerResponse.model_validate(
            {
                "schemaVersion": "1.0",
                "status": "ok",
                "artifacts": [
                    {
                        "path": "work/stages/S001-quality/runs/run-001/result.bin",
                        "sha256": "a" * 64,
                        "bytes": 1025,
                        "createdAt": "2026-08-16T00:00:00Z",
                    }
                ],
                "warnings": [],
                "metrics": {"elapsedMs": 1},
            }
        )

    response = run(request, operations={("test", "write.large"): oversized_handler})

    assert response.status == "error"
    assert response.artifacts == []
    assert response.error is not None
    assert response.error.code == "WORKER_OUTPUT_LIMIT_EXCEEDED"


def test_cli_atomically_writes_response_and_redacts_parameters(tmp_path: Path) -> None:
    request_path = tmp_path / "request.json"
    response_path = tmp_path / "response.json"
    request_path.write_text(json.dumps(request_payload(tmp_path)), encoding="utf-8")
    response_path.write_text("stale", encoding="utf-8")
    env = os.environ.copy()
    env["PYTHONPATH"] = str(Path(__file__).resolve().parents[1])

    completed = subprocess.run(
        [
            sys.executable,
            "-m",
            "da_worker.cli",
            "run",
            "--request",
            str(request_path),
            "--response",
            str(response_path),
        ],
        check=False,
        capture_output=True,
        text=True,
        env=env,
    )

    assert completed.returncode == 0, completed.stderr
    assert completed.stdout.count("\n") == 1
    assert "test-secret-must-not-appear" not in completed.stdout
    response = WorkerResponse.model_validate_json(response_path.read_text(encoding="utf-8"))
    assert response.error is not None
    assert response.error.code == "WORKER_OPERATION_UNSUPPORTED"
    assert not list(tmp_path.glob(".response.json.*.tmp"))
