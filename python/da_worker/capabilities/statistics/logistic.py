from __future__ import annotations

import math
import warnings

import numpy as np
import pandas as pd
from scipy.optimize import linprog
import statsmodels.api as sm
from statsmodels.tools.sm_exceptions import ConvergenceWarning, PerfectSeparationError, PerfectSeparationWarning

from .categorical import check_fields, levels, warning
from .categorical_contracts import LogisticParams


def _category_key(value):
    if pd.isna(value):
        return None
    if isinstance(value, (int, float, np.number)) and not isinstance(value, (bool, np.bool_)):
        if not math.isfinite(value):
            raise ValueError("STAT_CATEGORY_NONFINITE: category codes must be finite")
        return str(int(value)) if float(value).is_integer() else str(value)
    return str(value)


def _assert_no_separation(design: np.ndarray, outcome: np.ndarray) -> None:
    # A finite MLE cannot exist if a direction improves at least one observation
    # without worsening another. Scaling makes the sum of margins at least one.
    signed = design * (2 * outcome - 1)[:, None]
    scale = np.maximum(np.max(np.abs(signed), axis=0), 1.0)
    signed = signed / scale
    result = linprog(np.zeros(design.shape[1]), A_ub=np.vstack([-signed, -signed.sum(axis=0)]),
                     b_ub=np.r_[np.zeros(len(outcome)), -1.0], bounds=[(None, None)] * design.shape[1], method="highs")
    if result.status == 0:
        raise ValueError("STAT_LOGISTIC_SEPARATION: complete or quasi-complete separation prevents finite MLE")
    if result.status != 2:
        raise ValueError("STAT_LOGISTIC_DIAGNOSTIC_FAILED: separation diagnostic could not conclude")


def logistic_analysis(frame: pd.DataFrame, params: LogisticParams) -> dict:
    check_fields(frame, [params.dependent, *params.predictors])
    data = frame[[params.dependent, *params.predictors]].copy()
    for field in [params.dependent, *params.categorical]:
        data[field] = data[field].map(_category_key)
    positive = _category_key(params.positive)
    all_outcomes = levels(data[params.dependent])
    if len(all_outcomes) != 2 or positive not in all_outcomes:
        raise ValueError("STAT_LOGISTIC_OUTCOME: the outcome must have two levels including the explicit positive level")
    for field in params.predictors:
        if field not in params.categorical:
            try:
                data[field] = pd.to_numeric(data[field], errors="raise")
            except (ValueError, TypeError) as exc:
                raise ValueError("STAT_LOGISTIC_NUMERIC_REQUIRED: non-numeric predictors need explicit categorical references") from exc
            if np.isinf(data[field].dropna().to_numpy(dtype=float)).any():
                raise ValueError("STAT_LOGISTIC_NONFINITE: infinite predictor values are invalid")
    data = data.dropna()
    if len(data) < 3 or data[params.dependent].nunique() != 2:
        raise ValueError("STAT_LOGISTIC_SAMPLE: both outcome levels need complete observations")
    outcome = (data[params.dependent] == positive).to_numpy(dtype=float)
    columns = [np.ones(len(data))]
    terms = [{"term": "Intercept", "field": None, "level": None, "reference": None}]
    encoding = {}
    for field in params.predictors:
        if field in params.categorical:
            categories = levels(data[field])
            reference = _category_key(params.categorical[field])
            if reference not in categories or len(categories) < 2:
                raise ValueError("STAT_LOGISTIC_REFERENCE: reference and a comparison level must remain after missing-row removal")
            encoding[field] = {"reference": reference, "levels": categories}
            for category in categories:
                if category == reference:
                    continue
                columns.append((data[field] == category).to_numpy(dtype=float))
                terms.append({"term": f"{field}[{category}]", "field": field, "level": category, "reference": reference})
        else:
            columns.append(data[field].to_numpy(dtype=float))
            terms.append({"term": field, "field": field, "level": None, "reference": None})
    design = np.column_stack(columns)
    if len(data) <= design.shape[1] or design.shape[1] > 200:
        raise ValueError("STAT_LOGISTIC_SAMPLE: insufficient observations or too many parameters")
    if np.linalg.matrix_rank(design) != design.shape[1]:
        raise ValueError("STAT_LOGISTIC_RANK_DEFICIENT: predictors are collinear or constant")
    _assert_no_separation(design, outcome)
    try:
        with warnings.catch_warnings():
            warnings.simplefilter("error", PerfectSeparationWarning)
            warnings.simplefilter("error", ConvergenceWarning)
            warnings.simplefilter("error", RuntimeWarning)
            fitted = sm.Logit(outcome, design, missing="raise").fit(disp=False, maxiter=params.max_iterations)
    except (PerfectSeparationError, PerfectSeparationWarning) as exc:
        raise ValueError("STAT_LOGISTIC_SEPARATION: finite MLE does not exist") from exc
    except (ConvergenceWarning, RuntimeWarning, np.linalg.LinAlgError) as exc:
        raise ValueError("STAT_LOGISTIC_NOT_CONVERGED: a stable finite MLE was not obtained") from exc
    interval = np.asarray(fitted.conf_int(alpha=params.alpha))
    if not fitted.mle_retvals.get("converged") or not all(np.isfinite(values).all() for values in
            [fitted.params, fitted.bse, fitted.pvalues, interval]) or np.any(fitted.bse <= 0):
        raise ValueError("STAT_LOGISTIC_NOT_CONVERGED: estimates or uncertainty are not finite")
    rows = []
    for index, term in enumerate(terms):
        try:
            odds_ratio, low, high = (math.exp(value) for value in [fitted.params[index], *interval[index]])
        except OverflowError as exc:
            raise ValueError("STAT_LOGISTIC_UNSTABLE_INTERVAL: odds ratio interval overflows") from exc
        if min(odds_ratio, low, high) <= 0:
            raise ValueError("STAT_LOGISTIC_UNSTABLE_INTERVAL: odds ratio interval underflows")
        rows.append({**term, "coefficient": float(fitted.params[index]), "standard_error": float(fitted.bse[index]),
                     "z": float(fitted.tvalues[index]), "p_value": float(fitted.pvalues[index]),
                     "odds_ratio": odds_ratio, "ci_lower": low, "ci_upper": high})
    events = int(outcome.sum())
    epv = min(events, len(data) - events) / (design.shape[1] - 1)
    issues = [warning("STAT_LOGISTIC_LOW_EVENTS", "Few observations in the smaller outcome class per parameter; estimates may be unstable")] if epv < 10 else []
    return {"method": "binary-logistic-mle", "dependent": params.dependent, "positive": positive,
            "negative": next(value for value in all_outcomes if value != positive), "categorical_encoding": encoding,
            "n_total": len(frame), "n_complete": len(data), "n_dropped": len(frame) - len(data),
            "events": events, "non_events": len(data) - events, "missing_rule": "complete-case", "confidence_level": 1 - params.alpha,
            "converged": True, "log_likelihood": float(fitted.llf), "aic": float(fitted.aic), "bic": float(fitted.bic),
            "lr_statistic": float(fitted.llr), "lr_p_value": float(fitted.llr_pvalue), "pseudo_r_squared": float(fitted.prsquared),
            "smaller_class_per_parameter": epv, "rows": rows, "warnings": issues}
