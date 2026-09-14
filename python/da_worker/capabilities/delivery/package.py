from __future__ import annotations

from dataclasses import dataclass, field
import json
from pathlib import Path
import re

import pandas as pd

from ...contracts import WorkerIssue, WorkerRequest, WorkerResponse
from ...errors import WorkerFailure
from ...io.artifacts import ArtifactIOError, read_tabular_artifact
from ...io.json_pointer import json_pointer
from ...io.tabular import TabularInputError, read_source_bytes
from ...provenance import append_provenance, build_provenance
from ...security.hashing import sha256_bytes, sha256_file
from ...security.paths import resolve_in_task
from ...security.text import xml_safe
from ..artifact_bundle import artifact_record, publish_directory
from .charts import render_chart
from .contracts import DeliveryMaterial, DeliverySection, DeliverySpec
from .docx_report import build_delivery_docx
from .pdf_report import build_pdf_report
from .paragraphs import render_paragraphs
from .xlsx_report import build_xlsx_report


GENERATOR_VERSION = "0.1.0"
_RUN_ID = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$")
_MEDIA_TYPES = {
    ".docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    ".xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    ".pdf": "application/pdf",
    ".png": "image/png",
    ".json": "application/vnd.da.candidate-manifest+json",
}


@dataclass(slots=True)
class _LoadedSource:
    frame: pd.DataFrame | None
    payload: dict[str, object] | None
    units: dict[str, str]
    rows: int
    sha256: str
    row_pointer: str | None = None
    selected_rows: dict[str, list[dict[str, object]]] = field(default_factory=dict)


def _load_source(task_root: Path, relative_path: str, expected_sha256: str | None, media_type: str | None) -> _LoadedSource:
    path = resolve_in_task(task_root, relative_path, must_exist=True)
    if not path.is_file():
        raise WorkerFailure("DELIVERY_SOURCE_FILE_REQUIRED", "Delivery sources must be files")
    if path.suffix.lower() in {".csv", ".xlsx"}:
        try:
            artifact = read_tabular_artifact(task_root, relative_path, expected_sha256=expected_sha256)
        except ArtifactIOError as exc:
            code = "DELIVERY_INPUT_HASH_MISMATCH" if exc.code == "TABULAR_INPUT_HASH_MISMATCH" else exc.code
            raise WorkerFailure(code, "A tabular delivery source could not be read") from exc
        return _LoadedSource(frame=artifact.frame, payload=None, units={}, rows=len(artifact.frame), sha256=artifact.sha256)
    if path.suffix.lower() != ".json":
        raise WorkerFailure("DELIVERY_SOURCE_FORMAT_UNSUPPORTED", "Delivery sources must be JSON, CSV, or XLSX")
    try:
        contents = read_source_bytes(path, expected_sha256=expected_sha256)
        payload = json.loads(contents.decode("utf-8-sig"))
    except TabularInputError as exc:
        code = "DELIVERY_INPUT_HASH_MISMATCH" if exc.code == "TABULAR_INPUT_HASH_MISMATCH" else "DELIVERY_SOURCE_SIZE_EXCEEDED"
        raise WorkerFailure(code, "A JSON delivery source could not be read") from exc
    except (OSError, UnicodeDecodeError, json.JSONDecodeError) as exc:
        raise WorkerFailure("DELIVERY_SOURCE_JSON_INVALID", "A JSON delivery source is invalid") from exc
    if not isinstance(payload, dict):
        raise WorkerFailure("DELIVERY_SOURCE_JSON_INVALID", "JSON delivery sources must use an object root")
    raw_units = payload.get("units", {})
    if raw_units is None:
        raw_units = {}
    if not isinstance(raw_units, dict) or any(not isinstance(key, str) or not isinstance(value, str) for key, value in raw_units.items()):
        raise WorkerFailure("DELIVERY_SOURCE_UNITS_INVALID", "JSON units must be a string-to-string object")
    units = {xml_safe(key): xml_safe(value) for key, value in raw_units.items()}
    frame = None
    raw_rows = payload.get("rows")
    # quality.profile uses rows as an aggregate count, not a tabular row list.
    # Retain the payload for narrative source references without inventing a table.
    if media_type == "application/vnd.da.quality-report+json" and type(raw_rows) is int and raw_rows >= 0:
        raw_rows = None
    row_pointer = "/rows" if raw_rows is not None else None
    if raw_rows is None and media_type == "application/vnd.da.statistics+json" and "fields" in payload:
        raw_rows = payload["fields"]
        row_pointer = "/fields"
    if raw_rows is not None:
        if not isinstance(raw_rows, list) or any(not isinstance(row, dict) for row in raw_rows):
            raise WorkerFailure("DELIVERY_SOURCE_ROWS_INVALID", "JSON rows must be a list of objects")
        frame = pd.DataFrame(raw_rows)
    append_provenance(
        task_root,
        build_provenance(path, task_root=task_root, source_uri=None, transformations=[], contents=contents),
    )
    return _LoadedSource(frame=frame, payload=payload, units=units, rows=0 if frame is None else len(frame),
                         sha256=sha256_bytes(contents), row_pointer=row_pointer)


