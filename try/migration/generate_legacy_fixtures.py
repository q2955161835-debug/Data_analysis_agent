"""Generate synthetic Legacy characterization fixtures.

This script is intentionally kept under try/: it captures the current Legacy
implementation before that implementation is removed. It never reads user data.
"""

from __future__ import annotations

import hashlib
import json
import math
import sys
from pathlib import Path

import pandas as pd
from docx import Document


ROOT = Path(__file__).resolve().parents[2]
SERVER = ROOT / "server"
FIXTURE_DIR = ROOT / "tests" / "fixtures" / "legacy"
sys.path.insert(0, str(SERVER))

from app.engine.survey import stats  # noqa: E402
from app.engine.survey.report import build_survey_report  # noqa: E402


def finite(value: object) -> float | None:
    number = float(value)
    return number if math.isfinite(number) else None


def descriptive_records(frame: pd.DataFrame) -> list[dict[str, object]]:
    return [
        {
            "variable": str(name),
            "count": int(row["count"]),
            "mean": finite(row["mean"]),
            "std": finite(row["std"]),
            "min": finite(row["min"]),
            "max": finite(row["max"]),
            "skew": finite(row["skew"]),
            "kurtosis": finite(row["kurtosis"]),
        }
        for name, row in frame.iterrows()
    ]


def main() -> None:
    FIXTURE_DIR.mkdir(parents=True, exist_ok=True)
    frame = pd.DataFrame(
        {
            "respondent_id": [f"R{i:02d}" for i in range(1, 13)],
            "group": ["A"] * 6 + ["B"] * 6,
            "q1": [2, 3, 3, 4, 4, 5, 1, 2, 2, 3, 3, 4],
            "q2": [2, 2, 3, 4, 5, 5, 1, 1, 2, 3, 4, 4],
            "q3": [1, 3, 3, 4, 4, 5, 1, 2, 2, 2, 3, 4],
            "age": [22, 25, 28, 31, 35, 39, 23, 27, 30, 33, 37, 41],
            "outcome": [58, 63, 67, 74, 79, 86, 49, 55, 60, 66, 72, 78],
        }
    )
    xlsx_path = FIXTURE_DIR / "survey-small.xlsx"
    frame.to_excel(xlsx_path, index=False)

    numeric = ["q1", "q2", "q3", "age", "outcome"]
    desc = stats.descriptives(frame, numeric)
    analysis = {
        "profile": stats.profile(frame),
        "alpha": finite(stats.cronbach_alpha(frame[["q1", "q2", "q3"]])),
        "descriptives": descriptive_records(desc),
        "normality": stats.normality(frame["outcome"]),
        "group_tests": [{"label": "group", **stats.group_test(frame, "outcome", "group")}],
        "correlations": stats.correlations(frame, ["age", "outcome"]),
        "regression": stats.ols_regression(frame, "outcome", ["age", "q1"]),
    }
    report_input = dict(analysis)
    report_input.pop("normality")
    report_input["descriptives"] = desc
    report_path = FIXTURE_DIR / ".survey-legacy-report.docx"
    build_survey_report(report_input, report_path, title="合成问卷基线")
    report = Document(report_path)
    expected = {
        "schemaVersion": "1.0",
        "analysis": analysis,
        "reportStructure": {
            "paragraphs": [p.text for p in report.paragraphs if p.text],
            "tableCount": len(report.tables),
        },
    }
    (FIXTURE_DIR / "survey-expected.json").write_text(
        json.dumps(expected, ensure_ascii=False, indent=2, allow_nan=False) + "\n",
        encoding="utf-8",
    )
    digest = hashlib.sha256(report_path.read_bytes()).hexdigest()
    (FIXTURE_DIR / "survey-expected.docx.sha256.txt").write_text(digest + "\n", encoding="ascii")
    report_path.unlink()


if __name__ == "__main__":
    main()
