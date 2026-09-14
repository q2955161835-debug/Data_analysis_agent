"""Regenerate the bundled OFL font from the pinned upstream source files.

This maintenance command is not run during releases; releases package the
reviewed font bytes already in Git. Requires fontTools 4.63.0.
"""
from __future__ import annotations

import argparse
import hashlib
import json
from pathlib import Path

import fontTools
from fontTools.ttLib import TTFont
from fontTools.varLib.instancer import instantiateVariableFont

COMMIT = "523d033d6cb47f4a80c58a35753646f5c3608a78"
SOURCE_URL = f"https://raw.githubusercontent.com/notofonts/noto-cjk/{COMMIT}/Sans/Variable/TTF/Subset/NotoSansSC-VF.ttf"
LICENSE_URL = f"https://raw.githubusercontent.com/notofonts/noto-cjk/{COMMIT}/LICENSE"


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("source", type=Path)
    parser.add_argument("license", type=Path)
    parser.add_argument("output", type=Path)
    args = parser.parse_args()
    if fontTools.__version__ != "4.63.0":
        raise ValueError("FONT_BUILD_TOOL_VERSION_MISMATCH")
    source_bytes = args.source.read_bytes()
    if hashlib.sha256(source_bytes).hexdigest() != "d68bafcb48a2707749396aa12bbbd833cb70401f3a9a689fd2902c7e0d295964":
        raise ValueError("FONT_SOURCE_HASH_MISMATCH")
    if hashlib.sha256(args.license.read_bytes()).hexdigest() != "6a73f9541c2de74158c0e7cf6b0a58ef774f5a780bf191f2d7ec9cc53efe2bf2":
        raise ValueError("FONT_SOURCE_LICENSE_HASH_MISMATCH")
    source = TTFont(args.source, recalcTimestamp=False)
    copyright_text = source["name"].getDebugName(0) or ""
    instance = instantiateVariableFont(source, {"wght": 400}, inplace=False)
    if "fvar" in instance or "glyf" not in instance:
        raise ValueError("FONT_BUILD_STATIC_TRUETYPE_REQUIRED")
    names = {1: "DA Sans SC", 2: "Regular", 3: "DA Sans SC Regular 2.004",
             4: "DA Sans SC Regular", 6: "DA-Sans-SC-Regular",
             16: "DA Sans SC", 17: "Regular", 21: "DA Sans SC", 22: "Regular"}
    for record in instance["name"].names:
        if record.nameID in names:
            record.string = names[record.nameID].encode(record.getEncoding())
    instance.recalcTimestamp = False
    args.output.mkdir(parents=True, exist_ok=True)
    font_path = args.output / "DA-Sans-SC-Regular.ttf"
    instance.save(font_path, reorderTables=True)
    license_text = args.license.read_text(encoding="utf-8")
    (args.output / "OFL.txt").write_text(copyright_text + "\n\n" + license_text, encoding="utf-8", newline="\n")
    provenance = {
        "name": "DA Sans SC Regular", "version": "2.004-regular.1", "license": "OFL-1.1",
        "sourceName": "Noto Sans SC", "sourceVersion": "Sans2.004", "sourceCommit": COMMIT,
        "sourceUrl": SOURCE_URL, "licenseUrl": LICENSE_URL,
        "sourceSha256": hashlib.sha256(source_bytes).hexdigest(),
        "sourceLicenseSha256": hashlib.sha256(args.license.read_bytes()).hexdigest(),
        "file": font_path.name, "sha256": hashlib.sha256(font_path.read_bytes()).hexdigest(),
        "bytes": font_path.stat().st_size, "fontTools": fontTools.__version__, "axes": {"wght": 400},
        "changes": "Static TrueType instance; family renamed DA Sans SC; upstream glyph coverage and timestamps retained.",
    }
    (args.output / "provenance.json").write_text(json.dumps(provenance, indent=2) + "\n", encoding="utf-8", newline="\n")
    print(json.dumps({"bytes": provenance["bytes"], "sha256": provenance["sha256"]}))


if __name__ == "__main__":
    main()
