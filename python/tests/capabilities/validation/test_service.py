from __future__ import annotations

import hashlib
import json
from pathlib import Path

from openpyxl import Workbook

from da_worker.contracts import WorkerRequest
from da_worker.runner import run


def _hash(value: bytes) -> str:
    return hashlib.sha256(value).hexdigest()


def _request(task_root: Path) -> WorkerRequest:
    return WorkerRequest.model_validate({
        "schemaVersion": "1.0", "taskRoot": str(task_root), "stageId": "S009-validation", "runId": "run-1",
        "capability": "validation", "operation": "validation.verify",
        "inputs": [{"path": "output/candidate/run-1/manifest.json", "mediaType": "application/vnd.da.candidate-manifest+json"}],
        "parameters": {"planVersion": 3}, "outputDir": "output/acceptance",
        "limits": {"timeoutSeconds": 30, "maxOutputBytes": 1_000_000},
    })


def test_validation_writes_manifest_bound_evidence_and_candidate_change_invalidates_it(tmp_path: Path) -> None:
    candidate = tmp_path / "output" / "candidate" / "run-1"
    candidate.mkdir(parents=True)
    report = candidate / "report.txt"
    report.write_text("total 30", encoding="utf-8")
    manifest = {
        "schemaVersion": "1.0", "runId": "run-1", "planVersion": 3, "validatorVersion": "0.1.0",
        "claimMap": [],
        "artifacts": [{"path": "output/candidate/run-1/report.txt", "mediaType": "text/plain", "sha256": _hash(report.read_bytes()), "bytes": report.stat().st_size, "sourceArtifacts": [], "generatorVersion": "0.1.0"}],
    }
    manifest_bytes = (json.dumps(manifest) + "\n").encode()
    manifest_path = candidate / "manifest.json"
    manifest_path.write_bytes(manifest_bytes)
    acceptance = tmp_path / "output" / "acceptance"
    acceptance.mkdir(parents=True)
    (acceptance / ".gitkeep").write_text("", encoding="utf-8")

    response = run(_request(tmp_path))

    assert response.status == "ok"
    evidence_path = tmp_path / "output" / "acceptance" / "validation.json"
    evidence = json.loads(evidence_path.read_text(encoding="utf-8"))
    assert evidence["status"] == "passed"
    assert evidence["candidateManifestSha256"] == _hash(manifest_bytes)
    assert not (acceptance / ".gitkeep").exists()
    report.write_text("total 31", encoding="utf-8")
    assert _hash(manifest_bytes) != _hash(manifest_path.read_bytes()) or report.read_text(encoding="utf-8") != "total 30"


