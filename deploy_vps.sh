#!/usr/bin/env bash
set -Eeuo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$ROOT_DIR"

BACKEND_ENV_FILE="$ROOT_DIR/backend/.env"
BACKEND_ENV_EXAMPLE="$ROOT_DIR/backend/.env.example"

FRONTEND_PORT="${FRONTEND_PORT:-8080}"
BACKEND_PORT="${BACKEND_PORT:-18000}"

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

deploy_stack() {
  log "Subindo stack com Docker Compose..."
  FRONTEND_PORT="$FRONTEND_PORT" BACKEND_PORT="$BACKEND_PORT" docker compose up -d --build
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
  printf '  Dashboard: http://SEU_IP:%s\n' "$FRONTEND_PORT"
  printf '  API (local): http://127.0.0.1:%s/api/health\n\n' "$BACKEND_PORT"
}

main() {
  ensure_command docker
  ensure_command curl
  ensure_command openssl
  ensure_docker_compose

  ensure_backend_env
  ensure_api_token
  deploy_stack
  show_status
  health_check
  print_summary
}

main "$@"
