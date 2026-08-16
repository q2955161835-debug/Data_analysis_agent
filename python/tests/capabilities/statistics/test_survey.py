from __future__ import annotations

import json
import math

import numpy as np
import pandas as pd
import pytest

from da_worker.capabilities.statistics.survey import (
    correlations,
    cronbach_alpha,
    descriptives,
    group_test,
    normality,
    ols_regression,
    profile,
)


def test_cronbach_alpha_is_high_for_correlated_items() -> None:
    rng = np.random.default_rng(0)
    latent = rng.normal(50, 10, 300)
    items = pd.DataFrame(
        {
            "q1": latent + rng.normal(0, 0.01, 300),
            "q2": latent + rng.normal(0, 0.01, 300),
            "q3": latent + rng.normal(0, 0.01, 300),
        }
    )

    assert cronbach_alpha(items) >= 0.99


def test_cronbach_alpha_rejects_zero_total_variance() -> None:
    items = pd.DataFrame({"q1": [1, 1, 1, 1], "q2": [2, 2, 2, 2]})

    with pytest.raises(ValueError, match="STAT_ALPHA_UNDEFINED"):
        cronbach_alpha(items)


def test_profile_and_descriptives_handle_missing_and_infinite_values() -> None:
    frame = pd.DataFrame({"score": [1.0, np.nan, np.inf, 4.0], "group": ["A", "A", "B", "B"]})

    result_profile = profile(frame)
    result_descriptives = descriptives(frame, ["score"])

    assert result_profile["n_rows"] == 4
    assert result_profile["columns"][0]["missing"] == 1
    assert result_descriptives.loc["score", "count"] == 2
    assert result_descriptives.loc["score", "mean"] == pytest.approx(2.5)


def test_normality_small_sample_is_json_safe() -> None:
    result = normality(pd.Series([1.0, 2.0]))

    assert result == {"stat": None, "p": None, "normal": False}
    json.dumps(result, allow_nan=False)


def test_group_test_handles_three_non_normal_groups_without_non_finite_output() -> None:
    frame = pd.DataFrame(
        {
            "score": [0, 0, 0, 10, 1, 1, 1, 20, 2, 2, 2, 30],
            "group": ["A"] * 4 + ["B"] * 4 + ["C"] * 4,
        }
    )

    result = group_test(frame, "score", "group")

    assert result["method"] == "ANOVA"
    assert len(result["groups"]) == 3
    json.dumps(result, allow_nan=False)


def test_correlations_ignore_infinite_rows_and_preserve_valid_pair() -> None:
    frame = pd.DataFrame({"x": [1.0, 2.0, np.inf, 4.0], "y": [2.0, 4.0, 6.0, 8.0]})

    result = correlations(frame, ["x", "y"])

    assert result[0]["r"] == pytest.approx(1.0)
    assert result[0]["p"] < 0.05
    json.dumps(result, allow_nan=False)


def test_ols_regression_drops_infinite_rows_and_recovers_slope() -> None:
    frame = pd.DataFrame({"x": [1.0, 2.0, 3.0, np.inf, 5.0], "y": [2.1, 4.0, 6.1, 8.0, 9.9]})

    result = ols_regression(frame, "y", ["x"])

    assert result["n"] == 4
    slope = next(coef for coef in result["coefs"] if coef["name"] == "x")["coef"]
    assert slope == pytest.approx(1.95, abs=0.1)
    assert all(
        value is None or not isinstance(value, float) or math.isfinite(value)
        for coefficient in result["coefs"]
        for value in coefficient.values()
    )
    json.dumps(result, allow_nan=False)
