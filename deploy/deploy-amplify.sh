#!/usr/bin/env bash
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
DASHBOARD_DIR="${REPO_ROOT}/dashboard"

AWS_REGION_TARGET="${AG_AWS_REGION:-us-east-1}"
AMPLIFY_APP_ID="${AMPLIFY_APP_ID:-d2k6koyki9kq5u}"
AMPLIFY_BRANCH="${AMPLIFY_BRANCH:-main}"
S3_BUCKET="${AG_S3_BUCKET:-disordr}"
S3_PREFIX="${AG_S3_PREFIX:-agendetect-state}"
ADMIN_TOKEN_VAL="${ADMIN_TOKEN:-agendetect-admin-2026}"
WORKER_SECRET_VAL="${WORKER_SHARED_SECRET:-ag_rtx_worker_2026_9c4e1b}"

BUNDLE_DIR="/tmp/ag_amplify_bundle"
ZIP_PATH="/tmp/ag_amplify_deploy.zip"
ENV_JSON="$(mktemp)"
chmod 600 "${ENV_JSON}"
trap 'rm -f "${ENV_JSON}"' EXIT

echo "==> [1/5] Building Next.js 15 standalone dashboard (${DASHBOARD_DIR})..."
cd "${DASHBOARD_DIR}"
npm run build

echo "==> [2/5] Staging AWS Amplify WEB_COMPUTE bundle in ${BUNDLE_DIR}..."
rm -rf "${BUNDLE_DIR}" "${ZIP_PATH}"
mkdir -p "${BUNDLE_DIR}/static/_next" "${BUNDLE_DIR}/compute/default/.next"

cat > "${BUNDLE_DIR}/deploy-manifest.json" <<'EOF'
{
  "version": 1,
  "framework": {
    "name": "nextjs",
    "version": "15.5.31"
  },
  "routes": [
    {
      "path": "/_next/static/*",
      "target": {
        "kind": "Static",
        "cacheControl": "public, max-age=31536000, immutable"
      }
    },
    {
      "path": "/_ag/agent-guard.js",
      "target": {
        "kind": "Static",
        "cacheControl": "public, max-age=300"
      }
    },
    {
      "path": "/favicon.svg",
      "target": {
        "kind": "Static",
        "cacheControl": "public, max-age=3600"
      }
    },
    {
      "path": "/*",
      "target": {
        "kind": "Compute",
        "src": "default"
      }
    }
  ],
  "computeResources": [
    {
      "name": "default",
      "runtime": "nodejs20.x",
      "entrypoint": "server.js"
    }
  ]
}
EOF

# Static CDN assets (also placed at bundle root so manual create-deployment serves 200 OK immediately!)
cp -a "${DASHBOARD_DIR}/public/." "${BUNDLE_DIR}/static/"
cp -a "${DASHBOARD_DIR}/.next/static" "${BUNDLE_DIR}/static/_next/static"
cp -a "${DASHBOARD_DIR}/public/." "${BUNDLE_DIR}/"
mkdir -p "${BUNDLE_DIR}/_next"
cp -a "${DASHBOARD_DIR}/.next/static" "${BUNDLE_DIR}/_next/static"

