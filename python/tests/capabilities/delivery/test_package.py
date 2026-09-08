from __future__ import annotations

import hashlib
import json
from pathlib import Path
from zipfile import ZipFile

from docx import Document
from openpyxl import load_workbook
import pandas as pd
from PIL import Image
from pypdf import PdfReader

from da_worker.contracts import WorkerRequest
from da_worker.runner import run


FIXTURE = Path(__file__).resolve().parents[4] / "tests" / "fixtures" / "delivery" / "delivery-spec.json"


def _request(task_root: Path, *, output_dir: str = "output/candidate/run-delivery") -> WorkerRequest:
    return WorkerRequest.model_validate(
        {
            "schemaVersion": "1.0",
            "taskRoot": str(task_root),
            "stageId": "S008-delivery",
            "runId": "run-delivery",
            "capability": "delivery",
            "operation": "delivery.package",
            "inputs": [
                {"path": "input/analysis.json", "mediaType": "application/json"},
                {"path": "input/metrics.csv", "mediaType": "text/csv"},
            ],
            "parameters": json.loads(FIXTURE.read_text(encoding="utf-8")),
            "outputDir": output_dir,
            "limits": {"timeoutSeconds": 30, "maxOutputBytes": 20_000_000},
        }
    )


def _write_inputs(task_root: Path) -> None:
    input_directory = task_root / "input"
    input_directory.mkdir()
    (input_directory / "analysis.json").write_text(
        json.dumps(
            {
                "summary": "收入增长\x0b稳定，但不代表因果关系。",
                "assumption": "订单口径跨期一致。",
                "units": {"revenue": "CNY", "conversion": "%"},
            },
            ensure_ascii=False,
        ),
        encoding="utf-8",
    )
    pd.DataFrame(
        {
            "period": ["2026-Q1", "2026-Q2", "2026-Q3"],
            "revenue": [1200.0, 1450.0, 1710.0],
            "conversion": [0.12, 0.15, 0.18],
        }
    ).to_csv(input_directory / "metrics.csv", index=False)


def test_delivery_package_writes_only_candidate_artifacts_and_bound_manifest(tmp_path: Path) -> None:
    _write_inputs(tmp_path)

    response = run(_request(tmp_path))

    assert response.status == "ok", json.dumps(response.model_dump(by_alias=True), ensure_ascii=False)
    assert response.error is None
    output = tmp_path / "output" / "candidate" / "run-delivery"
    assert not (tmp_path / "output" / "final").exists()
    assert {path.name for path in output.iterdir()} == {
        "manifest.json",
        "report.docx",
        "workbook.xlsx",
        "report.pdf",
        "chart-001.png",
    }
    assert {Path(item.path).name for item in response.artifacts} == {path.name for path in output.iterdir()}

    manifest = json.loads((output / "manifest.json").read_text(encoding="utf-8"))
    assert manifest["schemaVersion"] == "1.0"
    assert manifest["runId"] == "run-delivery"
    assert manifest["generatorVersion"] == "0.1.0"
    assert manifest["planVersion"] == 1
    assert manifest["claimMap"]
    assert all({"claimId", "sourceArtifact", "sourceSha256", "locator", "value", "renderedLocations"} <= set(claim) for claim in manifest["claimMap"])
    assert len(manifest["specSha256"]) == 64
    assert len(manifest["artifacts"]) == 4
    for artifact in manifest["artifacts"]:
        path = tmp_path / artifact["path"]
        assert artifact["sha256"] == hashlib.sha256(path.read_bytes()).hexdigest()
        assert artifact["bytes"] == path.stat().st_size
        assert artifact["sourceArtifacts"]
        assert artifact["mediaType"] != "application/vnd.da.final-artifact"

    document = Document(output / "report.docx")
    document_text = "\n".join(item.text for item in document.paragraphs)
    assert "经营分析候选报告" in document_text
    assert "\x0b" not in document_text
    assert any("来源：input/metrics.csv" in paragraph.text for paragraph in document.paragraphs)
    assert [cell.text for cell in document.tables[0].rows[0].cells] == [
        "period",
        "revenue (CNY)",
        "conversion (%)",
    ]
    with ZipFile(output / "report.docx") as archive:
        document_xml = archive.read("word/document.xml").decode("utf-8")
        footer_xml = archive.read("word/footer1.xml").decode("utf-8")
    assert 'descr="收入趋势: revenue by period (CNY)"' in document_xml
    assert "w:tblBorders" in document_xml and "w:insideV w:val=\"none\"" in document_xml
    assert "PAGE" in footer_xml and "NUMPAGES" in footer_xml

    workbook = load_workbook(output / "workbook.xlsx")
    assert "收入趋势" in workbook.sheetnames
    workbook.close()
    assert len(PdfReader(output / "report.pdf").pages) >= 1
    with Image.open(output / "chart-001.png") as image:
        image.verify()

    repeated = run(_request(tmp_path))
    assert repeated.status == "error"
    assert repeated.error is not None and repeated.error.code == "WORKER_OUTPUT_EXISTS"


