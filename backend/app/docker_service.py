import docker
from docker.errors import APIError, DockerException, NotFound

from .config import get_settings
from .schemas import ContainerInfo, ContainerPort


class DockerService:
    def __init__(self, timeout: int = 60) -> None:
        settings = get_settings()
        if settings.docker_base_url:
            self.client = docker.DockerClient(base_url=settings.docker_base_url, timeout=timeout)
        else:
            self.client = docker.from_env(timeout=timeout)

    @staticmethod
    def _parse_port_binding(binding: str) -> tuple[int, str] | None:
        if "/" in binding:
            private_port_raw, proto = binding.split("/", 1)
        else:
            private_port_raw, proto = binding, "tcp"

        try:
            return int(private_port_raw), proto
        except (TypeError, ValueError):
            return None

    @staticmethod
    def _format_ports(raw_ports: dict | None, exposed_ports: dict | None) -> list[ContainerPort]:
        result: list[ContainerPort] = []
        seen: set[tuple[str | None, int, int | None, str]] = set()

        for private_binding, mappings in (raw_ports or {}).items():
            parsed = DockerService._parse_port_binding(private_binding)
            if not parsed:
                continue
            private_port, proto = parsed

            if not mappings:
                key = (None, private_port, None, proto)
                if key not in seen:
                    result.append(
                        ContainerPort(
                            ip=None,
                            private_port=private_port,
                            public_port=None,
                            type=proto,
                        )
                    )
                    seen.add(key)
                continue

            for mapping in mappings:
                public_port = mapping.get("HostPort")
                ip = mapping.get("HostIp")
                parsed_public = int(public_port) if public_port else None
                key = (ip, private_port, parsed_public, proto)
                if key not in seen:
                    result.append(
                        ContainerPort(
                            ip=ip,
                            private_port=private_port,
                            public_port=parsed_public,
                            type=proto,
                        )
                    )
                    seen.add(key)

        for exposed_binding in (exposed_ports or {}).keys():
            parsed = DockerService._parse_port_binding(exposed_binding)
            if not parsed:
                continue
            private_port, proto = parsed
            key = (None, private_port, None, proto)
            if key not in seen:
                result.append(
                    ContainerPort(
                        ip=None,
                        private_port=private_port,
                        public_port=None,
                        type=proto,
                    )
                )
                seen.add(key)

        return result

    def list_containers(self, show_stopped: bool) -> list[ContainerInfo]:
        try:
            containers = self.client.containers.list(all=show_stopped)
            collected: list[ContainerInfo] = []
            for c in containers:
                try:
                    state = c.attrs.get("State") or {}
                    collected.append(
                    ContainerInfo(
                        id=c.id,
                        short_id=c.short_id,
                        name=c.name,
                        project=str(c.labels.get("com.docker.compose.project")) if c.labels.get("com.docker.compose.project") else None,
                        service=str(c.labels.get("com.docker.compose.service")) if c.labels.get("com.docker.compose.service") else None,
                        image=c.image.tags[0] if c.image.tags else c.image.short_id,
                        state=c.status,
                        status=state.get("Status", c.status),
                        created=c.attrs.get("Created", ""),
                        ports=self._format_ports(
                            c.attrs.get("NetworkSettings", {}).get("Ports"),
                            c.attrs.get("Config", {}).get("ExposedPorts"),
                        ),
                        health=(state.get("Health") or {}).get("Status"),
                        restart_count=c.attrs.get("RestartCount"),
                        oom_killed=state.get("OOMKilled", False),
                        exit_code=state.get("ExitCode"),
                    )
                    )
                except Exception:
                    # Keep the listing available even if one container has malformed metadata.
                    collected.append(
                        ContainerInfo(
                            id=getattr(c, "id", ""),
                            short_id=getattr(c, "short_id", ""),
                            name=getattr(c, "name", "unknown"),
                            project=None,
                            service=None,
                            image="unknown",
                            state=getattr(c, "status", "unknown"),
                            status=getattr(c, "status", "unknown"),
                            created="",
                            ports=[],
                        )
                    )

            return sorted(
                collected,
                key=lambda container: container.name.lower(),
            )
        except DockerException as exc:
            raise RuntimeError(f"Falha ao listar containers: {exc}") from exc

    def run_action(self, action: str, container_id: str, timeout: int = 10) -> tuple[bool, str, str]:
        try:
            container = self.client.containers.get(container_id)
            if action == "restart":
                container.restart(timeout=timeout)
            elif action == "start":
                container.start()
            elif action == "stop":
                container.stop(timeout=timeout)
            else:
                return False, f"Acao invalida: {action}", container.name

            return True, f"Container '{container.name}' executou acao '{action}' com sucesso", container.name
        except NotFound:
            return False, "Container nao encontrado", container_id
        except APIError as exc:
            return False, f"Erro da API Docker: {exc.explanation}", container_id
        except DockerException as exc:
            return False, f"Falha ao executar acao no container: {exc}", container_id
