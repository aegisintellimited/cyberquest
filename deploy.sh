#!/usr/bin/env bash
set -euo pipefail

DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

echo "Pulling latest CyberQuest image from GHCR..."
docker compose -f "$DIR/docker-compose.yml" pull runtime

echo "Restarting CyberQuest runtime..."
docker compose -f "$DIR/docker-compose.yml" up -d

echo "Waiting for CyberQuest /health..."
for i in $(seq 1 15); do
  if docker exec baitquest-runtime node -e "fetch('http://127.0.0.1:8000/health').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))" 2>/dev/null; then
    docker exec baitquest-runtime node -e "fetch('http://127.0.0.1:8000/health').then(r => r.text()).then(console.log)"
    exit 0
  fi
  sleep 2
done

echo "CyberQuest did not become healthy within 30s. Recent logs:"
docker compose -f "$DIR/docker-compose.yml" logs --tail 40 runtime
exit 1
