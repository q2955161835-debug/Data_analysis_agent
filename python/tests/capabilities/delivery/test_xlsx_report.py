from __future__ import annotations

from pathlib import Path
from zipfile import ZipFile

from openpyxl import load_workbook
import pandas as pd

from da_worker.capabilities.delivery.contracts import DeliveryMaterial
from da_worker.capabilities.delivery.xlsx_report import build_xlsx_report


def _materials() -> list[DeliveryMaterial]:
    frame = pd.DataFrame(
        {
            "period": ["2026-Q1", "2026-Q2", "2026-Q3"],
            "revenue": [1200.0, 1450.0, 1710.0],
            "conversion": [0.12, 0.15, 0.18],
        }
    )
    return [
        DeliveryMaterial(
            kind="table",
            title="指标表",
            frame=frame,
            narrative=[],
            units={"revenue": "CNY", "conversion": "%"},
            source_artifacts=["input/metrics.csv"],
        ),
        DeliveryMaterial(
            kind="chart",
            title="收入趋势",
            frame=frame[["period", "revenue"]],
            narrative=[],
            units={"revenue": "CNY"},
            source_artifacts=["input/metrics.csv"],
        ),
    ]


def test_xlsx_report_has_auditable_tables_units_page_numbers_and_chart_alt_text(tmp_path: Path) -> None:
    output = tmp_path / "candidate.xlsx"

    build_xlsx_report(_materials(), output, title="经营分析候选报告", language="zh-CN")

    workbook = load_workbook(output, data_only=False)
    assert workbook.sheetnames == ["摘要", "指标表", "收入趋势", "来源"]
    assert workbook["摘要"]["A1"].value == "经营分析候选报告"
    table = workbook["指标表"]
    assert [table.cell(1, column).value for column in range(1, 4)] == [
        "period",
        "revenue (CNY)",
        "conversion (%)",
    ]
    assert table["B2"].number_format == "#,##0.00"
    assert table["C2"].value == 0.12
    assert table["C2"].number_format == "0.0%"
    assert table["A1"].border.top.style == "thin"
    assert table["A1"].border.bottom.style == "thin"
    assert table["A4"].border.bottom.style == "thin"
    assert "&P" in table.oddFooter.center.text
    assert len(workbook["收入趋势"]._charts) == 1
    assert workbook["来源"]["A2"].value == "input/metrics.csv"
    workbook.close()

    with ZipFile(output) as archive:
        drawings = "\n".join(
            archive.read(name).decode("utf-8")
            for name in archive.namelist()
            if name.startswith("xl/drawings/drawing") and name.endswith(".xml")
        )
    assert 'descr="收入趋势: revenue by period (CNY)"' in drawings
