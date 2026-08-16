from __future__ import annotations

import pandas as pd
import pytest

from da_worker.capabilities.enterprise.cohort import cohort_analysis


def _events() -> pd.DataFrame:
    return pd.DataFrame(
        {
            "customer": ["a", "a", "a", "b", "b", "c", "c", "c"],
            "joined": ["2026-01-05"] * 3 + ["2026-01-20"] * 2 + ["2026-02-02"] * 3,
            "active": [
                "2026-01-05", "2026-02-05", "2026-03-05",
                "2026-01-20", "2026-02-20",
                "2026-01-15", "2026-02-02", "2026-03-02",
            ],
            "stage": ["visit", "signup", "purchase", "visit", "signup", "visit", "signup", "purchase"],
        }
    )


def test_cohort_retention_and_funnel_are_distinct_observations_with_explicit_caveats() -> None:
    result = cohort_analysis(
        _events(),
        entity="customer",
        cohort_date="joined",
        activity_date="active",
        period="month",
        timezone="UTC",
        funnel_stage="stage",
        funnel_order=["visit", "signup", "purchase"],
    )

    january = [row for row in result["retention"] if row["cohortPeriod"] == "2026-01"]
    assert next(row for row in january if row["periodIndex"] == 0)["retention"] == pytest.approx(1.0)
    assert next(row for row in january if row["periodIndex"] == 1)["retention"] == pytest.approx(1.0)
    assert [row["entities"] for row in result["funnel"]] == [2, 2, 1]
    assert all(
        result["funnel"][index]["entities"] <= result["funnel"][index - 1]["entities"]
        for index in range(1, len(result["funnel"]))
    )
    assert {item["kind"] for item in result["explanations"]} == {"observed", "inference", "assumption"}
    assert any(item["code"] == "COHORT_PRE_COHORT_ACTIVITY_EXCLUDED" for item in result["warnings"])
