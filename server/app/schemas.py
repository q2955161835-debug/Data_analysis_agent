from datetime import datetime
from typing import Annotated

from pydantic import (
    AfterValidator,
    BaseModel,
    BeforeValidator,
    EmailStr,
    Field,
    field_validator,
    model_validator,
)
from pydantic_core import PydanticCustomError

from app.core.text import xml_safe

# 请求体里承载用户自由文本的字段统一经这个类型清洗：BeforeValidator 在 pydantic
# 自身的 min_length/max_length 等约束之前跑，保证约束仍按清洗后的长度计算（清洗
# 只会删字符不会增字符，两者顺序其实不影响约束是否触发，但清洗后计算更符合直觉）。
# 这些字段最终可能流入报告文档（python-docx/lxml 写入）、数据库、审计日志，或直接
# 经 HTTPException(detail=...) / response_model 回显进 HTTP 响应体——控制字符、
# XML 非字符（U+FFFE/U+FFFF）、孤立代理（U+D800-U+DFFF）任一类都可能在下游触发
# ValueError/UnicodeEncodeError，input 侧提前清洗能让绝大多数脏字符请求走完整链路
# 就得到正常响应，而不必仅靠 main.py 的输出侧兜底才不至于 500。
SafeText = Annotated[str, BeforeValidator(lambda v: xml_safe(v) if isinstance(v, str) else v)]

_SURVEY_TEXT_MAX_LENGTH = 200
_SURVEY_LIST_MAX_ITEMS = 100


def _validate_survey_text(value: str) -> str:
    if not 1 <= len(value) <= _SURVEY_TEXT_MAX_LENGTH:
        raise PydanticCustomError(
            "survey_text_length",
            "文本长度必须为 1 到 200 个字符",
        )
    return value


SurveyText = Annotated[
    str,
    BeforeValidator(lambda v: xml_safe(v) if isinstance(v, str) else v),
    AfterValidator(_validate_survey_text),
]

# 数据库自增主键/外键统一走这个受约束整数类型：SQLite 的 INTEGER 列底层是有符号
# 64 位（对应 sqlite3 C API 的 sqlite3_int64），Python int 本身无界，超出 int64
# 范围的整数（2**63、2**64、10**20 等）传给 sqlite3 cursor.execute 时驱动层抛
# OverflowError（"Python int too large to convert to SQLite INTEGER"），这个异常
# 发生在路由函数体内的 db 查询语句里，早于任何 HTTPException 包装，main.py 的
# 处理器够不着，裸 500（第七轮复审 C2，约 13 个路由的 {project_id}/
# {conversation_id}/{deliverable_id} 路径参数与 ForkIn.message_id 共享同一出口）。
# 下界 ge=1：自增主键从不会是 0 或负数，收紧下界不影响任何合法请求，能让 -1 这类
# 输入也在这里落 422 而不是先浪费一次数据库查询再回 404。
DbId = Annotated[int, Field(ge=1, le=9223372036854775807)]


class RegisterIn(BaseModel):
    email: EmailStr
    password: str = Field(min_length=8, max_length=128)
    display_name: SafeText = ""


class LoginIn(BaseModel):
    email: EmailStr
    # 与 RegisterIn.password 对齐补 max_length：pydantic-core 只对带约束的 str
    # 做 unicode 合法性校验（string_unicode），裸 str 放行孤立代理码点
    # （U+D800-U+DFFF），一旦落到 core/security.py 的 password.encode("utf-8")
    # 就是 UnicodeEncodeError 裸 500——这是全项目唯一一个无约束的凭据字段
    # （第七轮复审 C1）。补上约束后非法码点在这里就落 422，而不是钻进路由体。
    password: str = Field(max_length=128)


class UserOut(BaseModel):
    id: int
    email: str
    display_name: str
    plan_code: str


class AdminEscalationOut(BaseModel):
    id: int
    project_id: int
    project_name: str
    user_id: int
    mode: str
    state: str
    title: str
    created_at: datetime


class AuditLogOut(BaseModel):
    id: int
    user_id: int | None
    action: str
    # 数据库中保存的原始 JSON 字符串；前端只能将其作为纯文本显示或安全解析，禁止 HTML 注入。
    detail: str
    created_at: datetime


class AdminUserOut(BaseModel):
    id: int
    email: str
    display_name: str
    plan_code: str
    created_at: datetime


class TokenOut(BaseModel):
    access_token: str
    token_type: str = "bearer"
    user: UserOut


class ProjectIn(BaseModel):
    name: SafeText = Field(min_length=1, max_length=200)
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
    model: SafeText = Field(max_length=100)
    # api_key 是不透明凭据字符串（加密后落库，从不回显），不经过 xml_safe——
    # 清洗可能改变密钥本身内容，且它既不写入报告文档也不会被 json.dumps 卡住
    # （不含用户输入回显场景），不属于本轮需要收口的"用户自由文本"范畴。
    api_key: str = Field(default="", max_length=300)
    api_base: SafeText = Field(default="", max_length=300)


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
    message_id: DbId
    mode: str


class ChatIn(BaseModel):
    content: SafeText = Field(min_length=1, max_length=8000)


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
    # 以下全部字段最终都可能流入 report.py 生成的 Word 文档正文/表格（title 直接
    # 用作标题；filename 用于定位上传文件，缺失时错误消息里可能间接携带用户输入；
    # dv/likert_items/ivs/group_cols 在列缺失时会被 chain.py 拼进 ValueError 消息，
    # 经 routers/analyses.py 的 detail=str(exc) 进入 HTTP 响应体），任一字段携带
    # 控制字符/XML 非字符/孤立代理都可能在 python-docx 写入阶段或 JSON 响应渲染
    # 阶段抛出 ValueError/UnicodeEncodeError。input 侧统一清洗，配合 main.py 的
    # 输出侧兜底，两道防线缺一不可（历史教训：仅在 report.py 内部打补丁，四轮
    # 都被复审找到新的逃逸路径——本轮的出口正是 chain.py:122 缺失列错误消息未清洗
    # 直接进入 HTTPException detail，在响应渲染阶段抛 UnicodeEncodeError 变成 500）。
    filename: SurveyText
    title: SurveyText = "问卷数据分析报告"
    likert_items: list[SurveyText] = Field(default_factory=list)
    dv: SurveyText | None = None
    ivs: list[SurveyText] = Field(default_factory=list)
    group_cols: list[SurveyText] = Field(default_factory=list)

    @field_validator("likert_items", "ivs", "group_cols")
    @classmethod
    def _validate_survey_lists(cls, value: list[str], info):
        labels = {
            "likert_items": "量表题项",
            "ivs": "自变量",
            "group_cols": "分组变量",
        }
        label = labels[info.field_name]
        if len(value) > _SURVEY_LIST_MAX_ITEMS:
            raise PydanticCustomError(
                "survey_list_too_long",
                f"{label}最多包含 {_SURVEY_LIST_MAX_ITEMS} 项",
            )
        if len(set(value)) != len(value):
            raise PydanticCustomError(
                "survey_list_duplicate",
                f"{label}不能重复",
            )
        return value

    @model_validator(mode="after")
    def _validate_variable_roles(self):
        if self.dv is not None and self.dv in self.ivs:
            raise PydanticCustomError(
                "survey_variable_role",
                "因变量不能同时作为自变量",
            )
        return self
