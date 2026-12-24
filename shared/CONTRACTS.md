# AgenDetect Shared System Contracts

All monorepo services (`/edge`, `/sdk`, `/demo-target`, `/graph`, `/adjudicator`, `/simulator`, `/dashboard`) MUST strictly follow these contracts so all components interoperate without drift.

## 1. Traffic Classifications & Governance Actions

- **Classifications (`classification`)**:
  - `"human"` — Human browser session
  - `"verified_agent"` — Cryptographically verified self-identifying agent (`Agent-Identity` + Ed25519 signature) within `max_rps`
  - `"unverified_agent"` — Stealth / spoofed-UA automated agent
  - `"scraper_swarm"` — Distributed rotating-IP cluster sharing `JA4Fingerprint` or `DeviceFingerprint`

- **Governance Actions (`action` / `intended_action`)**:
  - `"ALLOW"` — Forward request cleanly
  - `"SERVE_LITE"` — Forward with `X-AgenDetect-Mode: lite` header (origin serves lightweight/markdown content)
  - `"THROTTLE"` — Delay by `tarpit_ms` (default `350ms`) or return HTTP `429` if RPS exceeds `2x` threshold, adding `Link: <https://agendetect.com/docs#self-id>; rel="agent-policy"`
  - `"CHALLENGE"` — Serve lightweight HTML+JS execution handshake (`/_ag/agent-guard.js`) that sets cookie `_ag_clearance` (NEVER use third-party CAPTCHAs)
  - `"BLOCK"` — Return HTTP `403` JSON/HTML response with self-identification documentation link

- **Response Headers Added by `/edge`**:
  - `X-AgenDetect-Session`: `<session_id>`
  - `X-AgenDetect-Class`: `<classification>`
  - `X-AgenDetect-Score`: `<0.00-1.00>`
  - `X-AgenDetect-Action`: `<enforced_action>`
  - `X-AgenDetect-Shadow`: `"true" | "false"`
  - `X-AgenDetect-Latency-Us`: `<microseconds>`

## 2. Self-Identification Protocol (RFC 9421 / Ed25519)

Agents self-identify using two HTTP headers (plus optional RFC 9421 `Signature-Input`):

1. `Agent-Identity`: Base64URL-encoded (no padding `=`) UTF-8 JSON object:
   ```json
   {
     "agent_id": "ag_perplexity_verified",
     "operator": "Perplexity AI",
     "agent_name": "PerplexityBot-Verified/2.0",
     "purpose": "rag_grounding",
     "max_rps": 15,
     "ts": 1798183800,
     "nonce": "a1b2c3d4"
   }
   ```
2. `Agent-Signature`: Base64URL-encoded (no padding `=`) 64-byte Ed25519 signature over the exact UTF-8 string:
   ```text
   {UPPERCASE_HTTP_METHOD}\n{REQUEST_PATH_WITH_QUERY}\n{RAW_AGENT_IDENTITY_HEADER}
   ```
   Example signing input:
   `GET\n/catalog/gpu-clusters?page=1\neyJhZ2VudF9pZCI6ImFnX3BlcnBsZXhpdHlfdmVyaWZpZWQi...`
   - Replay window: `abs(now_unix - ts) <= 300` seconds.
   - Public keys are loaded from:
     1. Static JSON file `AGENT_KEYS_PATH` (default `../shared/agent-keys.public.json` or `/app/shared/agent-keys.public.json`, format `{"keys": [{"agent_id", "operator", "agent_name", "purpose", "max_rps", "public_key_hex", "public_key_b64url"}]}`).
     2. Redis Hash `ag:registry:agents` (`HGET ag:registry:agents <agent_id>` -> JSON with same fields).

## 3. Browser Telemetry Beacon (`/_ag/agent-guard.js` & `POST /_ag/telemetry`)

