import json
from pathlib import Path

from fastapi import FastAPI, Request
from fastapi.encoders import jsonable_encoder
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from fastapi.utils import is_body_allowed_for_status_code
from starlette.exceptions import HTTPException as StarletteHTTPException
from starlette.responses import Response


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
    errors="replace" 在 encode 阶段把任何无法编码的码点替换掉，而不是让整个响应
    失败；ensure_ascii=False 保留可正常显示的中文，不强制转义。
    """

    def render(self, content) -> bytes:
        text = json.dumps(
            content,
            ensure_ascii=False,
            allow_nan=False,
            separators=(",", ":"),
        )
        return text.encode("utf-8", errors="replace")


def create_app() -> FastAPI:
    # 导入模型以注册全部表（models/__init__.py 汇总导出）
    import app.models  # noqa: F401
    from app.core.db import Base, SessionLocal, engine
    from app.seed import seed_plans

    Path("data").mkdir(exist_ok=True)
    Base.metadata.create_all(engine)
    with SessionLocal() as db:
        seed_plans(db)

    # default_response_class 覆盖所有“返回 dict/response_model，由 FastAPI 自动
    # 序列化”的路由（本项目绝大多数路由都是这种）；文件下载类路由（deliverables.
    # download_deliverable 等）直接返回 FileResponse 实例，不经过 default_response_
    # class，不受影响，也不需要受影响。
    application = FastAPI(title="DA Agent Server", default_response_class=SafeJSONResponse)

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

    @application.exception_handler(RequestValidationError)
    async def _safe_validation_exception_handler(
        request: Request, exc: RequestValidationError
    ) -> Response:
        return SafeJSONResponse(
            status_code=422, content={"detail": jsonable_encoder(exc.errors())}
        )

    @application.get("/api/health")
    def health() -> dict:
        return {"status": "ok"}

    from app.routers import (
        analyses,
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
    return application


app = create_app()
