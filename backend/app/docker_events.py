import logging
import sqlite3
from contextlib import closing
from datetime import datetime, timezone
from threading import Event, Thread
from time import time
from typing import Literal, NamedTuple

from docker.errors import DockerException
from requests.exceptions import RequestException

from .action_history import ActionHistoryService
from .docker_service import DockerService

logger = logging.getLogger(__name__)
POLL_SECONDS = 5
EVENTS = {
    "create", "destroy", "start", "stop", "restart", "die", "oom",
    "health_status: healthy", "health_status: unhealthy",
}


class DockerEvent(NamedTuple):
    id: str
    time_ns: int
    timestamp: str
    event: str
    container_id: str
    container_name: str
    message: str | None


def parse_event(raw: dict) -> DockerEvent | None:
    event = raw.get("Action")
    if event not in EVENTS:
        return None

    actor = raw.get("Actor") or {}
    container_id = actor.get("ID")
    time_ns = raw.get("timeNano")
    if not container_id or not isinstance(time_ns, int) or time_ns <= 0:
        return None

    attributes = actor.get("Attributes") or {}
    seconds, nanoseconds = divmod(time_ns, 1_000_000_000)
    timestamp = datetime.fromtimestamp(seconds, tz=timezone.utc).replace(
        microsecond=nanoseconds // 1_000,
    )
    exit_code = attributes.get("exitCode")
    message = f"Código de saída: {exit_code}" if event == "die" and exit_code is not None else None
    return DockerEvent(
        f"{time_ns}:{container_id}:{event}", time_ns, timestamp.isoformat(timespec="microseconds"),
        event, container_id, attributes.get("name") or container_id[:12], message,
    )


class DockerEventCollector:
    status: Literal["starting", "connected", "unavailable"] = "starting"

    def __init__(self) -> None:
        self._stop = Event()
        self._thread = Thread(target=self._collect, name="docker-events", daemon=True)

    def start(self) -> None:
        self._thread.start()

    def stop(self) -> None:
        self._stop.set()
        self._thread.join(timeout=1)

    def _collect(self) -> None:
        history = None
        since = None
        while not self._stop.is_set():
            try:
                if history is None:
                    history = ActionHistoryService()
                if since is None:
                    since = history.latest_event_second()
                until = int(time()) - 1
                with closing(DockerService(timeout=POLL_SECONDS).client) as client:
                    with closing(client.events(
                        since=min(since, until - 1), until=until, filters={"type": "container"}, decode=True,
                    )) as events:
                        entries = [event for raw in events if (event := parse_event(raw)) is not None]

                if self._stop.is_set():
                    return
                history.log_docker_events(entries)
                # Docker accepts second-based windows here. Replay the boundary and deduplicate by event ID.
                since = until - 1
                self.status = "connected"
            except (DockerException, RequestException, OSError, sqlite3.Error) as exc:
                if self.status != "unavailable":
                    logger.warning("Coleta de eventos do Docker indisponível: %s", exc)
                self.status = "unavailable"
            self._stop.wait(POLL_SECONDS)
