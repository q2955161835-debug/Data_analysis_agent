from __future__ import annotations

import math
from pathlib import Path

import pandas as pd
from docx import Document
from docx.enum.table import WD_CELL_VERTICAL_ALIGNMENT
from docx.enum.text import WD_ALIGN_PARAGRAPH
from docx.oxml import OxmlElement
from docx.oxml.ns import qn
from docx.shared import Inches, Pt, RGBColor

from ...security.text import xml_safe
from .contracts import DeliveryMaterial
from .formatting import field_label, format_value


def _safe_paragraph(document, text: object = ""):
    return document.add_paragraph(xml_safe(text))


def _safe_heading(document, text: object, level: int):
    return document.add_heading(xml_safe(text), level=level)


def _safe_cell_text(cell, text: object) -> None:
    cell.text = xml_safe(text)


def _three_line_borders(table, heavy: int = 12, light: int = 6) -> None:
    borders = OxmlElement("w:tblBorders")
    for edge in ("top", "bottom"):
        element = OxmlElement(f"w:{edge}")
        element.set(qn("w:val"), "single")
        element.set(qn("w:sz"), str(heavy))
        element.set(qn("w:color"), "000000")
        borders.append(element)
    for edge in ("left", "right", "insideH", "insideV"):
        element = OxmlElement(f"w:{edge}")
        element.set(qn("w:val"), "none")
        borders.append(element)
    table._tbl.tblPr.append(borders)
    for cell in table.rows[0].cells:
        cell_borders = OxmlElement("w:tcBorders")
        bottom = OxmlElement("w:bottom")
        bottom.set(qn("w:val"), "single")
        bottom.set(qn("w:sz"), str(light))
        bottom.set(qn("w:color"), "000000")
        cell_borders.append(bottom)
        cell._tc.get_or_add_tcPr().append(cell_borders)


def _set_table_geometry(table, column_widths: list[int]) -> None:
    table.autofit = False
    properties = table._tbl.tblPr
    width = properties.first_child_found_in("w:tblW")
    if width is None:
        width = OxmlElement("w:tblW")
        properties.append(width)
    width.set(qn("w:w"), str(sum(column_widths)))
    width.set(qn("w:type"), "dxa")
    indent = OxmlElement("w:tblInd")
    indent.set(qn("w:w"), "120")
    indent.set(qn("w:type"), "dxa")
    properties.append(indent)
    margins = OxmlElement("w:tblCellMar")
    for name, value in (("top", 80), ("start", 120), ("bottom", 80), ("end", 120)):
        margin = OxmlElement(f"w:{name}")
        margin.set(qn("w:w"), str(value))
        margin.set(qn("w:type"), "dxa")
        margins.append(margin)
    properties.append(margins)

    grid = table._tbl.tblGrid
    for child in list(grid):
        grid.remove(child)
    for column_width in column_widths:
        column = OxmlElement("w:gridCol")
        column.set(qn("w:w"), str(column_width))
        grid.append(column)
    for row in table.rows:
        for cell, column_width in zip(row.cells, column_widths):
            cell.vertical_alignment = WD_CELL_VERTICAL_ALIGNMENT.CENTER
            cell_width = cell._tc.get_or_add_tcPr().first_child_found_in("w:tcW")
            if cell_width is None:
                cell_width = OxmlElement("w:tcW")
                cell._tc.get_or_add_tcPr().append(cell_width)
            cell_width.set(qn("w:w"), str(column_width))
            cell_width.set(qn("w:type"), "dxa")


def _repeat_and_shade_header(table) -> None:
    row_properties = table.rows[0]._tr.get_or_add_trPr()
    repeat = OxmlElement("w:tblHeader")
    repeat.set(qn("w:val"), "true")
    row_properties.append(repeat)
    for cell in table.rows[0].cells:
        shading = OxmlElement("w:shd")
        shading.set(qn("w:fill"), "F2F4F7")
        cell._tc.get_or_add_tcPr().append(shading)
        for run in cell.paragraphs[0].runs:
            run.bold = True


