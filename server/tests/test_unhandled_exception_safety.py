"""第七轮复审 C3：全局未处理异常兜底。

即使输入侧（schemas.py 的 SafeText/DbId）再严密，也可能还有未发现的出口。
main.py 注册的 Exception 处理器是最后一道防线：任何漏网异常都应该返回合法
JSON + 中文提示（而不是 Starlette 出厂的 text/plain "Internal Server Error"），
且不能吞掉 HTTPException/RequestValidationError 各自更具体的处理器。

注意：FastAPI 的 TestClient 默认 raise_server_exceptions=True 会绕开
异常处理器直接把异常抛给测试代码本身，测试这条路径必须显式传
raise_server_exceptions=False，这里不能复用 conftest.py 的 client fixture。
"""

import os

os.environ.setdefault("DATABASE_URL", "sqlite://")

import pytest
from fastapi.testclient import TestClient

from tests.test_auth import auth_headers


@pytest.fixture()
def unsafe_client():
    """与 conftest.py 的 client fixture 等价的建库/清理逻辑，唯一差别是
    raise_server_exceptions=False——让未捕获异常真正走到 Starlette 的
    异常处理链路，而不是直接冒泡到测试代码里变成一个 Python 异常。"""
    import shutil
    from pathlib import Path

    from app.core.db import Base, engine
    from app.engine.sandbox import manager
    from app.main import create_app

    Base.metadata.drop_all(engine)
    shutil.rmtree(Path("data") / "projects", ignore_errors=True)
    for pid in list(manager._sessions.keys()):
        manager.close(pid)
    app = create_app()
    return TestClient(app, raise_server_exceptions=False)


def test_unhandled_exception_returns_500_with_chinese_json_detail(unsafe_client, monkeypatch):
    from app.routers import projects as projects_router

    # 先完成注册拿 token——register 端点自己也会调用同一个 app.services.audit
    # 模块的 record()，必须在打桩之前跑完，否则会连注册本身都跟着炸掉，而不是
    # 只让"创建项目"这一次调用命中未预期异常。
    headers = auth_headers(unsafe_client)

    def _boom(*args, **kwargs):
        raise RuntimeError("模拟未预期的内部错误")

    monkeypatch.setattr(projects_router.audit, "record", _boom)

    resp = unsafe_client.post(
        "/api/projects", json={"name": "触发未处理异常", "business_line": "survey"}, headers=headers
    )

    assert resp.status_code == 500
    assert resp.headers["content-type"].startswith("application/json")
    body = resp.json()  # 必须是能被解析的合法 JSON，不是纯文本
    assert body["detail"] == "服务器内部错误，请稍后重试"
    # 不能是 Starlette 出厂的裸 "Internal Server Error"
    assert "Internal Server Error" not in resp.text


def test_http_exception_handler_not_shadowed_by_global_handler(unsafe_client):
    # 全局 Exception 处理器不能吞掉 StarletteHTTPException 自己的处理器——
    # 404 仍应是业务定义的中文 detail，而不是被通用兜底的
    # "服务器内部错误，请稍后重试" 覆盖掉。
    headers = auth_headers(unsafe_client)
    resp = unsafe_client.get("/api/projects/999999", headers=headers)

    assert resp.status_code == 404
    assert resp.json()["detail"] == "项目不存在"


def test_validation_exception_handler_not_shadowed_by_global_handler(unsafe_client):
    # 同上，RequestValidationError 自己的处理器（422 + 校验错误结构）不能被
    # 全局 Exception 处理器抢先命中。
    resp = unsafe_client.post(
        "/api/auth/register", json={"email": "not-an-email", "password": "pw123456"}
    )

    assert resp.status_code == 422
    assert isinstance(resp.json()["detail"], list)
