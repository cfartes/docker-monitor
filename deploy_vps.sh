#!/usr/bin/env bash
set -Eeuo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$ROOT_DIR"

PROD_ENV_FILE="$ROOT_DIR/.env.prod"
PROD_ENV_EXAMPLE="$ROOT_DIR/.env.prod.example"
BACKEND_ENV_FILE="$ROOT_DIR/backend/.env"
BACKEND_ENV_EXAMPLE="$ROOT_DIR/backend/.env.example"

log() {
  printf '[prod] %s\n' "$1"
}

fail() {
  printf '[prod][erro] %s\n' "$1" >&2
  exit 1
}

ensure_command() {
  command -v "$1" >/dev/null 2>&1 || fail "Comando obrigatorio nao encontrado: $1"
}

ensure_docker_compose() {
  docker compose version >/dev/null 2>&1 || fail "Docker Compose plugin nao encontrado."
}

ensure_env_files() {
  if [[ ! -f "$PROD_ENV_FILE" ]]; then
    [[ -f "$PROD_ENV_EXAMPLE" ]] || fail "Arquivo base nao encontrado: .env.prod.example"
    cp "$PROD_ENV_EXAMPLE" "$PROD_ENV_FILE"
    log ".env.prod criado a partir de .env.prod.example."
  fi

  if [[ ! -f "$BACKEND_ENV_FILE" ]]; then
    [[ -f "$BACKEND_ENV_EXAMPLE" ]] || fail "Arquivo base nao encontrado: backend/.env.example"
    cp "$BACKEND_ENV_EXAMPLE" "$BACKEND_ENV_FILE"
    log "backend/.env criado a partir de backend/.env.example."
  fi
}

normalize_line_endings() {
  local file="$1"
  [[ -f "$file" ]] || return
  sed -i 's/\r$//' "$file"
}

read_env_value() {
  local file="$1"
  local key="$2"
  grep -E "^${key}=" "$file" | tail -n1 | cut -d'=' -f2- | tr -d '\r' || true
}

upsert_env_value() {
  local file="$1"
  local key="$2"
  local value="$3"
  if grep -qE "^${key}=" "$file"; then
    sed -i "s|^${key}=.*$|${key}=${value}|" "$file"
  else
    printf '\n%s=%s\n' "$key" "$value" >>"$file"
  fi
}

normalize_prod_env() {
  upsert_env_value "$PROD_ENV_FILE" "MONITOR_DOMAIN" "$(read_env_value "$PROD_ENV_FILE" "MONITOR_DOMAIN")"
  if [[ -z "$(read_env_value "$PROD_ENV_FILE" "MONITOR_DOMAIN")" ]]; then
    upsert_env_value "$PROD_ENV_FILE" "MONITOR_DOMAIN" "monitor.nexusdataanalytics.tech"
  fi

  upsert_env_value "$PROD_ENV_FILE" "MONITOR_TRAEFIK_CONTAINER" "$(read_env_value "$PROD_ENV_FILE" "MONITOR_TRAEFIK_CONTAINER")"
  if [[ -z "$(read_env_value "$PROD_ENV_FILE" "MONITOR_TRAEFIK_CONTAINER")" ]]; then
    upsert_env_value "$PROD_ENV_FILE" "MONITOR_TRAEFIK_CONTAINER" "traefik-1vlh-traefik-1"
  fi

  upsert_env_value "$PROD_ENV_FILE" "MONITOR_TRAEFIK_CERTRESOLVER" "$(read_env_value "$PROD_ENV_FILE" "MONITOR_TRAEFIK_CERTRESOLVER")"
  if [[ -z "$(read_env_value "$PROD_ENV_FILE" "MONITOR_TRAEFIK_CERTRESOLVER")" ]]; then
    upsert_env_value "$PROD_ENV_FILE" "MONITOR_TRAEFIK_CERTRESOLVER" "letsencrypt"
  fi

  upsert_env_value "$PROD_ENV_FILE" "MONITOR_TRAEFIK_NETWORK" "$(read_env_value "$PROD_ENV_FILE" "MONITOR_TRAEFIK_NETWORK")"
  if [[ -z "$(read_env_value "$PROD_ENV_FILE" "MONITOR_TRAEFIK_NETWORK")" ]]; then
    upsert_env_value "$PROD_ENV_FILE" "MONITOR_TRAEFIK_NETWORK" "traefik-public"
  fi

  upsert_env_value "$PROD_ENV_FILE" "MONITOR_AUTO_GIT_PULL" "$(read_env_value "$PROD_ENV_FILE" "MONITOR_AUTO_GIT_PULL")"
  if [[ -z "$(read_env_value "$PROD_ENV_FILE" "MONITOR_AUTO_GIT_PULL")" ]]; then
    upsert_env_value "$PROD_ENV_FILE" "MONITOR_AUTO_GIT_PULL" "1"
  fi

  upsert_env_value "$PROD_ENV_FILE" "BACKEND_PORT" "$(read_env_value "$PROD_ENV_FILE" "BACKEND_PORT")"
  if [[ -z "$(read_env_value "$PROD_ENV_FILE" "BACKEND_PORT")" ]]; then
    upsert_env_value "$PROD_ENV_FILE" "BACKEND_PORT" "18000"
  fi
}

