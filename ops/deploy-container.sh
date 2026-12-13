#!/usr/bin/env bash
# Replaces a container with a new image; if the new one does not become healthy, the previous image
# is started again. Runs on the server: ssh server 'bash -s' < deploy-container.sh ARGS
#
#   deploy-container.sh NAME IMAGE "HEALTH_URL..." TIMEOUT_SECONDS [docker run options...]
#
# The container is healthy once every HEALTH_URL answers with a 2xx status.
set -euo pipefail

name=$1
image=$2
read -ra health_urls <<<"$3"
timeout_s=$4
shift 4
run_options=("$@")
repo=${image%:*}

start() {
    docker rm -f "$name" >/dev/null 2>&1 || true
    docker run -d --name "$name" --network sortund-net --log-driver journald \
        --restart unless-stopped "${run_options[@]}" "$1"
}

healthy() {
    local deadline=$((SECONDS + timeout_s))
    until curl -fsS --fail-early --connect-timeout 3 --max-time 5 "${health_urls[@]}" >/dev/null 2>&1; do
        # Fail fast if the container already crashed on startup instead of waiting out timeout_s.
        if [ "$(docker inspect -f '{{.State.Running}}' "$name" 2>/dev/null || echo false)" != "true" ]; then
            return 1
        fi
        ((SECONDS < deadline)) || return 1
        sleep 3
    done
}

docker network create sortund-net >/dev/null 2>&1 || true
previous=$(docker inspect -f '{{.Config.Image}}' "$name" 2>/dev/null || true)
docker pull "$image"

if start "$image" && healthy; then
    echo "$name is healthy ($image)"
    # Keep the new and the previous image (for the next rollback), drop older ones.
    docker images "$repo" --format '{{.Repository}}:{{.Tag}}' |
        grep -vxF -e "$image" -e "${previous:-none}" | xargs -r docker rmi >/dev/null 2>&1 || true
    docker image prune -f >/dev/null
    exit 0
fi

echo "$name did not become healthy"
docker logs --tail 100 "$name" || true
if [ -n "$previous" ] && [ "$previous" != "$image" ]; then
    echo "Rolling back to $previous"
    start "$previous" && healthy && echo "Rollback is healthy" || echo "Rollback is NOT healthy either"
fi
exit 1
