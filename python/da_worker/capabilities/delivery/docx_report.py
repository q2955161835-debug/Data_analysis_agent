from __future__ import annotations

import math
from pathlib import Path

import pandas as pd
from docx import Document
from docx.oxml import OxmlElement
from docx.oxml.ns import qn

from ...security.text import xml_safe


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


def add_three_line_table(document, headers: list[str], rows: list[list[object]], title: str = "") -> None:
    if title:
        _safe_paragraph(document, title)
    table = document.add_table(rows=1 + len(rows), cols=len(headers))
    for index, header in enumerate(headers):
        _safe_cell_text(table.rows[0].cells[index], header)
    for row_index, row in enumerate(rows, start=1):
        for column_index, value in enumerate(row):
            text = "" if value is None else (f"{value:.3f}" if isinstance(value, float) else str(value))
            _safe_cell_text(table.rows[row_index].cells[column_index], text)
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
