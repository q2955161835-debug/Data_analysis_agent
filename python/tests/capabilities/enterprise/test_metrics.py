from __future__ import annotations

import pandas as pd
import pytest
from pydantic import ValidationError

from da_worker.capabilities.enterprise.contracts import MetricDefinition
from da_worker.capabilities.enterprise.metrics import compute_metrics


def _orders() -> pd.DataFrame:
    return pd.DataFrame(
        {
            "order_id": ["o1", "o1", "o2", "o3"],
            "customer_id": ["c1", "c1", "c2", "c3"],
            "region": ["east", "east", "west", "west"],
            "ordered_at": [
                "2026-01-31T23:30:00-05:00",
                "2026-01-31T23:45:00-05:00",
                "2026-02-02T09:00:00-05:00",
                "2026-02-03T09:00:00-05:00",
            ],
            "revenue": [100.0, 25.0, 80.0, 40.0],
            "units": [2.0, 0.0, 0.0, 0.0],
        }
    )


def test_metrics_make_zero_denominators_dedup_periods_and_dimension_conservation_explicit() -> None:
    definitions = [
        MetricDefinition(
            id="revenue_by_region",
            label="Revenue",
            numerator_field="revenue",
            aggregation="sum",
            dimensions=["region"],
            time_field="ordered_at",
            time_grain="month",
            timezone="America/New_York",
            unit="USD",
        ),
        MetricDefinition(
            id="orders",
            label="Orders",
            numerator_field="order_id",
            aggregation="nunique",
            dimensions=[],
            unit="orders",
        ),
        MetricDefinition(
            id="revenue_per_unit",
            label="Revenue per unit",
            numerator_field="revenue",
            denominator_field="units",
            aggregation="ratio",
            dimensions=["region"],
            unit="USD/unit",
        ),
        MetricDefinition(
            id="total_revenue",
            label="Total revenue",
            numerator_field="revenue",
            aggregation="sum",
            dimensions=[],
            unit="USD",
        ),
    ]

    table = compute_metrics(_orders(), definitions)

    grouped = table[table["metricId"] == "revenue_by_region"]
    total = table.loc[table["metricId"] == "total_revenue", "value"].iloc[0]
    assert grouped["value"].sum() == pytest.approx(total)
    assert set(grouped["period"]) == {"2026-01", "2026-02"}
    assert table.loc[table["metricId"] == "orders", "value"].iloc[0] == 3
    west_ratio = table[(table["metricId"] == "revenue_per_unit") & (table["region"] == "west")].iloc[0]
    assert west_ratio["status"] == "denominator-zero"
    assert pd.isna(west_ratio["value"])


def test_metric_definition_rejects_expression_fields_and_implicit_ratio_denominator() -> None:
    with pytest.raises(ValidationError):
        MetricDefinition(
            id="unsafe",
            label="Unsafe",
            numerator_field="revenue / units",
            aggregation="sum",
            dimensions=[],
            unit="USD",
        )
    with pytest.raises(ValidationError):
        MetricDefinition(
            id="ratio",
            label="Ratio",
            numerator_field="revenue",
            aggregation="ratio",
            dimensions=[],
            unit="ratio",
        )
