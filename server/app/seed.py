from sqlalchemy.orm import Session

from app.models.billing import Plan

BETA_FREE = {
    "code": "beta-free",
    "name": "内测免费版",
    "monthly_token_budget": 2_000_000,
    "monthly_sandbox_seconds": 7_200,
}


def seed_plans(db: Session) -> None:
    if db.query(Plan).filter_by(code=BETA_FREE["code"]).first() is None:
        db.add(Plan(**BETA_FREE))
        db.commit()
