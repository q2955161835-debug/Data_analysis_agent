from pathlib import Path

MAX_UPLOAD_BYTES = 50 * 1024 * 1024


def project_workdir(project_id: int) -> Path:
    p = Path("data") / "projects" / str(project_id)
    (p / "uploads").mkdir(parents=True, exist_ok=True)
    (p / "outputs").mkdir(parents=True, exist_ok=True)
    return p


def safe_name(filename: str) -> str:
    """去路径成分；空/全点/含控制字符则 ValueError。"""
    name = Path(filename).name.replace("\\", "").replace("/", "").strip()
    if not name or set(name) <= {"."} or any(ord(c) < 32 for c in name):
        raise ValueError("非法文件名")
    return name
