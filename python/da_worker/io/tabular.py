from __future__ import annotations

from io import BytesIO
from pathlib import Path

import pandas as pd

from ..security.xlsx_preflight import XlsxPreflightError, preflight_xlsx
from ..security.hashing import sha256_bytes


MAX_SOURCE_BYTES = 50 * 1024 * 1024
MAX_XLSX_UNCOMPRESSED_BYTES = 100 * 1024 * 1024
SUPPORTED_SUFFIXES = {".csv", ".xlsx"}


class TabularInputError(ValueError):
    def __init__(self, code: str, message: str):
        self.code = code
        super().__init__(f"{code}: {message}")


def read_source_bytes(path: Path, *, expected_sha256: str | None = None) -> bytes:
    """Read and verify one bounded byte snapshot before any parser sees it."""
    if path.stat().st_size > MAX_SOURCE_BYTES:
        raise TabularInputError("TABULAR_SIZE_EXCEEDED", "input file exceeds the compressed/source size limit")
    with path.open("rb") as stream:
        source = stream.read(MAX_SOURCE_BYTES + 1)
    if len(source) > MAX_SOURCE_BYTES:
        raise TabularInputError("TABULAR_SIZE_EXCEEDED", "input file exceeds the compressed/source size limit")
    if expected_sha256 is not None and sha256_bytes(source) != expected_sha256:
        raise TabularInputError("TABULAR_INPUT_HASH_MISMATCH", "input does not match its declared SHA-256")
    return source


def load_dataframe(path: Path, *, sheet: str | int | None = None, preserve_text: bool = False,
                   expected_sha256: str | None = None) -> pd.DataFrame:
    """Read a bounded CSV/XLSX file after format-specific preflight checks."""
    if path.suffix.lower() not in SUPPORTED_SUFFIXES:
        raise TabularInputError("TABULAR_FORMAT_UNSUPPORTED", "only CSV and XLSX inputs are supported")
    return load_dataframe_bytes(read_source_bytes(path, expected_sha256=expected_sha256),
                                suffix=path.suffix.lower(), sheet=sheet, preserve_text=preserve_text)


def load_dataframe_bytes(source: bytes, *, suffix: str, sheet: str | int | None = None,
                         preserve_text: bool = False) -> pd.DataFrame:
    if suffix not in SUPPORTED_SUFFIXES:
        raise TabularInputError("TABULAR_FORMAT_UNSUPPORTED", "only CSV and XLSX inputs are supported")
    if len(source) > MAX_SOURCE_BYTES:
        raise TabularInputError("TABULAR_SIZE_EXCEEDED", "input file exceeds the compressed/source size limit")

    try:
        if suffix == ".xlsx":
            preflight_xlsx(source, max_uncompressed_bytes=MAX_XLSX_UNCOMPRESSED_BYTES)
            return pd.read_excel(BytesIO(source), engine="openpyxl", sheet_name=0 if sheet is None else sheet, dtype=object if preserve_text else None)
        if sheet is not None:
            raise TabularInputError("TABULAR_SHEET_UNSUPPORTED", "CSV inputs do not have worksheets")
        try:
            return pd.read_csv(BytesIO(source), encoding="utf-8-sig")
        except UnicodeDecodeError:
            return pd.read_csv(BytesIO(source), encoding="gbk")
    except TabularInputError:
        raise
    except XlsxPreflightError as exc:
        raise TabularInputError(exc.code, str(exc)) from exc
    except (MemoryError, OSError):
        raise
    except Exception as exc:
        raise TabularInputError("TABULAR_PARSE_FAILED", "input file could not be parsed") from exc
