import logging

from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy.orm import Session

from app.core.db import get_db
from app.deps import get_current_user
from app.engine.survey.chain import (
    SurveyInternalError,
    SurveyInputError,
    SurveyUnavailableError,
    run_survey_analysis,
)
from app.models.project import Project
from app.models.user import User
from app.schemas import DbId, SurveyAnalysisIn

router = APIRouter(tags=["analyses"])
logger = logging.getLogger(__name__)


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
    except SurveyInputError as exc:
        raise HTTPException(status_code=422, detail=str(exc))
    except SurveyUnavailableError:
        raise HTTPException(status_code=503, detail="服务暂时不可用，请稍后重试")
    except SurveyInternalError:
        raise HTTPException(status_code=500, detail="服务器内部错误，请稍后重试")
    except Exception:  # noqa: BLE001 - 未知故障只记录服务端日志
        logger.exception("问卷分析接口发生未分类内部故障")
        raise HTTPException(status_code=500, detail="服务器内部错误，请稍后重试")
