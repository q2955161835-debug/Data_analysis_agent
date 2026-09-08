from __future__ import annotations

from io import BytesIO
from pathlib import Path

import pandas as pd

from ..security.xlsx_preflight import XlsxPreflightError, preflight_xlsx


MAX_SOURCE_BYTES = 50 * 1024 * 1024
MAX_XLSX_UNCOMPRESSED_BYTES = 100 * 1024 * 1024
SUPPORTED_SUFFIXES = {".csv", ".xlsx"}


class TabularInputError(ValueError):
    def __init__(self, code: str, message: str):
        self.code = code
        super().__init__(f"{code}: {message}")


def load_dataframe(path: Path, *, sheet: str | int | None = None, preserve_text: bool = False) -> pd.DataFrame:
    """Read a bounded CSV/XLSX file after format-specific preflight checks."""
    suffix = path.suffix.lower()
    if suffix not in SUPPORTED_SUFFIXES:
        raise TabularInputError("TABULAR_FORMAT_UNSUPPORTED", "only CSV and XLSX inputs are supported")
    if path.stat().st_size > MAX_SOURCE_BYTES:
        raise TabularInputError("TABULAR_SIZE_EXCEEDED", "input file exceeds the compressed/source size limit")
    source = path.read_bytes()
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
