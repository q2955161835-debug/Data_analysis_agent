import os
import shutil
from pathlib import Path

# 必须在导入 app 之前设置：测试用共享内存 SQLite
os.environ["DATABASE_URL"] = "sqlite://"

import pytest
from fastapi.testclient import TestClient


@pytest.fixture()
def client():
    from app.core.db import Base, engine
    from app.engine.sandbox import manager
    from app.main import create_app

    Base.metadata.drop_all(engine)
    # 数据库每个测试用例重置（自增 id 从 1 开始），但项目工作目录落盘持久化，
    # 且沙箱会话管理器是进程内单例；若不清理，跨用例复用同一 project_id 会导致
    # 上传/产物目录残留、沙箱子进程命名空间残留互相污染。
    shutil.rmtree(Path("data") / "projects", ignore_errors=True)
    for pid in list(manager._sessions.keys()):
        manager.close(pid)
    app = create_app()
    return TestClient(app)
