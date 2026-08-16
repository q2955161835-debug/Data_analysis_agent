from __future__ import annotations

from pathlib import Path

import pandas as pd
import pytest
from scipy import stats

from da_worker.capabilities.statistics.common import (
    correlation_analysis,
    group_compare,
    regression_analysis,
)
from da_worker.capabilities.statistics.contracts import GroupCompareParams


FIXTURE = Path(__file__).resolve().parents[4] / "tests" / "fixtures" / "data" / "statistics-groups.csv"


def _frame() -> pd.DataFrame:
    return pd.read_csv(FIXTURE)


@pytest.mark.parametrize("method", ["t", "welch", "mann-whitney"])
def test_two_group_methods_match_scipy_and_include_effect_and_interval(method: str) -> None:
    frame = _frame().query("group in ['A', 'B']")
    result = group_compare(frame, GroupCompareParams(dependent="score", group="group", method=method))
    left = frame.query("group == 'A'")["score"]
    right = frame.query("group == 'B'")["score"]
    if method == "mann-whitney":
        expected = stats.mannwhitneyu(left, right, alternative="two-sided")
    else:
        expected = stats.ttest_ind(left, right, equal_var=method == "t")
    assert result["statistic"] == pytest.approx(expected.statistic)
    assert result["pValue"] == pytest.approx(expected.pvalue)
    assert result["effectSize"]["value"] is not None
    assert "confidenceInterval" in result


@pytest.mark.parametrize("method", ["anova", "kruskal"])
def test_multi_group_methods_match_scipy_and_warn_for_posthoc(method: str) -> None:
    frame = _frame()
    result = group_compare(frame, GroupCompareParams(dependent="score", group="group", method=method))
    samples = [part["score"] for _, part in frame.groupby("group")]
    expected = stats.f_oneway(*samples) if method == "anova" else stats.kruskal(*samples)
    assert result["statistic"] == pytest.approx(expected.statistic)
    assert result["pValue"] == pytest.approx(expected.pvalue)
    assert any(item["code"] == "STAT_POSTHOC_REQUIRED" for item in result["warnings"])


def test_auto_selection_reports_assumptions_and_does_not_silently_force_parametric() -> None:
    frame = _frame().query("group in ['A', 'C']")

    result = group_compare(frame, GroupCompareParams(dependent="score", group="group", method="auto"))

    assert result["method"] == "mann-whitney"
    assert "normality" in result["assumptions"]
    assert "non-normal" in result["selectionReason"]
    assert any(item["code"] == "STAT_PARAMETRIC_ASSUMPTION_FAILED" for item in result["warnings"])


def test_correlation_methods_and_regression_reuse_are_numerically_correct() -> None:
    frame = _frame()
    correlations = correlation_analysis(frame, ["x", "y"], "spearman")
    expected = stats.spearmanr(frame["x"], frame["y"])
    assert correlations["pairs"][0]["coefficient"] == pytest.approx(expected.statistic)
    assert correlations["pairs"][0]["pValue"] == pytest.approx(expected.pvalue)

    regression = regression_analysis(frame, "y", ["x"])
    slope = next(item for item in regression["coefs"] if item["name"] == "x")
    assert slope["coef"] == pytest.approx(2.0, abs=0.03)
