from __future__ import annotations

import io
from pathlib import PurePosixPath
from xml.etree import ElementTree
from zipfile import ZIP_DEFLATED, ZipFile

import pytest
from openpyxl import Workbook

from da_worker.security.xlsx_preflight import XlsxPreflightError, preflight_xlsx


def workbook_bytes(*, cells: list[tuple[int, int]] | None = None) -> bytes:
    workbook = Workbook()
    for row, column in cells or [(1, 1)]:
        workbook.active.cell(row=row, column=column, value=1)
    buffer = io.BytesIO()
    workbook.save(buffer)
    return buffer.getvalue()


def append_zip_entry(source: bytes, name: str, payload: bytes) -> bytes:
    buffer = io.BytesIO(source)
    with ZipFile(buffer, mode="a", compression=ZIP_DEFLATED) as archive:
        archive.writestr(name, payload)
    return buffer.getvalue()


def worksheet_relationship_variant(source: bytes, *, target: str, target_mode: str | None = None) -> bytes:
    with ZipFile(io.BytesIO(source)) as archive:
        members = {item.filename: archive.read(item) for item in archive.infolist()}
    rels_name = "xl/_rels/workbook.xml.rels"
    rels = ElementTree.fromstring(members[rels_name])
    worksheet_rel = next(rel for rel in rels if rel.attrib.get("Type", "").endswith("/worksheet"))
    old_target = worksheet_rel.attrib["Target"]
    old_member = str(PurePosixPath("xl") / old_target)
    worksheet_rel.set("Target", target)
    if target_mode is not None:
        worksheet_rel.set("TargetMode", target_mode)
    members[rels_name] = ElementTree.tostring(rels, encoding="utf-8", xml_declaration=True)
    if target.startswith("worksheets/") and old_member != str(PurePosixPath("xl") / target):
        members[str(PurePosixPath("xl") / target)] = members.pop(old_member)
    output = io.BytesIO()
    with ZipFile(output, mode="w", compression=ZIP_DEFLATED) as archive:
        for name, payload in members.items():
            archive.writestr(name, payload)
    return output.getvalue()


def test_preflight_enforces_expanded_size_boundary() -> None:
    source = workbook_bytes()
    with ZipFile(io.BytesIO(source)) as archive:
        expanded = sum(item.file_size for item in archive.infolist())

    preflight_xlsx(source, max_uncompressed_bytes=expanded)
    over_limit = append_zip_entry(source, "custom/extra.bin", b"x")

    with pytest.raises(XlsxPreflightError, match="XLSX_BUDGET_EXCEEDED"):
        preflight_xlsx(over_limit, max_uncompressed_bytes=expanded)


def test_preflight_rejects_extreme_compression_ratio() -> None:
    source = append_zip_entry(workbook_bytes(), "custom/repeated.bin", b"0" * 1_000_000)

    with pytest.raises(XlsxPreflightError, match="XLSX_BUDGET_EXCEEDED"):
        preflight_xlsx(source, max_uncompressed_bytes=2_000_000)


def test_preflight_rejects_dimension_beyond_row_limit() -> None:
    source = workbook_bytes(cells=[(100_001, 1)])

    with pytest.raises(XlsxPreflightError, match="XLSX_BUDGET_EXCEEDED"):
        preflight_xlsx(source, max_uncompressed_bytes=10_000_000)


@pytest.mark.parametrize(
    ("target", "target_mode"),
    [
        ("../../outside.xml", None),
        ("https://example.test/sheet.xml", "External"),
    ],
)
def test_preflight_rejects_invalid_worksheet_relationship_targets(target: str, target_mode: str | None) -> None:
    source = worksheet_relationship_variant(workbook_bytes(), target=target, target_mode=target_mode)

    with pytest.raises(XlsxPreflightError, match="XLSX_FORMAT_INVALID"):
        preflight_xlsx(source, max_uncompressed_bytes=10_000_000)


def test_preflight_rejects_corrupt_zip() -> None:
    with pytest.raises(XlsxPreflightError, match="XLSX_FORMAT_INVALID"):
        preflight_xlsx(b"not-a-workbook", max_uncompressed_bytes=10_000)
