from __future__ import annotations

from da_worker.capabilities.validation.privacy import validate_privacy


def test_privacy_validation_fails_credentials_and_absolute_local_paths() -> None:
    checks = validate_privacy({"report.txt": "api_key=secret-value\nC:\\Users\\analyst\\private.csv"})

    assert {check.id for check in checks if check.status == "failed"} == {"privacy:credential:report.txt", "privacy:absolute-path:report.txt"}


def test_privacy_validation_blocks_possible_personal_information_without_rewriting() -> None:
    original = "Contact a@example.com or 13800138000"

    checks = validate_privacy({"report.txt": original})

    assert len(checks) == 1
    assert checks[0].status == "blocked"
    assert "manual confirmation" in checks[0].message
    assert original == "Contact a@example.com or 13800138000"
