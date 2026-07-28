from sqlalchemy import create_engine, inspect, text
from sqlalchemy.orm import DeclarativeBase, sessionmaker
from sqlalchemy.pool import StaticPool

from app.core.config import settings


class Base(DeclarativeBase):
    pass


def make_engine(url: str | None = None):
    url = url or settings.database_url
    kwargs: dict = {}
    if url.startswith("sqlite"):
        kwargs["connect_args"] = {"check_same_thread": False}
        if url in ("sqlite://", "sqlite:///:memory:"):
            # 测试用内存库：所有会话共享同一连接
            kwargs["poolclass"] = StaticPool
    return create_engine(url, **kwargs)


engine = make_engine()
SessionLocal = sessionmaker(bind=engine, autoflush=False, expire_on_commit=False)


def ensure_deliverable_version_uniqueness(target_engine) -> None:
    """为旧 SQLite 库幂等补齐交付物版本唯一索引，并无损重编号历史重复行。"""
    if target_engine.dialect.name != "sqlite":
        return

    with target_engine.begin() as conn:
        inspector = inspect(conn)
        if "deliverable_versions" not in inspector.get_table_names():
            return

        target_columns = {"project_id", "kind", "version"}
        unique_shapes = {
            frozenset(item.get("column_names") or ())
            for item in inspector.get_unique_constraints("deliverable_versions")
        }
        unique_shapes.update(
            frozenset(item.get("column_names") or ())
            for item in inspector.get_indexes("deliverable_versions")
            if item.get("unique")
        )
        if frozenset(target_columns) in unique_shapes:
            return

        rows = conn.execute(
            text(
                """
                SELECT id, project_id, kind, version
                FROM deliverable_versions
                ORDER BY project_id, kind, version, id
                """
            )
        ).mappings()
        used_by_scope: dict[tuple[int, str], set[int]] = {}
        next_by_scope: dict[tuple[int, str], int] = {}
        for row in rows:
            scope = (row["project_id"], row["kind"])
            used = used_by_scope.setdefault(scope, set())
            next_by_scope.setdefault(scope, row["version"])
            if row["version"] not in used:
                used.add(row["version"])
                next_by_scope[scope] = max(next_by_scope[scope], row["version"])
                continue
            candidate = next_by_scope[scope] + 1
            while candidate in used:
                candidate += 1
            conn.execute(
                text("UPDATE deliverable_versions SET version = :version WHERE id = :id"),
                {"version": candidate, "id": row["id"]},
            )
            used.add(candidate)
            next_by_scope[scope] = candidate

        conn.exec_driver_sql(
            """
            CREATE UNIQUE INDEX IF NOT EXISTS uq_deliverable_project_kind_version
            ON deliverable_versions (project_id, kind, version)
            """
        )


def get_db():
    db = SessionLocal()
    try:
        yield db
    finally:
        db.close()
