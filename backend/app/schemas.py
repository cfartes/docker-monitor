from typing import Literal

from pydantic import BaseModel


class ContainerPort(BaseModel):
    ip: str | None
    private_port: int
    public_port: int | None
    type: str


class ContainerInfo(BaseModel):
    id: str
    short_id: str
    name: str
    project: str | None = None
    service: str | None = None
    image: str
    state: str
    status: str
    created: str
    ports: list[ContainerPort]
    health: str | None = None
    restart_count: int | None = None
    oom_killed: bool = False
    exit_code: int | None = None


class ContainerActionResponse(BaseModel):
    id: str
    name: str
    action: str
    success: bool
    message: str


class ActionLog(BaseModel):
    id: int
    timestamp: str
    action: str
    container_id: str
    container_name: str
    success: bool
    message: str
    remote_addr: str | None = None


class TimelineEntry(BaseModel):
    id: str
    timestamp: str
    source: Literal["docker", "manual"]
    event: str
    container_id: str
    container_name: str
    message: str | None
    success: bool | None


class TimelineResponse(BaseModel):
    entries: list[TimelineEntry]
    collector_status: Literal["starting", "connected", "unavailable"]


class DiagnosticFinding(BaseModel):
    title: str
    evidence: str
    recommendation: str


class DiagnosticEvent(BaseModel):
    timestamp: str
    source: Literal["docker", "manual"]
    event: str


class ContainerDiagnosis(BaseModel):
    container_name: str
    state: str
    findings: list[DiagnosticFinding]
    recent_events: list[DiagnosticEvent]
    logs_available: bool


class HostSample(BaseModel):
    timestamp: int
    cpu: float
    memory_used: int
    memory_total: int
    disk_used: int
    disk_total: int


class HostUsageHour(BaseModel):
    timestamp: int
    cpu: float
    memory: float
    disk: float


class HostResourcesResponse(BaseModel):
    status: Literal["collecting", "available", "unavailable"]
    current: HostSample | None
    history: list[HostUsageHour]
    window_start: int
    window_end: int
