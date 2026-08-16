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


_FONT_CANDIDATES = (
    "Microsoft YaHei",
    "Noto Sans CJK SC",
    "Source Han Sans SC",
    "Arial Unicode MS",
    "DejaVu Sans",
)


def _font_name() -> str:
    available = {font.name for font in font_manager.fontManager.ttflist}
    return next((name for name in _FONT_CANDIDATES if name in available), "DejaVu Sans")


def render_chart(
    frame: pd.DataFrame,
    *,
    fields: list[str],
    title: str,
    unit: str | None,
    png_path: Path,
    svg_path: Path | None = None,
    seed: int = 20260816,
) -> str:
    missing = [field for field in fields if field not in frame.columns]
    if missing:
        raise ValueError(f"DELIVERY_CHART_FIELD_MISSING: {', '.join(missing)}")
    if len(fields) < 2:
        raise ValueError("DELIVERY_CHART_FIELDS_INSUFFICIENT: category and value fields are required")

    category = fields[0]
    value_fields = fields[1:]
    chart_data = frame[fields].copy()
    chart_data[category] = chart_data[category].map(xml_safe)
    for field in value_fields:
        chart_data[field] = pd.to_numeric(chart_data[field], errors="coerce")
    chart_data = chart_data.dropna(subset=value_fields, how="all")
    if chart_data.empty:
        raise ValueError("DELIVERY_CHART_EMPTY: no numeric chart rows remain")

    random.seed(seed)
    np.random.seed(seed)
    matplotlib.rcParams["svg.hashsalt"] = f"data-analysis-agent-{seed}"
    matplotlib.rcParams["font.family"] = _font_name()
    matplotlib.rcParams["axes.unicode_minus"] = False
    clean_title = xml_safe(title)
    clean_unit = xml_safe(unit).strip() if unit else ""

    figure, axis = plt.subplots(figsize=(8, 4.5), dpi=150, constrained_layout=True)
    x_values = np.arange(len(chart_data))
    palette = ["#2E74B5", "#7A5A00", "#1F6B5C", "#9B1C1C"]
    for index, field in enumerate(value_fields):
        axis.plot(
            x_values,
            chart_data[field].to_numpy(dtype=float),
            marker="o",
            linewidth=2,
            markersize=5,
            color=palette[index % len(palette)],
            label=xml_safe(field),
        )
    axis.set_title(clean_title, fontsize=14, fontweight="bold", color="#0B2545", pad=12)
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
