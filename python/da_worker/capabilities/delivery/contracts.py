from __future__ import annotations

from dataclasses import dataclass, field
import math
from typing import TYPE_CHECKING, Annotated, Literal

from pydantic import AliasChoices, Field, StrictBool, StrictFloat, StrictInt, StrictStr, field_validator, model_validator

from ...contracts import ArtifactRef, ContractModel

if TYPE_CHECKING:
    import pandas as pd


DeliveryKind = Literal["narrative", "table", "chart", "appendix"]
DeliveryFormat = Literal["docx", "xlsx", "pdf", "png"]
ChartType = Literal["bar", "line"]
ChartCategory = StrictStr | StrictInt | StrictFloat | StrictBool


class DeliveryValueReference(ContractModel):
    source_artifact: str = Field(alias="sourceArtifact", min_length=1)
    locator: str = Field(min_length=1, max_length=2048, pattern=r"^/")

    @field_validator("source_artifact")
    @classmethod
    def _validate_source(cls, value: str) -> str:
        return ArtifactRef(path=value).path.replace("\\", "/")


ParagraphPart = Annotated[str, Field(max_length=10000)] | DeliveryValueReference
DeliveryParagraph = Annotated[list[ParagraphPart], Field(min_length=1, max_length=512)]


class DeliverySection(ContractModel):
    kind: DeliveryKind
    title: str = Field(min_length=1, max_length=200)
    source_artifacts: list[str] = Field(
        min_length=1,
        validation_alias=AliasChoices("sourceArtifacts", "source_artifacts"),
    )
    fields: list[str] = Field(default_factory=list)
    paragraphs: list[DeliveryParagraph] = Field(default_factory=list, max_length=256)
    chart_type: ChartType = Field(default="bar", alias="chartType")
    category_order: list[ChartCategory] | None = Field(default=None, alias="categoryOrder", min_length=1)
    rows_pointer: str | None = Field(default=None, alias="rowsPointer", max_length=2048, pattern=r"^/")

    @field_validator("category_order")
    @classmethod
    def _validate_category_order(cls, values):
        if values is None:
            return values
        keys = [("bool" if isinstance(value, bool) else "str" if isinstance(value, str) else "number", value) for value in values]
        if any(isinstance(value, float) and not math.isfinite(value) for value in values) or len(set(keys)) != len(keys):
            raise ValueError("DELIVERY_CHART_CATEGORY_ORDER_INVALID")
        return values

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
        if self.kind != "chart" and (self.chart_type != "bar" or self.category_order is not None):
            raise ValueError("DELIVERY_CHART_OPTIONS_REQUIRE_CHART")
        if self.rows_pointer is not None and self.kind not in {"table", "chart", "appendix"}:
            raise ValueError("DELIVERY_ROWS_POINTER_REQUIRES_TABLE")
        if self.paragraphs and self.kind != "narrative":
            raise ValueError("DELIVERY_PARAGRAPHS_REQUIRE_NARRATIVE")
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
        if any(section.paragraphs for section in self.sections) and not self.formats & {"docx", "pdf", "xlsx"}:
            raise ValueError("DELIVERY_PARAGRAPHS_REQUIRE_DOCUMENT_FORMAT")
        return self


@dataclass(slots=True)
class DeliveryMaterial:
    kind: DeliveryKind
    title: str
    frame: pd.DataFrame
    narrative: list[tuple[str, object]]
    units: dict[str, str]
    source_artifacts: list[str]
    paragraphs: list[str] = field(default_factory=list)
    paragraph_claims: list[dict[str, object]] = field(default_factory=list)
    chart_type: ChartType = "bar"
    category_order: list[str | int | float | bool] | None = None
