from __future__ import annotations

import csv
from dataclasses import dataclass
from io import StringIO
import json
import os
from pathlib import Path
from uuid import uuid4

import pandas as pd
from pydantic import ValidationError

from ..capabilities.quality.contracts import FieldSpec
from ..provenance import append_provenance, build_provenance
from ..security.paths import resolve_in_task
from ..security.hashing import sha256_bytes
from .tabular import TabularInputError, load_dataframe_bytes, read_source_bytes


class ArtifactIOError(ValueError):
    def __init__(self, code: str, message: str):
        self.code = code
        super().__init__(f"{code}: {message}")


@dataclass(slots=True)
class TabularArtifact:
    frame: pd.DataFrame
    relative_path: str
    encoding: str | None
    sha256: str


def _decode_csv(contents: bytes) -> tuple[str, str]:
    try:
        return contents.decode("utf-8-sig"), "utf-8-sig"
    except UnicodeDecodeError:
        try:
            return contents.decode("gbk"), "gbk"
        except UnicodeDecodeError as exc:
            raise ArtifactIOError(
                "TABULAR_ENCODING_UNSUPPORTED",
                "CSV input must be UTF-8/UTF-8-SIG or GBK",
            ) from exc


def _validate_columns(columns: list[object]) -> list[str]:
    names = [str(column).strip() for column in columns]
    if any(not name for name in names):
        raise ArtifactIOError("TABULAR_COLUMN_NAME_INVALID", "column names must not be empty")
    duplicates = sorted({name for name in names if names.count(name) > 1})
    if duplicates:
        raise ArtifactIOError(
            "TABULAR_DUPLICATE_COLUMNS",
            f"duplicate column names are not allowed: {', '.join(duplicates)}",
        )
    return names


def _read_csv(contents: bytes) -> tuple[pd.DataFrame, str]:
    text, encoding = _decode_csv(contents)
    try:
        header = next(csv.reader(StringIO(text)))
    except (StopIteration, csv.Error) as exc:
        raise ArtifactIOError("TABULAR_PARSE_FAILED", "CSV header could not be parsed") from exc
    names = _validate_columns(header)
    try:
        frame = pd.read_csv(
            StringIO(text),
            dtype="string",
            keep_default_na=False,
            na_values=[""],
        )
    except Exception as exc:
        raise ArtifactIOError("TABULAR_PARSE_FAILED", "CSV input could not be parsed") from exc
    if len(frame.columns) != len(names):
        raise ArtifactIOError("TABULAR_PARSE_FAILED", "CSV rows do not match the declared header")
    frame.columns = names
    return frame, encoding


def read_tabular_artifact(
    task_root: Path,
    relative_path: str,
    *,
    sheet: str | int | None = None,
    preserve_text: bool = False,
    expected_sha256: str | None = None,
) -> TabularArtifact:
    path = resolve_in_task(task_root, relative_path, must_exist=True)
    if not path.is_file():
        raise ArtifactIOError("ARTIFACT_FILE_REQUIRED", "tabular artifact must be a file")
    suffix = path.suffix.lower()
    if suffix not in {".csv", ".xlsx"}:
        raise ArtifactIOError("TABULAR_FORMAT_UNSUPPORTED", "only CSV and XLSX inputs are supported")
    try:
        contents = read_source_bytes(path, expected_sha256=expected_sha256)
    except TabularInputError as exc:
        raise ArtifactIOError(exc.code, str(exc)) from exc
    if suffix == ".csv":
        if sheet is not None:
            raise ArtifactIOError("TABULAR_SHEET_UNSUPPORTED", "CSV inputs do not have worksheets")
        frame, encoding = _read_csv(contents)
    else:
        try:
            frame = load_dataframe_bytes(contents, suffix=suffix, sheet=sheet, preserve_text=preserve_text)
        except TabularInputError as exc:
            raise ArtifactIOError(exc.code, str(exc)) from exc
        frame.columns = _validate_columns(list(frame.columns))
        encoding = None
    append_provenance(
        task_root,
        build_provenance(
            path,
            task_root=task_root,
            source_uri=None,
            transformations=[],
            contents=contents,
        ),
    )
    return TabularArtifact(frame=frame, relative_path=relative_path.replace("\\", "/"),
                           encoding=encoding, sha256=sha256_bytes(contents))


