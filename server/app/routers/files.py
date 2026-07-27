import logging

from fastapi import APIRouter, Depends, HTTPException, UploadFile
from fastapi.responses import FileResponse
from sqlalchemy.orm import Session

from app.core.db import get_db
from app.deps import get_current_user
from app.models.project import Project
from app.models.user import User
from app.schemas import DbId, FileOut
from app.services import audit
from app.services.projects_fs import MAX_UPLOAD_BYTES, project_workdir, safe_name

logger = logging.getLogger(__name__)

router = APIRouter(tags=["files"])

_CHUNK_SIZE = 1024 * 1024


def _owned_project(db: Session, user: User, project_id: int) -> Project:
    project = db.query(Project).filter_by(id=project_id, user_id=user.id).first()
    if project is None:
        raise HTTPException(status_code=404, detail="项目不存在")
    return project


@router.post("/projects/{project_id}/files", response_model=FileOut, status_code=201)
async def upload_file(
    project_id: DbId,
    file: UploadFile,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> FileOut:
    _owned_project(db, user, project_id)
    try:
        name = safe_name(file.filename or "")
    except ValueError:
        raise HTTPException(status_code=422, detail="非法文件名")

    workdir = project_workdir(project_id)
    dest = workdir / "uploads" / name
    size = 0
    too_large = False
    try:
        with dest.open("wb") as out:
            while True:
                chunk = await file.read(_CHUNK_SIZE)
                if not chunk:
                    break
                size += len(chunk)
                if size > MAX_UPLOAD_BYTES:
                    too_large = True
                    break
                out.write(chunk)
    except OSError as exc:
        # 兜底防线：safe_name 已经拦截了已知的非法文件名类别（长度、非法字符、
        # 保留设备名），但文件系统层面的合法文件名边界并非封闭集合（不同磁盘/
        # 文件系统实现可能有此处未枚举到的限制），写盘阶段仍可能抛 OSError。
        # 这里兜底转成 422 而不是让它变成裸 500（第六轮复审 C2）。
        logger.warning("文件写入失败，文件名可能非法：project_id=%s name=%r exc=%s", project_id, name, exc)
        dest.unlink(missing_ok=True)
        await file.close()
        raise HTTPException(status_code=422, detail="非法文件名")
    await file.close()
    if too_large:
        dest.unlink(missing_ok=True)
        raise HTTPException(status_code=413, detail="文件超过 50MB 限制")

    audit.record(
        db,
        "file.upload",
        user_id=user.id,
        detail={"project_id": project_id, "filename": name, "size": size},
    )
    return FileOut(filename=name, size=size)


@router.get("/projects/{project_id}/files", response_model=list[FileOut])
def list_files(
    project_id: DbId, user: User = Depends(get_current_user), db: Session = Depends(get_db)
) -> list[FileOut]:
    _owned_project(db, user, project_id)
    uploads = project_workdir(project_id) / "uploads"
    rows = [
        FileOut(filename=p.name, size=p.stat().st_size)
        for p in sorted(uploads.iterdir())
        if p.is_file()
    ]
    return rows


@router.get("/projects/{project_id}/outputs/{filename}")
def get_output(
    project_id: DbId,
    filename: str,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> FileResponse:
    _owned_project(db, user, project_id)
    try:
        name = safe_name(filename)
    except ValueError:
        raise HTTPException(status_code=422, detail="非法文件名")
    path = project_workdir(project_id) / "outputs" / name
    if not path.is_file():
        raise HTTPException(status_code=404, detail="文件不存在")
    return FileResponse(path)
