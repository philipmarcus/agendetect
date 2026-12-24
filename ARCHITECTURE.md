# Agent Guard — Agentic Traffic Detection System

## Overview
A 3-tier traffic governance and detection system for website owners. Rather than binary bot blocking, it distinguishes between:
1. **Human browsers**
2. **Verified self-identified agents** (signed identity header, polite pacing)
3. **Unverified / stealth agents** (spoofed User-Agent, automated traversal)
4. **Distributed swarms / scrapers** (rotating IPs sharing identical fingerprints/behavior)

## 3-Tier Pipeline Architecture

```text
[Browser / Mobile / Agent SDK]                 [Agent Self-ID Header / Signed Token]
       │ (Signed telemetry beacon)                            │
       ▼                                                      ▼
┌──────────────────────────────────────────────────────────────────────────────┐
│ TIER 1: FAST EDGE (<5–15ms target)                                           │
│ • Volumetric checks (token bucket / sliding window via Redis)                │
│ • Heuristic checks (TLS/JA4, HTTP/2 frame order, header entropy, timing)     │
│ • Action: ALLOW | SERVE_LITE | TARPIT/THROTTLE | CHALLENGE | BLOCK           │
└──────────────┬───────────────────────────────────────────┬───────────────────┘
               │ (Async event stream: Redis Streams / NATS)│ (Reads hot cache:
               ▼                                           │  IP/JA4/AgentID
┌──────────────────────────────────────────────────────────┴───────────────────┐
│ TIER 2: STREAM PROCESSOR & KNOWLEDGE GRAPH (Neo4j / Memgraph)                │
│ • Entity resolution into nodes/edges                                         │
│ • Graph scoring: community detection, shared-fingerprint fan-out             │
│ • Pushes updated risk scores & block/throttle rules back to Redis Hot Cache  │
└──────────────┬───────────────────────────────────────────────────────────────┘
               │ (Only ambiguous middle band: risk score 0.40–0.75, async)
               ▼
┌──────────────────────────────────────────────────────────────────────────────┐
│ TIER 3: ASYNC LLM ADJUDICATOR                                                │
│ • Evaluates traversal path + payload/link intent + KG neighborhood           │
│ • Structured JSON: {classification, confidence, reasoning, rule_hint}        │
│ • Writes verdict + confidence edge back into KG & alerts Dashboard           │
└──────────────┬───────────────────────────────────────────────────────────────┘
               ▼
┌──────────────────────────────────────────────────────────────────────────────┐
│ CONTROL PLANE & DASHBOARD (Next.js)                                          │
│ • Traffic mix (Human / Verified Agent / Unverified Agent / Scraper)          │
│ • Interactive KG subgraph explorer for suspicious sessions/AgentIDs          │
│ • Threshold sliders, shadow-mode toggle, & one-click feedback labeling       │
└──────────────────────────────────────────────────────────────────────────────┘




Self-Identification Protocol
• Verified Agent: Presents a signed HTTP header (e.g., Agent-Identity using RFC 9421 HTTP Message Signatures or JWT) declaring operator, purpose, and max RPS. Receives predictable rate limits and clean access.
• Unverified / Dishonest Agent: Claims to be a standard browser, omits the agent header, and fails telemetry/KG cluster checks. Routed to aggressive throttling, cache-only responses, or tarpit/429.
Knowledge Graph Schema
• Nodes: IP, ASN, JA4Fingerprint, DeviceFingerprint, Session, AgentIdentity, Endpoint, Verdict
• Edges:
• (Session)-[:FROM_IP]->(IP)-[:IN_ASN]->(ASN)
• (Session)-[:USED_TLS]->(JA4Fingerprint)
• (Session)-[:USED_DEVICE]->(DeviceFingerprint)
• (Session)-[:CLAIMED_ID]->(AgentIdentity)
• (Session)-[:HIT {ts, latency, status}]->(Endpoint)
• (Session)-[:ADJUDICATED_AS {confidence, source: 'edge'|'graph'|'llm'}]->(Verdict)
Monorepo Layout
• /edge — Fast proxy/gate enforcing ALLOW | THROTTLE | BLOCK, shadow-mode flag, Redis hot cache lookup, and async event emission.
• /sdk — Lightweight non-blocking JS telemetry beacon (agent-guard.js, <8 KB gzipped): pointer/scroll entropy, navigator.webdriver/headless artifacts, window.__agentGuard.identify({ token }), batched via navigator.sendBeacon to /_ag/telemetry.
• /graph — Stream consumer writing to Memgraph/Neo4j, Cypher cluster/fan-out scoring jobs, and Redis hot-cache updater.
• /adjudicator — Async Python worker consuming ambiguous-band sessions (0.40 <= score <= 0.75), calling an LLM with structured JSON output, and writing verdict edges back to the KG.
• /dashboard — Next.js control plane (traffic posture bar, cluster feed, subgraph viewer, shadow-mode toggle, action matrix, feedback buttons).
• /simulator — Synthetic traffic generator emitting all 4 traffic profiles against the edge for local testing.
Phased Build Plan
1. Phase 1 — Repo Scaffold & Traffic Simulator: Monorepo, docker-compose.yml (Redis + Memgraph/Neo4j), 4-profile traffic simulator.
2. Phase 2 — Edge Gate + Telemetry SDK: agent-guard.js beacon + edge proxy with volumetric/heuristic checks and Redis hot-cache enforcement.
3. Phase 3 — KG Ingestion & Cluster Queries: Stream consumer to graph DB, entity-resolution Cypher queries, risk-score writeback to Redis.
4. Phase 4 — Async LLM Adjudicator: Ambiguous-band queue consumer with strict JSON schema output writing confidence + rationale back to the KG.
5. Phase 5 — Dashboard & Tuning Loop: Next.js control plane with traffic mix, cluster list, subgraph explorer, shadow-mode toggle, and threshold sliders.
