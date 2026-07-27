import pytest

from app.core import crypto


def test_encrypt_decrypt_roundtrip():
    assert crypto.decrypt(crypto.encrypt("sk-secret-value")) == "sk-secret-value"


def test_encrypt_empty_string_returns_empty():
    assert crypto.encrypt("") == ""
    assert crypto.decrypt("") == ""


# 第七轮复审 C1 对称收口：encrypt() 当前唯一调用方（ModelConfigIn.api_key）已经
# 有 max_length=300 约束，在 pydantic 校验阶段就会挡住孤立代理码点，这里直接
# 单测 encrypt() 本身，确保它不依赖调用方约束、自己也不会裸抛 UnicodeEncodeError。
def test_encrypt_lone_surrogate_raises_value_error_not_unicode_error():
    # 同上：UnicodeEncodeError 是 ValueError 的子类，必须显式排除才能区分
    # "已收口成明确 ValueError" 与 "仍是原始 UnicodeEncodeError 裸抛"。
    with pytest.raises(ValueError) as exc_info:
        crypto.encrypt("a\ud800b")
    assert not isinstance(exc_info.value, UnicodeEncodeError)
