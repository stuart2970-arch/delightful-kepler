#!/usr/bin/env bash
# Boot local Supabase for GitHub Actions Playwright jobs: optional docker image cache, retries.
# Never targets live or staging cloud projects.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

SUPABASE_CLI_VERSION="${SUPABASE_CLI_VERSION:-3.2.0}"
SUPABASE_DOCKER_CACHE="${SUPABASE_DOCKER_CACHE:-}"
SUPABASE_DOCKER_CACHE_SAVE="${SUPABASE_DOCKER_CACHE_SAVE:-0}"

log() {
  printf '[ci-supabase-up] %s\n' "$*"
}

supabase_cli() {
  npx "supabase@${SUPABASE_CLI_VERSION}" "$@"
}

collect_supabase_images() {
  docker images --format '{{.Repository}}:{{.Tag}}' \
    | grep -E '^supabase/|^postgrest/postgrest:|^kong/kong:' \
    | grep -v '<none>' \
    | sort -u
}

load_docker_cache() {
  if [[ -z "$SUPABASE_DOCKER_CACHE" || ! -f "$SUPABASE_DOCKER_CACHE" ]]; then
    return 1
  fi
  log "Loading Supabase docker cache from ${SUPABASE_DOCKER_CACHE}"
  docker load -i "$SUPABASE_DOCKER_CACHE"
  return 0
}

save_docker_cache() {
  if [[ -z "$SUPABASE_DOCKER_CACHE" || "$SUPABASE_DOCKER_CACHE_SAVE" != "1" ]]; then
    return 0
  fi
  local images=()
  mapfile -t images < <(collect_supabase_images || true)
  if [[ "${#images[@]}" -eq 0 ]]; then
    log 'No supabase images to cache'
    return 0
  fi
  log "Saving ${#images[@]} image(s) to ${SUPABASE_DOCKER_CACHE}"
  docker save "${images[@]}" -o "$SUPABASE_DOCKER_CACHE"
}

start_supabase_with_retries() {
  local attempt=1
  local max=5
  local delay=15

  while [[ "$attempt" -le "$max" ]]; do
    log "supabase start attempt ${attempt}/${max}"
    if supabase_cli start --ignore-health-check; then
      return 0
    fi
    supabase_cli stop --no-backup 2>/dev/null || true
    attempt=$((attempt + 1))
    sleep "$delay"
    delay=$((delay < 60 ? delay * 2 : 60))
  done
  log 'supabase start failed after retries'
  return 1
}

load_docker_cache || true

if ! start_supabase_with_retries; then
  exit 1
fi

save_docker_cache || true

log 'Local db reset (migrations + seed)'
if ! supabase_cli db reset --yes; then
  log 'db reset failed'
  exit 1
fi

log 'Supabase ready for Playwright'