#!/usr/bin/env bash
set -euo pipefail

REMOTE_HOST="${REMOTE_HOST:-disordr@192.168.0.192}"
SSH_KEY="${SSH_KEY:-$HOME/.ssh/id_ed25519_quantbot}"
REMOTE_DIR="${REMOTE_DIR:-/opt/agendetect}"
REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

SSH_OPTS=(-i "${SSH_KEY}" -o StrictHostKeyChecking=accept-new -o ConnectTimeout=10)

echo "==> [1/5] Preparing ${REMOTE_HOST} packages, disabling desktop sleep, and creating ${REMOTE_DIR}..."
ssh "${SSH_OPTS[@]}" "${REMOTE_HOST}" "
  sudo DEBIAN_FRONTEND=noninteractive apt-get update -qq
  sudo DEBIAN_FRONTEND=noninteractive apt-get install -y -qq docker-compose-v2 caddy curl jq rsync certbot python3-certbot-dns-route53 || \
  sudo DEBIAN_FRONTEND=noninteractive apt-get install -y -qq docker-compose-plugin caddy curl jq rsync
  sudo usermod -aG docker disordr || true
  # Prevent Ubuntu desktop auto-suspend from taking down agendetect.com
  sudo systemctl mask sleep.target suspend.target hibernate.target hybrid-sleep.target || true
  sudo mkdir -p ${REMOTE_DIR}
  sudo chown -R disordr:disordr ${REMOTE_DIR}
"

echo "==> [2/5] Syncing AgenDetect monorepo to ${REMOTE_HOST}:${REMOTE_DIR}..."
rsync -az --delete \
  --exclude 'node_modules' \
  --exclude '.next' \
  --exclude '.venv' \
  --exclude '__pycache__' \
  --exclude '.git' \
  -e "ssh ${SSH_OPTS[*]}" \
  "${REPO_ROOT}/" "${REMOTE_HOST}:${REMOTE_DIR}/"

echo "==> [3/5] Ensuring production .env exists..."
ssh "${SSH_OPTS[@]}" "${REMOTE_HOST}" "
  cd ${REMOTE_DIR}
  if [[ ! -f .env ]]; then
    cp .env.example .env
  fi
"

echo "==> [4/5] Building and launching Docker Compose stack on ${REMOTE_HOST}..."
ssh "${SSH_OPTS[@]}" "${REMOTE_HOST}" "
  cd ${REMOTE_DIR}
  sudo docker compose up -d --build --remove-orphans
  sudo docker compose ps
"

echo "==> [5/6] Provisioning Wildcard TLS via Route 53 DNS-01 (if AWS creds present) and configuring Caddy..."
ssh "${SSH_OPTS[@]}" "${REMOTE_HOST}" "
  sudo mkdir -p /etc/caddy/certs
  if [[ ! -f /etc/letsencrypt/live/agendetect.com/fullchain.pem ]] && command -v certbot >/dev/null 2>&1; then
    echo 'Attempting Let'\''s Encrypt DNS-01 wildcard cert via Route 53...'
    sudo -E certbot certonly --non-interactive --agree-tos -m admin@agendetect.com \
      --dns-route53 \
      -d agendetect.com -d '*.agendetect.com' || echo 'DNS-01 wildcard skipped; Caddy native ACME will handle TLS over ports 80/443.'
  fi

  sudo cp ${REMOTE_DIR}/deploy/Caddyfile /etc/caddy/Caddyfile
  if [[ -f /etc/letsencrypt/live/agendetect.com/fullchain.pem ]]; then
    sudo cp /etc/letsencrypt/live/agendetect.com/fullchain.pem /etc/caddy/certs/fullchain.pem
    sudo cp /etc/letsencrypt/live/agendetect.com/privkey.pem /etc/caddy/certs/privkey.pem
    sudo chown -R caddy:caddy /etc/caddy/certs
    sudo chmod 600 /etc/caddy/certs/privkey.pem
    # Inject wildcard cert directive into TLS site blocks if not already injected
    sudo python3 -c '
p = \"/etc/caddy/Caddyfile\"
s = open(p).read()
needle = \"encode zstd gzip\"
tls_line = \"tls /etc/caddy/certs/fullchain.pem /etc/caddy/certs/privkey.pem\n\tencode zstd gzip\"
# Apply only to the first 3 HTTPS blocks (agendetect.com, edge, demo), leaving http:// block untouched
parts = s.split(\"http://192.168.0.192\")
parts[0] = parts[0].replace(needle, tls_line)
open(p, \"w\").write(\"http://192.168.0.192\".join(parts))
'
    # Add renewal deploy hook
    sudo mkdir -p /etc/letsencrypt/renewal-hooks/deploy
    printf '#!/usr/bin/env bash\ncp /etc/letsencrypt/live/agendetect.com/fullchain.pem /etc/caddy/certs/\ncp /etc/letsencrypt/live/agendetect.com/privkey.pem /etc/caddy/certs/\nchown -R caddy:caddy /etc/caddy/certs\nsystemctl reload caddy\n' | sudo tee /etc/letsencrypt/renewal-hooks/deploy/agendetect-caddy.sh >/dev/null
    sudo chmod +x /etc/letsencrypt/renewal-hooks/deploy/agendetect-caddy.sh
  fi

  sudo systemctl enable caddy
  sudo systemctl reload caddy || sudo systemctl restart caddy
"

echo "==> [6/6] Verifying live endpoints on ${REMOTE_HOST}..."
ssh "${SSH_OPTS[@]}" "${REMOTE_HOST}" "
  sleep 3
  curl -fsS http://127.0.0.1:8080/_ag/health && echo ''
  curl -fsSI http://127.0.0.1:3100 | head -n 5
  curl -fsSI http://127.0.0.1:80 | head -n 5
"

echo "==> Deployment complete!"
