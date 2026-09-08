from __future__ import annotations

import os
from pathlib import Path
import subprocess

import pytest

from da_worker.security.paths import resolve_in_task, safe_name


@pytest.mark.parametrize(
    "filename",
    [
        'bad"name.csv',
        "bad*name?.csv",
        "bad<>name.csv",
        "bad:name.csv",
        "bad|name.csv",
        "CON.csv",
        "con.tar.gz",
        "NUL",
        "lpt1.log",
        "name.csv.",
        "name.csv ",
        "../name.csv",
        "folder/name.csv",
        r"folder\name.csv",
        "x" * 201,
    ],
)
def test_safe_name_rejects_ambiguous_or_windows_unsafe_names(filename: str) -> None:
    with pytest.raises(ValueError, match="FILE_NAME_INVALID"):
        safe_name(filename)


def test_safe_name_uses_xml_cleaning_consistently() -> None:
    assert safe_name(f"survey{chr(0xFFFE)}.csv") == "survey.csv"


@pytest.mark.parametrize("relative", ["../outside.csv", "C:/outside.csv", "/etc/passwd", r"..\outside.csv"])
def test_resolve_in_task_rejects_escape_paths(tmp_path: Path, relative: str) -> None:
    with pytest.raises(ValueError, match="CONTRACT_PATH_INVALID"):
        resolve_in_task(tmp_path, relative)


def test_resolve_in_task_returns_resolved_in_root_path(tmp_path: Path) -> None:
    nested = tmp_path / "input" / "data.csv"
    nested.parent.mkdir()
    nested.write_text("score\n1\n", encoding="utf-8")

    assert resolve_in_task(tmp_path, "input/data.csv", must_exist=True) == nested.resolve()


@pytest.mark.parametrize('relative', [r'\\server\share\data.csv', 'C:outside.csv', 'input/data.csv:stream',
                                     'input/NUL.csv', 'input/con.tar.gz', 'input/name.csv.', 'input/name.csv ',
                                     'input/' + 'x' * 201, 'input/AUX/deep.csv'])
def test_task_resolution_rejects_windows_ambiguous_components_before_io(tmp_path, relative):
    with pytest.raises(ValueError):
        resolve_in_task(tmp_path, relative)
    assert list(tmp_path.iterdir()) == []


def test_resolve_in_task_requires_existing_target_when_requested(tmp_path: Path) -> None:
    with pytest.raises(FileNotFoundError):
        resolve_in_task(tmp_path, "input/missing.csv", must_exist=True)


def _create_directory_link(link: Path, target: Path) -> bool:
    try:
        os.symlink(target, link, target_is_directory=True)
        return True
    except OSError:
        if os.name != "nt":
            return False
    completed = subprocess.run(
        ["cmd", "/c", "mklink", "/J", str(link), str(target)],
        check=False,
        capture_output=True,
        text=True,
    )
    return completed.returncode == 0


def test_resolve_in_task_rejects_reparse_point_escape(tmp_path: Path) -> None:
    task_root = tmp_path / "task"
    outside = tmp_path / "outside"
    task_root.mkdir()
    outside.mkdir()
    (outside / "secret.csv").write_text("private", encoding="utf-8")
    link = task_root / "linked"
    if not _create_directory_link(link, outside):
        pytest.skip("The platform cannot create a symlink or junction for this security test")
    try:
        with pytest.raises(ValueError, match="CONTRACT_PATH_INVALID"):
            resolve_in_task(task_root, "linked/secret.csv", must_exist=True)
    finally:
        if link.is_symlink():
            link.unlink()
        elif link.exists():
            link.rmdir()
