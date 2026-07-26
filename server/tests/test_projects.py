from tests.test_auth import auth_headers


def test_create_and_list_project(client):
    headers = auth_headers(client)
    resp = client.post("/api/projects", json={"name": "问卷分析A", "business_line": "survey"}, headers=headers)
    assert resp.status_code == 201
    pid = resp.json()["id"]
    resp = client.get("/api/projects", headers=headers)
    assert [p["id"] for p in resp.json()] == [pid]
    resp = client.get(f"/api/projects/{pid}", headers=headers)
    assert resp.json()["name"] == "问卷分析A"


def test_invalid_business_line_422(client):
    headers = auth_headers(client)
    assert client.post("/api/projects", json={"name": "x", "business_line": "unknown"}, headers=headers).status_code == 422


def test_row_level_isolation(client):
    headers_a = auth_headers(client, email="a@test.com")
    headers_b = auth_headers(client, email="b@test.com")
    pid = client.post("/api/projects", json={"name": "A的项目", "business_line": "survey"}, headers=headers_a).json()["id"]
    assert client.get(f"/api/projects/{pid}", headers=headers_b).status_code == 404
    assert client.get("/api/projects", headers=headers_b).json() == []
