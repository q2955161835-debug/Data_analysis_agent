"""沙箱 mini-kernel：stdin 读 JSON 行 {id, code}，exec 于持久命名空间，stdout 回 JSON 行结果。"""
import io
import json
import os
import sys
import traceback
from contextlib import redirect_stderr, redirect_stdout

import matplotlib

matplotlib.use("Agg")

MAX_CAPTURE = 20_000


def _sanitize(text: str) -> str:
    """消除孤立代理等无法用 UTF-8 编码的码点（例如用户代码 print(chr(0xD800))、
    或以 errors='surrogateescape' 读取的文件切片），避免其经 json.dumps 写回
    stdout 时被 -X utf8=1 的严格 UTF-8 编码器拒绝导致子进程崩溃退出（父进程
    engine/sandbox.py 读到管道 EOF 会误判为超时，见 doc 第六轮复审 I1）。
    实测（见 try/probe_i1.py）：str.encode("utf-8", "replace") 会把孤立代理替换
    为 "?" 并清除码点本身，往返 decode 后不再含代理区字符。"""
    return text.encode("utf-8", "replace").decode("utf-8")


def main() -> None:
    out_dir = sys.argv[1] if len(sys.argv) > 1 else "."
    ns: dict = {"__name__": "__main__"}
    for line in sys.stdin:
        line = line.strip()
        if not line:
            continue
        req = json.loads(line)
        if req.get("op") == "shutdown":
            break
        cell_id, code = req["id"], req["code"]
        stdout_io, stderr_io = io.StringIO(), io.StringIO()
        ok = True
        try:
            with redirect_stdout(stdout_io), redirect_stderr(stderr_io):
                exec(compile(code, "<cell>", "exec"), ns)
        except BaseException:
            ok = False
            stderr_io.write(traceback.format_exc())
        images = []
        try:
            import matplotlib.pyplot as plt

            for i, num in enumerate(plt.get_fignums()):
                fname = f"fig_{cell_id}_{i}.png"
                plt.figure(num).savefig(os.path.join(out_dir, fname))
                images.append(fname)
            plt.close("all")
        except Exception:
            pass
        print(
            json.dumps(
                {"id": cell_id, "ok": ok,
                 "stdout": _sanitize(stdout_io.getvalue()[-MAX_CAPTURE:]),
                 "stderr": _sanitize(stderr_io.getvalue()[-MAX_CAPTURE:]), "images": images},
                # ensure_ascii=True：协议层安全网。即便 _sanitize 漏过某个未来才
                # 出现的问题码点，非 ASCII 字符（含孤立代理）也会被转成纯 ASCII
                # 的 \uXXXX 转义序列，写到严格 UTF-8 的 stdout 上必定不抛异常。
                ensure_ascii=True,
            ),
            flush=True,
        )


if __name__ == "__main__":
    main()
