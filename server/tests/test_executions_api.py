from tests.test_auth import auth_headers


def _create_project(client, headers):
    resp = client.post(
        "/api/projects", json={"name": "执行项目", "business_line": "econometrics"}, headers=headers
    )
    return resp.json()["id"]


def _get_user(email="a@test.com"):
    from app.core.db import SessionLocal
    from app.models.user import User

    with SessionLocal() as db:
        return db.query(User).filter_by(email=email).one().id


def test_execute_print_ok_and_quota_recorded(client):
    headers = auth_headers(client)
    pid = _create_project(client, headers)

    resp = client.post(
        f"/api/projects/{pid}/executions", json={"code": "print(1)"}, headers=headers
    )
    assert resp.status_code == 201
    body = resp.json()
    assert body["status"] == "ok"
    assert body["stdout"] == "1\n"
    assert body["images"] == []

    usage = client.get("/api/me/usage", headers=headers).json()
    assert usage["sandbox_seconds_used"] >= 1


def test_state_persists_across_executions(client):
    headers = auth_headers(client)
    pid = _create_project(client, headers)

    r1 = client.post(f"/api/projects/{pid}/executions", json={"code": "x = 1"}, headers=headers)
    assert r1.status_code == 201
    assert r1.json()["status"] == "ok"

    r2 = client.post(f"/api/projects/{pid}/executions", json={"code": "print(x)"}, headers=headers)
    assert r2.status_code == 201
    assert r2.json()["status"] == "ok"
    assert r2.json()["stdout"] == "1\n"

    listing = client.get(f"/api/projects/{pid}/executions", headers=headers).json()
    assert [row["id"] for row in listing] == [r2.json()["id"], r1.json()["id"]]


def test_error_code_status_error(client):
    headers = auth_headers(client)
    pid = _create_project(client, headers)

    resp = client.post(f"/api/projects/{pid}/executions", json={"code": "1/0"}, headers=headers)
    assert resp.status_code == 201
    assert resp.json()["status"] == "error"
    assert "ZeroDivisionError" in resp.json()["stderr"]


def test_quota_exhausted_returns_402(client):
    from app.core.db import SessionLocal
    from app.models.user import User
    from app.services import quota

    headers = auth_headers(client)
    pid = _create_project(client, headers)
    uid = _get_user()
    with SessionLocal() as db:
        user = db.get(User, uid)
        quota.consume(db, user, kind="sandbox_seconds", amount=7200, project_id=pid)

    resp = client.post(f"/api/projects/{pid}/executions", json={"code": "print(1)"}, headers=headers)
    assert resp.status_code == 402


def test_other_users_project_404(client):
    headers_a = auth_headers(client, email="a@test.com")
    headers_b = auth_headers(client, email="b@test.com")
    pid = _create_project(client, headers_a)

    resp = client.post(
        f"/api/projects/{pid}/executions", json={"code": "print(1)"}, headers=headers_b
    )
    assert resp.status_code == 404
    assert client.get(f"/api/projects/{pid}/executions", headers=headers_b).status_code == 404


def test_matplotlib_images_and_output_download(client):
    headers = auth_headers(client)
    pid = _create_project(client, headers)

    code = "import matplotlib.pyplot as plt\nplt.plot([1, 2], [3, 4])"
    resp = client.post(f"/api/projects/{pid}/executions", json={"code": code}, headers=headers)
    assert resp.status_code == 201
    images = resp.json()["images"]
    assert len(images) == 1

    dl = client.get(f"/api/projects/{pid}/outputs/{images[0]}", headers=headers)
    assert dl.status_code == 200
