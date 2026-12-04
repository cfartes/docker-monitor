from contextlib import asynccontextmanager, closing
from datetime import datetime, timezone

from docker.errors import DockerException, NotFound
from fastapi import Depends, FastAPI, Header, HTTPException, Query, Request
from fastapi.middleware.cors import CORSMiddleware
from requests.exceptions import RequestException

from .action_history import ActionHistoryService
from .ai_settings import (
    AIRecommendation, AISettings, AISettingsStore, ModelOption, ModelRequest, ProviderError, SaveSettings,
    generate_recommendation, list_models,
)
from .assisted_restart import RestartApproval, RestartProposals, RestartResult, restart_is_eligible
from .config import get_settings
from .container_diagnosis import analyze_container
from .docker_events import DockerEventCollector
from .docker_service import DockerService
from .host_resources import HostResourceCollector, ResourcePeriod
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


def require_ai_auth(authorization: str | None = Header(default=None)) -> None:
    if not settings.api_auth_token.strip():
        raise HTTPException(status_code=503, detail="Configure o API_AUTH_TOKEN na VPS para habilitar a IA.")
    require_auth(authorization)


def model_request_key(store: AISettingsStore, request: ModelRequest) -> str:
    key = request.api_key.get_secret_value().strip() if request.api_key else ""
    key = key or store.find_key(request.provider)
    if not key or len(key) > 4096 or not key.isascii() or not key.isprintable() or " " in key:
        raise HTTPException(status_code=422, detail="Informe uma chave de API válida para o provedor.")
    return key


@app.get("/api/ai/settings", response_model=AISettings, dependencies=[Depends(require_ai_auth)])
def get_ai_settings() -> AISettings:
    return AISettingsStore().public_settings()


@app.post("/api/ai/models", response_model=list[ModelOption], dependencies=[Depends(require_ai_auth)])
def get_ai_models(request: ModelRequest) -> list[ModelOption]:
    key = model_request_key(AISettingsStore(), request)
    try:
        return list_models(request.provider, key)
    except ProviderError as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc


@app.put("/api/ai/settings", response_model=AISettings, dependencies=[Depends(require_ai_auth)])
def save_ai_settings(request: SaveSettings) -> AISettings:
    store = AISettingsStore()
    key = model_request_key(store, request)
    try:
        models = list_models(request.provider, key)
    except ProviderError as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc
    if not any(model.id == request.model for model in models):
        raise HTTPException(status_code=422, detail="O modelo selecionado não está disponível com essa chave.")
    return store.save(request.provider, request.model, key)


@app.post(
    "/api/ai/diagnosis/{container_id}",
    response_model=AIRecommendation,
    dependencies=[Depends(require_ai_auth)],
)
def get_ai_recommendation(container_id: str) -> AIRecommendation:
    credentials = AISettingsStore().active_credentials()
    if not credentials:
        raise HTTPException(status_code=409, detail="Salve um provedor e um modelo em Configurar IA.")
    diagnosis = get_container_diagnosis(container_id)
    candidate = None
    if [finding.title for finding in diagnosis.findings] == ["Health check falhou"]:
        try:
            service = DockerService(timeout=8)
            with closing(service.client):
                container = service.client.containers.get(container_id)
                if restart_is_eligible(container, diagnosis):
                    candidate = (container.id, container.name, container.attrs["State"]["StartedAt"])
        except (DockerException, RequestException):
            pass
    try:
        recommendation = generate_recommendation(*credentials, diagnosis, restart_eligible=candidate is not None)
    except ProviderError as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc

    decision, _, text = recommendation.analysis.partition("\n")
    if decision.strip() in {"ACAO: REINICIAR", "ACAO: NENHUMA"} and text.strip():
        recommendation.analysis = text.strip()
        if candidate and decision.strip() == "ACAO: REINICIAR":
            recommendation.proposal = RestartProposals().offer(*candidate)
    return recommendation


@app.post(
    "/api/ai/restart/{container_id}",
    response_model=RestartResult,
    dependencies=[Depends(require_ai_auth)],
)
def approve_ai_restart(request: Request, container_id: str, approval: RestartApproval) -> RestartResult:
    try:
        service = DockerService(timeout=20)
        with closing(service.client):
            history = get_action_history_service()
            container = service.client.containers.get(container_id)
            diagnosis = analyze_container(service, history, container.id)
            container.reload()
            if not restart_is_eligible(container, diagnosis) or not RestartProposals().claim(
                approval.proposal_id, container.id, container.attrs["State"]["StartedAt"],
            ):
                raise HTTPException(status_code=409, detail="A proposta expirou, já foi usada ou o estado do container mudou. Faça uma nova análise.")

            result = perform_container_action(request, service, history, container.id, "restart", assisted=True)
            try:
                container.reload()
                state = container.attrs.get("State") or {}
                return RestartResult(message=result.message, state=state.get("Status"),
                                     health=(state.get("Health") or {}).get("Status"))
            except (DockerException, RequestException):
                return RestartResult(message=result.message)
    except NotFound as exc:
        raise HTTPException(status_code=404, detail="Container não encontrado.") from exc
    except (DockerException, RequestException) as exc:
        raise HTTPException(status_code=503, detail="O Docker não respondeu à operação.") from exc


@app.get("/api/health")
def health() -> dict[str, str]:
    return {"status": "ok", "app": settings.app_name}


@app.get("/api/host/resources", response_model=HostResourcesResponse, dependencies=[Depends(require_auth)])
def host_resources(request: Request, period: ResourcePeriod = "15", day_start: int | None = None) -> HostResourcesResponse:
    return request.app.state.host_resources.snapshot(period, day_start)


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
    return perform_container_action(request, service, history_service, container_id, normalized_action)


def perform_container_action(
    request: Request, service: DockerService, history_service: ActionHistoryService,
    container_id: str, normalized_action: str, *, assisted: bool = False,
) -> ContainerActionResponse:
    success, message, container_name = service.run_action(action=normalized_action, container_id=container_id)
    if assisted:
        message = f"Reinício assistido por IA, aprovado no painel. {message}"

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
