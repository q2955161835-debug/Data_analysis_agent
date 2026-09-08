from __future__ import annotations

import math

import numpy as np
import pandas as pd
from scipy import stats

from .assumptions import assess_group_assumptions
from .contracts import GroupCompareParams
from .effect_sizes import (
    cohen_d,
    epsilon_squared,
    eta_squared,
    mean_difference_interval,
    rank_biserial,
)
from .survey import descriptives, ols_regression


def _finite(value: object) -> float | None:
    if pd.isna(value):
        return None
    converted = float(value)
    return converted if math.isfinite(converted) else None


def _samples(frame: pd.DataFrame, dependent: str, group: str) -> tuple[list[str], list[np.ndarray]]:
    missing = [field for field in [dependent, group] if field not in frame.columns]
    if missing:
        raise ValueError(f"STAT_COLUMN_MISSING: {', '.join(missing)}")
    data = frame[[dependent, group]].copy()
    data[dependent] = pd.to_numeric(data[dependent], errors="coerce").replace([np.inf, -np.inf], np.nan)
    data = data.dropna()
    grouped = data.groupby(group, sort=True)[dependent]
    names = [str(name) for name in grouped.groups]
    samples = [grouped.get_group(name).to_numpy(dtype=float) for name in grouped.groups]
    if len(samples) < 2:
        raise ValueError("STAT_GROUPS_INSUFFICIENT: at least two groups are required")
    if any(len(sample) < 2 for sample in samples):
        raise ValueError("STAT_GROUP_SIZE_INSUFFICIENT: every group requires at least two rows")
    return names, samples


def _warning(code: str, message: str) -> dict[str, object]:
    return {"code": code, "message": message, "retryable": False}


def group_compare(frame: pd.DataFrame, params: GroupCompareParams) -> dict[str, object]:
    names, samples = _samples(frame, params.dependent, params.group)
    assumptions = assess_group_assumptions(samples, alpha=params.alpha)
    all_normal = all(bool(item["normal"]) for item in assumptions["normality"])  # type: ignore[index]
    equal_variance = bool(assumptions["variance"]["equal"])  # type: ignore[index]
    method = params.method
    warnings: list[dict[str, object]] = []
    if method == "auto":
        if len(samples) == 2:
            if all_normal:
                method = "t" if equal_variance else "welch"
                reason = "all groups passed normality; variance result selected pooled t" if equal_variance else "all groups passed normality; unequal variance selected Welch t"
            else:
                method = "mann-whitney"
                reason = "non-normal group result selected Mann-Whitney"
                warnings.append(_warning("STAT_PARAMETRIC_ASSUMPTION_FAILED", "A non-parametric test was selected because normality failed"))
        else:
            if all_normal and equal_variance:
                method = "anova"
                reason = "all groups passed normality and equal variance; selected ANOVA"
            else:
                method = "kruskal"
                reason = "non-normal or unequal-variance result selected Kruskal-Wallis"
                warnings.append(_warning("STAT_PARAMETRIC_ASSUMPTION_FAILED", "A non-parametric test was selected because assumptions failed"))
    else:
        reason = f"explicit method requested: {method}"
        if method in {"t", "anova"} and (not all_normal or not equal_variance):
            warnings.append(_warning("STAT_PARAMETRIC_ASSUMPTION_FAILED", "The requested parametric test has failed assumptions"))
        elif method == "welch" and not all_normal:
            warnings.append(_warning("STAT_PARAMETRIC_ASSUMPTION_FAILED", "Welch t still assumes approximately normal groups"))

    if method in {"t", "welch", "mann-whitney"} and len(samples) != 2:
        raise ValueError(f"STAT_METHOD_GROUP_COUNT_INVALID: {method} requires exactly two groups")

    confidence_interval: dict[str, float] | None = None
    if method == "t":
        result = stats.ttest_ind(samples[0], samples[1], equal_var=True)
        effect = {"name": "Cohen's d", "value": cohen_d(samples[0], samples[1])}
        confidence_interval = mean_difference_interval(samples[0], samples[1], alpha=params.alpha, equal_var=True)
    elif method == "welch":
        result = stats.ttest_ind(samples[0], samples[1], equal_var=False)
        effect = {"name": "Cohen's d", "value": cohen_d(samples[0], samples[1])}
        confidence_interval = mean_difference_interval(samples[0], samples[1], alpha=params.alpha, equal_var=False)
    elif method == "mann-whitney":
        result = stats.mannwhitneyu(samples[0], samples[1], alternative="two-sided")
        effect = {"name": "rank-biserial", "value": rank_biserial(float(result.statistic), len(samples[0]), len(samples[1]))}
    elif method == "anova":
        result = stats.f_oneway(*samples)
        effect = {"name": "eta-squared", "value": eta_squared(samples)}
    else:
        result = stats.kruskal(*samples)
        effect = {"name": "epsilon-squared", "value": epsilon_squared(float(result.statistic), sum(map(len, samples)), len(samples))}

    p_value = _finite(result.pvalue)
    if len(samples) > 2:
        warnings.append(_warning("STAT_POSTHOC_REQUIRED", "Any pairwise follow-up requires a declared multiplicity-controlled post-hoc method"))
    groups = [
        {
            "name": name,
            "n": len(sample),
            "mean": _finite(sample.mean()),
            "std": _finite(sample.std(ddof=1)),
        }
        for name, sample in zip(names, samples)
    ]
    return {
        "method": method,
        "selectionReason": reason,
        "alpha": params.alpha,
        "statistic": _finite(result.statistic),
        "pValue": p_value,
        "effectSize": effect,
        "confidenceInterval": confidence_interval,
        "groups": groups,
        "assumptions": assumptions,
        "warnings": warnings,
    }


