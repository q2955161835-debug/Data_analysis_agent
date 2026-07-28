"""问卷分析链路端到端测试：种子数据 → 上传 → POST /analyses/survey → 校验摘要与交付物下载。"""

import io
import json

import numpy as np
import pandas as pd
import pytest
from docx import Document

from tests.test_auth import auth_headers


def _create_project(client, headers):
    resp = client.post(
        "/api/projects", json={"name": "问卷项目", "business_line": "survey"}, headers=headers
    )
    return resp.json()["id"]


def _seed_csv_bytes() -> bytes:
    # 固定种子构造：latent 驱动 q1..q5（小噪声，保证信度高）；score 由 q1 直接
    # 线性驱动（叠加噪声），确保回归中 q1 系数显著，即便 q1/q2 因共享 latent
    # 而高度共线。经验证（见实施记录）：alpha≈0.997，q1 的 p≈0.000。
    rng = np.random.default_rng(42)
    n = 200
    latent = rng.normal(50, 10, n)
    df = pd.DataFrame(
        {
            "q1": latent + rng.normal(0, 1, n),
            "q2": latent + rng.normal(0, 1, n),
            "q3": latent + rng.normal(0, 1, n),
            "q4": latent + rng.normal(0, 1, n),
            "q5": latent + rng.normal(0, 1, n),
            "gender": rng.integers(0, 2, n),
        }
    )
    df["score"] = 2 * df["q1"] + rng.normal(0, 5, n)
    buf = io.StringIO()
    df.to_csv(buf, index=False)
    return buf.getvalue().encode("utf-8-sig")


def _upload(client, headers, pid, filename="survey.csv") -> str:
    resp = client.post(
        f"/api/projects/{pid}/files",
        files={"file": (filename, io.BytesIO(_seed_csv_bytes()), "text/csv")},
        headers=headers,
    )
    assert resp.status_code == 201
    return filename


def _analysis_payload(filename: str) -> dict:
    return {
        "filename": filename,
        "title": "问卷数据分析报告",
        "likert_items": ["q1", "q2", "q3", "q4", "q5"],
        "dv": "score",
        "ivs": ["q1", "q2"],
        "group_cols": ["gender"],
    }


def _post_json_with_lone_surrogate(client, url, payload, headers):
    # httpx TestClient 的 json= 参数内部用 ensure_ascii=False 序列化后直接
    # .encode("utf-8")，孤立代理码点在这一步就会本地抛 UnicodeEncodeError，
    # 根本发不出请求——这不是真实场景：真实浏览器 fetch()/JSON.stringify()
    # 对孤立代理按 ES2019 规则转义为 \uXXXX 转义序列后发送（转义后是纯 ASCII，
    # 编码不会失败），服务端 json.loads 收到转义序列后还原出孤立代理码点。
    # 要如实复现"请求体含孤立代理"这个场景，必须绕开 httpx 的 json= 参数，
    # 自己按 ensure_ascii=True 序列化、以原始字节发送，模拟真实浏览器请求。
    body = json.dumps(payload, ensure_ascii=True).encode("utf-8")
    return client.post(url, content=body, headers={**headers, "Content-Type": "application/json"})


def _download_docx(client, headers, pid: int, deliverable_id: int) -> Document:
    dl = client.get(f"/api/projects/{pid}/deliverables/{deliverable_id}/download", headers=headers)
    assert dl.status_code == 200
    assert dl.content[:2] == b"PK"
    return Document(io.BytesIO(dl.content))


def _assert_alpha_unavailable_in_report(doc: Document) -> None:
    headings = [p.text for p in doc.paragraphs if p.style.name in ("Title", "Heading 1")]
    assert any("信度分析" in h for h in headings)
    texts = " ".join(p.text for p in doc.paragraphs)
    assert "无法计算" in texts


