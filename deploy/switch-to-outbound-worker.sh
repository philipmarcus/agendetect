#!/usr/bin/env bash
# Switch 192.168.0.192 from full-stack inbound hosting to a ZERO-inbound-port
# outbound-only RTX 3080 GPU worker polling AWS Amplify over HTTPS.
# Leaves existing host services (:3000 Open WebUI and :11434 Ollama) untouched.
set -euo pipefail

REMOTE_HOST="${REMOTE_HOST:-disordr@192.168.0.192}"
SSH_KEY="${SSH_KEY:-$HOME/.ssh/id_ed25519_quantbot}"
REMOTE_DIR="${REMOTE_DIR:-/opt/agendetect}"
LOCAL_ON_SERVER="${LOCAL_ON_SERVER:-0}"
CLOUD_API_URL="${CLOUD_API_URL:-https://production.d2k6koyki9kq5u.amplifyapp.com,https://agendetect.com}"
WORKER_SHARED_SECRET="${WORKER_SHARED_SECRET:-ag_rtx_worker_2026_9c4e1b}"

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
SSH_OPTS=(-i "${SSH_KEY}" -o StrictHostKeyChecking=accept-new -o ConnectTimeout=10)

run_target() {
  local script="$1"
  if [[ "${LOCAL_ON_SERVER}" == "1" ]]; then
    bash -c "${script}"
  else
    ssh "${SSH_OPTS[@]}" "${REMOTE_HOST}" "${script}"
  fi
}

TARGET_LABEL="${REMOTE_HOST}"
if [[ "${LOCAL_ON_SERVER}" == "1" ]]; then
  TARGET_LABEL="local-server ($(hostname))"
fi

echo "==> [1/4] Stopping and removing previous full-stack AgenDetect containers on ${TARGET_LABEL}..."
run_target "
  set -euo pipefail
  if [[ -f '${REMOTE_DIR}/docker-compose.yml' ]]; then
    sudo docker compose -f '${REMOTE_DIR}/docker-compose.yml' down --remove-orphans || true
  fi
  sudo docker rm -f \
    agendetect-redis \
    agendetect-memgraph \
    agendetect-demo-target \
    agendetect-edge \
    agendetect-graph-worker \
    agendetect-adjudicator \
    agendetect-simulator \
    agendetect-dashboard 2>/dev/null || true
"

echo "==> [2/4] Stopping and disabling Caddy (:80/:443 closed; :3000 Open WebUI & :11434 Ollama untouched)..."
run_target "
  set -euo pipefail
  sudo systemctl disable --now caddy || true
  sudo mkdir -p '${REMOTE_DIR}'
  sudo chown -R \"\$(id -un):\$(id -gn)\" '${REMOTE_DIR}'
"

echo "==> [3/4] Syncing outbound GPU worker files to ${TARGET_LABEL}:${REMOTE_DIR}..."
if [[ "${LOCAL_ON_SERVER}" == "1" ]]; then
  SRC_REAL="$(cd "${REPO_ROOT}" && pwd -P)"
  DST_REAL="$(cd "${REMOTE_DIR}" && pwd -P)"
  if [[ "${SRC_REAL}" != "${DST_REAL}" ]]; then
    rsync -a --delete \
      --exclude '__pycache__' \
      --exclude '.pytest_cache' \
      "${REPO_ROOT}/adjudicator" \
      "${REPO_ROOT}/shared" \
      "${REPO_ROOT}/docker-compose.gpu-worker.yml" \
      "${REPO_ROOT}/.env.gpu-worker.example" \
      "${REMOTE_DIR}/"
    if [[ -f "${REPO_ROOT}/.dockerignore" ]]; then
      cp "${REPO_ROOT}/.dockerignore" "${REMOTE_DIR}/.dockerignore"
    fi
    if [[ -f "${REPO_ROOT}/.env.gpu-worker" ]]; then
      cp "${REPO_ROOT}/.env.gpu-worker" "${REMOTE_DIR}/.env.gpu-worker"
    fi
  fi
else
  rsync -az --delete \
    --exclude '__pycache__' \
    --exclude '.pytest_cache' \
    -e "ssh ${SSH_OPTS[*]}" \
    "${REPO_ROOT}/adjudicator" \
    "${REPO_ROOT}/shared" \
    "${REPO_ROOT}/docker-compose.gpu-worker.yml" \
    "${REPO_ROOT}/.env.gpu-worker.example" \
    "${REMOTE_HOST}:${REMOTE_DIR}/"
  if [[ -f "${REPO_ROOT}/.dockerignore" ]]; then
    rsync -az -e "ssh ${SSH_OPTS[*]}" "${REPO_ROOT}/.dockerignore" "${REMOTE_HOST}:${REMOTE_DIR}/.dockerignore"
  fi
  if [[ -f "${REPO_ROOT}/.env.gpu-worker" ]]; then
    rsync -az -e "ssh ${SSH_OPTS[*]}" "${REPO_ROOT}/.env.gpu-worker" "${REMOTE_HOST}:${REMOTE_DIR}/.env.gpu-worker"
  fi
fi

run_target "
  set -euo pipefail
  cd '${REMOTE_DIR}'
  if [[ ! -f .env.gpu-worker ]]; then
    cp .env.gpu-worker.example .env.gpu-worker
  fi
  TARGET_CLOUD_API_URL='${CLOUD_API_URL}' TARGET_WORKER_SECRET='${WORKER_SHARED_SECRET}' python3 - <<'PY'
import os
from pathlib import Path

p = Path('.env.gpu-worker')
lines = p.read_text().splitlines()
updates = {
    'CLOUD_API_URL': os.environ['TARGET_CLOUD_API_URL'],
    'WORKER_SHARED_SECRET': os.environ['TARGET_WORKER_SECRET'],
}
seen = set()
out = []
for line in lines:
    stripped = line.strip()
    if stripped and not stripped.startswith('#') and '=' in stripped:
        k = stripped.split('=', 1)[0].strip()
        if k in updates:
            out.append(f'{k}={updates[k]}')
            seen.add(k)
            continue
    out.append(line)
for k, v in updates.items():
    if k not in seen:
        out.append(f'{k}={v}')
p.write_text('\n'.join(out) + '\n')
PY
"

echo "==> [4/4] Building and starting zero-inbound-port agendetect-rtx-worker..."
run_target "
  set -euo pipefail
  cd '${REMOTE_DIR}'
  sudo docker compose -f docker-compose.gpu-worker.yml --env-file .env.gpu-worker up -d --build --remove-orphans
  sleep 4
  echo '--- Active Docker Containers (verify PORTS column is empty for agendetect-rtx-worker) ---'
  sudo docker ps --format 'table {{.Names}}\t{{.Status}}\t{{.Ports}}'
  echo '--- Recent Outbound GPU Worker Logs ---'
  sudo docker logs --tail 35 agendetect-rtx-worker
"

echo "==> Switch to outbound-only RTX 3080 GPU worker complete!"
