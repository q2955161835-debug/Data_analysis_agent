from __future__ import annotations

from io import BytesIO
from pathlib import PurePosixPath
from urllib.parse import unquote, urlsplit
from xml.etree.ElementTree import fromstring, iterparse
from zipfile import ZipFile

from openpyxl.utils.cell import coordinate_to_tuple, range_boundaries


MAX_ZIP_ENTRIES = 10_000
MAX_COMPRESSION_RATIO = 200.0
MAX_WORKSHEETS = 100
MAX_ROWS = 100_000
MAX_COLUMNS = 1_000
MAX_DIMENSION_CELLS = 2_000_000
MAX_MATERIALIZED_CELLS = 2_000_000
WORKBOOK_PART = "xl/workbook.xml"
WORKBOOK_RELS_PART = "xl/_rels/workbook.xml.rels"


class XlsxPreflightError(ValueError):
    def __init__(self, code: str, message: str):
        self.code = code
        super().__init__(f"{code}: {message}")


def _budget_error() -> XlsxPreflightError:
    return XlsxPreflightError("XLSX_BUDGET_EXCEEDED", "workbook exceeds the configured safety budget")


def _check_dimension(reference: str) -> None:
    min_column, min_row, max_column, max_row = range_boundaries(reference)
    cells = (max_row - min_row + 1) * (max_column - min_column + 1)
    if max_row > MAX_ROWS or max_column > MAX_COLUMNS or cells > MAX_DIMENSION_CELLS:
        raise _budget_error()


def _normalize_relationship_target(target: str) -> str:
    if not target or "\\" in target:
        raise ValueError("invalid worksheet relationship target")
    parsed = urlsplit(target)
    if parsed.scheme or parsed.netloc or parsed.query or parsed.fragment:
        raise ValueError("external worksheet relationship target")

    parts: list[str] = [] if parsed.path.startswith("/") else ["xl"]
    for raw_part in parsed.path.split("/"):
        if not raw_part:
            continue
        index = 0
        while index < len(raw_part):
            if raw_part[index] == "%":
                encoded = raw_part[index + 1 : index + 3]
                if len(encoded) != 2 or not all(character in "0123456789abcdefABCDEF" for character in encoded):
                    raise ValueError("invalid relationship target encoding")
                index += 3
            else:
                index += 1
        part = unquote(raw_part)
        if "/" in part or "\\" in part or "\x00" in part:
            raise ValueError("invalid relationship target segment")
        if part == ".":
            continue
        if part == "..":
            if not parts:
                raise ValueError("relationship target escapes archive root")
            parts.pop()
            continue
        if not part:
            raise ValueError("empty relationship target segment")
        parts.append(part)
    if not parts:
        raise ValueError("empty relationship target")
    return str(PurePosixPath(*parts))


def _worksheet_members(archive: ZipFile):
    workbook = fromstring(archive.read(WORKBOOK_PART))
    relationships_root = fromstring(archive.read(WORKBOOK_RELS_PART))
    relationships: dict[str, object] = {}
    for relationship in relationships_root.iter():
        if relationship.tag.rsplit("}", 1)[-1] != "Relationship":
            continue
        relationship_id = relationship.get("Id")
        if not relationship_id or relationship_id in relationships:
            raise ValueError("invalid workbook relationship id")
        relationships[relationship_id] = relationship

    worksheets = []
    for sheet in workbook.iter():
        if sheet.tag.rsplit("}", 1)[-1] != "sheet":
            continue
        relationship_id = next(
            (value for name, value in sheet.attrib.items() if name.rsplit("}", 1)[-1] == "id"),
            None,
        )
        if not relationship_id or relationship_id not in relationships:
            raise ValueError("worksheet has no valid relationship")
        relationship = relationships[relationship_id]
        if not relationship.get("Type", "").endswith("/worksheet"):
            raise ValueError("unsupported worksheet relationship type")
        if relationship.get("TargetMode", "Internal").lower() != "internal":
            raise ValueError("external worksheets are not supported")
        worksheets.append(archive.getinfo(_normalize_relationship_target(relationship.get("Target", ""))))
    return worksheets


def preflight_xlsx(source: bytes, *, max_uncompressed_bytes: int) -> None:
    """Inspect XLSX ZIP/XML budgets before pandas or openpyxl materializes data."""
    if max_uncompressed_bytes < 1:
        raise ValueError("max_uncompressed_bytes must be positive")
    try:
        with ZipFile(BytesIO(source)) as archive:
            entries = archive.infolist()
            names = [entry.filename for entry in entries]
            if len(names) != len(set(names)):
                raise ValueError("duplicate archive member")
            if len(entries) > MAX_ZIP_ENTRIES:
                raise _budget_error()
            expanded_size = sum(entry.file_size for entry in entries)
            compressed_size = sum(entry.compress_size for entry in entries)
            if expanded_size > max_uncompressed_bytes:
                raise _budget_error()
            if expanded_size / max(compressed_size, 1) > MAX_COMPRESSION_RATIO or any(
                entry.file_size / max(entry.compress_size, 1) > MAX_COMPRESSION_RATIO for entry in entries
            ):
                raise _budget_error()

            worksheets = _worksheet_members(archive)
            if len(worksheets) > MAX_WORKSHEETS:
                raise _budget_error()
            materialized_cells = 0
            for worksheet in worksheets:
                with archive.open(worksheet) as stream:
                    for _event, element in iterparse(stream, events=("start",)):
                        local_name = element.tag.rsplit("}", 1)[-1]
                        if local_name == "dimension" and element.get("ref"):
                            _check_dimension(element.get("ref"))
                        elif local_name == "c":
                            materialized_cells += 1
                            if materialized_cells > MAX_MATERIALIZED_CELLS:
                                raise _budget_error()
                            coordinate = element.get("r")
                            if coordinate:
                                row, column = coordinate_to_tuple(coordinate)
                                if row > MAX_ROWS or column > MAX_COLUMNS:
                                    raise _budget_error()
                        element.clear()
    except XlsxPreflightError:
        raise
    except MemoryError:
        raise
    except Exception as exc:
        raise XlsxPreflightError("XLSX_FORMAT_INVALID", "workbook is not a valid supported XLSX") from exc
