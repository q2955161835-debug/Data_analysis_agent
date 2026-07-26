from pathlib import Path

from fastapi import FastAPI


def create_app() -> FastAPI:
    # 导入模型以注册全部表（models/__init__.py 汇总导出）
    import app.models  # noqa: F401
    from app.core.db import Base, SessionLocal, engine
    from app.seed import seed_plans

    Path("data").mkdir(exist_ok=True)
    Base.metadata.create_all(engine)
    with SessionLocal() as db:
        seed_plans(db)

    application = FastAPI(title="DA Agent Server")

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
