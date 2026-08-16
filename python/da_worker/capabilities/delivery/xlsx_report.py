from __future__ import annotations

import os
from pathlib import Path
import re
from xml.etree import ElementTree
from zipfile import ZIP_DEFLATED, ZipFile

import numpy as np
import pandas as pd
from openpyxl import Workbook
from openpyxl.chart import LineChart, Reference
from openpyxl.styles import Alignment, Border, Font, PatternFill, Side
from openpyxl.utils import get_column_letter

from ...security.text import xml_safe
from .contracts import DeliveryMaterial
from .formatting import excel_number_format, field_label


_INVALID_SHEET_CHARS = re.compile(r"[\\/*?:\[\]]")


def _sheet_name(title: str, used: set[str]) -> str:
    base = _INVALID_SHEET_CHARS.sub(" ", xml_safe(title)).strip()[:31] or "Section"
    candidate = base
    suffix = 2
    while candidate in used:
        tail = f"-{suffix}"
        candidate = f"{base[:31 - len(tail)]}{tail}"
        suffix += 1
    used.add(candidate)
    return candidate


def _python_value(value: object) -> object:
    if value is None:
        return None
    if isinstance(value, np.generic):
        value = value.item()
    if isinstance(value, float) and not np.isfinite(value):
        return None
    return xml_safe(value) if isinstance(value, str) else value


def _page_setup(sheet) -> None:
    sheet.sheet_view.showGridLines = False
    sheet.freeze_panes = "A2"
    sheet.oddFooter.center.text = "Page &[Page] of &[Pages]"
    sheet.oddFooter.center.size = 9
    sheet.oddFooter.center.color = "6B7280"
    sheet.page_margins.left = 0.5
    sheet.page_margins.right = 0.5
    sheet.page_margins.top = 0.75
    sheet.page_margins.bottom = 0.75


def _write_material_table(sheet, material: DeliveryMaterial) -> int:
    fields = [str(field) for field in material.frame.columns]
    headers = [field_label(field, material.units.get(field)) for field in fields]
    for column, header in enumerate(headers, start=1):
        cell = sheet.cell(1, column, header)
        cell.font = Font(name="Calibri", size=11, bold=True, color="FFFFFF")
        cell.fill = PatternFill("solid", fgColor="2E74B5")
        cell.alignment = Alignment(horizontal="center", vertical="center", wrap_text=True)
    for row_index, (_, row) in enumerate(material.frame.iterrows(), start=2):
        for column_index, field in enumerate(fields, start=1):
            cell = sheet.cell(row_index, column_index, _python_value(row[field]))
            cell.font = Font(name="Calibri", size=11)
            cell.alignment = Alignment(
                horizontal="right" if isinstance(cell.value, (int, float)) and not isinstance(cell.value, bool) else "left",
                vertical="center",
            )
            if isinstance(cell.value, (int, float)) and not isinstance(cell.value, bool):
                cell.number_format = excel_number_format(material.units.get(field))

    thin = Side(style="thin", color="000000")
    for cell in sheet[1]:
        cell.border = Border(top=thin, bottom=thin)
    final_row = max(2, len(material.frame) + 1)
    for cell in sheet[final_row]:
        cell.border = Border(bottom=thin)
    for column_index, field in enumerate(fields, start=1):
        values = [headers[column_index - 1], *[xml_safe(value) for value in material.frame[field].head(100).tolist()]]
        width = min(32, max(10, max(len(value) for value in values) + 2))
        sheet.column_dimensions[get_column_letter(column_index)].width = width
    sheet.row_dimensions[1].height = 24
    return final_row


def _add_source_note(sheet, row: int, sources: list[str], language: str) -> None:
    prefix = "来源：" if language == "zh-CN" else "Source: "
    cell = sheet.cell(row, 1, prefix + ", ".join(sources))
    cell.font = Font(name="Calibri", size=9, italic=True, color="6B7280")


def _annotate_drawings(path: Path, descriptions: list[str]) -> None:
    if not descriptions:
        return
    temporary = path.with_name(f".{path.name}.annotated.tmp")
    description_index = 0
    with ZipFile(path, "r") as source, ZipFile(temporary, "w", compression=ZIP_DEFLATED, compresslevel=9) as target:
        for item in source.infolist():
            data = source.read(item.filename)
            if item.filename.startswith("xl/drawings/drawing") and item.filename.endswith(".xml"):
                root = ElementTree.fromstring(data)
                changed = False
                for element in root.iter():
                    if not element.tag.endswith("}cNvPr") or description_index >= len(descriptions):
                        continue
                    element.set("descr", xml_safe(descriptions[description_index]))
                    description_index += 1
                    changed = True
                if changed:
                    data = ElementTree.tostring(root, encoding="utf-8", xml_declaration=True)
            target.writestr(item, data)
    os.replace(temporary, path)
    if description_index != len(descriptions):
        raise ValueError("DELIVERY_XLSX_ALT_TEXT_MISSING: not every chart received a description")


