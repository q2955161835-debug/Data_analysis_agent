from __future__ import annotations

import os
import math
from dataclasses import replace
from pathlib import Path
import re
import unicodedata
from xml.etree import ElementTree
from zipfile import ZIP_DEFLATED, ZipFile

import numpy as np
from openpyxl import Workbook
from openpyxl.chart import BarChart, LineChart, Reference
from openpyxl.chart.data_source import AxDataSource, StrData, StrRef, StrVal
from openpyxl.styles import Alignment, Border, Font, PatternFill, Side
from openpyxl.utils import get_column_letter

from ...security.text import xml_safe
from .contracts import DeliveryMaterial
from .charts import chart_y_limits, prepare_chart_data
from .formatting import excel_number_format, field_label


_INVALID_SHEET_CHARS = re.compile(r"[\\/*?:\[\]]")


def _cell(sheet, row: int, column: int, value: object):
    cell = sheet.cell(row, column, _python_value(value))
    if isinstance(cell.value, str):
        cell.data_type = "s"
    return cell


def _paragraph_lines(text: str) -> list[str]:
    # Rows cannot grow beyond 409 points, and cells silently truncate after
    # 32,767 characters. Split before assigning values to preserve all prose.
    lines: list[str] = []
    current: list[str] = []
    width = 0
    # Keep ordinary decimal/scientific values together: splitting after a decimal
    # point changes their appearance and can turn a suffix into a phone-like ID.
    tokens = re.findall(r"[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?|.", text, re.DOTALL)
    pieces = [piece for token in tokens for piece in ([token] if len(token) <= 80 else list(token))]
    for piece in pieces:
        piece_width = sum(0 if unicodedata.combining(character) else 2 if unicodedata.east_asian_width(character) in {"W", "F"} else 1 for character in piece)
        if current and width + piece_width > 80:
            lines.append("".join(current))
            current, width = [], 0
        current.append(piece)
        width += piece_width
        if piece == "\n":
            lines.append("".join(current))
            current, width = [], 0
    if current:
        lines.append("".join(current))
    return lines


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
    sheet.sheet_properties.pageSetUpPr.fitToPage = True
    sheet.page_setup.fitToWidth = 1
    sheet.page_setup.fitToHeight = 0