# Snapshot live S3-hydrated pages & JSON endpoints from standalone server for instant CDN availability
echo "    Hydrating live S3-backed route snapshots for instant CloudFront CDN serving..."
(
  export PORT=13299
  export HOSTNAME=127.0.0.1
  export AG_AWS_ACCESS_KEY_ID="${AG_AWS_ACCESS_KEY_ID:-$(aws configure get aws_access_key_id || true)}"
  export AG_AWS_SECRET_ACCESS_KEY="${AG_AWS_SECRET_ACCESS_KEY:-$(aws configure get aws_secret_access_key || true)}"
  export AG_AWS_REGION="${AWS_REGION_TARGET}"
  export AG_S3_BUCKET="${S3_BUCKET}"
  export AG_S3_PREFIX="${S3_PREFIX}"
  export ADMIN_TOKEN="${ADMIN_TOKEN_VAL}"
  export WORKER_SHARED_SECRET="${WORKER_SECRET_VAL}"
  export AGENT_FIXTURES_PATH="${REPO_ROOT}/shared/agent-keys.demo-fixtures.json"
  export AGENT_KEYS_PATH="${REPO_ROOT}/shared/agent-keys.public.json"

  cp -a "${DASHBOARD_DIR}/public" "${DASHBOARD_DIR}/.next/standalone/public" 2>/dev/null || true
  mkdir -p "${DASHBOARD_DIR}/.next/standalone/.next"
  cp -a "${DASHBOARD_DIR}/.next/static" "${DASHBOARD_DIR}/.next/standalone/.next/static" 2>/dev/null || true

  node "${DASHBOARD_DIR}/.next/standalone/server.js" >/tmp/ag_snap_srv.log 2>&1 &
  SNAP_PID=$!
  trap 'kill ${SNAP_PID} 2>/dev/null || true' EXIT
  sleep 1.5

  mkdir -p "${BUNDLE_DIR}/dashboard" "${BUNDLE_DIR}/docs" "${BUNDLE_DIR}/demo-store" \
           "${BUNDLE_DIR}/.well-known" "${BUNDLE_DIR}/api/graph" "${BUNDLE_DIR}/api/worker" "${BUNDLE_DIR}/api/v1"

  curl -fsS http://127.0.0.1:13299/ -o "${BUNDLE_DIR}/index.html"
  curl -fsS http://127.0.0.1:13299/dashboard -o "${BUNDLE_DIR}/dashboard/index.html"
  curl -fsS http://127.0.0.1:13299/docs -o "${BUNDLE_DIR}/docs/index.html"
  curl -fsS http://127.0.0.1:13299/demo-store -o "${BUNDLE_DIR}/demo-store/index.html"
  curl -fsS http://127.0.0.1:13299/.well-known/agent-policy.json -o "${BUNDLE_DIR}/.well-known/agent-policy.json"
  curl -fsS http://127.0.0.1:13299/api/overview -o "${BUNDLE_DIR}/api/overview.json"
  curl -fsS http://127.0.0.1:13299/api/graph/subgraph -o "${BUNDLE_DIR}/api/graph/subgraph.json"
  curl -fsS http://127.0.0.1:13299/api/registry -o "${BUNDLE_DIR}/api/registry.json"
  curl -fsS http://127.0.0.1:13299/api/worker/status -o "${BUNDLE_DIR}/api/worker/status.json"
  curl -fsS http://127.0.0.1:13299/api/v1/inspect -o "${BUNDLE_DIR}/api/v1/inspect.json"
  curl -fsS http://127.0.0.1:13299/api/health -o "${BUNDLE_DIR}/api/health.json"

  kill ${SNAP_PID} 2>/dev/null || true
)

# Compute standalone runtime + static + public + shared keys/fixtures
cp -a "${DASHBOARD_DIR}/.next/standalone/." "${BUNDLE_DIR}/compute/default/"
cp -a "${DASHBOARD_DIR}/.next/static" "${BUNDLE_DIR}/compute/default/.next/static"
cp -a "${DASHBOARD_DIR}/public" "${BUNDLE_DIR}/compute/default/public"
cp -a "${REPO_ROOT}/shared" "${BUNDLE_DIR}/compute/default/shared"

find "${BUNDLE_DIR}" -name '.DS_Store' -delete || true

if [[ ! -f "${BUNDLE_DIR}/compute/default/server.js" ]]; then
  echo "ERROR: ${BUNDLE_DIR}/compute/default/server.js was not generated by standalone build." >&2
  exit 1
fi

# Ensure Amplify WEB_COMPUTE port 3000 & 0.0.0.0 binding defaults
python3 - "${BUNDLE_DIR}/compute/default/server.js" <<'PY'
import sys
p = sys.argv[1]
src = open(p, "r", encoding="utf-8").read()
prelude = "process.env.PORT = process.env.PORT || '3000';\nprocess.env.HOSTNAME = process.env.HOSTNAME || '0.0.0.0';\n"
if "process.env.PORT = process.env.PORT || '3000'" not in src:
    open(p, "w", encoding="utf-8").write(prelude + src)
PY

