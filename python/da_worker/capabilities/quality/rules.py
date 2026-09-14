from __future__ import annotations

import re

import pandas as pd

from .contracts import QualityRule


def missing_mask(series: pd.Series) -> pd.Series:
    text_empty = series.astype("string").str.strip().eq("").fillna(False)
    return (series.isna() | text_empty).astype(bool)


def _field(frame: pd.DataFrame, name: str) -> pd.Series:
    if name not in frame.columns:
        raise ValueError(f"QUALITY_FIELD_MISSING: {name}")
    return frame[name]


def evaluate_rule(frame: pd.DataFrame, rule: QualityRule) -> pd.Series:
    series = _field(frame, rule.field)
    missing = missing_mask(series)
    if rule.kind == "required":
        return missing
    if rule.kind == "unique":
        return (series.duplicated(keep=False) & ~missing).astype(bool)
    if rule.kind == "range":
        numeric = pd.to_numeric(series, errors="coerce")
        invalid = numeric.isna() & ~missing
        result = invalid.copy()
        if "min" in rule.args:
            result |= numeric.lt(rule.args["min"])  # type: ignore[arg-type]
        if "max" in rule.args:
            result |= numeric.gt(rule.args["max"])  # type: ignore[arg-type]
        return result.fillna(False).astype(bool)
    if rule.kind == "set":
        values = rule.args["values"]
        return (~series.isin(values) & ~missing).astype(bool)  # type: ignore[arg-type]
    if rule.kind == "regex":
        pattern = re.compile(str(rule.args["pattern"]))
        matches = series.astype("string").str.fullmatch(pattern).fillna(False)
        return (~matches & ~missing).astype(bool)
    start = _field(frame, str(rule.args["startField"]))
    start_dates = pd.to_datetime(start, errors="coerce", format="mixed")
    end_dates = pd.to_datetime(series, errors="coerce", format="mixed")
    missing_pair = missing_mask(start) | missing
    invalid = (start_dates.isna() | end_dates.isna()) & ~missing_pair
    reversed_order = end_dates.lt(start_dates).fillna(False)
    return (invalid | reversed_order).astype(bool)
