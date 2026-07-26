from pathlib import Path

MAX_UPLOAD_BYTES = 50 * 1024 * 1024


def project_workdir(project_id: int) -> Path:
    # 必须返回绝对路径：SandboxSession 以此目录作为子进程 cwd，同时把
    # workdir/outputs 的字符串形式作为 runner.py 的 out_dir 参数传入；若此处返回
    # 相对路径，子进程内 out_dir 会相对“已切换后的 cwd”二次拼接，导致图片保存到
    # 不存在的嵌套目录而被 runner.py 的异常兜底静默吞掉。
    p = (Path("data") / "projects" / str(project_id)).resolve()
    (p / "uploads").mkdir(parents=True, exist_ok=True)
    (p / "outputs").mkdir(parents=True, exist_ok=True)
    return p


def safe_name(filename: str) -> str:
    """去路径成分；空/全点/含控制字符则 ValueError。"""
    name = Path(filename).name.replace("\\", "").replace("/", "").strip()
    if not name or set(name) <= {"."} or any(ord(c) < 32 for c in name):
        raise ValueError("非法文件名")
    return name
