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


def _post_raw_json(client, url, raw_body: bytes):
    # 孤立代理码点（U+D800 等）不能经 httpx 的 json= 参数发送——httpx 自己会在
    # 构造请求体阶段 json.dumps(...).encode("utf-8") 直接抛 UnicodeEncodeError，
    # 连请求都发不出去。但 JSON 文本本身可以用 \uXXXX 转义字面表达这个码点
    # （纯 ASCII，编码安全），必须绕开 json= 走 content= 直接发这段合法 JSON
    # 文本字节，让服务端的 json.loads 去解码出那个孤立代理 str。
    return client.post(url, content=raw_body, headers={"Content-Type": "application/json"})


# 第七轮复审 C1：POST /api/auth/login 密码含孤立代理（\ud800）此前在
# core/security.py 的 password.encode("utf-8") 处抛 UnicodeEncodeError，未认证
# 用户即可触发裸 500 text/plain。现要求：不是 500，响应体是合法 JSON。
def test_login_lone_surrogate_password_not_500_and_valid_json(client):
    register(client, email="surrogate@test.com", password="pw123456")

    resp = _post_raw_json(
        client,
        "/api/auth/login",
        b'{"email":"surrogate@test.com","password":"\\ud800"}',
    )

    assert resp.status_code != 500, f"got 500, body={resp.content!r}"
    assert resp.status_code in (401, 422)
    body = resp.json()  # 必须能被解析为合法 JSON
    assert "detail" in body


def test_register_lone_surrogate_password_422_not_500(client):
    resp = _post_raw_json(
        client,
        "/api/auth/register",
        b'{"email":"surrogate-reg@test.com","password":"\\ud800\\ud800\\ud800","display_name":"x"}',
    )

    assert resp.status_code != 500, f"got 500, body={resp.content!r}"
    body = resp.json()
    assert "detail" in body


def test_register_then_login_same_password_still_succeeds(client):
    # 确认收口没有改变凭据语义：正常密码注册后，用同一密码登录仍然成功。
    email = "roundtrip@test.com"
    password = "correct-horse-battery-staple"
    reg = register(client, email=email, password=password)
    assert reg.status_code == 201

    resp = client.post("/api/auth/login", json={"email": email, "password": password})
    assert resp.status_code == 200
    assert resp.json()["access_token"]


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
