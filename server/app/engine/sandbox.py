import json
import subprocess
import sys
import threading
import time
from pathlib import Path

RUNNER = Path(__file__).resolve().parents[3] / "sandbox" / "runner.py"


class SandboxSession:
    """一个项目一个持久 Python 子进程；变量跨单元格保留。"""

    def __init__(self, workdir: Path) -> None:
        self.workdir = workdir
        self.outputs = workdir / "outputs"
        self.outputs.mkdir(parents=True, exist_ok=True)
        self.proc = subprocess.Popen(
            [sys.executable, "-I", "-X", "utf8=1", str(RUNNER), str(self.outputs)],
            stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
            cwd=str(workdir), text=True, encoding="utf-8",
        )

    def alive(self) -> bool:
        return self.proc.poll() is None

    def execute(self, code: str, cell_id: int, timeout: float = 30.0) -> dict:
        started = time.monotonic()
        self.proc.stdin.write(json.dumps({"id": cell_id, "code": code}, ensure_ascii=False) + "\n")
        self.proc.stdin.flush()
        holder: dict = {}

        def _read() -> None:
            holder["line"] = self.proc.stdout.readline()

        t = threading.Thread(target=_read, daemon=True)
        t.start()
        t.join(timeout)
        duration_ms = int((time.monotonic() - started) * 1000)
        if t.is_alive() or not holder.get("line"):
            self.kill()
            return {"id": cell_id, "ok": False, "stdout": "",
                    "stderr": f"执行超时（>{timeout}s），沙箱会话已重置", "images": [],
                    "timeout": True, "duration_ms": duration_ms}
        result = json.loads(holder["line"])
        result["timeout"] = False
        result["duration_ms"] = duration_ms
        return result

    def kill(self) -> None:
        try:
            self.proc.kill()
        except Exception:
            pass
        try:
            self.proc.wait(timeout=5)
        except Exception:
            pass


class SandboxManager:
    def __init__(self) -> None:
        self._sessions: dict[int, SandboxSession] = {}
        self._lock = threading.Lock()

    def get(self, project_id: int, workdir: Path) -> SandboxSession:
        with self._lock:
            session = self._sessions.get(project_id)
            if session is None or not session.alive():
                session = SandboxSession(workdir)
                self._sessions[project_id] = session
            return session

    def close(self, project_id: int) -> None:
        with self._lock:
            session = self._sessions.pop(project_id, None)
        if session:
            session.kill()


manager = SandboxManager()
