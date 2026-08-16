from __future__ import annotations

import hashlib
import json
from pathlib import Path

from da_worker.capabilities.validation.files import validate_candidate_files


def _hash(value: bytes) -> str:
    return hashlib.sha256(value).hexdigest()


def test_file_validation_detects_tampered_and_corrupt_candidate_files(tmp_path: Path) -> None:
    candidate = tmp_path / "output" / "candidate" / "run-1"
    candidate.mkdir(parents=True)
    report = candidate / "report.csv"
    report.write_text("amount\n10\n", encoding="utf-8")
    corrupt = candidate / "workbook.xlsx"
    corrupt.write_bytes(b"not a workbook")
    manifest = {
        "schemaVersion": "1.0",
        "runId": "run-1",
        "artifacts": [
            {"path": "output/candidate/run-1/report.csv", "mediaType": "text/csv", "sha256": _hash(b"original"), "bytes": 8},
            {"path": "output/candidate/run-1/workbook.xlsx", "mediaType": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", "sha256": _hash(corrupt.read_bytes()), "bytes": corrupt.stat().st_size},
        ],
    }

    checks = validate_candidate_files(tmp_path, manifest)

    assert {check.id for check in checks if check.status == "failed"} >= {"manifest:output/candidate/run-1/report.csv", "format:output/candidate/run-1/workbook.xlsx"}


def test_file_validation_reports_required_font_absence(tmp_path: Path) -> None:
    candidate = tmp_path / "output" / "candidate" / "run-1"
    candidate.mkdir(parents=True)
    report = candidate / "report.txt"
    report.write_text("plain text", encoding="utf-8")
    manifest = {
        "schemaVersion": "1.0", "runId": "run-1", "requiredFonts": ["Missing Font"],
        "artifacts": [{"path": "output/candidate/run-1/report.txt", "mediaType": "text/plain", "sha256": _hash(report.read_bytes()), "bytes": report.stat().st_size}],
    }

    checks = validate_candidate_files(tmp_path, manifest)

    assert any(check.id == "fonts" and check.status == "failed" for check in checks)
