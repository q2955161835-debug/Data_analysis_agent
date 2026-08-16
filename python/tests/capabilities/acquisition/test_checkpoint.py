from __future__ import annotations

from pathlib import Path

import pytest

from da_worker.capabilities.acquisition.checkpoint import (
    CrawlCheckpoint,
    PageCheckpoint,
    checkpoint_signature,
    load_checkpoint,
    save_checkpoint,
)
from da_worker.capabilities.acquisition.contracts import AcquisitionError, CrawlParams


def _params() -> CrawlParams:
    return CrawlParams.model_validate(
        {
            "urls": ["https://public.example/page-1"],
            "mode": "static",
            "selectors": {"__row__": ".record", "id": ".id"},
            "next_selector": "a.next",
            "max_pages": 2,
            "requests_per_minute": 30,
        }
    )


def test_checkpoint_roundtrip_is_atomic_and_bound_to_parameters(tmp_path: Path) -> None:
    signature = checkpoint_signature(_params())
    checkpoint = CrawlCheckpoint(
        signature=signature,
        pending_urls=["https://public.example/page-2"],
        pages=[PageCheckpoint(
            url="https://public.example/page-1",
            sha256="a" * 64,
            snapshot_path=None,
            record_count=1,
            status_code=200,
            retries=0,
            retrieved_at="2026-08-16T08:00:00Z",
        )],
        records=[{"id": "001"}],
    )

    path = save_checkpoint(tmp_path, "run-001", checkpoint)
    loaded = load_checkpoint(tmp_path, "run-001", signature)

    assert loaded == checkpoint
    assert path.relative_to(tmp_path).as_posix() == "work/acquisition/checkpoints/run-001.json"
    assert not list(path.parent.glob(".run-001.*.tmp"))


def test_checkpoint_rejects_changed_parameters(tmp_path: Path) -> None:
    signature = checkpoint_signature(_params())
    save_checkpoint(tmp_path, "run-001", CrawlCheckpoint(signature=signature, pending_urls=[], pages=[], records=[]))

    with pytest.raises(AcquisitionError, match="ACQUISITION_CHECKPOINT_MISMATCH"):
        load_checkpoint(tmp_path, "run-001", "b" * 64)


def test_checkpoint_safely_encodes_contract_valid_colon_run_id(tmp_path: Path) -> None:
    signature = checkpoint_signature(_params())
    checkpoint = CrawlCheckpoint(signature=signature, pending_urls=[], pages=[], records=[])

    path = save_checkpoint(tmp_path, "run:001", checkpoint)

    assert ":" not in path.name
    assert load_checkpoint(tmp_path, "run:001", signature) == checkpoint
