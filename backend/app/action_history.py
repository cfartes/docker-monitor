from __future__ import annotations

import sqlite3
from pathlib import Path

from .config import get_settings
from .schemas import ActionLog


class ActionHistoryService:
    def __init__(self) -> None:
        self.db_path = Path(get_settings().action_history_db_path)
        self.db_path.parent.mkdir(parents=True, exist_ok=True)
        self._initialize_db()

    def _connect(self) -> sqlite3.Connection:
        return sqlite3.connect(self.db_path)

    def _initialize_db(self) -> None:
        with self._connect() as connection:
            connection.execute(
                """
                CREATE TABLE IF NOT EXISTS action_logs (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    timestamp TEXT NOT NULL,
                    action TEXT NOT NULL,
                    container_id TEXT NOT NULL,
                    container_name TEXT NOT NULL,
                    success INTEGER NOT NULL,
                    message TEXT NOT NULL,
                    remote_addr TEXT
                )
                """
            )
            connection.commit()

    def log_action(
        self,
        *,
        timestamp: str,
        action: str,
        container_id: str,
        container_name: str,
        success: bool,
        message: str,
        remote_addr: str | None,
    ) -> None:
        with self._connect() as connection:
            connection.execute(
                """
                INSERT INTO action_logs (timestamp, action, container_id, container_name, success, message, remote_addr)
                VALUES (?, ?, ?, ?, ?, ?, ?)
                """,
                (timestamp, action, container_id, container_name, int(success), message, remote_addr),
            )
            connection.commit()

    def list_actions(self, limit: int = 50) -> list[ActionLog]:
        safe_limit = max(1, min(limit, 500))
        with self._connect() as connection:
            rows = connection.execute(
                """
                SELECT id, timestamp, action, container_id, container_name, success, message, remote_addr
                FROM action_logs
                ORDER BY id DESC
                LIMIT ?
                """,
                (safe_limit,),
            ).fetchall()

        return [
            ActionLog(
                id=row[0],
                timestamp=row[1],
                action=row[2],
                container_id=row[3],
                container_name=row[4],
                success=bool(row[5]),
                message=row[6],
                remote_addr=row[7],
            )
            for row in rows
        ]
