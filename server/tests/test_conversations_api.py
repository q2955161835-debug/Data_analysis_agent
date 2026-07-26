from tests.test_auth import auth_headers


def _create_project(client, headers, name="p1"):
    resp = client.post(
        "/api/projects", headers=headers, json={"name": name, "business_line": "survey"}
    )
    assert resp.status_code == 201
    return resp.json()["id"]


def _create_conversation(client, headers, pid, mode="service"):
    resp = client.post(
        f"/api/projects/{pid}/conversations", headers=headers, json={"mode": mode}
    )
    assert resp.status_code == 201
    return resp.json()


def test_create_and_list_conversations(client):
    headers = auth_headers(client)
    pid = _create_project(client, headers)

    conv = _create_conversation(client, headers, pid, mode="service")
    assert conv["mode"] == "service"
    assert conv["state"] == "greeting"
    assert conv["title"] == "新对话"
    assert conv["needs_human"] is False
    assert conv["parent_conversation_id"] is None
    assert conv["fork_message_id"] is None

    resp = client.get(f"/api/projects/{pid}/conversations", headers=headers)
    assert resp.status_code == 200
    assert len(resp.json()) == 1
    assert resp.json()[0]["id"] == conv["id"]


def test_create_conversation_invalid_mode_422(client):
    headers = auth_headers(client)
    pid = _create_project(client, headers)
    resp = client.post(
        f"/api/projects/{pid}/conversations", headers=headers, json={"mode": "bogus"}
    )
    assert resp.status_code == 422


def test_other_user_project_404(client):
    headers_a = auth_headers(client, email="a@test.com")
    headers_b = auth_headers(client, email="b@test.com")
    pid = _create_project(client, headers_a)

    resp = client.post(
        f"/api/projects/{pid}/conversations", headers=headers_b, json={"mode": "service"}
    )
    assert resp.status_code == 404
    resp = client.get(f"/api/projects/{pid}/conversations", headers=headers_b)
    assert resp.status_code == 404


def test_other_user_conversation_and_messages_404(client):
    headers_a = auth_headers(client, email="a@test.com")
    headers_b = auth_headers(client, email="b@test.com")
    pid = _create_project(client, headers_a)
    conv = _create_conversation(client, headers_a, pid)
    cid = conv["id"]

    assert client.get(f"/api/conversations/{cid}", headers=headers_b).status_code == 404
    assert client.get(f"/api/conversations/{cid}/messages", headers=headers_b).status_code == 404
    assert (
        client.post(
            f"/api/conversations/{cid}/messages", headers=headers_b, json={"content": "hi"}
        ).status_code
        == 404
    )


def test_post_message_returns_user_and_assistant_and_advances_state(client):
    headers = auth_headers(client)
    pid = _create_project(client, headers)
    conv = _create_conversation(client, headers, pid, mode="service")
    cid = conv["id"]

    resp = client.post(
        f"/api/conversations/{cid}/messages",
        headers=headers,
        json={"content": "我想分析用户流失率"},
    )
    assert resp.status_code == 200
    body = resp.json()
    assert body["user_message"]["role"] == "user"
    assert body["user_message"]["content"] == "我想分析用户流失率"
    assert body["assistant_message"]["role"] == "assistant"
    assert "[fake-mini] 收到" in body["assistant_message"]["content"]
    assert body["conversation"]["state"] == "clarify"
    assert body["conversation"]["needs_human"] is False

    msgs = client.get(f"/api/conversations/{cid}/messages", headers=headers).json()
    assert len(msgs) == 2
    assert [m["role"] for m in msgs] == ["user", "assistant"]


def test_fork_invalid_message_id_422(client):
    headers = auth_headers(client)
    pid = _create_project(client, headers)
    conv = _create_conversation(client, headers, pid)
    cid = conv["id"]

    resp = client.post(
        f"/api/conversations/{cid}/fork",
        headers=headers,
        json={"message_id": 999999, "mode": "service"},
    )
    assert resp.status_code == 422


