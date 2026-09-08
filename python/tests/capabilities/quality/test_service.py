from __future__ import annotations

import hashlib
import json
from pathlib import Path

import pytest

from da_worker.capabilities.quality.service import reconcile_cleaning_artifacts, run_clean, run_profile
from da_worker.contracts import WorkerRequest
from da_worker.errors import WorkerFailure


FIXTURE = Path(__file__).resolve().parents[4] / "tests" / "fixtures" / "data" / "quality-problems.csv"


def _prepare(tmp_path: Path) -> str:
    path = tmp_path / "input" / "quality-problems.csv"
    path.parent.mkdir()
    path.write_bytes(FIXTURE.read_bytes())
    return hashlib.sha256(path.read_bytes()).hexdigest()


def _request(tmp_path: Path, operation: str, parameters: dict[str, object], run_id: str) -> WorkerRequest:
    return WorkerRequest.model_validate(
        {
            "schemaVersion": "1.0",
            "taskRoot": str(tmp_path),
            "stageId": f"S001-{operation.replace('.', '-')}",
            "runId": run_id,
            "capability": "quality",
            "operation": operation,
            "inputs": [{"path": "input/quality-problems.csv", "mediaType": "text/csv"}],
            "parameters": parameters,
            "outputDir": f"work/stages/S001-{operation.replace('.', '-')}/runs/{run_id}",
            "limits": {"timeoutSeconds": 30, "maxOutputBytes": 2_000_000},
        }
    )


def _fields() -> list[dict[str, object]]:
    return [
        {"name": "id", "logical_type": "identifier", "nullable": False},
        {"name": "name", "logical_type": "text", "nullable": False},
        {"name": "category", "logical_type": "category", "nullable": False},
        {"name": "amount", "logical_type": "number", "nullable": False},
        {"name": "start_date", "logical_type": "date", "nullable": False},
        {"name": "end_date", "logical_type": "date", "nullable": False},
    ]


def test_profile_service_writes_a_hashed_report_without_touching_input(tmp_path: Path) -> None:
    before = _prepare(tmp_path)
    request = _request(
        tmp_path,
        "quality.profile",
        {"fields": _fields(), "rules": [{"field": "id", "kind": "unique"}]},
        "run-profile",
    )

    response = run_profile(request)

    assert response.status == "ok"
    assert response.metrics.rows_read == 7
    assert [artifact.path for artifact in response.artifacts] == [f"{request.output_dir}/quality-report.json"]
    report = json.loads((tmp_path / response.artifacts[0].path).read_text(encoding="utf-8"))
    assert report["rules"][0]["violations"]["count"] == 2
    assert hashlib.sha256((tmp_path / "input" / "quality-problems.csv").read_bytes()).hexdigest() == before
    with pytest.raises(WorkerFailure) as exc_info:
        run_profile(request)
    assert exc_info.value.code == "WORKER_OUTPUT_EXISTS"


def test_profile_can_explicitly_discover_unknown_spreadsheet_fields_without_changing_input(tmp_path: Path) -> None:
    import pandas as pd

    target = tmp_path / "input" / "unknown.xlsx"
    target.parent.mkdir()
    pd.DataFrame({"record_id": ["001", "002"], "amount": [2.5, 7.5]}).to_excel(target, index=False)
    before = hashlib.sha256(target.read_bytes()).hexdigest()
    request = _request(tmp_path, "quality.profile", {"inferFields": True}, "run-inferred")
    request.inputs[0].path = "input/unknown.xlsx"
    request.inputs[0].media_type = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
    response = run_profile(request)
    report = json.loads((tmp_path / response.artifacts[0].path).read_text(encoding="utf-8"))
    assert report["schemaSource"] == "inferred"
    assert report["schemaDrift"]["baselineAvailable"] is False
    assert [(field["field"], field["logicalType"]) for field in report["fields"]] == [("record_id", "identifier"), ("amount", "number")]
    assert response.warnings[0].code == "QUALITY_SCHEMA_INFERRED"
    assert hashlib.sha256(target.read_bytes()).hexdigest() == before


