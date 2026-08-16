from __future__ import annotations

import pandas as pd
import pytest

from da_worker.capabilities.quality.clean import apply_cleaning
from da_worker.capabilities.quality.contracts import CleanAction


def test_cleaning_is_ordered_and_each_action_records_a_hash_chain_and_row_counts() -> None:
    frame = pd.DataFrame(
        {
            "id": pd.Series(["001", "001", "002"], dtype="string"),
            "name": pd.Series([" Alice ", " Alice ", "Bob"], dtype="string"),
            "category": pd.Series(["old", "old", "new"], dtype="string"),
            "date": pd.Series(["2026/01/01", "2026/01/01", "2026/01/02"], dtype="string"),
        }
    )
    actions = [
        CleanAction(kind="trim_text", fields=["name"]),
        CleanAction(kind="map_values", fields=["category"], args={"mapping": {"old": "legacy"}}),
        CleanAction(kind="parse_date", fields=["date"], args={"format": "%Y/%m/%d"}),
        CleanAction(kind="drop_exact_duplicates", fields=[]),
    ]

    cleaned, logs = apply_cleaning(frame, actions)

    assert cleaned.to_dict(orient="records") == [
        {"id": "001", "name": "Alice", "category": "legacy", "date": "2026-01-01"},
        {"id": "002", "name": "Bob", "category": "new", "date": "2026-01-02"},
    ]
    assert [item["sequence"] for item in logs] == [1, 2, 3, 4]
    assert logs[0]["affectedRows"] == 2
    assert logs[-1]["rowsBefore"] == 3
    assert logs[-1]["rowsAfter"] == 2
    assert all(len(item["inputSha256"]) == 64 and len(item["outputSha256"]) == 64 for item in logs)
    assert all(logs[index]["outputSha256"] == logs[index + 1]["inputSha256"] for index in range(3))


def test_cleaning_rejects_unknown_fields_and_invalid_dates_without_partial_mutation() -> None:
    frame = pd.DataFrame({"date": pd.Series(["invalid"], dtype="string")})
    original = frame.copy(deep=True)

    with pytest.raises(ValueError, match="QUALITY_DATE_PARSE_FAILED"):
        apply_cleaning(frame, [CleanAction(kind="parse_date", fields=["date"], args={"format": "%Y-%m-%d"})])
    with pytest.raises(ValueError, match="QUALITY_FIELD_MISSING"):
        apply_cleaning(frame, [CleanAction(kind="trim_text", fields=["missing"])])
    pd.testing.assert_frame_equal(frame, original)
