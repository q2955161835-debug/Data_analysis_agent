"""第五轮修复验证：chain.py:122 缺失列错误消息把未清洗的用户输入拼进
ValueError，经 routers/analyses.py 的 detail=str(exc) 进入 HTTPException，在
FastAPI 默认的 JSONResponse.render → json.dumps(...).encode("utf-8") 这一步遇到
孤立代理会抛 UnicodeEncodeError——发生在路由已经正常返回 422 之后的响应渲染
阶段，此前没有任何异常处理器兜底，最终变成裸 "Internal Server Error" 500。

本文件验证两道防线：
- 输入侧（schemas.SafeText）：ivs/likert_items/group_cols/dv/title/filename 等
  用户自由文本字段一入站就经 xml_safe 清洗，脏字符不会再往下游传播。
- 输出侧（main.SafeJSONResponse + 重新注册的异常处理器）：即使输入侧漏了某个
  字段/某条路径，响应渲染阶段也不会再因为编码问题变成 500——用 monkeypatch
  直接在路由内部抛出带孤立代理的异常来验证，绕开输入侧清洗单独测这道防线。

以及 SurveyAnalysisIn 之外的其他用户自由文本字段（ProjectIn.name、
ChatIn.content）同样接入了 SafeText，验证不会 500。
"""

import pytest

from tests.test_auth import auth_headers
from tests.test_survey_chain_api import (
    _analysis_payload,
    _create_project,
    _post_json_with_lone_surrogate,
    _upload,
)


@pytest.mark.parametrize("field", ["ivs", "likert_items", "group_cols", "dv"])
def test_lone_surrogate_in_field_with_nonexistent_column_returns_422_not_500(client, field):
    # 孤立代理（U+D800-U+DFFF）：用户在前端粘贴半个 emoji，浏览器按 ES2019 规则
    # 转义发出请求体，httpx 的 json= 参数本地无法发送（会本地抛
    # UnicodeEncodeError），必须走 _post_json_with_lone_surrogate 模拟真实请求。
    headers = auth_headers(client)
    pid = _create_project(client, headers)
    filename = _upload(client, headers, pid)

    payload = _analysis_payload(filename)
    dirty = "满意度\ud83d"
    if field == "dv":
        payload["dv"] = dirty
    else:
        payload[field] = [dirty]

    resp = _post_json_with_lone_surrogate(
        client, f"/api/projects/{pid}/analyses/survey", payload, headers
    )

    assert resp.status_code == 422
    detail = resp.json()["detail"]
    assert "以下列在数据中不存在" in detail
    assert "满意度" in detail
    # SafeText 必须已把孤立代理清洗掉，响应里不应再出现它的转义序列。
    assert "\ud83d" not in detail


def test_noncharacter_and_control_char_in_ivs_cleaning_to_existing_column_returns_200(client):
    # 清洗后应等于合法列名 "q1"："q1" 后面缀一个控制字符 0x0b 与一个 XML 非字符
    # U+FFFE，两者都会被 SafeText 剥掉，还原出能匹配数据列的干净列名。
    headers = auth_headers(client)
    pid = _create_project(client, headers)
    filename = _upload(client, headers, pid)

    payload = _analysis_payload(filename)
    payload["ivs"] = [f"q1\x0b{chr(0xFFFE)}", "q2"]

    resp = client.post(
        f"/api/projects/{pid}/analyses/survey", json=payload, headers=headers
    )

    assert resp.status_code == 200


def test_noncharacter_and_control_char_in_group_cols_cleaning_to_missing_column_returns_422_not_500(
    client,
):
    headers = auth_headers(client)
    pid = _create_project(client, headers)
    filename = _upload(client, headers, pid)

    payload = _analysis_payload(filename)
    payload["group_cols"] = [f"不存在的列\x0c{chr(0xFFFE)}"]

    resp = client.post(
        f"/api/projects/{pid}/analyses/survey", json=payload, headers=headers
    )

    assert resp.status_code == 422
    assert resp.json()["detail"] == "以下列在数据中不存在：不存在的列"


