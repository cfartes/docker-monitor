from datetime import datetime, timezone

from fastapi import Depends, FastAPI, Header, HTTPException, Request
from fastapi.middleware.cors import CORSMiddleware

from .action_history import ActionHistoryService
from .config import get_settings
from .docker_service import DockerService
from .schemas import ActionLog, ContainerActionResponse, ContainerInfo

settings = get_settings()
app = FastAPI(title=settings.app_name)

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
