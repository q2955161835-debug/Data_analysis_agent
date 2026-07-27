"""第七轮复审 C2 修复验证：路径参数与 ForkIn.message_id 的整数越界裸 500。

根因：SQLite 的 INTEGER 列底层是有符号 64 位（sqlite3_int64），Python int
本身无界。超出 int64 范围（2**63、2**64、10**20，以及下溢的
-(2**63)-1）传给 sqlite3 cursor.execute 时驱动层抛
"OverflowError: Python int too large to convert to SQLite INTEGER"，
发生在路由函数体内的 db 查询语句里，早于 HTTPException 包装，main.py 的处理器
够不着，裸 500。

修法：schemas.py 定义 DbId = Annotated[int, Field(ge=1, le=9223372036854775807)]，
全面应用到 {project_id}/{conversation_id="cid"}/{deliverable_id} 路径参数与
ForkIn.message_id——越界输入现在由 FastAPI 在进路由体前就落 422。
"""

import pytest

from app.core.db import SessionLocal
from app.models.deliverable import DeliverableVersion
from tests.test_auth import auth_headers

INT64_MAX = 2**63 - 1
OUT_OF_RANGE_IDS = [
    2**63,  # 刚超上界
    -(2**63) - 1,  # 刚超下界（下溢）
    2**64,
    10**20,
]


def _create_project(client, headers, name="边界测试项目"):
    resp = client.post("/api/projects", json={"name": name, "business_line": "survey"}, headers=headers)
    assert resp.status_code == 201
    return resp.json()["id"]


def _create_conversation(client, headers, pid, mode="service"):
    resp = client.post(f"/api/projects/{pid}/conversations", headers=headers, json={"mode": mode})
    assert resp.status_code == 201
    return resp.json()["id"]


def _insert_deliverable(pid: int) -> int:
    with SessionLocal() as db:
        row = DeliverableVersion(project_id=pid, kind="report_docx", filename="x.docx", version=1, note="")
        db.add(row)
        db.commit()
        db.refresh(row)
        return row.id


@pytest.fixture()
def ctx(client):
    headers = auth_headers(client)
    pid = _create_project(client, headers)
    cid = _create_conversation(client, headers, pid)
    did = _insert_deliverable(pid)
    return {"client": client, "headers": headers, "pid": pid, "cid": cid, "did": did}


def _assert_clean_422(resp, label):
    assert resp.status_code != 500, f"{label}: got 500, body={resp.content!r}"
    assert resp.status_code == 422, f"{label}: expected 422, got {resp.status_code}, body={resp.content!r}"
    body = resp.json()  # 必须能被解析为合法 JSON
    assert "detail" in body


