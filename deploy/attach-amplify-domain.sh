#!/usr/bin/env bash
set -euo pipefail

AWS_REGION_TARGET="${AG_AWS_REGION:-us-east-1}"
AMPLIFY_APP_ID="${AMPLIFY_APP_ID:-d2k6koyki9kq5u}"
AMPLIFY_BRANCH="${AMPLIFY_BRANCH:-main}"
DOMAIN_NAME="${DOMAIN_NAME:-agendetect.com}"

echo "==> Attaching custom domain ${DOMAIN_NAME} (+ www, app, demo, edge) to Amplify app ${AMPLIFY_APP_ID} (${AMPLIFY_BRANCH})..."

if aws amplify get-domain-association \
  --region "${AWS_REGION_TARGET}" \
  --app-id "${AMPLIFY_APP_ID}" \
  --domain-name "${DOMAIN_NAME}" >/dev/null 2>&1; then
  echo "    Domain association for ${DOMAIN_NAME} already exists; fetching current DNS status..."
else
  echo "    Creating Amplify domain association for ${DOMAIN_NAME}..."
  if ! aws amplify create-domain-association \
    --region "${AWS_REGION_TARGET}" \
    --app-id "${AMPLIFY_APP_ID}" \
    --domain-name "${DOMAIN_NAME}" \
    --enable-auto-sub-domain \
    --sub-domain-settings \
      "prefix=,branchName=${AMPLIFY_BRANCH}" \
      "prefix=www,branchName=${AMPLIFY_BRANCH}" \
      "prefix=app,branchName=${AMPLIFY_BRANCH}" \
      "prefix=demo,branchName=${AMPLIFY_BRANCH}" \
      "prefix=edge,branchName=${AMPLIFY_BRANCH}" \
    --output json; then
    cat <<EOF >&2

NOTE: If create-domain-association reported AccessDenied on route53:ListHostedZones:
  1. Either grant route53:ListHostedZones + route53:ChangeResourceRecordSets to your IAM user, OR
  2. Open AWS Amplify Console -> App (${AMPLIFY_APP_ID}) -> Hosting -> Custom domains -> Add domain (${DOMAIN_NAME})
     and map apex, www, app, demo, and edge to branch '${AMPLIFY_BRANCH}'.
EOF
    exit 1
  fi
fi

aws amplify get-domain-association \
  --region "${AWS_REGION_TARGET}" \
  --app-id "${AMPLIFY_APP_ID}" \
  --domain-name "${DOMAIN_NAME}" \
  --query 'domainAssociation.{domainName:domainName,domainStatus:domainStatus,certVerificationRecord:certificateVerificationDNSRecord,subDomains:subDomains}' \
  --output json
