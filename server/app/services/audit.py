import json

from sqlalchemy.orm import Session

from app.models.audit import AuditLog


def record(db: Session, action: str, user_id: int | None = None, detail: dict | None = None) -> None:
    db.add(
        AuditLog(
            user_id=user_id,
            action=action,
            detail=json.dumps(detail or {}, ensure_ascii=False),
        )
    )
    db.commit()