@pytest.mark.parametrize("bad_id", OUT_OF_RANGE_IDS)
class TestOutOfRangePathIds:
    def test_get_project(self, ctx, bad_id):
        resp = ctx["client"].get(f"/api/projects/{bad_id}", headers=ctx["headers"])
        _assert_clean_422(resp, "GET /api/projects/{project_id}")

    def test_list_conversations(self, ctx, bad_id):
        resp = ctx["client"].get(f"/api/projects/{bad_id}/conversations", headers=ctx["headers"])
        _assert_clean_422(resp, "GET /api/projects/{project_id}/conversations")

    def test_create_conversation(self, ctx, bad_id):
        resp = ctx["client"].post(
            f"/api/projects/{bad_id}/conversations", headers=ctx["headers"], json={"mode": "service"}
        )
        _assert_clean_422(resp, "POST /api/projects/{project_id}/conversations")

    def test_get_conversation(self, ctx, bad_id):
        resp = ctx["client"].get(f"/api/conversations/{bad_id}", headers=ctx["headers"])
        _assert_clean_422(resp, "GET /api/conversations/{cid}")

    def test_list_messages(self, ctx, bad_id):
        resp = ctx["client"].get(f"/api/conversations/{bad_id}/messages", headers=ctx["headers"])
        _assert_clean_422(resp, "GET /api/conversations/{cid}/messages")

    def test_post_message(self, ctx, bad_id):
        resp = ctx["client"].post(
            f"/api/conversations/{bad_id}/messages", headers=ctx["headers"], json={"content": "hi"}
        )
        _assert_clean_422(resp, "POST /api/conversations/{cid}/messages")

    def test_fork_conversation_bad_cid(self, ctx, bad_id):
        resp = ctx["client"].post(
            f"/api/conversations/{bad_id}/fork",
            headers=ctx["headers"],
            json={"message_id": 1, "mode": "service"},
        )
        _assert_clean_422(resp, "POST /api/conversations/{cid}/fork (bad cid)")

    def test_fork_conversation_bad_message_id(self, ctx, bad_id):
        # cid 合法，越界的是 ForkIn.message_id 请求体字段——覆盖 schemas.py 里
        # 唯一不是路径参数、而是请求体字段的 DbId 应用点。
        resp = ctx["client"].post(
            f"/api/conversations/{ctx['cid']}/fork",
            headers=ctx["headers"],
            json={"message_id": bad_id, "mode": "service"},
        )
        _assert_clean_422(resp, "POST /api/conversations/{cid}/fork (bad message_id)")

    def test_list_deliverables(self, ctx, bad_id):
        resp = ctx["client"].get(f"/api/projects/{bad_id}/deliverables", headers=ctx["headers"])
        _assert_clean_422(resp, "GET /api/projects/{project_id}/deliverables")

    def test_download_deliverable_bad_project_id(self, ctx, bad_id):
        resp = ctx["client"].get(
            f"/api/projects/{bad_id}/deliverables/{ctx['did']}/download", headers=ctx["headers"]
        )
        _assert_clean_422(resp, "GET .../deliverables/{deliverable_id}/download (bad project_id)")

    def test_download_deliverable_bad_deliverable_id(self, ctx, bad_id):
        resp = ctx["client"].get(
            f"/api/projects/{ctx['pid']}/deliverables/{bad_id}/download", headers=ctx["headers"]
        )
        _assert_clean_422(resp, "GET .../deliverables/{deliverable_id}/download (bad deliverable_id)")

    def test_list_executions(self, ctx, bad_id):
        resp = ctx["client"].get(f"/api/projects/{bad_id}/executions", headers=ctx["headers"])
        _assert_clean_422(resp, "GET /api/projects/{project_id}/executions")

    def test_run_execution(self, ctx, bad_id):
        resp = ctx["client"].post(
            f"/api/projects/{bad_id}/executions", headers=ctx["headers"], json={"code": "1"}
        )
        _assert_clean_422(resp, "POST /api/projects/{project_id}/executions")

    def test_list_files(self, ctx, bad_id):
        resp = ctx["client"].get(f"/api/projects/{bad_id}/files", headers=ctx["headers"])
        _assert_clean_422(resp, "GET /api/projects/{project_id}/files")

    def test_upload_file(self, ctx, bad_id):
        resp = ctx["client"].post(
            f"/api/projects/{bad_id}/files",
            headers=ctx["headers"],
            files={"file": ("a.csv", b"a,b\n1,2\n", "text/csv")},
        )
        _assert_clean_422(resp, "POST /api/projects/{project_id}/files")

    def test_get_output(self, ctx, bad_id):
        resp = ctx["client"].get(f"/api/projects/{bad_id}/outputs/x.csv", headers=ctx["headers"])
        _assert_clean_422(resp, "GET /api/projects/{project_id}/outputs/{filename}")

    def test_run_survey_analysis(self, ctx, bad_id):
        resp = ctx["client"].post(
            f"/api/projects/{bad_id}/analyses/survey",
            headers=ctx["headers"],
            json={"filename": "x.xlsx"},
        )
        _assert_clean_422(resp, "POST /api/projects/{project_id}/analyses/survey")


def test_normal_ids_unaffected_valid_project_returns_200(ctx):
    resp = ctx["client"].get(f"/api/projects/{ctx['pid']}", headers=ctx["headers"])
    assert resp.status_code == 200


def test_normal_ids_unaffected_nonexistent_valid_range_id_returns_clean_404(ctx):
    # int64 范围内、但数据库里就是不存在的 id：行为应保持原样——干净 404 JSON，
    # 不是 422（DbId 只收紧"超出 int64 范围"，不改变"合法范围内但不存在"的语义）。
    resp = ctx["client"].get(f"/api/projects/{INT64_MAX}", headers=ctx["headers"])
    assert resp.status_code == 404
    assert resp.json()["detail"] == "项目不存在"


def test_normal_ids_unaffected_fork_message_id_within_range_still_422_for_missing_message(ctx):
    # message_id 在合法 int64 范围内、但不属于该会话：应仍是原有的 422
    # "message_id 不属于该会话" 业务语义，不是 DbId 边界校验的 422。
    resp = ctx["client"].post(
        f"/api/conversations/{ctx['cid']}/fork",
        headers=ctx["headers"],
        json={"message_id": 999999, "mode": "service"},
    )
    assert resp.status_code == 422
    assert resp.json()["detail"] == "message_id 不属于该会话"
