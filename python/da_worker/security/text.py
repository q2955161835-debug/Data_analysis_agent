from __future__ import annotations


def _is_xml_char(codepoint: int) -> bool:
    return (
        codepoint in (0x09, 0x0A, 0x0D)
        or 0x20 <= codepoint <= 0xD7FF
        or 0xE000 <= codepoint <= 0xFFFD
        or 0x10000 <= codepoint <= 0x10FFFF
    )


def xml_safe(value: object) -> str:
    """Return text containing only characters allowed by XML 1.0."""
    return "".join(character for character in str(value) if _is_xml_char(ord(character)))
