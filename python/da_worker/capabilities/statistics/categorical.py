from __future__ import annotations

import math

import numpy as np
import pandas as pd
from scipy import stats
from statsmodels.stats.multitest import multipletests

from .categorical_contracts import ContingencyParams, FrequencyParams


def check_fields(frame: pd.DataFrame, fields: list[str]) -> None:
    if any(field not in frame.columns for field in fields):
        raise ValueError("STAT_COLUMN_MISSING: a requested column is missing")
    if not frame.columns.is_unique:
        raise ValueError("STAT_COLUMNS_DUPLICATE: columns must be unique")


def levels(series: pd.Series) -> list:
    values = series.dropna().unique().tolist()
    if any(isinstance(value, (int, float)) and not math.isfinite(value) for value in values):
        raise ValueError("STAT_CATEGORY_NONFINITE: category codes must be finite")
    if len(values) > 100:
        raise ValueError("STAT_CATEGORY_LIMIT: at most 100 levels per categorical field")
    return sorted(values, key=lambda value: (str(type(value)), str(value)))


def warning(code: str, message: str) -> dict:
    return {"code": code, "message": message, "retryable": False}


def frequency_analysis(frame: pd.DataFrame, params: FrequencyParams) -> dict:
    check_fields(frame, params.fields)
    rows = []
    for field in params.fields:
        series = frame[field]
        valid = int(series.notna().sum())
        denominator = len(frame) if params.denominator == "all" else valid
        for category in levels(series):
            count = int((series == category).sum())
            rows.append({"field": field, "category": category, "missing": False, "count": count,
                         "percent": 100 * count / denominator if denominator else None,
                         "denominator": denominator, "n_valid": valid, "n_total": len(frame)})
        missing = len(frame) - valid
        if missing:
            rows.append({"field": field, "category": None, "missing": True, "count": missing,
                         "percent": 100 * missing / len(frame) if params.denominator == "all" else None,
                         "denominator": len(frame) if params.denominator == "all" else None,
                         "n_valid": valid, "n_total": len(frame)})
    return {"method": "categorical-frequency", "denominator_basis": params.denominator, "rows": rows, "warnings": []}


def contingency_analysis(frame: pd.DataFrame, params: ContingencyParams) -> dict:
    check_fields(frame, [params.dependent, *params.predictors])
    results, rows, warnings = [], [], []
    for field in params.predictors:
        data = frame[[field, params.dependent]].dropna()
        categories, outcomes = levels(data[field]), levels(data[params.dependent])
        if len(categories) < 2 or len(outcomes) < 2:
            raise ValueError("STAT_CONTINGENCY_LEVELS: every tested variable requires at least two observed levels")
        observed = np.asarray([[int(((data[field] == category) & (data[params.dependent] == outcome)).sum())
                                for outcome in outcomes] for category in categories], dtype=int)
        chi2 = stats.chi2_contingency(observed, correction=False)
        sparse = bool(np.any(chi2.expected_freq < 5))
        method = "fisher" if params.method == "auto" and sparse and observed.shape == (2, 2) else params.method
        if method == "auto":
            method = "chi2"
        if method == "fisher" and observed.shape != (2, 2):
            raise ValueError("STAT_FISHER_REQUIRES_2X2: Fisher exact currently requires a 2x2 table")
        p_value = float(stats.fisher_exact(observed, alternative="two-sided").pvalue) if method == "fisher" else float(chi2.pvalue)
        result = {"field": field, "dependent": params.dependent, "method": method, "n": len(data),
                  "n_dropped": len(frame) - len(data), "statistic": float(chi2.statistic) if method == "chi2" else None,
                  "df": int(chi2.dof) if method == "chi2" else None, "p_value": p_value,
                  "cramers_v": math.sqrt(float(chi2.statistic) / (len(data) * min(observed.shape[0] - 1, observed.shape[1] - 1))),
                  "minimum_expected": float(chi2.expected_freq.min()), "expected_below_5": int((chi2.expected_freq < 5).sum()),
                  "asymptotic_warning": method == "chi2" and sparse,
                  "categories": categories, "outcomes": outcomes, "observed": observed.tolist(), "expected": chi2.expected_freq.tolist()}
        results.append(result)
        if result["asymptotic_warning"]:
            warnings.append(warning("STAT_SPARSE_CONTINGENCY", f"{field}: small expected counts make the asymptotic chi-square p-value unreliable"))
        for index, category in enumerate(categories):
            row = {"field": field, "category": category, "n": len(data), "method": method,
                   "statistic": result["statistic"], "df": result["df"], "p_value": p_value, "cramers_v": result["cramers_v"]}
            for column, outcome in enumerate(outcomes):
                row.update({f"group_{column}": outcome, f"count_{column}": int(observed[index, column]),
                            f"group_percent_{column}": 100 * int(observed[index, column]) / int(observed[:, column].sum())})
            rows.append(row)
    adjusted = multipletests([item["p_value"] for item in results], method="holm")[1] if params.adjustment == "holm" else [item["p_value"] for item in results]
    for result, p_value in zip(results, adjusted):
        result["adjusted_p_value"] = float(p_value)
        for row in rows:
            if row["field"] == result["field"]:
                row["adjusted_p_value"] = float(p_value)
    if len(results) > 1 and params.adjustment == "none":
        warnings.append(warning("STAT_MULTIPLE_TESTS_UNADJUSTED", "Multiple exploratory tests were reported without multiplicity correction"))
    return {"method": "categorical-contingency", "adjustment": params.adjustment, "missing_rule": "pairwise-complete",
            "tests": results, "rows": rows, "warnings": warnings}
