from tests.test_auth import auth_headers, register


def _get_user(email="a@test.com"):
    from app.core.db import SessionLocal
    from app.models.user import User

    with SessionLocal() as db:
        return db.query(User).filter_by(email=email).one().id


def test_usage_endpoint_zero_initially(client):
    headers = auth_headers(client)
    resp = client.get("/api/me/usage", headers=headers)
    assert resp.status_code == 200
    body = resp.json()
    assert body["plan_code"] == "beta-free"
    assert body["llm_tokens_used"] == 0
    assert body["llm_tokens_budget"] == 2_000_000


def test_consume_records_usage(client):
    from app.core.db import SessionLocal
    from app.models.user import User
    from app.services import quota

    headers = auth_headers(client)
    uid = _get_user()
    with SessionLocal() as db:
        user = db.get(User, uid)
        quota.consume(db, user, kind="llm_tokens", amount=1234)
    assert client.get("/api/me/usage", headers=headers).json()["llm_tokens_used"] == 1234


def test_consume_over_budget_raises(client):
    import pytest
    from app.core.db import SessionLocal
    from app.models.user import User
    from app.services import quota
    from app.services.quota import QuotaExceeded

    register(client)
    uid = _get_user()
    with SessionLocal() as db:
        user = db.get(User, uid)
        quota.consume(db, user, kind="llm_tokens", amount=1_999_999)
        with pytest.raises(QuotaExceeded):
            quota.consume(db, user, kind="llm_tokens", amount=2)
