from __future__ import annotations

from datetime import datetime, timezone
import json
import re
from pathlib import Path
from typing import Any

from docx import Document
from openpyxl import load_workbook
from pypdf import PdfReader

from ...contracts import WorkerIssue, WorkerRequest, WorkerResponse
from ...errors import WorkerFailure
from ...security.hashing import sha256_bytes
from ..artifact_bundle import artifact_record, publish_directory
from .contracts import ValidationCheckResult, ValidationParameters, ValidationResult
from .files import validate_candidate_files, validate_manifest_structure
from .numeric import validate_numeric_claims
from .privacy import validate_privacy


VALIDATOR_VERSION = "0.1.0"


def _manifest(request: WorkerRequest) -> tuple[Path, str, bytes, dict[str, Any]]:
    manifests = [item for item in request.inputs if item.media_type == "application/vnd.da.candidate-manifest+json"]
    if len(manifests) != 1:
        raise WorkerFailure("VALIDATION_MANIFEST_REQUIRED", "validation requires exactly one candidate manifest input")
    task_root = Path(request.task_root).resolve(strict=True)
    path = (task_root / manifests[0].path).resolve()
    if task_root not in path.parents or not path.is_file():
        raise WorkerFailure("VALIDATION_MANIFEST_REQUIRED", "candidate manifest is missing")
    contents = path.read_bytes()
    if manifests[0].sha256 is not None and sha256_bytes(contents) != manifests[0].sha256:
        raise WorkerFailure("VALIDATION_MANIFEST_STALE", "candidate manifest differs from declared input")
    try:
        parsed = json.loads(contents)
    except json.JSONDecodeError as exc:
        raise WorkerFailure("VALIDATION_MANIFEST_INVALID", "candidate manifest is invalid JSON") from exc
    if not isinstance(parsed, dict) or parsed.get("schemaVersion") != "1.0":
        raise WorkerFailure("VALIDATION_MANIFEST_INVALID", "candidate manifest schema is invalid")
    manifest_run = parsed.get("runId") if isinstance(parsed.get("runId"), str) else parsed.get("candidateVersion")
    if manifest_run != request.run_id:
        raise WorkerFailure("VALIDATION_RUN_ID_MISMATCH", "candidate manifest does not belong to the validation run")
    return task_root, manifests[0].path, contents, parsed


def _candidate_text(task_root: Path, manifest: dict[str, Any]) -> dict[str, str]:
    values = manifest.get("artifacts", manifest.get("files", []))
    text: dict[str, str] = {}
    if not isinstance(values, list):
        return text
    for entry in values:
        if not isinstance(entry, dict) or not isinstance(entry.get("path"), str):
            continue
        path = (task_root / entry["path"]).resolve()
        if task_root not in path.parents or not path.is_file():
            continue
        try:
            suffix = path.suffix.lower()
            if suffix in {".txt", ".csv", ".json", ".md"}:
                text[entry["path"]] = path.read_text(encoding="utf-8-sig")
            elif suffix == ".xlsx":
                workbook = load_workbook(path, read_only=False, data_only=False)
                try:
                    values = [str(cell.value) for sheet in workbook.worksheets for row in sheet.iter_rows() for cell in row if cell.value is not None]
                    values.extend(str(value) for value in workbook.properties.__dict__.values() if value is not None)
                    text[entry["path"]] = "\n".join(values)
                finally:
                    workbook.close()
            elif suffix == ".docx":
                document = Document(path)
                values = [paragraph.text for paragraph in document.paragraphs]
                values.extend(cell.text for table in document.tables for row in table.rows for cell in row.cells)
                # __dict__ contains an XML object, whose repr exposes a random
                # memory address instead of the actual document metadata.
                for name in ("author", "category", "comments", "content_status", "identifier", "keywords",
                             "language", "last_modified_by", "subject", "title", "version"):
                    value = getattr(document.core_properties, name)
                    if value:
                        values.append(str(value))
                text[entry["path"]] = "\n".join(values)
            elif suffix == ".pdf":
                reader = PdfReader(path)
                values = [page.extract_text() or "" for page in reader.pages]
                values.extend(str(value) for value in (reader.metadata or {}).values() if value is not None)
                text[entry["path"]] = "\n".join(values)
        # A format check has already recorded malformed candidates; privacy extraction must not mask it.
        except Exception:
            continue
    return text


def _status(checks: list[ValidationCheckResult]) -> str:
    if any(check.status == "failed" for check in checks):
        return "failed"
    if any(check.status == "blocked" for check in checks):
        return "blocked"
    return "passed"


def validate_delivery(request: WorkerRequest) -> WorkerResponse:
    parameters = ValidationParameters.model_validate(request.parameters)
    output = request.output_dir.replace("\\", "/")
    parts = output.split("/")
    versioned = (len(parts) in (3, 4) and parts[:2] == ["output", "acceptance"]
                 and parts[2] == request.run_id
                 and all(re.fullmatch(r"[A-Za-z0-9_-][A-Za-z0-9._-]{0,127}", part) for part in parts[2:]))
    if output != "output/acceptance" and not versioned:
        raise WorkerFailure("VALIDATION_OUTPUT_DIR_INVALID", "validation output must be output/acceptance or output/acceptance/<runId>[/<attemptId>]")
    task_root, manifest_path, manifest_contents, manifest = _manifest(request)
    claims = manifest.get("claimMap", [])
    checks = validate_manifest_structure(manifest)
    if checks[0].status == "passed":
        checks.extend(validate_candidate_files(task_root, manifest, parameters.required_fonts))
    if isinstance(claims, list):
        checks.extend(validate_numeric_claims(task_root, [claim for claim in claims if isinstance(claim, dict)]))
    else:
        checks.append(ValidationCheckResult(id="numeric:claim-map", status="failed", message="claimMap must be a list"))
    privacy_text = _candidate_text(task_root, manifest)
    privacy_text[manifest_path] = manifest_contents.decode("utf-8", errors="replace")
    checks.extend(validate_privacy(privacy_text))
    result = ValidationResult(
        status=_status(checks), checks=checks, candidateManifestSha256=sha256_bytes(manifest_contents),
        planVersion=parameters.plan_version, validatorVersion=VALIDATOR_VERSION,
        validatedAt=datetime.now(timezone.utc),
    )

    def write(staging: Path) -> None:
        (staging / "validation.json").write_text(json.dumps(result.model_dump(by_alias=True, mode="json"), ensure_ascii=False, indent=2) + "\n", encoding="utf-8")

    paths = publish_directory(request, write, {"validation.json": ["validation:independent"]}, error_prefix="VALIDATION", allowed_output_prefixes=("output/acceptance",))
    status = "blocked" if result.status == "blocked" else "ok"
    warnings = [WorkerIssue(code="VALIDATION_MANUAL_CONFIRMATION_REQUIRED", message="possible personal information requires manual confirmation", retryable=False)] if status == "blocked" else []
    return WorkerResponse(schemaVersion="1.0", status=status, artifacts=[artifact_record(task_root, paths["validation.json"], "application/vnd.da.validation+json")], warnings=warnings, metrics={"elapsedMs": 0})
