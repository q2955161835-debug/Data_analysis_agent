import base64
import hashlib
import hmac
import os
from datetime import datetime, timedelta, timezone

import jwt

from app.core.config import settings

_SCRYPT_PARAMS = {"n": 2**14, "r": 8, "p": 1}


def _encode_password(password: str) -> bytes | None:
    """password.encode("utf-8") 在孤立代理码点（U+D800-U+DFFF）上会抛
    UnicodeEncodeError（surrogates not allowed）。schemas.py 的 LoginIn.password
    /RegisterIn.password 已经用 max_length 约束堵住了绝大多数入口（pydantic-core
    只对带约束的 str 做 unicode 合法性校验），但这里仍在收口——不依赖调用方是否
    经过 pydantic 校验（第七轮复审 C1：这是本项目唯一无约束凭据字段的既有缺陷，
    在路由函数体内、早于任何响应渲染就抛出，main.py 的输出侧兜底够不着）。
    返回 None 表示无法编码，交给调用方决定如何处理——不能静默用 xml_safe 之类
    清洗掉问题字符，那会悄悄改变密码本身的语义，导致注册与登录用的"同一个密码"
    实际变成两个不同的凭据。"""
    try:
        return password.encode("utf-8")
    except UnicodeEncodeError:
        return None


def hash_password(password: str) -> str:
    encoded = _encode_password(password)
    if encoded is None:
        raise ValueError("密码包含无法处理的字符")
    salt = os.urandom(16)
    digest = hashlib.scrypt(encoded, salt=salt, **_SCRYPT_PARAMS)
    return base64.b64encode(salt).decode() + "$" + base64.b64encode(digest).decode()


def verify_password(password: str, stored: str) -> bool:
    encoded = _encode_password(password)
    if encoded is None:
        # 无法编码的密码确定性地判为认证失败，而不是让 UnicodeEncodeError 一路
        # 冒泡到裸 500——效果等同于"这个密码肯定不对"，语义上完全站得住脚：
        # 一个连编码都做不到的密码，不可能等于任何一个成功哈希落库过的密码。
        return False
    try:
        salt_b64, digest_b64 = stored.split("$", 1)
        salt = base64.b64decode(salt_b64)
        expected = base64.b64decode(digest_b64)
    except Exception:
        return False
    digest = hashlib.scrypt(encoded, salt=salt, **_SCRYPT_PARAMS)
    return hmac.compare_digest(digest, expected)


def create_access_token(user_id: int) -> str:
    payload = {
        "sub": str(user_id),
        "exp": datetime.now(timezone.utc) + timedelta(minutes=settings.jwt_expires_min),
    }
    return jwt.encode(payload, settings.jwt_secret, algorithm="HS256")


def decode_access_token(token: str) -> int | None:
    try:
        payload = jwt.decode(token, settings.jwt_secret, algorithms=["HS256"])
        return int(payload["sub"])
    except Exception:
        return None
