import re
from datetime import datetime

from docker.errors import DockerException
from requests.exceptions import RequestException

from .action_history import ActionHistoryService
from .docker_service import DockerService
from .schemas import ContainerDiagnosis, DiagnosticEvent, DiagnosticFinding

DATABASE_SERVICES = {"db", "database", "postgres", "postgresql", "mysql", "mariadb", "mongodb"}
LOG_RULES = (
    (
        r"password authentication failed|access denied for user|authentication failed for user",
        "Falha de autenticação no banco",
        "A saída recente indica que o banco recusou a autenticação.",
        "Confira o usuário, o secret e as permissões configuradas para a aplicação.",
    ),
    (
        r"connection refused|econnrefused|connection timed out|etimedout|can't connect to .* server",
        "Falha de conexão com um serviço",
        "A saída recente contém recusa de conexão ou timeout.",
        "Verifique o destino e a porta nas configurações da aplicação e confirme se o serviço está disponível na rede do Compose.",
    ),
    (
        r"enotfound|eai_again|could not translate host name|name or service not known|temporary failure in name resolution",
        "Nome de serviço não resolvido",
        "A saída recente indica falha de resolução DNS.",
        "Confira o nome do serviço no Compose e confirme se os containers compartilham a rede esperada.",
    ),
    (
        r"no space left on device|enospc",
        "Sem espaço no sistema de arquivos",
        "A saída recente indica falta de espaço para gravar dados.",
        "Confira espaço e inodes no sistema de arquivos do volume afetado antes de tentar iniciar o container.",
    ),
    (
        r"address already in use|eaddrinuse|port is already allocated",
        "Porta já em uso",
        "O Docker ou a aplicação informou um conflito de porta.",
        "Identifique quem ocupa a porta e revise o mapeamento no Compose antes de recriar o serviço.",
    ),
)


def current_logs(container, started_at: str | None) -> str:
    since = None
    if started_at:
        try:
            started = datetime.fromisoformat(started_at.replace("Z", "+00:00"))
            if started.year > 1970:
                since = started
        except ValueError:
            pass
    data = container.logs(tail=60, since=since)
    return (data or b"")[-65536:].decode("utf-8", errors="replace")


def analyze_container(service: DockerService, history: ActionHistoryService, container_id: str) -> ContainerDiagnosis:
    container = service.client.containers.get(container_id)
    state = container.attrs.get("State") or {}
    health = state.get("Health") or {}
    status = state.get("Status", "unknown")
    exit_code = state.get("ExitCode")
    service_name = container.labels.get("com.docker.compose.service", "")
    project = container.labels.get("com.docker.compose.project")
    findings = []

    def add(title: str, evidence: str, recommendation: str) -> None:
        findings.append(DiagnosticFinding(title=title, evidence=evidence, recommendation=recommendation))

    if state.get("OOMKilled"):
        add("Encerrado por falta de memória", "O Docker marcou OOMKilled nesta execução.",
            "Compare a memória da VPS com o limite do container e revise o consumo da aplicação antes de reiniciar.")
    if status == "restarting":
        count = container.attrs.get("RestartCount")
        evidence = f"O Docker registrou {count} reinício(s) nesta instância." if isinstance(count, int) else "O Docker reporta o estado restarting."
        add("Ciclo de reinícios", evidence,
            "Verifique as falhas e os serviços relacionados abaixo antes de tentar outro reinício.")
    if isinstance(exit_code, int) and exit_code != 0 and status in {"exited", "dead", "restarting"}:
        recommendation = "Confira os eventos e os sinais da saída recente para localizar a falha de inicialização."
        if "migrat" in service_name.lower():
            recommendation = "Confira a conectividade com o banco e o estado das migrações antes de executar a tarefa novamente."
        add("Processo encerrado com erro", f"O último código de saída foi {exit_code}.", recommendation)
    if health.get("Status") == "unhealthy":
        if status == "running":
            add("Health check falhou", "O Docker reporta unhealthy com o container em execução.",
                "Confira se o endpoint ou comando de saúde está respondendo dentro do tempo configurado no Compose.")
        else:
            add("Falha no último health check", f"O Docker reteve unhealthy e o estado atual é {status}.",
                "Confira o motivo da parada nos eventos e verifique se esse serviço deveria estar ativo.")

    logs_available = False
    log_text = ""
    try:
        log_text = current_logs(container, state.get("StartedAt"))
        logs_available = bool(log_text.strip())
    except (DockerException, RequestException):
        pass

    check_output = ""
    if status == "running" and health.get("Status") == "unhealthy" and health.get("Log"):
        check_output = health["Log"][-1].get("Output") or ""
    evidence_text = "\n".join((log_text, state.get("Error") or "", check_output[-4096:]))
    for pattern, title, evidence, recommendation in LOG_RULES:
        if re.search(pattern, evidence_text, re.IGNORECASE):
            add(title, evidence, recommendation)

    if project and service_name not in DATABASE_SERVICES:
        try:
            peers = service.client.containers.list(
                all=True, sparse=True, filters={"label": f"com.docker.compose.project={project}"},
            )
            unavailable = [
                (peer.attrs.get("Names") or [peer.short_id])[0].lstrip("/")
                for peer in peers
                if peer.id != container.id
                and (peer.attrs.get("Labels") or {}).get("com.docker.compose.service") in DATABASE_SERVICES
                and peer.attrs.get("State") in {"exited", "dead", "restarting", "paused", "created"}
            ]
            if unavailable:
                add("Banco indisponível no mesmo projeto",
                    "Serviço(s) de banco fora de execução: " + ", ".join(sorted(unavailable)[:5]) + ".",
                    "Confirme se a aplicação depende desse banco. Se depender, diagnostique o banco antes de reiniciar a aplicação.")
        except (DockerException, RequestException):
            pass

    events = history.list_timeline(limit=6, container_id=container.id)
    return ContainerDiagnosis(
        container_name=container.name, state=status, findings=findings,
        recent_events=[
            DiagnosticEvent(timestamp=event.timestamp, source=event.source, event=event.event)
            for event in events
        ],
        logs_available=logs_available,
    )
