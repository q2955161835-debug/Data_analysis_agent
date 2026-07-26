from datetime import datetime

from pydantic import BaseModel, EmailStr, Field


class RegisterIn(BaseModel):
    email: EmailStr
    password: str = Field(min_length=8, max_length=128)
    display_name: str = ""


class LoginIn(BaseModel):
    email: EmailStr
    password: str


class UserOut(BaseModel):
    id: int
    email: str
    display_name: str
    plan_code: str


class TokenOut(BaseModel):
    access_token: str
    token_type: str = "bearer"
    user: UserOut


class ProjectIn(BaseModel):
    name: str = Field(min_length=1, max_length=200)
    business_line: str


class ProjectOut(BaseModel):
    id: int
    name: str
    business_line: str
    status: str


class FileOut(BaseModel):
    filename: str
    size: int


class ExecuteIn(BaseModel):
    code: str = Field(min_length=1, max_length=20000)
    timeout: float = Field(default=30, gt=0, le=120)


class ExecutionOut(BaseModel):
    id: int
    code: str
    stdout: str
    stderr: str
    images: list[str]
    status: str
    duration_ms: int
    created_at: datetime


class UsageOut(BaseModel):
    plan_code: str
    llm_tokens_used: int
    llm_tokens_budget: int
    sandbox_seconds_used: int
    sandbox_seconds_budget: int


class ModelConfigIn(BaseModel):
    provider: str
    model: str = Field(max_length=100)
    api_key: str = Field(default="", max_length=300)
    api_base: str = Field(default="", max_length=300)


class ModelConfigOut(BaseModel):
    role: str
    provider: str
    model: str
    api_base: str
    has_api_key: bool
    source: str  # "user" | "platform"


class ConversationIn(BaseModel):
    mode: str


class ConversationOut(BaseModel):
    id: int
    project_id: int
    mode: str
    state: str
    title: str
    needs_human: bool
    parent_conversation_id: int | None
    fork_message_id: int | None


class MessageOut(BaseModel):
    id: int
    role: str
    content: str
    meta: str
    created_at: datetime


class ForkIn(BaseModel):
    message_id: int
    mode: str


class ChatIn(BaseModel):
    content: str = Field(min_length=1, max_length=8000)


class ChatOut(BaseModel):
    user_message: MessageOut
    assistant_message: MessageOut
    conversation: ConversationOut


class DeliverableOut(BaseModel):
    id: int
    project_id: int
    kind: str
    filename: str
    version: int
    note: str
    created_at: datetime


class SurveyAnalysisIn(BaseModel):
    filename: str
    title: str = "问卷数据分析报告"
    likert_items: list[str] = []
    dv: str | None = None
    ivs: list[str] = []
    group_cols: list[str] = []
