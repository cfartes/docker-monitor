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
