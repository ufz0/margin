#!/usr/bin/env bash
set -euo pipefail

readonly APP_NAME="Margin"
readonly APP_SLUG="margin"
readonly ENV_PREFIX="MARGIN"
readonly COMPOSE_FILE="docker-compose.yml"
readonly DEFAULT_PORT="3005"
readonly HEALTH_PATH="/api/health"
readonly DATA_DIRS=(data)

project_dir=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
cd "$project_dir"

if ! command -v docker >/dev/null 2>&1; then
    printf 'Docker is required but was not found on PATH.\n' >&2
    exit 1
fi

if ! docker info >/dev/null 2>&1; then
    printf 'Docker is installed but the daemon is not reachable. Start Docker and try again.\n' >&2
    exit 1
fi

if ! command -v curl >/dev/null 2>&1; then
    printf 'curl is required to wait for the health check.\n' >&2
    exit 1
fi

if docker compose version >/dev/null 2>&1; then
    compose=(docker compose)
elif command -v docker-compose >/dev/null 2>&1; then
    compose=(docker-compose)
else
    printf 'Docker Compose is required. Install the Docker Compose plugin or docker-compose.\n' >&2
    exit 1
fi

# Compose substitutes these values. Defaults keep a direct `docker compose up`
# usable, while this script supplies the host user's IDs for bind-mount ownership.
uid_var="${ENV_PREFIX}_UID"
gid_var="${ENV_PREFIX}_GID"
bind_var="${ENV_PREFIX}_BIND"
port_var="${ENV_PREFIX}_PORT"
export "$uid_var=${!uid_var:-$(id -u)}"
export "$gid_var=${!gid_var:-$(id -g)}"
export "$bind_var=${!bind_var:-0.0.0.0}"
export "$port_var=${!port_var:-$DEFAULT_PORT}"

bind_host=${!bind_var}
app_port=${!port_var}

if ((${#DATA_DIRS[@]})); then
    mkdir -p "${DATA_DIRS[@]}"
fi

printf 'Removing any existing %s containers ...\n' "$APP_NAME"
"${compose[@]}" -f "$COMPOSE_FILE" down --remove-orphans >/dev/null 2>&1 || true
docker rm -f "$APP_SLUG" >/dev/null 2>&1 || true

printf 'Building %s from scratch (no cache) ...\n' "$APP_NAME"
"${compose[@]}" -f "$COMPOSE_FILE" build --pull --no-cache

printf 'Starting %s ...\n' "$APP_NAME"
"${compose[@]}" -f "$COMPOSE_FILE" up -d --force-recreate --remove-orphans

display_host=$bind_host
if [[ $display_host == '0.0.0.0' || $display_host == '::' ]]; then
    display_host=127.0.0.1
fi
url="http://${display_host}:${app_port}"
health_url="${url}${HEALTH_PATH}"

printf 'Waiting for %s ...\n' "$health_url"
for _ in $(seq 1 60); do
    if curl -fsS --max-time 2 "$health_url" >/dev/null 2>&1; then
        printf '\n%s is running.\n' "$APP_NAME"
        printf 'URL: %s\n' "$url"
        printf 'Health: %s\n' "$health_url"
        for dir in "${DATA_DIRS[@]}"; do
            printf 'Data: %s\n' "$project_dir/$dir"
        done
        printf 'Logs: %s -f %s logs -f\n' "${compose[*]}" "$COMPOSE_FILE"
        printf 'Stop: %s -f %s down\n' "${compose[*]}" "$COMPOSE_FILE"
        exit 0
    fi
    sleep 1
done

printf 'The container did not become healthy in time.\n' >&2
"${compose[@]}" -f "$COMPOSE_FILE" ps >&2 || true
"${compose[@]}" -f "$COMPOSE_FILE" logs --tail=80 >&2 || true
exit 1
