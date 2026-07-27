import io
from pathlib import Path

import pytest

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


# 第六轮复审 C2：safe_name 增强前，以下文件名会导致裸 500（OSError 未捕获）或
# 静默数据丢失（字节写进 Windows 空设备，磁盘无文件、接口却报 201 成功）。
_ILLEGAL_FILENAMES = [
    ("x" * 300 + ".csv", "300-char-name-triggers-oserror-errno-22"),
    ("bad*name?.csv", "windows-illegal-char-asterisk-question"),
    # 双引号故意不放进这个 router 级列表：httpx 的 multipart 编码器会把
    # Content-Disposition 里的字面双引号百分号转义成 %22 再发出（RFC 6266
    # 的引号是分隔符语义），服务端根本收不到原始双引号字符——这是传输层的
    # 正常防御行为，不代表 safe_name 对双引号失效。双引号的拦截单独在
    # test_safe_name_rejects_windows_illegal_characters_directly 里绕开
    # multipart 传输、直接单测 safe_name 函数本身来验证。
    ("bad<>name.csv", "windows-illegal-char-angle-brackets"),
    ("bad:name.csv", "windows-illegal-char-colon"),
    ("bad|name.csv", "windows-illegal-char-pipe"),
    ("CON.csv", "reserved-device-name-with-extension"),
    ("NUL", "reserved-device-name-bare"),
    ("AUX", "reserved-device-name-bare-aux"),
    ("con", "reserved-device-name-lowercase"),
    ("com1.txt", "reserved-device-name-com1"),
]


@pytest.mark.parametrize("filename,label", _ILLEGAL_FILENAMES)
def test_illegal_or_reserved_filenames_rejected_422_and_nothing_written_to_disk(
    client, filename, label
):
    headers = auth_headers(client)
    pid = _create_project(client, headers)

    resp = client.post(
        f"/api/projects/{pid}/files",
        files={"file": (filename, io.BytesIO(b"a,b\n1,2\n"), "text/csv")},
        headers=headers,
    )

    assert resp.status_code == 422, f"{label}: expected 422, got {resp.status_code} {resp.text!r}"
    assert resp.status_code != 500
    assert "非法文件名" in resp.json()["detail"]

    uploads_dir = Path("data") / "projects" / str(pid) / "uploads"
    written = list(uploads_dir.iterdir()) if uploads_dir.exists() else []
    assert written == [], f"{label}: 磁盘上不应有任何文件被写入，实际写入了 {written}"


def test_uploaded_filename_with_noncharacter_matches_survey_analysis_filename_i2(client):
    # 第六轮复审 I2：safe_name 此前放行 U+FFFE/U+FFFF（ord>=32），而
    # SurveyAnalysisIn.filename 走 SafeText 会剥掉它们，导致上传成功、列表可见，
    # 但分析接口按同名字符串查找时因为清洗结果不一致而报"文件不存在"。两侧现在
    # 都复用 core.text.xml_safe，归一结果应当一致。
    headers = auth_headers(client)
    pid = _create_project(client, headers)
    dirty_name = f"survey{chr(0xFFFE)}.csv"

    resp = client.post(
        f"/api/projects/{pid}/files",
        files={"file": (dirty_name, io.BytesIO(b"a,b\n1,2\n"), "text/csv")},
        headers=headers,
    )
    assert resp.status_code == 201
    stored_name = resp.json()["filename"]
    assert chr(0xFFFE) not in stored_name

    listed = client.get(f"/api/projects/{pid}/files", headers=headers).json()
    assert listed == [{"filename": stored_name, "size": 8}]

    # 分析接口用同一个"脏"文件名请求（模拟客户端仍持有原始未清洗字符串），
    # SafeText 清洗后应能定位到同一个磁盘文件，而不是报"文件不存在"。
    analysis_resp = client.post(
        f"/api/projects/{pid}/analyses/survey",
        json={
            "filename": dirty_name,
            "title": "t",
            "likert_items": [],
            "dv": None,
            "ivs": [],
            "group_cols": [],
        },
        headers=headers,
    )
    assert analysis_resp.status_code != 422 or "文件不存在" not in analysis_resp.text


@pytest.mark.parametrize(
    "filename,label",
    [
        ('bad"name.csv', "double-quote"),
        ("x" * 300 + ".csv", "300-char-total-length"),
        ("CON.csv", "reserved-con-with-ext"),
        ("con.tar.gz", "reserved-con-multi-dot-extension"),
        ("NUL", "reserved-nul-bare"),
        ("nul", "reserved-nul-lowercase"),
        ("lpt1.log", "reserved-lpt1"),
    ],
)
def test_safe_name_rejects_windows_illegal_characters_directly(filename, label):
    # 单测 safe_name 本身，绕开 multipart 传输层可能对某些字符做的转义/编码，
    # 精确验证函数级别的拦截逻辑（配合上面的路由级 422 测试互补覆盖）。
    from app.services.projects_fs import safe_name

    with pytest.raises(ValueError):
        safe_name(filename)
