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


def test_cronbach_alpha_zero_total_variance_raises_not_zero():
    """条目总分方差完全退化（total_var==0，如所有条目均为常量列）时，α 数学上
    未定义，必须抛 ValueError 而不是静默返回 0.0——0.0 是一个有限值，会被
    chain.py 的 _safe_float 当作"计算成功"，让报告写出"信度偏低"这种把未定义
    场景当成有结论呈现的错误陈述。"""
    from app.engine.survey.stats import cronbach_alpha

    constant_items = pd.DataFrame({"q1": [3, 3, 3, 3], "q2": [3, 3, 3, 3]})

    with pytest.raises(ValueError):
        cronbach_alpha(constant_items)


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
    from scipy import stats as scipy_stats

    from app.engine.survey.stats import normality

    rng = np.random.default_rng(3)
    series = pd.Series(rng.normal(0, 1, 6000))

    result_a = normality(series)
    result_b = normality(series)

    # 固定种子（42）抽样：重复调用结果完全可复现
    assert result_a == result_b

    # 结果与"用种子 42 抽样 5000 条后 shapiro"完全一致——证明抽样确实按预期发生
    expected_idx = np.random.default_rng(42).choice(len(series), size=5000, replace=False)
    expected_stat, expected_p = scipy_stats.shapiro(series.to_numpy()[expected_idx])
    assert result_a["stat"] == pytest.approx(float(expected_stat))
    assert result_a["p"] == pytest.approx(float(expected_p))

    # 且与直接对全量 6000 条跑 shapiro 的结果不同——证明确实发生了抽样而非原样透传
    full_stat, full_p = scipy_stats.shapiro(series.to_numpy())
    assert (result_a["stat"], result_a["p"]) != (float(full_stat), float(full_p))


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


def test_group_test_equal_variance_df_is_pooled_n_minus_2():
    """方差齐性（levene_p>0.05）时走合并方差 t 检验，df 应为 scipy 给出的
    n1+n2-2（整数值）。"""
    from app.engine.survey.stats import group_test

    rng = np.random.default_rng(4)
    n = 100
    df = pd.DataFrame({
        "score": np.concatenate([rng.normal(0, 1, n), rng.normal(3, 1, n)]),
        "grp": ["A"] * n + ["B"] * n,
    })

    result = group_test(df, "score", "grp")

    assert result["levene_p"] > 0.05
    assert result["df"] == n + n - 2


def test_group_test_welch_df_matches_scipy_not_pooled_n_minus_2():
    """方差不齐（levene_p<=0.05）时 stats.group_test 内部走 Welch t 检验
    （equal_var=False），其自由度是 Welch-Satterthwaite 值而非 n1+n2-2；
    group_test 返回的 df 必须是 scipy 实际使用的那个值，否则报告层的
    APA 结论句会写出与检验本身不符的自由度。"""
    from scipy import stats as scipy_stats

    from app.engine.survey.stats import group_test

    rng = np.random.default_rng(42)
    n = 30
    a = rng.normal(0, 1, n)
    b = rng.normal(0, 20, n)
    df_in = pd.DataFrame({
        "score": np.concatenate([a, b]),
        "grp": ["A"] * n + ["B"] * n,
    })

    result = group_test(df_in, "score", "grp")
    expected = scipy_stats.ttest_ind(a, b, equal_var=False)

    assert result["levene_p"] <= 0.05  # 确认确实走 Welch 分支
    assert result["df"] == pytest.approx(float(expected.df))
    # 关键回归点：Welch df 不等于合并方差公式 n1+n2-2
    assert result["df"] != n + n - 2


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


def test_group_test_rejects_group_with_only_one_usable_sample():
    """任一分组只有一条有效记录时，组内方差和残差自由度不足，不能执行检验。"""
    from app.engine.survey.stats import group_test

    df = pd.DataFrame({"score": [1, 2, 3, 9], "grp": ["A", "A", "A", "B"]})

    with pytest.raises(ValueError, match="每个分组至少需要两条有效记录"):
        group_test(df, "score", "grp")


def test_group_test_rejects_one_usable_group():
    """缺失值清理后只剩一个分组时，不能错误进入 ANOVA 分支。"""
    from app.engine.survey.stats import group_test

    df = pd.DataFrame({"score": [1.0, 2.0, 3.0, None], "grp": ["A", "A", "A", "B"]})

    with pytest.raises(ValueError, match="差异检验至少需要两个有效分组"):
        group_test(df, "score", "grp")


