from __future__ import annotations

import json
from pathlib import Path

from da_worker.contracts import WorkerRequest
from da_worker.runner import run


FIXTURE_ROOT = Path(__file__).resolve().parents[3] / "tests" / "fixtures" / "e2e" / "plugin-golden-task"


def _request(task_root: Path, *, stage_id: str, run_id: str, capability: str, operation: str, inputs: list[dict[str, str]], parameters: dict[str, object], output_dir: str) -> WorkerRequest:
    return WorkerRequest.model_validate(
        {
            "schemaVersion": "1.0",
            "taskRoot": str(task_root),
            "stageId": stage_id,
            "runId": run_id,
            "capability": capability,
            "operation": operation,
            "inputs": inputs,
            "parameters": parameters,
            "outputDir": output_dir,
            "limits": {"timeoutSeconds": 30, "maxOutputBytes": 20_000_000},
        }
    )


def test_plugin_golden_worker_generates_candidate_then_independently_validates_shared_fixture(tmp_path: Path) -> None:
    requirement = json.loads((FIXTURE_ROOT / "requirement.json").read_text(encoding="utf-8"))
    input_dir = tmp_path / "input"
    input_dir.mkdir()
    (input_dir / "metrics.csv").write_bytes((FIXTURE_ROOT / "metrics.csv").read_bytes())

    kpi = run(
        _request(
            tmp_path,
            stage_id="S001-enterprise",
            run_id="run-kpi",
            capability="enterprise",
            operation="enterprise.kpi",
            inputs=[{"path": "input/metrics.csv", "mediaType": "text/csv"}],
            parameters=requirement["kpiParameters"],
            output_dir="work/stages/S001-enterprise/runs/run-kpi",
        )
    )
    assert kpi.status == "ok", kpi.model_dump_json(by_alias=True)

    package = run(
        _request(
            tmp_path,
            stage_id="S002-delivery-package",
            run_id="run-delivery",
            capability="delivery",
            operation="delivery.package",
            inputs=[
                {"path": "work/stages/S001-enterprise/runs/run-kpi/analysis.json", "mediaType": "application/vnd.da.enterprise-analysis+json"},
                {"path": "work/stages/S001-enterprise/runs/run-kpi/metric-table.csv", "mediaType": "text/csv"},
            ],
            parameters=requirement["deliveryParameters"],
            output_dir="output/candidate/run-delivery",
        )
    )
    assert package.status == "ok", package.model_dump_json(by_alias=True)
    manifest = next(item for item in package.artifacts if item.media_type == "application/vnd.da.candidate-manifest+json")
    assert not (tmp_path / "output" / "final").exists()

    validation = run(
        _request(
            tmp_path,
            stage_id="S003-validation",
            run_id="run-delivery",
            capability="validation",
            operation="validation.verify",
            inputs=[
                {
                    "path": manifest.path,
                    "sha256": manifest.sha256,
                    "mediaType": manifest.media_type,
                }
            ],
            parameters={"planVersion": 1},
            output_dir="output/acceptance",
        )
    )
    assert validation.status == "ok", validation.model_dump_json(by_alias=True)
    result = json.loads((tmp_path / "output" / "acceptance" / "validation.json").read_text(encoding="utf-8"))
    assert result["status"] == "passed"
    assert result["candidateManifestSha256"] == manifest.sha256