def add_three_line_table(
    document,
    headers: list[str],
    rows: list[list[object]],
    title: str = "",
    column_widths: list[int] | None = None,
) -> None:
    if title:
        _safe_paragraph(document, title)
    table = document.add_table(rows=1 + len(rows), cols=len(headers))
    for index, header in enumerate(headers):
        _safe_cell_text(table.rows[0].cells[index], header)
    for row_index, row in enumerate(rows, start=1):
        for column_index, value in enumerate(row):
            text = "" if value is None else (f"{value:.3f}" if isinstance(value, float) else str(value))
            _safe_cell_text(table.rows[row_index].cells[column_index], text)
    if column_widths is None:
        base, remainder = divmod(9360, len(headers))
        column_widths = [base + (1 if index < remainder else 0) for index in range(len(headers))]
    if len(column_widths) != len(headers) or sum(column_widths) != 9360:
        raise ValueError("DOCX_TABLE_GEOMETRY_INVALID: column widths must match headers and total 9360 DXA")
    _set_table_geometry(table, column_widths)
    _repeat_and_shade_header(table)
    _three_line_borders(table)


def _clean_float(value: object) -> float | None:
    if value is None:
        return None
    try:
        converted = float(value)
    except (TypeError, ValueError):
        return None
    return converted if math.isfinite(converted) else None


def _format_p_cell(value: object) -> str:
    p_value = _clean_float(value)
    if p_value is None:
        return ""
    return "<0.001" if p_value < 0.001 else f"{p_value:.3f}"


def _p_clause(value: object) -> str:
    p_value = _clean_float(value)
    if p_value is None:
        return "p 未知"
    return "p < 0.001" if p_value < 0.001 else f"p = {p_value:.3f}"


def _stars(value: object) -> str:
    p_value = _clean_float(value)
    if p_value is None:
        return ""
    if p_value < 0.001:
        return "***"
    if p_value < 0.01:
        return "**"
    if p_value < 0.05:
        return "*"
    return ""


def _add_profile(document, value: dict[str, object], index: int) -> None:
    _safe_heading(document, f"{index}. 样本概况", 1)
    _safe_paragraph(document, f"样本量：{value['n_rows']} 行 × {value['n_cols']} 列。")
    rows = [[column["name"], column["dtype"], column["missing"]] for column in value.get("columns", [])]
    add_three_line_table(document, ["列名", "数据类型", "缺失值数"], rows)


def _add_alpha(document, value: object, index: int) -> None:
    _safe_heading(document, f"{index}. 信度分析", 1)
    alpha = _clean_float(value)
    if alpha is None:
        _safe_paragraph(document, "Cronbach's α 无法计算（数据不满足计算条件）。")
        return
    judgment = "良好" if alpha >= 0.8 else "可接受" if alpha >= 0.7 else "偏低"
    _safe_paragraph(document, f"Cronbach's α = {alpha:.3f}，信度{judgment}。")


def _add_descriptives(document, value: object, index: int) -> None:
    _safe_heading(document, f"{index}. 描述性统计", 1)
    frame = value if isinstance(value, pd.DataFrame) else pd.DataFrame(value)
    rows = []
    for name, row in frame.iterrows():
        count = row["count"]
        rows.append(
            [
                str(name),
                int(count) if pd.notna(count) else None,
                _clean_float(row["mean"]),
                _clean_float(row["std"]),
                _clean_float(row["min"]),
                _clean_float(row["max"]),
                _clean_float(row["skew"]),
                _clean_float(row["kurtosis"]),
            ]
        )
    add_three_line_table(document, ["变量", "N", "均值", "标准差", "最小值", "最大值", "偏度", "峰度"], rows)


def _group_sentence(test: dict[str, object]) -> str:
    groups = test.get("groups", [])
    sample_sizes = [group["n"] for group in groups]
    statistic = _clean_float(test.get("stat"))
    effect = _clean_float(test.get("effect_size"))
    statistic_text = f"{statistic:.3f}" if statistic is not None else "N/A"
    effect_text = f"{effect:.3f}" if effect is not None else "N/A"
    if test.get("method") == "t 检验":
        degrees = _clean_float(test.get("df"))
        if degrees is None:
            degrees = sum(sample_sizes) - 2
        degrees_text = f"{degrees:.2f}" if not degrees.is_integer() else str(int(degrees))
        return f"独立样本 t 检验：t({degrees_text}) = {statistic_text}，{_p_clause(test.get('p'))}，{test.get('effect_name', '')} = {effect_text}。"
    first_degrees = len(sample_sizes) - 1
    second_degrees = sum(sample_sizes) - len(sample_sizes)
    return f"单因素方差分析：F({first_degrees}, {second_degrees}) = {statistic_text}，{_p_clause(test.get('p'))}，{test.get('effect_name', '')} = {effect_text}。"


