import numpy as np
import pandas as pd
import pytest


def test_cronbach_alpha_high_for_correlated_items():
    from app.engine.survey.stats import cronbach_alpha

    rng = np.random.default_rng(0)
    latent = rng.normal(50, 10, 300)
    items = pd.DataFrame({
        "q1": latent + rng.normal(0, 0.01, 300),
        "q2": latent + rng.normal(0, 0.01, 300),
        "q3": latent + rng.normal(0, 0.01, 300),
    })

    alpha = cronbach_alpha(items)

    assert alpha >= 0.99


def test_cronbach_alpha_insufficient_items_raises():
    from app.engine.survey.stats import cronbach_alpha

    only_one_item = pd.DataFrame({"q1": [1, 2, 3, 4, 5]})
    with pytest.raises(ValueError):
        cronbach_alpha(only_one_item)

    too_few_rows = pd.DataFrame({"q1": [1, 2], "q2": [3, 4]})
    with pytest.raises(ValueError):
        cronbach_alpha(too_few_rows)


def test_profile_reports_shape_dtype_and_missing():
    from app.engine.survey.stats import profile

    df = pd.DataFrame({
        "a": [1, 2, None, 4],
        "b": ["x", "y", "z", "w"],
    })

    result = profile(df)

    assert result["n_rows"] == 4
    assert result["n_cols"] == 2
    by_name = {c["name"]: c for c in result["columns"]}
    assert by_name["a"]["missing"] == 1
    assert by_name["b"]["missing"] == 0
    assert "dtype" in by_name["a"]


def test_descriptives_returns_expected_stats():
    from app.engine.survey.stats import descriptives

    rng = np.random.default_rng(1)
    df = pd.DataFrame({"x": rng.normal(10, 2, 200), "y": rng.normal(5, 1, 200)})

    result = descriptives(df, ["x", "y"])

    assert isinstance(result, pd.DataFrame)
    for col in ("count", "mean", "std", "min", "max", "skew", "kurtosis"):
        assert col in result.columns
    assert result.loc["x", "count"] == 200
    assert abs(result.loc["x", "mean"] - 10) < 1
    assert abs(result.loc["y", "mean"] - 5) < 1


def test_normality_true_for_normal_sample():
    from app.engine.survey.stats import normality

    rng = np.random.default_rng(2)
    series = pd.Series(rng.normal(0, 1, 200))

    result = normality(series)

    assert set(result.keys()) == {"stat", "p", "normal"}
    assert result["normal"] is True
    assert result["p"] > 0.05


def test_normality_samples_when_over_5000():
    from app.engine.survey.stats import normality

    rng = np.random.default_rng(3)
    series = pd.Series(rng.normal(0, 1, 6000))

    result = normality(series)

    assert "stat" in result and "p" in result


def test_group_test_two_groups_uses_t_test():
    from app.engine.survey.stats import group_test

    rng = np.random.default_rng(4)
    n = 100
    df = pd.DataFrame({
        "score": np.concatenate([rng.normal(0, 1, n), rng.normal(3, 1, n)]),
        "grp": ["A"] * n + ["B"] * n,
    })

    result = group_test(df, "score", "grp")

    assert result["method"] == "t 检验"
    assert result["p"] < 0.01
    assert result["effect_name"] == "Cohen's d"
    assert len(result["groups"]) == 2
    assert {"name", "n", "mean", "std"} <= result["groups"][0].keys()


def test_group_test_three_groups_uses_anova():
    from app.engine.survey.stats import group_test

    rng = np.random.default_rng(5)
    n = 60
    df = pd.DataFrame({
        "score": np.concatenate([
            rng.normal(0, 1, n),
            rng.normal(3, 1, n),
            rng.normal(6, 1, n),
        ]),
        "grp": ["A"] * n + ["B"] * n + ["C"] * n,
    })

    result = group_test(df, "score", "grp")

    assert result["method"] == "ANOVA"
    assert result["p"] < 0.01
    assert result["effect_name"] == "eta²"
    assert len(result["groups"]) == 3


def test_correlations_pairwise():
    from app.engine.survey.stats import correlations

    rng = np.random.default_rng(6)
    x = rng.normal(0, 1, 200)
    df = pd.DataFrame({
        "a": x,
        "b": x + rng.normal(0, 0.1, 200),
        "c": rng.normal(0, 1, 200),
    })

    result = correlations(df, ["a", "b", "c"])

    assert len(result) == 3
    pair_ab = next(r for r in result if {r["x"], r["y"]} == {"a", "b"})
    assert pair_ab["r"] > 0.9
    assert pair_ab["p"] < 0.001
    assert {"x", "y", "r", "p"} <= pair_ab.keys()


def test_ols_regression_recovers_known_slope():
    from app.engine.survey.stats import ols_regression

    rng = np.random.default_rng(7)
    x = rng.normal(0, 1, 300)
    y = 2 * x + rng.normal(0, 0.5, 300)
    df = pd.DataFrame({"x": x, "y": y})

    result = ols_regression(df, "y", ["x"])

    assert result["n"] == 300
    assert result["r2"] > 0.8
    coef_x = next(c for c in result["coefs"] if c["name"] == "x")
    assert abs(coef_x["coef"] - 2) < 0.3
    assert coef_x["vif"] == 1.0
    assert "adj_r2" in result and "f_p" in result
