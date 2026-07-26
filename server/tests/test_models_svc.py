import pytest

from tests.test_auth import register


def _get_user(email="a@test.com"):
    from app.core.db import SessionLocal
    from app.models.user import User

    with SessionLocal() as db:
        return db.query(User).filter_by(email=email).one().id


def test_crypto_roundtrip_and_empty():
    from app.core import crypto

    assert crypto.decrypt(crypto.encrypt("sk-secret-value")) == "sk-secret-value"
    assert crypto.encrypt("") == ""
    assert crypto.decrypt("") == ""


def test_resolve_falls_back_to_platform_default(client):
    from app.core.db import SessionLocal
    from app.models.user import User
    from app.services import models_svc

    register(client)
    uid = _get_user()
    with SessionLocal() as db:
        user = db.get(User, uid)
        resolved = models_svc.resolve(db, user, "chat")

    assert resolved.provider == "fake"
    assert resolved.model == "fake-mini"
    assert resolved.api_key == ""
    assert resolved.byok is False


def test_resolve_uses_user_config_and_decrypts_key(client):
    from app.core import crypto
    from app.core.db import SessionLocal
    from app.models.modelconf import ModelConfig
    from app.models.user import User
    from app.services import models_svc

    register(client)
    uid = _get_user()
    with SessionLocal() as db:
        db.add(
            ModelConfig(
                user_id=uid,
                role="chat",
                provider="fake",
                model="fake-custom",
                api_key_encrypted=crypto.encrypt("sk-test-123"),
                api_base="https://example.com/v1",
            )
        )
        db.commit()

    with SessionLocal() as db:
        user = db.get(User, uid)
        resolved = models_svc.resolve(db, user, "chat")

    assert resolved.provider == "fake"
    assert resolved.model == "fake-custom"
    assert resolved.api_key == "sk-test-123"
    assert resolved.api_base == "https://example.com/v1"
    assert resolved.byok is True


def test_chat_platform_mode_consumes_quota(client):
    from app.core.db import SessionLocal
    from app.models.user import User
    from app.services import models_svc, quota

    register(client)
    uid = _get_user()
    with SessionLocal() as db:
        user = db.get(User, uid)
        before = quota.used(db, user.id, "llm_tokens")
        result = models_svc.chat(db, user, "chat", [{"role": "user", "content": "你好"}])
        after = quota.used(db, user.id, "llm_tokens")

    assert "[fake-mini] 收到" in result.content
    assert after == before + result.prompt_tokens + result.completion_tokens
    assert after > before


def test_chat_byok_mode_does_not_consume_quota(client):
    from app.core import crypto
    from app.core.db import SessionLocal
    from app.models.modelconf import ModelConfig
    from app.models.user import User
    from app.services import models_svc, quota

    register(client)
    uid = _get_user()
    with SessionLocal() as db:
        db.add(
            ModelConfig(
                user_id=uid,
                role="chat",
                provider="fake",
                model="fake-custom",
                api_key_encrypted=crypto.encrypt("sk-test-123"),
            )
        )
        db.commit()

    with SessionLocal() as db:
        user = db.get(User, uid)
        before = quota.used(db, user.id, "llm_tokens")
        models_svc.chat(db, user, "chat", [{"role": "user", "content": "你好"}])
        after = quota.used(db, user.id, "llm_tokens")

    assert after == before


def test_chat_over_quota_raises(client):
    from app.core.db import SessionLocal
    from app.models.user import User
    from app.services import models_svc, quota
    from app.services.quota import QuotaExceeded

    register(client)
    uid = _get_user()
    with SessionLocal() as db:
        user = db.get(User, uid)
        quota.consume(db, user, kind="llm_tokens", amount=1_999_999)

    with SessionLocal() as db:
        user = db.get(User, uid)
        with pytest.raises(QuotaExceeded):
            # 构造较长的消息以确保 prompt_tokens + completion_tokens 超出剩余配额
            models_svc.chat(db, user, "chat", [{"role": "user", "content": "x" * 40}])
