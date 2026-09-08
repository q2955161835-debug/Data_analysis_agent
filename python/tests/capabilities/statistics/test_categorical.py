from __future__ import annotations

import math

import pandas as pd
import pytest
from pydantic import ValidationError

from da_worker.capabilities.statistics.categorical import contingency_analysis, frequency_analysis
from da_worker.capabilities.statistics.categorical_contracts import ContingencyParams, FrequencyParams, LogisticParams
from da_worker.capabilities.statistics.logistic import logistic_analysis


def table_frame(table: list[list[int]]) -> pd.DataFrame:
    return pd.DataFrame([{"group": row, "outcome": column} for row, cells in enumerate(table)
                         for column, count in enumerate(cells) for _ in range(count)])


def test_frequency_denominator_and_missing_do_not_rebase_silently():
    frame = pd.DataFrame({"group": ["A", "B", "A", None]})
    all_rows = frequency_analysis(frame, FrequencyParams(fields=["group"]))["rows"]
    assert [(row["count"], row["percent"]) for row in all_rows] == [(2, 50), (1, 25), (1, 25)]
    valid = frequency_analysis(frame, FrequencyParams(fields=["group"], denominator="valid"))["rows"]
    assert valid[0]["percent"] == pytest.approx(200 / 3)
    assert valid[-1]["percent"] is None and valid[-1]["missing"] is True
    assert all(row["n_valid"] == 3 and row["n_total"] == 4 for row in valid)


def test_dense_chi_square_matches_independent_cell_formula_and_group_percentages():
    result = contingency_analysis(table_frame([[30, 10], [20, 40]]), ContingencyParams(dependent="outcome", predictors=["group"]))
    test = result["tests"][0]
    expected = [[20, 20], [30, 30]]
    statistic = sum((observed - e) ** 2 / e for row, exp in zip([[30, 10], [20, 40]], expected) for observed, e in zip(row, exp))
    assert test["expected"] == expected
    assert test["statistic"] == pytest.approx(statistic)
    assert test["p_value"] == pytest.approx(math.erfc(math.sqrt(statistic / 2)))
    assert test["cramers_v"] == pytest.approx(math.sqrt(statistic / 100))
    assert result["rows"][0]["group_percent_0"] == 60
    assert result["rows"][1]["group_percent_1"] == 80


def test_sparse_two_by_two_uses_known_fisher_example_and_keeps_all_counts():
    result = contingency_analysis(table_frame([[6, 2], [1, 4]]), ContingencyParams(dependent="outcome", predictors=["group"]))
    test = result["tests"][0]
    assert test["method"] == "fisher" and test["statistic"] is None
    assert test["p_value"] == pytest.approx(0.10256410256410256)
    assert test["observed"] == [[6, 2], [1, 4]]
    assert sum(row["count_0"] + row["count_1"] for row in result["rows"]) == 13


def test_sparse_larger_table_warns_and_holm_adjusts_the_family():
    frame = table_frame([[10, 2], [2, 8], [1, 1]])
    frame["another"] = frame["group"]
    result = contingency_analysis(frame, ContingencyParams(dependent="outcome", predictors=["group", "another"], adjustment="holm"))
    assert len(result["warnings"]) == 2
    for test in result["tests"]:
        assert test["adjusted_p_value"] == pytest.approx(min(1, 2 * test["p_value"]))
    with pytest.raises(ValueError, match="STAT_FISHER_REQUIRES_2X2"):
        contingency_analysis(frame, ContingencyParams(dependent="outcome", predictors=["group"], method="fisher"))


def test_logistic_binary_group_matches_closed_form_odds_ratio_and_standard_error():
    # Group 0 odds=10/30, group 1 odds=40/20: OR=6, variance=sum inverse cells.
    frame = table_frame([[30, 10], [20, 40]])
    result = logistic_analysis(frame, LogisticParams(dependent="outcome", predictors=["group"], positive=1, categorical={"group": 0}))
    coefficient = result["rows"][1]
    standard_error = math.sqrt(sum(1 / count for count in [30, 10, 20, 40]))
    assert coefficient["coefficient"] == pytest.approx(math.log(6))
    assert coefficient["standard_error"] == pytest.approx(standard_error)
    assert coefficient["odds_ratio"] == pytest.approx(6)
    assert coefficient["ci_lower"] == pytest.approx(math.exp(math.log(6) - 1.959963984540054 * standard_error))
    assert coefficient["p_value"] == pytest.approx(math.erfc(math.log(6) / standard_error / math.sqrt(2)))
    assert (result["events"], result["non_events"], result["n_complete"], result["n_dropped"]) == (50, 50, 100, 0)
    reversed_reference = logistic_analysis(frame, LogisticParams(dependent="outcome", predictors=["group"], positive=1, categorical={"group": 1}))
    assert reversed_reference["rows"][1]["odds_ratio"] == pytest.approx(1 / 6)


