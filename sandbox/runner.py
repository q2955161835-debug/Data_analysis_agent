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
                {"id": cell_id, "ok": ok, "stdout": stdout_io.getvalue()[-MAX_CAPTURE:],
                 "stderr": stderr_io.getvalue()[-MAX_CAPTURE:], "images": images},
                ensure_ascii=False,
            ),
            flush=True,
        )


if __name__ == "__main__":
    main()
