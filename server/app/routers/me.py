from fastapi import APIRouter, Depends
from sqlalchemy.orm import Session

from app.core.db import get_db
from app.deps import get_current_user
from app.models.user import User
from app.schemas import UsageOut, UserOut
# from app.services import quota   ← Task 8 解开

router = APIRouter(prefix="/me", tags=["me"])


@router.get("", response_model=UserOut)
def me(user: User = Depends(get_current_user)) -> UserOut:
    return UserOut(
        id=user.id,
        email=user.email,
        display_name=user.display_name,
        plan_code=user.subscription.plan.code if user.subscription else "",
    )


# @router.get("/usage", ...)   ← Task 8 解开
