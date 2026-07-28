import io
from zipfile import ZIP_DEFLATED, ZipFile

import pytest
from openpyxl import Workbook

from tests.test_auth import auth_headers
from tests.test_survey_chain_api import _create_project


def _workbook_bytes(*, sheet_count: int = 1, cells: list[tuple[int, int]] | None = None) -> bytes:
    workbook = Workbook()
    while len(workbook.worksheets) < sheet_count:
        workbook.create_sheet()
    for row, column in cells or [(1, 1)]:
        workbook.active.cell(row=row, column=column, value=1)
    buffer = io.BytesIO()
    workbook.save(buffer)
    return buffer.getvalue()


def _append_zip_entry(source: bytes, name: str, payload: bytes) -> bytes:
    buffer = io.BytesIO(source)
    with ZipFile(buffer, mode="a", compression=ZIP_DEFLATED) as archive:
        archive.writestr(name, payload)
    return buffer.getvalue()


def test_xlsx_preflight_enforces_zip_entry_count_boundary(monkeypatch):
    import app.engine.survey.chain as chain_module
    from app.engine.survey.chain import SurveyInputError, _preflight_xlsx

    source = _workbook_bytes()
    with ZipFile(io.BytesIO(source)) as archive:
        entry_count = len(archive.infolist())
    monkeypatch.setattr(chain_module, "_MAX_XLSX_ZIP_ENTRIES", entry_count)

    _preflight_xlsx(source)
    over_limit = _append_zip_entry(source, "custom/extra.bin", b"x")

    with pytest.raises(SurveyInputError, match="Excel 文件过大或结构过于复杂"):
        _preflight_xlsx(over_limit)


def test_xlsx_preflight_enforces_expanded_size_boundary(monkeypatch):
    import app.engine.survey.chain as chain_module
    from app.engine.survey.chain import SurveyInputError, _preflight_xlsx

    source = _workbook_bytes()
    with ZipFile(io.BytesIO(source)) as archive:
        expanded_size = sum(item.file_size for item in archive.infolist())
    monkeypatch.setattr(chain_module, "_MAX_XLSX_EXPANDED_BYTES", expanded_size)
    monkeypatch.setattr(chain_module, "_MAX_XLSX_COMPRESSION_RATIO", 1_000_000.0)

    _preflight_xlsx(source)
    over_limit = _append_zip_entry(source, "custom/extra.bin", b"x")

    with pytest.raises(SurveyInputError, match="Excel 文件过大或结构过于复杂"):
        _preflight_xlsx(over_limit)


def test_xlsx_preflight_rejects_extreme_compression_ratio(monkeypatch):
    import app.engine.survey.chain as chain_module
    from app.engine.survey.chain import SurveyInputError, _preflight_xlsx

    source = _workbook_bytes()
    with ZipFile(io.BytesIO(source)) as archive:
        baseline_ratio = max(
            item.file_size / max(item.compress_size, 1)
            for item in archive.infolist()
        )
    monkeypatch.setattr(
        chain_module,
        "_MAX_XLSX_COMPRESSION_RATIO",
        baseline_ratio + 1,
    )
    monkeypatch.setattr(chain_module, "_MAX_XLSX_EXPANDED_BYTES", 10 * 1024 * 1024)

    _preflight_xlsx(source)
    over_limit = _append_zip_entry(source, "custom/repeated.bin", b"0" * 1_000_000)

    with pytest.raises(SurveyInputError, match="Excel 文件过大或结构过于复杂"):
        _preflight_xlsx(over_limit)


def test_xlsx_preflight_enforces_worksheet_count_boundary(monkeypatch):
    import app.engine.survey.chain as chain_module
    from app.engine.survey.chain import SurveyInputError, _preflight_xlsx

    monkeypatch.setattr(chain_module, "_MAX_XLSX_WORKSHEETS", 2)

    _preflight_xlsx(_workbook_bytes(sheet_count=2))

    with pytest.raises(SurveyInputError, match="Excel 文件过大或结构过于复杂"):
        _preflight_xlsx(_workbook_bytes(sheet_count=3))


def test_xlsx_preflight_rejects_dimension_beyond_row_limit(monkeypatch):
    import app.engine.survey.chain as chain_module
    from app.engine.survey.chain import SurveyInputError, _preflight_xlsx

    monkeypatch.setattr(chain_module, "_MAX_XLSX_ROWS", 1_000)

    with pytest.raises(SurveyInputError, match="Excel 文件过大或结构过于复杂"):
        _preflight_xlsx(_workbook_bytes(cells=[(1_001, 1)]))


def test_xlsx_preflight_enforces_total_materialized_cell_budget(monkeypatch):
    import app.engine.survey.chain as chain_module
    from app.engine.survey.chain import SurveyInputError, _preflight_xlsx

    source = _workbook_bytes(sheet_count=2, cells=[(1, 1), (1, 2), (2, 1), (2, 2)])
    monkeypatch.setattr(chain_module, "_MAX_XLSX_CELLS", 3)

    with pytest.raises(SurveyInputError, match="Excel 文件过大或结构过于复杂"):
        _preflight_xlsx(source)


def test_xlsx_over_budget_api_returns_422_without_deliverable(client):
    from app.engine.survey.chain import _MAX_XLSX_ROWS

    source = _workbook_bytes(cells=[(_MAX_XLSX_ROWS + 1, 1)])
    headers = auth_headers(client)
    project_id = _create_project(client, headers)
    filename = "oversized-dimension.xlsx"
    upload = client.post(
        f"/api/projects/{project_id}/files",
        files={
            "file": (
                filename,
                io.BytesIO(source),
                "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
            )
        },
        headers=headers,
    )
    assert upload.status_code == 201

    response = client.post(
        f"/api/projects/{project_id}/analyses/survey",
        json={"filename": filename},
        headers=headers,
    )

    assert response.status_code == 422
    assert response.json()["detail"] == "Excel 文件过大或结构过于复杂"
    assert client.get(
        f"/api/projects/{project_id}/deliverables", headers=headers
    ).json() == []