def test_delivery_package_rejects_final_output_directory(tmp_path: Path) -> None:
    _write_inputs(tmp_path)

    response = run(_request(tmp_path, output_dir="output/final/v001"))

    assert response.status == "error"
    assert response.error is not None and response.error.code == "DELIVERY_OUTPUT_DIR_INVALID"
    assert not (tmp_path / "output" / "final").exists()


def test_actual_descriptive_output_becomes_a_report_table(tmp_path: Path) -> None:
    _write_inputs(tmp_path)
    payload = _request(tmp_path).model_dump(by_alias=True)
    payload.update(capability="statistics", operation="statistics.descriptive",
                   inputs=[{"path": "input/metrics.csv", "mediaType": "text/csv"}],
                   parameters={"fields": ["revenue"]}, outputDir="work/stages/statistics")
    statistics = run(WorkerRequest.model_validate(payload))
    assert statistics.status == "ok", statistics.error
    artifact = statistics.artifacts[0]
    source = {"path": artifact.path, "sha256": artifact.sha256, "mediaType": artifact.media_type}
    payload.update(capability="delivery", operation="delivery.package", inputs=[source],
                   outputDir="output/candidate/run-delivery", parameters={
                       "title": "真实描述统计", "formats": ["docx"], "planVersion": 1,
                       "sections": [{"kind": "table", "title": "收入摘要",
                                     "sourceArtifacts": [artifact.path], "fields": ["field", "count", "mean"]}],
                   })
    delivery = run(WorkerRequest.model_validate(payload))
    assert delivery.status == "ok", delivery.error
    document = Document(tmp_path / "output/candidate/run-delivery/report.docx")
    assert [cell.text for cell in document.tables[0].rows[0].cells] == ["field", "count", "mean"]
    values = [cell.text for cell in document.tables[0].rows[1].cells]
    assert values[0] == "revenue"
    assert float(values[1]) == 3
    assert abs(float(values[2].replace(",", "")) - (1200 + 1450 + 1710) / 3) < 0.01
    manifest = json.loads((tmp_path / "output/candidate/run-delivery/manifest.json").read_text(encoding="utf-8"))
    assert any(claim["locator"] == "/fields/0/mean" for claim in manifest["claimMap"])
    manifest_artifact = next(item for item in delivery.artifacts if item.path.endswith("/manifest.json"))
    payload.update(capability="validation", operation="validation.verify", outputDir="output/acceptance",
                   parameters={"planVersion": 1}, inputs=[{
                       "path": manifest_artifact.path, "sha256": manifest_artifact.sha256,
                       "mediaType": manifest_artifact.media_type,
                   }])
    validation = run(WorkerRequest.model_validate(payload))
    assert validation.status == "ok", validation.error
    report = json.loads((tmp_path / "output/acceptance/validation.json").read_text(encoding="utf-8"))
    assert report["status"] == "passed"


def test_empty_narrative_is_rejected_before_creating_a_candidate(tmp_path: Path) -> None:
    _write_inputs(tmp_path)
    (tmp_path / "input/empty.json").write_text('{"fields": [], "warnings": []}', encoding="utf-8")
    payload = _request(tmp_path).model_dump(by_alias=True)
    payload.update(inputs=[{"path": "input/empty.json", "mediaType": "application/json"}], parameters={
        "title": "不能只有标题", "formats": ["docx"], "planVersion": 1,
        "sections": [{"kind": "narrative", "title": "结果", "sourceArtifacts": ["input/empty.json"]}],
    })
    response = run(WorkerRequest.model_validate(payload))
    assert response.status == "error"
    assert response.error is not None and response.error.code == "DELIVERY_NARRATIVE_EMPTY"
    assert not (tmp_path / "output/candidate/run-delivery").exists()


def test_delivery_package_rejects_section_sources_not_bound_as_inputs(tmp_path: Path) -> None:
    _write_inputs(tmp_path)
    request = _request(tmp_path)
    parameters = dict(request.parameters)
    sections = [dict(section) for section in parameters["sections"]]
    sections[0]["sourceArtifacts"] = ["input/undeclared.json"]
    parameters["sections"] = sections
    request = request.model_copy(update={"parameters": parameters})

    response = run(request)

    assert response.status == "error"
    assert response.error is not None and response.error.code == "DELIVERY_SOURCE_UNDECLARED"
    assert not (tmp_path / "output").exists()
