def test_beta_free_plan_seeded(client):
    from app.core.db import SessionLocal
    from app.models.billing import Plan

    with SessionLocal() as db:
        plan = db.query(Plan).filter_by(code="beta-free").one()
        assert plan.monthly_token_budget > 0
        assert plan.monthly_sandbox_seconds > 0
