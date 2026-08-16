from __future__ import annotations

from pathlib import Path

import pytest

from da_worker.capabilities.acquisition.contracts import AcquisitionError
from da_worker.capabilities.acquisition.html_extract import (
    deduplicate_records,
    detect_block_page,
    extract_next_url,
    extract_records,
)


FIXTURES = Path(__file__).resolve().parents[4] / "tests" / "fixtures" / "web"


def test_extracts_declared_fields_and_relative_next_url() -> None:
    html = (FIXTURES / "paginated-page-1.html").read_text(encoding="utf-8")
    records = extract_records(html, {"__row__": ".record", "id": ".id", "name": ".name"})

    assert records == [
        {"id": "001", "name": "甲公司"},
        {"id": "001", "name": "甲公司"},
    ]
    assert extract_next_url(html, "https://public.example/page-1", "a.next") == "https://public.example/page-2"


def test_deduplicates_records_stably() -> None:
    records = [
        {"id": "001", "name": "甲"},
        {"id": "001", "name": "甲"},
        {"id": "002", "name": "乙"},
    ]

    assert deduplicate_records(records, keys=["id"]) == [records[0], records[2]]


@pytest.mark.parametrize(
    ("html", "code"),
    [
        ("<html><title>人机验证</title><body>captcha</body></html>", "ACQUISITION_CAPTCHA_BLOCKED"),
        ("<html><title>登录</title><form><input type='password'></form></html>", "ACQUISITION_LOGIN_REQUIRED"),
    ],
)
def test_detects_captcha_and_login_pages(html: str, code: str) -> None:
    with pytest.raises(AcquisitionError, match=code):
        detect_block_page(html)


def test_rejects_missing_row_selector_and_empty_field_selector() -> None:
    with pytest.raises(AcquisitionError, match="ACQUISITION_SELECTOR_INVALID"):
        extract_records("<html></html>", {"name": ".name"})
    with pytest.raises(AcquisitionError, match="ACQUISITION_SELECTOR_INVALID"):
        extract_records("<html></html>", {"__row__": ".record", "name": ""})
