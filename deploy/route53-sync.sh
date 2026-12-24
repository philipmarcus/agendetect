#!/usr/bin/env bash
set -euo pipefail

HOSTED_ZONE_ID="${HOSTED_ZONE_ID:-Z09229902S4E1NG6O4AAU}"
PUBLIC_IP="${1:-$(curl -fsSL https://ifconfig.me)}"

if [[ -z "${PUBLIC_IP}" ]]; then
  echo "ERROR: Could not determine public IP." >&2
  exit 1
fi

echo "Syncing Route 53 DNS records for agendetect.com (${HOSTED_ZONE_ID}) -> ${PUBLIC_IP}"

TMP_JSON="$(mktemp)"
trap 'rm -f "${TMP_JSON}"' EXIT

cat > "${TMP_JSON}" <<EOF
{
  "Comment": "AgenDetect production A records synced to ${PUBLIC_IP}",
  "Changes": [
    {
      "Action": "UPSERT",
      "ResourceRecordSet": {
        "Name": "agendetect.com.",
        "Type": "A",
        "TTL": 300,
        "ResourceRecords": [{"Value": "${PUBLIC_IP}"}]
      }
    },
    {
      "Action": "UPSERT",
      "ResourceRecordSet": {
        "Name": "www.agendetect.com.",
        "Type": "A",
        "TTL": 300,
        "ResourceRecords": [{"Value": "${PUBLIC_IP}"}]
      }
    },
    {
      "Action": "UPSERT",
      "ResourceRecordSet": {
        "Name": "app.agendetect.com.",
        "Type": "A",
        "TTL": 300,
        "ResourceRecords": [{"Value": "${PUBLIC_IP}"}]
      }
    },
    {
      "Action": "UPSERT",
      "ResourceRecordSet": {
        "Name": "demo.agendetect.com.",
        "Type": "A",
        "TTL": 300,
        "ResourceRecords": [{"Value": "${PUBLIC_IP}"}]
      }
    },
    {
      "Action": "UPSERT",
      "ResourceRecordSet": {
        "Name": "edge.agendetect.com.",
        "Type": "A",
        "TTL": 300,
        "ResourceRecords": [{"Value": "${PUBLIC_IP}"}]
      }
    }
  ]
}
EOF

aws route53 change-resource-record-sets \
  --hosted-zone-id "${HOSTED_ZONE_ID}" \
  --change-batch "file://${TMP_JSON}"

echo "Route 53 A records updated to ${PUBLIC_IP}."
