from __future__ import annotations

import math

import numpy as np
from scipy import stats


def cohen_d(left: np.ndarray, right: np.ndarray) -> float | None:
    n_left, n_right = len(left), len(right)
    denominator = n_left + n_right - 2
    if denominator <= 0:
        return None
    pooled_variance = ((n_left - 1) * left.var(ddof=1) + (n_right - 1) * right.var(ddof=1)) / denominator
    if not math.isfinite(float(pooled_variance)) or pooled_variance < 0:
        return None
    pooled = math.sqrt(float(pooled_variance))
    if pooled == 0:
        return 0.0 if left.mean() == right.mean() else None
    return float((left.mean() - right.mean()) / pooled)


def rank_biserial(u_statistic: float, n_left: int, n_right: int) -> float | None:
    denominator = n_left * n_right
    return None if denominator == 0 else float(2 * u_statistic / denominator - 1)


def eta_squared(samples: list[np.ndarray]) -> float | None:
    combined = np.concatenate(samples)
    grand = combined.mean()
    between = sum(len(sample) * (sample.mean() - grand) ** 2 for sample in samples)
    total = float(((combined - grand) ** 2).sum())
    return None if total == 0 else float(between / total)


def epsilon_squared(kruskal_statistic: float, total_n: int, group_count: int) -> float | None:
    denominator = total_n - group_count
    if denominator <= 0:
        return None
    return float(max(0.0, (kruskal_statistic - group_count + 1) / denominator))


def mean_difference_interval(
    left: np.ndarray,
    right: np.ndarray,
    *,
    alpha: float,
    equal_var: bool,
) -> dict[str, float] | None:
    difference = float(left.mean() - right.mean())
    if equal_var:
        df = len(left) + len(right) - 2
        if df <= 0:
            return None
        pooled = ((len(left) - 1) * left.var(ddof=1) + (len(right) - 1) * right.var(ddof=1)) / df
        standard_error = math.sqrt(float(pooled) * (1 / len(left) + 1 / len(right)))
    else:
        left_term = float(left.var(ddof=1) / len(left))
        right_term = float(right.var(ddof=1) / len(right))
        standard_error = math.sqrt(left_term + right_term)
        denominator = left_term ** 2 / (len(left) - 1) + right_term ** 2 / (len(right) - 1)
        df = (left_term + right_term) ** 2 / denominator if denominator else 0
    if not math.isfinite(standard_error) or df <= 0:
        return None
    margin = float(stats.t.ppf(1 - alpha / 2, df) * standard_error)
    return {"level": 1 - alpha, "lower": difference - margin, "upper": difference + margin}
