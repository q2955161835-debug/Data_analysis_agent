import json
import logging
import math
from pathlib import Path

from fastapi import FastAPI, Request
from fastapi.encoders import jsonable_encoder
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from fastapi.utils import is_body_allowed_for_status_code
from fastapi.middleware.cors import CORSMiddleware
from starlette.exceptions import HTTPException as StarletteHTTPException
from starlette.responses import Response

from app.core.config import settings

logger = logging.getLogger(__name__)

# 校验错误里 loc 命中这些字段名时，回显的 input 原文会被替换掉——凭据不能进响应体
# （也不能进任何记录响应体的访问日志）。见第六轮复审 I3：POST /auth/register 密码
# 过短、ModelConfigIn.api_key 校验失败时，pydantic 默认把用户提交的原始明文塞进
# exc.errors() 的 input 字段，被 main.py 原样回显给客户端。
_SENSITIVE_FIELD_NAMES = {"password", "api_key"}
_REDACTED_PLACEHOLDER = "<已隐藏>"
_TRUNCATED_PLACEHOLDER = "<深层结构已省略>"
_MAX_JSON_SAFE_DEPTH = 20


def _json_safe(value, depth: int = 0, redact_keys: bool = False):
    """递归做一次"JSON 安全归一"：非有限 float（NaN/Infinity/-Infinity）归一为
    None（与 pydantic 默认的 ser_json_inf_nan="null" 语义一致，避免走
    json.dumps(allow_nan=False) 直接抛 ValueError）；bytes 转 repr；嵌套深度超过
    阈值时截断为占位字符串，防止 json.dumps/jsonable_encoder 在攻击者构造的深层
    结构上无限递归导致 RecursionError（第六轮复审 C1 实测：2000 层嵌套 JSON 经
    jsonable_encoder 递归 RecursionError → 裸 500；stdlib json.loads 本身能解析
    2000 层，问题出在下游递归处理，不在解析阶段）。

    本函数自身的递归深度以 _MAX_JSON_SAFE_DEPTH 为界（到界即返回占位符不再往下
    递归），因此无论输入嵌套多深，本函数调用栈都不会超过这个深度，不会被输入牵着
    递归到 RecursionError。

    redact_keys=True 时，额外递归替换 dict 中键名命中 _SENSITIVE_FIELD_NAMES 的
    值（第六轮复审 I3）——只在校验错误处理器里开启，不影响正常业务响应。"""
    if isinstance(value, float):
        if math.isnan(value) or math.isinf(value):
            return None
        return value
    if isinstance(value, dict):
        if depth >= _MAX_JSON_SAFE_DEPTH:
            return _TRUNCATED_PLACEHOLDER
        result = {}
        for k, v in value.items():
            key_str = k if isinstance(k, str) else str(k)
            if redact_keys and key_str in _SENSITIVE_FIELD_NAMES:
                result[key_str] = _REDACTED_PLACEHOLDER
            else:
                result[key_str] = _json_safe(v, depth + 1, redact_keys)
        return result
    if isinstance(value, (list, tuple)):
        if depth >= _MAX_JSON_SAFE_DEPTH:
            return _TRUNCATED_PLACEHOLDER
        return [_json_safe(v, depth + 1, redact_keys) for v in value]
    if isinstance(value, bytes):
        return repr(value)
    return value


def _sanitize_validation_errors(errors: list) -> list:
    """pydantic 校验失败的 exc.errors() 原样回显用户未清洗输入，在交给
    jsonable_encoder/json.dumps 之前先过一遍：
    - 若当前错误条目自己的 loc 直接指向敏感字段（如 loc=["body","password"]，
      input 就是密码原文这个标量），input 整个替换为占位符；
    - 否则递归用 _json_safe(..., redact_keys=True) 处理 input：不能只看当前
      错误条目自己的 loc——实测 ModelConfigIn 缺失 provider 字段时，pydantic
      对 "missing" 错误类型报告的 input 是整个父级 dict（{"model":...,
      "api_key": "真实密钥原文", ...}），loc 只是 ["body","provider"]，字面
      不含 "api_key"，但 input 里嵌套着凭据原文，同样要脱敏；同时顺带归一非
      有限 float、截断深层结构；
    - ctx 同样过 _json_safe（不开 redact_keys：ctx 通常是 min_length 等约束
      数值，但深度/非有限 float 仍需兜底）。"""
    sanitized = []
    for err in errors:
        item = dict(err)
        loc = item.get("loc") or ()
        is_sensitive_leaf = any(str(part) in _SENSITIVE_FIELD_NAMES for part in loc)
        if "input" in item:
            if is_sensitive_leaf:
                item["input"] = _REDACTED_PLACEHOLDER
            else:
                item["input"] = _json_safe(item["input"], redact_keys=True)
        if isinstance(item.get("ctx"), dict):
            item["ctx"] = _json_safe(item["ctx"], redact_keys=True)
        sanitized.append(item)
    return sanitized