COMPUTE_MB="$(du -sm "${BUNDLE_DIR}/compute/default" | awk '{print $1}')"
echo "    Uncompressed compute/default size: ${COMPUTE_MB} MB (Amplify limit: 220 MB)"
if (( COMPUTE_MB >= 215 )); then
  echo "ERROR: compute/default (${COMPUTE_MB} MB) approaches Amplify 220 MB uncompressed limit." >&2
  exit 1
fi

echo "==> [3/5] Creating deployment archive ${ZIP_PATH} (deploy-manifest.json at zip root)..."
(
  cd "${BUNDLE_DIR}"
  zip -qr "${ZIP_PATH}" .
)
ZIP_MB="$(du -h "${ZIP_PATH}" | awk '{print $1}')"
echo "    Archive ready: ${ZIP_PATH} (${ZIP_MB})"

echo "==> [4/5] Syncing Amplify app buildSpec & branch environment variables (${AMPLIFY_APP_ID} / ${AMPLIFY_BRANCH})..."
RESOLVED_KEY_ID="${AG_AWS_ACCESS_KEY_ID:-$(aws configure get aws_access_key_id || true)}"
RESOLVED_SECRET_KEY="${AG_AWS_SECRET_ACCESS_KEY:-$(aws configure get aws_secret_access_key || true)}"

if [[ -z "${RESOLVED_KEY_ID}" || -z "${RESOLVED_SECRET_KEY}" ]]; then
  echo "ERROR: Could not resolve AWS credentials from AG_AWS_* or aws configure." >&2
  exit 1
fi

python3 - "${ENV_JSON}" \
  "${RESOLVED_KEY_ID}" \
  "${RESOLVED_SECRET_KEY}" \
  "${AWS_REGION_TARGET}" \
  "${S3_BUCKET}" \
  "${S3_PREFIX}" \
  "${ADMIN_TOKEN_VAL}" \
  "${WORKER_SECRET_VAL}" <<'PY'
import json, sys
out_path, ak, sk, region, bucket, prefix, admin_tok, worker_sec = sys.argv[1:9]
env_map = {
    "AG_AWS_ACCESS_KEY_ID": ak,
    "AG_AWS_SECRET_ACCESS_KEY": sk,
    "AG_AWS_REGION": region,
    "AG_S3_BUCKET": bucket,
    "AG_S3_PREFIX": prefix,
    "ADMIN_TOKEN": admin_tok,
    "WORKER_SHARED_SECRET": worker_sec,
    "AGENT_FIXTURES_PATH": "./shared/agent-keys.demo-fixtures.json",
    "AGENT_KEYS_PATH": "./shared/agent-keys.public.json",
}
with open(out_path, "w", encoding="utf-8") as f:
    json.dump(env_map, f)
PY

if [[ -f "${DASHBOARD_DIR}/amplify.yml" ]]; then
  aws amplify update-app \
    --region "${AWS_REGION_TARGET}" \
    --app-id "${AMPLIFY_APP_ID}" \
    --platform WEB_COMPUTE \
    --build-spec "$(cat "${DASHBOARD_DIR}/amplify.yml")" \
    --environment-variables "file://${ENV_JSON}" \
    --query 'app.{appId:appId,platform:platform}' \
    --output json >/dev/null
fi

aws amplify update-branch \
  --region "${AWS_REGION_TARGET}" \
  --app-id "${AMPLIFY_APP_ID}" \
  --branch-name "${AMPLIFY_BRANCH}" \
  --framework "Next.js - SSR" \
  --environment-variables "file://${ENV_JSON}" \
  --query 'branch.{branchName:branchName,stage:stage,framework:framework}' \
  --output json

# Optional Git-backed SSR RELEASE build trigger (required by AWS Amplify to provision WEB_COMPUTE Lambda)
if [[ -n "${GITHUB_REPO:-}" && -n "${GITHUB_TOKEN:-}" ]]; then
  echo "==> Connecting GitHub repository ${GITHUB_REPO} to Amplify WEB_COMPUTE..."
  aws amplify update-app \
    --region "${AWS_REGION_TARGET}" \
    --app-id "${AMPLIFY_APP_ID}" \
    --repository "${GITHUB_REPO}" \
    --access-token "${GITHUB_TOKEN}" \
    --enable-branch-auto-build >/dev/null