def load_field_dictionary(task_root: Path, relative_path: str) -> list[FieldSpec]:
    path = resolve_in_task(task_root, relative_path, must_exist=True)
    if not path.is_file() or path.suffix.lower() != ".json":
        raise ArtifactIOError("FIELD_DICTIONARY_FORMAT_INVALID", "field dictionary must be a JSON file")
    if path.stat().st_size > 1024 * 1024:
        raise ArtifactIOError("FIELD_DICTIONARY_SIZE_EXCEEDED", "field dictionary exceeds 1 MiB")
    try:
        payload = json.loads(path.read_text(encoding="utf-8-sig"))
        if not isinstance(payload, list):
            raise TypeError("field dictionary root must be a list")
        fields = [FieldSpec.model_validate(item) for item in payload]
    except (OSError, UnicodeDecodeError, json.JSONDecodeError, TypeError, ValidationError) as exc:
        raise ArtifactIOError("FIELD_DICTIONARY_INVALID", "field dictionary is invalid") from exc
    names = [field.name for field in fields]
    if len(set(names)) != len(names):
        raise ArtifactIOError("FIELD_DICTIONARY_DUPLICATE", "field dictionary names must be unique")
    append_provenance(
        task_root,
        build_provenance(
            path,
            task_root=task_root,
            source_uri=None,
            transformations=[],
        ),
    )
    return fields


def _validate_output_location(relative_path: str) -> None:
    normalized = relative_path.replace("\\", "/")
    if normalized == "input" or normalized.startswith("input/"):
        raise ArtifactIOError("ARTIFACT_INPUT_WRITE_FORBIDDEN", "input artifacts are immutable")
    if not (
        normalized.startswith("work/")
        or normalized.startswith("output/candidate/")
        or normalized.startswith("output/acceptance/")
    ):
        raise ArtifactIOError(
            "ARTIFACT_OUTPUT_LOCATION_INVALID",
            "tabular outputs must stay in work, candidate, or acceptance storage",
        )


def _file_identity(path: Path) -> tuple[int, int]:
    metadata = path.stat()
    return metadata.st_dev, metadata.st_ino


def _unlink_if_owned(path: Path, identity: tuple[int, int]) -> None:
    try:
        if _file_identity(path) == identity:
            path.unlink()
    except FileNotFoundError:
        return


def write_tabular_artifact(
    task_root: Path,
    frame: pd.DataFrame,
    relative_path: str,
    *,
    transformations: list[str] | None = None,
) -> Path:
    _validate_output_location(relative_path)
    output = resolve_in_task(task_root, relative_path)
    if output.exists():
        raise ArtifactIOError("ARTIFACT_OUTPUT_EXISTS", "artifact outputs are immutable")
    if output.suffix.lower() not in {".csv", ".xlsx"}:
        raise ArtifactIOError("TABULAR_FORMAT_UNSUPPORTED", "tabular output must be CSV or XLSX")
    output.parent.mkdir(parents=True, exist_ok=True)
    temporary = output.with_name(f".{output.stem}.{uuid4().hex}.tmp{output.suffix}")
    published_identity: tuple[int, int] | None = None
    try:
        if output.suffix.lower() == ".csv":
            frame.to_csv(temporary, index=False, encoding="utf-8-sig")
        else:
            frame.to_excel(temporary, index=False, engine="openpyxl")
        temporary_identity = _file_identity(temporary)
        try:
            os.link(temporary, output)
        except FileExistsError as exc:
            raise ArtifactIOError("ARTIFACT_OUTPUT_EXISTS", "artifact outputs are immutable") from exc
        published_identity = temporary_identity
        temporary.unlink()
        serialization = (
            "serialize:csv:utf-8-sig"
            if output.suffix.lower() == ".csv"
            else "serialize:xlsx:openpyxl"
        )
        append_provenance(
            task_root,
            build_provenance(
                output,
                task_root=task_root,
                source_uri=None,
                transformations=[*(transformations or []), serialization],
            ),
        )
    except Exception:
        temporary.unlink(missing_ok=True)
        if published_identity is not None:
            _unlink_if_owned(output, published_identity)
        raise
    return output
