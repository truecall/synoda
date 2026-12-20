from __future__ import annotations

import hashlib
import hmac
import json
import time
from typing import Any


def sign_webhook(secret: str, body: bytes, timestamp: int | None = None, delivery: str | None = None) -> dict[str, str]:
    ts = int(time.time()) if timestamp is None else timestamp
    signature = "sha256=" + hmac.new(secret.encode(), str(ts).encode() + b"." + body, hashlib.sha256).hexdigest()
    headers = {
        "Content-Type": "application/json",
        "X-Synoda-Timestamp": str(ts),
        "X-Synoda-Signature": signature,
    }
    if delivery:
        headers["X-Synoda-Delivery"] = delivery
    return headers


def json_bytes(payload: dict[str, Any]) -> bytes:
    return json.dumps(payload, ensure_ascii=False, separators=(",", ":")).encode("utf-8")


def webhook_path(integration: dict[str, Any]) -> str:
    url = integration["webhook_url"]
    marker = "/api/v1/webhooks/"
    return url[url.index(marker) :]
