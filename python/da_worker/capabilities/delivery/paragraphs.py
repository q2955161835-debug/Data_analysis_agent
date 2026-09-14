from __future__ import annotations

import math

from ...errors import WorkerFailure
from ...io.json_pointer import json_pointer
from ...security.text import xml_safe
from .contracts import DeliverySection
from .formatting import format_value


def render_paragraphs(
    section: DeliverySection,
    payloads: dict[str, dict[str, object] | None],
    hashes: dict[str, str],
    *,
    language: str,
    section_index: int,
) -> tuple[list[str], list[dict[str, object]]]:
    """Render prose and source-bound values once for every document format."""
    paragraphs: list[str] = []
    claims: list[dict[str, object]] = []
    for paragraph_index, paragraph in enumerate(section.paragraphs):
        parts: list[str] = []
        for part_index, part in enumerate(paragraph):
            if isinstance(part, str):
                if any(character.isdecimal() for character in part):
                    raise WorkerFailure("DELIVERY_PARAGRAPH_NUMBER_UNBOUND", "Use a sourceArtifact and JSON locator for numbers in report paragraphs")
                parts.append(xml_safe(part))
                continue
            source = part.source_artifact
            if source not in section.source_artifacts:
                raise WorkerFailure("DELIVERY_PARAGRAPH_SOURCE_UNDECLARED", "A paragraph reference must belong to its section's declared sources")
            try:
                payload = payloads[source]
                if payload is None:
                    raise ValueError("paragraph references require a JSON source")
                value = json_pointer(payload, part.locator)
            except (KeyError, IndexError, TypeError, ValueError) as exc:
                raise WorkerFailure("DELIVERY_PARAGRAPH_REFERENCE_INVALID", "A paragraph reference could not be resolved", details={"sourceArtifact": source, "locator": part.locator}) from exc
            if (not isinstance(value, (str, int, float, bool))
                    or (isinstance(value, float) and not math.isfinite(value))
                    or (isinstance(value, str) and not xml_safe(value).strip())):
                raise WorkerFailure("DELIVERY_PARAGRAPH_VALUE_INVALID", "A paragraph reference must resolve to a finite scalar value")
            field_name = part.locator.rsplit("/", 1)[-1].replace("~1", "/").replace("~0", "~")
            is_p_value = field_name.replace("_", "").lower() in {"p", "pvalue", "probability"}
            rendered = format_value(value, field=field_name, language=language) if is_p_value else xml_safe(value)
            parts.append(rendered)
            claims.append({
                "claimId": f"paragraph:{section_index}:{paragraph_index}:{part_index}",
                "sourceArtifact": source, "sourceSha256": hashes[source],
                "locator": part.locator, "value": value,
            })
        text = "".join(parts)
        if not text.strip():
            raise WorkerFailure("DELIVERY_PARAGRAPH_EMPTY", "Report paragraphs must contain visible text")
        paragraphs.append(text)
    return paragraphs, claims
