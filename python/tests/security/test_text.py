from __future__ import annotations

from da_worker.security.text import xml_safe


def test_xml_safe_removes_illegal_controls_noncharacters_and_lone_surrogates() -> None:
    dirty = f"保留\t换行\n，删除\x00\x0b{chr(0xFFFE)}\ud83d"

    assert xml_safe(dirty) == "保留\t换行\n，删除"


def test_xml_safe_preserves_complete_emoji_and_converts_non_strings() -> None:
    assert xml_safe("分析😀") == "分析😀"
    assert xml_safe(42) == "42"
