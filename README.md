# Docker Monitor

App web para monitorar containers Docker em VPS Linux com:
- visualizacao de status em tempo real
- acoes manuais de start, stop e restart
- historico persistente de acoes (SQLite)
- autenticacao por token Bearer na API
- backend em Python (FastAPI)
- frontend em Node/React

## Arquitetura
- `backend`: API para listar containers, executar acoes e registrar historico.
- `frontend`: dashboard web consumindo a API.
- comunicacao interna via Docker Compose.

## Requisitos
- Docker Engine + Docker Compose plugin
- acesso ao socket Docker em `/var/run/docker.sock`

## Deploy unico na VPS (Traefik + HTTPS)
Use o script `deploy_vps.sh`:

1. `chmod +x deploy_vps.sh`
2. `./deploy_vps.sh`

Arquivos usados no deploy:
- `.env.prod` (criado automaticamente de `.env.prod.example`)
- `docker-compose.yml`
- `docker-compose.traefik.yml`

Variaveis de `.env.prod`:
- `MONITOR_DOMAIN` (padrao: `monitor.nexusdataanalytics.tech`)
- `MONITOR_TRAEFIK_CONTAINER` (padrao: `traefik-1vlh-traefik-1`)
- `MONITOR_TRAEFIK_CERTRESOLVER` (padrao: `letsencrypt`)
- `MONITOR_TRAEFIK_CONSTRAINT_LABEL` (opcional; auto-detectado quando o Traefik usa constraints)
- `BACKEND_PORT` (padrao: `18000`, bind local)

Depois do deploy:
- Dashboard: `https://MONITOR_DOMAIN`
- API health local: `http://127.0.0.1:BACKEND_PORT/api/health`

## Variaveis de ambiente (backend/.env)
- `APP_NAME`: nome da aplicacao
- `ENVIRONMENT`: ambiente (ex.: production)
- `CORS_ORIGINS`: lista JSON de origens permitidas
- `DOCKER_BASE_URL`: opcional; para daemon remoto (`tcp://host:2375`)
- `CONTAINERS_SHOW_STOPPED`: `true/false`
- `API_AUTH_TOKEN`: token Bearer para proteger a API (vazio desativa auth)
- `ACTION_HISTORY_DB_PATH`: caminho do SQLite de historico

## Endpoints principais
- `GET /api/health`
- `GET /api/containers?show_stopped=true`
- `GET /api/actions?limit=20`
- `POST /api/containers/{container_id}/start`
- `POST /api/containers/{container_id}/stop`
- `POST /api/containers/{container_id}/restart`

## Desenvolvimento local
### Backend
1. `cd backend`
2. `python -m venv .venv`
3. `.venv\\Scripts\\activate` (Windows) ou `source .venv/bin/activate` (Linux)
4. `pip install -r requirements.txt`
5. `uvicorn app.main:app --reload --port 8000`

### Frontend
1. `cd frontend`
2. `npm install`
3. `npm run dev`
4. abra `http://localhost:5177` (ou proxima porta livre)

## Seguranca recomendada
- restringir acesso ao painel (VPN, IP allowlist ou autenticacao)
- nao expor Docker daemon remoto sem TLS
