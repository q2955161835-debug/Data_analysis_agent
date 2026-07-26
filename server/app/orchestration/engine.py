import json

from sqlalchemy.orm import Session

from app.models.chat import Conversation, Message
from app.models.user import User
from app.orchestration import guardrails
from app.orchestration.prompts import PRO_SYSTEM_PROMPT, SERVICE_SYSTEM_PROMPT
from app.services import audit, models_svc

_CONFIRM_KEYWORDS = ("确认", "同意", "开始")


class ConversationEngine:
    """双模式会话引擎：一轮消息落库 → 红线检查 → 调模型 → 状态迁移。"""

    def __init__(self, db: Session, user: User, conversation: Conversation) -> None:
        self.db = db
        self.user = user
        self.conv = conversation

    def handle_user_message(self, content: str) -> Message:
        """一轮对话：落用户消息 → 红线检查 → 组装上下文调模型 → 落助手消息 → 状态迁移。"""
        self._add("user", content)
        if guardrails.check(content):
            audit.record(
                self.db,
                "guardrail.refusal",
                user_id=self.user.id,
                detail={"conversation_id": self.conv.id},
            )
            return self._add("assistant", guardrails.REFUSAL_TEMPLATE, meta={"guardrail": "refusal"})

        result = models_svc.chat(
            self.db,
            self.user,
            "chat",
            self._build_messages(),
            project_id=self.conv.project_id,
        )
        meta = {"prompt_tokens": result.prompt_tokens, "completion_tokens": result.completion_tokens}
        if "[NEED_HUMAN]" in result.content:
            self.conv.needs_human = True
            audit.record(
                self.db,
                "guardrail.escalation",
                user_id=self.user.id,
                detail={"conversation_id": self.conv.id},
            )
            meta["guardrail"] = "escalation"
        reply = self._add("assistant", result.content, meta=meta)
        self._advance(content)
        self.db.commit()
        return reply

    def _add(self, role: str, content: str, meta: dict | None = None) -> Message:
        msg = Message(
            conversation_id=self.conv.id,
            role=role,
            content=content,
            meta=json.dumps(meta or {}, ensure_ascii=False),
        )
        self.db.add(msg)
        self.db.commit()
        self.db.refresh(msg)
        return msg

    def _build_messages(self) -> list[dict]:
        """system 提示词（按 mode）+ 分支继承的父会话消息（截至 fork_message_id）+ 本会话消息。"""
        system_prompt = SERVICE_SYSTEM_PROMPT if self.conv.mode == "service" else PRO_SYSTEM_PROMPT
        messages: list[dict] = [{"role": "system", "content": system_prompt}]

        if self.conv.parent_conversation_id is not None and self.conv.fork_message_id is not None:
            parent_msgs = (
                self.db.query(Message)
                .filter(
                    Message.conversation_id == self.conv.parent_conversation_id,
                    Message.id <= self.conv.fork_message_id,
                )
                .order_by(Message.id)
                .all()
            )
            messages.extend({"role": m.role, "content": m.content} for m in parent_msgs)

        own_msgs = (
            self.db.query(Message)
            .filter(Message.conversation_id == self.conv.id)
            .order_by(Message.id)
            .all()
        )
        messages.extend({"role": m.role, "content": m.content} for m in own_msgs)
        return messages

    def _advance(self, user_text: str) -> None:
        # service: greeting→clarify（首轮后）；clarify→plan_confirm（用户文本含 确认/同意/开始）；
        #          plan_confirm→executing（再次含 确认/开始）
        # pro:     greeting→executing（首轮后）
        # executing/interpreting 的推进由执行引擎（M1-c/M1-d）负责，本期不动
        if self.conv.mode == "service":
            if self.conv.state == "greeting":
                self.conv.state = "clarify"
            elif self.conv.state == "clarify" and any(k in user_text for k in _CONFIRM_KEYWORDS):
                self.conv.state = "plan_confirm"
            elif self.conv.state == "plan_confirm" and any(k in user_text for k in _CONFIRM_KEYWORDS):
                self.conv.state = "executing"
        else:
            if self.conv.state == "greeting":
                self.conv.state = "executing"