def _write_material_table(sheet, material: DeliveryMaterial) -> int:
    fields = [str(field) for field in material.frame.columns]
    headers = [field_label(field, material.units.get(field)) for field in fields]
    for column, header in enumerate(headers, start=1):
        cell = _cell(sheet, 1, column, header)
        cell.font = Font(name="Calibri", size=11, bold=True, color="FFFFFF")
        cell.fill = PatternFill("solid", fgColor="2E74B5")
        cell.alignment = Alignment(horizontal="center", vertical="center", wrap_text=True)
    for row_index, (_, row) in enumerate(material.frame.iterrows(), start=2):
        for column_index, field in enumerate(fields, start=1):
            cell = _cell(sheet, row_index, column_index, row[field])
            cell.font = Font(name="Calibri", size=11)
            cell.alignment = Alignment(
                horizontal="right" if isinstance(cell.value, (int, float)) and not isinstance(cell.value, bool) else "left",
                vertical="center",
                wrap_text=True,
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
    for row in sheet.iter_rows(min_row=1, max_row=final_row, max_col=len(fields)):
        lines = 1
        for cell in row:
            width = max(1, sheet.column_dimensions[cell.column_letter].width - 2)
            text = xml_safe(cell.value) if cell.value is not None else ""
            wrapped = sum(max(1, math.ceil(sum(0 if unicodedata.combining(char) else
                2 if unicodedata.east_asian_width(char) in {"W", "F"} else 1 for char in line) / width))
                for line in text.split("\n"))
            lines = max(lines, wrapped)
        height = max(24, lines * 16 + 8)
        if height > 409:
            raise ValueError("DELIVERY_XLSX_CELL_TEXT_TOO_LONG: table text exceeds a printable row")
        sheet.row_dimensions[row[0].row].height = height
    return final_row


def _add_source_note(sheet, row: int, sources: list[str], language: str) -> None:
    prefix = "来源：" if language == "zh-CN" else "Source: "
    cell = _cell(sheet, row, 1, prefix + ", ".join(sources))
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
    _cell(summary, 1, 1, title)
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
            _cell(sheet, 1, 1, material.title)
            sheet["A1"].font = Font(name="Calibri", size=16, bold=True, color="2E74B5")
            sheet["A1"].alignment = Alignment(vertical="center")
            sheet.row_dimensions[1].height = 28
            next_row = 3
            for text in material.paragraphs:
                for line in _paragraph_lines(text):
                    cell = _cell(sheet, next_row, 1, line)
                    sheet.merge_cells(start_row=next_row, start_column=1, end_row=next_row, end_column=2)
                    cell.alignment = Alignment(wrap_text=True, vertical="top")
                    sheet.row_dimensions[next_row].height = 30
                    next_row += 1
                next_row += 1
            for row_index, (label, value) in enumerate(material.narrative, start=next_row):
                _cell(sheet, row_index, 1, label).font = Font(name="Calibri", bold=True)
                _cell(sheet, row_index, 2, value).alignment = Alignment(wrap_text=True, vertical="top")
            sheet.column_dimensions["A"].width = 24
            sheet.column_dimensions["B"].width = 72
            _add_source_note(sheet, next_row + len(material.narrative) + 2, material.source_artifacts, language)
            continue

        if material.kind == "chart":
            material = replace(material, frame=prepare_chart_data(
                material.frame, list(material.frame.columns), material.category_order))
        final_row = _write_material_table(sheet, material)
        _add_source_note(sheet, final_row + 2, material.source_artifacts, language)
        if material.kind == "chart":
            chart = BarChart() if material.chart_type == "bar" else LineChart()
            if material.chart_type == "bar":
                chart.type = "col"
                chart.grouping = "clustered"
                chart.overlap = 0
            chart.title = xml_safe(material.title)
            chart.style = 13
            chart.height = 8
            chart.width = 15
            chart.legend = None if len(material.frame.columns) == 2 else chart.legend
            data = Reference(sheet, min_col=2, max_col=len(material.frame.columns), min_row=1, max_row=final_row)
            categories = Reference(sheet, min_col=1, min_row=2, max_row=final_row)
            chart.add_data(data, titles_from_data=True)
            chart.set_categories(categories)
            labels = [xml_safe(value) for value in material.frame.iloc[:, 0].tolist()]
            # Excel must receive text-category references, including cached labels;
            # an uncached numRef can render a bare axis for string categories.
            for series_entry in chart.series:
                series_entry.cat = AxDataSource(strRef=StrRef(f=str(categories), strCache=StrData(
                    ptCount=len(labels), pt=[StrVal(idx=index, v=label) for index, label in enumerate(labels)])))
            chart.x_axis.tickLblPos = "nextTo"
            chart.x_axis.tickLblSkip = 1
            chart.x_axis.delete = False
            category = str(material.frame.columns[0])
            series = ", ".join(str(field) for field in material.frame.columns[1:])
            units = [material.units.get(str(field), "") for field in material.frame.columns[1:]]
            unit = next((item for item in units if item), "")
            chart.x_axis.title = xml_safe(category)
            chart.y_axis.title = xml_safe(unit)
            chart.x_axis.title.overlay = False
            chart.y_axis.title.overlay = False
            chart.y_axis.delete = False
            chart.y_axis.tickLblPos = "nextTo"
            chart.title.overlay = False
            if chart.legend is not None:
                chart.legend.overlay = False
            chart.y_axis.numFmt = "0.0%" if unit == "%" else "#,##0.00"
            chart.y_axis.scaling.min, chart.y_axis.scaling.max = chart_y_limits(material.frame, material.chart_type)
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
        _cell(sources_sheet, row_index, 1, source)
    sources_sheet.column_dimensions["A"].width = 72

    workbook.properties.title = xml_safe(title)
    workbook.properties.creator = "Data Analysis Agent"
    workbook.save(out_path)
    _annotate_drawings(out_path, drawing_descriptions)
