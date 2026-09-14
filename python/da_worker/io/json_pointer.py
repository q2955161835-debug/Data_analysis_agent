from __future__ import annotations

import re
from typing import Any


def json_pointer(payload: Any, locator: str) -> Any:
    """Resolve an RFC 6901 pointer without accepting Python-only list indexes."""
    if locator == "":
        return payload
    if not locator.startswith("/") or re.search(r"~(?![01])", locator):
        raise ValueError("invalid JSON pointer")
    current = payload
    for part in locator[1:].split("/"):
        token = part.replace("~1", "/").replace("~0", "~")
        if isinstance(current, list):
            if not re.fullmatch(r"0|[1-9][0-9]*", token):
                raise ValueError("invalid JSON array index")
            current = current[int(token)]
        elif isinstance(current, dict):
            current = current[token]
        else:
            raise ValueError("JSON pointer traverses a scalar")
    return current
