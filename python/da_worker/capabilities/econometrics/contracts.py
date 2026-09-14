from __future__ import annotations

from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator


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


class PanelParams(_StrictParameters):
    dependent: str = Field(min_length=1)
    predictors: list[str] = Field(min_length=1)
    entity: str = Field(min_length=1)
    time: str = Field(min_length=1)
    effects: Literal["pooled", "entity", "time", "two-way"]
    covariance: Literal["nonrobust", "robust", "cluster-entity", "cluster-time"]

    @model_validator(mode="after")
    def _validate_columns(self) -> "PanelParams":
        if len(set(self.predictors)) != len(self.predictors):
            raise ValueError("predictors must be unique")
        if self.dependent in self.predictors or self.entity == self.time:
            raise ValueError("dependent, predictors, entity and time must identify distinct roles")
        return self


class DidParams(_StrictParameters):
    outcome: str = Field(min_length=1)
    treatment: str = Field(min_length=1)
    post: str = Field(min_length=1)
    covariates: list[str] = Field(default_factory=list)
    entity: str | None = None
    time: str | None = None

    @model_validator(mode="after")
    def _validate_design(self) -> "DidParams":
        if (self.entity is None) != (self.time is None):
            raise ValueError("entity and time must be supplied together")
        roles = [self.outcome, self.treatment, self.post, *self.covariates]
        if len(set(roles)) != len(roles):
            raise ValueError("outcome, treatment, post and covariates must be distinct")
        if self.entity == self.time:
            raise ValueError("entity and time must be distinct")
        identities = [item for item in (self.entity, self.time) if item is not None]
        if set(identities) & set(roles):
            raise ValueError("entity and time must not overlap model variables")
        return self


class IvParams(_StrictParameters):
    dependent: str = Field(min_length=1)
    exogenous: list[str] = Field(default_factory=list)
    endogenous: list[str] = Field(min_length=1)
    instruments: list[str] = Field(min_length=1)
    covariance: Literal["unadjusted", "robust"] = "robust"

    @model_validator(mode="after")
    def _validate_identification(self) -> "IvParams":
        columns = [self.dependent, *self.exogenous, *self.endogenous, *self.instruments]
        if len(set(columns)) != len(columns):
            raise ValueError("IV variable roles must not overlap or repeat")
        if len(self.instruments) < len(self.endogenous):
            raise ValueError("the number of instruments must be at least the number of endogenous variables")
        return self


class TimeSeriesParams(_StrictParameters):
    value: str = Field(min_length=1)
    time: str = Field(min_length=1)
    method: Literal["arima", "ets"]
    arima_order: tuple[int, int, int] | None = None
    forecast_periods: int = Field(ge=1, le=365)

    @model_validator(mode="after")
    def _validate_order(self) -> "TimeSeriesParams":
        if self.value == self.time:
            raise ValueError("value and time must be distinct")
        if self.method == "arima" and self.arima_order is None:
            raise ValueError("arima_order is required for ARIMA")
        if self.arima_order is not None and any(order < 0 or order > 12 for order in self.arima_order):
            raise ValueError("ARIMA order components must be between 0 and 12")
        return self
