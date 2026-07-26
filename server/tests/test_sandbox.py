def test_state_persists_across_cells(tmp_path):
    from app.engine.sandbox import SandboxSession

    session = SandboxSession(tmp_path)
    try:
        session.execute("x = 1", cell_id=1)
        result = session.execute("print(x)", cell_id=2)
    finally:
        session.kill()
    assert result["ok"] is True
    assert result["stdout"] == "1\n"


def test_error_captured(tmp_path):
    from app.engine.sandbox import SandboxSession

    session = SandboxSession(tmp_path)
    try:
        result = session.execute("1/0", cell_id=1)
    finally:
        session.kill()
    assert result["ok"] is False
    assert "ZeroDivisionError" in result["stderr"]


def test_timeout_resets_session(tmp_path):
    from app.engine.sandbox import SandboxManager, SandboxSession

    session = SandboxSession(tmp_path)
    try:
        result = session.execute("import time;time.sleep(5)", cell_id=1, timeout=1)
    finally:
        session.kill()
    assert result["timeout"] is True
    assert session.alive() is False

    manager = SandboxManager()
    try:
        rebuilt = manager.get(1, tmp_path)
        result2 = rebuilt.execute("print('ok')", cell_id=2)
        assert result2["ok"] is True
        assert result2["stdout"] == "ok\n"
    finally:
        manager.close(1)


def test_matplotlib_capture(tmp_path):
    from app.engine.sandbox import SandboxSession

    session = SandboxSession(tmp_path)
    try:
        code = "import matplotlib.pyplot as plt\nplt.plot([1, 2], [3, 4])"
        result = session.execute(code, cell_id=1)
    finally:
        session.kill()
    assert result["ok"] is True
    assert len(result["images"]) == 1
    assert (session.outputs / result["images"][0]).exists()


def test_stdout_truncated(tmp_path):
    from app.engine.sandbox import SandboxSession

    session = SandboxSession(tmp_path)
    try:
        result = session.execute("print('x' * 30000)", cell_id=1)
    finally:
        session.kill()
    assert len(result["stdout"]) <= 20000


def test_chinese_output_roundtrip(tmp_path):
    from app.engine.sandbox import SandboxSession

    session = SandboxSession(tmp_path)
    try:
        result = session.execute("print('中文')", cell_id=1)
    finally:
        session.kill()
    assert result["ok"] is True
    assert result["stdout"] == "中文\n"


def test_chinese_literal_in_code(tmp_path):
    from app.engine.sandbox import SandboxSession

    session = SandboxSession(tmp_path)
    try:
        result = session.execute("df = {'性别': ['男', '女']}\nprint(df['性别'])", cell_id=1)
    finally:
        session.kill()
    assert result["ok"] is True
    assert "男" in result["stdout"]
    assert "女" in result["stdout"]


def test_kill_waits_for_process_exit(tmp_path):
    from app.engine.sandbox import SandboxSession

    session = SandboxSession(tmp_path)
    session.kill()
    assert session.alive() is False