@pytest.mark.parametrize("parameters", [{}, {"fields": []}, {"inferFields": True, "fields": _fields()}])
def test_profile_requires_an_unambiguous_explicit_schema_mode(tmp_path: Path, parameters: dict) -> None:
    _prepare(tmp_path)
    with pytest.raises(WorkerFailure) as error:
        run_profile(_request(tmp_path, "quality.profile", parameters, "invalid-schema-mode"))
    assert error.value.code == "QUALITY_PARAMETERS_INVALID"


def test_clean_service_requires_approval_for_impute_and_deletion(tmp_path: Path) -> None:
    _prepare(tmp_path)
    for action in [
        {"kind": "impute", "fields": ["name"], "args": {"value": "unknown"}},
        {"kind": "drop_exact_duplicates", "fields": []},
    ]:
        request = _request(tmp_path, "quality.clean", {"actions": [action]}, f"denied-{action['kind']}")
        with pytest.raises(WorkerFailure) as exc_info:
            run_clean(request)
        assert exc_info.value.code == "QUALITY_APPROVAL_REQUIRED"


def test_clean_service_writes_cleaned_data_and_jsonl_audit_with_row_reconciliation(tmp_path: Path) -> None:
    before = _prepare(tmp_path)
    request = _request(
        tmp_path,
        "quality.clean",
        {
            "approvalRef": "approval:task-001:clean-001",
            "actions": [
                {"kind": "trim_text", "fields": ["name"]},
                {"kind": "impute", "fields": ["name"], "args": {"value": "unknown"}},
                {"kind": "drop_exact_duplicates", "fields": []},
            ],
        },
        "run-clean",
    )

    response = run_clean(request)

    assert response.status == "ok"
    assert response.metrics.rows_read == 7
    assert response.metrics.rows_written == 6
    assert {Path(item.path).name for item in response.artifacts} == {"cleaned.csv", "cleaning-log.jsonl"}
    audit_path = next(tmp_path / item.path for item in response.artifacts if item.path.endswith("cleaning-log.jsonl"))
    logs = [json.loads(line) for line in audit_path.read_text(encoding="utf-8").splitlines()]
    assert logs[-1]["rowsBefore"] == 7
    assert logs[-1]["rowsAfter"] == 6
    assert "approvalRef" not in json.dumps(logs)
    assert hashlib.sha256((tmp_path / "input" / "quality-problems.csv").read_bytes()).hexdigest() == before


def test_clean_service_rolls_back_owned_outputs_when_provenance_fails(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    _prepare(tmp_path)
    request = _request(
        tmp_path,
        "quality.clean",
        {"actions": [{"kind": "trim_text", "fields": ["name"]}]},
        "run-provenance-failure",
    )

    def fail_provenance(*_args: object, **_kwargs: object) -> None:
        raise OSError("ledger unavailable")

    monkeypatch.setattr("da_worker.capabilities.artifact_bundle.append_provenance_batch", fail_provenance)

    with pytest.raises(OSError, match="ledger unavailable"):
        run_clean(request)

    assert not (tmp_path / request.output_dir).exists()


def test_persisted_cleaning_reconciliation_rejects_row_or_hash_mismatch(tmp_path: Path) -> None:
    cleaned = tmp_path / "cleaned.csv"
    audit = tmp_path / "cleaning-log.jsonl"
    cleaned.write_text("id\n001\n002\n", encoding="utf-8")
    log = {
        "sequence": 1,
        "kind": "trim_text",
        "fields": ["id"],
        "args": {},
        "affectedRows": 0,
        "rowsBefore": 1,
        "rowsAfter": 1,
        "inputSha256": "a" * 64,
        "outputSha256": "b" * 64,
    }
    audit.write_text(json.dumps(log) + "\n", encoding="utf-8")

    with pytest.raises(WorkerFailure) as exc_info:
        reconcile_cleaning_artifacts(cleaned, audit, [log])

    assert exc_info.value.code == "QUALITY_ROW_RECONCILIATION_FAILED"
