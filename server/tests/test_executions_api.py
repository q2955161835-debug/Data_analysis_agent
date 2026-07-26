import threading
import time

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


def test_project_lock_serializes_concurrent_session_execute(client):
    """回归：同项目并发调用必须串行访问共享 SandboxSession.execute，不能交错读写同一
    子进程的 stdin/stdout 管道（否则 A 可能读走 B 的结果行，或把 B 误判超时并 kill
    掉正在执行的会话）。直接驱动 executions 路由内的 `_project_lock` + 共享
    `SandboxSession`，绕开与本缺陷无关的、TestClient 共享内存 SQLite 连接在真并发
    HTTP 请求下的既有不稳定性（`get_current_user` 的 `db.get` 偶发查不到用户）。
    """
    from app.engine.sandbox import manager
    from app.routers.executions import _project_lock
    from app.services.projects_fs import project_workdir

    headers = auth_headers(client)
    pid = _create_project(client, headers)

    # 预热：确保沙箱子进程已启动，避免冷启动（首次 import pandas/matplotlib）拖慢计时窗口。
    warm = client.post(f"/api/projects/{pid}/executions", json={"code": "1"}, headers=headers)
    assert warm.status_code == 201

    guard = threading.Lock()
    state = {"concurrent": 0, "max_concurrent": 0}

    def run_once(code: str) -> dict:
        with _project_lock(pid):
            session = manager.get(pid, project_workdir(pid))
            with guard:
                state["concurrent"] += 1
                state["max_concurrent"] = max(state["max_concurrent"], state["concurrent"])
            try:
                time.sleep(0.1)  # 放大并发窗口，若锁失效则两线程会在此重叠
                cell_id = int(time.time() * 1000) % 10**9
                return session.execute(code, cell_id, timeout=5)
            finally:
                with guard:
                    state["concurrent"] -= 1

    results: list = []

    def _call(code: str) -> None:
        results.append(run_once(code))

    t1 = threading.Thread(target=_call, args=("print('A')",))
    t2 = threading.Thread(target=_call, args=("print('B')",))
    t1.start()
    t2.start()
    t1.join(timeout=15)
    t2.join(timeout=15)

    assert len(results) == 2
    assert state["max_concurrent"] == 1, "并发窗口内出现重叠调用，per-project 锁未生效"
    assert all(r["ok"] for r in results), results
    # 结果没有被交错错配：各自读到自己提交的那一行。
    assert {r["stdout"] for r in results} == {"A\n", "B\n"}
