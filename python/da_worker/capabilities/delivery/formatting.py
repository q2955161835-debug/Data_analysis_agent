from __future__ import annotations

import math

import numpy as np

from ...security.text import xml_safe


def clean_number(value: object) -> float | None:
    if value is None or isinstance(value, bool):
        return None
    try:
        converted = float(value)
    except (TypeError, ValueError):
        return None
    return converted if math.isfinite(converted) else None


def significance_stars(p_value: object) -> str:
    value = clean_number(p_value)
    if value is None:
        return ""
    if value < 0.001:
        return "***"
    if value < 0.01:
        return "**"
    if value < 0.05:
        return "*"
    return ""


def format_p_value(p_value: object, *, language: str = "en") -> str:
    value = clean_number(p_value)
    if value is None:
        return "p 未知" if language == "zh-CN" else "p unknown"
    relation = "p < 0.001" if value < 0.001 else f"p = {value:.3f}"
    return f"{relation}{significance_stars(value)}"


def excel_number_format(unit: str | None) -> str:
    normalized = (unit or "").strip().lower()
    if normalized in {"%", "percent", "percentage"}:
        return "0.0%"
    if normalized in {"cny", "rmb", "usd", "eur", "gbp", "$", "¥", "€", "£"}:
        return "#,##0.00"
    return "#,##0.###"


def format_value(value: object, *, unit: str | None = None, field: str | None = None, language: str = "en") -> str:
    normalized_field = (field or "").replace("_", "").lower()
    if normalized_field in {"p", "pvalue", "probability"}:
        return format_p_value(value, language=language)
    number = clean_number(value)
    if number is None:
        if value is None or (isinstance(value, (float, np.floating)) and np.isnan(value)):
            return ""
        return xml_safe(value)
    normalized_unit = (unit or "").strip().lower()
    if normalized_unit in {"%", "percent", "percentage"}:
        return f"{number * 100:.1f}%"
    if float(number).is_integer():
        return f"{int(number):,}"
    return f"{number:,.3f}".rstrip("0").rstrip(".")


def field_label(field: str, unit: str | None) -> str:
    clean_field = xml_safe(field)
    clean_unit = xml_safe(unit).strip() if unit else ""
    return f"{clean_field} ({clean_unit})" if clean_unit else clean_field