def _material(section: DeliverySection, sources: dict[str, _LoadedSource], *, language: str, section_index: int) -> DeliveryMaterial:
    selected = [sources[path] for path in section.source_artifacts]
    units: dict[str, str] = {}
    for source in selected:
        units.update(source.units)
    frames = []
    for source in selected:
        if section.rows_pointer is None:
            if source.frame is not None:
                frames.append(source.frame)
            continue
        try:
            if source.payload is None:
                raise ValueError("row selection requires JSON")
            rows = json_pointer(source.payload, section.rows_pointer)
            if not isinstance(rows, list) or any(not isinstance(row, dict) for row in rows):
                raise ValueError("row selection must resolve to records")
        except (KeyError, IndexError, TypeError, ValueError) as exc:
            raise WorkerFailure("DELIVERY_ROWS_POINTER_INVALID", "rowsPointer must select a JSON list of records",
                                details={"section": section.title, "rowsPointer": section.rows_pointer}) from exc
        source.selected_rows[section.rows_pointer] = rows
        frames.append(pd.DataFrame(rows))
    frame = pd.concat(frames, ignore_index=True) if frames else pd.DataFrame()
    narrative: list[tuple[str, object]] = []
    paragraphs, paragraph_claims = render_paragraphs(
        section, {path: source.payload for path, source in sources.items()},
        {path: source.sha256 for path, source in sources.items()},
        language=language, section_index=section_index,
    )

    if section.kind == "narrative":
        fields = section.fields
        if not fields and not paragraphs:
            fields = sorted({
                str(key)
                for source in selected
                for key, value in (source.payload or {}).items()
                if key not in {"rows", "units"} and isinstance(value, (str, int, float, bool))
            })
        for field in fields:
            match = next(
                (
                    source.payload[field]
                    for source in selected
                    if source.payload is not None and field in source.payload
                ),
                None,
            )
            if match is None:
                raise WorkerFailure(
                    "DELIVERY_FIELD_MISSING",
                    "A narrative field is missing from its declared sources",
                    details={"section": section.title, "field": field},
                )
            narrative.append((field, match))
        if not narrative and not paragraphs:
            raise WorkerFailure("DELIVERY_NARRATIVE_EMPTY", "A narrative section requires scalar source fields; use a table for row-based statistics")
    else:
        if frame.empty:
            raise WorkerFailure(
                "DELIVERY_TABLE_SOURCE_EMPTY",
                "A table, chart, or appendix section requires row data",
                details={"section": section.title},
            )
        fields = section.fields or [str(column) for column in frame.columns]
        missing = [field for field in fields if field not in frame.columns]
        if missing:
            raise WorkerFailure(
                "DELIVERY_FIELD_MISSING",
                "One or more delivery fields are missing",
                details={"section": section.title, "fields": missing},
            )
        frame = frame[fields].copy()
    return DeliveryMaterial(
        kind=section.kind,
        title=xml_safe(section.title),
        frame=frame,
        narrative=narrative,
        units=units,
        source_artifacts=list(section.source_artifacts),
        paragraphs=paragraphs,
        paragraph_claims=paragraph_claims,
        chart_type=section.chart_type,
        category_order=section.category_order,
    )


def _manifest_entry(output_dir: str, path: Path, sources: list[str]) -> dict[str, object]:
    return {
        "path": f"{output_dir}/{path.name}",
        "mediaType": _MEDIA_TYPES[path.suffix.lower()],
        "sha256": sha256_file(path),
        "bytes": path.stat().st_size,
        "sourceArtifacts": sorted(set(sources)),
        "generatorVersion": GENERATOR_VERSION,
    }


