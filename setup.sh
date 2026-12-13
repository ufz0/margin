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

# Snapshot the image IDs this build will replace. The names come from the
# compose config itself, so the sweep survives image renames and also catches
# images left behind when the stack is stopped.
OLD_IMAGE_IDS=()
while IFS= read -r image_name; do
  [[ -z "$image_name" ]] && continue
  image_id="$(docker image inspect --format '{{.Id}}' "$image_name" 2>/dev/null || true)"
  [[ -n "$image_id" ]] && OLD_IMAGE_IDS+=("$image_id")
done < <("${COMPOSE[@]}" config --images 2>/dev/null | sort -u)

# Always rebuild from scratch so no previous layer is reused.
"${COMPOSE[@]}" build --no-cache

# Recreate the containers so the running stack picks up the fresh images.
"${COMPOSE[@]}" up -d --force-recreate --remove-orphans

# The rebuild re-tags the service images, stranding the previous ones as
# <none>. Remove the replaced images so repeated builds do not pile them up;
# an image that any container still references (running or stopped) stays.
if [[ ${#OLD_IMAGE_IDS[@]} -gt 0 ]]; then
  REMOVED=0
  for image_id in "${OLD_IMAGE_IDS[@]}"; do
    if [[ -z "$(docker ps -aq --filter "ancestor=$image_id")" ]]; then
      if docker image rm "$image_id" >/dev/null 2>&1; then
        REMOVED=$((REMOVED + 1))
      fi
    fi
  done
  if [[ "$REMOVED" -gt 0 ]]; then
    echo "Removed $REMOVED image(s) left behind by previous builds."
  fi
fi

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
