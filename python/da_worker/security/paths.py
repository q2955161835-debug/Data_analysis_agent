from __future__ import annotations

import os
from pathlib import Path, PurePosixPath, PureWindowsPath
import stat

from .text import xml_safe


_ILLEGAL_FILENAME_CHARACTERS = set('<>:"/\\|?*')
_RESERVED_STEMS = {
    "CON",
    "PRN",
    "AUX",
    "NUL",
    *(f"COM{index}" for index in range(1, 10)),
    *(f"LPT{index}" for index in range(1, 10)),
}
_MAX_NAME_LENGTH = 200
_WINDOWS_REPARSE_POINT = 0x400


def safe_name(filename: str) -> str:
    """Normalize XML-invalid codepoints and reject ambiguous filesystem names."""
    name = xml_safe(filename)
    if (
        not name
        or name != name.strip()
        or name.endswith((".", " "))
        or "/" in name
        or "\\" in name
        or set(name) <= {"."}
        or any(ord(character) < 32 for character in name)
        or any(character in _ILLEGAL_FILENAME_CHARACTERS for character in name)
        or len(name) > _MAX_NAME_LENGTH
    ):
        raise ValueError("FILE_NAME_INVALID: filename is not safe for storage")
    if name.split(".", 1)[0].upper() in _RESERVED_STEMS:
        raise ValueError("FILE_NAME_INVALID: filename uses a reserved device name")
    return name


def _is_link_or_reparse(path: Path) -> bool:
    try:
        metadata = path.lstat()
    except FileNotFoundError:
        return False
    attributes = getattr(metadata, "st_file_attributes", 0)
    return stat.S_ISLNK(metadata.st_mode) or bool(attributes & _WINDOWS_REPARSE_POINT)


def _relative_parts(relative: str) -> tuple[str, ...]:
    normalized = relative.replace("\\", "/")
    parts = tuple(part for part in normalized.split("/") if part not in ("", "."))
    if (
        not relative
        or PurePosixPath(relative).is_absolute()
        or PureWindowsPath(relative).is_absolute()
        or ".." in parts
    ):
        raise ValueError(f"CONTRACT_PATH_INVALID: path must stay inside taskRoot: {relative}")
    return parts


def resolve_in_task(task_root: Path, relative: str, *, must_exist: bool = False) -> Path:
    """Resolve a relative path without permitting links or task-root escape."""
    root = task_root.resolve(strict=True)
    if not root.is_dir():
        raise NotADirectoryError(root)
    parts = _relative_parts(relative)
    for part in parts:
        if safe_name(part) != part:
            raise ValueError("CONTRACT_PATH_INVALID: path components must be safe storage names")
    candidate = root
    for part in parts:
        candidate /= part
        if _is_link_or_reparse(candidate):
            raise ValueError(f"CONTRACT_PATH_INVALID: reparse points are not allowed: {relative}")

    resolved = candidate.resolve(strict=must_exist)
    try:
        resolved.relative_to(root)
    except ValueError as exc:
        raise ValueError(f"CONTRACT_PATH_INVALID: path must stay inside taskRoot: {relative}") from exc
    if must_exist and not resolved.exists():
        raise FileNotFoundError(resolved)
    return resolved
