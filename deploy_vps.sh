#!/usr/bin/env bash
set -Eeuo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$ROOT_DIR"

BACKEND_ENV_FILE="$ROOT_DIR/backend/.env"
BACKEND_ENV_EXAMPLE="$ROOT_DIR/backend/.env.example"

APP_DOMAIN="${APP_DOMAIN:-monitor.nexusdataanalytics.tech}"
APP_SCHEME="${APP_SCHEME:-https}"
FRONTEND_PORT="${FRONTEND_PORT:-8080}"
BACKEND_PORT="${BACKEND_PORT:-18000}"
CADDY_CONTAINER="${CADDY_CONTAINER:-iaops-caddy}"
CADDY_NETWORK="${CADDY_NETWORK:-iaops-intelligence_default}"
CONNECT_TO_CADDY_NETWORK="${CONNECT_TO_CADDY_NETWORK:-true}"

log() {
  printf '[deploy] %s\n' "$1"
}

fail() {
  printf '[deploy][erro] %s\n' "$1" >&2
  exit 1
}

ensure_command() {
  command -v "$1" >/dev/null 2>&1 || fail "Comando obrigatorio nao encontrado: $1"
}

ensure_docker_compose() {
  if docker compose version >/dev/null 2>&1; then
    return
  fi
  fail "Docker Compose plugin nao encontrado. Instale o Compose v2."
}

ensure_backend_env() {
  if [[ ! -f "$BACKEND_ENV_FILE" ]]; then
    [[ -f "$BACKEND_ENV_EXAMPLE" ]] || fail "Arquivo base nao encontrado: backend/.env.example"
    cp "$BACKEND_ENV_EXAMPLE" "$BACKEND_ENV_FILE"
    log "Arquivo backend/.env criado a partir do exemplo."
  fi
}

ensure_api_token() {
  local current_token
  current_token="$(grep -E '^API_AUTH_TOKEN=' "$BACKEND_ENV_FILE" | sed 's/^API_AUTH_TOKEN=//')"

  if [[ -z "${current_token}" || "${current_token}" == "change-me" ]]; then
    local generated
    generated="$(openssl rand -hex 24)"

    if grep -qE '^API_AUTH_TOKEN=' "$BACKEND_ENV_FILE"; then
      sed -i "s|^API_AUTH_TOKEN=.*$|API_AUTH_TOKEN=${generated}|" "$BACKEND_ENV_FILE"
    else
      printf '\nAPI_AUTH_TOKEN=%s\n' "$generated" >>"$BACKEND_ENV_FILE"
    fi

    log "API_AUTH_TOKEN atualizado automaticamente."
    log "Token atual: ${generated}"
  else
    log "API_AUTH_TOKEN ja configurado."
  fi
}

set_cors_origins() {
  if [[ -z "${APP_DOMAIN}" ]]; then
    log "APP_DOMAIN vazio; mantendo CORS_ORIGINS atual."
    return
  fi

  local cors_value
  cors_value="[\"${APP_SCHEME}://${APP_DOMAIN}\",\"http://${APP_DOMAIN}\"]"

  if grep -qE '^CORS_ORIGINS=' "$BACKEND_ENV_FILE"; then
    sed -i "s|^CORS_ORIGINS=.*$|CORS_ORIGINS=${cors_value}|" "$BACKEND_ENV_FILE"
  else
    printf '\nCORS_ORIGINS=%s\n' "$cors_value" >>"$BACKEND_ENV_FILE"
  fi

  log "CORS_ORIGINS ajustado para o dominio ${APP_DOMAIN}."
}

deploy_stack() {
  log "Subindo stack com Docker Compose..."
  FRONTEND_PORT="$FRONTEND_PORT" BACKEND_PORT="$BACKEND_PORT" docker compose up -d --build
}

connect_frontend_to_caddy_network() {
  if [[ "$CONNECT_TO_CADDY_NETWORK" != "true" ]]; then
    log "Conexao automatica com rede do Caddy desativada (CONNECT_TO_CADDY_NETWORK=false)."
    return
  fi

  if ! docker ps --format '{{.Names}}' | grep -qx "$CADDY_CONTAINER"; then
    log "Container do Caddy nao encontrado ($CADDY_CONTAINER). Pulando conexao de rede."
    return
  fi

  if ! docker network inspect "$CADDY_NETWORK" >/dev/null 2>&1; then
    log "Rede do Caddy nao encontrada ($CADDY_NETWORK). Pulando conexao de rede."
    return
  fi

  if docker inspect docker-monitor-frontend --format '{{json .NetworkSettings.Networks}}' | grep -q "\"$CADDY_NETWORK\""; then
    log "Frontend ja conectado na rede $CADDY_NETWORK."
    return
  fi

  docker network connect "$CADDY_NETWORK" docker-monitor-frontend
  log "Frontend conectado na rede do Caddy: $CADDY_NETWORK."
}

show_status() {
  log "Status dos servicos:"
  docker compose ps
}

health_check() {
  local health_url="http://127.0.0.1:${BACKEND_PORT}/api/health"
  local max_attempts=25
  local attempt=1

  log "Aguardando backend ficar saudavel em ${health_url} ..."
  until curl -fsS "$health_url" >/dev/null 2>&1; do
    if (( attempt >= max_attempts )); then
      fail "Backend nao respondeu ao health check apos ${max_attempts} tentativas."
    fi
    attempt=$((attempt + 1))
    sleep 2
  done

  log "Health check OK."
}

print_summary() {
  log "Deploy concluido."
  printf '\nAcesso:\n'
  if [[ -n "${APP_DOMAIN}" ]]; then
    printf '  Dashboard: %s://%s\n' "$APP_SCHEME" "$APP_DOMAIN"
  else
    printf '  Dashboard: http://SEU_IP:%s\n' "$FRONTEND_PORT"
  fi
  printf '  Frontend local: http://127.0.0.1:%s\n' "$FRONTEND_PORT"
  printf '  API (local): http://127.0.0.1:%s/api/health\n\n' "$BACKEND_PORT"

  if [[ "$CONNECT_TO_CADDY_NETWORK" == "true" ]]; then
    printf 'Bloco sugerido para Caddyfile:\n'
    printf '%s {\n' "$APP_DOMAIN"
    printf '    reverse_proxy docker-monitor-frontend:80\n'
    printf '}\n\n'
  fi
}

main() {
  ensure_command docker
  ensure_command curl
  ensure_command openssl
  ensure_docker_compose

  ensure_backend_env
  ensure_api_token
  set_cors_origins
  deploy_stack
  connect_frontend_to_caddy_network
  show_status
  health_check
  print_summary
}

main "$@"
