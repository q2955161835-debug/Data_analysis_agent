from __future__ import annotations

from dataclasses import replace
from pathlib import Path

import pytest
from pydantic import BaseModel, ConfigDict

from da_worker.contracts import WorkerRequest, WorkerResponse
from da_worker.registry import OperationDefinition, OperationRegistry


class EmptyParameters(BaseModel):
    model_config = ConfigDict(extra="forbid")


class PermissiveParameters(BaseModel):
    pass


def _handler(_: WorkerRequest) -> WorkerResponse:
    return WorkerResponse.model_validate(
        {
            "schemaVersion": "1.0",
            "status": "ok",
            "artifacts": [],
            "warnings": [],
            "metrics": {"elapsedMs": 0},
        }
    )


def _definition(capability: str, operation: str) -> OperationDefinition:
    return OperationDefinition(
        capability=capability,
        operation=operation,
        parameter_model=EmptyParameters,
        input_media_types=("text/csv",),
        output_media_types=("application/json",),
        required_skills=("data-quality-provenance",),
        default_risks=("read",),
        handler=_handler,
    )


def test_registry_rejects_duplicate_operation_keys() -> None:
    registry = OperationRegistry()
    registry.register(_definition("quality", "quality.profile"))

    with pytest.raises(ValueError, match="WORKER_OPERATION_DUPLICATE"):
        registry.register(_definition("quality", "quality.profile"))


def test_registry_get_rejects_unknown_operation() -> None:
    registry = OperationRegistry()

    with pytest.raises(KeyError, match="WORKER_OPERATION_UNSUPPORTED"):
        registry.get("quality", "quality.missing")


def test_registry_rejects_parameter_models_that_allow_unknown_fields() -> None:
    definition = _definition("quality", "quality.profile")

    with pytest.raises(ValueError, match="WORKER_PARAMETER_MODEL_PERMISSIVE"):
        OperationRegistry().register(replace(definition, parameter_model=PermissiveParameters))


def test_catalog_is_stably_sorted_and_excludes_handler_objects(tmp_path: Path) -> None:
    registry = OperationRegistry()
    registry.register(_definition("statistics", "statistics.descriptive"))
    registry.register(_definition("quality", "quality.profile"))

    catalog = registry.catalog()

    assert [f"{item['capability']}/{item['operation']}" for item in catalog] == [
        "quality/quality.profile",
        "statistics/statistics.descriptive",
    ]
    assert catalog[0] == {
        "capability": "quality",
        "operation": "quality.profile",
        "execution": "worker",
        "inputMediaTypes": ["text/csv"],
        "outputMediaTypes": ["application/json"],
        "requiredSkills": ["data-quality-provenance"],
        "defaultRisks": ["read"],
    }
    assert "handler" not in catalog[0]
