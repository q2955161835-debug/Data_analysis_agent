from datetime import datetime, timezone

from sqlalchemy import func
from sqlalchemy.orm import Session

from app.models.billing import UsageLog
from app.models.user import User
from app.schemas import UsageOut


class QuotaExceeded(Exception):
    """本月配额不足。"""


_BUDGET_FIELD = {
    "llm_tokens": "monthly_token_budget",
    "sandbox_seconds": "monthly_sandbox_seconds",
}


def _month_start(now: datetime | None = None) -> datetime:
    now = now or datetime.now(timezone.utc)
    return now.replace(day=1, hour=0, minute=0, second=0, microsecond=0)


def used(db: Session, user_id: int, kind: str) -> int:
    value = (
        db.query(func.coalesce(func.sum(UsageLog.amount), 0))
        .filter(
            UsageLog.user_id == user_id,
            UsageLog.kind == kind,
            UsageLog.created_at >= _month_start(),
        )
        .scalar()
    )
    return int(value)


def _budget(user: User, kind: str) -> int:
    if user.subscription is None:
        return 0
    return getattr(user.subscription.plan, _BUDGET_FIELD[kind])


def consume(db: Session, user: User, kind: str, amount: int, project_id: int | None = None) -> None:
    if kind not in _BUDGET_FIELD:
        raise ValueError(f"未知配额类型: {kind}")
    if used(db, user.id, kind) + amount > _budget(user, kind):
        raise QuotaExceeded(f"{kind} 本月配额不足")
    db.add(UsageLog(user_id=user.id, project_id=project_id, kind=kind, amount=amount))
    db.commit()


def summary(db: Session, user: User) -> UsageOut:
    return UsageOut(
        plan_code=user.subscription.plan.code if user.subscription else "",
        llm_tokens_used=used(db, user.id, "llm_tokens"),
        llm_tokens_budget=_budget(user, "llm_tokens"),
        sandbox_seconds_used=used(db, user.id, "sandbox_seconds"),
        sandbox_seconds_budget=_budget(user, "sandbox_seconds"),
    )
