from __future__ import annotations

from importlib.metadata import version
import math
from typing import Any

import numpy as np
import pandas as pd


RESULT_KEYS = {"specification", "assumptions", "diagnostics", "estimates", "warnings", "reproducibility"}


def finite(value: Any) -> float | int | str | bool | None:
    if value is None or isinstance(value, (str, bool)):
        return value
    if isinstance(value, np.generic):
        value = value.item()
    if isinstance(value, int):
        return value
    try:
        converted = float(value)
    except (TypeError, ValueError):
        return None
    return converted if math.isfinite(converted) else None


def warning(code: str, message: str) -> dict[str, object]:
    return {"code": code, "message": message, "retryable": False}


def software_versions() -> dict[str, str]:
    return {
        package: version(package)
        for package in ("linearmodels", "numpy", "pandas", "scipy", "statsmodels")
    }


def require_columns(frame: pd.DataFrame, columns: list[str]) -> None:
    missing = [column for column in columns if column not in frame.columns]
    if missing:
        raise ValueError(f"ECON_COLUMN_MISSING: {', '.join(missing)}")


def numeric_analysis_frame(
    frame: pd.DataFrame,
    numeric_columns: list[str],
    identity_columns: list[str] | None = None,
) -> tuple[pd.DataFrame, int]:
    identity_columns = identity_columns or []
    require_columns(frame, [*identity_columns, *numeric_columns])
    data = frame[[*identity_columns, *numeric_columns]].copy()
    for column in numeric_columns:
        data[column] = pd.to_numeric(data[column], errors="coerce")
    data[numeric_columns] = data[numeric_columns].replace([np.inf, -np.inf], np.nan)
    original_rows = len(data)
    data = data.dropna(subset=[*identity_columns, *numeric_columns])
    return data, original_rows - len(data)


def normalize_time_column(frame: pd.DataFrame, column: str) -> None:
    if pd.api.types.is_numeric_dtype(frame[column]) or pd.api.types.is_datetime64_any_dtype(frame[column]):
        return
    numeric = pd.to_numeric(frame[column], errors="coerce")
    if numeric.notna().all():
        frame[column] = numeric
        return
    datetimes = pd.to_datetime(frame[column], errors="coerce")
    if datetimes.notna().all():
        frame[column] = datetimes
        return
    raise ValueError("ECON_TIME_INVALID: panel time values must be numeric or date-like")


def coefficient_records(result) -> list[dict[str, object]]:
    intervals = result.conf_int()
    records: list[dict[str, object]] = []
    for name in result.params.index:
        interval = intervals.loc[name]
        records.append(
            {
                "name": str(name),
                "estimate": finite(result.params.loc[name]),
                "stdError": finite(result.std_errors.loc[name] if hasattr(result, "std_errors") else result.bse.loc[name]),
                "statistic": finite(result.tstats.loc[name] if hasattr(result, "tstats") else result.tvalues.loc[name]),
                "pValue": finite(result.pvalues.loc[name]),
                "ciLower": finite(interval.iloc[0]),
                "ciUpper": finite(interval.iloc[1]),
            }
        )
    return records


def result_contract(
    *,
    specification: dict[str, object],
    assumptions: dict[str, object],
    diagnostics: dict[str, object],
    estimates: dict[str, object],
    warnings: list[dict[str, object]],
    reproducibility: dict[str, object],
) -> dict[str, object]:
    result = {
        "specification": specification,
        "assumptions": assumptions,
        "diagnostics": diagnostics,
        "estimates": estimates,
        "warnings": warnings,
        "reproducibility": reproducibility,
    }
    assert set(result) == RESULT_KEYS
    return result
