from __future__ import annotations

import hashlib
from pathlib import Path

import pandas as pd
from PIL import Image

from da_worker.capabilities.delivery.charts import render_chart
from da_worker.capabilities.delivery.formatting import format_p_value, significance_stars


def test_chart_render_is_seeded_openable_and_xml_safe(tmp_path: Path) -> None:
    frame = pd.DataFrame(
        {
            "period": ["第一季", "第二季", "第三季"],
            "revenue": [1200.0, 1450.0, 1710.0],
        }
    )
    outputs = []
    for index in range(2):
        png = tmp_path / f"chart-{index}.png"
        svg = tmp_path / f"chart-{index}.svg"
        alt_text = render_chart(
            frame,
            fields=["period", "revenue"],
            title="收入\x0b趋势",
            unit="CNY",
            png_path=png,
            svg_path=svg,
            seed=20260816,
        )
        with Image.open(png) as image:
            image.verify()
            assert image.size[0] >= 1000
        assert "\x0b" not in svg.read_text(encoding="utf-8")
        assert "\x0b" not in alt_text
        outputs.append(hashlib.sha256(png.read_bytes()).hexdigest())

    assert outputs[0] == outputs[1]


def test_significance_formatting_is_shared_and_explicit() -> None:
    assert significance_stars(0.0005) == "***"
    assert significance_stars(0.02) == "*"
    assert significance_stars(None) == ""
    assert format_p_value(0.0005) == "p < 0.001***"
    assert format_p_value(None) == "p unknown"
