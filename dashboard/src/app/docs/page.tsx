import React from 'react';
import Link from 'next/link';
import {
  ArrowRight,
  BookOpen,
  Code2,
  ExternalLink,
  FileJson,
  KeyRound,
  Layers,
  Server,
  ShieldCheck,
  Terminal,
} from 'lucide-react';
import { Navbar, BrandMark } from '@/components/Navbar';
import { CodeBlock } from '@/components/CodeBlock';

export default function DocsPage() {
  const edgeUrl = process.env.NEXT_PUBLIC_EDGE_URL || 'https://edge.agendetect.com';
  const demoUrl = process.env.NEXT_PUBLIC_DEMO_URL || 'https://demo.agendetect.com';

  return (
    <div className="min-h-screen bg-[#070A10] text-slate-100">
      <Navbar />

      <div className="mx-auto max-w-7xl px-4 py-12 sm:px-6 lg:px-8">
        <div className="grid gap-10 lg:grid-cols-12">
          {/* Sticky Docs Sidebar */}
          <aside className="lg:col-span-3">
            <div className="sticky top-24 space-y-6 rounded-2xl border border-white/[0.08] bg-[#0D121C] p-5">
              <div>
                <div className="font-mono text-[11px] font-semibold uppercase tracking-wider text-emerald-400">
                  Website Owners
                </div>
                <ul className="mt-2.5 space-y-2 text-xs font-medium text-slate-300">
                  <li>
                    <a href="#quickstart" className="hover:text-white">
                      1. Browser Beacon Quickstart
                    </a>
                  </li>
                  <li>
                    <a href="#reverse-proxy" className="hover:text-white">
                      2. Reverse Proxy CNAME
                    </a>
                  </li>
                  <li>
                    <a href="#sidecar" className="hover:text-white">
                      3. Sidecar Middleware API
                    </a>
                  </li>
                  <li>
                    <a href="#serve-lite" className="hover:text-white">
                      4. SERVE_LITE Markdown Mode
                    </a>
                  </li>
                </ul>
              </div>

              <div className="border-t border-white/[0.08] pt-4">
                <div className="font-mono text-[11px] font-semibold uppercase tracking-wider text-sky-400">
                  AI Agent Builders
                </div>
                <ul className="mt-2.5 space-y-2 text-xs font-medium text-slate-300">
                  <li>
                    <a href="#self-id" className="hover:text-white">
                      5. RFC 9421 Ed25519 Self-ID
                    </a>
                  </li>
                  <li>
                    <a href="#signing-python" className="hover:text-white">
                      6. Python &amp; Node.js Signing SDK
                    </a>
                  </li>
                  <li>
                    <a href="#well-known" className="hover:text-white">
                      7. /.well-known/agent-policy.json
                    </a>
                  </li>
                </ul>
              </div>

              <div className="border-t border-white/[0.08] pt-4">
                <Link
                  href="/dashboard?tab=registry"
                  className="inline-flex w-full items-center justify-center gap-2 rounded-xl border border-emerald-500/40 bg-emerald-500/15 px-3 py-2.5 text-xs font-semibold text-emerald-300 hover:bg-emerald-500/25"
                >
                  <KeyRound className="h-3.5 w-3.5" />
                  <span>Mint Live Ed25519 Keypair</span>
                </Link>
              </div>
            </div>
          </aside>

          {/* Main Documentation Content */}
          <main className="space-y-14 lg:col-span-9">
            {/* Header */}
            <div className="border-b border-white/[0.08] pb-8">
              <div className="inline-flex items-center gap-2 rounded-full border border-sky-400/30 bg-sky-400/10 px-3 py-1 font-mono text-xs text-sky-300">
                <BookOpen className="h-3.5 w-3.5" />
                <span>DEVELOPER &amp; PROTOCOL SPECIFICATION v1.4</span>
              </div>
              <h1 className="mt-4 text-3xl font-bold tracking-tight text-white sm:text-4xl">
                AgenDetect Integration &amp; RFC 9421 Protocol Docs
              </h1>
              <p className="mt-3 text-sm leading-relaxed text-slate-300 sm:text-base">
                Deploy sub-10ms 3-tier traffic governance on any web property in minutes, or
                cryptographically authenticate your autonomous AI agents using stateless Ed25519
                signatures.
              </p>
            </div>

            {/* 1. Browser Beacon Quickstart */}
            <section id="quickstart" className="space-y-4">
              <div className="flex items-center gap-2.5">
                <Code2 className="h-5 w-5 text-emerald-400" />
                <h2 className="text-xl font-bold text-white">
                  1. Website Owner Quickstart: 1-Line Telemetry Beacon
                </h2>
              </div>
              <p className="text-sm leading-relaxed text-slate-300">
                Embed the non-blocking <code className="font-mono text-emerald-300">agent-guard.js</code>{' '}
                beacon (&lt;6 KB gzipped) in your document <code className="font-mono">&lt;head&gt;</code>.
                It passively collects pointer Shannon trajectory entropy, scroll cadence, WebGL
                hardware renderer metadata, and headless/CDP automation artifacts, batching payloads via{' '}
                <code className="font-mono">navigator.sendBeacon</code> to{' '}
                <code className="font-mono">/_ag/telemetry</code>.
              </p>

              <CodeBlock
                title="HTML <head> Integration"
                language="html"
                code={`<!-- 1-line non-blocking telemetry sensor (<6 KB gzipped) -->
<script
  src="${edgeUrl}/_ag/agent-guard.js"
  data-site-id="docs.yourdomain.com"
  async
></script>

<!-- Optional: Client-side in-browser SDK identification for authorized browser copilots -->
<script>
  window.__agentGuard?.identify({
    token: "eyJhZ2VudF9pZCI6ImFnX2Fu..."
  });
</script>`}
              />
            </section>

            {/* 2. Reverse Proxy CNAME */}
            <section id="reverse-proxy" className="space-y-4">
              <div className="flex items-center gap-2.5">
                <Server className="h-5 w-5 text-sky-400" />
                <h2 className="text-xl font-bold text-white">
                  2. Inline Reverse Proxy CNAME &amp; Upstream Headers
                </h2>
              </div>
              <p className="text-sm leading-relaxed text-slate-300">
                For inline Tier-1 enforcement (<code className="font-mono text-emerald-300">ALLOW</code>,{' '}
                <code className="font-mono text-sky-300">SERVE_LITE</code>,{' '}
                <code className="font-mono text-amber-300">THROTTLE</code>,{' '}
                <code className="font-mono text-violet-300">CHALLENGE</code>,{' '}
                <code className="font-mono text-rose-300">BLOCK</code>), point your DNS CNAME to{' '}
                <code className="font-mono text-white">edge.agendetect.com</code>. Every request
                forwarded to your origin carries rich classification headers:
              </p>

              <CodeBlock
                title="DNS Record & Forwarded Upstream Headers"
                language="yaml"
                code={`# 1. DNS CNAME Record
docs.yourdomain.com.   300   IN   CNAME   edge.agendetect.com.

# 2. Headers injected by Tier 1 Go Edge on every request/response:
X-AgenDetect-Session: ses_7a9c12e4f01b
X-AgenDetect-Class: human | verified_agent | unverified_agent | scraper_swarm
X-AgenDetect-Score: 0.08
X-AgenDetect-Action: ALLOW | SERVE_LITE | THROTTLE | CHALLENGE | BLOCK
X-AgenDetect-Shadow: false
X-AgenDetect-Latency-Us: 462`}
              />
            </section>

            {/* 3. Sidecar Middleware */}
            <section id="sidecar" className="space-y-4">
              <div className="flex items-center gap-2.5">
                <Terminal className="h-5 w-5 text-violet-400" />
                <h2 className="text-xl font-bold text-white">
                  3. Sidecar Evaluation API (<code className="font-mono text-lg">POST /api/v1/evaluate</code>)
                </h2>
              </div>
              <p className="text-sm leading-relaxed text-slate-300">
                Prefer keeping your existing CDN/load balancer? Call the Go Edge sidecar directly from
                Next.js Middleware, Cloudflare Workers, Envoy, or FastAPI in under 1 millisecond:
              </p>

              <CodeBlock
                title="middleware.ts (Next.js App Router Sidecar Example)"
                language="typescript"
                code={`import { NextResponse, type NextRequest } from 'next/server';

export async function middleware(req: NextRequest) {
  const evalRes = await fetch('${edgeUrl}/api/v1/evaluate', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      site_id: req.nextUrl.hostname,
      method: req.method,
      path: req.nextUrl.pathname + req.nextUrl.search,
      ip: req.headers.get('x-forwarded-for') || '0.0.0.0',
      headers: Object.fromEntries(req.headers.entries()),
    }),
  });

  const verdict = await evalRes.json();

  if (!verdict.shadow_mode && verdict.action === 'BLOCK') {
    return NextResponse.json(
      { error: 'Automated swarm blocked', policy: 'https://agendetect.com/docs#self-id' },
      { status: 403 }
    );
  }

  if (verdict.action === 'SERVE_LITE') {
    const url = req.nextUrl.clone();
    url.searchParams.set('format', 'markdown');
    return NextResponse.rewrite(url);
  }

  return NextResponse.next();
}`}
              />
            </section>

            {/* 4. SERVE_LITE Content Negotiation */}
            <section id="serve-lite" className="space-y-4">
              <div className="flex items-center gap-2.5">
                <Layers className="h-5 w-5 text-emerald-400" />
                <h2 className="text-xl font-bold text-white">
                  4. <code className="font-mono text-emerald-400">SERVE_LITE</code> Markdown Content Negotiation
                </h2>
              </div>
              <p className="text-sm leading-relaxed text-slate-300">
                AI agents don&apos;t need 1.8 MB of hydrated React bundles, CSS, or tracking pixels—they
                want structured Markdown or JSON. When AgenDetect classifies an agent under{' '}
                <code className="font-mono text-emerald-300">SERVE_LITE</code> policy, it forwards{' '}
                <code className="font-mono text-sky-300">X-AgenDetect-Mode: lite</code> to your origin,
                cutting egress bandwidth by ~85% and dramatically improving RAG citation accuracy.
              </p>

              <CodeBlock
                title="Origin Server Lite-Mode Handler (Express / Node / Go)"
                language="typescript"
                code={`app.get('/articles/:slug', async (req, res) => {
  const article = await db.getArticle(req.params.slug);

  // Serve clean, token-efficient Markdown to verified & governed AI agents
  if (req.headers['x-agendetect-mode'] === 'lite' || req.accepts('text/markdown') === 'text/markdown') {
    res.setHeader('Content-Type', 'text/markdown; charset=utf-8');
    return res.send(\`# \${article.title}\\n\\nBy \${article.author} • \${article.publishedAt}\\n\\n\${article.markdownBody}\`);
  }

  return res.render('article-full', { article });
});`}
              />
            </section>

            {/* 5. RFC 9421 Self-Identification Spec */}
            <section id="self-id" className="space-y-4 border-t border-white/[0.08] pt-10">
              <div className="flex items-center gap-2.5">
                <ShieldCheck className="h-5 w-5 text-emerald-400" />
                <h2 className="text-2xl font-bold text-white">
                  5. AI Agent Builder Spec: RFC 9421 / Ed25519 Self-Identification
                </h2>
              </div>
              <p className="text-sm leading-relaxed text-slate-300">
                Honest AI crawlers, RAG retrievers, and user-delegated browser agents self-identify
                using two cryptographic HTTP headers (<code className="font-mono text-emerald-300">Agent-Identity</code>{' '}
                and <code className="font-mono text-emerald-300">Agent-Signature</code>, plus optional
                RFC 9421 <code className="font-mono">Signature-Input</code>):
              </p>

              <div className="grid gap-4 md:grid-cols-2">
                <div className="panel-card rounded-xl p-4">
                  <div className="font-mono text-xs font-semibold text-emerald-400">
                    Header 1: Agent-Identity
                  </div>
                  <p className="mt-1 text-xs text-slate-400">
                    Base64URL-encoded (no <code className="font-mono">=</code> padding) UTF-8 JSON
                    declaring operator, purpose, max RPS, Unix timestamp, and random nonce:
                  </p>
                  <pre className="mt-3 overflow-x-auto rounded-lg border border-white/[0.06] bg-[#070A10] p-3 font-mono text-[11px] text-slate-200">
{`{
  "agent_id": "ag_perplexity_verified",
  "operator": "Perplexity AI",
  "agent_name": "PerplexityBot-Verified/2.0",
  "purpose": "rag_grounding",
  "max_rps": 15,
  "ts": 1798183800,
  "nonce": "a1b2c3d4"
}`}
                  </pre>
                </div>

                <div className="panel-card rounded-xl p-4">
                  <div className="font-mono text-xs font-semibold text-sky-400">
                    Header 2: Agent-Signature
                  </div>
                  <p className="mt-1 text-xs text-slate-400">
                    Base64URL-encoded (no <code className="font-mono">=</code> padding) 64-byte Ed25519
                    signature over the exact canonical UTF-8 byte string:
                  </p>
                  <pre className="mt-3 overflow-x-auto rounded-lg border border-white/[0.06] bg-[#070A10] p-3 font-mono text-[11px] text-sky-300">
{`{UPPERCASE_HTTP_METHOD}\\n{REQUEST_PATH_WITH_QUERY}\\n{RAW_AGENT_IDENTITY_HEADER}

# Example canonical input:
GET
/catalog/gpu-clusters?page=1
eyJhZ2VudF9pZCI6ImFnX3BlcnBsZXhpdHlfdmVyaWZpZWQi...`}
                  </pre>
                  <p className="mt-2 font-mono text-[11px] text-slate-400">
                    Replay window enforced at Edge: <span className="text-slate-200">|now - ts| ≤ 300s</span>
                  </p>
                </div>
              </div>
            </section>

            {/* 6. Python & Node Signing SDKs */}
            <section id="signing-python" className="space-y-5">
              <h3 className="text-lg font-bold text-white">
                6. Reference Ed25519 Signing Implementations (Python &amp; Node.js)
              </h3>

              <CodeBlock
                title="sign_agent_request.py (Python 3.10+ with cryptography)"
                language="python"
                code={`import base64, json, secrets, time, httpx
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey

def b64url_nopad(raw: bytes) -> str:
    return base64.urlsafe_b64encode(raw).rstrip(b"=").decode("ascii")

def build_agent_headers(
    method: str,
    path_with_query: str,
    agent_id: str,
    private_seed_hex: str,
    operator: str = "Acme AI",
    agent_name: str = "AcmeRetriever/1.0",
    purpose: str = "rag_grounding",
    max_rps: int = 10,
) -> dict[str, str]:
    ts = int(time.time())
    payload = {
        "agent_id": agent_id,
        "operator": operator,
        "agent_name": agent_name,
        "purpose": purpose,
        "max_rps": max_rps,
        "ts": ts,
        "nonce": secrets.token_hex(4),
    }
    identity_b64 = b64url_nopad(json.dumps(payload, separators=(",", ":")).encode("utf-8"))
    signing_input = f"{method.upper()}\\n{path_with_query}\\n{identity_b64}".encode("utf-8")

    priv_key = Ed25519PrivateKey.from_private_bytes(bytes.fromhex(private_seed_hex))
    signature_b64 = b64url_nopad(priv_key.sign(signing_input))

    return {
        "User-Agent": agent_name,
        "Accept": "text/markdown, application/json;q=0.9",
        "Agent-Identity": identity_b64,
        "Agent-Signature": signature_b64,
        "Signature-Input": f'sig1=("@method" "@path" "agent-identity");created={ts};keyid="{agent_id}";alg="ed25519"',
    }

# Example usage against protected target:
# headers = build_agent_headers("GET", "/pricing-feed", AGENT_ID, PRIVATE_SEED_HEX)
# resp = httpx.get("${demoUrl}/pricing-feed", headers=headers)`}
              />

              <CodeBlock
                title="signAgentRequest.ts (Zero-Dependency Node.js 20+)"
                language="typescript"
                code={`import crypto from 'node:crypto';

export function signAgenDetectHeaders(opts: {
  method: string;
  pathWithQuery: string;
  agentId: string;
  operator: string;
  agentName: string;
  purpose: string;
  maxRps: number;
  publicKeyB64Url: string;
  privateSeedB64Url: string;
}) {
  const ts = Math.floor(Date.now() / 1000);
  const identityHeader = Buffer.from(
    JSON.stringify({
      agent_id: opts.agentId,
      operator: opts.operator,
      agent_name: opts.agentName,
      purpose: opts.purpose,
      max_rps: opts.maxRps,
      ts,
      nonce: crypto.randomBytes(4).toString('hex'),
    }),
    'utf8'
  ).toString('base64url');

  const signingInput = \`\${opts.method.toUpperCase()}\\n\${opts.pathWithQuery}\\n\${identityHeader}\`;
  const privateKey = crypto.createPrivateKey({
    key: { kty: 'OKP', crv: 'Ed25519', x: opts.publicKeyB64Url, d: opts.privateSeedB64Url },
    format: 'jwk',
  });

  const signatureHeader = crypto
    .sign(null, Buffer.from(signingInput, 'utf8'), privateKey)
    .toString('base64url');

  return {
    'Agent-Identity': identityHeader,
    'Agent-Signature': signatureHeader,
    'Signature-Input': \`sig1=("@method" "@path" "agent-identity");created=\${ts};keyid="\${opts.agentId}";alg="ed25519"\`,
  };
}`}
              />
            </section>

            {/* 7. Well-Known Discovery */}
            <section id="well-known" className="space-y-4">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2.5">
                  <FileJson className="h-5 w-5 text-violet-400" />
                  <h2 className="text-xl font-bold text-white">
                    7. Machine-Readable Discovery (<code className="font-mono text-base">/.well-known/agent-policy.json</code>)
                  </h2>
                </div>
                <a
                  href="/.well-known/agent-policy.json"
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-1 font-mono text-xs text-violet-300 hover:underline"
                >
                  <span>Open Live Endpoint</span>
                  <ExternalLink className="h-3.5 w-3.5" />
                </a>
              </div>

              <p className="text-sm leading-relaxed text-slate-300">
                When an unverified crawler is throttled (<code className="font-mono">HTTP 429</code>),
                AgenDetect attaches{' '}
                <code className="font-mono text-amber-300">
                  Link: &lt;https://agendetect.com/docs#self-id&gt;; rel=&quot;agent-policy&quot;
                </code>{' '}
                and serves <code className="font-mono">/.well-known/agent-policy.json</code> so
                autonomous frameworks can automatically discover public-key registration and rate-tier
                contracts.
              </p>

              <CodeBlock
                title="GET /.well-known/agent-policy.json"
                language="json"
                code={`{
  "protocol": "agendetect-rfc9421-v1",
  "specification": "https://agendetect.com/docs#self-id",
  "registry_endpoint": "https://agendetect.com/api/registry/agents",
  "inspect_endpoint": "${edgeUrl}/api/v1/inspect",
  "signature": {
    "algorithm": "Ed25519",
    "headers_required": ["Agent-Identity", "Agent-Signature"],
    "canonical_signing_input": "{UPPERCASE_HTTP_METHOD}\\\\n{REQUEST_PATH_WITH_QUERY}\\\\n{RAW_AGENT_IDENTITY_HEADER}",
    "replay_window_seconds": 300
  },
  "tiers": {
    "verified_agent": { "action": "ALLOW", "lite_markdown_header": "Accept: text/markdown", "default_max_rps": 15 },
    "unverified_agent": { "action": "THROTTLE", "tarpit_ms": 350 },
    "scraper_swarm": { "action": "BLOCK" }
  }
}`}
              />

              <div className="panel-card mt-6 flex flex-col items-start justify-between gap-4 rounded-2xl p-6 sm:flex-row sm:items-center">
                <div>
                  <h4 className="text-base font-semibold text-white">
                    Ready to mint an Ed25519 keypair and test against the live Go Edge?
                  </h4>
                  <p className="mt-1 text-xs text-slate-400">
                    Generate a trusted <code className="font-mono text-emerald-300">agent_id</code> in
                    one click and get a working signed <code className="font-mono">curl</code> command.
                  </p>
                </div>
                <Link
                  href="/dashboard?tab=registry"
                  className="inline-flex shrink-0 items-center gap-2 rounded-xl border border-emerald-500/45 bg-emerald-500/20 px-4 py-2.5 text-xs font-semibold text-white hover:bg-emerald-500/30"
                >
                  <span>Open Minting Playground</span>
                  <ArrowRight className="h-3.5 w-3.5" />
                </Link>
              </div>
            </section>
          </main>
        </div>
      </div>

      <footer className="mt-12 border-t border-white/[0.08] py-8">
        <div className="mx-auto flex max-w-7xl items-center justify-between px-4 text-xs text-slate-500 sm:px-6 lg:px-8">
          <BrandMark compact />
          <span className="font-mono">RFC 9421 Ed25519 Agentic Governance Protocol</span>
        </div>
      </footer>
    </div>
  );
}
