from __future__ import annotations

import json
from urllib.parse import urljoin

from selectolax.parser import HTMLParser

from .contracts import AcquisitionError


def detect_block_page(html: str) -> None:
    parser = HTMLParser(html)
    title_node = parser.css_first("title")
    title = title_node.text(strip=True).lower() if title_node is not None else ""
    body = parser.body.text(strip=True).lower() if parser.body is not None else ""
    combined = f"{title}\n{body[:20_000]}"
    if any(marker in combined for marker in ("captcha", "验证码", "人机验证", "verify you are human")):
        raise AcquisitionError("ACQUISITION_CAPTCHA_BLOCKED", "captcha or human verification was detected")
    if parser.css_first("input[type='password']") is not None or any(
        marker in title for marker in ("登录", "登陆", "sign in", "log in")
    ):
        raise AcquisitionError("ACQUISITION_LOGIN_REQUIRED", "login-gated content was detected")


def extract_records(html: str, selectors: dict[str, str]) -> list[dict[str, str | None]]:
    row_selector = selectors.get("__row__", "").strip()
    fields = {name: value.strip() for name, value in selectors.items() if name != "__row__"}
    if not row_selector or not fields or any(not name.strip() or not selector for name, selector in fields.items()):
        raise AcquisitionError("ACQUISITION_SELECTOR_INVALID", "row and field CSS selectors are required")
    parser = HTMLParser(html)
    try:
        rows = parser.css(row_selector)
        result: list[dict[str, str | None]] = []
        for row in rows:
            record: dict[str, str | None] = {}
            for name, selector in fields.items():
                node = row.css_first(selector)
                record[name] = node.text(strip=True) if node is not None else None
            result.append(record)
        return result
    except ValueError as exc:
        raise AcquisitionError("ACQUISITION_SELECTOR_INVALID", "a CSS selector is invalid") from exc


def extract_next_url(html: str, base_url: str, next_selector: str | None) -> str | None:
    if next_selector is None:
        return None
    try:
        node = HTMLParser(html).css_first(next_selector)
    except ValueError as exc:
        raise AcquisitionError("ACQUISITION_SELECTOR_INVALID", "next-page CSS selector is invalid") from exc
    if node is None:
        return None
    href = node.attributes.get("href")
    if not href:
        return None
    return urljoin(base_url, href)


def deduplicate_records(
    records: list[dict[str, str | None]],
    *,
    keys: list[str] | None = None,
) -> list[dict[str, str | None]]:
    seen = set[str]()
    result: list[dict[str, str | None]] = []
    for record in records:
        if keys:
            identity = json.dumps([record.get(key) for key in keys], ensure_ascii=False, separators=(",", ":"))
        else:
            identity = json.dumps(record, ensure_ascii=False, sort_keys=True, separators=(",", ":"))
        if identity in seen:
            continue
        seen.add(identity)
        result.append(record)
    return result
