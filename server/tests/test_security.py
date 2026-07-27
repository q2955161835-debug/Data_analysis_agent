import pytest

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


# 第七轮复审 C1：password.encode("utf-8") 在孤立代理码点（U+D800-U+DFFF）上抛
# UnicodeEncodeError。schemas.py 的 max_length 约束已经在 pydantic 校验阶段
# 挡住了绝大多数入口，这里直接单测 core/security.py 本身的收口——不依赖调用方
# 是否经过 pydantic，确保就算未来出现新的调用路径也不会裸抛 UnicodeEncodeError。
def test_hash_password_lone_surrogate_raises_value_error_not_unicode_error():
    # UnicodeEncodeError 本身是 ValueError 的子类，仅断言 pytest.raises(ValueError)
    # 不足以区分"仍是原始 UnicodeEncodeError 裸抛"还是"已经收口成明确的
    # ValueError('密码包含无法处理的字符')"——显式排除前者，确保测试真的红过。
    with pytest.raises(ValueError) as exc_info:
        hash_password("a\ud800b")
    assert not isinstance(exc_info.value, UnicodeEncodeError)


def test_verify_password_lone_surrogate_returns_false_not_raises():
    stored = hash_password("normal-password")
    assert verify_password("a\ud800b", stored) is False


def test_verify_password_lone_surrogate_never_matches_anything():
    # 即使被验证的密码本身就是（假设性地）用孤立代理哈希落库的，也不应该出现
    # "无法编码的密码" 反而验证通过的情况——_encode_password 对 password 参数
    # 返回 None 时直接判失败，根本不会走到 hmac.compare_digest。
    stored = hash_password("s3cret!")
    assert verify_password("\ud800", stored) is False


def test_password_hash_salted():
    assert hash_password("same") != hash_password("same")


def test_verify_malformed_stored_returns_false():
    assert not verify_password("x", "not-a-valid-hash")


def test_jwt_roundtrip():
    token = create_access_token(user_id=42)
    assert decode_access_token(token) == 42


def test_jwt_garbage_returns_none():
    assert decode_access_token("garbage.token.here") is None
