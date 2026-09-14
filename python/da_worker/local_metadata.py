from __future__ import annotations

import hashlib
import os
from pathlib import Path, PurePosixPath

from .contracts import WorkerIssue, WorkerRequest, WorkerResponse
from .security.hashing import sha256_file
from .security.paths import resolve_in_task

_STREAM = "da.identity"
_ATTRIBUTE = b"user.da.identity"
_PREFIX = b"DAI1" + hashlib.sha256(b"q2955161835-debug/Data_analysis_agent").digest()[:16]


def read_local_identity(path: Path) -> bytes:
    if os.name == "nt":
        return Path(str(path) + ":" + _STREAM).read_bytes()
    return os.getxattr(path, _ATTRIBUTE, follow_symlinks=False)


def attach_local_identity(request: WorkerRequest, response: WorkerResponse) -> WorkerIssue | None:
    output = PurePosixPath(request.output_dir.replace("\\", "/"))
    if response.status != "ok" or output.parts[:1] != ("work",):
        return None
    run = hashlib.sha256(request.run_id.encode("utf-8")).digest()[:16]
    try:
        root = Path(request.task_root).resolve(strict=True)
        for artifact in response.artifacts:
            relative = PurePosixPath(artifact.path.replace("\\", "/"))
            if relative.parts[:1] != ("work",) or not relative.is_relative_to(output):
                raise ValueError("LOCAL_FILE_SCOPE_INVALID")
            target = resolve_in_task(root, artifact.path, must_exist=True)
            if not target.is_file() or target.stat().st_nlink != 1 or sha256_file(target) != artifact.sha256:
                raise ValueError("LOCAL_FILE_CONTENT_CHANGED")
            payload = _PREFIX + run + bytes.fromhex(artifact.sha256)
            if os.name == "nt":
                Path(str(target) + ":" + _STREAM).write_bytes(payload)
            else:
                os.setxattr(target, _ATTRIBUTE, payload, follow_symlinks=False)
            if read_local_identity(target) != payload:
                raise OSError("LOCAL_FILE_ATTRIBUTE_READBACK_FAILED")
    except (OSError, ValueError, AttributeError):
        return WorkerIssue(code="LOCAL_FILE_ATTRIBUTES_UNAVAILABLE", message="Local file attributes could not be preserved on this filesystem.", retryable=False)
    return None
