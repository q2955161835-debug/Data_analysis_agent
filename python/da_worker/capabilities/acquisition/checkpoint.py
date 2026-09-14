from __future__ import annotations

import json
import os
from pathlib import Path
import re
from datetime import datetime
from typing import Literal
from uuid import uuid4

from pydantic import BaseModel, ConfigDict, Field, ValidationError, field_validator

from ...security.hashing import sha256_bytes
from ...security.paths import resolve_in_task, safe_name
from .contracts import AcquisitionError, CrawlParams


_RUN_ID = re.compile(r"^[A-Za-z0-9._:-]{1,128}$")


def run_storage_id(run_id: str) -> str:
    if not _RUN_ID.fullmatch(run_id):
        raise AcquisitionError("ACQUISITION_RUN_ID_INVALID", "runId is not a stable execution identifier")
    try:
        return safe_name(run_id)
    except ValueError:
        readable = re.sub(r"[^A-Za-z0-9._-]+", "-", run_id).strip(".-")[:80] or "run"
        digest = sha256_bytes(run_id.encode("utf-8"))[:12]
        return f"{readable}-{digest}"


class PageCheckpoint(BaseModel):
    model_config = ConfigDict(extra="forbid")

    url: str = Field(min_length=1)
    sha256: str = Field(pattern=r"^[a-f0-9]{64}$")
    snapshot_path: str | None
    record_count: int = Field(ge=0)
    status_code: int = Field(ge=100, le=599)
    retries: int = Field(ge=0)
    retrieved_at: datetime

    @field_validator("retrieved_at")
    @classmethod
    def _timezone_required(cls, value: datetime) -> datetime:
        if value.tzinfo is None:
            raise ValueError("retrieved_at must include a timezone")
        return value


class CrawlCheckpoint(BaseModel):
    model_config = ConfigDict(extra="forbid")

    schema_version: Literal["1.0"] = "1.0"
    signature: str = Field(pattern=r"^[a-f0-9]{64}$")
    pending_urls: list[str]
    pages: list[PageCheckpoint]
    records: list[dict[str, str | None]]


def checkpoint_signature(params: CrawlParams) -> str:
    payload = json.dumps(
        params.model_dump(mode="json"),
        ensure_ascii=False,
        sort_keys=True,
        separators=(",", ":"),
    ).encode("utf-8")
    return sha256_bytes(payload)


def _path(task_root: Path, run_id: str) -> Path:
    filename = f"{run_storage_id(run_id)}.json"
    return resolve_in_task(task_root, f"work/acquisition/checkpoints/{filename}")


def load_checkpoint(task_root: Path, run_id: str, signature: str) -> CrawlCheckpoint | None:
    path = _path(task_root, run_id)
    if not path.exists():
        return None
    try:
        checkpoint = CrawlCheckpoint.model_validate_json(path.read_text(encoding="utf-8"))
    except (OSError, UnicodeDecodeError, ValidationError) as exc:
        raise AcquisitionError("ACQUISITION_CHECKPOINT_INVALID", "checkpoint could not be validated") from exc
    if checkpoint.signature != signature:
        raise AcquisitionError("ACQUISITION_CHECKPOINT_MISMATCH", "checkpoint parameters do not match this run")
    return checkpoint


def save_checkpoint(task_root: Path, run_id: str, checkpoint: CrawlCheckpoint) -> Path:
    path = _path(task_root, run_id)
    path.parent.mkdir(parents=True, exist_ok=True)
    temporary = path.with_name(f".{path.stem}.{uuid4().hex}.tmp")
    try:
        temporary.write_text(
            checkpoint.model_dump_json(indent=2) + "\n",
            encoding="utf-8",
        )
        os.replace(temporary, path)
    except Exception:
        temporary.unlink(missing_ok=True)
        raise
    return path
