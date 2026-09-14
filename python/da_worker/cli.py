from __future__ import annotations

import argparse
import json
import os
from pathlib import Path
import tempfile
from time import perf_counter
from typing import Any, Sequence

from pydantic import ValidationError

from .contracts import WorkerRequest, WorkerResponse
from .runner import run
from .security.resources import ResourceGuardError, enforce_worker_resources
from .security.runtime_files import worker_runtime_files


def _failure_response(code: str, message: str, elapsed_ms: int) -> WorkerResponse:
    return WorkerResponse.model_validate(
        {
            "schemaVersion": "1.0",
            "status": "error",
            "artifacts": [],
            "warnings": [],
            "error": {"code": code, "message": message, "retryable": False},
            "metrics": {"elapsedMs": elapsed_ms},
        }
    )


def _atomic_write_json(path: Path, payload: dict[str, Any]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    descriptor, temporary_name = tempfile.mkstemp(
        prefix=f".{path.name}.",
        suffix=".tmp",
        dir=path.parent,
        text=True,
    )
    temporary_path = Path(temporary_name)
    try:
        with os.fdopen(descriptor, "w", encoding="utf-8", newline="\n") as stream:
            json.dump(payload, stream, ensure_ascii=False, separators=(",", ":"))
            stream.write("\n")
            stream.flush()
            os.fsync(stream.fileno())
        os.replace(temporary_path, path)
    finally:
        temporary_path.unlink(missing_ok=True)


def _parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(prog="da-worker")
    subcommands = parser.add_subparsers(dest="command", required=True)
    run_parser = subcommands.add_parser("run")
    run_parser.add_argument("--request", required=True, type=Path)
    run_parser.add_argument("--response", required=True, type=Path)
    return parser


def main(argv: Sequence[str] | None = None) -> int:
    args = _parser().parse_args(argv)
    started = perf_counter()
    try:
        payload = json.loads(args.request.read_text(encoding="utf-8"))
        request = WorkerRequest.model_validate(payload)
        enforce_worker_resources(request.limits.max_memory_bytes)
        with worker_runtime_files(Path(request.task_root)):
            response = run(request)
    except ResourceGuardError:
        response = _failure_response('WORKER_RESOURCE_GUARD_UNAVAILABLE',
                                     'The worker resource guard could not be established',
                                     max(0, round((perf_counter() - started) * 1000)))
    except MemoryError:
        response = _failure_response('WORKER_MEMORY_LIMIT_EXCEEDED',
                                     'The worker memory limit was exceeded',
                                     max(0, round((perf_counter() - started) * 1000)))
    except (OSError, json.JSONDecodeError, ValidationError, TypeError, ValueError):
        elapsed_ms = max(0, round((perf_counter() - started) * 1000))
        response = _failure_response(
            "WORKER_REQUEST_INVALID",
            "The worker request could not be validated",
            elapsed_ms,
        )

    _atomic_write_json(
        args.response,
        response.model_dump(mode="json", by_alias=True, exclude_none=True),
    )
    print(
        f"da-worker status={response.status} artifacts={len(response.artifacts)} "
        f"warnings={len(response.warnings)}"
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
