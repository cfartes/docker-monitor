import logging
import os
import sqlite3
from contextlib import closing
from pathlib import Path
from threading import Event, Thread
from time import time
from typing import Literal

from .config import get_settings
from .schemas import HostResourcesResponse, HostSample, HostUsageHour

logger = logging.getLogger(__name__)
SAMPLE_SECONDS = 30
HOUR_SECONDS = 3600
DAY_SECONDS = 24 * HOUR_SECONDS
HISTORY_SECONDS = 30 * DAY_SECONDS
ResourcePeriod = Literal["today", "3", "7", "15", "30"]


def read_cpu_times(path: Path) -> tuple[int, int]:
    with path.open() as source:
        label, *fields = source.readline().split()
    if label != "cpu" or len(fields) < 4:
        raise ValueError("Estatísticas de CPU inválidas")
    counters = [int(field) for field in fields[:8]]
    idle = counters[3] + (counters[4] if len(counters) > 4 else 0)
    return sum(counters), idle


def read_memory(path: Path) -> tuple[int, int]:
    values = {}
    with path.open() as source:
        for line in source:
            key, _, value = line.partition(":")
            if key in {"MemTotal", "MemAvailable"}:
                values[key] = int(value.split()[0]) * 1024
    total, available = values.get("MemTotal", 0), values.get("MemAvailable")
    if total <= 0 or available is None:
        raise ValueError("Estatísticas de memória indisponíveis")
    return max(0, total - available), total


def read_disk(path: Path) -> tuple[int, int]:
    if not hasattr(os, "statvfs"):
        raise OSError("A coleta de recursos requer um host Linux")
    disk = os.statvfs(path)
    total = disk.f_blocks * disk.f_frsize
    if total <= 0:
        raise ValueError("Capacidade do disco indisponível")
    return (disk.f_blocks - disk.f_bfree) * disk.f_frsize, total


class HostResourceStore:
    def __init__(self) -> None:
        self.path = Path(get_settings().action_history_db_path)
        self.path.parent.mkdir(parents=True, exist_ok=True)
        with closing(sqlite3.connect(self.path)) as connection:
            connection.execute(
                """
                CREATE TABLE IF NOT EXISTS host_samples (
                    timestamp INTEGER PRIMARY KEY,
                    cpu REAL NOT NULL,
                    memory_used INTEGER NOT NULL,
                    memory_total INTEGER NOT NULL,
                    disk_used INTEGER NOT NULL,
                    disk_total INTEGER NOT NULL
                )
                """
            )

    def record(self, sample: HostSample) -> None:
        with closing(sqlite3.connect(self.path)) as connection, connection:
            connection.execute(
                """
                INSERT INTO host_samples VALUES (:timestamp, :cpu, :memory_used, :memory_total, :disk_used, :disk_total)
                ON CONFLICT(timestamp) DO NOTHING
                """,
                sample.model_dump(),
            )
            connection.execute("DELETE FROM host_samples WHERE timestamp < ?", (sample.timestamp - HISTORY_SECONDS,))

    def read(self, now: int, start: int) -> tuple[HostSample | None, list[HostUsageHour]]:
        with closing(sqlite3.connect(self.path)) as connection:
            connection.row_factory = sqlite3.Row
            current = connection.execute(
                "SELECT * FROM host_samples WHERE timestamp BETWEEN ? AND ? ORDER BY timestamp DESC LIMIT 1",
                (now - HISTORY_SECONDS, now),
            ).fetchone()
            rows = connection.execute(
                """
                SELECT timestamp / :hour * :hour AS bucket,
                       AVG(cpu) AS cpu,
                       AVG(100.0 * memory_used / memory_total) AS memory,
                       AVG(100.0 * disk_used / disk_total) AS disk
                FROM host_samples
                WHERE timestamp BETWEEN :start AND :end
                GROUP BY bucket
                ORDER BY bucket
                """,
                {"hour": HOUR_SECONDS, "start": start, "end": now},
            ).fetchall()
        sample = HostSample(**dict(current)) if current else None
        history = [
            HostUsageHour(timestamp=row["bucket"], cpu=row["cpu"], memory=row["memory"], disk=row["disk"])
            for row in rows
        ]
        return sample, history


class HostResourceCollector:
    def __init__(self) -> None:
        settings = get_settings()
        self.proc_path = Path(settings.host_proc_path)
        self.disk_path = Path(settings.host_disk_path)
        self.store = None
        self.failed = False
        self._stop = Event()
        self._thread = Thread(target=self._collect, name="host-resources", daemon=True)

    def start(self) -> None:
        self._thread.start()

    def stop(self) -> None:
        self._stop.set()
        self._thread.join(timeout=1)

    def snapshot(self, period: ResourcePeriod = "15", day_start: int | None = None) -> HostResourcesResponse:
        now = int(time())
        if period == "today":
            start = day_start if day_start is not None and now - 26 * HOUR_SECONDS <= day_start <= now else now - now % DAY_SECONDS
        else:
            start = now - int(period) * DAY_SECONDS
        store = self.store
        current, history = store.read(now, start) if store else (None, [])
        if self.failed or (current and now - current.timestamp > 3 * SAMPLE_SECONDS):
            status = "unavailable"
        else:
            status = "available" if current else "collecting"
        return HostResourcesResponse(
            status=status, current=current, history=history,
            window_start=start, window_end=now,
        )

    def _collect(self) -> None:
        previous_cpu = None
        while not self._stop.is_set():
            pause = SAMPLE_SECONDS
            try:
                if self.store is None:
                    self.store = HostResourceStore()
                total, idle = read_cpu_times(self.proc_path / "stat")
                if previous_cpu is None:
                    pause = 1
                else:
                    delta_total = total - previous_cpu[0]
                    delta_idle = idle - previous_cpu[1]
                    if delta_total > 0:
                        memory_used, memory_total = read_memory(self.proc_path / "meminfo")
                        disk_used, disk_total = read_disk(self.disk_path)
                        now = int(time())
                        self.store.record(HostSample(
                            timestamp=now - now % SAMPLE_SECONDS,
                            cpu=max(0, min(100, 100 * (1 - delta_idle / delta_total))),
                            memory_used=memory_used, memory_total=memory_total,
                            disk_used=disk_used, disk_total=disk_total,
                        ))
                        self.failed = False
                previous_cpu = total, idle
            except (OSError, ValueError, sqlite3.Error) as exc:
                if not self.failed:
                    logger.warning("Coleta de recursos da VPS indisponível: %s", exc)
                self.failed = True
                previous_cpu = None
            self._stop.wait(pause)
