from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy.orm import Session

from app.core.db import get_db
from app.core.security import create_access_token, hash_password, verify_password
from app.models.billing import Plan, Subscription
from app.models.user import User
from app.schemas import LoginIn, RegisterIn, TokenOut, UserOut
from app.services import audit

router = APIRouter(prefix="/auth", tags=["auth"])


def _token_out(user: User) -> TokenOut:
    return TokenOut(
        access_token=create_access_token(user.id),
        user=UserOut(
            id=user.id,
            email=user.email,
            display_name=user.display_name,
            plan_code=user.subscription.plan.code if user.subscription else "",
        ),
    )


@router.post("/register", response_model=TokenOut, status_code=201)
def register(payload: RegisterIn, db: Session = Depends(get_db)) -> TokenOut:
    if db.query(User).filter_by(email=payload.email).first() is not None:
        raise HTTPException(status_code=409, detail="邮箱已注册")
    user = User(
        email=payload.email,
        password_hash=hash_password(payload.password),
        display_name=payload.display_name,
    )
    db.add(user)
    db.flush()
    plan = db.query(Plan).filter_by(code="beta-free").one()
    db.add(Subscription(user_id=user.id, plan_id=plan.id))
    db.commit()
    db.refresh(user)
    audit.record(db, "user.register", user_id=user.id, detail={"email": user.email})
    return _token_out(user)


@router.post("/login", response_model=TokenOut)
def login(payload: LoginIn, db: Session = Depends(get_db)) -> TokenOut:
    user = db.query(User).filter_by(email=payload.email).first()
    if user is None or not verify_password(payload.password, user.password_hash):
        raise HTTPException(status_code=401, detail="邮箱或密码错误")
    audit.record(db, "user.login", user_id=user.id)
    return _token_out(user)
