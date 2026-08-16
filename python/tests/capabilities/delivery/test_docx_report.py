from __future__ import annotations

from pathlib import Path

from docx import Document
import pandas as pd

from da_worker.capabilities.delivery.docx_report import build_survey_report


def _headings(document: Document) -> list[str]:
    return [paragraph.text for paragraph in document.paragraphs if paragraph.style.name in {"Title", "Heading 1"}]


def test_report_builds_contiguous_sections_and_three_line_tables(tmp_path: Path) -> None:
    result = {
        "profile": {"n_rows": 2, "n_cols": 2, "columns": [{"name": "x", "dtype": "int64", "missing": 0}]},
        "descriptives": pd.DataFrame(
            {"count": [2], "mean": [1.5], "std": [0.7], "min": [1], "max": [2], "skew": [0.0], "kurtosis": [None]},
            index=["x"],
        ),
        "correlations": [{"x": "x", "y": "y", "r": 0.99, "p": 0.00001}],
    }
    output = tmp_path / "report.docx"

    build_survey_report(result, output, title="问卷分析")

    document = Document(output)
    assert _headings(document) == ["问卷分析", "1. 样本概况", "2. 描述性统计", "3. 相关分析"]
    assert len(document.tables) == 3
    assert document.tables[2].rows[1].cells[2].text == "0.990***"
    assert document.tables[2].rows[1].cells[3].text == "<0.001"


def test_report_strips_xml_invalid_text_and_never_renders_nan(tmp_path: Path) -> None:
    result = {
        "alpha": float("nan"),
        "profile": {
            "n_rows": 1,
            "n_cols": 1,
            "columns": [{"name": "列\x0b名\ud83d", "dtype": "str", "missing": 0}],
        },
    }
    output = tmp_path / "report.docx"

    build_survey_report(result, output, title=f"报告\x0c{chr(0xFFFE)}")

    document = Document(output)
    all_text = "\n".join(paragraph.text for paragraph in document.paragraphs)
    for table in document.tables:
        all_text += "".join(cell.text for row in table.rows for cell in row.cells)
    assert "\x0b" not in all_text
    assert "\x0c" not in all_text
    assert "\ud83d" not in all_text
    assert "nan" not in all_text.lower()
