from __future__ import annotations

import importlib
import json
from pathlib import Path

import pandas as pd
import pytest
from docx import Document


ROOT = Path(__file__).resolve().parents[3]
FIXTURE_DIR = ROOT / "tests" / "fixtures" / "legacy"


def _target_modules():
    return (
        importlib.import_module("da_worker.capabilities.statistics.survey"),
        importlib.import_module("da_worker.capabilities.delivery.docx_report"),
    )


def test_legacy_map_has_only_explicit_dispositions_and_preserving_tests():
    payload = json.loads((ROOT / "try" / "migration" / "legacy-test-map.json").read_text(encoding="utf-8"))

    assert payload["schemaVersion"] == "1.0"
    assert payload["items"]
    for item in payload["items"]:
        assert set(item) == {"source", "target", "disposition", "preservingTests"}
        assert item["disposition"] in {"migrate", "replace-by-harness", "delete-product-scope"}
        assert item["preservingTests"]


def test_migrated_statistics_match_synthetic_legacy_baseline():
    survey, _ = _target_modules()
    frame = pd.read_excel(FIXTURE_DIR / "survey-small.xlsx")
    expected = json.loads((FIXTURE_DIR / "survey-expected.json").read_text(encoding="utf-8"))["analysis"]

    assert survey.profile(frame) == expected["profile"]
    assert survey.cronbach_alpha(frame[["q1", "q2", "q3"]]) == pytest.approx(expected["alpha"])
    assert survey.normality(frame["outcome"])["p"] == pytest.approx(expected["normality"]["p"])
    assert survey.group_test(frame, "outcome", "group")["p"] == pytest.approx(expected["group_tests"][0]["p"])
    assert survey.correlations(frame, ["age", "outcome"])[0]["r"] == pytest.approx(
        expected["correlations"][0]["r"]
    )
    assert survey.ols_regression(frame, "outcome", ["age", "q1"])["r2"] == pytest.approx(
        expected["regression"]["r2"]
    )


def test_migrated_report_preserves_legacy_structure(tmp_path: Path):
    _, report_module = _target_modules()
    expected = json.loads((FIXTURE_DIR / "survey-expected.json").read_text(encoding="utf-8"))
    result = dict(expected["analysis"])
    result.pop("normality")
    result["descriptives"] = pd.DataFrame(result["descriptives"]).set_index("variable")
    output = tmp_path / "report.docx"

    report_module.build_survey_report(result, output, title="合成问卷基线")

    document = Document(output)
    assert [p.text for p in document.paragraphs if p.text] == expected["reportStructure"]["paragraphs"]
    assert len(document.tables) == expected["reportStructure"]["tableCount"]