def _claim_map(
    loaded: dict[str, _LoadedSource],
    *,
    task_root: Path,
    rendered_locations: list[str],
) -> list[dict[str, object]]:
    claims: list[dict[str, object]] = []
    for source_path, source in sorted(loaded.items()):
        source_hash = source.sha256
        if source.payload is not None:
            for field, value in sorted(source.payload.items()):
                if field in {"rows", "units"} or not isinstance(value, (str, int, float, bool)):
                    continue
                token = str(field).replace("~", "~0").replace("/", "~1")
                claims.append({
                    "claimId": f"{source_path}:{field}", "sourceArtifact": source_path,
                    "sourceSha256": source_hash, "locator": f"/{token}", "value": value,
                    "renderedLocations": rendered_locations,
                })
        record_sets = dict(source.selected_rows)
        if source.row_pointer is not None and source.payload is not None:
            record_sets.setdefault(source.row_pointer, json_pointer(source.payload, source.row_pointer))
        for pointer, source_rows in sorted(record_sets.items()):
            for index, row in enumerate(source_rows):
                for field, value in sorted(row.items()):
                    if value is not None and not isinstance(value, (str, int, float, bool)):
                        continue
                    token = str(field).replace("~", "~0").replace("/", "~1")
                    locator = f"{pointer}/{index}/{token}"
                    claims.append({
                        "claimId": f"{source_path}:{locator}", "sourceArtifact": source_path,
                        "sourceSha256": source_hash, "locator": locator, "value": value,
                        "renderedLocations": rendered_locations,
                    })
        if source.frame is not None and source.payload is None:
            claims.append({
                "claimId": f"{source_path}:sample-size", "sourceArtifact": source_path,
                "sourceSha256": source_hash, "locator": "csv:count", "value": len(source.frame),
                "renderedLocations": rendered_locations,
            })
            for field in source.frame.columns:
                numeric = pd.to_numeric(source.frame[field], errors="coerce")
                if numeric.notna().any() and numeric.notna().all():
                    claims.append({
                        "claimId": f"{source_path}:sum:{field}", "sourceArtifact": source_path,
                        "sourceSha256": source_hash, "locator": f"csv:sum:{field}", "value": float(numeric.sum()),
                        "renderedLocations": rendered_locations,
                    })
    return claims


