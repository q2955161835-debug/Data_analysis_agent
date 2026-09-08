from __future__ import annotations

from datetime import datetime
import json
import os
from pathlib import Path, PurePosixPath, PureWindowsPath
import time

from pydantic import BaseModel, ConfigDict, Field, field_validator

from .security.hashing import sha256_bytes, sha256_file
from .security.paths import resolve_in_task


class ProvenanceRecord(BaseModel):
    model_config = ConfigDict(extra="forbid")

    source_uri: str | None
    retrieved_at: datetime | None
    local_path: str = Field(min_length=1)
    sha256: str = Field(pattern=r"^[a-f0-9]{64}$")
    bytes: int = Field(ge=0)
    transformations: list[str]

    @field_validator("local_path")
    @classmethod
    def _relative_local_path(cls, value: str) -> str:
        normalized = value.replace("\\", "/")
        if (
            PurePosixPath(normalized).is_absolute()
            or PureWindowsPath(normalized).is_absolute()
            or ".." in normalized.split("/")
        ):
            raise ValueError("local_path must be task-relative")
        return normalized

    @field_validator("transformations")
    @classmethod
    def _valid_transformations(cls, values: list[str]) -> list[str]:
        if any(not value.strip() for value in values):
            raise ValueError("transformations must not contain empty values")
        return [value.strip() for value in values]

    @field_validator("retrieved_at")
    @classmethod
    def _timezone_required(cls, value: datetime | None) -> datetime | None:
        if value is not None and value.tzinfo is None:
            raise ValueError("retrieved_at must include a timezone")
        return value


def _safe_file(path: Path, task_root: Path) -> tuple[Path, str]:
    root = task_root.resolve(strict=True)
    candidate = Path(os.path.abspath(path))
    try:
        lexical_relative = candidate.relative_to(root)
    except ValueError as exc:
        raise ValueError("PROVENANCE_PATH_OUTSIDE_TASK: artifact must stay inside taskRoot") from exc
    safe = resolve_in_task(root, lexical_relative.as_posix(), must_exist=True)
    if not safe.is_file():
        raise ValueError("PROVENANCE_FILE_REQUIRED: artifact must be a file")
    return safe, lexical_relative.as_posix()


def build_provenance(
    path: Path,
    *,
    task_root: Path,
    source_uri: str | None,
    transformations: list[str],
    retrieved_at: datetime | None = None,
    contents: bytes | None = None,
) -> ProvenanceRecord:
    """Bind a consumed snapshot when supplied; otherwise describe the current file."""
    safe, relative = _safe_file(path, task_root)
    return ProvenanceRecord(
        source_uri=source_uri,
        retrieved_at=retrieved_at,
        local_path=relative,
        sha256=sha256_file(safe) if contents is None else sha256_bytes(contents),
        bytes=safe.stat().st_size if contents is None else len(contents),
        transformations=transformations,
    )


def append_provenance_batch(task_root: Path, records: list[ProvenanceRecord]) -> Path:
    if not records:
        raise ValueError("PROVENANCE_RECORDS_REQUIRED: at least one record is required")
    root = task_root.resolve(strict=True)
    directory = resolve_in_task(root, "work/provenance")
    directory.mkdir(parents=True, exist_ok=True)
    ledger = resolve_in_task(root, "work/provenance/artifacts.jsonl")
    lock = directory / ".artifacts.jsonl.lock"
    deadline = time.monotonic() + 5.0
    descriptor: int | None = None
    while descriptor is None:
        try:
            descriptor = os.open(lock, os.O_CREAT | os.O_EXCL | os.O_WRONLY)
        except FileExistsError:
            if time.monotonic() >= deadline:
                raise TimeoutError("PROVENANCE_LOCK_TIMEOUT: provenance ledger is busy")
            time.sleep(0.01)
    try:
        os.close(descriptor)
        descriptor = None
        payload = "".join(
            json.dumps(
                record.model_dump(mode="json"),
                ensure_ascii=False,
                allow_nan=False,
                separators=(",", ":"),
            )
            + "\n"
            for record in records
        )
        with ledger.open("a", encoding="utf-8", newline="\n") as stream:
            stream.write(payload)
            stream.flush()
            os.fsync(stream.fileno())
    finally:
        if descriptor is not None:
            os.close(descriptor)
        lock.unlink(missing_ok=True)
    return ledger


def append_provenance(task_root: Path, record: ProvenanceRecord) -> Path:
    return append_provenance_batch(task_root, [record])
