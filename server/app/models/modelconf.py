from sqlalchemy import ForeignKey, String, UniqueConstraint
from sqlalchemy.orm import Mapped, mapped_column

from app.core.db import Base

MODEL_ROLES = ("chat", "clarify", "codegen", "report")


class ModelConfig(Base):
    __tablename__ = "model_configs"
    __table_args__ = (UniqueConstraint("user_id", "role"),)

    id: Mapped[int] = mapped_column(primary_key=True)
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id"), index=True)
    role: Mapped[str] = mapped_column(String(20))  # MODEL_ROLES
    provider: Mapped[str] = mapped_column(String(20))  # fake | litellm
    model: Mapped[str] = mapped_column(String(100))
    api_key_encrypted: Mapped[str] = mapped_column(String(500), default="")
    api_base: Mapped[str] = mapped_column(String(300), default="")