def build_delivery(request: WorkerRequest, spec: DeliverySpec) -> WorkerResponse:
    if not _RUN_ID.fullmatch(request.run_id):
        raise WorkerFailure("DELIVERY_RUN_ID_INVALID", "Delivery runId must use a safe stable identifier")
    output_dir = request.output_dir.replace("\\", "/")
    expected_output = f"output/candidate/{request.run_id}"
    if output_dir != expected_output:
        raise WorkerFailure(
            "DELIVERY_OUTPUT_DIR_INVALID",
            "Delivery package output must be the candidate directory for the same runId",
            details={"expected": expected_output},
        )
    task_root = Path(request.task_root).resolve(strict=True)
    inputs = {item.path.replace("\\", "/"): item for item in request.inputs}
    if len(inputs) != len(request.inputs):
        raise WorkerFailure("DELIVERY_INPUT_DUPLICATE", "Delivery inputs must not contain duplicate paths")
    referenced = sorted({path for section in spec.sections for path in section.source_artifacts})
    undeclared = [path for path in referenced if path not in inputs]
    if undeclared:
        raise WorkerFailure(
            "DELIVERY_SOURCE_UNDECLARED",
            "Every section source must be declared as a worker input",
            details={"paths": undeclared},
        )
    loaded = {
        path: _load_source(task_root, path, inputs[path].sha256, inputs[path].media_type)
        for path in referenced
    }
    materials = [_material(section, loaded, language=spec.language, section_index=index) for index, section in enumerate(spec.sections)]
    all_sources = sorted({source for material in materials for source in material.source_artifacts})
    expected_names: list[str] = ["manifest.json"]
    if "docx" in spec.formats:
        expected_names.append("report.docx")
    if "xlsx" in spec.formats:
        expected_names.append("workbook.xlsx")
    if "pdf" in spec.formats:
        expected_names.append("report.pdf")
    chart_material_indexes = [index for index, material in enumerate(materials) if material.kind == "chart"]
    if "png" in spec.formats:
        expected_names.extend(f"chart-{index:03d}.png" for index in range(1, len(chart_material_indexes) + 1))

    source_by_name: dict[str, list[str]] = {
        name: all_sources
        for name in expected_names
        if name not in {"manifest.json"} and not name.startswith("chart-")
    }
    for chart_number, material_index in enumerate(chart_material_indexes, start=1):
        if "png" in spec.formats:
            source_by_name[f"chart-{chart_number:03d}.png"] = materials[material_index].source_artifacts

    spec_payload = spec.model_dump(by_alias=True, mode="json")
    spec_payload["formats"] = sorted(spec.formats)
    spec_hash = sha256_bytes(
        json.dumps(spec_payload, ensure_ascii=False, sort_keys=True, separators=(",", ":")).encode("utf-8")
    )

    def write(staging: Path) -> None:
        chart_paths: dict[int, tuple[Path, str]] = {}
        internal_paths: list[Path] = []
        if chart_material_indexes and ({"docx", "pdf", "png"} & spec.formats):
            for chart_number, material_index in enumerate(chart_material_indexes, start=1):
                material = materials[material_index]
                png_name = f"chart-{chart_number:03d}.png" if "png" in spec.formats else f".chart-{chart_number:03d}.internal.png"
                png_path = staging / png_name
                svg_path = staging / f".chart-{chart_number:03d}.internal.svg"
                value_field = str(material.frame.columns[1])
                alt_text = render_chart(
                    material.frame,
                    fields=[str(column) for column in material.frame.columns],
                    title=material.title,
                    unit=material.units.get(value_field),
                    png_path=png_path,
                    svg_path=svg_path,
                    seed=20260816,
                    chart_type=material.chart_type,
                    category_order=material.category_order,
                )
                chart_paths[material_index] = (png_path, alt_text)
                internal_paths.append(svg_path)
                if "png" not in spec.formats:
                    internal_paths.append(png_path)
        if "docx" in spec.formats:
            build_delivery_docx(
                materials,
                staging / "report.docx",
                title=spec.title,
                language=spec.language,
                chart_paths=chart_paths,
                include_reproducibility=spec.include_reproducibility,
            )
        if "xlsx" in spec.formats:
            build_xlsx_report(materials, staging / "workbook.xlsx", title=spec.title, language=spec.language)
        if "pdf" in spec.formats:
            build_pdf_report(
                materials,
                staging / "report.pdf",
                title=spec.title,
                language=spec.language,
                chart_paths=chart_paths,
                include_reproducibility=spec.include_reproducibility,
            )
        for internal in internal_paths:
            internal.unlink(missing_ok=True)

        entries = [
            _manifest_entry(output_dir, staging / name, source_by_name[name])
            for name in sorted(source_by_name)
        ]
        manifest = {
            "schemaVersion": "1.0",
            "runId": request.run_id,
            "title": xml_safe(spec.title),
            "language": spec.language,
            "candidateOnly": True,
            "generatorVersion": GENERATOR_VERSION,
            "planVersion": spec.plan_version,
            "specSha256": spec_hash,
            "artifacts": entries,
            "claimMap": _claim_map(
                loaded,
                task_root=task_root,
                rendered_locations=[name for name in expected_names if name != "manifest.json"],
            ) + [
                {**claim, "renderedLocations": [entry["path"] for entry in entries if Path(str(entry["path"])).suffix in {".docx", ".pdf", ".xlsx"}]}
                for material in materials for claim in material.paragraph_claims
            ],
        }
        manifest_path = staging / "manifest.json"
        manifest_path.write_text(
            json.dumps(manifest, ensure_ascii=False, allow_nan=False, indent=2) + "\n",
            encoding="utf-8",
        )
        readback = json.loads(manifest_path.read_text(encoding="utf-8"))
        if readback != manifest or {path.name for path in staging.iterdir() if path.is_file()} != set(expected_names):
            raise ValueError("DELIVERY_READBACK_MISMATCH: candidate package did not match its manifest")

    provenance = {
        name: [f"delivery:package:{request.operation}", f"delivery:spec:{spec_hash}"]
        for name in expected_names
    }
    try:
        paths = publish_directory(
            request,
            write,
            provenance,
            error_prefix="DELIVERY",
            allowed_output_prefixes=("output/candidate/",),
        )
    except ValueError as exc:
        raise WorkerFailure("DELIVERY_CONTENT_INVALID", str(exc)) from exc

    warnings: list[WorkerIssue] = []
    if not spec.include_reproducibility:
        warnings.append(
            WorkerIssue(
                code="DELIVERY_REPRODUCIBILITY_OMITTED",
                message="The delivery specification explicitly omitted the reproducibility section",
                retryable=False,
            )
        )
    return WorkerResponse(
        schemaVersion="1.0",
        status="ok",
        artifacts=[artifact_record(task_root, paths[name], _MEDIA_TYPES[paths[name].suffix.lower()]) for name in sorted(paths)],
        warnings=warnings,
        metrics={"elapsedMs": 0, "rowsRead": sum(source.rows for source in loaded.values())},
    )


def run_delivery_package(request: WorkerRequest) -> WorkerResponse:
    return build_delivery(request, DeliverySpec.model_validate(request.parameters))
