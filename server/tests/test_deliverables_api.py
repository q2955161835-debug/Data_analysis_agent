from app.core.db import SessionLocal
from app.models.deliverable import DeliverableVersion
from app.services.projects_fs import project_workdir
from tests.test_auth import auth_headers


def _create_project(client, headers, name="交付物项目"):
    resp = client.post(
        "/api/projects", json={"name": name, "business_line": "survey"}, headers=headers
    )
    return resp.json()["id"]


def _insert_deliverable(pid: int, kind: str, filename: str, version: int, note: str = "") -> int:
    with SessionLocal() as db:
        row = DeliverableVersion(project_id=pid, kind=kind, filename=filename, version=version, note=note)
        db.add(row)
        db.commit()
        db.refresh(row)
        return row.id


def test_empty_deliverables_list(client):
    headers = auth_headers(client)
    pid = _create_project(client, headers)

    resp = client.get(f"/api/projects/{pid}/deliverables", headers=headers)

    assert resp.status_code == 200
    assert resp.json() == []


def test_list_returns_descending_order_with_fields(client):
    headers = auth_headers(client)
    pid = _create_project(client, headers)
    _insert_deliverable(pid, "report_docx", "问卷分析报告_v1.docx", 1)
    _insert_deliverable(pid, "report_docx", "问卷分析报告_v2.docx", 2)

    resp = client.get(f"/api/projects/{pid}/deliverables", headers=headers)

    assert resp.status_code == 200
    body = resp.json()
    assert [d["version"] for d in body] == [2, 1]
    assert body[0]["filename"] == "问卷分析报告_v2.docx"
    assert body[0]["kind"] == "report_docx"
    assert body[0]["project_id"] == pid


def test_other_users_project_list_404(client):
    headers_a = auth_headers(client, email="a@test.com")
    headers_b = auth_headers(client, email="b@test.com")
    pid = _create_project(client, headers_a)

    resp = client.get(f"/api/projects/{pid}/deliverables", headers=headers_b)

    assert resp.status_code == 404


def test_download_returns_file_with_correct_media_type(client):
    headers = auth_headers(client)
    pid = _create_project(client, headers)
    workdir = project_workdir(pid)
    (workdir / "outputs" / "report.docx").write_bytes(b"fake docx bytes")
    did = _insert_deliverable(pid, "report_docx", "report.docx", 1)

    resp = client.get(f"/api/projects/{pid}/deliverables/{did}/download", headers=headers)

    assert resp.status_code == 200
    assert resp.content == b"fake docx bytes"
    assert resp.headers["content-type"].startswith(
        "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
    )


def test_download_missing_file_404(client):
    headers = auth_headers(client)
    pid = _create_project(client, headers)
    did = _insert_deliverable(pid, "report_docx", "missing.docx", 1)

    resp = client.get(f"/api/projects/{pid}/deliverables/{did}/download", headers=headers)

    assert resp.status_code == 404


def test_download_nonexistent_deliverable_id_404(client):
    headers = auth_headers(client)
    pid = _create_project(client, headers)

    resp = client.get(f"/api/projects/{pid}/deliverables/999/download", headers=headers)

    assert resp.status_code == 404


def test_download_other_users_project_404(client):
    headers_a = auth_headers(client, email="a@test.com")
    headers_b = auth_headers(client, email="b@test.com")
    pid = _create_project(client, headers_a)
    workdir = project_workdir(pid)
    (workdir / "outputs" / "report.docx").write_bytes(b"x")
    did = _insert_deliverable(pid, "report_docx", "report.docx", 1)

    resp = client.get(f"/api/projects/{pid}/deliverables/{did}/download", headers=headers_b)

    assert resp.status_code == 404


def test_download_deliverable_id_from_other_project_404(client):
    # 同一用户名下两个项目：deliverable_id 属于 pid1，不应通过 pid2 的路径下载到。
    headers = auth_headers(client)
    pid1 = _create_project(client, headers, name="p1")
    pid2 = _create_project(client, headers, name="p2")
    workdir = project_workdir(pid1)
    (workdir / "outputs" / "report.docx").write_bytes(b"x")
    did = _insert_deliverable(pid1, "report_docx", "report.docx", 1)

    resp = client.get(f"/api/projects/{pid2}/deliverables/{did}/download", headers=headers)

    assert resp.status_code == 404
