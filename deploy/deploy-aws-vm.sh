#!/usr/bin/env bash
set -euo pipefail

VM_IP="${VM_IP:-52.25.121.161}"
REMOTE_USER="${REMOTE_USER:-ubuntu}"
REMOTE_HOST="${REMOTE_USER}@${VM_IP}"
SSH_KEY="${SSH_KEY:-$HOME/.ssh/id_ed25519_quantbot}"
REMOTE_DIR="${REMOTE_DIR:-/opt/agendetect}"
REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

SSH_OPTS=(-i "${SSH_KEY}" -o StrictHostKeyChecking=accept-new -o ConnectTimeout=12)

echo "==> [1/5] Waiting for SSH on ${REMOTE_HOST} and installing Docker + Caddy..."
for i in $(seq 1 20); do
  if ssh "${SSH_OPTS[@]}" "${REMOTE_HOST}" "echo SSH_READY" >/dev/null 2>&1; then
    break
  fi
  echo "  waiting for cloud-init SSH (${i})..."
  sleep 4
done

ssh "${SSH_OPTS[@]}" "${REMOTE_HOST}" "
  set -e
  if ! command -v docker >/dev/null 2>&1; then
    sudo DEBIAN_FRONTEND=noninteractive apt-get update -qq
    sudo DEBIAN_FRONTEND=noninteractive apt-get install -y -qq ca-certificates curl gnupg lsb-release rsync jq debian-keyring debian-archive-keyring apt-transport-https caddy docker.io docker-compose-v2
  fi
  sudo systemctl enable --now docker
  sudo usermod -aG docker ${REMOTE_USER} || true
  sudo mkdir -p ${REMOTE_DIR}
  sudo chown -R ${REMOTE_USER}:${REMOTE_USER} ${REMOTE_DIR}
"

echo "==> [2/5] Syncing AgenDetect monorepo to ${REMOTE_HOST}:${REMOTE_DIR}..."
rsync -az --delete \
  --exclude 'node_modules' \
  --exclude '.next' \
  --exclude '.venv' \
  --exclude '__pycache__' \
  --exclude '.git' \
  --exclude '.env' \
  -e "ssh ${SSH_OPTS[*]}" \
  "${REPO_ROOT}/" "${REMOTE_HOST}:${REMOTE_DIR}/"

echo "==> [3/5] Writing production .env on ${REMOTE_HOST}..."
ssh "${SSH_OPTS[@]}" "${REMOTE_HOST}" "
  cat > ${REMOTE_DIR}/.env <<'EOF'
NEXT_PUBLIC_SITE_URL=https://agendetect.com
NEXT_PUBLIC_EDGE_URL=https://edge.agendetect.com
NEXT_PUBLIC_DEMO_URL=https://demo.agendetect.com
EDGE_PUBLIC_URL=https://demo.agendetect.com
SIMULATOR_SECRET=ag_sim_internal_9f4e2d1a
ADMIN_TOKEN=agendetect-admin-2026
WORKER_SHARED_SECRET=ag_rtx_worker_2026_9c4e1b
LLM_PROVIDER=ollama
OLLAMA_BASE_URL=http://127.0.0.1:11434
SIM_RPS=1.5
EOF
"

echo "==> [4/5] Building and starting full 8-service Docker Compose stack on ${REMOTE_HOST}..."
ssh "${SSH_OPTS[@]}" "${REMOTE_HOST}" "
  cd ${REMOTE_DIR}
  sudo docker compose up -d --build --remove-orphans
  sudo docker compose ps
"

echo "==> [5/5] Configuring Caddy reverse proxy & verifying internal health..."
ssh "${SSH_OPTS[@]}" "${REMOTE_HOST}" "
  sudo cp ${REMOTE_DIR}/deploy/Caddyfile /etc/caddy/Caddyfile
  sudo systemctl enable --now caddy
  sudo systemctl reload caddy || sudo systemctl restart caddy
  sleep 4
  curl -fsS http://127.0.0.1:8080/_ag/health && echo ''
  curl -fsSI http://127.0.0.1:3100 | head -n 4
  free -h
"

echo "==> AWS VM (${VM_IP}) deployment complete!"
