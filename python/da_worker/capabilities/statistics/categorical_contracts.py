from __future__ import annotations

from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator

Scalar = str | int | float | bool


def unique_fields(values: list[str]) -> list[str]:
    cleaned = [value.strip() for value in values]
    if any(not value for value in cleaned) or len(set(cleaned)) != len(cleaned):
        raise ValueError("fields must be non-empty and unique")
    return cleaned


class FrequencyParams(BaseModel):
    model_config = ConfigDict(extra="forbid")
    fields: list[str] = Field(min_length=1, max_length=100)
    denominator: Literal["all", "valid"] = "all"
    _fields = field_validator("fields")(unique_fields)


class ContingencyParams(BaseModel):
    model_config = ConfigDict(extra="forbid")
    dependent: str = Field(min_length=1)
    predictors: list[str] = Field(min_length=1, max_length=100)
    method: Literal["auto", "chi2", "fisher"] = "auto"
    adjustment: Literal["none", "holm"] = "none"
    _predictors = field_validator("predictors")(unique_fields)

    @model_validator(mode="after")
    def distinct_outcome(self):
        if self.dependent in self.predictors:
            raise ValueError("dependent cannot also be a predictor")
        return self


class LogisticParams(BaseModel):
    model_config = ConfigDict(extra="forbid", allow_inf_nan=False)
    dependent: str = Field(min_length=1)
    predictors: list[str] = Field(min_length=1, max_length=100)
    positive: Scalar
    categorical: dict[str, Scalar] = Field(default_factory=dict)
    alpha: float = Field(default=0.05, gt=0, lt=1)
    max_iterations: int = Field(default=100, ge=1, le=500)
    _predictors = field_validator("predictors")(unique_fields)

    @model_validator(mode="after")
    def roles(self):
        if self.dependent in self.predictors or set(self.categorical) - set(self.predictors):
            raise ValueError("outcome, predictors and categorical references must have consistent roles")
        return self
