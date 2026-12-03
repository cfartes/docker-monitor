from contextlib import asynccontextmanager, closing
from datetime import datetime, timezone

from docker.errors import DockerException, NotFound
from fastapi import Depends, FastAPI, Header, HTTPException, Query, Request
from fastapi.middleware.cors import CORSMiddleware
from requests.exceptions import RequestException

from .action_history import ActionHistoryService
from .config import get_settings
from .container_diagnosis import analyze_container
from .docker_events import DockerEventCollector
from .docker_service import DockerService
from .host_resources import HostResourceCollector
from .schemas import (
    ActionLog, ContainerActionResponse, ContainerDiagnosis, ContainerInfo, HostResourcesResponse, TimelineResponse,
)

settings = get_settings()


@asynccontextmanager
async def lifespan(app: FastAPI):
    collector = DockerEventCollector()
    app.state.event_collector = collector
    resources = HostResourceCollector()
    app.state.host_resources = resources
    collector.start()
    resources.start()
    try:
        yield
    finally:
        resources.stop()
        collector.stop()


app = FastAPI(title=settings.app_name, lifespan=lifespan)

app.add_middleware(
    CORSMiddleware,
    allow_origins=settings.cors_origins,
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)


def get_docker_service() -> DockerService:
    return DockerService()


def get_action_history_service() -> ActionHistoryService:
    return ActionHistoryService()


def require_auth(authorization: str | None = Header(default=None)) -> None:
    if not settings.api_auth_token:
        return

    incoming = (authorization or "").strip()
    if incoming.lower().startswith("bearer "):
        incoming = incoming[7:].strip()

    expected = settings.api_auth_token.strip()
    if incoming != expected:
        raise HTTPException(status_code=401, detail="Nao autorizado")


@app.get("/api/health")
def health() -> dict[str, str]:
    return {"status": "ok", "app": settings.app_name}


@app.get("/api/host/resources", response_model=HostResourcesResponse, dependencies=[Depends(require_auth)])
def host_resources(request: Request) -> HostResourcesResponse:
    return request.app.state.host_resources.snapshot()


@app.get("/api/containers", response_model=list[ContainerInfo], dependencies=[Depends(require_auth)])
def list_containers(show_stopped: bool | None = None) -> list[ContainerInfo]:
    service = get_docker_service()
    effective_show_stopped = settings.containers_show_stopped if show_stopped is None else show_stopped

    try:
        return service.list_containers(show_stopped=effective_show_stopped)
    except RuntimeError as exc:
        raise HTTPException(status_code=500, detail=str(exc)) from exc


@app.get("/api/actions", response_model=list[ActionLog], dependencies=[Depends(require_auth)])
def list_actions(limit: int = 50) -> list[ActionLog]:
    history_service = get_action_history_service()
    return history_service.list_actions(limit=limit)


@app.get("/api/timeline", response_model=TimelineResponse, dependencies=[Depends(require_auth)])
def list_timeline(
    request: Request,
    limit: int = Query(default=50, ge=1, le=500),
    container_id: str | None = Query(default=None, min_length=1, max_length=256),
) -> TimelineResponse:
    history = get_action_history_service()
    return TimelineResponse(
        entries=history.list_timeline(limit=limit, container_id=container_id),
        collector_status=request.app.state.event_collector.status,
    )


@app.get(
    "/api/containers/{container_id}/diagnosis",
    response_model=ContainerDiagnosis,
    dependencies=[Depends(require_auth)],
)
def get_container_diagnosis(container_id: str) -> ContainerDiagnosis:
    try:
        service = DockerService(timeout=8)
        with closing(service.client):
            return analyze_container(service, get_action_history_service(), container_id)
    except NotFound as exc:
        raise HTTPException(status_code=404, detail="Container não encontrado.") from exc
    except (DockerException, RequestException) as exc:
        raise HTTPException(status_code=503, detail="O Docker não respondeu ao diagnóstico.") from exc


@app.post(
    "/api/containers/{container_id}/{action}",
    response_model=ContainerActionResponse,
    dependencies=[Depends(require_auth)],
)
def run_container_action(request: Request, container_id: str, action: str) -> ContainerActionResponse:
    normalized_action = action.strip().lower()
    if normalized_action not in {"restart", "start", "stop"}:
        raise HTTPException(status_code=400, detail="Acao invalida. Use restart, start ou stop")

    service = get_docker_service()
    history_service = get_action_history_service()
    success, message, container_name = service.run_action(action=normalized_action, container_id=container_id)

    history_service.log_action(
        timestamp=datetime.now(timezone.utc).isoformat(),
        action=normalized_action,
        container_id=container_id,
        container_name=container_name,
        success=success,
        message=message,
        remote_addr=request.client.host if request.client else None,
    )

    if not success and "nao encontrado" in message:
        raise HTTPException(status_code=404, detail=message)

    if not success:
        raise HTTPException(status_code=500, detail=message)

    return ContainerActionResponse(
        id=container_id,
        name=container_name,
        action=normalized_action,
        success=True,
        message=message,
    )