def test_survey_analysis_end_to_end_creates_report_and_increments_version(client):
    headers = auth_headers(client)
    pid = _create_project(client, headers)
    filename = _upload(client, headers, pid)

    resp = client.post(
        f"/api/projects/{pid}/analyses/survey", json=_analysis_payload(filename), headers=headers
    )

    assert resp.status_code == 200
    body = resp.json()
    assert body["summary"]["alpha"] > 0.7
    coefs = {c["name"]: c for c in body["summary"]["regression"]["coefs"]}
    assert coefs["q1"]["p"] < 0.05
    assert body["deliverable"]["version"] == 1
    assert body["warnings"] == []

    did = body["deliverable"]["id"]
    dl = client.get(f"/api/projects/{pid}/deliverables/{did}/download", headers=headers)
    assert dl.status_code == 200
    assert dl.content[:2] == b"PK"  # docx 是 zip 容器，字节以 PK 开头

    resp2 = client.post(
        f"/api/projects/{pid}/analyses/survey", json=_analysis_payload(filename), headers=headers
    )
    assert resp2.status_code == 200
    assert resp2.json()["deliverable"]["version"] == 2


def test_survey_analysis_missing_columns_422_lists_column_names(client):
    headers = auth_headers(client)
    pid = _create_project(client, headers)
    filename = _upload(client, headers, pid)

    payload = _analysis_payload(filename)
    payload["ivs"] = ["not_a_column"]

    resp = client.post(f"/api/projects/{pid}/analyses/survey", json=payload, headers=headers)

    assert resp.status_code == 422
    assert "not_a_column" in resp.json()["detail"]


def test_survey_analysis_missing_file_422(client):
    headers = auth_headers(client)
    pid = _create_project(client, headers)

    resp = client.post(
        f"/api/projects/{pid}/analyses/survey",
        json=_analysis_payload("missing.csv"),
        headers=headers,
    )

    assert resp.status_code == 422
    assert resp.json()["detail"] == "文件不存在"


@pytest.mark.parametrize(
    ("patch", "expected_message"),
    [
        ({"title": ""}, "文本长度必须为 1 到 200 个字符"),
        ({"title": "题" * 201}, "文本长度必须为 1 到 200 个字符"),
        ({"filename": "f" * 201}, "文本长度必须为 1 到 200 个字符"),
        ({"likert_items": ["q1", "q1"]}, "量表题项不能重复"),
        ({"ivs": ["q1", "q1"]}, "自变量不能重复"),
        ({"group_cols": ["gender", "gender"]}, "分组变量不能重复"),
        ({"dv": "score", "ivs": ["q1", "score"]}, "因变量不能同时作为自变量"),
        (
            {"likert_items": [f"item_{index}" for index in range(101)]},
            "量表题项最多包含 100 项",
        ),
        ({"ivs": ["x" * 201]}, "文本长度必须为 1 到 200 个字符"),
    ],
)
def test_survey_analysis_invalid_parameter_contract_returns_422_without_deliverable(
    client, patch, expected_message
):
    headers = auth_headers(client)
    pid = _create_project(client, headers)
    filename = _upload(client, headers, pid)
    payload = _analysis_payload(filename)
    payload.update(patch)

    resp = client.post(
        f"/api/projects/{pid}/analyses/survey",
        json=payload,
        headers=headers,
    )

    assert resp.status_code == 422
    assert expected_message in json.dumps(resp.json(), ensure_ascii=False)
    assert client.get(
        f"/api/projects/{pid}/deliverables", headers=headers
    ).json() == []


def test_survey_analysis_xls_upload_returns_422_not_500(client):
    # .xls（旧版 Excel/问卷星默认导出格式）不在后缀白名单（仅 .xlsx/.csv）内，
    # _load_dataframe 必须在触碰 pandas 读取逻辑之前就确定性地拒绝，而不是依赖
    # pd.read_csv 对二进制内容“大概率失败”这种不确定行为。
    headers = auth_headers(client)
    pid = _create_project(client, headers)
    filename = "survey.xls"
    # 真实 .xls 是 OLE2 复合文档，以该文件头开始；无需真正可解析，只需触发读取失败路径。
    xls_bytes = b"\xd0\xcf\x11\xe0\xa1\xb1\x1a\xe1" + b"\x00" * 64
    resp = client.post(
        f"/api/projects/{pid}/files",
        files={"file": (filename, io.BytesIO(xls_bytes), "application/vnd.ms-excel")},
        headers=headers,
    )
    assert resp.status_code == 201

    resp = client.post(
        f"/api/projects/{pid}/analyses/survey",
        json=_analysis_payload(filename),
        headers=headers,
    )

    assert resp.status_code == 422
    assert resp.json()["detail"] == "仅支持 .xlsx 与 .csv 文件"


