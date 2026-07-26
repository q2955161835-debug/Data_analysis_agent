from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy.orm import Session

from app.core import crypto
from app.core.config import settings
from app.core.db import get_db
from app.deps import get_current_user
from app.models.modelconf import MODEL_ROLES, ModelConfig
from app.models.user import User
from app.schemas import ModelConfigIn, ModelConfigOut
from app.services import audit
from app.services.models_svc import PROVIDERS

router = APIRouter(prefix="/me/model-config", tags=["model-config"])


def _out_from_user_cfg(cfg: ModelConfig) -> ModelConfigOut:
    return ModelConfigOut(
        role=cfg.role,
        provider=cfg.provider,
        model=cfg.model,
        api_base=cfg.api_base,
        has_api_key=bool(cfg.api_key_encrypted),
        source="user",
    )


def _out_platform_default(role: str) -> ModelConfigOut:
    return ModelConfigOut(
        role=role,
        provider=settings.platform_provider,
        model=settings.platform_model,
        api_base=settings.platform_api_base,
        has_api_key=bool(settings.platform_api_key),
        source="platform",
    )


def _resolved_out(db: Session, user: User, role: str) -> ModelConfigOut:
    cfg = db.query(ModelConfig).filter_by(user_id=user.id, role=role).first()
    return _out_from_user_cfg(cfg) if cfg is not None else _out_platform_default(role)


@router.get("", response_model=list[ModelConfigOut])
def list_model_config(
    user: User = Depends(get_current_user), db: Session = Depends(get_db)
) -> list[ModelConfigOut]:
    return [_resolved_out(db, user, role) for role in MODEL_ROLES]


@router.put("/{role}", response_model=ModelConfigOut)
def update_model_config(
    role: str,
    payload: ModelConfigIn,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> ModelConfigOut:
    if role not in MODEL_ROLES:
        raise HTTPException(status_code=422, detail=f"role 须为 {MODEL_ROLES} 之一")
    if payload.provider not in PROVIDERS:
        raise HTTPException(status_code=422, detail=f"provider 须为 {tuple(PROVIDERS)} 之一")

    cfg = db.query(ModelConfig).filter_by(user_id=user.id, role=role).first()
    if cfg is None:
        cfg = ModelConfig(user_id=user.id, role=role, provider=payload.provider, model=payload.model)
        db.add(cfg)
    else:
        cfg.provider = payload.provider
        cfg.model = payload.model
    cfg.api_base = payload.api_base
    if payload.api_key:
        cfg.api_key_encrypted = crypto.encrypt(payload.api_key)
    db.commit()
    db.refresh(cfg)
    audit.record(db, "model_config.update", user_id=user.id, detail={"role": role})
    return _out_from_user_cfg(cfg)


@router.delete("/{role}", response_model=ModelConfigOut)
def delete_model_config(
    role: str,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> ModelConfigOut:
    if role not in MODEL_ROLES:
        raise HTTPException(status_code=422, detail=f"role 须为 {MODEL_ROLES} 之一")
    cfg = db.query(ModelConfig).filter_by(user_id=user.id, role=role).first()
    if cfg is not None:
        db.delete(cfg)
        db.commit()
    audit.record(db, "model_config.delete", user_id=user.id, detail={"role": role})
    return _out_platform_default(role)