def build_xlsx_report(
    materials: list[DeliveryMaterial],
    out_path: Path,
    *,
    title: str,
    language: str,
) -> None:
    workbook = Workbook()
    summary = workbook.active
    summary.title = "摘要" if language == "zh-CN" else "Summary"
    _page_setup(summary)
    summary["A1"] = xml_safe(title)
    summary["A1"].font = Font(name="Calibri", size=20, bold=True, color="0B2545")
    summary["A1"].alignment = Alignment(vertical="center")
    summary.row_dimensions[1].height = 34
    summary["A3"] = "候选交付，验证通过前不得发布。" if language == "zh-CN" else "Candidate output; do not publish before validation."
    summary["A3"].font = Font(name="Calibri", size=11, color="6B7280")
    summary.column_dimensions["A"].width = 72

    used = {summary.title}
    drawing_descriptions: list[str] = []
    for material in materials:
        sheet = workbook.create_sheet(_sheet_name(material.title, used))
        _page_setup(sheet)
        if material.kind == "narrative":
            sheet["A1"] = xml_safe(material.title)
            sheet["A1"].font = Font(name="Calibri", size=16, bold=True, color="2E74B5")
            sheet["A1"].alignment = Alignment(vertical="center")
            sheet.row_dimensions[1].height = 28
            for row_index, (label, value) in enumerate(material.narrative, start=3):
                sheet.cell(row_index, 1, xml_safe(label)).font = Font(name="Calibri", bold=True)
                sheet.cell(row_index, 2, xml_safe(value)).alignment = Alignment(wrap_text=True, vertical="top")
            sheet.column_dimensions["A"].width = 24
            sheet.column_dimensions["B"].width = 72
            _add_source_note(sheet, len(material.narrative) + 5, material.source_artifacts, language)
            continue

        final_row = _write_material_table(sheet, material)
        _add_source_note(sheet, final_row + 2, material.source_artifacts, language)
        if material.kind == "chart":
            chart = LineChart()
            chart.title = xml_safe(material.title)
            chart.style = 13
            chart.height = 8
            chart.width = 15
            chart.legend = None if len(material.frame.columns) == 2 else chart.legend
            data = Reference(sheet, min_col=2, max_col=len(material.frame.columns), min_row=1, max_row=final_row)
            categories = Reference(sheet, min_col=1, min_row=2, max_row=final_row)
            chart.add_data(data, titles_from_data=True)
            chart.set_categories(categories)
            category = str(material.frame.columns[0])
            series = ", ".join(str(field) for field in material.frame.columns[1:])
            units = [material.units.get(str(field), "") for field in material.frame.columns[1:]]
            unit = next((item for item in units if item), "")
            chart.x_axis.title = xml_safe(category)
            chart.y_axis.title = xml_safe(unit)
            chart.y_axis.numFmt = "0.0%" if unit == "%" else "#,##0.00"
            numeric_values = pd.to_numeric(
                material.frame.iloc[:, 1:].stack(future_stack=True),
                errors="coerce",
            ).dropna()
            if not numeric_values.empty:
                lower = float(numeric_values.min())
                upper = float(numeric_values.max())
                span = upper - lower
                padding = span * 0.12 if span > 0 else max(abs(lower) * 0.1, 1.0)
                chart.y_axis.scaling.min = max(0.0, lower - padding) if lower >= 0 else lower - padding
                chart.y_axis.scaling.max = upper + padding
            sheet.add_chart(chart, f"A{final_row + 4}")
            unit_suffix = f" ({xml_safe(unit)})" if unit else ""
            drawing_descriptions.append(f"{xml_safe(material.title)}: {xml_safe(series)} by {xml_safe(category)}{unit_suffix}")

    sources_sheet = workbook.create_sheet("来源" if language == "zh-CN" else "Sources")
    _page_setup(sources_sheet)
    sources_sheet["A1"] = "来源路径" if language == "zh-CN" else "Source artifact"
    sources_sheet["A1"].font = Font(name="Calibri", bold=True, color="FFFFFF")
    sources_sheet["A1"].fill = PatternFill("solid", fgColor="2E74B5")
    sources_sheet["A1"].alignment = Alignment(vertical="center")
    sources_sheet.row_dimensions[1].height = 24
    for row_index, source in enumerate(sorted({source for material in materials for source in material.source_artifacts}), start=2):
        sources_sheet.cell(row_index, 1, source)
    sources_sheet.column_dimensions["A"].width = 72

    workbook.properties.title = xml_safe(title)
    workbook.properties.creator = "Data Analysis Agent"
    workbook.save(out_path)
    _annotate_drawings(out_path, drawing_descriptions)
