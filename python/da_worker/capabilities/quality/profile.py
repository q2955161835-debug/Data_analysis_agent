from __future__ import annotations

import math

import pandas as pd

from .contracts import FieldSpec, QualityRule
from .rules import evaluate_rule, missing_mask


def _rate(count: int, denominator: int) -> float:
    return count / denominator if denominator else 0.0


def _field_metrics(frame: pd.DataFrame, fields: list[FieldSpec]) -> list[dict[str, object]]:
    denominator = len(frame)
    metrics: list[dict[str, object]] = []
    for field in fields:
        if field.name not in frame.columns:
            missing_count = denominator
            present_count = 0
            distinct_count = 0
        else:
            series = frame[field.name]
            missing = missing_mask(series)
            missing_count = int(missing.sum())
            present_count = denominator - missing_count
            distinct_count = int(series[~missing].nunique(dropna=True))
        severity = "error" if missing_count and not field.nullable else ("warning" if missing_count else "info")
        metrics.append(
            {
                "field": field.name,
                "logicalType": field.logical_type,
                "count": present_count,
                "missingCount": missing_count,
                "missingRate": _rate(missing_count, denominator),
                "sampleDenominator": denominator,
                "distinctCount": distinct_count,
                "severity": severity,
            }
        )
    return metrics


def _rule_severity(rule: QualityRule) -> str:
    return "error" if rule.kind in {"required", "unique", "date_order"} else "warning"


def _rule_results(frame: pd.DataFrame, rules: list[QualityRule]) -> list[dict[str, object]]:
    denominator = len(frame)
    results: list[dict[str, object]] = []
    for rule in rules:
        mask = evaluate_rule(frame, rule)
        count = int(mask.sum())
        results.append(
            {
                "field": rule.field,
                "kind": rule.kind,
                "args": rule.args,
                "violations": {
                    "count": count,
                    "rate": _rate(count, denominator),
                    "sampleDenominator": denominator,
                },
                "severity": _rule_severity(rule),
                "status": "failed" if count else "passed",
            }
        )
    return results


def _outlier_signals(frame: pd.DataFrame, fields: list[FieldSpec]) -> list[dict[str, object]]:
    signals: list[dict[str, object]] = []
    for field in fields:
        if field.name not in frame.columns or field.logical_type not in {"integer", "number"}:
            continue
        numeric = pd.to_numeric(frame[field.name], errors="coerce").dropna()
        denominator = len(numeric)
        if denominator < 4:
            continue
        q1 = float(numeric.quantile(0.25))
        q3 = float(numeric.quantile(0.75))
        iqr = q3 - q1
        lower = q1 - 1.5 * iqr
        upper = q3 + 1.5 * iqr
        count = int(((numeric < lower) | (numeric > upper)).sum())
        signals.append(
            {
                "field": field.name,
                "kind": "iqr_outlier",
                "count": count,
                "rate": _rate(count, denominator),
                "sampleDenominator": denominator,
                "lowerFence": lower if math.isfinite(lower) else None,
                "upperFence": upper if math.isfinite(upper) else None,
                "severity": "info",
                "interpretation": "statistical signal; requires domain review before treatment",
            }
        )
    return signals


def profile_quality(
    frame: pd.DataFrame,
    fields: list[FieldSpec],
    rules: list[QualityRule],
) -> dict[str, object]:
    expected = [field.name for field in fields]
    actual = [str(column) for column in frame.columns]
    missing_fields = [name for name in expected if name not in actual]
    unexpected_fields = [name for name in actual if name not in expected]
    drift_severity = "error" if missing_fields else ("warning" if unexpected_fields else "info")
    exact_duplicate_rows = int(frame.duplicated(keep=False).sum())
    exact_duplicate_excess = int(frame.duplicated(keep="first").sum())
    drift_count = len(missing_fields) + len(unexpected_fields)
    drift_denominator = len(set(expected) | set(actual))
    return {
        "schemaVersion": "1.0",
        "rows": len(frame),
        "columns": len(frame.columns),
        "schemaDrift": {
            "missingFields": missing_fields,
            "unexpectedFields": unexpected_fields,
            "count": drift_count,
            "rate": _rate(drift_count, drift_denominator),
            "sampleDenominator": drift_denominator,
            "severity": drift_severity,
        },
        "duplicates": {
            "exactDuplicateRows": exact_duplicate_rows,
            "exactDuplicateExcessRows": exact_duplicate_excess,
            "count": exact_duplicate_rows,
            "rate": _rate(exact_duplicate_rows, len(frame)),
            "sampleDenominator": len(frame),
            "severity": "warning" if exact_duplicate_rows else "info",
        },
        "fields": _field_metrics(frame, fields),
        "rules": _rule_results(frame, rules),
        "statisticalSignals": _outlier_signals(frame, fields),
    }
