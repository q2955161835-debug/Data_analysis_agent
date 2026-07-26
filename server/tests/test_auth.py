def register(client, email="a@test.com", password="pw123456"):
    return client.post(
        "/api/auth/register",
        json={"email": email, "password": password, "display_name": "测试用户"},
    )


def test_register_returns_token_and_creates_free_subscription(client):
    resp = register(client)
    assert resp.status_code == 201
    body = resp.json()
    assert body["access_token"]
    assert body["user"]["email"] == "a@test.com"
    assert body["user"]["plan_code"] == "beta-free"


def test_register_duplicate_email_409(client):
    register(client)
    resp = register(client)
    assert resp.status_code == 409


def test_login_ok(client):
    register(client)
    resp = client.post("/api/auth/login", json={"email": "a@test.com", "password": "pw123456"})
    assert resp.status_code == 200
    assert resp.json()["access_token"]


def test_login_wrong_password_401(client):
    register(client)
    resp = client.post("/api/auth/login", json={"email": "a@test.com", "password": "nope"})
    assert resp.status_code == 401


def auth_headers(client, email="a@test.com"):
    body = register(client, email=email).json()
    return {"Authorization": f"Bearer {body['access_token']}"}


def test_me_requires_token(client):
    assert client.get("/api/me").status_code == 401


def test_me_returns_current_user(client):
    resp = client.get("/api/me", headers=auth_headers(client))
    assert resp.status_code == 200
    assert resp.json()["email"] == "a@test.com"


def test_me_bad_token_401(client):
    assert client.get("/api/me", headers={"Authorization": "Bearer garbage"}).status_code == 401
