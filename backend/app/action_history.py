from __future__ import annotations

import sqlite3
from pathlib import Path

from .config import get_settings
from .schemas import ActionLog, TimelineEntry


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
            connection.execute(
                """
                CREATE TABLE IF NOT EXISTS docker_events (
                    id TEXT PRIMARY KEY,
                    time_ns INTEGER NOT NULL,
                    timestamp TEXT NOT NULL,
                    event TEXT NOT NULL,
                    container_id TEXT NOT NULL,
                    container_name TEXT NOT NULL,
                    message TEXT
                )
                """
            )
            connection.execute(
                "CREATE INDEX IF NOT EXISTS docker_events_time ON docker_events (time_ns)"
            )
            connection.execute(
                "CREATE INDEX IF NOT EXISTS docker_events_timestamp ON docker_events (timestamp)"
            )
            connection.execute(
                "CREATE INDEX IF NOT EXISTS action_logs_timestamp ON action_logs (timestamp)"
            )
            connection.execute(
                "CREATE INDEX IF NOT EXISTS docker_events_container_time ON docker_events (container_id, timestamp)"
            )
            connection.execute(
                "CREATE INDEX IF NOT EXISTS action_logs_container_time ON action_logs (container_id, timestamp)"
            )
            connection.commit()

    def latest_event_second(self) -> int:
        with self._connect() as connection:
            time_ns = connection.execute("SELECT MAX(time_ns) FROM docker_events").fetchone()[0]
        return time_ns // 1_000_000_000 if time_ns is not None else 1

    def log_docker_events(self, entries: list[tuple]) -> None:
        if not entries:
            return
        with self._connect() as connection:
            connection.executemany(
                """
                INSERT INTO docker_events (id, time_ns, timestamp, event, container_id, container_name, message)
                VALUES (?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT(id) DO NOTHING
                """,
                entries,
            )

    def list_timeline(self, limit: int, container_id: str | None) -> list[TimelineEntry]:
        condition = "WHERE container_id = :container_id" if container_id is not None else ""
        with self._connect() as connection:
            connection.row_factory = sqlite3.Row
            rows = connection.execute(
                f"""
                SELECT 'docker:' || id AS id, timestamp, 'docker' AS source, event,
                       container_id, container_name, message, NULL AS success
                FROM docker_events
                {condition}
                UNION ALL
                SELECT 'manual:' || id AS id, timestamp, 'manual' AS source, action AS event,
                       container_id, container_name, message, success
                FROM action_logs
                {condition}
                ORDER BY timestamp DESC, id DESC
                LIMIT :limit
                """,
                {"limit": limit, "container_id": container_id},
            ).fetchall()
        return [TimelineEntry(**dict(row)) for row in rows]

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
