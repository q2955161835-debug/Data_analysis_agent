from __future__ import annotations

import json
from pathlib import Path

from docx import Document
import pandas as pd

from da_worker.contracts import WorkerRequest
from da_worker.runner import run


def _request(
    task_root: Path,
    *,
    parameters: dict[str, object] | None = None,
    operation: str = "survey.analyze",
) -> WorkerRequest:
    return WorkerRequest.model_validate(
        {
            "schemaVersion": "1.0",
            "taskRoot": str(task_root),
            "stageId": "S001-statistics",
            "runId": "run-001",
            "capability": "statistics",
            "operation": operation,
            "inputs": [{"path": "input/survey.csv", "mediaType": "text/csv"}],
            "parameters": parameters
            or {
                "title": "合成问卷报告",
                "likertItems": ["q1", "q2", "q3"],
                "dependentVariable": "outcome",
                "independentVariables": ["age", "q1"],
                "groupColumns": ["group"],
                "correlationColumns": ["age", "outcome"],
            },
            "outputDir": "work/stages/S001-statistics/runs/run-001",
            "limits": {"timeoutSeconds": 30, "maxOutputBytes": 5_000_000},
        }
    )


def _write_survey(task_root: Path) -> None:
    source = task_root / "input" / "survey.csv"
    source.parent.mkdir(parents=True)
    pd.DataFrame(
        {
            "group": ["A"] * 6 + ["B"] * 6,
            "q1": [1, 2, 2, 3, 4, 4, 2, 3, 3, 4, 5, 5],
            "q2": [1, 1, 2, 3, 4, 5, 1, 2, 3, 4, 5, 5],
            "q3": [1, 2, 2, 3, 3, 4, 2, 2, 3, 4, 4, 5],
            "age": [22, 25, 27, 29, 31, 34, 24, 28, 30, 35, 38, 41],
            "outcome": [49, 55, 58, 64, 72, 79, 52, 60, 66, 74, 82, 86],
        }
    ).to_csv(source, index=False)


def test_registered_survey_operation_writes_hashed_json_and_docx_artifacts(tmp_path: Path) -> None:
    _write_survey(tmp_path)

    response = run(_request(tmp_path))

    assert response.status == "ok"
    assert response.error is None
    assert response.metrics.rows_read == 12
    assert {artifact.path for artifact in response.artifacts} == {
        "work/stages/S001-statistics/runs/run-001/analysis.json",
        "work/stages/S001-statistics/runs/run-001/report.docx",
    }
    assert all(len(artifact.sha256) == 64 and artifact.bytes > 0 for artifact in response.artifacts)
    analysis_path = tmp_path / "work" / "stages" / "S001-statistics" / "runs" / "run-001" / "analysis.json"
    analysis = json.loads(analysis_path.read_text(encoding="utf-8"))
    assert {"profile", "alpha", "descriptives", "normality", "group_tests", "correlations", "regression"} <= analysis.keys()
    json.dumps(analysis, allow_nan=False)
    report = Document(analysis_path.with_name("report.docx"))
    assert report.paragraphs[0].text == "合成问卷报告"


def test_survey_operation_reports_missing_columns_without_partial_artifacts(tmp_path: Path) -> None:
    _write_survey(tmp_path)
    parameters = {"dependentVariable": "missing", "independentVariables": ["age"]}

    response = run(_request(tmp_path, parameters=parameters))

    assert response.status == "error"
    assert response.artifacts == []
    assert response.error is not None
    assert response.error.code == "SURVEY_COLUMN_MISSING"
    assert "missing" in response.error.details["columns"]
    assert not (tmp_path / "work").exists()


def test_canonical_survey_operation_preserves_existing_group_test_json_and_docx(tmp_path: Path) -> None:
    _write_survey(tmp_path)

    response = run(_request(tmp_path, operation="statistics.survey.analyze"))

    assert response.status == "ok"
    assert {Path(item.path).name for item in response.artifacts} == {"analysis.json", "report.docx"}
    output_directory = tmp_path / "work" / "stages" / "S001-statistics" / "runs" / "run-001"
    analysis = json.loads((output_directory / "analysis.json").read_text(encoding="utf-8"))
    group_test = analysis["group_tests"][0]
    assert group_test["method"] == "t 检验"
    assert {"stat", "p", "df", "effect_size", "effect_name"} <= group_test.keys()
    report = Document(output_directory / "report.docx")
    report_text = "\n".join(paragraph.text for paragraph in report.paragraphs)
    assert "独立样本 t 检验" in report_text
    assert "N/A" not in report_text


def test_registered_group_compare_writes_json_safe_result_and_worker_warnings(tmp_path: Path) -> None:
    fixture = Path(__file__).resolve().parents[4] / "tests" / "fixtures" / "data" / "statistics-groups.csv"
    source = tmp_path / "input" / "groups.csv"
    source.parent.mkdir(parents=True)
    source.write_bytes(fixture.read_bytes())
    request = WorkerRequest.model_validate(
        {
            "schemaVersion": "1.0",
            "taskRoot": str(tmp_path),
            "stageId": "S001-statistics-group",
            "runId": "run-group",
            "capability": "statistics",
            "operation": "statistics.group_compare",
            "inputs": [{"path": "input/groups.csv", "mediaType": "text/csv"}],
            "parameters": {"dependent": "score", "group": "group", "method": "auto"},
            "outputDir": "work/stages/S001-statistics-group/runs/run-group",
            "limits": {"timeoutSeconds": 30, "maxOutputBytes": 1_000_000},
        }
    )

    response = run(request)

    assert response.status == "ok"
    assert response.metrics.rows_read == 24
    assert response.artifacts[0].media_type == "application/vnd.da.statistics+json"
    result = json.loads((tmp_path / response.artifacts[0].path).read_text(encoding="utf-8"))
    assert result["method"] in {"anova", "kruskal"}
    assert "selectionReason" in result and "assumptions" in result
    assert all(item["code"] in {warning.code for warning in response.warnings} for item in result["warnings"])
    json.dumps(result, allow_nan=False)
    assert (tmp_path / "work" / "provenance" / "artifacts.jsonl").exists()
