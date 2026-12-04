import sqlite3
from contextlib import closing
from pathlib import Path
from secrets import token_urlsafe
from time import time
from typing import Literal

from pydantic import BaseModel, Field

from .config import get_settings
from .container_diagnosis import DATABASE_SERVICES
from .schemas import ContainerDiagnosis

ELIGIBILITY_LABEL = "com.docker-monitor.assisted-restart"
PROPOSAL_TTL = 300
RESTART_COOLDOWN = 900


class RestartProposal(BaseModel):
    id: str
    action: Literal["restart"] = "restart"
    container_name: str
    expires_at: int


class RestartApproval(BaseModel):
    proposal_id: str = Field(min_length=20, max_length=100)


class RestartResult(BaseModel):
    message: str
    state: str | None = None
    health: str | None = None


def restart_is_eligible(container, diagnosis: ContainerDiagnosis) -> bool:
    state = container.attrs.get("State") or {}
    service = container.labels.get("com.docker.compose.service", "").lower()
    return (
        container.labels.get(ELIGIBILITY_LABEL) == "true"
        and service not in DATABASE_SERVICES
        and "migrat" not in service
        and state.get("Status") == "running"
        and (state.get("Health") or {}).get("Status") == "unhealthy"
        and not state.get("OOMKilled")
        and bool(state.get("StartedAt"))
        and [finding.title for finding in diagnosis.findings] == ["Health check falhou"]
    )


class RestartProposals:
    def __init__(self) -> None:
        self.path = Path(get_settings().action_history_db_path)
        self.path.parent.mkdir(parents=True, exist_ok=True)
        with closing(sqlite3.connect(self.path)) as connection:
            connection.execute(
                """
                CREATE TABLE IF NOT EXISTS assisted_restarts (
                    id TEXT PRIMARY KEY,
                    container_id TEXT NOT NULL,
                    started_at TEXT NOT NULL,
                    expires_at INTEGER NOT NULL,
                    approved_at INTEGER
                )
                """
            )

    def offer(self, container_id: str, name: str, started_at: str) -> RestartProposal | None:
        now = int(time())
        proposal = RestartProposal(id=token_urlsafe(24), container_name=name, expires_at=now + PROPOSAL_TTL)
        with closing(sqlite3.connect(self.path)) as connection, connection:
            connection.execute(
                "DELETE FROM assisted_restarts WHERE expires_at < ? AND COALESCE(approved_at, 0) <= ?",
                (now, now - RESTART_COOLDOWN),
            )
            recent = connection.execute(
                "SELECT 1 FROM assisted_restarts WHERE container_id = ? AND approved_at > ?",
                (container_id, now - RESTART_COOLDOWN),
            ).fetchone()
            if recent:
                return None
            connection.execute(
                "INSERT INTO assisted_restarts (id, container_id, started_at, expires_at) VALUES (?, ?, ?, ?)",
                (proposal.id, container_id, started_at, proposal.expires_at),
            )
        return proposal

    def claim(self, proposal_id: str, container_id: str, started_at: str) -> bool:
        now = int(time())
        with closing(sqlite3.connect(self.path)) as connection, connection:
            result = connection.execute(
                """
                UPDATE assisted_restarts SET approved_at = :now
                WHERE id = :id AND container_id = :container_id AND started_at = :started_at
                  AND expires_at >= :now AND approved_at IS NULL
                  AND NOT EXISTS (
                      SELECT 1 FROM assisted_restarts
                      WHERE container_id = :container_id AND approved_at > :cutoff
                  )
                """,
                {"now": now, "id": proposal_id, "container_id": container_id,
                 "started_at": started_at, "cutoff": now - RESTART_COOLDOWN},
            )
            return result.rowcount == 1
