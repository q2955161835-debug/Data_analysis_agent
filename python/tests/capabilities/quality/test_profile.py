from __future__ import annotations

from pathlib import Path

import pandas as pd

from da_worker.capabilities.quality.contracts import FieldSpec, QualityRule
from da_worker.capabilities.quality.profile import profile_quality


FIXTURE = Path(__file__).resolve().parents[4] / "tests" / "fixtures" / "data" / "quality-problems.csv"


def _fields() -> list[FieldSpec]:
    return [
        FieldSpec(name="id", logical_type="identifier", nullable=False),
        FieldSpec(name="name", logical_type="text", nullable=False),
        FieldSpec(name="category", logical_type="category", nullable=False),
        FieldSpec(name="amount", logical_type="number", nullable=False),
        FieldSpec(name="start_date", logical_type="date", nullable=False),
        FieldSpec(name="end_date", logical_type="date", nullable=False),
        FieldSpec(name="region", logical_type="category", nullable=True),
    ]


def _rules() -> list[QualityRule]:
    return [
        QualityRule(field="name", kind="required"),
        QualityRule(field="id", kind="unique"),
        QualityRule(field="amount", kind="range", args={"min": 0, "max": 100}),
        QualityRule(field="category", kind="set", args={"values": ["A", "B"]}),
        QualityRule(field="id", kind="regex", args={"pattern": r"^\d{3}$"}),
        QualityRule(field="end_date", kind="date_order", args={"startField": "start_date"}),
    ]


def test_profile_reports_denominators_severity_drift_and_nonfatal_outliers() -> None:
    frame = pd.read_csv(FIXTURE, dtype="string", keep_default_na=False, na_values=[""])

    report = profile_quality(frame, _fields(), _rules())

    assert report["rows"] == 7
    assert report["schemaDrift"] == {
        "missingFields": ["region"],
        "unexpectedFields": ["legacy"],
        "count": 2,
        "rate": 2 / 8,
        "sampleDenominator": 8,
        "severity": "error",
    }
    assert report["duplicates"] == {
        "exactDuplicateRows": 2,
        "exactDuplicateExcessRows": 1,
        "count": 2,
        "rate": 2 / 7,
        "sampleDenominator": 7,
        "severity": "warning",
    }
    by_rule = {(item["field"], item["kind"]): item for item in report["rules"]}
    assert by_rule[("name", "required")]["violations"] == {
        "count": 1,
        "rate": 1 / 7,
        "sampleDenominator": 7,
    }
    assert by_rule[("id", "unique")]["violations"]["count"] == 2
    assert by_rule[("amount", "range")]["violations"]["count"] == 1
    assert by_rule[("category", "set")]["violations"]["count"] == 2
    assert by_rule[("end_date", "date_order")]["violations"]["count"] == 2
    assert all(item["severity"] in {"warning", "error"} for item in report["rules"])
    amount_signal = next(item for item in report["statisticalSignals"] if item["field"] == "amount")
    assert amount_signal["kind"] == "iqr_outlier"
    assert amount_signal["count"] == 1
    assert amount_signal["sampleDenominator"] == 7
    assert amount_signal["severity"] == "info"


def test_profile_field_metrics_include_count_rate_and_sample_denominator() -> None:
    frame = pd.read_csv(FIXTURE, dtype="string", keep_default_na=False, na_values=[""])

    report = profile_quality(frame, _fields(), [])

    name = next(item for item in report["fields"] if item["field"] == "name")
    assert name["count"] == 6
    assert name["missingCount"] == 1
    assert name["missingRate"] == 1 / 7
    assert name["sampleDenominator"] == 7
