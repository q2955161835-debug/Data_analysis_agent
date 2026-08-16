from __future__ import annotations

import hashlib
import json
from pathlib import Path
from typing import Any

import pandas as pd

from .contracts import ValidationCheckResult


def _sha256(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as stream:
        for chunk in iter(lambda: stream.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def _resolve(task_root: Path, relative: str) -> Path:
    candidate = (task_root / relative.replace("\\", "/")).resolve()
    if candidate != task_root and task_root not in candidate.parents:
        raise ValueError("source path escapes task root")
    return candidate


def _json_pointer(payload: Any, locator: str) -> Any:
    if locator == "":
        return payload
    current = payload
    for part in locator.removeprefix("/").split("/"):
        token = part.replace("~1", "/").replace("~0", "~")
        current = current[int(token)] if isinstance(current, list) else current[token]
    return current


def _recompute(path: Path, locator: str) -> Any:
    if locator.startswith("csv:"):
        frame = pd.read_csv(path) if path.suffix.lower() == ".csv" else pd.read_excel(path)
        instruction = locator.split(":")
        if instruction == ["csv", "count"]:
            return int(len(frame))
        if len(instruction) == 3 and instruction[1] == "sum" and instruction[2] in frame.columns:
            return float(pd.to_numeric(frame[instruction[2]], errors="raise").sum())
        raise ValueError("unsupported tabular claim locator")
    return _json_pointer(json.loads(path.read_text(encoding="utf-8-sig")), locator)


def _matches(actual: Any, expected: Any, rounding: str | None) -> bool:
    if isinstance(actual, bool) or isinstance(expected, bool):
        return actual == expected
    if isinstance(actual, (int, float)) and isinstance(expected, (int, float)):
        digits = int(rounding) if rounding is not None and rounding.isdigit() else 9
        return round(float(actual), digits) == round(float(expected), digits)
    return actual == expected


def validate_numeric_claims(task_root: Path, claims: list[dict[str, object]]) -> list[ValidationCheckResult]:
    checks: list[ValidationCheckResult] = []
    for claim in claims:
        claim_id = str(claim.get("claimId", "unknown"))
        source_artifact = str(claim.get("sourceArtifact", ""))
        locator = str(claim.get("locator", ""))
        source = _resolve(task_root, source_artifact)
        try:
            if not source.is_file() or _sha256(source) != claim.get("sourceSha256"):
                raise ValueError("source artifact is missing or changed")
            actual = _recompute(source, locator)
            expected = claim.get("value")
            if not _matches(actual, expected, claim.get("rounding") if isinstance(claim.get("rounding"), str) else None):
                checks.append(ValidationCheckResult(
                    id=f"numeric:{claim_id}", status="failed",
                    message=f"independent recomputation expected {expected!r}, got {actual!r}",
                    evidencePaths=[source_artifact],
                ))
            else:
                checks.append(ValidationCheckResult(
                    id=f"numeric:{claim_id}", status="passed",
                    message="independent recomputation matched the declared claim",
                    evidencePaths=[source_artifact],
                ))
        except (OSError, KeyError, IndexError, TypeError, ValueError, json.JSONDecodeError) as exc:
            checks.append(ValidationCheckResult(
                id=f"numeric:{claim_id}", status="failed",
                message=f"could not independently recompute claim: {exc}", evidencePaths=[source_artifact],
            ))
    return checks
