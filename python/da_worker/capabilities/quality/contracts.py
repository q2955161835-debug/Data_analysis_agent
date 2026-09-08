from __future__ import annotations

import re
from typing import Literal

from pydantic import AliasChoices, BaseModel, ConfigDict, Field, field_validator, model_validator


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
    model_config = ConfigDict(populate_by_name=True, extra="forbid")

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


RuleKind = Literal["required", "unique", "range", "set", "regex", "date_order"]
CleanKind = Literal["drop_exact_duplicates", "trim_text", "map_values", "parse_date", "impute"]


class QualityRule(BaseModel):
    model_config = ConfigDict(populate_by_name=True, extra="forbid")

    field: str = Field(min_length=1)
    kind: RuleKind
    args: dict[str, object] = Field(default_factory=dict)

    @field_validator("field")
    @classmethod
    def _field_name(cls, value: str) -> str:
        stripped = value.strip()
        if not stripped:
            raise ValueError("rule field must not be empty")
        return stripped

    @model_validator(mode="after")
    def _kind_arguments(self) -> "QualityRule":
        keys = set(self.args)
        if self.kind in {"required", "unique"}:
            if keys:
                raise ValueError(f"{self.kind} does not accept args")
        elif self.kind == "range":
            if not keys or not keys <= {"min", "max"}:
                raise ValueError("range args must contain only min and/or max")
            for value in self.args.values():
                if isinstance(value, bool) or not isinstance(value, (int, float)):
                    raise ValueError("range bounds must be numeric")
            if "min" in self.args and "max" in self.args and self.args["min"] > self.args["max"]:  # type: ignore[operator]
                raise ValueError("range min must not exceed max")
        elif self.kind == "set":
            values = self.args.get("values")
            if keys != {"values"} or not isinstance(values, list) or not values:
                raise ValueError("set args must contain a non-empty values list")
            if any(isinstance(value, (list, dict)) for value in values):
                raise ValueError("set values must be scalar")
        elif self.kind == "regex":
            pattern = self.args.get("pattern")
            if keys != {"pattern"} or not isinstance(pattern, str) or not pattern:
                raise ValueError("regex args must contain pattern")
            try:
                re.compile(pattern)
            except re.error as exc:
                raise ValueError("regex pattern is invalid") from exc
        else:
            start_field = self.args.get("startField")
            if keys != {"startField"} or not isinstance(start_field, str) or not start_field.strip():
                raise ValueError("date_order args must contain startField")
            if start_field.strip() == self.field:
                raise ValueError("date_order startField must differ from field")
            self.args["startField"] = start_field.strip()
        return self


class CleanAction(BaseModel):
    model_config = ConfigDict(extra="forbid")

    kind: CleanKind
    fields: list[str]
    args: dict[str, object] = Field(default_factory=dict)

    @field_validator("fields")
    @classmethod
    def _field_names(cls, values: list[str]) -> list[str]:
        stripped = [value.strip() for value in values]
        if any(not value for value in stripped) or len(set(stripped)) != len(stripped):
            raise ValueError("clean fields must be non-empty and unique")
        return stripped

    @model_validator(mode="after")
    def _kind_arguments(self) -> "CleanAction":
        keys = set(self.args)
        if self.kind == "drop_exact_duplicates":
            if self.fields or keys:
                raise ValueError("drop_exact_duplicates uses the complete row and accepts no fields or args")
        elif not self.fields:
            raise ValueError(f"{self.kind} requires at least one field")
        if self.kind == "trim_text" and keys:
            raise ValueError("trim_text does not accept args")
        if self.kind == "map_values":
            mapping = self.args.get("mapping")
            if keys != {"mapping"} or not isinstance(mapping, dict) or not mapping:
                raise ValueError("map_values args must contain a non-empty mapping")
            if any(not isinstance(key, str) or isinstance(value, (list, dict)) for key, value in mapping.items()):
                raise ValueError("map_values mapping keys must be strings and values must be scalar")
        if self.kind == "parse_date":
            date_format = self.args.get("format")
            if keys != {"format"} or not isinstance(date_format, str) or not date_format.strip():
                raise ValueError("parse_date args must contain format")
            self.args["format"] = date_format.strip()
        if self.kind == "impute" and keys != {"value"}:
            raise ValueError("impute args must contain exactly value")
        return self


class QualityProfileParameters(BaseModel):
    model_config = ConfigDict(populate_by_name=True, extra="forbid")

    fields: list[FieldSpec] | None = Field(default=None, min_length=1)
    infer_fields: bool = Field(default=False, alias="inferFields")
    rules: list[QualityRule] = Field(default_factory=list)
    sheet: str | int | None = None

    @field_validator("fields")
    @classmethod
    def _unique_fields(cls, values: list[FieldSpec] | None) -> list[FieldSpec] | None:
        if values is None:
            return values
        names = [value.name for value in values]
        if len(set(names)) != len(names):
            raise ValueError("field specs must be unique")
        return values

    @model_validator(mode="after")
    def _schema_mode(self) -> "QualityProfileParameters":
        if (self.fields is None) != self.infer_fields:
            raise ValueError("provide fields or explicitly enable inferFields, but not both")
        return self


class QualityCleanParameters(BaseModel):
    model_config = ConfigDict(populate_by_name=True, extra="forbid")

    actions: list[CleanAction] = Field(min_length=1)
    approval_ref: str | None = Field(
        default=None,
        validation_alias=AliasChoices("approvalRef", "approval_ref"),
    )
    sheet: str | int | None = None

    @field_validator("approval_ref")
    @classmethod
    def _approval_reference(cls, value: str | None) -> str | None:
        if value is None:
            return None
        stripped = value.strip()
        if not stripped:
            raise ValueError("approvalRef must not be empty")
        return stripped
