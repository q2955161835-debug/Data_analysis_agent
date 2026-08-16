from __future__ import annotations

import hashlib
import json
from pathlib import Path

from da_worker.capabilities.validation.numeric import validate_numeric_claims


def _sha256(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


def test_numeric_validation_recomputes_csv_total_and_sample_size_independently(tmp_path: Path) -> None:
    source = tmp_path / "input" / "metrics.csv"
    source.parent.mkdir()
    source.write_text("region,revenue\nEast,10\nWest,20\n", encoding="utf-8")

    checks = validate_numeric_claims(
        tmp_path,
        [
            {
                "claimId": "revenue-total",
                "sourceArtifact": "input/metrics.csv",
                "sourceSha256": _sha256(source),
                "locator": "csv:sum:revenue",
                "value": 31,
            },
            {
                "claimId": "sample-size",
                "sourceArtifact": "input/metrics.csv",
                "sourceSha256": _sha256(source),
                "locator": "csv:count",
                "value": 2,
            },
        ],
    )

    assert [check.status for check in checks] == ["failed", "passed"]
    assert "expected 31" in checks[0].message


def test_numeric_validation_reads_json_claim_without_delivery_rendering(tmp_path: Path) -> None:
    source = tmp_path / "input" / "analysis.json"
    source.parent.mkdir()
    source.write_text(json.dumps({"sampleSize": 12}), encoding="utf-8")

    checks = validate_numeric_claims(
        tmp_path,
        [{
            "claimId": "displayed-sample-size",
            "sourceArtifact": "input/analysis.json",
            "sourceSha256": _sha256(source),
            "locator": "/sampleSize",
            "value": 12,
        }],
    )

    assert checks[0].status == "passed"
