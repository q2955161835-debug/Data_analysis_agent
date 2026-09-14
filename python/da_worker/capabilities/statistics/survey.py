from __future__ import annotations

import logging
import math

import numpy as np
import pandas as pd
import statsmodels.api as sm
from scipy import stats as scipy_stats
from statsmodels.stats.outliers_influence import variance_inflation_factor


logger = logging.getLogger(__name__)


def _finite(value: object) -> float | None:
    try:
        converted = float(value)
    except (TypeError, ValueError):
        return None
    return converted if math.isfinite(converted) else None


def _numeric_frame(frame: pd.DataFrame) -> pd.DataFrame:
    return frame.apply(pd.to_numeric, errors="coerce").replace([np.inf, -np.inf], np.nan)


def cronbach_alpha(items: pd.DataFrame) -> float:
    data = _numeric_frame(items).dropna()
    item_count = data.shape[1]
    if item_count < 2 or len(data) < 3:
        raise ValueError("STAT_ALPHA_INPUT_INSUFFICIENT: at least two items and three complete rows are required")
    total_variance = data.sum(axis=1).var(ddof=1)
    if not math.isfinite(float(total_variance)) or total_variance == 0:
        raise ValueError("STAT_ALPHA_UNDEFINED: total score variance is zero")
    result = item_count / (item_count - 1) * (1 - data.var(ddof=1).sum() / total_variance)
    finite = _finite(result)
    if finite is None:
        raise ValueError("STAT_ALPHA_UNDEFINED: alpha is not finite")
    return finite


def profile(frame: pd.DataFrame) -> dict[str, object]:
    return {
        "n_rows": int(frame.shape[0]),
        "n_cols": int(frame.shape[1]),
        "columns": [
            {
                "name": str(column),
                "dtype": str(frame[column].dtype),
                "missing": int(frame[column].isna().sum()),
            }
            for column in frame.columns
        ],
    }


def descriptives(frame: pd.DataFrame, columns: list[str]) -> pd.DataFrame:
    data = _numeric_frame(frame[columns])
    return pd.DataFrame(
        {
            "count": data.count(),
            "mean": data.mean(),
            "std": data.std(ddof=1),
            "min": data.min(),
            "max": data.max(),
            "skew": data.skew(),
            "kurtosis": data.kurtosis(),
        }
    )


def normality(series: pd.Series) -> dict[str, object]:
    data = pd.to_numeric(series, errors="coerce").replace([np.inf, -np.inf], np.nan).dropna().to_numpy()
    if len(data) < 3:
        return {"stat": None, "p": None, "normal": False}
    if len(data) > 5000:
        generator = np.random.default_rng(42)
        data = data[generator.choice(len(data), size=5000, replace=False)]
    statistic, p_value = scipy_stats.shapiro(data)
    finite_p = _finite(p_value)
    return {
        "stat": _finite(statistic),
        "p": finite_p,
        "normal": bool(finite_p is not None and finite_p > 0.05),
    }


