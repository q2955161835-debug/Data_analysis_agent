from pathlib import Path

from app.core.text import xml_safe

MAX_UPLOAD_BYTES = 50 * 1024 * 1024

# Windows/POSIX 文件系统非法字符（NTFS 路径分隔符/保留符号）。"/" "\\" 已经在
# 下方单独 replace 处理，这里仍把它们纳入集合作为兜底，双重保险。
_FS_ILLEGAL_CHARS = set('<>:"/\\|?*')

# Windows 保留设备名：不区分大小写，且即便带扩展名（如 "CON.csv"）依然保留——
# 实测（第六轮复审 C2/I4）：上传文件名为 NUL/CON.csv/AUX 时，旧版 safe_name 未
# 拦截，字节被写进 Windows 空设备而不是磁盘文件，接口却返回 201 成功，属于
# “静默数据丢失”：GET /files 不列出、磁盘无文件、后续分析报“文件不存在”。
_RESERVED_STEMS = {
    "CON", "PRN", "AUX", "NUL",
    *(f"COM{i}" for i in range(1, 10)),
    *(f"LPT{i}" for i in range(1, 10)),
}

# 保留扩展名的前提下，文件名总长度上限。实测（第六轮复审 C2）：300 字符文件名
# 直接触发 Windows OSError Errno 22 (Invalid argument)，在 routers/files.py 里
# 未被捕获则裸 500；这里提前在写盘前用长度上限拒绝，而不是静默截断——截断可能
# 把本不相关的两个文件名截成同一个名字，造成意外覆盖。
_MAX_NAME_LENGTH = 200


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
    """把用户上传/请求的文件名归一为可安全落盘的文件名，非法则 ValueError。

    第六轮复审 C2/I2/I4/M5 综合修复，检查顺序：
    1. 先过 core.text.xml_safe——与 schemas.SafeText（SurveyAnalysisIn.filename
       等字段的输入侧清洗）复用同一份归一规则，保证“上传时落盘的文件名”与
       “分析请求里引用的文件名”两侧边界一致（此前 safe_name 放行
       U+FFFE/U+FFFF 而 SafeText 会剥掉，导致上传成功但分析报“文件不存在”）。
    2. 去路径成分（basename）、去残留的路径分隔符、strip 首尾空白（trailing
       space 静默改名是已知可接受的归一行为——归一后如与已有文件同名，按正常
       覆盖语义处理，不是本函数职责范围）。
    3. 空/全点/含控制字符（0x00-0x1F，tab/LF/CR 也在内——文件名里出现它们没有
       合法场景，即便 xml_safe 出于 XML 合法性把它们放行，这里仍需单独挡）→
       ValueError。
    4. 含 Windows/POSIX 文件系统非法字符 → ValueError（不做剔除/替换：静默改名
       可能把两个不同文件名归并成同一个，产生意外覆盖，直接拒绝更安全）。
    5. 长度超过上限 → ValueError（不做截断，理由同上）。
    6. 命中 Windows 保留设备名（不分大小写、忽略扩展名）→ ValueError。
    """
    name = xml_safe(filename)
    name = Path(name).name.replace("\\", "").replace("/", "").strip()
    if not name or set(name) <= {"."} or any(ord(c) < 32 for c in name):
        raise ValueError("非法文件名")
    if any(c in _FS_ILLEGAL_CHARS for c in name):
        raise ValueError("非法文件名")
    if len(name) > _MAX_NAME_LENGTH:
        raise ValueError("非法文件名")
    # 保留设备名按“第一个点之前的部分”判断（"CON.tar.gz" 的保留名是 "CON"，
    # Path.stem 取的是最后一个点之前的部分，不适用于多段扩展名场景）。
    first_component = name.split(".", 1)[0]
    if first_component.upper() in _RESERVED_STEMS:
        raise ValueError("非法文件名")
    return name
