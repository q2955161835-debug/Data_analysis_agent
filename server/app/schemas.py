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


class UsageOut(BaseModel):
    plan_code: str
    llm_tokens_used: int
    llm_tokens_budget: int
    sandbox_seconds_used: int
    sandbox_seconds_budget: int
