from __future__ import annotations

from datetime import datetime
from typing import Literal

from pydantic import AliasChoices, BaseModel, ConfigDict, Field, field_validator


class ValidationCheckResult(BaseModel):
    model_config = ConfigDict(populate_by_name=True, extra="forbid")

    id: str = Field(min_length=1)
    status: Literal["passed", "failed", "blocked"]
    message: str = Field(min_length=1)
    evidence_paths: list[str] = Field(default_factory=list, alias="evidencePaths")


class ValidationResult(BaseModel):
    model_config = ConfigDict(populate_by_name=True, extra="forbid")

    schema_version: Literal["1.0"] = Field(default="1.0", alias="schemaVersion")
    status: Literal["passed", "failed", "blocked"]
    checks: list[ValidationCheckResult]
    candidate_manifest_sha256: str = Field(alias="candidateManifestSha256", pattern=r"^[a-f0-9]{64}$")
    plan_version: int = Field(alias="planVersion", ge=1)
    validator_version: str = Field(alias="validatorVersion", min_length=1)
    validated_at: datetime = Field(alias="validatedAt")


class ValidationParameters(BaseModel):
    model_config = ConfigDict(populate_by_name=True, extra="forbid")

    plan_version: int = Field(default=1, alias="planVersion", ge=1)
    required_fonts: list[str] = Field(
        default_factory=list,
        validation_alias=AliasChoices("requiredFonts", "required_fonts"),
    )

    @field_validator("required_fonts")
    @classmethod
    def _font_names(cls, values: list[str]) -> list[str]:
        normalized = [value.strip() for value in values]
        if any(not value for value in normalized) or len(set(normalized)) != len(normalized):
            raise ValueError("requiredFonts must be non-empty and unique")
        return normalized
