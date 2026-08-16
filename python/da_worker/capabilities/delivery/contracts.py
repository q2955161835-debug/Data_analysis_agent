from __future__ import annotations

from dataclasses import dataclass
from typing import TYPE_CHECKING, Literal

from pydantic import AliasChoices, Field, field_validator, model_validator

from ...contracts import ArtifactRef, ContractModel

if TYPE_CHECKING:
    import pandas as pd


DeliveryKind = Literal["narrative", "table", "chart", "appendix"]
DeliveryFormat = Literal["docx", "xlsx", "pdf", "png"]


class DeliverySection(ContractModel):
    kind: DeliveryKind
    title: str = Field(min_length=1, max_length=200)
    source_artifacts: list[str] = Field(
        min_length=1,
        validation_alias=AliasChoices("sourceArtifacts", "source_artifacts"),
    )
    fields: list[str] = Field(default_factory=list)

    @field_validator("title")
    @classmethod
    def _strip_title(cls, value: str) -> str:
        stripped = value.strip()
        if not stripped:
            raise ValueError("DELIVERY_TITLE_REQUIRED")
        return stripped

    @field_validator("source_artifacts")
    @classmethod
    def _validate_sources(cls, values: list[str]) -> list[str]:
        normalized = [ArtifactRef(path=value).path.replace("\\", "/") for value in values]
        if len(set(normalized)) != len(normalized):
            raise ValueError("DELIVERY_SOURCE_DUPLICATE")
        return normalized

    @field_validator("fields")
    @classmethod
    def _validate_fields(cls, values: list[str]) -> list[str]:
        normalized = [str(value).strip() for value in values]
        if any(not value for value in normalized) or len(set(normalized)) != len(normalized):
            raise ValueError("DELIVERY_FIELDS_INVALID")
        return normalized

    @model_validator(mode="after")
    def _validate_kind_contract(self) -> "DeliverySection":
        if self.kind in {"table", "chart"} and not self.fields:
            raise ValueError("DELIVERY_FIELDS_REQUIRED")
        if self.kind == "chart" and len(self.fields) < 2:
            raise ValueError("DELIVERY_CHART_FIELDS_INSUFFICIENT")
        return self


class DeliverySpec(ContractModel):
    title: str = Field(min_length=1, max_length=200)
    language: Literal["zh-CN", "en"] = "zh-CN"
    formats: set[DeliveryFormat] = Field(min_length=1)
    sections: list[DeliverySection] = Field(min_length=1)
    include_reproducibility: bool = Field(
        default=True,
        validation_alias=AliasChoices("includeReproducibility", "include_reproducibility"),
    )
    plan_version: int = Field(default=1, alias="planVersion", ge=1)

    @field_validator("title")
    @classmethod
    def _strip_title(cls, value: str) -> str:
        stripped = value.strip()
        if not stripped:
            raise ValueError("DELIVERY_TITLE_REQUIRED")
        return stripped

    @model_validator(mode="after")
    def _validate_png_contract(self) -> "DeliverySpec":
        if "png" in self.formats and not any(section.kind == "chart" for section in self.sections):
            raise ValueError("DELIVERY_PNG_REQUIRES_CHART")
        return self


@dataclass(slots=True)
class DeliveryMaterial:
    kind: DeliveryKind
    title: str
    frame: pd.DataFrame
    narrative: list[tuple[str, object]]
    units: dict[str, str]
    source_artifacts: list[str]
