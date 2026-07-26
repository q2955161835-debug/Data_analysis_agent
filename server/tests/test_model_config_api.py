from tests.test_auth import auth_headers


def test_get_initial_all_platform(client):
    headers = auth_headers(client)
    resp = client.get("/api/me/model-config", headers=headers)
    assert resp.status_code == 200
    body = resp.json()
    assert len(body) == 4
    assert {item["role"] for item in body} == {"chat", "clarify", "codegen", "report"}
    assert all(item["source"] == "platform" for item in body)
    assert all(item["provider"] == "fake" for item in body)
    assert all(item["model"] == "fake-mini" for item in body)


def test_put_sets_user_source_and_hides_key(client):
    headers = auth_headers(client)
    resp = client.put(
        "/api/me/model-config/chat",
        headers=headers,
        json={"provider": "fake", "model": "fake-custom", "api_key": "sk-abc123", "api_base": "https://x"},
    )
    assert resp.status_code == 200
    body = resp.json()
    assert body["role"] == "chat"
    assert body["source"] == "user"
    assert body["has_api_key"] is True
    assert body["model"] == "fake-custom"
    assert "api_key" not in body
    assert "sk-abc123" not in resp.text

    get_resp = client.get("/api/me/model-config", headers=headers)
    chat_cfg = next(item for item in get_resp.json() if item["role"] == "chat")
    assert chat_cfg["source"] == "user"
    assert chat_cfg["model"] == "fake-custom"
    assert chat_cfg["has_api_key"] is True

    # 数据库中确实是密文，不是明文
    from app.core.db import SessionLocal
    from app.models.modelconf import ModelConfig

    with SessionLocal() as db:
        cfg = db.query(ModelConfig).filter_by(role="chat").one()
        assert cfg.api_key_encrypted != "sk-abc123"
        assert cfg.api_key_encrypted != ""


def test_put_empty_key_preserves_existing_key(client):
    headers = auth_headers(client)
    client.put(
        "/api/me/model-config/chat",
        headers=headers,
        json={"provider": "fake", "model": "fake-custom", "api_key": "sk-keep-me"},
    )

    # 第二次 PUT 不带 api_key（空串），原 key 应保留而非被清空
    resp = client.put(
        "/api/me/model-config/chat",
        headers=headers,
        json={"provider": "fake", "model": "fake-custom-2", "api_base": "https://y"},
    )
    assert resp.status_code == 200
    body = resp.json()
    assert body["has_api_key"] is True
    assert body["model"] == "fake-custom-2"

    from app.core import crypto
    from app.core.db import SessionLocal
    from app.models.modelconf import ModelConfig

    with SessionLocal() as db:
        cfg = db.query(ModelConfig).filter_by(role="chat").one()
        assert crypto.decrypt(cfg.api_key_encrypted) == "sk-keep-me"


def test_put_api_key_too_long_422(client):
    headers = auth_headers(client)
    resp = client.put(
        "/api/me/model-config/chat",
        headers=headers,
        json={"provider": "fake", "model": "x", "api_key": "a" * 301},
    )
    assert resp.status_code == 422


def test_put_invalid_role_422(client):
    headers = auth_headers(client)
    resp = client.put(
        "/api/me/model-config/bogus", headers=headers, json={"provider": "fake", "model": "x"}
    )
    assert resp.status_code == 422


def test_put_invalid_provider_422(client):
    headers = auth_headers(client)
    resp = client.put(
        "/api/me/model-config/chat", headers=headers, json={"provider": "bogus", "model": "x"}
    )
    assert resp.status_code == 422


def test_delete_falls_back_to_platform(client):
    headers = auth_headers(client)
    client.put(
        "/api/me/model-config/chat",
        headers=headers,
        json={"provider": "fake", "model": "fake-custom"},
    )
    resp = client.delete("/api/me/model-config/chat", headers=headers)
    assert resp.status_code == 200
    assert resp.json()["source"] == "platform"

    get_resp = client.get("/api/me/model-config", headers=headers)
    chat_cfg = next(item for item in get_resp.json() if item["role"] == "chat")
    assert chat_cfg["source"] == "platform"
    assert chat_cfg["model"] == "fake-mini"


def test_delete_unknown_role_422(client):
    headers = auth_headers(client)
    resp = client.delete("/api/me/model-config/bogus", headers=headers)
    assert resp.status_code == 422


def test_user_configs_isolated(client):
    headers_a = auth_headers(client, email="a@test.com")
    headers_b = auth_headers(client, email="b@test.com")
    client.put(
        "/api/me/model-config/chat",
        headers=headers_a,
        json={"provider": "fake", "model": "a-only-model"},
    )

    resp_b = client.get("/api/me/model-config", headers=headers_b)
    chat_cfg_b = next(item for item in resp_b.json() if item["role"] == "chat")
    assert chat_cfg_b["source"] == "platform"
    assert chat_cfg_b["model"] != "a-only-model"


def test_model_config_requires_auth(client):
    assert client.get("/api/me/model-config").status_code == 401
