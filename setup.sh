#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "${BASH_SOURCE[0]}")"

SERVICE="margin"
FRONTEND_SERVICE="frontend"

if ! command -v docker >/dev/null 2>&1; then
  echo "Docker is required but was not found in PATH." >&2
  exit 1
fi

if ! docker info >/dev/null 2>&1; then
  echo "Docker is installed but the daemon is not reachable. Start Docker and try again." >&2
  exit 1
fi

if docker compose version >/dev/null 2>&1; then
  COMPOSE=(docker compose)
elif command -v docker-compose >/dev/null 2>&1; then
  COMPOSE=(docker-compose)
else
  echo "Docker Compose is required. Install the Compose plugin and try again." >&2
  exit 1
fi

WAS_RUNNING=0
if "${COMPOSE[@]}" ps --status running --services 2>/dev/null | grep -qx "$SERVICE"; then
  WAS_RUNNING=1
fi

if [[ "$WAS_RUNNING" -eq 1 ]]; then
  echo "Margin is already running. Rebuilding the backend and frontend images without cache..."
else
  echo "Starting Margin. Building the backend and frontend images without cache..."
fi

# Always rebuild from scratch so no previous layer is reused.
"${COMPOSE[@]}" build --no-cache

# Recreate the containers so the running stack picks up the fresh images.
"${COMPOSE[@]}" up -d --force-recreate --remove-orphans

if command -v curl >/dev/null 2>&1; then
  MAPPING="$("${COMPOSE[@]}" port "$FRONTEND_SERVICE" 80 2>/dev/null | tail -n 1 || true)"
  HOST_PORT="${MAPPING##*:}"
  if [[ -z "$HOST_PORT" || ! "$HOST_PORT" =~ ^[0-9]+$ ]]; then
    HOST_PORT="${MARGIN_PORT:-3005}"
  fi

  READY=0
  for _ in $(seq 1 60); do
    if curl -fsS "http://127.0.0.1:${HOST_PORT}/api/health" >/dev/null 2>&1 &&
      curl -fsS "http://127.0.0.1:${HOST_PORT}/" 2>/dev/null | grep -q 'id="root"'; then
      READY=1
      break
    fi
    sleep 2
  done

  if [[ "$READY" -ne 1 ]]; then
    echo "Margin did not become healthy with the web client. Recent logs:" >&2
    "${COMPOSE[@]}" logs --tail=80 "$SERVICE" "$FRONTEND_SERVICE" >&2 || true
    exit 1
  fi

  echo "Margin frontend and API are running at http://localhost:${HOST_PORT}"
else
  echo "Margin is starting. Health check skipped because curl is not installed."
fi

"${COMPOSE[@]}" ps