def _add_group_tests(document, value: list[dict[str, object]], index: int) -> None:
    _safe_heading(document, f"{index}. 差异检验", 1)
    for test in value:
        rows = [
            [group["name"], group["n"], _clean_float(group["mean"]), _clean_float(group["std"])]
            for group in test.get("groups", [])
        ]
        label = test.get("label", "")
        method = test.get("method", "")
        add_three_line_table(
            document,
            ["分组", "N", "均值", "标准差"],
            rows,
            title=f"分组变量：{label}（{method}）" if label else str(method),
        )
        _safe_paragraph(document, _group_sentence(test))


def _add_correlations(document, value: list[dict[str, object]], index: int) -> None:
    _safe_heading(document, f"{index}. 相关分析", 1)
    rows = []
    for item in value:
        coefficient = _clean_float(item.get("r"))
        coefficient_text = f"{coefficient:.3f}{_stars(item.get('p'))}" if coefficient is not None else ""
        rows.append([item.get("x"), item.get("y"), coefficient_text, _format_p_cell(item.get("p"))])
    add_three_line_table(document, ["变量1", "变量2", "r", "p"], rows)
    _safe_paragraph(document, "注：* p<0.05，** p<0.01，*** p<0.001。")


def _add_regression(document, value: dict[str, object], index: int) -> None:
    _safe_heading(document, f"{index}. 回归分析", 1)
    rows = [
        [
            coefficient["name"],
            _clean_float(coefficient["coef"]),
            _clean_float(coefficient["se"]),
            _clean_float(coefficient["t"]),
            _format_p_cell(coefficient["p"]),
            _clean_float(coefficient["vif"]),
        ]
        for coefficient in value.get("coefs", [])
    ]
    add_three_line_table(document, ["变量", "系数", "标准误", "t值", "p值", "VIF"], rows)
    r_squared = _clean_float(value.get("r2"))
    adjusted = _clean_float(value.get("adj_r2"))
    r_squared_text = f"{r_squared:.3f}" if r_squared is not None else "N/A"
    adjusted_text = f"{adjusted:.3f}" if adjusted is not None else "N/A"
    _safe_paragraph(document, f"模型 R² = {r_squared_text}，调整后 R² = {adjusted_text}，F 检验 {_p_clause(value.get('f_p'))}。")


_SECTIONS = (
    ("profile", _add_profile),
    ("alpha", _add_alpha),
    ("descriptives", _add_descriptives),
    ("group_tests", _add_group_tests),
    ("correlations", _add_correlations),
    ("regression", _add_regression),
)


def build_survey_report(result: dict[str, object], out_path: Path, title: str) -> None:
    document = Document()
    _safe_heading(document, title, 0)
    section_index = 1
    for key, builder in _SECTIONS:
        if key in result:
            builder(document, result[key], section_index)
            section_index += 1
    document.save(str(out_path))


def _set_delivery_styles(document) -> None:
    section = document.sections[0]
    section.page_width = Inches(8.5)
    section.page_height = Inches(11)
    section.top_margin = Inches(1)
    section.right_margin = Inches(1)
    section.bottom_margin = Inches(1)
    section.left_margin = Inches(1)
    section.header_distance = Inches(0.492)
    section.footer_distance = Inches(0.492)

    normal = document.styles["Normal"]
    normal.font.name = "Calibri"
    normal.font.size = Pt(11)
    normal.paragraph_format.space_before = Pt(0)
    normal.paragraph_format.space_after = Pt(6)
    normal.paragraph_format.line_spacing = 1.10
    for style_name, size, color, before, after in (
        ("Heading 1", 16, "2E74B5", 16, 8),
        ("Heading 2", 13, "2E74B5", 12, 6),
        ("Heading 3", 12, "1F4D78", 8, 4),
    ):
        style = document.styles[style_name]
        style.font.name = "Calibri"
        style.font.size = Pt(size)
        style.font.color.rgb = RGBColor.from_string(color)
        style.paragraph_format.space_before = Pt(before)
        style.paragraph_format.space_after = Pt(after)


def _page_field(paragraph, instruction: str) -> None:
    run = paragraph.add_run()
    begin = OxmlElement("w:fldChar")
    begin.set(qn("w:fldCharType"), "begin")
    text = OxmlElement("w:instrText")
    text.set(qn("xml:space"), "preserve")
    text.text = instruction
    separate = OxmlElement("w:fldChar")
    separate.set(qn("w:fldCharType"), "separate")
    placeholder = OxmlElement("w:t")
    placeholder.text = "1"
    end = OxmlElement("w:fldChar")
    end.set(qn("w:fldCharType"), "end")
    for element in (begin, text, separate, placeholder, end):
        run._r.append(element)