class SafeJSONResponse(JSONResponse):
    """响应渲染阶段的最后一道防线（输出侧兜底，对应 schemas.py 的 SafeText 输入侧
    清洗）。

    第五轮复审实测出的出口：chain.py 缺失列错误消息把未清洗的用户输入（列名）拼进
    `raise ValueError(...)`，经 routers/analyses.py 转成 HTTPException(422,
    detail=str(exc))；若这个 detail 里含孤立代理（U+D800-U+DFFF），默认
    JSONResponse.render 在 json.dumps(...).encode("utf-8") 这一步会抛
    UnicodeEncodeError——发生在路由已经正常返回 422 之后的响应渲染阶段，FastAPI
    找不到匹配的异常处理器兜底，最终变成裸 "Internal Server Error" 500，状态码和
    detail 里原本要给用户的中文提示全部丢失。

    input 侧的 SafeText（schemas.py）已经把已知会流经该问题的字段提前清洗，但不能
    保证覆盖所有历史/未来路径——output 侧这道防线不依赖 input 侧是否覆盖全，
    只要求：无论 content 里混进什么问题字符，渲染阶段永不因编码问题抛异常。

    第六轮复审 C1 追加两层：
    - allow_nan=False 本身是上一轮引入的新触发器——合法 JSON 字面量 NaN/
      Infinity/-Infinity，以及完全合法、无需任何非标准语法的超大数字（如
      1e400，Python json.loads 会解析成 inf）经 exc.errors() 回显后，走到这里
      allow_nan=False 直接抛 ValueError 变裸 500。现改为渲染前用 _json_safe
      把非有限 float 主动归一成 None（与 pydantic 默认序列化语义一致），
      不再需要也不再传 allow_nan=False。
    - render() 整体加 try/except：无论 _json_safe/json.dumps 因为什么原因失败
      （包括未预料到的类型、极端输入），都降级成一个静态安全响应而不是让异常
      向上抛出——这是渲染阶段真正意义上"永不抛异常"的最后一道防线。
    """

    def render(self, content) -> bytes:
        try:
            text = json.dumps(
                _json_safe(content),
                ensure_ascii=False,
                separators=(",", ":"),
            )
            try:
                return text.encode("utf-8")
            except UnicodeEncodeError:
                # _json_safe 已经过滤了非有限 float/深层结构，这里还需要
                # errors="replace" 兜底的唯一已知场景是孤立代理码点漏过了输入侧
                # SafeText 清洗——理论上不应发生，一旦发生说明清洗链路有缺口，
                # 记警告留痕（第六轮复审 M4：此前 errors="replace" 静默替换为
                # "?"，线上永远不知道哪个字段漏了清洗）。
                logger.warning(
                    "SafeJSONResponse 渲染时替换了无法编码为 UTF-8 的码点，"
                    "可能是孤立代理漏过了输入侧 SafeText 清洗"
                )
                return text.encode("utf-8", errors="replace")
        except Exception:
            logger.error("SafeJSONResponse 渲染失败，降级为静态安全响应", exc_info=True)
            return json.dumps({"detail": "请求处理失败"}, ensure_ascii=False).encode("utf-8")