def test_survey_analysis_corrupt_xlsx_upload_returns_422_parse_error(client):
    # 后缀通过白名单（.xlsx）但内容本身损坏：pd.read_excel 触发的是非 ValueError
    # 异常（zipfile.BadZipFile），须验证 chain.py 的 `except Exception → raise
    # ValueError("无法解析数据文件")` 分支被实际覆盖，而不是仅靠后缀白名单分支通过。
    headers = auth_headers(client)
    pid = _create_project(client, headers)
    filename = "bad.xlsx"
    bad_xlsx_bytes = b"PK\x03\x04" + b"\x00" * 200
    resp = client.post(
        f"/api/projects/{pid}/files",
        files={
            "file": (
                filename,
                io.BytesIO(bad_xlsx_bytes),
                "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
            )
        },
        headers=headers,
    )
    assert resp.status_code == 201

    resp = client.post(
        f"/api/projects/{pid}/analyses/survey",
        json=_analysis_payload(filename),
        headers=headers,
    )

    assert resp.status_code == 422
    assert resp.json()["detail"] == "无法解析数据文件"


def test_survey_analysis_empty_csv_upload_returns_422_parse_error(client):
    # 空文件（0 字节）触发 pandas.errors.EmptyDataError（"No columns to parse
    # from file"），是 ValueError 的子类：在旧实现下会被 run_survey_analysis 的
    # `except ValueError: raise` 原样放行，绕过中文翻译分支，直接把英文库内部
    # 消息经 routers/analyses.py 的 detail=str(exc) 暴露给前端。必须与损坏 .xlsx
    # 用例得到同一句中文文案。
    headers = auth_headers(client)
    pid = _create_project(client, headers)
    filename = "empty.csv"
    resp = client.post(
        f"/api/projects/{pid}/files",
        files={"file": (filename, io.BytesIO(b""), "text/csv")},
        headers=headers,
    )
    assert resp.status_code == 201

    resp = client.post(
        f"/api/projects/{pid}/analyses/survey",
        json=_analysis_payload(filename),
        headers=headers,
    )

    assert resp.status_code == 422
    assert resp.json()["detail"] == "无法解析数据文件"


def test_survey_analysis_binary_disguised_as_csv_returns_422_parse_error(client):
    # 把二进制内容（此处借用真实 .xls 的 OLE2 文件头）改名为 .csv 上传：
    # utf-8-sig 解码失败触发 UnicodeDecodeError，回退到 gbk 解码同样失败——两层
    # 都抛的是 UnicodeDecodeError（ValueError 子类），必须统一落中文文案，不能
    # 把 "'gbk' codec can't decode byte ..." 这类英文库内部消息透传给前端。
    headers = auth_headers(client)
    pid = _create_project(client, headers)
    filename = "fake.csv"
    binary_bytes = b"\xd0\xcf\x11\xe0\xa1\xb1\x1a\xe1" + b"\x00" * 64
    resp = client.post(
        f"/api/projects/{pid}/files",
        files={"file": (filename, io.BytesIO(binary_bytes), "text/csv")},
        headers=headers,
    )
    assert resp.status_code == 201

    resp = client.post(
        f"/api/projects/{pid}/analyses/survey",
        json=_analysis_payload(filename),
        headers=headers,
    )

    assert resp.status_code == 422
    assert resp.json()["detail"] == "无法解析数据文件"


def test_survey_analysis_unclosed_quote_csv_returns_422_parse_error(client):
    # 引号未闭合的 csv 触发 pandas.errors.ParserError（"Error tokenizing
    # data..."），同样是 ValueError 子类，必须统一落中文文案。
    headers = auth_headers(client)
    pid = _create_project(client, headers)
    filename = "unclosed_quote.csv"
    bad_csv = b'q1,q2\n"1,2\n3,4\n'
    resp = client.post(
        f"/api/projects/{pid}/files",
        files={"file": (filename, io.BytesIO(bad_csv), "text/csv")},
        headers=headers,
    )
    assert resp.status_code == 201

    resp = client.post(
        f"/api/projects/{pid}/analyses/survey",
        json=_analysis_payload(filename),
        headers=headers,
    )

    assert resp.status_code == 422
    assert resp.json()["detail"] == "无法解析数据文件"


