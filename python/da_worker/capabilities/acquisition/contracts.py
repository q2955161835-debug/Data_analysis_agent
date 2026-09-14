from __future__ import annotations

from typing import Literal

from pydantic import AnyHttpUrl, BaseModel, ConfigDict, Field, field_validator, model_validator


class AcquisitionError(RuntimeError):
    def __init__(self, code: str, message: str, *, retryable: bool = False):
        self.code = code
        self.message = message
        self.retryable = retryable
        super().__init__(f"{code}: {message}")


class CrawlParams(BaseModel):
    model_config = ConfigDict(extra="forbid")

    urls: list[AnyHttpUrl] = Field(min_length=1, max_length=100)
    mode: Literal["static", "browser"]
    selectors: dict[str, str] = Field(min_length=2, max_length=100)
    next_selector: str | None = None
    dedupe_fields: list[str] = Field(default_factory=list, max_length=20)
    max_pages: int = Field(ge=1, le=100)
    requests_per_minute: int = Field(ge=1, le=60)
    snapshot_html: bool = True
    max_retries: int = Field(default=3, ge=0, le=5)
    max_response_bytes: int = Field(default=5 * 1024 * 1024, ge=1, le=50 * 1024 * 1024)
    request_timeout_seconds: int = Field(default=20, ge=1, le=120)

    @field_validator("urls")
    @classmethod
    def _unique_urls(cls, values: list[AnyHttpUrl]) -> list[AnyHttpUrl]:
        normalized = [str(value) for value in values]
        if len(set(normalized)) != len(normalized):
            raise ValueError("urls must be unique")
        return values

    @field_validator("selectors")
    @classmethod
    def _safe_selectors(cls, values: dict[str, str]) -> dict[str, str]:
        if "__row__" not in values:
            raise ValueError("selectors must include __row__")
        for name, selector in values.items():
            if not name.strip() or not selector.strip() or len(selector) > 500:
                raise ValueError("selector names and values must be non-empty and bounded")
            if "javascript:" in selector.lower() or "<script" in selector.lower():
                raise ValueError("selectors cannot contain executable script")
        return {name.strip(): selector.strip() for name, selector in values.items()}

    @field_validator("next_selector")
    @classmethod
    def _safe_next_selector(cls, value: str | None) -> str | None:
        if value is None:
            return None
        stripped = value.strip()
        if not stripped or len(stripped) > 500 or "javascript:" in stripped.lower():
            raise ValueError("next_selector must be a bounded CSS selector")
        return stripped

    @model_validator(mode="after")
    def _dedupe_fields_declared(self) -> "CrawlParams":
        declared = set(self.selectors) - {"__row__"}
        if len(set(self.dedupe_fields)) != len(self.dedupe_fields):
            raise ValueError("dedupe_fields must be unique")
        if not set(self.dedupe_fields) <= declared:
            raise ValueError("dedupe_fields must reference declared output fields")
        return self
