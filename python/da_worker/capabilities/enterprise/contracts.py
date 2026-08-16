from __future__ import annotations

import re
from typing import Literal
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator


_EXPRESSION_TOKENS = re.compile(r"[\n\r;`*/+(){}\[\]]")


class _StrictParameters(BaseModel):
    model_config = ConfigDict(extra="forbid")

    @field_validator("*", mode="before")
    @classmethod
    def _strip_strings(cls, value):
        if isinstance(value, str):
            return value.strip()
        if isinstance(value, list):
            return [item.strip() if isinstance(item, str) else item for item in value]
        return value


def _field_name(value: str) -> str:
    if not value or _EXPRESSION_TOKENS.search(value):
        raise ValueError("field names must be literal columns, not expressions")
    return value


class MetricDefinition(_StrictParameters):
    id: str = Field(pattern=r"^[a-z][a-z0-9_-]{1,63}$")
    label: str = Field(min_length=1, max_length=120)
    numerator_field: str = Field(min_length=1)
    denominator_field: str | None = None
    aggregation: Literal["sum", "mean", "count", "nunique", "ratio"]
    dimensions: list[str] = Field(default_factory=list)
    time_field: str | None = None
    time_grain: Literal["day", "week", "month", "quarter", "year"] | None = None
    timezone: str = "UTC"
    unit: str = Field(min_length=1, max_length=40)

    @field_validator("numerator_field", "denominator_field", "time_field")
    @classmethod
    def _literal_fields(cls, value: str | None) -> str | None:
        return None if value is None else _field_name(value)

    @field_validator("dimensions")
    @classmethod
    def _literal_dimensions(cls, values: list[str]) -> list[str]:
        normalized = [_field_name(value) for value in values]
        if len(set(normalized)) != len(normalized):
            raise ValueError("dimensions must be unique")
        return normalized

    @model_validator(mode="after")
    def _validate_definition(self) -> "MetricDefinition":
        if self.aggregation == "ratio" and self.denominator_field is None:
            raise ValueError("ratio metrics require denominator_field")
        if self.aggregation != "ratio" and self.denominator_field is not None:
            raise ValueError("denominator_field is only valid for ratio metrics")
        if (self.time_field is None) != (self.time_grain is None):
            raise ValueError("time_field and time_grain must be supplied together")
        try:
            ZoneInfo(self.timezone)
        except ZoneInfoNotFoundError as exc:
            raise ValueError("timezone must be an installed IANA timezone") from exc
        return self


class KpiParams(_StrictParameters):
    definitions: list[MetricDefinition] = Field(min_length=1)

    @model_validator(mode="after")
    def _unique_ids(self) -> "KpiParams":
        ids = [definition.id for definition in self.definitions]
        if len(set(ids)) != len(ids):
            raise ValueError("metric definition ids must be unique")
        return self


class CohortParams(_StrictParameters):
    entity: str = Field(min_length=1)
    cohort_date: str = Field(min_length=1)
    activity_date: str = Field(min_length=1)
    period: Literal["day", "week", "month", "quarter", "year"] = "month"
    timezone: str = "UTC"
    funnel_stage: str | None = None
    funnel_order: list[str] = Field(default_factory=list)

    @field_validator("entity", "cohort_date", "activity_date", "funnel_stage")
    @classmethod
    def _literal_fields(cls, value: str | None) -> str | None:
        return None if value is None else _field_name(value)

    @model_validator(mode="after")
    def _validate_cohort(self) -> "CohortParams":
        roles = [self.entity, self.cohort_date, self.activity_date]
        if len(set(roles)) != len(roles):
            raise ValueError("entity, cohort_date and activity_date must be distinct")
        if (self.funnel_stage is None) != (len(self.funnel_order) == 0):
            raise ValueError("funnel_stage and non-empty funnel_order must be supplied together")
        if len(set(self.funnel_order)) != len(self.funnel_order):
            raise ValueError("funnel_order must be unique")
        try:
            ZoneInfo(self.timezone)
        except ZoneInfoNotFoundError as exc:
            raise ValueError("timezone must be an installed IANA timezone") from exc
        return self


class VarianceParams(_StrictParameters):
    keys: list[str] = Field(min_length=1)
    value: str = Field(min_length=1)
    comparison_kind: Literal["budget", "prior-period", "benchmark"] = "benchmark"

    @field_validator("keys")
    @classmethod
    def _keys(cls, values: list[str]) -> list[str]:
        normalized = [_field_name(value) for value in values]
        if len(set(normalized)) != len(normalized):
            raise ValueError("keys must be unique")
        return normalized

    @field_validator("value")
    @classmethod
    def _value(cls, value: str) -> str:
        return _field_name(value)

    @model_validator(mode="after")
    def _distinct_value(self) -> "VarianceParams":
        if self.value in self.keys:
            raise ValueError("value must not also be a key")
        return self