def correlation_analysis(
    frame: pd.DataFrame,
    fields: list[str],
    method: str,
) -> dict[str, object]:
    missing = [field for field in fields if field not in frame.columns]
    if missing:
        raise ValueError(f"STAT_COLUMN_MISSING: {', '.join(missing)}")
    function = {"pearson": stats.pearsonr, "spearman": stats.spearmanr, "kendall": stats.kendalltau}[method]
    pairs: list[dict[str, object]] = []
    for left_index, left in enumerate(fields):
        for right in fields[left_index + 1:]:
            pair = frame[[left, right]].apply(pd.to_numeric, errors="coerce").replace([np.inf, -np.inf], np.nan).dropna()
            if len(pair) < 3 or pair[left].nunique() < 2 or pair[right].nunique() < 2:
                pairs.append({"x": left, "y": right, "n": len(pair), "coefficient": None, "pValue": None})
                continue
            result = function(pair[left], pair[right])
            pairs.append({
                "x": left,
                "y": right,
                "n": len(pair),
                "coefficient": _finite(result.statistic),
                "pValue": _finite(result.pvalue),
            })
    return {"method": method, "pairs": pairs, "warnings": []}


def regression_analysis(frame: pd.DataFrame, dependent: str, predictors: list[str]) -> dict[str, object]:
    missing = [field for field in [dependent, *predictors] if field not in frame.columns]
    if missing:
        raise ValueError(f"STAT_COLUMN_MISSING: {', '.join(missing)}")
    return {**ols_regression(frame, dependent, predictors), "warnings": []}


def descriptive_analysis(frame: pd.DataFrame, fields: list[str]) -> dict[str, object]:
    missing = [field for field in fields if field not in frame.columns]
    if missing:
        raise ValueError(f"STAT_COLUMN_MISSING: {', '.join(missing)}")
    result = descriptives(frame, fields)
    records = [
        {"field": str(name), **{column: _finite(value) for column, value in row.items()}}
        for name, row in result.iterrows()
    ]
    return {"fields": records, "warnings": []}