- `/edge` serves compiled SDK bundle at `GET /_ag/agent-guard.js` (and alias `/_ag/agendetect.js`) from `SDK_BUNDLE_PATH` with CORS `Access-Control-Allow-Origin: *`.
- Beacon posts JSON to `POST /_ag/telemetry`:
  ```json
  {
    "site_id": "demo.agendetect.com",
    "session_id": "ses_7a9c12e4f01b",
    "device_fp": "dev_83ab901c22f1",
    "ts": 1798183800123,
    "path": "/articles/agentic-web",
    "signals": {
      "pointer_entropy": 3.41,
      "pointer_events": 24,
      "scroll_entropy": 1.92,
      "scroll_events": 8,
      "keypress_cadence": false,
      "webdriver": false,
      "cdp_artifacts": false,
      "headless_ua": false,
      "webgl_renderer": "ANGLE (Apple, Apple M3, OpenGL 4.1)",
      "software_gl": false,
      "languages_count": 2,
      "plugins_count": 5,
      "hw_concurrency": 10,
      "screen_match": true,
      "dom_hydration_ms": 62
    },
    "self_id": null
  }
  ```

## 4. Edge HTTP Endpoints (`/edge` on `:8080`)

- `GET /_ag/health` -> `{"ok": true, "service": "edge", ...}`
- `GET /_ag/agent-guard.js` & `GET /_ag/agendetect.js` -> JS beacon bundle
- `POST /_ag/telemetry` -> Ingests browser/SDK beacon, updates session risk in Redis, emits stream event, sets `_ag_sid` cookie if absent, returns `202 Accepted` `{"ok": true, "session_id": "..."}` with CORS headers.
- `GET /_ag/trap` -> Invisible crawler honeypot trap! Immediately scores IP & session `0.95` (`unverified_agent`) in Redis Hot Cache and emits trap hit event.
- `GET /api/v1/inspect` & `POST /api/v1/evaluate` -> Returns JSON decision & full signal breakdown for the caller (or evaluated request payload for sidecar middleware integrations):
  ```json
  {
    "request_id": "req_...",
    "session_id": "ses_...",
    "ip": "203.0.113.42",
    "ja4": "ja4_h2_t13_9a4c1e2b",
    "device_fp": "dev_...",
    "classification": "human",
    "risk_score": 0.12,
    "confidence": 0.91,
    "action": "ALLOW",
    "intended_action": "ALLOW",
    "shadow_mode": false,
    "latency_us": 640,
    "verified_agent": null,
    "reasons": ["coherent_browser_sec_headers", "high_pointer_entropy_beacon"],
    "signals": {
      "rps_10s": 0.4,
      "header_consistency": 0.95,
      "pointer_entropy": 3.41,
      "webdriver": false,
      "hot_cache_source": "session"
    }
  }
  ```
- Simulator internal testing header: ONLY when request carries `X-Simulator-Secret: <SIMULATOR_SECRET>`, `/edge` honors `X-Simulated-IP`, `X-Simulated-ASN`, `X-Simulated-ASN-Org`, `X-Simulated-JA4`, and `X-Simulated-Device` so `/simulator` can realistically exercise 20+ rotating IPs and datacenter ASNs locally and in production.
- All other paths (`/*`) -> Evaluated by Tier 1 Fast Edge and reverse-proxied to `UPSTREAM_URL` (default `http://demo-target:8085`).

## 5. Redis Keys, Streams & Pub/Sub (`REDIS_URL`, default `redis://redis:6379/0`)

- **Policy Hash `ag:config:policy`**:
  - `shadow_mode`: `"true"` | `"false"` (default `"false"`)
  - `ambiguous_low`: `"0.40"`
  - `ambiguous_high`: `"0.75"`
  - `throttle_threshold`: `"0.62"`
  - `block_threshold`: `"0.88"`
  - `tarpit_ms`: `"350"`
  - `action_matrix`: JSON object mapping `classification -> action` overrides
- **Hot Cache Risk Hashes (TTL `1800s`)**:
  - `ag:risk:ip:<ip>`
  - `ag:risk:ja4:<ja4>`
  - `ag:risk:device:<device_fp>`
  - `ag:risk:session:<session_id>`
  - `ag:risk:agent:<agent_id>`
  - Fields: `score` (float string), `classification`, `source` (`"edge" | "graph" | "llm" | "human_feedback"`), `reason`, `cluster_id`, `rule_action`, `updated_at` (unix ms).
