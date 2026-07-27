from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy.orm import Session

from app.core.db import get_db
from app.deps import get_current_user
from app.models.project import BUSINESS_LINES, Project
from app.models.user import User
from app.schemas import DbId, ProjectIn, ProjectOut
from app.services import audit

router = APIRouter(prefix="/projects", tags=["projects"])


def _out(p: Project) -> ProjectOut:
    return ProjectOut(id=p.id, name=p.name, business_line=p.business_line, status=p.status)


@router.post("", response_model=ProjectOut, status_code=201)
def create_project(payload: ProjectIn, user: User = Depends(get_current_user), db: Session = Depends(get_db)) -> ProjectOut:
    if payload.business_line not in BUSINESS_LINES:
        raise HTTPException(status_code=422, detail=f"业务线须为 {BUSINESS_LINES} 之一")
    project = Project(user_id=user.id, name=payload.name, business_line=payload.business_line)
    db.add(project)
    db.commit()
    db.refresh(project)
    audit.record(db, "project.create", user_id=user.id, detail={"project_id": project.id})
    return _out(project)


@router.get("", response_model=list[ProjectOut])
def list_projects(user: User = Depends(get_current_user), db: Session = Depends(get_db)) -> list[ProjectOut]:
    rows = db.query(Project).filter_by(user_id=user.id).order_by(Project.id).all()
    return [_out(p) for p in rows]


@router.get("/{project_id}", response_model=ProjectOut)
def get_project(project_id: DbId, user: User = Depends(get_current_user), db: Session = Depends(get_db)) -> ProjectOut:
    project = db.query(Project).filter_by(id=project_id, user_id=user.id).first()
    if project is None:
        raise HTTPException(status_code=404, detail="项目不存在")
    return _out(project)
