from __future__ import annotations

import hashlib
import json
from pathlib import Path

from docx import Document
import pandas as pd
import pytest

from da_worker.contracts import WorkerRequest
from da_worker.runner import run


def request(root: Path, operation: str, parameters: dict, inputs: list[dict], output: str) -> WorkerRequest:
    return WorkerRequest.model_validate({"schemaVersion": "1.0", "taskRoot": str(root), "stageId": operation.replace(".", "-"),
        "runId": "categorical-report", "capability": operation.split(".")[0], "operation": operation,
        "inputs": inputs, "parameters": parameters, "outputDir": output,
        "limits": {"timeoutSeconds": 30, "maxOutputBytes": 2_000_000}})


def test_actual_worker_categorical_outputs_become_three_docx_tables_and_pass_validation(tmp_path: Path):
    source = tmp_path / "input/data.csv"
    source.parent.mkdir()
    # A numeric-coded CSV is read as text by the artifact reader. The explicit
    # numeric positive/reference values must still denote the same code values.
    frame = pd.DataFrame([{"group": group, "outcome": outcome} for group, counts in enumerate([[30, 10], [20, 40]])
                          for outcome, count in enumerate(counts) for _ in range(count)])
    frame.to_csv(source, index=False)
    original = source.read_bytes()
    inputs = [{"path": "input/data.csv", "mediaType": "text/csv", "sha256": hashlib.sha256(original).hexdigest()}]
    artifacts, sections = [], []
    for operation, params, fields, title in [
        ("statistics.frequency", {"fields": ["group"]}, ["field", "category", "count", "percent", "denominator"], "样本构成"),
        ("statistics.contingency", {"dependent": "outcome", "predictors": ["group"]}, ["field", "category", "count_0", "count_1", "statistic", "p_value"], "分类比较"),
        ("statistics.logistic", {"dependent": "outcome", "predictors": ["group"], "positive": 1, "categorical": {"group": 0}},
         ["term", "coefficient", "standard_error", "p_value", "odds_ratio", "ci_lower", "ci_upper"], "二元结局回归"),
    ]:
        response = run(request(tmp_path, operation, params, inputs, f"work/stages/{operation}"))
        assert response.status == "ok", response.error
        artifact = response.artifacts[0]
        artifacts.append({"path": artifact.path, "sha256": artifact.sha256, "mediaType": artifact.media_type})
        sections.append({"kind": "table", "title": title, "sourceArtifacts": [artifact.path], "fields": fields})
        if operation == "statistics.logistic":
            data = json.loads((tmp_path / artifact.path).read_text(encoding="utf-8"))
            assert data["rows"][1]["odds_ratio"] == pytest.approx(6)
            assert data["positive"] == "1" and data["categorical_encoding"]["group"]["reference"] == "0"
    packaged = run(request(tmp_path, "delivery.package", {"title": "分类统计报告", "language": "zh-CN", "formats": ["docx"],
        "sections": sections, "includeReproducibility": True, "planVersion": 1}, artifacts, "output/candidate/categorical-report"))
    assert packaged.status == "ok", packaged.error
    manifest = next(item for item in packaged.artifacts if item.media_type == "application/vnd.da.candidate-manifest+json")
    validation = run(request(tmp_path, "validation.verify", {"planVersion": 1},
        [{"path": manifest.path, "sha256": manifest.sha256, "mediaType": manifest.media_type}], "output/acceptance"))
    assert validation.status == "ok", validation.error
    evidence = json.loads((tmp_path / validation.artifacts[0].path).read_text(encoding="utf-8"))
    assert evidence["status"] == "passed", evidence
    document = Document(tmp_path / "output/candidate/categorical-report/report.docx")
    assert len(document.tables) == 3
    assert any(row.cells[0].text == "group[1]" and row.cells[4].text == "6" for row in document.tables[2].rows)
    assert source.read_bytes() == original
    assert not (tmp_path / "output/final").exists()


def test_non_estimable_logistic_worker_has_no_success_artifact(tmp_path: Path):
    source = tmp_path / "input/data.csv"
    source.parent.mkdir()
    source.write_text("x,y\n0,0\n0,0\n1,1\n1,1\n", encoding="utf-8")
    result = run(request(tmp_path, "statistics.logistic", {"dependent": "y", "predictors": ["x"], "positive": 1},
        [{"path": "input/data.csv", "mediaType": "text/csv"}], "work/stages/logistic"))
    assert result.status == "error" and result.error.code == "STAT_LOGISTIC_SEPARATION"
    assert result.artifacts == [] and not (tmp_path / "work/stages/logistic/statistics-result.json").exists()
