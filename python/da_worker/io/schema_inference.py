from __future__ import annotations

from decimal import Decimal, InvalidOperation
import re

import pandas as pd
from pandas.api import types as pandas_types

from ..capabilities.quality.contracts import FieldSpec, LogicalType


_INTEGER = re.compile(r"^[+-]?\d+$")
_NUMBER = re.compile(r"^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$")
_DATE = re.compile(r"^\d{4}-\d{2}-\d{2}$")
_DATETIME = re.compile(r"^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?$")
_IDENTIFIER_TOKENS = {"id", "identifier", "uuid", "key"}
_CATEGORY_TOKENS = {"category", "group", "status", "type", "segment", "level", "grade", "class"}
_JS_SAFE_INTEGER = 9_007_199_254_740_991


class SchemaInferenceError(ValueError):
    def __init__(self, code: str, message: str):
        self.code = code
        super().__init__(f"{code}: {message}")


def _tokens(name: str) -> set[str]:
    return {token for token in re.split(r"[^a-z0-9]+", name.lower()) if token}


def _values(series: pd.Series) -> list[object]:
    return [value for value in series.tolist() if not pd.isna(value) and str(value).strip() != ""]


def _all_match(values: list[str], pattern: re.Pattern[str]) -> bool:
    return bool(values) and all(pattern.fullmatch(value) is not None for value in values)


def _infer_string(name: str, values: list[str]) -> LogicalType:
    tokens = _tokens(name)
    identifier_signal = bool(tokens & _IDENTIFIER_TOKENS) or name.lower().endswith("_id")
    category_signal = bool(tokens & _CATEGORY_TOKENS)
    normalized = [value.strip() for value in values]
    lowered = {value.lower() for value in normalized}

    if identifier_signal:
        return "identifier"
    if category_signal:
        return "category"
    if lowered and lowered <= {"true", "false"}:
        return "boolean"
    if _all_match(normalized, _DATETIME):
        return "datetime"
    if _all_match(normalized, _DATE):
        return "date"
    if _all_match(normalized, _INTEGER):
        integers = [int(value) for value in normalized]
        unsigned = [value.lstrip("+-") for value in normalized]
        if any(len(value) > 1 and value.startswith("0") for value in unsigned):
            return "identifier"
        if any(abs(value) > _JS_SAFE_INTEGER for value in integers):
            return "identifier"
        return "integer"
    if _all_match(normalized, _NUMBER):
        try:
            for value in normalized:
                Decimal(value)
        except InvalidOperation:
            return "text"
        return "number"
    return "text"


def _infer_type(name: str, series: pd.Series) -> LogicalType:
    values = _values(series)
    if not values:
        return "text"
    if pandas_types.is_bool_dtype(series.dtype):
        return "boolean"
    if pandas_types.is_integer_dtype(series.dtype):
        integers = [int(value) for value in values]
        return "identifier" if any(abs(value) > _JS_SAFE_INTEGER for value in integers) else "integer"
    if pandas_types.is_float_dtype(series.dtype):
        return "number"
    if pandas_types.is_datetime64_any_dtype(series.dtype):
        return "datetime"
    return _infer_string(name, [str(value) for value in values])


def infer_schema(frame: pd.DataFrame, overrides: list[FieldSpec]) -> list[FieldSpec]:
    columns = [str(column) for column in frame.columns]
    if len(set(columns)) != len(columns):
        raise SchemaInferenceError("SCHEMA_DUPLICATE_COLUMNS", "dataframe columns must be unique")
    override_names = [field.name for field in overrides]
    if len(set(override_names)) != len(override_names):
        raise SchemaInferenceError("SCHEMA_OVERRIDE_DUPLICATE", "field overrides must be unique")
    unknown = sorted(set(override_names) - set(columns))
    if unknown:
        raise SchemaInferenceError(
            "SCHEMA_OVERRIDE_UNKNOWN",
            f"field overrides reference unknown columns: {', '.join(unknown)}",
        )
    by_name = {field.name: field for field in overrides}
    inferred: list[FieldSpec] = []
    for name in columns:
        override = by_name.get(name)
        if override is not None:
            inferred.append(override)
            continue
        series = frame[name]
        inferred.append(
            FieldSpec(
                name=name,
                logical_type=_infer_type(name, series),
                nullable=bool(series.isna().any()),
            )
        )
    return inferred
