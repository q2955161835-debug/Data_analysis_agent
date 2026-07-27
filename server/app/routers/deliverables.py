from fastapi import APIRouter, Depends, HTTPException
from fastapi.responses import FileResponse
from sqlalchemy.orm import Session

from app.core.db import get_db
from app.deps import get_current_user
from app.models.deliverable import DeliverableVersion
from app.models.project import Project
from app.models.user import User
from app.schemas import DbId, DeliverableOut
from app.services.projects_fs import project_workdir, safe_name

router = APIRouter(tags=["deliverables"])

_MEDIA_TYPES = {
    "report_docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    "data_xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
}


def _owned_project(db: Session, user: User, project_id: int) -> Project:
    project = db.query(Project).filter_by(id=project_id, user_id=user.id).first()
    if project is None:
        raise HTTPException(status_code=404, detail="项目不存在")
    return project


def _out(row: DeliverableVersion) -> DeliverableOut:
    return DeliverableOut(
        id=row.id,
        project_id=row.project_id,
        kind=row.kind,
        filename=row.filename,
        version=row.version,
        note=row.note,
        created_at=row.created_at,
    )


@router.get("/projects/{project_id}/deliverables", response_model=list[DeliverableOut])
def list_deliverables(
    project_id: DbId, user: User = Depends(get_current_user), db: Session = Depends(get_db)
) -> list[DeliverableOut]:
    _owned_project(db, user, project_id)
    rows = (
        db.query(DeliverableVersion)
        .filter_by(project_id=project_id)
        .order_by(DeliverableVersion.id.desc())
        .all()
    )
    return [_out(r) for r in rows]


@router.get("/projects/{project_id}/deliverables/{deliverable_id}/download")
def download_deliverable(
    project_id: DbId,
    deliverable_id: DbId,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> FileResponse:
    _owned_project(db, user, project_id)
    row = (
        db.query(DeliverableVersion)
        .filter_by(id=deliverable_id, project_id=project_id)
        .first()
    )
    if row is None:
        raise HTTPException(status_code=404, detail="交付物不存在")
    try:
        # DeliverableVersion.filename 是自由字符串列，落库来源不止本链路；沿用
        # files.get_output 同款 safe_name 校验，防止越出 outputs/ 读到项目外文件。
        name = safe_name(row.filename)
    except ValueError:
        raise HTTPException(status_code=404, detail="文件不存在")
    path = project_workdir(project_id) / "outputs" / name
    if not path.is_file():
        raise HTTPException(status_code=404, detail="文件不存在")
    media_type = _MEDIA_TYPES.get(row.kind)
    return FileResponse(path, media_type=media_type, filename=row.filename)