def group_test(frame: pd.DataFrame, dependent: str, group: str) -> dict[str, object]:
    data = frame[[dependent, group]].copy()
    data[dependent] = pd.to_numeric(data[dependent], errors="coerce").replace([np.inf, -np.inf], np.nan)
    data = data.dropna()
    grouped = data.groupby(group)[dependent]
    names = list(grouped.groups.keys())
    samples = [grouped.get_group(name).to_numpy(dtype=float) for name in names]
    if len(samples) < 2:
        raise ValueError("STAT_GROUPS_INSUFFICIENT: at least two groups are required")
    if any(len(sample) < 2 for sample in samples):
        raise ValueError("STAT_GROUP_SIZE_INSUFFICIENT: every group requires at least two rows")
    if sum(len(sample) for sample in samples) - len(samples) <= 0:
        raise ValueError("STAT_GROUP_DF_INSUFFICIENT: residual degrees of freedom are insufficient")

    group_statistics = [
        {
            "name": str(name),
            "n": int(len(sample)),
            "mean": _finite(sample.mean()),
            "std": _finite(sample.std(ddof=1)),
        }
        for name, sample in zip(names, samples)
    ]
    _levene_statistic, levene_p = scipy_stats.levene(*samples)
    finite_levene_p = _finite(levene_p)

    if len(samples) == 2:
        equal_variance = finite_levene_p is not None and finite_levene_p > 0.05
        test_result = scipy_stats.ttest_ind(samples[0], samples[1], equal_var=equal_variance)
        sample_one, sample_two = samples
        denominator = len(sample_one) + len(sample_two) - 2
        pooled_variance = (
            ((len(sample_one) - 1) * sample_one.std(ddof=1) ** 2 + (len(sample_two) - 1) * sample_two.std(ddof=1) ** 2)
            / denominator
        )
        pooled_standard_deviation = math.sqrt(pooled_variance) if denominator > 0 else float("nan")
        if not math.isfinite(pooled_standard_deviation):
            effect_size = None
        elif pooled_standard_deviation == 0:
            effect_size = 0.0 if sample_one.mean() == sample_two.mean() else None
        else:
            effect_size = _finite((sample_one.mean() - sample_two.mean()) / pooled_standard_deviation)
        return {
            "method": "t 检验",
            "levene_p": finite_levene_p,
            "stat": _finite(test_result.statistic),
            "p": _finite(test_result.pvalue),
            "df": _finite(test_result.df),
            "effect_size": effect_size,
            "effect_name": "Cohen's d",
            "groups": group_statistics,
        }

    statistic, p_value = scipy_stats.f_oneway(*samples)
    grand_mean = data[dependent].mean()
    sum_squares_between = sum(len(sample) * (sample.mean() - grand_mean) ** 2 for sample in samples)
    sum_squares_total = float(((data[dependent] - grand_mean) ** 2).sum())
    eta_squared = _finite(sum_squares_between / sum_squares_total) if sum_squares_total else None
    return {
        "method": "ANOVA",
        "levene_p": finite_levene_p,
        "stat": _finite(statistic),
        "p": _finite(p_value),
        "effect_size": eta_squared,
        "effect_name": "eta²",
        "groups": group_statistics,
    }


def correlations(frame: pd.DataFrame, columns: list[str]) -> list[dict[str, object]]:
    results: list[dict[str, object]] = []
    for left_index in range(len(columns)):
        for right_index in range(left_index + 1, len(columns)):
            left, right = columns[left_index], columns[right_index]
            pair = _numeric_frame(frame[[left, right]]).dropna()
            if len(pair) < 2 or pair[left].nunique() < 2 or pair[right].nunique() < 2:
                results.append({"x": left, "y": right, "r": None, "p": None})
                continue
            try:
                coefficient, p_value = scipy_stats.pearsonr(pair[left], pair[right])
            except Exception:
                logger.exception("Correlation failed for %s / %s", left, right)
                results.append({"x": left, "y": right, "r": None, "p": None})
                continue
            results.append({"x": left, "y": right, "r": _finite(coefficient), "p": _finite(p_value)})
    return results


def ols_regression(frame: pd.DataFrame, dependent: str, independents: list[str]) -> dict[str, object]:
    if not independents:
        raise ValueError("STAT_REGRESSION_IV_REQUIRED: at least one independent variable is required")
    data = _numeric_frame(frame[[dependent, *independents]]).dropna()
    if data.empty:
        raise ValueError("STAT_REGRESSION_ROWS_REQUIRED: no complete finite rows are available")
    design = sm.add_constant(data[independents])
    model = sm.OLS(data[dependent], design).fit()

    if len(independents) > 1:
        variances = {
            name: _finite(variance_inflation_factor(design.values, index))
            for index, name in enumerate(design.columns)
            if name != "const"
        }
    else:
        variances = {independents[0]: 1.0}
    coefficients = [
        {
            "name": name,
            "coef": _finite(model.params[name]),
            "se": _finite(model.bse[name]),
            "t": _finite(model.tvalues[name]),
            "p": _finite(model.pvalues[name]),
            "vif": None if name == "const" else variances.get(name),
        }
        for name in design.columns
    ]
    return {
        "n": int(model.nobs),
        "r2": _finite(model.rsquared),
        "adj_r2": _finite(model.rsquared_adj),
        "f_p": _finite(model.f_pvalue),
        "coefs": coefficients,
    }
