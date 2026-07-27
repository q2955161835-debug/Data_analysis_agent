"""第六轮复审 C1/I3 修复验证：main.py 的响应渲染阶段防线，以及 pydantic 校验
错误处理器的凭据脱敏。

C1（实测确认过的三个触发器，均在"HEAD=1250f53"上复现为裸 500——不是合法 JSON
body，是纯文本 "Internal Server Error"）：
1. 请求体里的 JSON 字面量 NaN/Infinity/-Infinity：Python 的 json.loads 默认经
   parse_constant 接受这些非标准扩展 token（Starlette Request.json() 走的正是
   它），校验失败后 input 字段变成 float('nan')/inf，走到
   SafeJSONResponse.render 的 json.dumps(allow_nan=False) 直接抛 ValueError。
2. 超大数字 1e400——完全合法的标准 JSON，无需任何非标准语法，json.loads('1e400')
   直接得 inf，同上路径崩溃。
3. 深嵌套 JSON（约 2000 层）——json.loads 本身能解析（C 加速器），但
   jsonable_encoder(exc.errors()) 处理时纯 Python 递归 RecursionError。

allow_nan=False 是上一轮修复引入的，本身就是触发器之一；现改为在 render() 里
主动把非有限 float 归一为 null（与 pydantic 默认序列化语义一致），并给整个
render() 加 try/except 兜底，做到"响应渲染阶段永不因序列化问题抛异常"。

I3：password/api_key 校验失败时，pydantic 默认把用户提交的原始明文塞进
exc.errors() 的 input 字段回显。更隐蔽的一种情形：同一请求体里若有另一个必填
字段缺失（如 ModelConfigIn.provider），pydantic 对那条"缺失字段"错误报告的
input 是整个父级 dict（因为该错误压根不是针对某个具体字段值，而是"这个对象缺了
一个键"），这个父级 dict 里仍然完整包含 api_key 原文——只检查当前错误条目自己
的 loc 是否等于 "api_key" 是不够的，必须递归扫描 input 结构本身。
"""

import pytest

from tests.test_auth import auth_headers


def _post_raw_json(client, url, raw_body: bytes, headers=None):
    """绕开 httpx 的 json= 参数，直接发送我们精确控制的请求体字节——需要构造
    NaN/Infinity 字面量和 1e400 这种 Python dict 无法原生构造、但合法 JSON
    文本层面能表达（或 Python json 模块作为非标准扩展能解析）的内容。"""
    hdrs = {"Content-Type": "application/json"}
    if headers:
        hdrs.update(headers)
    return client.post(url, content=raw_body, headers=hdrs)


@pytest.mark.parametrize(
    "raw_body,label",
    [
        (b'{"name": NaN, "business_line": "survey"}', "nan-literal"),
        (b'{"name": Infinity, "business_line": "survey"}', "infinity-literal"),
        (b'{"name": -Infinity, "business_line": "survey"}', "neg-infinity-literal"),
        (b'{"name": 1e400, "business_line": "survey"}', "huge-number-1e400-becomes-inf"),
    ],
)
def test_nan_and_out_of_range_number_literals_return_422_not_500(client, raw_body, label):
    headers = auth_headers(client)

    resp = _post_raw_json(client, "/api/projects", raw_body, headers)

    assert resp.status_code != 500, f"{label}: got 500, body={resp.content!r}"
    assert resp.status_code == 422
    body = resp.json()  # 必须是能被解析的合法 JSON，不抛异常
    assert "detail" in body


def test_deeply_nested_json_body_returns_422_not_500_not_recursion_error(client):
    headers = auth_headers(client)
    nested = "1"
    for _ in range(2000):
        nested = f"[{nested}]"
    raw_body = ('{"name": %s, "business_line": "survey"}' % nested).encode()

    resp = _post_raw_json(client, "/api/projects", raw_body, headers)

    assert resp.status_code != 500, f"got 500, body={resp.content!r}"
    assert resp.status_code == 422
    body = resp.json()
    assert "detail" in body


def test_register_password_too_short_does_not_echo_password_in_body(client):
    resp = client.post(
        "/api/auth/register", json={"email": "hide-pw@test.com", "password": "short1"}
    )

    assert resp.status_code == 422
    assert "short1" not in resp.text
    detail = resp.json()["detail"]
    pw_errors = [e for e in detail if e["loc"][-1] == "password"]
    assert pw_errors and pw_errors[0]["input"] != "short1"


def test_model_config_invalid_api_key_type_does_not_echo_key_in_body(client):
    headers = auth_headers(client)
    secret = "sk-super-secret-value-should-not-leak"
    # api_key 类型错误（应为 str，传数组）触发的错误条目自己的 loc 就是
    # ["body", "api_key"]——覆盖"当前条目直接命中敏感字段"这条最简单路径。
    resp = client.put(
        "/api/me/model-config/service",
        json={"provider": "openai", "model": "gpt-4", "api_key": [secret]},
        headers=headers,
    )

    assert resp.status_code == 422
    assert secret not in resp.text


def test_model_config_missing_sibling_field_does_not_leak_api_key_from_parent_input(client):
    headers = auth_headers(client)
    secret = "sk-super-secret-value-should-not-leak"
    # 故意不传必填的 provider：pydantic 报 "missing" 错误，其 input 是整个父级
    # dict（含 api_key 原文），loc 只是 ["body", "provider"]——验证脱敏逻辑
    # 递归扫描了 input 内部，而不是只看当前错误条目自己的 loc。
    resp = client.put(
        "/api/me/model-config/service",
        json={"model": "gpt-4", "api_key": secret},
        headers=headers,
    )

    assert resp.status_code == 422
    assert secret not in resp.text
