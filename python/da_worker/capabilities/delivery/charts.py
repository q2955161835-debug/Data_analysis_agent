from __future__ import annotations

from pathlib import Path
import random

import matplotlib

matplotlib.use("Agg")

from matplotlib import font_manager
import matplotlib.pyplot as plt
import numpy as np
import pandas as pd

from ...security.text import xml_safe
from .contracts import ChartType
from .font_resources import assert_font_coverage, bundled_font_path


def _font_name() -> str:
    path = bundled_font_path()
    font_manager.fontManager.addfont(str(path))
    return font_manager.FontProperties(fname=str(path)).get_name()


def _category_key(value: object) -> tuple[str, object]:
    if isinstance(value, np.generic):
        value = value.item()
    if isinstance(value, bool):
        return ("bool", value)
    if isinstance(value, str):
        return ("str", value)
    if isinstance(value, (int, float)) and np.isfinite(value):
        return ("number", value)
    raise ValueError("DELIVERY_CHART_CATEGORY_ORDER_INVALID")


def prepare_chart_data(frame: pd.DataFrame, fields: list[str], category_order: list | None = None) -> pd.DataFrame:
    missing = [field for field in fields if field not in frame.columns]
    if missing:
        raise ValueError(f"DELIVERY_CHART_FIELD_MISSING: {', '.join(missing)}")
    if len(fields) < 2:
        raise ValueError("DELIVERY_CHART_FIELDS_INSUFFICIENT: category and value fields are required")
    data = frame[fields].copy()
    if category_order is not None:
        keys = [_category_key(value) for value in category_order]
        row_keys = [_category_key(value) for value in data[fields[0]]]
        if len(set(keys)) != len(keys) or set(keys) != set(row_keys):
            raise ValueError("DELIVERY_CHART_CATEGORY_ORDER_INVALID")
        ranks = {key: index for index, key in enumerate(keys)}
        data = data.iloc[sorted(range(len(data)), key=lambda index: ranks[row_keys[index]])].copy()
    for field in fields[1:]:
        data[field] = pd.to_numeric(data[field], errors="coerce").replace([np.inf, -np.inf], np.nan)
    data = data.dropna(subset=fields[1:], how="all")
    if data.empty:
        raise ValueError("DELIVERY_CHART_EMPTY: no numeric chart rows remain")
    return data


def chart_y_limits(data: pd.DataFrame, chart_type: ChartType) -> tuple[float, float]:
    if chart_type not in {"bar", "line"}:
        raise ValueError("DELIVERY_CHART_TYPE_INVALID")
    values = data.iloc[:, 1:].to_numpy(dtype=float)
    lower, upper = float(np.nanmin(values)), float(np.nanmax(values))
    if chart_type == "bar":
        lower, upper = min(0.0, lower), max(0.0, upper)
    span = upper - lower
    padding = span * 0.12 if span > 0 else max(abs(lower) * 0.1, 1.0)
    if chart_type == "bar":
        return (lower - padding if lower < 0 else 0.0, upper + padding if upper > 0 or lower == 0 else 0.0)
    return (max(0.0, lower - padding) if lower >= 0 else lower - padding, upper + padding)


def render_chart(
    frame: pd.DataFrame,
    *,
    fields: list[str],
    title: str,
    unit: str | None,
    png_path: Path,
    svg_path: Path | None = None,
    seed: int = 20260816,
    chart_type: ChartType = "bar",
    category_order: list | None = None,
) -> str:
    chart_data = prepare_chart_data(frame, fields, category_order)
    y_limits = chart_y_limits(chart_data, chart_type)
    category = fields[0]
    value_fields = fields[1:]
    chart_data[category] = chart_data[category].map(xml_safe)

    random.seed(seed)
    np.random.seed(seed)
    matplotlib.rcParams["svg.hashsalt"] = f"data-analysis-agent-{seed}"
    matplotlib.rcParams["font.family"] = _font_name()
    matplotlib.rcParams["axes.unicode_minus"] = False
    clean_title = xml_safe(title)
    clean_unit = xml_safe(unit).strip() if unit else ""
    assert_font_coverage([clean_title, clean_unit, *map(xml_safe, fields), *chart_data[category]])

    figure, axis = plt.subplots(figsize=(8, 4.5), dpi=150, constrained_layout=True)
    x_values = np.arange(len(chart_data))
    palette = ["#2E74B5", "#7A5A00", "#1F6B5C", "#9B1C1C"]
    for index, field in enumerate(value_fields):
        values = chart_data[field].to_numpy(dtype=float)
        style = {"color": palette[index % len(palette)], "label": xml_safe(field)}
        if chart_type == "bar":
            width = 0.8 / len(value_fields)
            axis.bar(x_values - 0.4 + width / 2 + index * width, values, width=width, **style)
        else:
            axis.plot(x_values, values, marker="o", linewidth=2, markersize=5, **style)
    axis.set_ylim(*y_limits)
    axis.set_title(clean_title, fontsize=14, fontweight="normal", color="#0B2545", pad=12)
    axis.set_xticks(x_values, chart_data[category].tolist())
    axis.set_xlabel(xml_safe(category))
    if clean_unit:
        axis.set_ylabel(clean_unit)
    axis.grid(axis="y", color="#D9DEE5", linewidth=0.7, alpha=0.8)
    axis.spines[["top", "right"]].set_visible(False)
    if len(value_fields) > 1:
        axis.legend(frameon=False)
    figure.savefig(
        png_path,
        format="png",
        dpi=150,
        metadata={"Software": "Data Analysis Agent"},
        facecolor="white",
    )
    if svg_path is not None:
        figure.savefig(
            svg_path,
            format="svg",
            metadata={"Date": None, "Creator": "Data Analysis Agent"},
            facecolor="white",
        )
    plt.close(figure)
    series = ", ".join(xml_safe(field) for field in value_fields)
    unit_suffix = f" ({clean_unit})" if clean_unit else ""
    return f"{clean_title}: {series} by {xml_safe(category)}{unit_suffix}"
