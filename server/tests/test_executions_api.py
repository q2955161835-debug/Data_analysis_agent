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


def test_quota_clamp_uses_fresh_used_when_snapshot_is_stale(client, monkeypatch):
    """回归：配额钳制分支必须用 quota.used 现查最新已用量，不能复用请求开始时的
    过期 usage 快照。沙箱执行最长可达 120s，期间同用户的另一次并发执行（跨项目，
    或同项目锁释放后）可能已经把配额用掉大半——这段消耗对预检快照不可见。若钳制仍
    按旧快照算 remaining，会把 remaining 算得偏大，二次 consume 撞上真实剩余额度后
    再次抛出未捕获的 QuotaExceeded，导致执行已完成、行已落库却返回 500。
    """
    from app.core.db import SessionLocal
    from app.engine.sandbox import SandboxSession
    from app.models.user import User
    from app.services import quota

    headers = auth_headers(client)
    pid = _create_project(client, headers)
    uid = _get_user()

    def fake_execute(self, code, cell_id, timeout=30.0):
        # 模拟拿到会话之后、真正执行期间，同用户的另一次并发执行已经把配额几乎
        # 用满（budget=7200，这里消耗 7150，只剩 50 秒）——路由预检时的 usage 快照
        # 看不到这次消耗。
        with SessionLocal() as db2:
            concurrent_user = db2.get(User, uid)
            quota.consume(db2, concurrent_user, kind="sandbox_seconds", amount=7150, project_id=pid)
        return {
            "id": cell_id, "ok": True, "stdout": "1\n", "stderr": "", "images": [],
            "timeout": False, "duration_ms": 100_000,  # amount = 100s，超过剩余的 50s
        }

    monkeypatch.setattr(SandboxSession, "execute", fake_execute)

    resp = client.post(f"/api/projects/{pid}/executions", json={"code": "print(1)"}, headers=headers)
    assert resp.status_code == 201, resp.text
    assert resp.json()["status"] == "ok"

    usage = client.get("/api/me/usage", headers=headers).json()
    # 钳制到新鲜 remaining（7200-7150=50）后精确打满预算，而不是被过期快照误导
    # 多扣、少扣，或在二次 consume 时再次抛出未捕获异常。
    assert usage["sandbox_seconds_used"] == 7200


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


def test_route_acquires_project_lock_during_execution(client, monkeypatch):
    """回归：run_execution 路由必须真正持有 `with _project_lock(project_id):`，不能
    被误删。若单独删掉这行（保留 `_project_lock` 帮助函数本身不变），下面这个测试
    必须失败——它不像下面的并发测试那样绕开路由自建临界区副本，而是 monkeypatch
    路由模块里的 `_project_lock`，返回一个记录 acquire/release 的 instrumented lock，
    再发一次顺序 POST（无并发、无 DB 竞争），断言路由执行期间确实以上下文管理器的
    方式调用了它。与下面的并发串行化测试组合，同时钉住『路由用锁』与『锁有效』两半。
    """
    import app.routers.executions as executions_module

    calls = {"acquired": False, "released": False}
    real_lock = threading.Lock()

    class InstrumentedLock:
        def __enter__(self):
            calls["acquired"] = real_lock.acquire(timeout=5)
            assert calls["acquired"], "instrumented lock 未能获取"
            return self

        def __exit__(self, *exc_info):
            calls["released"] = True
            real_lock.release()

    def fake_project_lock(project_id: int) -> InstrumentedLock:
        return InstrumentedLock()

    monkeypatch.setattr(executions_module, "_project_lock", fake_project_lock)

    headers = auth_headers(client)
    pid = _create_project(client, headers)

    resp = client.post(f"/api/projects/{pid}/executions", json={"code": "print(1)"}, headers=headers)

    assert resp.status_code == 201, resp.text
    assert calls["acquired"] is True, "路由未通过 `with _project_lock(project_id):` 获取该锁"
    assert calls["released"] is True


def test_project_lock_serializes_concurrent_session_execute(client):
    """回归：同项目并发调用必须串行访问共享 SandboxSession.execute，不能交错读写同一
    子进程的 stdin/stdout 管道（否则 A 可能读走 B 的结果行，或把 B 误判超时并 kill
    掉正在执行的会话）。直接驱动 executions 路由内的 `_project_lock` + 共享
    `SandboxSession`，绕开与本缺陷无关的、TestClient 共享内存 SQLite 连接在真并发
    HTTP 请求下的既有不稳定性（`get_current_user` 的 `db.get` 偶发查不到用户）。
    与上面的 `test_route_acquires_project_lock_during_execution` 组合：上面钉住『路由
    确实调用了 `_project_lock`』，这里钉住『`_project_lock` 本身能提供真实的互斥语义』。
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
