from __future__ import annotations

import pandas as pd

from ...security.hashing import sha256_bytes
from .contracts import CleanAction
from .rules import missing_mask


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
        for field in action.fields:
            result[field] = result[field].replace(mapping)  # type: ignore[arg-type]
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
