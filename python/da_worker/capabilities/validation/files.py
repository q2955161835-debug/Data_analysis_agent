from __future__ import annotations

import hashlib
from pathlib import Path
import re
from typing import Any

from docx import Document
from openpyxl import load_workbook
from PIL import Image
from pypdf import PdfReader

from .contracts import ValidationCheckResult


_SHA256 = re.compile(r"^[a-f0-9]{64}$")


def _sha256(path: Path) -> str:
    digest = hashlib.sha256(path.read_bytes()).hexdigest()
    return digest


def _path(task_root: Path, relative: str) -> Path:
    candidate = (task_root / relative.replace("\\", "/")).resolve()
    if candidate != task_root and task_root not in candidate.parents:
        raise ValueError("candidate artifact path escapes task root")
    return candidate


def _validate_readable(path: Path) -> set[str]:
    suffix = path.suffix.lower()
    fonts: set[str] = set()
    if suffix == ".xlsx":
        workbook = load_workbook(path, read_only=True)
        for sheet in workbook.worksheets:
            for row in sheet.iter_rows():
                for cell in row:
                    if cell.font.name:
                        fonts.add(cell.font.name)
        workbook.close()
    elif suffix == ".docx":
        document = Document(path)
        for paragraph in document.paragraphs:
            for run in paragraph.runs:
                if run.font.name:
                    fonts.add(run.font.name)
    elif suffix == ".pdf":
        PdfReader(path).pages
    elif suffix == ".png":
        with Image.open(path) as image:
            image.verify()
    elif suffix == ".csv":
        path.read_text(encoding="utf-8-sig")
    return fonts


def _entries(manifest: dict[str, Any]) -> list[dict[str, Any]]:
    values = manifest.get("artifacts", manifest.get("files", []))
    return [value for value in values if isinstance(value, dict)] if isinstance(values, list) else []


def validate_manifest_structure(manifest: dict[str, Any]) -> list[ValidationCheckResult]:
    is_m3 = isinstance(manifest.get("runId"), str)
    is_legacy = isinstance(manifest.get("candidateVersion"), str)
    key = "artifacts" if is_m3 else "files" if is_legacy else ""
    if not key or not isinstance(manifest.get(key), list) or not manifest[key]:
        return [ValidationCheckResult(id="manifest:structure", status="failed", message="manifest requires a non-empty M3 artifacts or legacy files list")]
    entries = manifest[key]
    for entry in entries:
        if not isinstance(entry, dict) or not isinstance(entry.get("path"), str) or not isinstance(entry.get("mediaType"), str) or not isinstance(entry.get("sha256"), str) or not _SHA256.fullmatch(entry["sha256"]) or not isinstance(entry.get("bytes"), int) or entry["bytes"] < 0:
            return [ValidationCheckResult(id="manifest:structure", status="failed", message="manifest artifact entries require path, mediaType, SHA-256, and non-negative bytes")]
    return [ValidationCheckResult(id="manifest:structure", status="passed", message=f"{key} manifest structure is valid")]


def validate_candidate_files(task_root: Path, manifest: dict[str, Any], required_fonts: list[str] | None = None) -> list[ValidationCheckResult]:
    checks: list[ValidationCheckResult] = []
    fonts: set[str] = set()
    for entry in _entries(manifest):
        relative = str(entry.get("path", ""))
        try:
            file = _path(task_root, relative)
            if not file.is_file() or file.is_symlink():
                raise ValueError("candidate artifact is missing or not a regular file")
            if _sha256(file) != entry.get("sha256") or file.stat().st_size != entry.get("bytes"):
                checks.append(ValidationCheckResult(id=f"manifest:{relative}", status="failed", message="candidate bytes or SHA-256 differ from manifest", evidencePaths=[relative]))
                continue
            checks.append(ValidationCheckResult(id=f"manifest:{relative}", status="passed", message="candidate bytes and SHA-256 match manifest", evidencePaths=[relative]))
            fonts.update(_validate_readable(file))
            checks.append(ValidationCheckResult(id=f"format:{relative}", status="passed", message="candidate artifact was read successfully", evidencePaths=[relative]))
        except Exception as exc:
            checks.append(ValidationCheckResult(id=f"format:{relative}", status="failed", message=f"candidate artifact is unreadable: {exc}", evidencePaths=[relative]))
    expected_fonts = required_fonts if required_fonts is not None else manifest.get("requiredFonts", [])
    if expected_fonts:
        missing = sorted(set(expected_fonts) - fonts)
        checks.append(ValidationCheckResult(id="fonts", status="failed" if missing else "passed", message=(f"required fonts are missing: {', '.join(missing)}" if missing else "all required fonts were found")))
    return checks