def test_missing_column_error_with_lone_surrogate_bypassing_input_cleaning_returns_422_not_500(
    client, monkeypatch
):
    # 输出侧兜底的独立验证：不依赖 SurveyAnalysisIn 的输入侧清洗——直接
    # monkeypatch run_survey_analysis 让它抛出一个手工构造、含孤立代理的
    # SurveyInputError（模拟"输入侧未来又漏了某个字段/某条路径"的场景），验证
    # main.py 的 SafeJSONResponse 独立生效：响应渲染阶段不会再因孤立代理抛
    # UnicodeEncodeError 变成裸 500。
    import app.routers.analyses as analyses_module
    from app.engine.survey.chain import SurveyInputError

    def _boom(db, user, project, payload):
        raise SurveyInputError("以下列在数据中不存在：满意度\ud83d")

    monkeypatch.setattr(analyses_module, "run_survey_analysis", _boom)

    headers = auth_headers(client)
    pid = _create_project(client, headers)
    filename = _upload(client, headers, pid)

    resp = client.post(
        f"/api/projects/{pid}/analyses/survey", json=_analysis_payload(filename), headers=headers
    )

    assert resp.status_code == 422
    assert resp.status_code != 500
    assert "满意度" in resp.json()["detail"]


def test_output_side_bypass_via_http_exception_directly_returns_detail_not_500(
    client, monkeypatch
):
    # 与上一条互补：直接抛 HTTPException（而不是 ValueError），确认 main.py 重新
    # 注册的 StarletteHTTPException 处理器（SafeJSONResponse 版本）本身独立生效，
    # 不依赖 routers/analyses.py 的 `except ValueError` 转换分支。
    import app.routers.analyses as analyses_module
    from fastapi import HTTPException

    def _boom(db, user, project_id):
        raise HTTPException(status_code=404, detail="项目不存在\ud83d")

    monkeypatch.setattr(analyses_module, "_owned_project", _boom)

    headers = auth_headers(client)
    resp = client.post(
        "/api/projects/999999/analyses/survey",
        json=_analysis_payload("whatever.csv"),
        headers=headers,
    )

    assert resp.status_code == 404
    assert resp.status_code != 500
    assert "项目不存在" in resp.json()["detail"]


def test_project_name_with_control_and_noncharacter_cleaned_returns_201_not_500(client):
    headers = auth_headers(client)
    dirty = f"问卷项目\x0b{chr(0xFFFE)}"
    resp = client.post(
        "/api/projects", json={"name": dirty, "business_line": "survey"}, headers=headers
    )

    assert resp.status_code == 201
    assert resp.json()["name"] == "问卷项目"


def test_project_name_with_lone_surrogate_cleaned_returns_201_not_500(client):
    headers = auth_headers(client)
    payload = {"name": "问卷项目\ud83d", "business_line": "survey"}

    resp = _post_json_with_lone_surrogate(client, "/api/projects", payload, headers)

    assert resp.status_code == 201
    assert resp.json()["name"] == "问卷项目"


def _create_conversation(client, headers, pid, mode="service"):
    resp = client.post(
        f"/api/projects/{pid}/conversations", headers=headers, json={"mode": mode}
    )
    assert resp.status_code == 201
    return resp.json()


def test_chat_content_with_control_and_noncharacter_cleaned_returns_200_not_500(client):
    headers = auth_headers(client)
    pid = _create_project(client, headers)
    conv = _create_conversation(client, headers, pid)
    cid = conv["id"]

    dirty = f"帮我分析\x0b这个数据{chr(0xFFFE)}"
    resp = client.post(
        f"/api/conversations/{cid}/messages", headers=headers, json={"content": dirty}
    )

    assert resp.status_code == 200
    body = resp.json()
    assert body["user_message"]["content"] == "帮我分析这个数据"


def test_chat_content_with_lone_surrogate_cleaned_returns_200_not_500(client):
    headers = auth_headers(client)
    pid = _create_project(client, headers)
    conv = _create_conversation(client, headers, pid)
    cid = conv["id"]

    payload = {"content": "帮我分析\ud83d这个数据"}
    resp = _post_json_with_lone_surrogate(
        client, f"/api/conversations/{cid}/messages", payload, headers
    )

    assert resp.status_code == 200
    body = resp.json()
    assert body["user_message"]["content"] == "帮我分析这个数据"