def test_survey_analysis_zero_byte_xlsx_upload_returns_422_parse_error(client):
    # 0 字节 .xlsx（截断/失败上传的常见真实场景）：pd.read_excel 对空字节流抛出的
    # 是裸 ValueError("Excel file format cannot be determined, you must specify
    # an engine manually.")——不属于 (UnicodeDecodeError, ParserError,
    # EmptyDataError) 任何一个子类，若 _load_dataframe 仍靠枚举子类兜底，这个
    # 裸 ValueError 会逃出 _load_dataframe，被 run_survey_analysis 的
    # `except ValueError: raise` 原样放行，经 routers/analyses.py 的
    # detail=str(exc) 把英文库内部消息直接暴露给前端。
    headers = auth_headers(client)
    pid = _create_project(client, headers)
    filename = "empty.xlsx"
    resp = client.post(
        f"/api/projects/{pid}/files",
        files={
            "file": (
                filename,
                io.BytesIO(b""),
                "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
            )
        },
        headers=headers,
    )
    assert resp.status_code == 201

    resp = client.post(
        f"/api/projects/{pid}/analyses/survey",
        json=_analysis_payload(filename),
        headers=headers,
    )

    assert resp.status_code == 422
    assert resp.json()["detail"] == "无法解析数据文件"


def test_survey_analysis_plaintext_disguised_as_xlsx_returns_422_parse_error(client):
    # 纯文本/csv 内容改名为 .xlsx 上传：同样触发 pd.read_excel 的裸
    # ValueError("Excel file format cannot be determined, ...")，与 0 字节场景
    # 是同一个逃逸路径的两种常见用户误操作复现，必须落同一句中文文案。
    headers = auth_headers(client)
    pid = _create_project(client, headers)
    filename = "renamed.xlsx"
    plaintext_bytes = b"q1,q2\n1,2\n3,4\n"
    resp = client.post(
        f"/api/projects/{pid}/files",
        files={
            "file": (
                filename,
                io.BytesIO(plaintext_bytes),
                "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
            )
        },
        headers=headers,
    )
    assert resp.status_code == 201

    resp = client.post(
        f"/api/projects/{pid}/analyses/survey",
        json=_analysis_payload(filename),
        headers=headers,
    )

    assert resp.status_code == 422
    assert resp.json()["detail"] == "无法解析数据文件"


def _sparse_likert_csv_bytes() -> bytes:
    # q1/q2 几乎全为空（仅 2 行同时非空 <3），触发 cronbach_alpha 内部 ValueError；
    # x1/x2/grp/y 完全填充，保证其余步骤（描述统计/差异检验/相关/回归）能正常完成，
    # 用于验证链路单步异常不中断、只记入 warnings。
    rng = np.random.default_rng(7)
    n = 30
    q1 = np.full(n, np.nan)
    q2 = np.full(n, np.nan)
    q1[:2] = [1.0, 2.0]
    q2[:2] = [1.5, 2.5]
    df = pd.DataFrame(
        {
            "q1": q1,
            "q2": q2,
            "x1": rng.normal(0, 1, n),
            "x2": rng.normal(0, 1, n),
            "grp": rng.integers(0, 2, n),
        }
    )
    df["y"] = 2 * df["x1"] + rng.normal(0, 1, n)
    buf = io.StringIO()
    df.to_csv(buf, index=False)
    return buf.getvalue().encode("utf-8-sig")


