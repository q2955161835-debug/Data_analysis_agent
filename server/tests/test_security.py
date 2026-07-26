from app.core.security import (
    create_access_token,
    decode_access_token,
    hash_password,
    verify_password,
)


def test_password_hash_roundtrip():
    stored = hash_password("s3cret!")
    assert stored != "s3cret!"
    assert verify_password("s3cret!", stored)
    assert not verify_password("wrong", stored)


def test_password_hash_salted():
    assert hash_password("same") != hash_password("same")


def test_verify_malformed_stored_returns_false():
    assert not verify_password("x", "not-a-valid-hash")


def test_jwt_roundtrip():
    token = create_access_token(user_id=42)
    assert decode_access_token(token) == 42


def test_jwt_garbage_returns_none():
    assert decode_access_token("garbage.token.here") is None
