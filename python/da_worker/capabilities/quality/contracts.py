from __future__ import annotations

from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, field_validator


LogicalType = Literal[
    "identifier",
    "category",
    "integer",
    "number",
    "boolean",
    "date",
    "datetime",
    "text",
]


class FieldSpec(BaseModel):
    model_config = ConfigDict(extra="forbid")

    name: str = Field(min_length=1)
    logical_type: LogicalType
    nullable: bool
    unit: str | None = None
    description: str | None = None

    @field_validator("name", "unit", "description")
    @classmethod
    def _strip_non_empty(cls, value: str | None) -> str | None:
        if value is None:
            return None
        stripped = value.strip()
        if not stripped:
            raise ValueError("field text values must not be empty")
        return stripped
