# AgenDetect (`agendetect.com`)

**Don't Block the Agentic Web. Govern It.**

AgenDetect is a 3-tier agentic traffic detection and governance platform for website owners. Instead of binary bot-blocking or UX-hostile CAPTCHAs, AgenDetect classifies traffic into four distinct classes in `<10ms`:

1. **Human Browsers** — verified passively via behavioral Shannon entropy (`agent-guard.js`, `<8 KB` gzipped) and TLS/HTTP header coherence.
2. **Verified Self-Identified Agents** — cryptographically authenticated via `Agent-Identity` + Ed25519 `Agent-Signature` (RFC 9421 / signed claims) with enforced `max_rps`.
3. **Unverified / Stealth Agents** — automated agents spoofing browser User-Agents without coherent headers, telemetry beacons, or human traversal cadence.
4. **Distributed Scraper Swarms** — rotating residential/datacenter IP pools caught via real-time Memgraph Knowledge Graph shared-fingerprint fan-out (`JA4` + `DeviceFingerprint`).

## Monorepo Architecture

| Directory | Tier / Role | Stack |
| :--- | :--- | :--- |
| `/edge` | **Tier 1: Fast Edge Gate (`<5–15ms`)** — Reverse proxy, `/api/v1/evaluate` sidecar API, Redis Lua sliding windows & hot cache, Ed25519 RFC 9421 verifier, 5 actions + Shadow Mode | Go 1.23+, Redis 7 |
| `/sdk` | **Client Beacon & Agent Signers** — `agent-guard.js` (`<4 KB` gzipped) behavioral & headless probe + Node/Python RFC 9421 Ed25519 request signers | TypeScript, Node, Python |
| `/demo-target` | **Protected Storefront (`demo.agendetect.com`)** — Sample AI hardware & research catalog behind `/edge` with `SERVE_LITE` Markdown negotiation & `/_ag/trap` honeypot | Node.js |
| `/graph` | **Tier 2: Stream Processor & Knowledge Graph** — Consumes `ag:events`, resolves entities into Memgraph nodes/edges, detects rotating-IP swarms, routes `0.40–0.75` ambiguous sessions | Python 3.12, Memgraph (Bolt/Cypher) |
| `/adjudicator` | **Tier 3: Async LLM Adjudicator** — Evaluates traversal sequences & 2-hop KG neighborhoods via local RTX GPU Ollama (`gemma4:12b` / `llama3.1:8b`) or cloud LLMs with strict JSON Schema output | Python 3.12, Ollama / OpenAI / Anthropic / Gemini |
| `/simulator` | **4-Profile Synthetic Traffic Generator** — Emits Human, Ed25519-Verified Agent, Ambiguous Stealth Agent, and Rotating-IP Swarm traffic | Python 3.12 |
| `/dashboard` | **Startup Website & Control Plane (`agendetect.com`)** — Marketing landing page, live visitor telemetry sandbox, `/docs`, real-time SSE posture bar, interactive Force-Graph KG Explorer, policy sliders, and Agent Key minting | Next.js, TypeScript, Tailwind CSS |
| `/deploy` | **Production Ops** — Caddy wildcard/multi-domain TLS proxy (`Caddyfile`), Route 53 DNS sync, and zero-downtime `192.168.0.192` deployment script | Bash, Caddy, Docker Compose |

## Quickstart

```bash
# Run full stack via Docker Compose
cp .env.example .env
docker compose up -d --build

# Or deploy directly to production server (192.168.0.192) & sync Route 53 DNS
make dns
make deploy
```