maybe_git_pull() {
  local auto_pull
  auto_pull="$(read_env_value "$PROD_ENV_FILE" "MONITOR_AUTO_GIT_PULL")"
  [[ -z "$auto_pull" ]] && auto_pull="1"
  if [[ "$auto_pull" != "1" ]]; then
    return
  fi

  if command -v git >/dev/null 2>&1 && [[ -d ".git" ]]; then
    log "Atualizando codigo (git fetch/pull --ff-only)..."
    git fetch --all --prune
    git pull --ff-only || log "Aviso: git pull nao aplicado (possiveis alteracoes locais)."
  fi
}

detect_traefik_network_if_missing() {
  local container
  container="$(read_env_value "$PROD_ENV_FILE" "MONITOR_TRAEFIK_CONTAINER")"

  if ! docker ps --format '{{.Names}}' | grep -qx "$container"; then
    fail "Container Traefik '${container}' nao encontrado."
  fi
}

ensure_traefik_network_exists() {
  local network
  network="$(read_env_value "$PROD_ENV_FILE" "MONITOR_TRAEFIK_NETWORK")"
  if docker network inspect "$network" >/dev/null 2>&1; then
    return
  fi
  log "Rede Traefik '$network' nao encontrada. Criando..."
  docker network create "$network" >/dev/null
}

ensure_backend_settings() {
  local domain token
  domain="$(read_env_value "$PROD_ENV_FILE" "MONITOR_DOMAIN")"
  token="$(read_env_value "$BACKEND_ENV_FILE" "API_AUTH_TOKEN")"

  if [[ -z "$token" || "$token" == "change-me" ]]; then
    token="$(openssl rand -hex 24)"
    upsert_env_value "$BACKEND_ENV_FILE" "API_AUTH_TOKEN" "$token"
    log "API_AUTH_TOKEN gerado automaticamente em backend/.env."
  fi

  upsert_env_value "$BACKEND_ENV_FILE" "CORS_ORIGINS" "[\"https://${domain}\",\"http://${domain}\"]"
}

compose_up() {
  docker compose --env-file "$PROD_ENV_FILE" -f docker-compose.yml -f docker-compose.traefik.yml config --quiet
  log "Subindo stack em modo Traefik..."
  docker compose --env-file "$PROD_ENV_FILE" -f docker-compose.yml -f docker-compose.traefik.yml up -d --build --remove-orphans
}

health_check() {
  local backend_port health_url tries
  backend_port="$(read_env_value "$PROD_ENV_FILE" "BACKEND_PORT")"
  health_url="http://127.0.0.1:${backend_port}/api/health"
  tries=30

  log "Aguardando backend ficar saudavel em ${health_url} ..."
  for ((i=1; i<=tries; i++)); do
    if curl -fsS "$health_url" >/dev/null 2>&1; then
      log "Health check OK."
      return
    fi
    sleep 2
  done
  fail "Backend nao respondeu no health check."
}

print_summary() {
  local domain resolver backend_port
  domain="$(read_env_value "$PROD_ENV_FILE" "MONITOR_DOMAIN")"
  resolver="$(read_env_value "$PROD_ENV_FILE" "MONITOR_TRAEFIK_CERTRESOLVER")"
  backend_port="$(read_env_value "$PROD_ENV_FILE" "BACKEND_PORT")"

  log "Deploy concluido."
  printf '\nAcesso:\n'
  printf '  Dashboard: https://%s\n' "$domain"
  printf '  API local: http://127.0.0.1:%s/api/health\n' "$backend_port"
  printf '  Token API: configurado em backend/.env\n'
  printf '\nTraefik:\n'
  printf '  Container: %s\n' "$(read_env_value "$PROD_ENV_FILE" "MONITOR_TRAEFIK_CONTAINER")"
  printf '  Certresolver: %s\n\n' "$resolver"
}

main() {
  local skip_pull=false
  case "${1:-}" in
    "") ;;
    --skip-pull) skip_pull=true ;;
    *) fail "Uso: bash deploy_vps.sh [--skip-pull]" ;;
  esac

  log "Inicio do deploy em $(date -u +"%Y-%m-%dT%H:%M:%SZ")"
  ensure_command docker
  ensure_command curl
  ensure_command openssl
  ensure_docker_compose
  ensure_env_files
  normalize_line_endings "$PROD_ENV_FILE"
  normalize_line_endings "$BACKEND_ENV_FILE"
  normalize_prod_env
  if [[ "$skip_pull" == false ]]; then
    maybe_git_pull
  fi
  detect_traefik_network_if_missing
  ensure_traefik_network_exists
  ensure_backend_settings
  compose_up
  health_check
  print_summary
}

main "$@"