def test_survey_analysis_step_failure_recorded_as_warning_without_aborting_chain(client):
    headers = auth_headers(client)
    pid = _create_project(client, headers)
    filename = "sparse.csv"
    resp = client.post(
        f"/api/projects/{pid}/files",
        files={"file": (filename, io.BytesIO(_sparse_likert_csv_bytes()), "text/csv")},
        headers=headers,
    )
    assert resp.status_code == 201

    payload = {
        "filename": filename,
        "title": "问卷数据分析报告",
        "likert_items": ["q1", "q2"],
        "dv": "y",
        "ivs": ["x1", "x2"],
        "group_cols": ["grp"],
    }
    resp = client.post(f"/api/projects/{pid}/analyses/survey", json=payload, headers=headers)

    assert resp.status_code == 200
    body = resp.json()
    # 信度分析这一步失败，但不应中断链路：既没有 alpha 字段，也没有整体报错。
    assert "alpha" not in body["summary"]
    assert any("信度分析" in w for w in body["warnings"])
    # 其余步骤照常完成。
    assert "regression" in body["summary"]
    assert "group_tests" in body["summary"]
    assert body["deliverable"]["version"] == 1

    did = body["deliverable"]["id"]
    # α 无法计算的三种失败场景之一（记录不足：q1/q2 有效记录数 <3）——报告里
    # "信度分析"整节不能因为 cronbach_alpha 抛异常就从文档里消失，必须仍有
    # 分节标题及"无法计算"说明，只看 docx 的读者才知道信度分析被请求过。
    doc = _download_docx(client, headers, pid, did)
    _assert_alpha_unavailable_in_report(doc)


def test_survey_analysis_step_warnings_are_stable_chinese_without_exception_text(
    client, monkeypatch
):
    from app.engine.survey import stats as survey_stats

    def _boom(*args, **kwargs):
        raise RuntimeError("third-party English secret-value=42")

    for name in (
        "profile",
        "cronbach_alpha",
        "descriptives",
        "group_test",
        "correlations",
        "ols_regression",
    ):
        monkeypatch.setattr(survey_stats, name, _boom)

    headers = auth_headers(client)
    pid = _create_project(client, headers)
    filename = _upload(client, headers, pid)

    resp = client.post(
        f"/api/projects/{pid}/analyses/survey",
        json=_analysis_payload(filename),
        headers=headers,
    )

    assert resp.status_code == 200
    assert resp.json()["warnings"] == [
        "样本概况无法计算",
        "信度分析无法计算",
        "描述性统计无法计算",
        "差异检验[gender]无法计算",
        "相关分析无法计算",
        "回归分析无法计算",
    ]
    assert "third-party" not in resp.text
    assert "secret-value" not in resp.text


def _inf_likert_csv_bytes() -> bytes:
    # q1 中混入一个 inf：cronbach_alpha 内部不会因此抛异常（total_var/方差运算
    # 静默产出 nan），chain.py 用 _safe_float 把这个 nan 归一为 None——但归一
    # 本身不等于"这一步没出问题"，若不额外记一条 warning，前端只会看到
    # alpha=null，却拿不到任何解释，和 cronbach_alpha 抛异常时（会记
    # "信度分析：..."）的用户体验不一致。
    rng = np.random.default_rng(11)
    n = 30
    q1 = rng.integers(1, 6, n).astype(float)
    q1[5] = np.inf
    q2 = rng.integers(1, 6, n).astype(float)
    df = pd.DataFrame(
        {
            "q1": q1,
            "q2": q2,
            "x1": rng.normal(0, 1, n),
            "x2": rng.normal(0, 1, n),
            "grp": rng.integers(0, 2, n),
        }
    )
    df["y"] = 2 * df["x1"] + rng.normal(0, 1, n)
    buf = io.StringIO()
    df.to_csv(buf, index=False)
    return buf.getvalue().encode("utf-8-sig")


