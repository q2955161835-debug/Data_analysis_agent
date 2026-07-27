import base64
import hashlib

from cryptography.fernet import Fernet

from app.core.config import settings


def _fernet() -> Fernet:
    key = base64.urlsafe_b64encode(hashlib.sha256(settings.jwt_secret.encode()).digest())
    return Fernet(key)


def encrypt(text: str) -> str:
    # 与 core/security.py 的 _encode_password 对称收口：text.encode() 在孤立代理
    # 码点（U+D800-U+DFFF）上会抛 UnicodeEncodeError。当前唯一调用方
    # routers/model_config.py 传入的 ModelConfigIn.api_key 已经带
    # max_length=300 约束，pydantic-core 会在校验阶段就拒绝这类输入（第七轮
    # 复审已实测确认），所以这里理论上不可达；但 encrypt() 是通用工具函数，不能
    # 假设未来/其他调用方都会经过同样约束的 schema，显式收口成 ValueError 比
    # 放任 UnicodeEncodeError 冒泡更明确、更利于排查（对称于 hash_password 的
    # 处理方式：确定性失败，不静默清洗改变原文语义）。
    if not text:
        return ""
    try:
        encoded = text.encode()
    except UnicodeEncodeError as exc:
        raise ValueError("文本包含无法处理的字符") from exc
    return _fernet().encrypt(encoded).decode()


def decrypt(token: str) -> str:
    return _fernet().decrypt(token.encode()).decode() if token else ""
