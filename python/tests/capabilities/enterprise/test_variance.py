from __future__ import annotations

import pandas as pd
import pytest

from da_worker.capabilities.enterprise.variance import variance_analysis


def test_budget_and_yoy_variance_decomposition_conserves_totals_and_reuses_statistics() -> None:
    actual = pd.DataFrame({"region": ["east", "west", "north"], "value": [120.0, 80.0, 15.0]})
    budget = pd.DataFrame({"region": ["east", "west", "north"], "value": [100.0, 100.0, 0.0]})

    result = variance_analysis(actual, budget, keys=["region"], value="value", comparison_kind="budget")

    assert sum(row["absoluteVariance"] for row in result["rows"]) == pytest.approx(15.0)
    north = next(row for row in result["rows"] if row["region"] == "north")
    assert north["percentVariance"] is None
    assert north["status"] == "comparison-zero"
    assert result["totals"] == {"actual": 215.0, "comparison": 200.0, "variance": 15.0}
    assert result["statisticalComparison"]["selectionReason"]
    assert {item["kind"] for item in result["explanations"]} == {"observed", "inference", "assumption"}


def test_variance_marks_missing_comparison_keys_instead_of_treating_them_as_observed_zero() -> None:
    actual = pd.DataFrame({"region": ["east", "new"], "value": [10.0, 5.0]})
    previous = pd.DataFrame({"region": ["east"], "value": [8.0]})

    result = variance_analysis(actual, previous, keys=["region"], value="value", comparison_kind="prior-period")

    new = next(row for row in result["rows"] if row["region"] == "new")
    assert new["status"] == "comparison-missing"
    assert new["absoluteVariance"] is None
    assert result["totals"] == {"actual": 10.0, "comparison": 8.0, "variance": 2.0}
    assert result["coverageTotals"] == {"actual": 15.0, "comparison": 8.0}