def test_group_test_rejects_anova_without_residual_degrees_of_freedom():
    """多组 ANOVA 的总有效样本数必须大于分组数，保证残差自由度为正。"""
    from app.engine.survey.stats import group_test

    df = pd.DataFrame({"score": [1.0, 2.0, 3.0], "grp": ["A", "B", "C"]})

    with pytest.raises(ValueError, match="每个分组至少需要两条有效记录"):
        group_test(df, "score", "grp")


def test_group_test_constant_dv_returns_none_not_nan_for_levene_and_p():
    """整列同答（方差为 0）时 levene/t 检验统计量未定义，须归一为 None。"""
    import json

    from app.engine.survey.stats import group_test

    df = pd.DataFrame({
        "score": [5, 5, 5, 5, 5, 5],
        "grp": ["A", "A", "A", "B", "B", "B"],
    })

    result = group_test(df, "score", "grp")

    assert result["levene_p"] is None
    assert result["stat"] is None
    assert result["p"] is None
    # 两组均为常量且均值相等（差为 0）——effect_size 是良定义的 0.0，不应被误伤为 None
    assert result["effect_size"] == 0.0
    json.dumps(result, allow_nan=False)


def test_group_test_constant_groups_different_means_effect_size_is_none():
    """两组均为常量但均值不同（完全分离）：pooled_std 为 0 而均值差非 0，
    Cohen's d 分母为 0、未定义，须返回 None——不能报 0.0，否则与同一响应里
    可能极显著的 p 值自相矛盾（'差异显著' 却 '效应量为 0'）。"""
    import json

    from app.engine.survey.stats import group_test

    df = pd.DataFrame({
        "score": [1, 1, 1, 5, 5, 5],
        "grp": ["A", "A", "A", "B", "B", "B"],
    })

    result = group_test(df, "score", "grp")

    assert result["effect_size"] is None
    json.dumps(result, allow_nan=False)


def test_group_test_constant_three_group_dv_has_undefined_eta_squared():
    """三个有效分组的因变量全为常量时，eta² 是 0/0，必须返回 None。"""
    import json

    from app.engine.survey.stats import group_test

    df = pd.DataFrame({
        "score": [5.0] * 9,
        "grp": ["A"] * 3 + ["B"] * 3 + ["C"] * 3,
    })

    result = group_test(df, "score", "grp")

    assert result["method"] == "ANOVA"
    assert result["effect_size"] is None
    json.dumps(result, allow_nan=False)


def test_group_test_group_stats_mean_with_inf_dv_returns_none_not_infinity():
    """第六轮复审 M1：group_stats 的 'mean' 此前是 float(sample.mean())，没有像
    同一个 dict 里的 'std' 那样走 _finite 归一。dv 含 inf 时 mean 会是
    float('inf')，目前 API 不炸纯属隐式依赖 pydantic 的 ser_json_inf_nan=
    'null'——stats.py 自己的归一策略应当自洽，不能只归一 std 漏了 mean。"""
    import json

    from app.engine.survey.stats import group_test

    df = pd.DataFrame({
        "score": [1.0, 2.0, 3.0, float("inf"), 5.0, 6.0],
        "grp": ["A", "A", "A", "B", "B", "B"],
    })

    result = group_test(df, "score", "grp")

    group_b = next(g for g in result["groups"] if g["name"] == "B")
    assert group_b["mean"] is None
    json.dumps(result, allow_nan=False)  # 不应抛异常


def test_normality_too_few_samples_returns_none_not_nan():
    import json

    from app.engine.survey.stats import normality

    result = normality(pd.Series([1.0, 2.0]))

    assert result["stat"] is None
    assert result["p"] is None
    assert result["normal"] is False
    json.dumps(result, allow_nan=False)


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


def test_correlations_constant_column_returns_none_not_nan():
    """常量列的相关系数未定义（分母为 0），须归一为 None 而非 NaN。"""
    import json

    from app.engine.survey.stats import correlations

    df = pd.DataFrame({"a": [1, 1, 1, 1, 1], "b": [1, 2, 3, 4, 5]})

    result = correlations(df, ["a", "b"])

    assert result[0]["r"] is None
    assert result[0]["p"] is None
    json.dumps(result, allow_nan=False)


