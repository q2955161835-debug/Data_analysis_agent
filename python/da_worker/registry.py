from __future__ import annotations

from collections.abc import Callable
from dataclasses import dataclass
from typing import Literal

from pydantic import BaseModel

from .contracts import WorkerRequest, WorkerResponse


OperationHandler = Callable[[WorkerRequest], WorkerResponse]
RiskClass = Literal["read", "write", "network", "destructive", "external_code"]


@dataclass(frozen=True, slots=True)
class OperationDefinition:
    capability: str
    operation: str
    parameter_model: type[BaseModel]
    input_media_types: tuple[str, ...]
    output_media_types: tuple[str, ...]
    required_skills: tuple[str, ...]
    default_risks: tuple[RiskClass, ...]
    handler: OperationHandler


def _operation_key(capability: str, operation: str) -> tuple[str, str]:
    return capability, operation


def _require_non_empty(values: tuple[str, ...], *, code: str, label: str) -> None:
    if not values or any(not value.strip() for value in values):
        raise ValueError(f"{code}: {label} must contain non-empty values")
    if len(set(values)) != len(values):
        raise ValueError(f"{code}: {label} must not contain duplicates")


def _validate_definition(definition: OperationDefinition) -> None:
    if not definition.capability.strip() or not definition.operation.strip():
        raise ValueError("WORKER_OPERATION_KEY_INVALID: capability and operation are required")
    if not issubclass(definition.parameter_model, BaseModel):
        raise ValueError("WORKER_PARAMETER_MODEL_INVALID: parameter_model must be a Pydantic model")
    if definition.parameter_model.model_config.get("extra") != "forbid":
        raise ValueError(
            "WORKER_PARAMETER_MODEL_PERMISSIVE: parameter_model must set extra='forbid'"
        )
    if any(not value.strip() for value in definition.input_media_types) or len(set(definition.input_media_types)) != len(definition.input_media_types):
        raise ValueError("WORKER_INPUT_MEDIA_TYPES_INVALID: input_media_types must be non-empty values without duplicates")
    _require_non_empty(
        definition.output_media_types,
        code="WORKER_OUTPUT_MEDIA_TYPES_INVALID",
        label="output_media_types",
    )
    _require_non_empty(
        definition.required_skills,
        code="WORKER_REQUIRED_SKILLS_INVALID",
        label="required_skills",
    )
    _require_non_empty(
        definition.default_risks,
        code="WORKER_DEFAULT_RISKS_INVALID",
        label="default_risks",
    )
    if not callable(definition.handler):
        raise ValueError("WORKER_HANDLER_INVALID: handler must be callable")


class OperationRegistry:
    def __init__(self) -> None:
        self._definitions: dict[tuple[str, str], OperationDefinition] = {}

    def register(self, definition: OperationDefinition) -> None:
        _validate_definition(definition)
        key = _operation_key(definition.capability, definition.operation)
        if key in self._definitions:
            raise ValueError(
                f"WORKER_OPERATION_DUPLICATE: {definition.capability}/{definition.operation}"
            )
        self._definitions[key] = definition

    def get(self, capability: str, operation: str) -> OperationDefinition:
        try:
            return self._definitions[_operation_key(capability, operation)]
        except KeyError as exc:
            raise KeyError(
                f"WORKER_OPERATION_UNSUPPORTED: {capability}/{operation}"
            ) from exc

    def catalog(self) -> list[dict[str, object]]:
        catalog: list[dict[str, object]] = []
        for definition in sorted(
            self._definitions.values(),
            key=lambda item: (item.capability, item.operation),
        ):
            catalog.append(
                {
                    "capability": definition.capability,
                    "operation": definition.operation,
                    "execution": "worker",
                    "inputMediaTypes": sorted(definition.input_media_types),
                    "outputMediaTypes": sorted(definition.output_media_types),
                    "requiredSkills": sorted(definition.required_skills),
                    "defaultRisks": sorted(definition.default_risks),
                }
            )
        return catalog
