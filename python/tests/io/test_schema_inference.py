from __future__ import annotations

from pathlib import Path
import shutil

import pandas as pd
import pytest

from da_worker.capabilities.quality.contracts import FieldSpec
from da_worker.io.artifacts import load_field_dictionary, read_tabular_artifact
from da_worker.io.schema_inference import SchemaInferenceError, infer_schema


FIXTURES = Path(__file__).resolve().parents[3] / "tests" / "fixtures" / "data"


def _fixture_task(tmp_path: Path) -> None:
    input_dir = tmp_path / "input"
    input_dir.mkdir()
    shutil.copy2(FIXTURES / "mixed-types.csv", input_dir / "mixed-types.csv")
    shutil.copy2(FIXTURES / "field-dictionary.json", input_dir / "field-dictionary.json")


def test_inference_is_conservative_and_override_first(tmp_path: Path) -> None:
    _fixture_task(tmp_path)
    frame = read_tabular_artifact(tmp_path, "input/mixed-types.csv").frame
    overrides = load_field_dictionary(tmp_path, "input/field-dictionary.json")

    fields = infer_schema(frame, overrides)
    by_name = {field.name: field for field in fields}

    assert [field.name for field in fields] == list(frame.columns)
    assert by_name["respondent_id"].logical_type == "identifier"
    assert by_name["category_code"].logical_type == "category"
    assert by_name["amount"].logical_type == "number"
    assert by_name["amount"].unit == "CNY"
    assert by_name["large_id"].logical_type == "identifier"
    assert by_name["event_date"].logical_type == "date"
    assert by_name["event_at"].logical_type == "datetime"
    assert by_name["empty_col"].logical_type == "text"
    assert by_name["empty_col"].nullable is True
    assert by_name["is_active"].logical_type == "boolean"
    assert by_name["comment"].logical_type == "text"


def test_explicit_override_wins_over_observed_values() -> None:
    frame = pd.DataFrame({"code": pd.Series(["1", "2"], dtype="string")})
    override = FieldSpec(name="code", logical_type="category", nullable=False)

    assert infer_schema(frame, [override]) == [override]


def test_inference_rejects_duplicate_dataframe_columns() -> None:
    frame = pd.DataFrame([["1", "2"]], columns=["value", "value"])

    with pytest.raises(SchemaInferenceError, match="SCHEMA_DUPLICATE_COLUMNS"):
        infer_schema(frame, [])


def test_inference_rejects_unknown_or_duplicate_overrides() -> None:
    frame = pd.DataFrame({"value": pd.Series(["1"], dtype="string")})
    field = FieldSpec(name="missing", logical_type="text", nullable=False)

    with pytest.raises(SchemaInferenceError, match="SCHEMA_OVERRIDE_UNKNOWN"):
        infer_schema(frame, [field])

    duplicate = FieldSpec(name="value", logical_type="integer", nullable=False)
    with pytest.raises(SchemaInferenceError, match="SCHEMA_OVERRIDE_DUPLICATE"):
        infer_schema(frame, [duplicate, duplicate])