def test_survey_analysis_alpha_non_finite_records_warning(client):
    headers = auth_headers(client)
    pid = _create_project(client, headers)
    filename = "inf_likert.csv"
    resp = client.post(
        f"/api/projects/{pid}/files",
        files={"file": (filename, io.BytesIO(_inf_likert_csv_bytes()), "text/csv")},
        headers=headers,
    )
    assert resp.status_code == 201

    payload = {
        "filename": filename,
        "title": "问卷数据分析报告",
        "likert_items": ["q1", "q2"],
        "dv": "y",
        "ivs": ["x1", "x2"],
        "group_cols": ["grp"],
    }
    resp = client.post(f"/api/projects/{pid}/analyses/survey", json=payload, headers=headers)

    assert resp.status_code == 200
    body = resp.json()
    # alpha 被归一为 None（而不是异常中断），但必须有对应的 warnings 说明，
    # 不能让前端只看到 alpha=null 却毫无解释。
    assert body["summary"]["alpha"] is None
    assert any("信度分析" in w for w in body["warnings"])

    # α 无法计算的三种失败场景之一（含 inf：未抛异常但结果非有限）——报告表现
    # 须与"记录不足"/"方差退化"两种抛异常的场景一致，都要有"信度分析"分节
    # 及"无法计算"说明。
    did = body["deliverable"]["id"]
    doc = _download_docx(client, headers, pid, did)
    _assert_alpha_unavailable_in_report(doc)


def test_survey_analysis_title_with_control_char_returns_200_not_422(client):
    # title 是请求体里用户直接可控的普通 JSON 字段（无需构造畸形文件即可触发）。
    # 0x0B/0x0C 是 Excel/问卷星导出题干里常见的脏字符；python-docx 写入时若不
    # 清洗会抛 ValueError("All strings must be XML compatible: ...")，被
    # routers/analyses.py 的 `except ValueError` 误判为 422 参数错误，把英文库
    # 内部消息泄漏给前端。清洗后应正常 200 成功，交付物照常可下载。
    headers = auth_headers(client)
    pid = _create_project(client, headers)
    filename = _upload(client, headers, pid)

    payload = _analysis_payload(filename)
    payload["title"] = "报告\x0b标题\x0c含控制字符"

    resp = client.post(f"/api/projects/{pid}/analyses/survey", json=payload, headers=headers)

    assert resp.status_code == 200
    body = resp.json()
    did = body["deliverable"]["id"]
    dl = client.get(f"/api/projects/{pid}/deliverables/{did}/download", headers=headers)
    assert dl.status_code == 200
    assert dl.content[:2] == b"PK"


def _control_char_column_csv_bytes() -> bytes:
    # 列名本身含控制字符（0x0B）：stats.profile 会把全部列名写进报告表格
    # （_add_profile_section），若 report.py 不清洗，同样会在 build_survey_report
    # 阶段抛 ValueError，被误判为 422。
    rng = np.random.default_rng(13)
    n = 30
    df = pd.DataFrame(
        {
            "q1\x0b": rng.integers(1, 6, n).astype(float),
            "q2": rng.integers(1, 6, n).astype(float),
            "x1": rng.normal(0, 1, n),
            "grp": rng.integers(0, 2, n),
        }
    )
    df["y"] = 2 * df["x1"] + rng.normal(0, 1, n)
    buf = io.StringIO()
    df.to_csv(buf, index=False)
    return buf.getvalue().encode("utf-8-sig")


def test_survey_analysis_column_name_with_control_char_returns_200(client):
    headers = auth_headers(client)
    pid = _create_project(client, headers)
    filename = "control_col.csv"
    resp = client.post(
        f"/api/projects/{pid}/files",
        files={"file": (filename, io.BytesIO(_control_char_column_csv_bytes()), "text/csv")},
        headers=headers,
    )
    assert resp.status_code == 201

    payload = {
        "filename": filename,
        "title": "问卷数据分析报告",
        "likert_items": [],
        "dv": "y",
        "ivs": ["x1"],
        "group_cols": ["grp"],
    }
    resp = client.post(f"/api/projects/{pid}/analyses/survey", json=payload, headers=headers)

    assert resp.status_code == 200


def _degenerate_variance_csv_bytes() -> bytes:
    # q1/q2 均为常量列：条目总分方差完全退化（total_var==0），Cronbach's α
    # 数学上未定义。cronbach_alpha 必须抛 ValueError 而不是静默返回 0.0，
    # 否则 chain.py 既不会把它记进 warnings，报告也会写出"信度偏低"这种
    # 把未定义场景当成有结论的假陈述。
    rng = np.random.default_rng(17)
    n = 30
    df = pd.DataFrame(
        {
            "q1": [3.0] * n,
            "q2": [3.0] * n,
            "x1": rng.normal(0, 1, n),
            "x2": rng.normal(0, 1, n),
            "grp": rng.integers(0, 2, n),
        }
    )
    df["y"] = 2 * df["x1"] + rng.normal(0, 1, n)
    buf = io.StringIO()
    df.to_csv(buf, index=False)
    return buf.getvalue().encode("utf-8-sig")


