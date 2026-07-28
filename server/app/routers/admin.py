from fastapi import APIRouter, Depends, Query
from sqlalchemy.orm import Session, joinedload

from app.core.db import get_db
from app.deps import get_admin_user
from app.models.audit import AuditLog
from app.models.billing import Subscription
from app.models.chat import Conversation
from app.models.project import Project
from app.models.user import User
from app.schemas import AdminEscalationOut, AdminUserOut, AuditLogOut

router = APIRouter(prefix="/admin", tags=["admin"])


@router.get("/escalations", response_model=list[AdminEscalationOut])
def list_escalations(
    _: User = Depends(get_admin_user), db: Session = Depends(get_db)
) -> list[AdminEscalationOut]:
    rows = (
        db.query(Conversation, Project.name, Project.user_id)
        .join(Project, Project.id == Conversation.project_id)
        .filter(Conversation.needs_human.is_(True))
        .order_by(Conversation.created_at.desc(), Conversation.id.desc())
        .all()
    )
    return [
        AdminEscalationOut(
            id=conversation.id,
            project_id=conversation.project_id,
            project_name=project_name,
            user_id=user_id,
            mode=conversation.mode,
            state=conversation.state,
            title=conversation.title,
            created_at=conversation.created_at,
        )
        for conversation, project_name, user_id in rows
    ]


@router.get("/audit", response_model=list[AuditLogOut])
def list_audit_logs(
    limit: int = Query(default=100, ge=1, le=500),
    _: User = Depends(get_admin_user),
    db: Session = Depends(get_db),
) -> list[AuditLogOut]:
    rows = (
        db.query(AuditLog)
        .order_by(AuditLog.created_at.desc(), AuditLog.id.desc())
        .limit(limit)
        .all()
    )
    return [
        AuditLogOut(
            id=row.id,
            user_id=row.user_id,
            action=row.action,
            detail=row.detail,
            created_at=row.created_at,
        )
        for row in rows
    ]


@router.get("/users", response_model=list[AdminUserOut])
def list_users(
    _: User = Depends(get_admin_user), db: Session = Depends(get_db)
) -> list[AdminUserOut]:
    rows = (
        db.query(User)
        .options(joinedload(User.subscription).joinedload(Subscription.plan))
        .order_by(User.created_at.asc(), User.id.asc())
        .all()
    )
    return [
        AdminUserOut(
            id=user.id,
            email=user.email,
            display_name=user.display_name,
            plan_code=user.subscription.plan.code if user.subscription else "",
            created_at=user.created_at,
        )
        for user in rows
    ]