def test_logistic_explicit_labels_and_complete_cases_do_not_modify_source():
    frame = table_frame([[30, 10], [20, 40]]).replace({"outcome": {0: "no", 1: "yes"}, "group": {0: "A", 1: "B"}})
    frame.loc[len(frame)] = {"group": None, "outcome": "yes"}
    before = frame.copy(deep=True)
    result = logistic_analysis(frame, LogisticParams(dependent="outcome", predictors=["group"], positive="yes", categorical={"group": "A"}))
    assert result["n_dropped"] == 1 and result["rows"][1]["odds_ratio"] == pytest.approx(6)
    pd.testing.assert_frame_equal(frame, before)


@pytest.mark.parametrize("table", [[[20, 0], [0, 20]], [[20, 10], [0, 20]]])
def test_logistic_complete_and_quasi_separation_fail_without_finite_success(table):
    with pytest.raises(ValueError, match="STAT_LOGISTIC_SEPARATION"):
        logistic_analysis(table_frame(table), LogisticParams(dependent="outcome", predictors=["group"], positive=1))


def test_logistic_rank_nonbinary_unknown_reference_and_nonconvergence_are_explicit():
    frame = table_frame([[30, 10], [20, 40]])
    frame["duplicate"] = frame["group"]
    with pytest.raises(ValueError, match="STAT_LOGISTIC_RANK_DEFICIENT"):
        logistic_analysis(frame, LogisticParams(dependent="outcome", predictors=["group", "duplicate"], positive=1))
    with pytest.raises(ValueError, match="STAT_LOGISTIC_REFERENCE"):
        logistic_analysis(frame, LogisticParams(dependent="outcome", predictors=["group"], positive=1, categorical={"group": 9}))
    with pytest.raises(ValueError, match="STAT_LOGISTIC_NOT_CONVERGED"):
        logistic_analysis(frame, LogisticParams(dependent="outcome", predictors=["group"], positive=1, max_iterations=1))
    frame.loc[0, "outcome"] = 2
    with pytest.raises(ValueError, match="STAT_LOGISTIC_OUTCOME"):
        logistic_analysis(frame, LogisticParams(dependent="outcome", predictors=["group"], positive=1))


def test_invalid_roles_whitespace_duplicates_and_numeric_categories_fail():
    with pytest.raises(ValidationError):
        LogisticParams(dependent="y", predictors=["x", " x "], positive=1)
    with pytest.raises(ValidationError):
        LogisticParams(dependent="y", predictors=["y"], positive=1)
    with pytest.raises(ValueError, match="STAT_CATEGORY_NONFINITE"):
        frequency_analysis(pd.DataFrame({"x": [1, math.inf]}), FrequencyParams(fields=["x"]))


def test_logistic_boolean_codes_remain_explicit_and_leading_zero_codes_stay_distinct():
    frame = table_frame([[30, 10], [20, 40]]).astype(bool)
    result = logistic_analysis(frame, LogisticParams(dependent="outcome", predictors=["group"], positive=True, categorical={"group": False}))
    assert result["positive"] == "True" and result["rows"][1]["reference"] == "False"
    assert result["rows"][1]["odds_ratio"] == pytest.approx(6)
    encoded = table_frame([[30, 10], [20, 40]]).replace({"group": {0: "01", 1: "1"}})
    result = logistic_analysis(encoded, LogisticParams(dependent="outcome", predictors=["group"], positive=1, categorical={"group": "01"}))
    assert result["categorical_encoding"]["group"]["levels"] == ["01", "1"]
    assert result["rows"][1]["odds_ratio"] == pytest.approx(6)


def test_logistic_three_levels_have_separate_contrasts_against_one_reference():
    result = logistic_analysis(table_frame([[30, 10], [20, 40], [25, 25]]),
        LogisticParams(dependent="outcome", predictors=["group"], positive=1, categorical={"group": 0}))
    assert len(result["rows"]) == 3
    assert [row["odds_ratio"] for row in result["rows"]] == pytest.approx([1 / 3, 6, 3])