def test_survey_analysis_degenerate_variance_alpha_recorded_as_warning_not_zero(client):
    headers = auth_headers(client)
    pid = _create_project(client, headers)
    filename = "degenerate.csv"
    resp = client.post(
        f"/api/projects/{pid}/files",
        files={"file": (filename, io.BytesIO(_degenerate_variance_csv_bytes()), "text/csv")},
        headers=headers,
    )
    assert resp.status_code == 201

    payload = {
        "filename": filename,
        "title": "问卷数据分析报告",
        "likert_items": ["q1", "q2"],
        "dv": "y",
        "ivs": ["x1", "x2"],
        "group_cols": ["grp"],
    }
    resp = client.post(f"/api/projects/{pid}/analyses/survey", json=payload, headers=headers)

    assert resp.status_code == 200
    body = resp.json()
    assert "alpha" not in body["summary"]
    assert any("信度" in w for w in body["warnings"])

    # α 无法计算的三种失败场景之一（方差退化：total_var==0）——报告表现须与
    # "记录不足"/"含 inf" 两种场景一致。
    did = body["deliverable"]["id"]
    doc = _download_docx(client, headers, pid, did)
    _assert_alpha_unavailable_in_report(doc)


def test_survey_analysis_title_with_noncharacter_returns_200_not_422(client):
    # U+FFFE 是 XML 1.0 同样禁止的非字符，但其 UTF-8 编码（EF BF BE）是合法
    # 字节序列，能正常经过 JSON 解析、pydantic 校验，只有 python-docx/lxml
    # 写入文档时才会因黑名单枚举不彻底而暴露：曾经的 _xml_safe 只清洗
    # 0x00-0x1F 控制字符，遗漏了这一类 XML 非字符。
    headers = auth_headers(client)
    pid = _create_project(client, headers)
    filename = _upload(client, headers, pid)

    payload = _analysis_payload(filename)
    payload["title"] = f"满意度报告{chr(0xFFFE)}"

    resp = client.post(f"/api/projects/{pid}/analyses/survey", json=payload, headers=headers)

    assert resp.status_code == 200
    body = resp.json()
    did = body["deliverable"]["id"]
    dl = client.get(f"/api/projects/{pid}/deliverables/{did}/download", headers=headers)
    assert dl.status_code == 200
    assert dl.content[:2] == b"PK"


def test_survey_analysis_title_with_lone_surrogate_returns_200_not_422(client):
    # 孤立代理 U+D800-U+DFFF：用户在前端粘贴半个 emoji，浏览器按 ES2019 规则
    # 转义发出请求体。UnicodeEncodeError 是 ValueError 子类，若 _xml_safe 不
    # 覆盖这一类字符，会在 doc.save() 序列化阶段抛出，被 routers/analyses.py
    # 的 `except ValueError` 误判为 422 参数错误，把英文库内部消息（"'utf-8'
    # codec can't encode character ...: surrogates not allowed"）泄漏给前端。
    headers = auth_headers(client)
    pid = _create_project(client, headers)
    filename = _upload(client, headers, pid)

    payload = _analysis_payload(filename)
    payload["title"] = "\ud83d满意度报告"

    resp = _post_json_with_lone_surrogate(
        client, f"/api/projects/{pid}/analyses/survey", payload, headers
    )

    assert resp.status_code == 200
    body = resp.json()
    did = body["deliverable"]["id"]
    dl = client.get(f"/api/projects/{pid}/deliverables/{did}/download", headers=headers)
    assert dl.status_code == 200
    assert dl.content[:2] == b"PK"


