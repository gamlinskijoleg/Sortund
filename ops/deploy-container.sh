#!/usr/bin/env bash
# Replaces a container with a new image; if the new one does not become healthy, the previous image
# is started again. Runs on the server, the arguments go to `docker run`:
#
#   ssh server "NAME=... IMAGE=... HEALTH_URLS='...' TIMEOUT_SECONDS=... bash -s -- [docker run options]" \
#       < deploy-container.sh
#
# The container is healthy once every one of HEALTH_URLS (separated by spaces) answers with a 2xx status.
set -euo pipefail

read -ra urls <<<"$HEALTH_URLS"
run_options=("$@")
repo=${IMAGE%:*}

start() {
    docker rm -f "$NAME" >/dev/null 2>&1 || true
    docker run -d --name "$NAME" --network sortund-net --log-driver journald \
        --restart unless-stopped "${run_options[@]}" "$1"
}

healthy() {
    local deadline=$((SECONDS + TIMEOUT_SECONDS))
    until curl -fsS --fail-early --connect-timeout 3 --max-time 5 "${urls[@]}" >/dev/null 2>&1; do
        # Fail fast if the container already crashed on startup instead of waiting out TIMEOUT_SECONDS.
        if [ "$(docker inspect -f '{{.State.Running}}' "$NAME" 2>/dev/null || echo false)" != "true" ]; then
            return 1
        fi
        ((SECONDS < deadline)) || return 1
        sleep 3
    done
}

docker network create sortund-net >/dev/null 2>&1 || true
previous=$(docker inspect -f '{{.Config.Image}}' "$NAME" 2>/dev/null || true)
docker pull "$IMAGE"

if start "$IMAGE" && healthy; then
    echo "$NAME is healthy ($IMAGE)"
    # Keep the new and the previous image (for the next rollback), drop older ones.
    docker images "$repo" --format '{{.Repository}}:{{.Tag}}' |
        grep -vxF -e "$IMAGE" -e "${previous:-none}" | xargs -r docker rmi >/dev/null 2>&1 || true
    docker image prune -f >/dev/null
    exit 0
fi

echo "$NAME did not become healthy"
docker logs --tail 100 "$NAME" || true
if [ -n "$previous" ] && [ "$previous" != "$IMAGE" ]; then
    echo "Rolling back to $previous"
    start "$previous" && healthy && echo "Rollback is healthy" || echo "Rollback is NOT healthy either"
fi
exit 1
