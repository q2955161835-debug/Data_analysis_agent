from __future__ import annotations

import re

from .contracts import ValidationCheckResult


_CREDENTIAL = re.compile(r"(?:api[_-]?key|token|cookie|authorization)\s*[:=]\s*[^\s]+|\bsk-[A-Za-z0-9_-]{8,}\b", re.IGNORECASE)
_EMAIL_OR_PHONE = re.compile(r"\b[\w.+-]+@[\w.-]+\.[A-Za-z]{2,}\b|(?<![A-Za-z0-9_.])1[3-9]\d{9}(?![A-Za-z0-9_]|\.\d)")
_ABSOLUTE_PATH = re.compile(r"(?:\b[A-Za-z]:\\|/(?:Users|home|var|tmp)/)")


def validate_privacy(text_by_path: dict[str, str]) -> list[ValidationCheckResult]:
    checks: list[ValidationCheckResult] = []
    for artifact_path, text in text_by_path.items():
        if _CREDENTIAL.search(text):
            checks.append(ValidationCheckResult(id=f"privacy:credential:{artifact_path}", status="failed", message="credential-like material was detected", evidencePaths=[artifact_path]))
        if _ABSOLUTE_PATH.search(text):
            checks.append(ValidationCheckResult(id=f"privacy:absolute-path:{artifact_path}", status="failed", message="absolute local path was detected", evidencePaths=[artifact_path]))
        if _EMAIL_OR_PHONE.search(text):
            checks.append(ValidationCheckResult(id=f"privacy:pii:{artifact_path}", status="blocked", message="possible personal information requires manual confirmation; candidate was not modified", evidencePaths=[artifact_path]))
    return checks
