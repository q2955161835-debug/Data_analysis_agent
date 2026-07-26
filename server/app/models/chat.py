from datetime import datetime

from sqlalchemy import DateTime, ForeignKey, String, Text
from sqlalchemy.orm import Mapped, mapped_column

from app.core.db import Base
from app.models.user import utcnow

CONVERSATION_MODES = ("service", "pro")
CONVERSATION_STATES = ("greeting", "clarify", "plan_confirm", "executing", "interpreting", "archived")


class Conversation(Base):
    __tablename__ = "conversations"

    id: Mapped[int] = mapped_column(primary_key=True)
    project_id: Mapped[int] = mapped_column(ForeignKey("projects.id"), index=True)
    mode: Mapped[str] = mapped_column(String(10))  # CONVERSATION_MODES
    state: Mapped[str] = mapped_column(String(20), default="greeting")
    title: Mapped[str] = mapped_column(String(200), default="")
    needs_human: Mapped[bool] = mapped_column(default=False)  # 升级人工待办
    parent_conversation_id: Mapped[int | None] = mapped_column(
        ForeignKey("conversations.id"), nullable=True
    )
    fork_message_id: Mapped[int | None] = mapped_column(nullable=True)  # 无 FK 约束，避免与 messages 循环外键；业务层校验
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)


class Message(Base):
    __tablename__ = "messages"

    id: Mapped[int] = mapped_column(primary_key=True)
    conversation_id: Mapped[int] = mapped_column(ForeignKey("conversations.id"), index=True)
    role: Mapped[str] = mapped_column(String(10))  # user | assistant | system
    content: Mapped[str] = mapped_column(Text)
    meta: Mapped[str] = mapped_column(Text, default="{}")  # JSON：usage/guardrail 标记
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)
