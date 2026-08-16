from __future__ import annotations

import numpy as np
import pandas as pd

from ..statistics.common import group_compare
from ..statistics.contracts import GroupCompareParams


def _aggregate(frame: pd.DataFrame, keys: list[str], value: str, label: str) -> pd.DataFrame:
    missing = [column for column in [*keys, value] if column not in frame.columns]
    if missing:
        raise ValueError(f"ENTERPRISE_COLUMN_MISSING: {', '.join(missing)}")
    data = frame[[*keys, value]].copy()
    data[value] = pd.to_numeric(data[value], errors="coerce").replace([np.inf, -np.inf], np.nan)
    grouped = data.groupby(keys, dropna=False, sort=True, observed=True)[value].sum(min_count=1).reset_index()
    return grouped.rename(columns={value: label})


def variance_analysis(
    actual: pd.DataFrame,
    comparison: pd.DataFrame,
    keys: list[str],
    value: str,
    *,
    comparison_kind: str = "benchmark",
) -> dict[str, object]:
    actual_aggregated = _aggregate(actual, keys, value, "__actual")
    comparison_aggregated = _aggregate(comparison, keys, value, "__comparison")
    merged = actual_aggregated.merge(comparison_aggregated, on=keys, how="outer", indicator=True)
    coverage_actual = float(actual_aggregated["__actual"].sum(min_count=1))
    coverage_comparison = float(comparison_aggregated["__comparison"].sum(min_count=1))
    matched = merged[
        (merged["_merge"] == "both")
        & merged["__actual"].notna()
        & merged["__comparison"].notna()
    ]
    if matched.empty:
        raise ValueError("ENTERPRISE_VARIANCE_NO_OVERLAP: actual and comparison have no matched keys")
    actual_total = float(matched["__actual"].sum())
    comparison_total = float(matched["__comparison"].sum())
    total_variance = actual_total - comparison_total
    rows: list[dict[str, object]] = []
    for record in merged.to_dict(orient="records"):
        state = record.pop("_merge")
        actual_value = record.pop("__actual")
        comparison_value = record.pop("__comparison")
        if state == "left_only" or pd.isna(comparison_value):
            status, absolute, percent = "comparison-missing", None, None
        elif state == "right_only" or pd.isna(actual_value):
            status, absolute, percent = "actual-missing", None, None
        else:
            absolute = float(actual_value) - float(comparison_value)
            if float(comparison_value) == 0:
                status, percent = "comparison-zero", None
            else:
                status, percent = "ok", absolute / float(comparison_value)
        rows.append(
            {
                **{key: (None if pd.isna(record[key]) else record[key]) for key in keys},
                "actual": None if pd.isna(actual_value) else float(actual_value),
                "comparison": None if pd.isna(comparison_value) else float(comparison_value),
                "absoluteVariance": absolute,
                "percentVariance": percent,
                "contributionToNetVariance": None if absolute is None or total_variance == 0 else absolute / total_variance,
                "status": status,
            }
        )

    samples = pd.concat(
        [
            pd.DataFrame({"__sample": "actual", "__value": pd.to_numeric(actual[value], errors="coerce")}),
            pd.DataFrame({"__sample": "comparison", "__value": pd.to_numeric(comparison[value], errors="coerce")}),
        ],
        ignore_index=True,
    )
    warnings: list[dict[str, object]] = []
    try:
        statistical = group_compare(
            samples,
            GroupCompareParams(dependent="__value", group="__sample", method="auto"),
        )
        warnings.extend(statistical["warnings"])
    except ValueError:
        statistical = None
        warnings.append(
            {
                "code": "VARIANCE_STATISTICAL_COMPARISON_UNAVAILABLE",
                "message": "The actual and comparison samples were insufficient for a statistical interval or test",
                "retryable": False,
            }
        )
    return {
        "comparisonKind": comparison_kind,
        "keys": keys,
        "value": value,
        "rows": rows,
        "totals": {"actual": actual_total, "comparison": comparison_total, "variance": total_variance},
        "coverageTotals": {"actual": coverage_actual, "comparison": coverage_comparison},
        "statisticalComparison": statistical,
        "warnings": warnings,
        "explanations": [
            {"kind": "observed", "text": "Absolute and percent variances are arithmetic results under the declared keys and value field."},
            {"kind": "inference", "text": "Large contributions identify where to investigate; they do not by themselves identify a cause."},
            {"kind": "assumption", "text": "Actual and comparison rows use aligned definitions, coverage, units, and periods."},
        ],
    }
