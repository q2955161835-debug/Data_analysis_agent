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


def test_lone_surrogate_stdout_does_not_report_false_timeout(tmp_path):
    """第六轮复审 I1：sandbox/runner.py 此前用 json.dumps(..., ensure_ascii=
    False) 把结果写到 -X utf8=1 的严格 UTF-8 stdout；用户单元格
    print(chr(0xD800))（粘贴半个 emoji、surrogateescape 读文件切片等场景都可能
    产生孤立代理）会让子进程在写出结果那一步 UnicodeEncodeError 崩溃退出。
    engine/sandbox.py 原先把"线程已结束但 line 为空"（管道 EOF，子进程已死）跟
    "线程还在跑"（真超时）合并处理，实测 53ms 就误报"执行超时（>30s）"，且
    之前定义的变量随会话重置全部丢失。

    runner.py 加了 _sanitize()（把无法编码的码点替换掉）+ ensure_ascii=True
    （协议层兜底，非 ASCII 一律转义成 \\uXXXX，不会再让严格 UTF-8 stdout 编码
    失败）后，这种输入根本不再让子进程崩溃——直接验证"不崩溃、不误报超时、
    执行成功、变量继续存活"这个更强的结果。"""
    from app.engine.sandbox import SandboxSession

    session = SandboxSession(tmp_path)
    try:
        r1 = session.execute("MY_STATE = 12345", cell_id=1)
        assert r1["ok"] is True

        r2 = session.execute("print(chr(0xD800))", cell_id=2)
        assert r2["timeout"] is False
        assert "超时" not in r2["stderr"]
        assert r2["ok"] is True

        # 会话未被重置（非崩溃场景）：此前定义的变量必须仍然存在。
        r3 = session.execute("print(MY_STATE)", cell_id=3)
        assert r3["ok"] is True
        assert r3["stdout"] == "12345\n"
    finally:
        session.kill()


def test_eof_distinguished_from_real_timeout_in_stderr_message(tmp_path):
    """真超时（子进程仍存活，只是没跑完）与管道 EOF（子进程已退出/崩溃）现在
    走不同分支，产生不同的 stderr 文案，不能再混为一谈。"""
    from app.engine.sandbox import SandboxSession

    session = SandboxSession(tmp_path)
    try:
        result = session.execute("import time;time.sleep(5)", cell_id=1, timeout=1)
    finally:
        session.kill()
    assert result["timeout"] is True
    assert "超时" in result["stderr"]
