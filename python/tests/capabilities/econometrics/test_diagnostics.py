from __future__ import annotations

import json
from pathlib import Path

from da_worker.contracts import WorkerRequest
from da_worker.runner import run


def test_registered_panel_operation_writes_json_safe_provenance_artifact(tmp_path: Path) -> None:
    fixture = Path(__file__).resolve().parents[4] / "tests" / "fixtures" / "data" / "panel-synthetic.csv"
    source = tmp_path / "input" / "panel.csv"
    source.parent.mkdir(parents=True)
    source.write_bytes(fixture.read_bytes())
    request = WorkerRequest.model_validate(
        {
            "schemaVersion": "1.0",
            "taskRoot": str(tmp_path),
            "stageId": "S001-econometrics",
            "runId": "run-panel",
            "capability": "econometrics",
            "operation": "econometrics.panel",
            "inputs": [{"path": "input/panel.csv", "mediaType": "text/csv"}],
            "parameters": {
                "dependent": "y",
                "predictors": ["x"],
                "entity": "entity",
                "time": "time",
                "effects": "entity",
                "covariance": "cluster-entity",
            },
            "outputDir": "work/stages/S001-econometrics/runs/run-panel",
            "limits": {"timeoutSeconds": 30, "maxOutputBytes": 1_000_000},
        }
    )

    response = run(request)

    assert response.status == "ok"
    assert response.artifacts[0].media_type == "application/vnd.da.econometrics+json"
    result_path = tmp_path / response.artifacts[0].path
    result = json.loads(result_path.read_text(encoding="utf-8"))
    json.dumps(result, allow_nan=False)
    assert set(result) == {"specification", "assumptions", "diagnostics", "estimates", "warnings", "reproducibility"}
    assert (tmp_path / "work" / "provenance" / "artifacts.jsonl").exists()

    repeated = run(request)
    assert repeated.status == "error"
    assert repeated.error is not None and repeated.error.code == "WORKER_OUTPUT_EXISTS"
