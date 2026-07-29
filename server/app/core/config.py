from pathlib import Path

from pydantic_settings import BaseSettings, SettingsConfigDict


ROOT_ENV_FILE = Path(__file__).resolve().parents[3] / ".env"


class Settings(BaseSettings):
    model_config = SettingsConfigDict(
        env_file=ROOT_ENV_FILE, env_file_encoding="utf-8", extra="ignore"
    )

    database_url: str = "sqlite:///./data/app.db"
    jwt_secret: str = "dev-secret-change-me"
    jwt_expires_min: int = 60 * 24 * 7  # 7 天

    platform_provider: str = "fake"
    platform_model: str = "fake-mini"
    platform_api_key: str = ""
    platform_api_base: str = ""

    cors_origins: str = "http://localhost:3000,http://127.0.0.1:3000"
    admin_emails: str = ""


settings = Settings()