def test_correlations_preserves_valid_pairs_when_another_pair_is_too_sparse():
    """一个变量只有一条有效记录时，只标记涉及它的 pair，无损保留其他有效 pair。"""
    import json

    from app.engine.survey.stats import correlations

    df = pd.DataFrame({
        "a": [1.0, 2.0, 3.0, 4.0],
        "b": [2.0, 4.0, 6.0, 8.0],
        "sparse": [9.0, None, None, None],
    })

    result = correlations(df, ["a", "b", "sparse"])
    pairs = {(row["x"], row["y"]): row for row in result}

    assert pairs[("a", "b")]["r"] == pytest.approx(1.0)
    assert pairs[("a", "b")]["p"] < 0.001
    assert pairs[("a", "sparse")]["r"] is None
    assert pairs[("a", "sparse")]["p"] is None
    assert pairs[("b", "sparse")]["r"] is None
    assert pairs[("b", "sparse")]["p"] is None
    json.dumps(result, allow_nan=False)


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


def test_ols_regression_multi_iv_computes_vif_via_variance_inflation_factor():
    """计划 Task 4 的端到端用例走的是 ivs=['q1','q2'] 两自变量路径，
    需覆盖 variance_inflation_factor 分支（而非单自变量硬编码 1.0 的 else 分支）。"""
    from app.engine.survey.stats import ols_regression

    rng = np.random.default_rng(8)
    x1 = rng.normal(0, 1, 300)
    x2 = 0.9 * x1 + rng.normal(0, 0.2, 300)  # 与 x1 强共线
    y = 2 * x1 + x2 + rng.normal(0, 0.5, 300)
    df = pd.DataFrame({"x1": x1, "x2": x2, "y": y})

    result = ols_regression(df, "y", ["x1", "x2"])

    coef_map = {c["name"]: c for c in result["coefs"]}
    assert coef_map["const"]["vif"] is None
    # 共线自变量的 VIF 应明显大于独立自变量情形（单自变量场景硬编码为 1.0）
    assert coef_map["x1"]["vif"] > 3.0
    assert coef_map["x2"]["vif"] > 3.0


def test_ols_regression_perfectly_collinear_ivs_vif_infinite_returns_none():
    """完全共线自变量（x2 = 2*x1）：VIF 理论上为 inf，须归一为 None 而非
    NaN/inf 泄漏——问卷场景里重复题项/总分列与分项列同时入模很常见。"""
    import json

    from app.engine.survey.stats import ols_regression

    rng = np.random.default_rng(9)
    x1 = rng.normal(0, 1, 100)
    y = 2 * x1 + rng.normal(0, 0.5, 100)
    df = pd.DataFrame({"x1": x1, "x2": 2 * x1, "y": y})

    result = ols_regression(df, "y", ["x1", "x2"])

    coef_map = {c["name"]: c for c in result["coefs"]}
    assert coef_map["x1"]["vif"] is None
    assert coef_map["x2"]["vif"] is None
    json.dumps(result, allow_nan=False)


def test_ols_regression_constant_iv_f_p_nan_returns_none():
    """常量自变量列（整列同答）：与常数项完全共线，f 检验的 p 值未定义（NaN），
    须归一为 None。"""
    import json

    from app.engine.survey.stats import ols_regression

    rng = np.random.default_rng(10)
    df = pd.DataFrame({
        "x1": [7.0] * 50,
        "y": rng.normal(0, 1, 50),
    })

    result = ols_regression(df, "y", ["x1"])

    assert result["f_p"] is None
    json.dumps(result, allow_nan=False)


def test_ols_regression_saturated_model_returns_none_not_nan():
    """样本量等于参数个数（饱和模型）：adj_r2/se/p 等均未定义，须归一为 None
    而非 NaN/inf，否则 json.dumps(allow_nan=False) 会在响应序列化阶段抛异常。"""
    import json

    from app.engine.survey.stats import ols_regression

    df = pd.DataFrame({"x": [1.0, 2.0], "y": [2.0, 4.0]})

    result = ols_regression(df, "y", ["x"])

    assert result["adj_r2"] is None
    coef_x = next(c for c in result["coefs"] if c["name"] == "x")
    assert coef_x["se"] is None
    assert coef_x["p"] is None
    json.dumps(result, allow_nan=False)