def _noncharacter_column_csv_bytes() -> bytes:
    # 列名本身含非字符 U+FFFE：合法 UTF-8 字节序列，能正常通过 read_csv、
    # 后缀白名单、缺失列检查，到报告生成阶段才会因 python-docx/lxml 拒绝
    # 非字符而暴露。
    rng = np.random.default_rng(19)
    n = 30
    col = f"q1{chr(0xFFFE)}"
    df = pd.DataFrame(
        {
            col: rng.integers(1, 6, n).astype(float),
            "q2": rng.integers(1, 6, n).astype(float),
            "x1": rng.normal(0, 1, n),
            "grp": rng.integers(0, 2, n),
        }
    )
    df["y"] = 2 * df["x1"] + rng.normal(0, 1, n)
    buf = io.StringIO()
    df.to_csv(buf, index=False)
    return buf.getvalue().encode("utf-8-sig")


def test_survey_analysis_column_name_with_noncharacter_returns_200(client):
    headers = auth_headers(client)
    pid = _create_project(client, headers)
    filename = "noncharacter_col.csv"
    resp = client.post(
        f"/api/projects/{pid}/files",
        files={"file": (filename, io.BytesIO(_noncharacter_column_csv_bytes()), "text/csv")},
        headers=headers,
    )
    assert resp.status_code == 201

    payload = {
        "filename": filename,
        "title": "问卷数据分析报告",
        "likert_items": [],
        "dv": "y",
        "ivs": ["x1"],
        "group_cols": ["grp"],
    }
    resp = client.post(f"/api/projects/{pid}/analyses/survey", json=payload, headers=headers)

    assert resp.status_code == 200


def test_survey_analysis_report_generation_failure_returns_generic_chinese_500(
    client, monkeypatch
):
    # 报告写盘失败是服务端内部故障，不得伪装成用户输入 422，也不得泄漏磁盘细节。
    import docx.document

    def _boom(self, *args, **kwargs):
        raise OSError("disk full (simulated)")

    # docx.Document 是返回 docx.document.Document 实例的工厂函数，不是类本身
    # （其上没有 save 属性）；真正定义 .save() 的类是 docx.document.Document。
    monkeypatch.setattr(docx.document.Document, "save", _boom)

    headers = auth_headers(client)
    pid = _create_project(client, headers)
    filename = _upload(client, headers, pid)

    resp = client.post(
        f"/api/projects/{pid}/analyses/survey", json=_analysis_payload(filename), headers=headers
    )

    assert resp.status_code == 500
    assert resp.json()["detail"] == "服务器内部错误，请稍后重试"
    assert "disk full" not in resp.text


def test_survey_analysis_source_permission_failure_returns_generic_500(
    client, monkeypatch
):
    from pathlib import Path

    headers = auth_headers(client)
    pid = _create_project(client, headers)
    filename = _upload(client, headers, pid)

    def _denied(self):
        raise PermissionError("private storage path")

    monkeypatch.setattr(Path, "read_bytes", _denied)

    resp = client.post(
        f"/api/projects/{pid}/analyses/survey",
        json=_analysis_payload(filename),
        headers=headers,
    )

    assert resp.status_code == 500
    assert resp.json()["detail"] == "服务器内部错误，请稍后重试"
    assert "private storage path" not in resp.text


def test_survey_analysis_parser_memory_exhaustion_returns_generic_503(
    client, monkeypatch
):
    headers = auth_headers(client)
    pid = _create_project(client, headers)
    filename = _upload(client, headers, pid)

    def _out_of_memory(*args, **kwargs):
        raise MemoryError("allocator internals")

    monkeypatch.setattr(pd, "read_csv", _out_of_memory)

    resp = client.post(
        f"/api/projects/{pid}/analyses/survey",
        json=_analysis_payload(filename),
        headers=headers,
    )

    assert resp.status_code == 503
    assert resp.json()["detail"] == "服务暂时不可用，请稍后重试"
    assert "allocator internals" not in resp.text


def test_survey_analysis_other_users_project_404(client):
    headers_a = auth_headers(client, email="a@test.com")
    headers_b = auth_headers(client, email="b@test.com")
    pid = _create_project(client, headers_a)
    filename = _upload(client, headers_a, pid)

    resp = client.post(
        f"/api/projects/{pid}/analyses/survey",
        json=_analysis_payload(filename),
        headers=headers_b,
    )

    assert resp.status_code == 404
