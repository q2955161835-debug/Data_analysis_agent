from fastapi import APIRouter, Depends, HTTPException, UploadFile
from fastapi.responses import FileResponse
from sqlalchemy.orm import Session

from app.core.db import get_db
from app.deps import get_current_user
from app.models.project import Project
from app.models.user import User
from app.schemas import FileOut
from app.services import audit
from app.services.projects_fs import MAX_UPLOAD_BYTES, project_workdir, safe_name

router = APIRouter(tags=["files"])

_CHUNK_SIZE = 1024 * 1024


def _owned_project(db: Session, user: User, project_id: int) -> Project:
    project = db.query(Project).filter_by(id=project_id, user_id=user.id).first()
    if project is None:
        raise HTTPException(status_code=404, detail="项目不存在")
    return project


@router.post("/projects/{project_id}/files", response_model=FileOut, status_code=201)
async def upload_file(
    project_id: int,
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
    project_id: int, user: User = Depends(get_current_user), db: Session = Depends(get_db)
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
    project_id: int,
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
