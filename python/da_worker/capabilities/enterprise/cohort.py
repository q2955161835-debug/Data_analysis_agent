from __future__ import annotations

from typing import Literal

import pandas as pd


_FREQUENCIES = {"day": "D", "week": "W-MON", "month": "M", "quarter": "Q", "year": "Y"}


def _period_index(cohort: pd.Period, activity: pd.Period, period: str) -> int:
    if period == "day":
        return int((activity.start_time - cohort.start_time).days)
    if period == "week":
        return int((activity.start_time - cohort.start_time).days // 7)
    if period == "month":
        return int((activity.year - cohort.year) * 12 + activity.month - cohort.month)
    if period == "quarter":
        return int((activity.year - cohort.year) * 4 + activity.quarter - cohort.quarter)
    return int(activity.year - cohort.year)


def cohort_analysis(
    frame: pd.DataFrame,
    entity: str,
    cohort_date: str,
    activity_date: str,
    *,
    period: Literal["day", "week", "month", "quarter", "year"] = "month",
    timezone: str = "UTC",
    funnel_stage: str | None = None,
    funnel_order: list[str] | None = None,
) -> dict[str, object]:
    funnel_order = funnel_order or []
    required = [entity, cohort_date, activity_date, *([funnel_stage] if funnel_stage else [])]
    missing = [column for column in required if column not in frame.columns]
    if missing:
        raise ValueError(f"ENTERPRISE_COLUMN_MISSING: {', '.join(missing)}")
    data = frame[required].copy()
    data[entity] = data[entity].astype("string").str.strip().replace("", pd.NA)
    data[cohort_date] = pd.to_datetime(data[cohort_date], errors="coerce", utc=True).dt.tz_convert(timezone)
    data[activity_date] = pd.to_datetime(data[activity_date], errors="coerce", utc=True).dt.tz_convert(timezone)
    data = data.dropna(subset=[entity, cohort_date, activity_date])
    if data.empty:
        raise ValueError("ENTERPRISE_COHORT_EMPTY: no valid cohort rows remain")

    inconsistent = int((data.groupby(entity)[cohort_date].nunique() > 1).sum())
    entity_cohort = data.groupby(entity)[cohort_date].min().rename("__cohort")
    data = data.join(entity_cohort, on=entity)
    pre_cohort = data[activity_date] < data["__cohort"]
    pre_cohort_rows = int(pre_cohort.sum())
    retained = data.loc[~pre_cohort].copy()
    frequency = _FREQUENCIES[period]
    retained["__cohort_period"] = retained["__cohort"].dt.tz_localize(None).dt.to_period(frequency)
    retained["__activity_period"] = retained[activity_date].dt.tz_localize(None).dt.to_period(frequency)
    retained["__period_index"] = [
        _period_index(cohort, activity, period)
        for cohort, activity in zip(retained["__cohort_period"], retained["__activity_period"])
    ]
    cohort_sizes = retained.groupby("__cohort_period")[entity].nunique()
    active = retained.groupby(["__cohort_period", "__period_index"])[entity].nunique()
    retention = [
        {
            "cohortPeriod": str(cohort_period),
            "periodIndex": int(period_index),
            "activeEntities": int(entities),
            "cohortSize": int(cohort_sizes.loc[cohort_period]),
            "retention": float(entities / cohort_sizes.loc[cohort_period]),
        }
        for (cohort_period, period_index), entities in active.items()
    ]

    funnel: list[dict[str, object]] = []
    if funnel_stage is not None:
        start_count = 0
        previous_count = 0
        eligible_entities: set[str] | None = None
        for index, stage in enumerate(funnel_order):
            reached = set(
                retained.loc[retained[funnel_stage].astype("string") == stage, entity]
                .dropna()
                .astype(str)
            )
            eligible_entities = reached if eligible_entities is None else eligible_entities & reached
            count = len(eligible_entities)
            if index == 0:
                start_count = count
            funnel.append(
                {
                    "stage": stage,
                    "entities": count,
                    "conversionFromStart": None if start_count == 0 else float(count / start_count),
                    "conversionFromPrevious": None if index == 0 or previous_count == 0 else float(count / previous_count),
                }
            )
            previous_count = count

    warnings: list[dict[str, object]] = []
    if pre_cohort_rows:
        warnings.append(
            {
                "code": "COHORT_PRE_COHORT_ACTIVITY_EXCLUDED",
                "message": f"Excluded {pre_cohort_rows} activity rows before the entity cohort date",
                "retryable": False,
            }
        )
    if inconsistent:
        warnings.append(
            {
                "code": "COHORT_DATE_INCONSISTENT",
                "message": f"Used the earliest cohort date for {inconsistent} entities with inconsistent cohort dates",
                "retryable": False,
            }
        )
    return {
        "retention": retention,
        "funnel": funnel,
        "warnings": warnings,
        "explanations": [
            {"kind": "observed", "text": "Retention and funnel counts are distinct observed entities under the declared period and stage contract."},
            {"kind": "inference", "text": "Differences across cohorts may indicate behavioral change but do not establish a cause."},
            {"kind": "assumption", "text": "Entity identifiers are stable and recorded activity represents comparable opportunity across periods."},
        ],
        "reproducibility": {"period": period, "timezone": timezone, "rowsUsed": int(len(retained))},
    }
