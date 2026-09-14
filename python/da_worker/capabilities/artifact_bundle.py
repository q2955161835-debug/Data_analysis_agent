from __future__ import annotations

from datetime import datetime, timezone
import os
from pathlib import Path
import shutil
from typing import Callable
from uuid import uuid4

from ..contracts import ArtifactRecord, WorkerRequest
from ..errors import WorkerFailure
from ..provenance import append_provenance_batch, build_provenance
from ..security.hashing import sha256_file
from ..security.paths import resolve_in_task


def artifact_record(task_root: Path, path: Path, media_type: str, created_at: str | None = None) -> ArtifactRecord:
    return ArtifactRecord(
        path=path.relative_to(task_root).as_posix(),
        sha256=sha256_file(path),
        mediaType=media_type,
        bytes=path.stat().st_size,
        createdAt=created_at or datetime.now(timezone.utc).isoformat().replace("+00:00", "Z"),
    )


def publish_directory(
    request: WorkerRequest,
    write: Callable[[Path], None],
    provenance: dict[str, list[str]],
    *,
    error_prefix: str,
    allowed_output_prefixes: tuple[str, ...] = ("work/stages/",),
) -> dict[str, Path]:
    task_root = Path(request.task_root).resolve(strict=True)
    normalized = request.output_dir.replace("\\", "/")
    if not any(normalized.startswith(prefix) for prefix in allowed_output_prefixes):
        raise WorkerFailure(
            f"{error_prefix}_OUTPUT_DIR_INVALID",
            "Worker outputs are outside the allowed operation storage roots",
            details={"allowedPrefixes": list(allowed_output_prefixes)},
        )
    output = resolve_in_task(task_root, normalized)
    if output.exists():
        if output.is_dir():
            entries = list(output.iterdir())
            if not entries:
                # Packaged task templates may contain a real empty directory
                # without a placeholder. rmdir fails if a concurrent writer
                # adds content; never recursively remove an existing output.
                output.rmdir()
            elif (len(entries) == 1 and entries[0].name == ".gitkeep"
                  and entries[0].is_file() and not entries[0].is_symlink()
                  and entries[0].stat().st_size == 0):
                entries[0].unlink()
                output.rmdir()
            else:
                raise WorkerFailure("WORKER_OUTPUT_EXISTS", "The requested run output already exists")
        else:
            raise WorkerFailure("WORKER_OUTPUT_EXISTS", "The requested run output already exists")
    output.parent.mkdir(parents=True, exist_ok=True)
    staging = output.with_name(f".{output.name}.{uuid4().hex}.staging")
    staging.mkdir()
    published_identity: tuple[int, int] | None = None
    try:
        write(staging)
        actual = sum(path.stat().st_size for path in staging.iterdir() if path.is_file())
        if actual > request.limits.max_output_bytes:
            raise WorkerFailure(
                "WORKER_OUTPUT_LIMIT_EXCEEDED",
                "The worker operation exceeded its output size limit",
                details={"maxOutputBytes": request.limits.max_output_bytes, "actualOutputBytes": actual},
            )
        os.rename(staging, output)
        output_metadata = output.stat()
        published_identity = output_metadata.st_dev, output_metadata.st_ino
        paths = {name: output / name for name in provenance}
        append_provenance_batch(
            task_root,
            [
                build_provenance(
                    paths[name],
                    task_root=task_root,
                    source_uri=None,
                    transformations=transformations,
                )
                for name, transformations in provenance.items()
            ],
        )
        return paths
    except Exception:
        if staging.exists():
            shutil.rmtree(staging)
        if published_identity is not None:
            try:
                metadata = output.stat()
                if (metadata.st_dev, metadata.st_ino) == published_identity:
                    shutil.rmtree(output)
            except FileNotFoundError:
                pass
        raise
