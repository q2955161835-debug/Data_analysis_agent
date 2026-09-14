from __future__ import annotations

from typing import Any

import numpy as np
import pandas as pd

from .contracts import MetricDefinition


def _required_columns(frame: pd.DataFrame, definition: MetricDefinition) -> None:
    required = [
        definition.numerator_field,
        *definition.dimensions,
        *([definition.denominator_field] if definition.denominator_field else []),
        *([definition.time_field] if definition.time_field else []),
    ]
    missing = [column for column in required if column not in frame.columns]
    if missing:
        raise ValueError(f"ENTERPRISE_COLUMN_MISSING: {', '.join(missing)}")


def _periods(series: pd.Series, definition: MetricDefinition) -> pd.Series:
    parsed = pd.to_datetime(series, errors="coerce", utc=True)
    if not parsed.notna().any():
        raise ValueError("ENTERPRISE_TIME_INVALID: metric time field has no valid timestamps")
    local = parsed.dt.tz_convert(definition.timezone).dt.tz_localize(None)
    frequency = {
        "day": "D",
        "week": "W-MON",
        "month": "M",
        "quarter": "Q",
        "year": "Y",
    }[definition.time_grain or "month"]
    return local.dt.to_period(frequency).astype("string")


def _blank_to_missing(series: pd.Series) -> pd.Series:
    return series.replace(r"^\s*$", pd.NA, regex=True)


def _aggregate(group: pd.DataFrame, definition: MetricDefinition) -> tuple[Any, Any, Any, str, int]:
    raw_numerator = _blank_to_missing(group[definition.numerator_field])
    if definition.aggregation in {"count", "nunique"}:
        valid = raw_numerator.dropna()
        value = int(valid.count()) if definition.aggregation == "count" else int(valid.nunique())
        return value, value, None, "ok" if len(valid) else "no-data", int(len(valid))

    numerator = pd.to_numeric(raw_numerator, errors="coerce").replace([np.inf, -np.inf], np.nan)
    valid_rows = int(numerator.notna().sum())
    if definition.aggregation == "sum":
        value = numerator.sum(min_count=1)
        return value, value, None, "ok" if pd.notna(value) else "no-data", valid_rows
    if definition.aggregation == "mean":
        value = numerator.mean()
        return value, numerator.sum(min_count=1), None, "ok" if pd.notna(value) else "no-data", valid_rows

    denominator = pd.to_numeric(
        _blank_to_missing(group[definition.denominator_field or ""]),
        errors="coerce",
    ).replace([np.inf, -np.inf], np.nan)
    numerator_total = numerator.sum(min_count=1)
    denominator_total = denominator.sum(min_count=1)
    if pd.isna(numerator_total) or pd.isna(denominator_total):
        return None, numerator_total, denominator_total, "no-data", valid_rows
    if float(denominator_total) == 0:
        return None, numerator_total, denominator_total, "denominator-zero", valid_rows
    return float(numerator_total) / float(denominator_total), numerator_total, denominator_total, "ok", valid_rows


def compute_metrics(frame: pd.DataFrame, definitions: list[MetricDefinition]) -> pd.DataFrame:
    if not definitions:
        raise ValueError("ENTERPRISE_METRIC_DEFINITION_REQUIRED: at least one metric definition is required")
    records: list[dict[str, object]] = []
    for definition in definitions:
        _required_columns(frame, definition)
        data = frame.copy()
        group_columns = list(definition.dimensions)
        if definition.time_field is not None:
            data["period"] = _periods(data[definition.time_field], definition)
            group_columns.append("period")
        if group_columns:
            grouped = data.groupby(group_columns, dropna=False, sort=True, observed=True)
            groups = grouped
        else:
            groups = [((), data)]
        for key, group in groups:
            keys = key if isinstance(key, tuple) else (key,)
            dimensions = {
                column: (None if pd.isna(value) else value)
                for column, value in zip(group_columns, keys)
            }
            value, numerator, denominator, status, valid_rows = _aggregate(group, definition)
            records.append(
                {
                    "metricId": definition.id,
                    "label": definition.label,
                    "unit": definition.unit,
                    **dimensions,
                    "value": value,
                    "numerator": numerator,
                    "denominator": denominator,
                    "status": status,
                    "sourceRows": int(len(group)),
                    "validRows": valid_rows,
                }
            )
    return pd.DataFrame.from_records(records)
