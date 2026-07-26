from tests.test_auth import auth_headers


def _actions():
    from app.core.db import SessionLocal
    from app.models.audit import AuditLog

    with SessionLocal() as db:
        return [row.action for row in db.query(AuditLog).order_by(AuditLog.id).all()]


def test_audit_trail(client):
    headers = auth_headers(client)
    client.post("/api/auth/login", json={"email": "a@test.com", "password": "pw123456"})
    client.post("/api/projects", json={"name": "p", "business_line": "survey"}, headers=headers)
    actions = _actions()
    assert "user.register" in actions
    assert "user.login" in actions
    assert "project.create" in actions
