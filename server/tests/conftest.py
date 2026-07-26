import os

# 必须在导入 app 之前设置：测试用共享内存 SQLite
os.environ["DATABASE_URL"] = "sqlite://"

import pytest
from fastapi.testclient import TestClient


@pytest.fixture()
def client():
    from app.core.db import Base, engine
    from app.main import create_app

    Base.metadata.drop_all(engine)
    app = create_app()
    return TestClient(app)
