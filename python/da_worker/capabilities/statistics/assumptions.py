from __future__ import annotations

import math

import numpy as np
from scipy import stats


def _finite(value: object) -> float | None:
    converted = float(value)
    return converted if math.isfinite(converted) else None


def assess_group_assumptions(samples: list[np.ndarray], *, alpha: float) -> dict[str, object]:
    normality: list[dict[str, object]] = []
    for index, sample in enumerate(samples):
        values = np.asarray(sample, dtype=float)
        if len(values) < 3:
            normality.append({
                "groupIndex": index,
                "statistic": None,
                "pValue": None,
                "normal": False,
                "reason": "fewer than three observations",
            })
            continue
        if len(values) > 5000:
            generator = np.random.default_rng(42)
            values = values[generator.choice(len(values), size=5000, replace=False)]
        result = stats.shapiro(values)
        p_value = _finite(result.pvalue)
        normality.append({
            "groupIndex": index,
            "statistic": _finite(result.statistic),
            "pValue": p_value,
            "normal": bool(p_value is not None and p_value > alpha),
            "reason": "Shapiro-Wilk p-value exceeds alpha" if p_value is not None and p_value > alpha else "Shapiro-Wilk rejects normality",
        })
    if len(samples) < 2:
        variance = {"statistic": None, "pValue": None, "equal": False, "reason": "fewer than two groups"}
    else:
        result = stats.levene(*samples, center="median")
        p_value = _finite(result.pvalue)
        variance = {
            "statistic": _finite(result.statistic),
            "pValue": p_value,
            "equal": bool(p_value is not None and p_value > alpha),
            "reason": "Levene p-value exceeds alpha" if p_value is not None and p_value > alpha else "Levene rejects equal variance",
        }
    return {"alpha": alpha, "normality": normality, "variance": variance}
