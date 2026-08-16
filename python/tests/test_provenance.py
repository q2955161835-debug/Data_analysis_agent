from __future__ import annotations

from datetime import datetime, timezone
import hashlib
import json
from pathlib import Path

import pytest

from da_worker.provenance import ProvenanceRecord, append_provenance, build_provenance


def test_build_provenance_uses_task_relative_path_hash_and_size(tmp_path: Path) -> None:
    source = tmp_path / "input" / "source.csv"
    source.parent.mkdir(parents=True)
    source.write_bytes(b"id,value\n001,2\n")

    record = build_provenance(
        source,
        task_root=tmp_path,
        source_uri=None,
        transformations=[],
    )

    assert record.local_path == "input/source.csv"
    assert record.sha256 == hashlib.sha256(source.read_bytes()).hexdigest()
    assert record.bytes == source.stat().st_size
    assert record.source_uri is None
    assert record.retrieved_at is None


def test_append_provenance_writes_strict_jsonl_in_order(tmp_path: Path) -> None:
    source = tmp_path / "input" / "source.csv"
    output = tmp_path / "work" / "standardized" / "source.csv"
    source.parent.mkdir(parents=True)
    output.parent.mkdir(parents=True)
    source.write_bytes(b"id\n001\n")
    output.write_bytes(b"id\n001\n")
    first = build_provenance(source, task_root=tmp_path, source_uri=None, transformations=[])
    second = build_provenance(
        output,
        task_root=tmp_path,
        source_uri="https://example.invalid/source.csv",
        retrieved_at=datetime(2026, 8, 16, tzinfo=timezone.utc),
        transformations=["decode:utf-8", "schema:field-dictionary-v1"],
    )

    ledger = append_provenance(tmp_path, first)
    append_provenance(tmp_path, second)

    lines = ledger.read_text(encoding="utf-8").splitlines()
    assert len(lines) == 2
    assert [ProvenanceRecord.model_validate_json(line) for line in lines] == [first, second]
    assert json.loads(lines[1])["local_path"] == "work/standardized/source.csv"
    assert not (tmp_path / "work" / "provenance" / ".artifacts.jsonl.lock").exists()


def test_build_provenance_rejects_paths_outside_task(tmp_path: Path) -> None:
    outside = tmp_path.parent / "outside-provenance.txt"
    outside.write_text("outside", encoding="utf-8")
    try:
        with pytest.raises(ValueError, match="PROVENANCE_PATH_OUTSIDE_TASK"):
            build_provenance(outside, task_root=tmp_path, source_uri=None, transformations=[])
    finally:
        outside.unlink(missing_ok=True)
