from __future__ import annotations

import math

import numpy as np
import pandas as pd
from scipy import stats


def kmo_bartlett(items: pd.DataFrame) -> dict[str, object]:
    data = items.apply(pd.to_numeric, errors="coerce").replace([np.inf, -np.inf], np.nan).dropna()
    if data.shape[1] < 3 or len(data) < 5:
        raise ValueError("STAT_FACTOR_INPUT_INSUFFICIENT: at least three items and five complete rows are required")
    correlation = data.corr().to_numpy(dtype=float)
    determinant = float(np.linalg.det(correlation))
    if not math.isfinite(determinant) or determinant <= 0:
        raise ValueError("STAT_FACTOR_CORRELATION_SINGULAR: correlation matrix must be positive definite")
    try:
        inverse = np.linalg.inv(correlation)
    except np.linalg.LinAlgError as exc:
        raise ValueError("STAT_FACTOR_CORRELATION_SINGULAR: correlation matrix is singular") from exc
    scale = np.sqrt(np.outer(np.diag(inverse), np.diag(inverse)))
    partial = -inverse / scale
    np.fill_diagonal(partial, 0.0)
    squared_correlations = correlation ** 2
    np.fill_diagonal(squared_correlations, 0.0)
    squared_partials = partial ** 2
    numerator = float(squared_correlations.sum())
    denominator = numerator + float(squared_partials.sum())
    kmo = numerator / denominator if denominator else float("nan")
    p = correlation.shape[0]
    df = p * (p - 1) / 2
    chi2 = -(len(data) - 1 - (2 * p + 5) / 6) * math.log(determinant)
    return {
        "n": len(data),
        "items": p,
        "kmo": float(kmo) if math.isfinite(kmo) else None,
        "bartlett": {
            "chi2": float(chi2),
            "df": int(df),
            "pValue": float(stats.chi2.sf(chi2, df)),
        },
        "warnings": [],
    }