def _set_delivery_header_footer(document, title: str, language: str) -> None:
    section = document.sections[0]
    header = section.header.paragraphs[0]
    header.text = xml_safe("候选分析报告" if language == "zh-CN" else "Candidate Analysis Report")
    header.alignment = WD_ALIGN_PARAGRAPH.RIGHT
    for run in header.runs:
        run.font.name = "Calibri"
        run.font.size = Pt(9)
        run.font.color.rgb = RGBColor.from_string("6B7280")

    footer = section.footer.paragraphs[0]
    footer.alignment = WD_ALIGN_PARAGRAPH.RIGHT
    footer.add_run("第 " if language == "zh-CN" else "Page ")
    _page_field(footer, "PAGE")
    footer.add_run(" 页 / 共 " if language == "zh-CN" else " of ")
    _page_field(footer, "NUMPAGES")
    if language == "zh-CN":
        footer.add_run(" 页")
    for run in footer.runs:
        run.font.name = "Calibri"
        run.font.size = Pt(9)
        run.font.color.rgb = RGBColor.from_string("6B7280")


def _source_note(document, sources: list[str], language: str) -> None:
    prefix = "来源：" if language == "zh-CN" else "Source: "
    paragraph = _safe_paragraph(document, prefix + ", ".join(sources))
    paragraph.paragraph_format.space_before = Pt(4)
    paragraph.paragraph_format.space_after = Pt(4)
    for run in paragraph.runs:
        run.font.size = Pt(9)
        run.font.color.rgb = RGBColor.from_string("6B7280")


def _add_delivery_table(document, material: DeliveryMaterial, language: str) -> None:
    headers = [field_label(str(field), material.units.get(str(field))) for field in material.frame.columns]
    rows = [
        [
            format_value(value, unit=material.units.get(str(field)), field=str(field), language=language)
            for field, value in row.items()
        ]
        for _, row in material.frame.iterrows()
    ]
    add_three_line_table(document, headers, rows)


def build_delivery_docx(
    materials: list[DeliveryMaterial],
    out_path: Path,
    *,
    title: str,
    language: str,
    chart_paths: dict[int, tuple[Path, str]],
    include_reproducibility: bool = True,
) -> None:
    document = Document()
    _set_delivery_styles(document)
    _set_delivery_header_footer(document, title, language)

    kicker = _safe_paragraph(document, "DATA ANALYSIS CANDIDATE" if language == "en" else "数据分析候选交付")
    kicker.paragraph_format.space_after = Pt(4)
    for run in kicker.runs:
        run.bold = True
        run.font.size = Pt(10)
        run.font.color.rgb = RGBColor.from_string("2E74B5")
    title_paragraph = _safe_paragraph(document, title)
    title_paragraph.paragraph_format.space_after = Pt(16)
    for run in title_paragraph.runs:
        run.bold = True
        run.font.name = "Calibri"
        run.font.size = Pt(23)
        run.font.color.rgb = RGBColor.from_string("0B2545")

    for index, material in enumerate(materials):
        _safe_heading(document, material.title, 1)
        if material.kind == "narrative":
            for text in material.paragraphs:
                _safe_paragraph(document, text)
            for label, value in material.narrative:
                paragraph = document.add_paragraph()
                label_run = paragraph.add_run(f"{xml_safe(label)}: ")
                label_run.bold = True
                paragraph.add_run(xml_safe(value))
        elif material.kind == "table":
            _add_delivery_table(document, material, language)
        elif material.kind == "chart":
            chart_path, alt_text = chart_paths[index]
            shape = document.add_picture(str(chart_path), width=Inches(6.25))
            shape._inline.docPr.set("descr", xml_safe(alt_text))
            shape._inline.docPr.set("title", xml_safe(material.title))
            document.paragraphs[-1].alignment = WD_ALIGN_PARAGRAPH.CENTER
        else:
            _add_delivery_table(document, material, language)
        _source_note(document, material.source_artifacts, language)

    if include_reproducibility:
        _safe_heading(document, "复现信息" if language == "zh-CN" else "Reproducibility", 1)
        sources = sorted({source for material in materials for source in material.source_artifacts})
        _safe_paragraph(
            document,
            ("本候选交付仅由已声明来源生成：" if language == "zh-CN" else "This candidate was generated only from declared sources: ")
            + ", ".join(sources),
        )
    document.core_properties.title = xml_safe(title)
    document.core_properties.author = "Data Analysis Agent"
    document.save(str(out_path))
