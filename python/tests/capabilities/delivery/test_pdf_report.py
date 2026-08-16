from __future__ import annotations

from pathlib import Path

import pandas as pd
from pypdf import PdfReader

from da_worker.capabilities.delivery.charts import render_chart
from da_worker.capabilities.delivery.contracts import DeliveryMaterial
from da_worker.capabilities.delivery.pdf_report import build_pdf_report


def test_pdf_report_is_openable_and_contains_title_sources_units_and_page_number(tmp_path: Path) -> None:
    frame = pd.DataFrame({"period": ["Q1", "Q2"], "revenue": [1200.0, 1450.0]})
    material = DeliveryMaterial(
        kind="table",
        title="Revenue table",
        frame=frame,
        narrative=[],
        units={"revenue": "USD"},
        source_artifacts=["input/metrics.csv"],
    )
    chart = tmp_path / "chart.png"
    render_chart(
        frame,
        fields=["period", "revenue"],
        title="Revenue trend",
        unit="USD",
        png_path=chart,
        seed=20260816,
    )
    output = tmp_path / "candidate.pdf"

    build_pdf_report(
        [material],
        output,
        title="Operating Analysis Candidate",
        language="en",
        chart_paths={},
    )

    reader = PdfReader(output)
    assert len(reader.pages) >= 1
    assert reader.metadata is not None
    assert reader.metadata.title == "Operating Analysis Candidate"
    text = "\n".join(page.extract_text() or "" for page in reader.pages)
    assert "Operating Analysis Candidate" in text
    assert "Revenue table" in text
    assert "revenue (USD)" in text
    assert "Source: input/metrics.csv" in text
    assert "Page 1" in text
