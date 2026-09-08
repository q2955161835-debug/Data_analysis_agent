"""Independent read-back for the public Headless descriptive-report fixture."""
from __future__ import annotations

import csv
import json
import math
from pathlib import Path
import statistics
import sys

from docx import Document


def verify(task_root: Path) -> dict:
    with (task_root / "input/data.csv").open(encoding="utf-8-sig", newline="") as stream:
        source = list(csv.DictReader(stream))
    result = json.loads((task_root / "work/stages/S002-statistics-descriptive/runs/live-statistics-001/statistics-result.json").read_text(encoding="utf-8"))
    document = Document(task_root / "output/final/v001/report.docx")
    assert any(paragraph.text == "经营数据描述统计报告" for paragraph in document.paragraphs), "Chinese title missing"
    rows = [list(cell.text for cell in row.cells) for table in document.tables for row in table.rows]
    evidence = {}
    for field in ("revenue", "orders"):
        values = [float(row[field]) for row in source]
        expected = {"count": len(values), "mean": statistics.mean(values), "std": statistics.stdev(values), "min": min(values), "max": max(values)}
        actual = next(row for row in result["fields"] if row["field"] == field)
        displayed = next(row for row in rows if row[0] == field and len(row) == 6)
        for index, (key, value) in enumerate(expected.items(), start=1):
            assert math.isclose(actual[key], value, rel_tol=1e-10, abs_tol=1e-10), f"JSON {field}/{key} mismatch"
            assert abs(float(displayed[index].replace(",", "")) - value) <= 0.00051, f"DOCX {field}/{key} mismatch"
        evidence[field] = expected
    return {"passed": True, "rows": len(source), "recomputed": evidence, "docxReadable": True, "chineseTitle": True}


if __name__ == "__main__":
    report = verify(Path(sys.argv[1]))
    Path(sys.argv[2]).write_text(json.dumps(report, ensure_ascii=False), encoding="utf-8")