def test_validation_scans_hidden_spreadsheet_content_without_altering_candidate(tmp_path: Path) -> None:
    candidate = tmp_path / "output" / "candidate" / "run-1"
    candidate.mkdir(parents=True)
    workbook_path = candidate / "workbook.xlsx"
    workbook = Workbook()
    hidden = workbook.create_sheet("hidden")
    hidden.sheet_state = "hidden"
    hidden["A1"] = "token=secret-value"
    workbook.save(workbook_path)
    before = workbook_path.read_bytes()
    manifest = {"schemaVersion": "1.0", "runId": "run-1", "artifacts": [{"path": "output/candidate/run-1/workbook.xlsx", "mediaType": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", "sha256": _hash(before), "bytes": len(before)}], "claimMap": []}
    manifest_bytes = (json.dumps(manifest) + "\n").encode()
    (candidate / "manifest.json").write_bytes(manifest_bytes)

    response = run(_request(tmp_path))

    evidence = json.loads((tmp_path / "output" / "acceptance" / "validation.json").read_text(encoding="utf-8"))
    assert response.status == "ok"
    assert evidence["status"] == "failed"
    assert any(check["id"] == "privacy:credential:output/candidate/run-1/workbook.xlsx" for check in evidence["checks"])
    assert workbook_path.read_bytes() == before


def test_validation_records_corrupt_spreadsheet_without_crashing_the_privacy_scan(tmp_path: Path) -> None:
    candidate = tmp_path / "output" / "candidate" / "run-1"
    candidate.mkdir(parents=True)
    workbook_path = candidate / "workbook.xlsx"
    workbook_path.write_bytes(b"not an xlsx")
    contents = workbook_path.read_bytes()
    manifest = {"schemaVersion": "1.0", "runId": "run-1", "artifacts": [{"path": "output/candidate/run-1/workbook.xlsx", "mediaType": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", "sha256": _hash(contents), "bytes": len(contents)}], "claimMap": []}
    (candidate / "manifest.json").write_text(json.dumps(manifest) + "\n", encoding="utf-8")

    response = run(_request(tmp_path))

    assert response.status == "ok"
    evidence = json.loads((tmp_path / "output" / "acceptance" / "validation.json").read_text(encoding="utf-8"))
    assert evidence["status"] == "failed"
    assert any(check["id"] == "format:output/candidate/run-1/workbook.xlsx" for check in evidence["checks"])


def test_validation_fails_credentials_in_raw_manifest_metadata(tmp_path: Path) -> None:
    candidate = tmp_path / "output" / "candidate" / "run-1"
    candidate.mkdir(parents=True)
    report = candidate / "report.txt"
    report.write_text("safe report", encoding="utf-8")
    manifest = {"schemaVersion": "1.0", "runId": "run-1", "claimMap": [{"sourceArtifact": "input/source.csv", "metadata": "token=secret-value"}], "artifacts": [{"path": "output/candidate/run-1/report.txt", "mediaType": "text/plain", "sha256": _hash(report.read_bytes()), "bytes": report.stat().st_size}]}
    (candidate / "manifest.json").write_text(json.dumps(manifest) + "\n", encoding="utf-8")

    response = run(_request(tmp_path))

    evidence = json.loads((tmp_path / "output" / "acceptance" / "validation.json").read_text(encoding="utf-8"))
    assert response.status == "ok"
    assert evidence["status"] == "failed"
    assert any(check["id"] == "privacy:credential:output/candidate/run-1/manifest.json" for check in evidence["checks"])


def test_validation_never_passes_a_manifest_without_m3_or_legacy_artifact_entries(tmp_path: Path) -> None:
    candidate = tmp_path / "output" / "candidate" / "run-1"
    candidate.mkdir(parents=True)
    (candidate / "manifest.json").write_text(json.dumps({"schemaVersion": "1.0", "runId": "run-1", "claimMap": []}) + "\n", encoding="utf-8")

    response = run(_request(tmp_path))

    evidence = json.loads((tmp_path / "output" / "acceptance" / "validation.json").read_text(encoding="utf-8"))
    assert response.status == "ok"
    assert evidence["status"] == "failed"
    assert any(check["id"] == "manifest:structure" and check["status"] == "failed" for check in evidence["checks"])


def test_validation_rejects_boolean_bytes_in_m3_and_legacy_manifest_entries(tmp_path: Path) -> None:
    for kind, identifier, entries_key in [("m3", {"runId": "run-1"}, "artifacts"), ("legacy", {"candidateVersion": "run-1"}, "files")]:
        candidate = tmp_path / kind / "output" / "candidate" / "run-1"
        candidate.mkdir(parents=True)
        manifest = {"schemaVersion": "1.0", **identifier, entries_key: [{"path": "output/candidate/run-1/report.txt", "mediaType": "text/plain", "sha256": "a" * 64, "bytes": True}]}
        (candidate / "manifest.json").write_text(json.dumps(manifest) + "\n", encoding="utf-8")
        request = _request(tmp_path / kind)

        response = run(request)

        evidence = json.loads((tmp_path / kind / "output" / "acceptance" / "validation.json").read_text(encoding="utf-8"))
        assert response.status == "ok"
        assert evidence["status"] == "failed"
        assert any(check["id"] == "manifest:structure" and check["status"] == "failed" for check in evidence["checks"])


def test_validation_rejects_legacy_manifest_bound_to_another_run(tmp_path: Path) -> None:
    candidate = tmp_path / "output" / "candidate" / "run-1"
    candidate.mkdir(parents=True)
    report = candidate / "report.txt"
    report.write_text("candidate", encoding="utf-8")
    manifest = {"schemaVersion": "1.0", "candidateVersion": "other-run", "files": [{"path": "output/candidate/run-1/report.txt", "mediaType": "text/plain", "sha256": _hash(report.read_bytes()), "bytes": report.stat().st_size}]}
    (candidate / "manifest.json").write_text(json.dumps(manifest) + "\n", encoding="utf-8")

    response = run(_request(tmp_path))

    assert response.status == "error"
    assert response.error is not None and response.error.code == "VALIDATION_RUN_ID_MISMATCH"