def test_fork_invalid_mode_422(client):
    headers = auth_headers(client)
    pid = _create_project(client, headers)
    conv = _create_conversation(client, headers, pid)
    cid = conv["id"]
    client.post(f"/api/conversations/{cid}/messages", headers=headers, json={"content": "你好"})
    msgs = client.get(f"/api/conversations/{cid}/messages", headers=headers).json()

    resp = client.post(
        f"/api/conversations/{cid}/fork",
        headers=headers,
        json={"message_id": msgs[0]["id"], "mode": "bogus"},
    )
    assert resp.status_code == 422


def test_fork_creates_child_with_expected_fields(client):
    headers = auth_headers(client)
    pid = _create_project(client, headers)
    conv = _create_conversation(client, headers, pid, mode="service")
    cid = conv["id"]

    client.post(f"/api/conversations/{cid}/messages", headers=headers, json={"content": "第一轮"})
    client.post(
        f"/api/conversations/{cid}/messages", headers=headers, json={"content": "确认，开始吧"}
    )
    parent = client.get(f"/api/conversations/{cid}", headers=headers).json()
    assert parent["state"] == "plan_confirm"

    msgs = client.get(f"/api/conversations/{cid}/messages", headers=headers).json()
    fork_msg_id = msgs[0]["id"]

    resp = client.post(
        f"/api/conversations/{cid}/fork",
        headers=headers,
        json={"message_id": fork_msg_id, "mode": "pro"},
    )
    assert resp.status_code == 201
    child = resp.json()
    assert child["parent_conversation_id"] == cid
    assert child["fork_message_id"] == fork_msg_id
    assert child["mode"] == "pro"
    assert child["state"] == "plan_confirm"
    assert child["title"] == f"分支·{parent['title']}"


def test_child_conversation_post_message_inherits_context_without_error(client):
    headers = auth_headers(client)
    pid = _create_project(client, headers)
    conv = _create_conversation(client, headers, pid, mode="service")
    cid = conv["id"]

    client.post(f"/api/conversations/{cid}/messages", headers=headers, json={"content": "背景消息"})
    msgs = client.get(f"/api/conversations/{cid}/messages", headers=headers).json()
    fork_msg_id = msgs[0]["id"]

    fork_resp = client.post(
        f"/api/conversations/{cid}/fork",
        headers=headers,
        json={"message_id": fork_msg_id, "mode": "service"},
    )
    child_id = fork_resp.json()["id"]

    resp = client.post(
        f"/api/conversations/{child_id}/messages",
        headers=headers,
        json={"content": "继续分支对话"},
    )
    assert resp.status_code == 200
    assert "[fake-mini] 收到" in resp.json()["assistant_message"]["content"]


def test_post_message_over_quota_returns_402(client):
    headers = auth_headers(client)
    pid = _create_project(client, headers)
    conv = _create_conversation(client, headers, pid)
    cid = conv["id"]

    from app.core.db import SessionLocal
    from app.models.user import User
    from app.services import quota

    with SessionLocal() as db:
        user = db.query(User).filter_by(email="a@test.com").one()
        quota.consume(db, user, kind="llm_tokens", amount=1_999_999)

    resp = client.post(
        f"/api/conversations/{cid}/messages",
        headers=headers,
        json={"content": "x" * 40},
    )
    assert resp.status_code == 402
    assert resp.json()["detail"] == "本月配额不足"


def test_openapi_includes_conversation_routes(client):
    resp = client.get("/openapi.json")
    assert resp.status_code == 200
    paths = resp.json()["paths"]
    assert "/api/projects/{project_id}/conversations" in paths
    assert "/api/conversations/{cid}" in paths
    assert "/api/conversations/{cid}/messages" in paths
    assert "/api/conversations/{cid}/fork" in paths
