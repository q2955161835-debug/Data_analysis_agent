from pathlib import Path

from fastapi import FastAPI


def create_app() -> FastAPI:
    # 导入模型以注册全部表（models/__init__.py 汇总导出）
    import app.models  # noqa: F401
    from app.core.db import Base, SessionLocal, engine
    # from app.seed import seed_plans   ← 本组保持注释，G2 解开

    Path("data").mkdir(exist_ok=True)
    Base.metadata.create_all(engine)
    # with SessionLocal() as db: seed_plans(db)   ← 本组保持注释

    application = FastAPI(title="DA Agent Server")

    @application.get("/api/health")
    def health() -> dict:
        return {"status": "ok"}

    # from app.routers import auth, me, projects   ← 本组保持注释，G3-G5 逐个解开
    # application.include_router(...)
    return application


app = create_app()
