from functools import lru_cache

from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    app_name: str = "Docker Monitor"
    environment: str = "production"
    cors_origins: list[str] = ["*"]
    docker_base_url: str | None = None
    containers_show_stopped: bool = True
    api_auth_token: str = ""
    action_history_db_path: str = "data/actions.db"
    host_proc_path: str = "/host/proc"
    host_disk_path: str = "/host/disk"

    model_config = SettingsConfigDict(env_file=".env", env_file_encoding="utf-8", extra="ignore")


@lru_cache
def get_settings() -> Settings:
    return Settings()
