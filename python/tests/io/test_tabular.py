from __future__ import annotations

from pathlib import Path

import pandas as pd
import pytest

from da_worker.io.tabular import TabularInputError, load_dataframe


def test_load_dataframe_reads_utf8_csv(tmp_path: Path) -> None:
    source = tmp_path / "survey.csv"
    source.write_text("姓名,分数\n甲,90\n乙,80\n", encoding="utf-8-sig")

    frame = load_dataframe(source)

    assert frame.to_dict(orient="records") == [{"姓名": "甲", "分数": 90}, {"姓名": "乙", "分数": 80}]


def test_load_dataframe_reads_named_xlsx_sheet(tmp_path: Path) -> None:
    source = tmp_path / "survey.xlsx"
    with pd.ExcelWriter(source, engine="openpyxl") as writer:
        pd.DataFrame({"wrong": [1]}).to_excel(writer, sheet_name="ignored", index=False)
        pd.DataFrame({"score": [3, 5]}).to_excel(writer, sheet_name="data", index=False)

    frame = load_dataframe(source, sheet="data")

    assert frame.to_dict(orient="list") == {"score": [3, 5]}


def test_load_dataframe_rejects_unsupported_suffix(tmp_path: Path) -> None:
    source = tmp_path / "survey.json"
    source.write_text("[]", encoding="utf-8")

    with pytest.raises(TabularInputError, match="TABULAR_FORMAT_UNSUPPORTED"):
        load_dataframe(source)


def test_load_dataframe_rejects_oversized_source_before_parsing(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    import da_worker.io.tabular as tabular

    source = tmp_path / "survey.csv"
    source.write_bytes(b"a\n12345\n")
    monkeypatch.setattr(tabular, "MAX_SOURCE_BYTES", 4)

    with pytest.raises(TabularInputError, match="TABULAR_SIZE_EXCEEDED"):
        load_dataframe(source)
