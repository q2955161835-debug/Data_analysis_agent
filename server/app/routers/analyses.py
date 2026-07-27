from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy.orm import Session

from app.core.db import get_db
from app.deps import get_current_user
from app.engine.survey.chain import run_survey_analysis
from app.models.project import Project
from app.models.user import User
from app.schemas import DbId, SurveyAnalysisIn

router = APIRouter(tags=["analyses"])


def _owned_project(db: Session, user: User, project_id: int) -> Project:
    project = db.query(Project).filter_by(id=project_id, user_id=user.id).first()
    if project is None:
        raise HTTPException(status_code=404, detail="项目不存在")
    return project


@router.post("/projects/{project_id}/analyses/survey")
def run_survey_analysis_endpoint(
    project_id: DbId,
    payload: SurveyAnalysisIn,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> dict:
    project = _owned_project(db, user, project_id)
    try:
        return run_survey_analysis(db, user, project, payload)
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc))
