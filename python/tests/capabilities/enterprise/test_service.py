from __future__ import annotations

import json
from pathlib import Path

import pandas as pd

from da_worker.contracts import WorkerRequest
from da_worker.runner import run


def test_kpi_worker_writes_contract_table_analysis_and_provenance_without_clobber(tmp_path: Path) -> None:
    fixture_root = Path(__file__).resolve().parents[4] / "tests" / "fixtures" / "data"
    source = tmp_path / "input" / "orders.csv"
    source.parent.mkdir(parents=True)
    source.write_bytes((fixture_root / "enterprise-orders.csv").read_bytes())
    parameters = json.loads((fixture_root / "enterprise-metric-contract.json").read_text(encoding="utf-8"))
    request = WorkerRequest.model_validate(
        {
            "schemaVersion": "1.0",
            "taskRoot": str(tmp_path),
            "stageId": "S001-enterprise",
            "runId": "run-kpi",
            "capability": "enterprise",
            "operation": "enterprise.kpi",
            "inputs": [{"path": "input/orders.csv", "mediaType": "text/csv"}],
            "parameters": parameters,
            "outputDir": "work/stages/S001-enterprise/runs/run-kpi",
            "limits": {"timeoutSeconds": 30, "maxOutputBytes": 1_000_000},
        }
    )

    response = run(request)

    assert response.status == "ok"
    assert {Path(item.path).name for item in response.artifacts} == {
        "metric-contract.json", "metric-table.csv", "analysis.json",
    }
    output = tmp_path / "work" / "stages" / "S001-enterprise" / "runs" / "run-kpi"
    contract = json.loads((output / "metric-contract.json").read_text(encoding="utf-8"))
    analysis = json.loads((output / "analysis.json").read_text(encoding="utf-8"))
    table = pd.read_csv(output / "metric-table.csv")
    json.dumps({"contract": contract, "analysis": analysis}, allow_nan=False)
    assert not table.empty
    assert {item["kind"] for item in analysis["explanations"]} == {"observed", "inference", "assumption"}
    assert (tmp_path / "work" / "provenance" / "artifacts.jsonl").exists()

    repeated = run(request)
    assert repeated.status == "error"
    assert repeated.error is not None and repeated.error.code == "WORKER_OUTPUT_EXISTS"
