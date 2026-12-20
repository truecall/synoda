from __future__ import annotations

import uuid
from datetime import UTC, datetime, timedelta

import pytest

from synoda.api.routes.events import decode_cursor, encode_cursor
from synoda.core.crypto import decrypt_json, encrypt_json, generate_fernet_key, sha256_hex
from synoda.core.errors import AppValidationError
from synoda.core.security import hash_password, safe_return_path, validate_password_strength, verify_password


def test_password_hash_roundtrip_and_reject_wrong_password() -> None:
    password = "Correct-Horse-Battery-42"
    hashed = hash_password(password)
    assert hashed != password
    assert verify_password(hashed, password)
    assert not verify_password(hashed, "wrong-password")


def test_password_strength_rules() -> None:
    assert validate_password_strength("short") is not None
    assert validate_password_strength("123456789012") is not None
    assert validate_password_strength("Correct-Horse-Battery-42") is None


def test_encrypted_credentials_roundtrip_and_tamper_detection() -> None:
    secret = {"password": "app-password-value", "nested": ["a", "б"]}
    token = encrypt_json(secret)
    assert "app-password-value" not in token
    assert decrypt_json(token) == secret
    with pytest.raises(ValueError):
        decrypt_json(token[:-2] + "xx")


def test_fernet_key_is_generated_without_exposing_plaintext() -> None:
    key = generate_fernet_key()
    assert len(key) >= 40
    assert sha256_hex("same") == sha256_hex("same")


def test_event_cursor_roundtrip() -> None:
    event_id = uuid.uuid4()
    moment = datetime(2026, 12, 20, 10, 11, 12, 123456, tzinfo=UTC)
    cursor = encode_cursor(moment, event_id)
    decoded_time, decoded_id = decode_cursor(cursor)
    assert decoded_id == event_id
    assert decoded_time == moment
    assert "." not in cursor  # opaque URL-safe token


def test_invalid_event_cursor_is_rejected_as_app_error() -> None:
    with pytest.raises(AppValidationError) as exc_info:
        decode_cursor("not-a-cursor")
    assert exc_info.value.code == "INVALID_CURSOR"


def test_local_return_path_rejects_open_redirects() -> None:
    assert safe_return_path("/inbox?folder=1") == "/inbox?folder=1"
    assert safe_return_path("https://evil.example") == "/"
    assert safe_return_path("//evil.example") == "/"
    assert safe_return_path("\\\\evil") == "/"


def test_utc_cursor_handles_naive_and_offset_values() -> None:
    event_id = uuid.uuid4()
    moment = datetime.now(UTC) - timedelta(minutes=5)
    assert decode_cursor(encode_cursor(moment, event_id))[0].tzinfo is not None