def create_app() -> FastAPI:
    # 导入模型以注册全部表（models/__init__.py 汇总导出）
    import app.models  # noqa: F401
    from app.core.db import (
        Base,
        SessionLocal,
        engine,
        ensure_deliverable_version_uniqueness,
    )
    from app.seed import seed_plans

    Path("data").mkdir(exist_ok=True)
    Base.metadata.create_all(engine)
    ensure_deliverable_version_uniqueness(engine)
    with SessionLocal() as db:
        seed_plans(db)

    # default_response_class 覆盖所有“返回 dict/response_model，由 FastAPI 自动
    # 序列化”的路由（本项目绝大多数路由都是这种）；文件下载类路由（deliverables.
    # download_deliverable 等）直接返回 FileResponse 实例，不经过 default_response_
    # class，不受影响，也不需要受影响。
    application = FastAPI(title="DA Agent Server", default_response_class=SafeJSONResponse)
    cors_origins = [origin.strip() for origin in settings.cors_origins.split(",") if origin.strip()]
    application.add_middleware(
        CORSMiddleware,
        allow_origins=cors_origins,
        allow_credentials=True,
        allow_methods=["*"],
        allow_headers=["*"],
    )

    # FastAPI 内置的异常处理器（StarletteHTTPException/RequestValidationError）
    # 是硬编码用 starlette 的 JSONResponse 渲染的，不会读 default_response_class——
    # 必须显式重新注册这两个处理器为 SafeJSONResponse 版本，否则 HTTPException(
    # detail=...) 和 pydantic 校验失败的响应仍会在渲染阶段因编码问题变成裸 500。
    # 逻辑与 fastapi.exception_handlers 的默认实现完全一致，只替换响应类。
    @application.exception_handler(StarletteHTTPException)
    async def _safe_http_exception_handler(request: Request, exc: StarletteHTTPException) -> Response:
        headers = getattr(exc, "headers", None)
        if not is_body_allowed_for_status_code(exc.status_code):
            return Response(status_code=exc.status_code, headers=headers)
        return SafeJSONResponse({"detail": exc.detail}, status_code=exc.status_code, headers=headers)

    # 全局兜底：第七轮复审新增的最后一道防线。前两道防线（input 侧 schemas.py
    # 的 SafeText/DbId 约束、output 侧 SafeJSONResponse 渲染阶段兜底）都只能
    # 覆盖"已经发现的出口"；哪怕本轮把 C1/C2 都堵上，仍不能保证不存在尚未发现
    # 的第三类出口。这个处理器不修复任何具体缺陷，只保证一旦真有异常漏网，
    # 客户端拿到的也是合法 JSON + 中文提示，而不是 Starlette 出厂的
    # text/plain "Internal Server Error"，同时服务端留一份完整堆栈供排查。
    #
    # 注册顺序不影响优先级：Starlette 按异常类型做精确到最具体基类的匹配，
    # StarletteHTTPException/RequestValidationError 各自的处理器命中时优先于
    # 这个通用 Exception 处理器，不会被这里吞掉（HTTPException 是
    # StarletteHTTPException 的子类，同样命中更具体的那个处理器）。
    #
    # 注意：FastAPI 的 TestClient 默认 raise_server_exceptions=True，会在
    # ASGI 层直接把异常重新抛给测试代码，根本不会走到这个处理器——测试这条
    # 路径必须显式传 raise_server_exceptions=False。
    @application.exception_handler(Exception)
    async def _unhandled_exception_handler(request: Request, exc: Exception) -> Response:
        logger.exception("未处理异常: %s %s", request.method, request.url.path)
        return SafeJSONResponse({"detail": "服务器内部错误，请稍后重试"}, status_code=500)

    @application.exception_handler(RequestValidationError)
    async def _safe_validation_exception_handler(
        request: Request, exc: RequestValidationError
    ) -> Response:
        # 先做 JSON 安全归一 + 敏感字段脱敏（把深度收敛到 _MAX_JSON_SAFE_DEPTH
        # 以内、非有限 float 归一为 None、password/api_key 的 input 替换为占位
        # 符），再交给 jsonable_encoder 处理 pydantic ctx 里可能出现的日期等特殊
        # 类型——此时数据已经是有界的浅层结构，jsonable_encoder 自身的递归不会
        # 再被攻击者构造的深层输入牵着走到 RecursionError。
        sanitized = _sanitize_validation_errors(exc.errors())
        return SafeJSONResponse(
            status_code=422, content={"detail": jsonable_encoder(sanitized)}
        )

    @application.get("/api/health")
    def health() -> dict:
        return {"status": "ok"}

    from app.routers import (
        analyses,
        admin,
        auth,
        conversations,
        deliverables,
        executions,
        files,
        me,
        model_config,
        projects,
    )

    application.include_router(auth.router, prefix="/api")
    application.include_router(me.router, prefix="/api")
    application.include_router(model_config.router, prefix="/api")
    application.include_router(projects.router, prefix="/api")
    application.include_router(conversations.router, prefix="/api")
    application.include_router(files.router, prefix="/api")
    application.include_router(executions.router, prefix="/api")
    application.include_router(deliverables.router, prefix="/api")
    application.include_router(analyses.router, prefix="/api")
    application.include_router(admin.router, prefix="/api")
    return application


app = create_app()
