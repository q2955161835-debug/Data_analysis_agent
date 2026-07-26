import io

from tests.test_auth import auth_headers


def _create_project(client, headers):
    resp = client.post(
        "/api/projects", json={"name": "文件项目", "business_line": "survey"}, headers=headers
    )
    return resp.json()["id"]


def test_upload_and_list_file(client):
    headers = auth_headers(client)
    pid = _create_project(client, headers)

    resp = client.post(
        f"/api/projects/{pid}/files",
        files={"file": ("survey.csv", io.BytesIO(b"a,b\n1,2\n"), "text/csv")},
        headers=headers,
    )
    assert resp.status_code == 201
    body = resp.json()
    assert body["filename"] == "survey.csv"
    assert body["size"] == 8

    resp = client.get(f"/api/projects/{pid}/files", headers=headers)
    assert resp.status_code == 200
    files = resp.json()
    assert len(files) == 1
    assert files[0] == {"filename": "survey.csv", "size": 8}


def test_illegal_filename_rejected_422(client):
    headers = auth_headers(client)
    pid = _create_project(client, headers)

    resp = client.post(
        f"/api/projects/{pid}/files",
        files={"file": ("..", io.BytesIO(b"a,b\n1,2\n"), "text/csv")},
        headers=headers,
    )
    assert resp.status_code == 422


def test_upload_path_component_is_defanged_to_basename(client):
    # 上传时文件名即便含路径成分，也只取 basename，不会逃逸出 uploads/ 目录。
    headers = auth_headers(client)
    pid = _create_project(client, headers)

    resp = client.post(
        f"/api/projects/{pid}/files",
        files={"file": ("../evil.csv", io.BytesIO(b"x\n"), "text/csv")},
        headers=headers,
    )
    assert resp.status_code == 201
    assert resp.json()["filename"] == "evil.csv"


def test_other_users_project_404(client):
    headers_a = auth_headers(client, email="a@test.com")
    headers_b = auth_headers(client, email="b@test.com")
    pid = _create_project(client, headers_a)

    resp = client.post(
        f"/api/projects/{pid}/files",
        files={"file": ("x.csv", io.BytesIO(b"1\n"), "text/csv")},
        headers=headers_b,
    )
    assert resp.status_code == 404
    assert client.get(f"/api/projects/{pid}/files", headers=headers_b).status_code == 404


def test_outputs_path_traversal_rejected(client):
    headers = auth_headers(client)
    pid = _create_project(client, headers)

    # 合法但不存在的文件名 -> 404
    resp = client.get(f"/api/projects/{pid}/outputs/nope.png", headers=headers)
    assert resp.status_code == 404

    # 路径穿越尝试（编码后的 ".." 段）-> 404 或 422 均视为安全拒绝
    resp = client.get(f"/api/projects/{pid}/outputs/..%2Fapp.db", headers=headers)
    assert resp.status_code in (404, 422)