- **Primary Event Stream `ag:events` (`MAXLEN ~ 50000`)**:
  - String fields on every `XADD`:
    `event_id`, `ts_ms`, `event_type` (`"http"` | `"telemetry"`), `site_id`, `session_id`, `ip`, `asn`, `asn_org`, `ja4`, `device_fp`, `agent_id`, `agent_operator`, `agent_purpose`, `agent_verified` (`"1"` | `"0"`), `method`, `path`, `status`, `edge_latency_us`, `risk_score`, `classification`, `action`, `intended_action`, `shadow_mode`, `ua`, `pointer_entropy`, `scroll_entropy`, `webdriver`, `software_gl`, `reasons_json`.
- **Tier 3 Ambiguous Queue Stream `ag:adjudicate` (`MAXLEN ~ 5000`)**:
  - Fields: `session_id`, `site_id`, `ip`, `ja4`, `device_fp`, `risk_score`, `trigger_reason`, `ts_ms`.
- **Dashboard Metrics & Recent Feeds**:
  - `ag:stats:totals` (Hash): `total_requests`, `class:human`, `class:verified_agent`, `class:unverified_agent`, `class:scraper_swarm`, `action:ALLOW`, `action:SERVE_LITE`, `action:THROTTLE`, `action:CHALLENGE`, `action:BLOCK`, `tier3_adjudications`, `bandwidth_saved_bytes`, `latency_us_sum`, `latency_count`.
  - `ag:stats:minute:<YYYYMMDDHHMM>` (Hash, TTL `7200s`): `human`, `verified_agent`, `unverified_agent`, `scraper_swarm`, `throttled_or_blocked`.
  - `ag:recent:events` (List, `LPUSH` + `LTRIM 0 199`): JSON objects of recent requests.
  - `ag:recent:verdicts` (List, `LPUSH` + `LTRIM 0 99`): JSON objects of Tier 3 LLM & human feedback adjudications (`{session_id, classification, confidence, reasoning, rule_hint, source, model, latency_ms, ts_ms, ip, ja4, sample_paths}`).
  - `ag:clusters:active` (Hash): `cluster_id` -> JSON `{cluster_id, fingerprint_type, fingerprint_hash, distinct_ips, distinct_sessions, sample_ips, top_endpoints, risk_score, classification, reason, updated_at}`.
  - `ag:registry:sites` (Hash) & `ag:registry:agents` (Hash) & `ag:waitlist` (List).
  - `ag:live` (Pub/Sub): JSON `{"type": "request" | "cluster" | "verdict" | "policy", "payload": {...}}`.

## 6. Memgraph Knowledge Graph Schema (`bolt://memgraph:7687`)

Exact labels and edge types from `ARCHITECTURE.md`:
- Nodes:
  - `(:Session {id, site_id, ua, risk_score, classification, first_seen, last_seen, request_count, pointer_entropy, webdriver})`
  - `(:IP {addr, risk_score, last_seen})`
  - `(:ASN {number, org, is_hosting})`
  - `(:JA4Fingerprint {hash, risk_score, ip_count, session_count})`
  - `(:DeviceFingerprint {hash, webgl_renderer, software_gl, risk_score, ip_count})`
  - `(:AgentIdentity {id, operator, agent_name, purpose, max_rps, verified})`
  - `(:Endpoint {path, site_id, is_trap})`
  - `(:Verdict {label})`
- Edges:
  - `(Session)-[:FROM_IP]->(IP)-[:IN_ASN]->(ASN)`
  - `(Session)-[:USED_TLS]->(JA4Fingerprint)`
  - `(Session)-[:USED_DEVICE]->(DeviceFingerprint)`
  - `(Session)-[:CLAIMED_ID]->(AgentIdentity)`
  - `(Session)-[:HIT {ts, latency, status, method}]->(Endpoint)`
  - `(Session)-[:ADJUDICATED_AS {confidence, source, reasoning, rule_hint, ts}]->(Verdict)`
