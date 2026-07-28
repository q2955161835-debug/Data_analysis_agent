from app.core.config import settings
from tests.test_auth import auth_headers


def _admin_headers(client, monkeypatch):
    email = "admin@test.com"
    monkeypatch.setattr(settings, "admin_emails", email)
    return auth_headers(client, email=email)


def test_admin_endpoints_reject_non_admin(client):
    headers = auth_headers(client, email="member@test.com")

    for path in ("/api/admin/escalations", "/api/admin/audit", "/api/admin/users"):
        response = client.get(path, headers=headers)
        assert response.status_code == 403
        assert response.json() == {"detail": "需要管理员权限"}


def test_admin_endpoints_return_explicit_models(client, monkeypatch):
    admin_headers = _admin_headers(client, monkeypatch)
    assert client.get("/api/admin/escalations", headers=admin_headers).json() == []
    member_headers = auth_headers(client, email="member@test.com")

    project = client.post(
        "/api/projects",
        headers=member_headers,
        json={"name": "升级项目", "business_line": "survey"},
    ).json()
    conversation = client.post(
        f"/api/projects/{project['id']}/conversations",
        headers=member_headers,
        json={"mode": "service"},
    ).json()

    from app.core.db import SessionLocal
    from app.models.audit import AuditLog
    from app.models.chat import Conversation

    with SessionLocal() as db:
        db.query(Conversation).filter_by(id=conversation["id"]).update({"needs_human": True})
        db.add(AuditLog(user_id=2, action="test.audit", detail='{"source":"test"}'))
        db.commit()

    escalations = client.get("/api/admin/escalations", headers=admin_headers)
    assert escalations.status_code == 200
    escalation = escalations.json()[0]
    assert escalation == {
        "id": conversation["id"],
        "project_id": project["id"],
        "project_name": "升级项目",
        "user_id": 2,
        "mode": "service",
        "state": "greeting",
        "title": "新对话",
        "created_at": escalation["created_at"],
    }

    audit = client.get("/api/admin/audit?limit=1", headers=admin_headers)
    assert audit.status_code == 200
    assert audit.json() == [
        {
            "id": audit.json()[0]["id"],
            "user_id": 2,
            "action": "test.audit",
            "detail": '{"source":"test"}',
            "created_at": audit.json()[0]["created_at"],
        }
    ]

    users = client.get("/api/admin/users", headers=admin_headers)
    assert users.status_code == 200
    assert users.json() == [
        {
            "id": 1,
            "email": "admin@test.com",
            "display_name": "测试用户",
            "plan_code": "beta-free",
            "created_at": users.json()[0]["created_at"],
        },
        {
            "id": 2,
            "email": "member@test.com",
            "display_name": "测试用户",
            "plan_code": "beta-free",
            "created_at": users.json()[1]["created_at"],
        },
    ]


def test_admin_audit_limit_bounds(client, monkeypatch):
    headers = _admin_headers(client, monkeypatch)

    assert client.get("/api/admin/audit?limit=1", headers=headers).status_code == 200
    assert client.get("/api/admin/audit?limit=500", headers=headers).status_code == 200
    for limit in (0, 501):
        response = client.get(f"/api/admin/audit?limit={limit}", headers=headers)
        assert response.status_code == 422
