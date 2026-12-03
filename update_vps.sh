#!/usr/bin/env bash
set -Eeuo pipefail

cd "$(dirname "${BASH_SOURCE[0]}")"

fail() {
  printf '[atualizacao][erro] %s\n' "$1" >&2
  exit 1
}

[[ "$(git branch --show-current)" == "main" ]] || fail "Use a branch main na VPS."
[[ -z "$(git status --porcelain --untracked-files=no)" ]] || fail "A copia da VPS tem alteracoes locais em arquivos versionados."

printf '[atualizacao] Buscando origin/main...\n'
git fetch origin main
git merge-base --is-ancestor HEAD FETCH_HEAD || fail "A branch local tem commits que nao estao em origin/main."
git merge --ff-only FETCH_HEAD

printf '[atualizacao] Aplicando a revisao %s...\n' "$(git rev-parse --short HEAD)"
exec bash ./deploy_vps.sh --skip-pull
