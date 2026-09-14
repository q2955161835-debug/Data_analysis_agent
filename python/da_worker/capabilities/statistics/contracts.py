from __future__ import annotations

from typing import Literal

from pydantic import AliasChoices, BaseModel, ConfigDict, Field, field_validator


class SurveyParameters(BaseModel):
    model_config = ConfigDict(populate_by_name=True, extra="forbid")

    title: str = "问卷分析报告"
    likert_items: list[str] = Field(default_factory=list, validation_alias=AliasChoices("likertItems", "likert_items"))
    dependent_variable: str | None = Field(
        default=None,
        validation_alias=AliasChoices("dependentVariable", "dependent_variable", "dv"),
    )
    independent_variables: list[str] = Field(
        default_factory=list,
        validation_alias=AliasChoices("independentVariables", "independent_variables", "ivs"),
    )
    group_columns: list[str] = Field(
        default_factory=list,
        validation_alias=AliasChoices("groupColumns", "group_columns", "group_cols"),
    )
    correlation_columns: list[str] | None = Field(
        default=None,
        validation_alias=AliasChoices("correlationColumns", "correlation_columns"),
    )


class GroupCompareParams(BaseModel):
    model_config = ConfigDict(extra="forbid")

    dependent: str = Field(min_length=1)
    group: str = Field(min_length=1)
    alpha: float = Field(default=0.05, gt=0, lt=1)
    method: Literal["auto", "t", "welch", "mann-whitney", "anova", "kruskal"] = "auto"


class DescriptiveParams(BaseModel):
    model_config = ConfigDict(extra="forbid")

    fields: list[str] = Field(min_length=1)


class CorrelationParams(BaseModel):
    model_config = ConfigDict(extra="forbid")

    fields: list[str] = Field(min_length=2)
    method: Literal["pearson", "spearman", "kendall"] = "pearson"

    @field_validator("fields")
    @classmethod
    def _unique_fields(cls, values: list[str]) -> list[str]:
        if any(not value.strip() for value in values) or len(set(values)) != len(values):
            raise ValueError("correlation fields must be non-empty and unique")
        return [value.strip() for value in values]


class RegressionParams(BaseModel):
    model_config = ConfigDict(extra="forbid")

    dependent: str = Field(min_length=1)
    predictors: list[str] = Field(min_length=1)

    @field_validator("predictors")
    @classmethod
    def _unique_predictors(cls, values: list[str]) -> list[str]:
        if any(not value.strip() for value in values) or len(set(values)) != len(values):
            raise ValueError("regression predictors must be non-empty and unique")
        return [value.strip() for value in values]


class FactorDiagnosticsParams(BaseModel):
    model_config = ConfigDict(extra="forbid")

    items: list[str] = Field(min_length=3)

    @field_validator("items")
    @classmethod
    def _unique_items(cls, values: list[str]) -> list[str]:
        if any(not value.strip() for value in values) or len(set(values)) != len(values):
            raise ValueError("factor items must be non-empty and unique")
        return [value.strip() for value in values]
