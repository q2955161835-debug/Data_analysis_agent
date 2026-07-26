import json
import math
import threading
import time

from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy.orm import Session

from app.core.db import get_db
from app.deps import get_current_user
from app.engine.sandbox import manager
from app.models.execution import CellExecution
from app.models.project import Project
from app.models.user import User
from app.schemas import ExecuteIn, ExecutionOut
from app.services import audit, quota
from app.services.projects_fs import project_workdir

router = APIRouter(tags=["executions"])

# 同一项目的 SandboxSession 是跨请求共享的持久子进程（单条 stdin/stdout 管道）。
# sync 端点跑在 Starlette 线程池中，若不串行化，同项目并发请求会交错读写同一管道，
# 导致结果错配、误判超时并 kill 掉正在执行的另一个请求。按 project_id 分锁，
# 串行化“取会话 + 执行”整体，避免线程 A 拿到的会话被线程 B 的超时处理 kill 后复用。
_project_locks: dict[int, threading.Lock] = {}
_project_locks_guard = threading.Lock()


def _project_lock(project_id: int) -> threading.Lock:
    with _project_locks_guard:
        lock = _project_locks.get(project_id)
        if lock is None:
            lock = threading.Lock()
            _project_locks[project_id] = lock
        return lock


def _owned_project(db: Session, user: User, project_id: int) -> Project:
    project = db.query(Project).filter_by(id=project_id, user_id=user.id).first()
    if project is None:
        raise HTTPException(status_code=404, detail="项目不存在")
    return project


def _out(row: CellExecution) -> ExecutionOut:
    return ExecutionOut(
        id=row.id,
        code=row.code,
        stdout=row.stdout,
        stderr=row.stderr,
        images=json.loads(row.images),
        status=row.status,
        duration_ms=row.duration_ms,
        created_at=row.created_at,
    )


@router.post("/projects/{project_id}/executions", response_model=ExecutionOut, status_code=201)
def run_execution(
    project_id: int,
    payload: ExecuteIn,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> ExecutionOut:
    _owned_project(db, user, project_id)

    usage = quota.summary(db, user)
    if usage.sandbox_seconds_used >= usage.sandbox_seconds_budget:
        raise HTTPException(status_code=402, detail="本月沙箱配额不足")

    with _project_lock(project_id):
        session = manager.get(project_id, project_workdir(project_id))
        cell_id = int(time.time() * 1000) % 10**9
        result = session.execute(payload.code, cell_id, timeout=payload.timeout)

    if result["timeout"]:
        status = "timeout"
    elif result["ok"]:
        status = "ok"
    else:
        status = "error"

    row = CellExecution(
        project_id=project_id,
        code=payload.code,
        stdout=result["stdout"],
        stderr=result["stderr"],
        images=json.dumps(result["images"], ensure_ascii=False),
        status=status,
        duration_ms=result["duration_ms"],
    )
    db.add(row)
    db.commit()
    db.refresh(row)

    amount = max(1, math.ceil(result["duration_ms"] / 1000))
    try:
        quota.consume(db, user, kind="sandbox_seconds", amount=amount, project_id=project_id)
    except quota.QuotaExceeded:
        remaining = usage.sandbox_seconds_budget - usage.sandbox_seconds_used
        if remaining > 0:
            quota.consume(db, user, kind="sandbox_seconds", amount=remaining, project_id=project_id)

    audit.record(
        db,
        "execution.run",
        user_id=user.id,
        detail={"project_id": project_id, "execution_id": row.id, "status": status},
    )
    return _out(row)


@router.get("/projects/{project_id}/executions", response_model=list[ExecutionOut])
def list_executions(
    project_id: int, user: User = Depends(get_current_user), db: Session = Depends(get_db)
) -> list[ExecutionOut]:
    _owned_project(db, user, project_id)
    rows = (
        db.query(CellExecution)
        .filter_by(project_id=project_id)
        .order_by(CellExecution.id.desc())
        .all()
    )
    return [_out(r) for r in rows]
