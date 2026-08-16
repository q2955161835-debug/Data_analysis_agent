from __future__ import annotations

import pandas as pd
import pytest
from pydantic import ValidationError

from da_worker.capabilities.quality.contracts import QualityRule
from da_worker.capabilities.quality.rules import evaluate_rule


def test_rule_contract_rejects_wrong_or_unknown_arguments() -> None:
    with pytest.raises(ValidationError):
        QualityRule(field="amount", kind="range", args={"minimum": 0})
    with pytest.raises(ValidationError):
        QualityRule(field="category", kind="set", args={"values": []})
    with pytest.raises(ValidationError):
        QualityRule(field="id", kind="required", args={"unexpected": True})


def test_rules_return_row_masks_and_reject_missing_columns() -> None:
    frame = pd.DataFrame(
        {
            "id": pd.Series(["001", "002", "002", None], dtype="string"),
            "value": pd.Series(["1", "bad", "11", "5"], dtype="string"),
        }
    )

    assert evaluate_rule(frame, QualityRule(field="id", kind="required")).tolist() == [False, False, False, True]
    assert evaluate_rule(frame, QualityRule(field="id", kind="unique")).tolist() == [False, True, True, False]
    assert evaluate_rule(frame, QualityRule(field="value", kind="range", args={"min": 0, "max": 10})).tolist() == [False, True, True, False]
    with pytest.raises(ValueError, match="QUALITY_FIELD_MISSING"):
        evaluate_rule(frame, QualityRule(field="missing", kind="required"))
