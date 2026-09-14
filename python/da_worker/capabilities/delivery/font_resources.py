from __future__ import annotations

from functools import lru_cache
from pathlib import Path
from typing import Iterable

from matplotlib.ft2font import FT2Font
from ...errors import WorkerFailure


def bundled_font_path() -> Path:
    path = Path(__file__).resolve().parents[2] / "assets/fonts/DA-Sans-SC-Regular.ttf"
    if not path.is_file():
        raise WorkerFailure("DELIVERY_FONT_RESOURCE_MISSING", "The installed Worker font resource is missing")
    return path


@lru_cache(maxsize=1)
def _glyphs() -> frozenset[int]:
    return frozenset(FT2Font(str(bundled_font_path())).get_charmap())


def assert_font_coverage(texts: Iterable[object]) -> None:
    missing = {ord(char) for text in texts for char in str(text)
               if not char.isspace() and ord(char) not in _glyphs()}
    if missing:
        points = ",".join(f"U+{point:04X}" for point in sorted(missing)[:8])
        raise WorkerFailure("DELIVERY_FONT_GLYPH_UNSUPPORTED", "The delivery font does not support some text characters",
                            details={"codepoints": points})
