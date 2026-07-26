from dataclasses import dataclass

from sqlalchemy.orm import Session

from app.core import crypto
from app.core.config import settings
from app.models.modelconf import ModelConfig
from app.models.user import User
from app.services import quota


@dataclass
class ChatResult:
    content: str
    prompt_tokens: int
    completion_tokens: int


class FakeProvider:
    def complete(self, model: str, messages: list[dict], api_key: str = "", api_base: str = "") -> ChatResult:
        last = next((m["content"] for m in reversed(messages) if m["role"] == "user"), "")
        content = f"[{model}] 收到：{last[:80]}"
        if "[NEED_HUMAN]" in last:
            content = "[NEED_HUMAN] 该请求需要人工确认。"
        p = sum(len(m["content"]) for m in messages) // 4 + 1
        return ChatResult(content=content, prompt_tokens=p, completion_tokens=len(content) // 4 + 1)


class LiteLLMProvider:
    def complete(self, model: str, messages: list[dict], api_key: str = "", api_base: str = "") -> ChatResult:
        import litellm

        kwargs = {"model": model, "messages": messages}
        if api_key:
            kwargs["api_key"] = api_key
        if api_base:
            kwargs["api_base"] = api_base
        resp = litellm.completion(**kwargs)
        usage = resp.usage
        return ChatResult(
            content=resp.choices[0].message.content or "",
            prompt_tokens=usage.prompt_tokens,
            completion_tokens=usage.completion_tokens,
        )


PROVIDERS = {"fake": FakeProvider(), "litellm": LiteLLMProvider()}


@dataclass
class ResolvedModel:
    provider: str
    model: str
    api_key: str
    api_base: str
    byok: bool


def resolve(db: Session, user: User, role: str) -> ResolvedModel:
    """用户配置优先；api_key 解密；无配置回落平台默认（settings.platform_*，byok=False）。"""
    cfg = db.query(ModelConfig).filter_by(user_id=user.id, role=role).first()
    if cfg is not None:
        return ResolvedModel(
            provider=cfg.provider,
            model=cfg.model,
            api_key=crypto.decrypt(cfg.api_key_encrypted),
            api_base=cfg.api_base,
            byok=True,
        )
    return ResolvedModel(
        provider=settings.platform_provider,
        model=settings.platform_model,
        api_key=settings.platform_api_key,
        api_base=settings.platform_api_base,
        byok=False,
    )


def chat(db: Session, user: User, role: str, messages: list[dict], project_id: int | None = None) -> ChatResult:
    cfg = resolve(db, user, role)
    result = PROVIDERS[cfg.provider].complete(cfg.model, messages, cfg.api_key, cfg.api_base)
    if not cfg.byok:
        quota.consume(
            db,
            user,
            kind="llm_tokens",
            amount=result.prompt_tokens + result.completion_tokens,
            project_id=project_id,
        )
    return result
