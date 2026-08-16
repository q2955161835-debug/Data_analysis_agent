from __future__ import annotations

import hashlib
import json
from pathlib import Path
import shutil

import pandas as pd
import pytest

from da_worker.io.artifacts import (
    ArtifactIOError,
    load_field_dictionary,
    read_tabular_artifact,
    write_tabular_artifact,
)


FIXTURES = Path(__file__).resolve().parents[3] / "tests" / "fixtures" / "data"


def _hash(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


def _task_with_fixture(tmp_path: Path, name: str) -> Path:
    source = FIXTURES / name
    target = tmp_path / "input" / name
    target.parent.mkdir(parents=True)
    shutil.copy2(source, target)
    return target


def test_csv_reader_preserves_leading_zero_ids_and_large_integers(tmp_path: Path) -> None:
    _task_with_fixture(tmp_path, "mixed-types.csv")

    artifact = read_tabular_artifact(tmp_path, "input/mixed-types.csv")

    assert artifact.encoding == "utf-8-sig"
    assert artifact.frame["respondent_id"].tolist() == ["001", "002", "003"]
    assert artifact.frame["large_id"].tolist() == [
        "9007199254740993",
        "9007199254740994",
        "9007199254740995",
    ]
    assert artifact.frame["empty_col"].isna().all()


def test_csv_reader_supports_gbk_without_changing_text(tmp_path: Path) -> None:
    source = tmp_path / "input" / "gbk.csv"
    source.parent.mkdir(parents=True)
    source.write_bytes("编号,名称\n001,北京\n".encode("gbk"))

    artifact = read_tabular_artifact(tmp_path, "input/gbk.csv")

    assert artifact.encoding == "gbk"
    assert artifact.frame.to_dict(orient="records") == [{"编号": "001", "名称": "北京"}]


def test_csv_reader_rejects_duplicate_column_names(tmp_path: Path) -> None:
    source = tmp_path / "input" / "duplicates.csv"
    source.parent.mkdir(parents=True)
    source.write_text("id,value,value\n001,1,2\n", encoding="utf-8")

    with pytest.raises(ArtifactIOError, match="TABULAR_DUPLICATE_COLUMNS"):
        read_tabular_artifact(tmp_path, "input/duplicates.csv")


def test_field_dictionary_is_strict_and_keeps_declared_order(tmp_path: Path) -> None:
    _task_with_fixture(tmp_path, "field-dictionary.json")

    fields = load_field_dictionary(tmp_path, "input/field-dictionary.json")

    assert [field.name for field in fields] == ["respondent_id", "category_code", "amount"]
    assert fields[2].unit == "CNY"


def test_transformed_write_never_overwrites_input(tmp_path: Path) -> None:
    source = _task_with_fixture(tmp_path, "mixed-types.csv")
    before = _hash(source)
    artifact = read_tabular_artifact(tmp_path, "input/mixed-types.csv")
    transformed = artifact.frame.assign(amount=artifact.frame["amount"].astype(float) * 2)

    output = write_tabular_artifact(
        tmp_path,
        transformed,
        "work/standardized/mixed-types.csv",
        transformations=["double:amount"],
    )

    assert output.relative_to(tmp_path).as_posix() == "work/standardized/mixed-types.csv"
    assert _hash(source) == before
    assert source.read_bytes() == (FIXTURES / "mixed-types.csv").read_bytes()
    assert pd.read_csv(output)["amount"].tolist() == [25.0, 30.0, 37.5]
    provenance = [
        json.loads(line)
        for line in (tmp_path / "work" / "provenance" / "artifacts.jsonl")
        .read_text(encoding="utf-8")
        .splitlines()
    ]
    assert [record["local_path"] for record in provenance] == [
        "input/mixed-types.csv",
        "work/standardized/mixed-types.csv",
    ]
    assert provenance[0]["sha256"] == before
    assert provenance[1]["transformations"] == ["double:amount", "serialize:csv:utf-8-sig"]
    with pytest.raises(ArtifactIOError, match="ARTIFACT_INPUT_WRITE_FORBIDDEN"):
        write_tabular_artifact(tmp_path, transformed, "input/replaced.csv")


def test_transformed_write_refuses_existing_output(tmp_path: Path) -> None:
    output = tmp_path / "work" / "standardized" / "data.csv"
    output.parent.mkdir(parents=True)
    output.write_text("existing\n", encoding="utf-8")

    with pytest.raises(ArtifactIOError, match="ARTIFACT_OUTPUT_EXISTS"):
        write_tabular_artifact(tmp_path, pd.DataFrame({"value": [1]}), "work/standardized/data.csv")


def test_transformed_write_does_not_overwrite_a_concurrent_publisher(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    import da_worker.io.artifacts as artifacts

    output = tmp_path / "work" / "standardized" / "data.csv"
    original_link = artifacts.os.link

    def competing_link(source: str | bytes | Path, destination: str | bytes | Path) -> None:
        Path(destination).write_text("competitor\n", encoding="utf-8")
        original_link(source, destination)

    monkeypatch.setattr(artifacts.os, "link", competing_link)

    with pytest.raises(ArtifactIOError, match="ARTIFACT_OUTPUT_EXISTS"):
        write_tabular_artifact(tmp_path, pd.DataFrame({"value": [1]}), "work/standardized/data.csv")

    assert output.read_text(encoding="utf-8") == "competitor\n"
    assert not list(output.parent.glob(".data.*.tmp.csv"))


def test_transformed_write_rolls_back_its_own_output_when_provenance_fails(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    import da_worker.io.artifacts as artifacts

    def fail_provenance(*_args: object, **_kwargs: object) -> None:
        raise TimeoutError("provenance unavailable")

    monkeypatch.setattr(artifacts, "append_provenance", fail_provenance)
    output = tmp_path / "work" / "standardized" / "data.csv"

    with pytest.raises(TimeoutError, match="provenance unavailable"):
        write_tabular_artifact(tmp_path, pd.DataFrame({"value": [1]}), "work/standardized/data.csv")

    assert not output.exists()
    assert not list(output.parent.glob(".data.*.tmp.csv"))
