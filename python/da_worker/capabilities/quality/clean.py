from __future__ import annotations

from decimal import Decimal, InvalidOperation
from numbers import Real
import re

import pandas as pd

from ...security.hashing import sha256_bytes
from .contracts import CleanAction
from .rules import missing_mask


_JSON_NUMBER = re.compile(r"-?(?:0|[1-9][0-9]*)(?:\.[0-9]+)?(?:[eE][+-]?[0-9]+)?\Z")
_AMBIGUOUS = object()


def _numeric_targets(mapping: dict[str, object]) -> dict[Decimal, object]:
    targets: dict[Decimal, object] = {}
    for key, target in mapping.items():
        # JSON object keys are strings. Only JSON-number spellings participate
        # in numeric matching; identifiers such as "01" remain exact text.
        if not _JSON_NUMBER.fullmatch(key):
            continue
        try:
            number = Decimal(key)
        except InvalidOperation:
            continue
        if number in targets:
            previous = targets[number]
            if previous is _AMBIGUOUS or type(previous) is not type(target) or previous != target:
                targets[number] = _AMBIGUOUS
        else:
            targets[number] = target
    return targets


def _map_values(series: pd.Series, mapping: dict[str, object], numeric_targets: dict[Decimal, object]) -> pd.Series:
    values: list[object] = []
    for value, missing in zip(series.tolist(), missing_mask(series).tolist(), strict=True):
        if missing:
            replacement = value
        elif isinstance(value, str):
            replacement = mapping.get(value, value)
        elif isinstance(value, Real) and not isinstance(value, bool):
            replacement = numeric_targets.get(Decimal(str(value)), value)
            if replacement is _AMBIGUOUS:
                raise ValueError("QUALITY_MAPPING_AMBIGUOUS: numeric key aliases have different targets")
        else:
            replacement = value
        values.append(replacement)
    # Object storage preserves unmatched scalars and allows numeric-to-text or
    # text-to-numeric recoding without pandas dtype coercion or cascaded replace.
    return pd.Series(values, index=series.index, name=series.name, dtype=object)


def frame_sha256(frame: pd.DataFrame) -> str:
    canonical = frame.copy(deep=True)
    for column in canonical.columns:
        missing = missing_mask(canonical[column])
        canonical[column] = canonical[column].astype("string").mask(missing, "<NA>")
    payload = canonical.to_csv(index=False, lineterminator="\n").encode("utf-8")
    return sha256_bytes(payload)


def _require_fields(frame: pd.DataFrame, fields: list[str]) -> None:
    missing = [field for field in fields if field not in frame.columns]
    if missing:
        raise ValueError(f"QUALITY_FIELD_MISSING: {', '.join(missing)}")


def _changed_rows(before: pd.DataFrame, after: pd.DataFrame) -> int:
    before_text = before.astype("string").fillna("<NA>")
    after_text = after.astype("string").fillna("<NA>")
    return int(before_text.ne(after_text).any(axis=1).sum())


def _apply_action(frame: pd.DataFrame, action: CleanAction) -> tuple[pd.DataFrame, int]:
    _require_fields(frame, action.fields)
    result = frame.copy(deep=True)
    if action.kind == "drop_exact_duplicates":
        duplicate_mask = result.duplicated(keep="first")
        return result.loc[~duplicate_mask].reset_index(drop=True), int(duplicate_mask.sum())
    before = result[action.fields].copy(deep=True)
    if action.kind == "trim_text":
        for field in action.fields:
            result[field] = result[field].astype("string").str.strip().replace("", pd.NA)
    elif action.kind == "map_values":
        mapping = action.args["mapping"]
        assert isinstance(mapping, dict)  # Validated by CleanAction.
        numeric_targets = _numeric_targets(mapping)
        for field in action.fields:
            result[field] = _map_values(result[field], mapping, numeric_targets)
    elif action.kind == "parse_date":
        date_format = str(action.args["format"])
        for field in action.fields:
            missing = missing_mask(result[field])
            parsed = pd.to_datetime(result[field], format=date_format, errors="coerce")
            if bool((parsed.isna() & ~missing).any()):
                raise ValueError(f"QUALITY_DATE_PARSE_FAILED: {field}")
            result[field] = parsed.dt.strftime("%Y-%m-%d").astype("string")
    else:
        value = action.args["value"]
        for field in action.fields:
            result.loc[missing_mask(result[field]), field] = value
    return result, _changed_rows(before, result[action.fields])


def apply_cleaning(
    frame: pd.DataFrame,
    actions: list[CleanAction],
) -> tuple[pd.DataFrame, list[dict[str, object]]]:
    current = frame.copy(deep=True)
    logs: list[dict[str, object]] = []
    for sequence, action in enumerate(actions, start=1):
        rows_before = len(current)
        input_hash = frame_sha256(current)
        cleaned, affected_rows = _apply_action(current, action)
        output_hash = frame_sha256(cleaned)
        logs.append(
            {
                "sequence": sequence,
                "kind": action.kind,
                "fields": action.fields,
                "args": action.args,
                "affectedRows": affected_rows,
                "rowsBefore": rows_before,
                "rowsAfter": len(cleaned),
                "inputSha256": input_hash,
                "outputSha256": output_hash,
            }
        )
        current = cleaned
    return current, logs