fi

EXISTING_REPO="$(aws amplify get-app \
  --region "${AWS_REGION_TARGET}" \
  --app-id "${AMPLIFY_APP_ID}" \
  --query 'app.repository' \
  --output text 2>/dev/null || true)"

if [[ -n "${EXISTING_REPO}" && "${EXISTING_REPO}" != "None" ]]; then
  echo "==> [5/5] Triggering Git-backed AWS Amplify WEB_COMPUTE SSR build (start-job RELEASE)..."
  JOB_ID="$(aws amplify start-job \
    --region "${AWS_REGION_TARGET}" \
    --app-id "${AMPLIFY_APP_ID}" \
    --branch-name "${AMPLIFY_BRANCH}" \
    --job-type RELEASE \
    --query 'jobSummary.jobId' \
    --output text)"
else
  echo "==> [5/5] Uploading bundle & launching AWS Amplify deployment (create-deployment / start-deployment)..."
  CREATE_JSON="$(aws amplify create-deployment \
    --region "${AWS_REGION_TARGET}" \
    --app-id "${AMPLIFY_APP_ID}" \
    --branch-name "${AMPLIFY_BRANCH}" \
    --output json)"

  JOB_ID="$(python3 -c 'import json,sys; print(json.loads(sys.argv[1])["jobId"])' "${CREATE_JSON}")"
  UPLOAD_URL="$(python3 -c 'import json,sys; print(json.loads(sys.argv[1])["zipUploadUrl"])' "${CREATE_JSON}")"

  echo "    Created deployment jobId=${JOB_ID}; uploading ${ZIP_PATH}..."
  curl -fsS -X PUT -T "${ZIP_PATH}" "${UPLOAD_URL}" >/dev/null

  aws amplify start-deployment \
    --region "${AWS_REGION_TARGET}" \
    --app-id "${AMPLIFY_APP_ID}" \
    --branch-name "${AMPLIFY_BRANCH}" \
    --job-id "${JOB_ID}" \
    --query 'jobSummary.{jobId:jobId,status:status}' \
    --output json
fi

echo "    Polling deployment status for job ${JOB_ID}..."
for attempt in $(seq 1 120); do
  STATUS="$(aws amplify get-job \
    --region "${AWS_REGION_TARGET}" \
    --app-id "${AMPLIFY_APP_ID}" \
    --branch-name "${AMPLIFY_BRANCH}" \
    --job-id "${JOB_ID}" \
    --query 'job.summary.status' \
    --output text)"

  echo "    [${attempt}] status=${STATUS}"
  if [[ "${STATUS}" == "SUCCEED" ]]; then
    LIVE_URL="https://${AMPLIFY_BRANCH}.${AMPLIFY_APP_ID}.amplifyapp.com"
    echo "==> Deployment job ${JOB_ID} SUCCEEDED! URL: ${LIVE_URL}"
    if [[ -z "${EXISTING_REPO}" || "${EXISTING_REPO}" == "None" ]]; then
      echo "    NOTE: AWS Amplify manual zip deploys (create-deployment) do not provision SSR Lambda functions."
      echo "    To activate live Next.js SSR WEB_COMPUTE Lambda, attach a Git repo (GITHUB_REPO=... GITHUB_TOKEN=... ./deploy/deploy-amplify.sh or via Amplify Console); buildSpec & env vars are already configured!"
    fi
    exit 0
  elif [[ "${STATUS}" == "FAILED" || "${STATUS}" == "CANCELLED" ]]; then
    echo "ERROR: Amplify deployment ended with status=${STATUS}" >&2
    aws amplify get-job \
      --region "${AWS_REGION_TARGET}" \
      --app-id "${AMPLIFY_APP_ID}" \
      --branch-name "${AMPLIFY_BRANCH}" \
      --job-id "${JOB_ID}" \
      --output json >&2
    exit 1
  fi
  sleep 4
done

echo "ERROR: Timed out waiting for Amplify job ${JOB_ID}" >&2
exit 1
