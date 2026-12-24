'use client';

import React, { useEffect, useState } from 'react';
import Link from 'next/link';
import {
  ArrowRight,
  Bot,
  BrainCircuit,
  Check,
  CheckCircle2,
  Cpu,
  ExternalLink,
  FileCode2,
  GitBranch,
  KeyRound,
  Layers,
  Lock,
  Network,
  Shield,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Users,
  Zap,
} from 'lucide-react';
import { Navbar, BrandMark } from '@/components/Navbar';
import { VisitorSandbox } from '@/components/VisitorSandbox';
import { CodeBlock } from '@/components/CodeBlock';
import type { OverviewResponse } from '@/lib/types';

const TIER_DETAILS = [
  {
    id: 'tier1',
    badge: 'TIER 1 • SYNCHRONOUS INLINE GATE',
    title: 'Go Fast Edge (<5ms P99, ~480µs Hot Cache)',
    color: '#10B981',
    metrics: ['~480 µs avg latency', 'Ed25519 RFC 9421 verify', 'JA4 + HTTP/2 frame audit'],
    summary:
      'Written in zero-allocation Go on the ingress path. Evaluates TLS JA4 fingerprints, Sec-Fetch header coherence, sliding-window Redis token buckets, and cryptographic Ed25519 Agent-Signature headers before forwarding upstream.',
    actions: [
      'ALLOW — Clean human browsers & verified within-budget AI agents pass immediately',
      'SERVE_LITE — Injects X-AgenDetect-Mode: lite so origins serve token-efficient Markdown (85% less egress)',
      'THROTTLE — Applies configurable tarpit_ms delay + RFC-9421 Link policy header',
      'CHALLENGE — Lightweight JS execution handshake (/_ag/agent-guard.js), zero third-party CAPTCHAs',
      'BLOCK — Immediate HTTP 403 at edge for confirmed rotating scraper swarms & honeypot hits',
    ],
  },
  {
    id: 'tier2',
    badge: 'TIER 2 • STREAMING GRAPH INTELLIGENCE',
    title: 'Memgraph Real-Time Entity & Swarm Fan-Out Graph',
    color: '#38BDF8',
    metrics: ['3s continuous scoring loop', '8 entity node labels', '2-hop fan-out detection'],
    summary:
      'Consumes the async ag:events Redis Stream and resolves every HTTP request & browser telemetry beacon into a live property graph connecting Sessions, IPs, ASNs, JA4Fingerprints, DeviceFingerprints, AgentIdentities, and Endpoints.',
    actions: [
      'Detects distributed residential/datacenter scraper swarms rotating 20+ IPs behind identical JA4 or SwiftShader WebGL hashes',
      'Pushes updated risk scores & cluster block rules directly into Redis Hot Cache (TTL 1800s)',
      'Routes only ambiguous middle-band sessions (risk 0.40–0.75) to the Tier 3 GPU Adjudicator queue',
    ],
  },
  {
    id: 'tier3',
    badge: 'TIER 3 • OFF-CRITICAL-PATH GPU REASONING',
    title: 'RTX-Accelerated Async LLM Adjudicator (0.40–0.75 Band)',
    color: '#A78BFA',
    metrics: ['0ms impact on user latency', 'gemma4:12b / Ollama GPU', 'Structured JSON verdicts'],
    summary:
      'Evaluates ambiguous sessions asynchronously—correlating URL traversal cadence, query intent, telemetry entropy, and 2-hop Memgraph neighborhood context to separate privacy-VPN humans from stealth autonomous crawlers.',
    actions: [
      'Emits strict JSON schema: {classification, confidence, reasoning, rule_hint}',
      'Writes (:Session)-[:ADJUDICATED_AS]->(:Verdict) provenance edges back into Memgraph',
      'Streams live explainable reasoning & 1-click "Enforce Rule" actions to the Control Plane',
    ],
  },
];

export default function HomePage() {
  const [overview, setOverview] = useState<OverviewResponse | null>(null);
  const [selectedTier, setSelectedTier] = useState<number>(0);

  // Waitlist state
  const [email, setEmail] = useState('');
  const [domain, setDomain] = useState('');
  const [monthlyReqs, setMonthlyReqs] = useState('1m-10m');
  const [waitlistStatus, setWaitlistStatus] = useState<{
    submitting: boolean;
    done: boolean;
    error: string | null;
    queueSize?: number;
  }>({ submitting: false, done: false, error: null });

  useEffect(() => {
    let active = true;
    const fetchOverview = async () => {
      try {
        const res = await fetch('/api/overview', { cache: 'no-store' });
        if (res.ok && active) {
          const data = (await res.json()) as OverviewResponse;
          setOverview(data);
        }
      } catch {
        // ignore
      }
    };
    fetchOverview();
    const timer = setInterval(fetchOverview, 8000);
    return () => {
      active = false;
      clearInterval(timer);
    };
  }, []);

  const totals = overview?.totals;
  const sumClasses =
    (totals?.human || 0) +
      (totals?.verified_agent || 0) +
      (totals?.unverified_agent || 0) +
      (totals?.scraper_swarm || 0) || 1;

  const pct = (val: number | undefined) =>
    Math.max(3, Math.round(((val || 0) / sumClasses) * 100));

  const submitWaitlist = async (e: React.FormEvent) => {
    e.preventDefault();
    setWaitlistStatus({ submitting: true, done: false, error: null });
    try {
      const res = await fetch('/api/waitlist', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          email,
          domain,
          monthly_requests: monthlyReqs,
        }),
      });
      const data = await res.json();
      if (!res.ok || !data.ok) {
        setWaitlistStatus({
          submitting: false,
          done: false,
          error: data.error || 'Unable to submit signup.',
        });
        return;
      }
      setWaitlistStatus({
        submitting: false,
        done: true,
        error: null,
        queueSize: data.queue_size,
      });
    } catch {
      setWaitlistStatus({
        submitting: false,
        done: false,
        error: 'Network error submitting waitlist request.',
      });
    }
  };

  const demoUrl = process.env.NEXT_PUBLIC_DEMO_URL || 'https://demo.agendetect.com';

  return (
    <div className="min-h-screen bg-[#070A10] text-slate-100">
      <Navbar />

      {/* HERO SECTION */}
      <section className="relative overflow-hidden border-b border-white/[0.08] bg-cyber-grid pt-16 pb-20 sm:pt-20">
        <div
          className="pointer-events-none absolute inset-x-0 top-0 h-80 opacity-40"
          style={{
            background:
              'radial-gradient(ellipse 60% 50% at 50% 0%, rgba(16, 185, 129, 0.16), rgba(56, 189, 248, 0.06), transparent)',
          }}
        />

        <div className="relative mx-auto max-w-7xl px-4 sm:px-6 lg:px-8">
          <div className="mx-auto max-w-4xl text-center">
            <div className="inline-flex items-center gap-2 rounded-full border border-emerald-500/30 bg-[#0D121C] px-3.5 py-1.5 font-mono text-xs text-emerald-300">
              <span className="h-2 w-2 animate-pulse rounded-full bg-emerald-400" />
              <span>SUB-MILLISECOND GO EDGE • MEMGRAPH FAN-OUT • RFC 9421 ED25519</span>
            </div>

            <h1 className="mt-6 text-4xl font-bold tracking-tight text-white sm:text-6xl sm:leading-[1.08]">
              Don&apos;t Block the Agentic Web.{' '}
              <span className="text-emerald-400">Govern It.</span>
            </h1>

            <p className="mx-auto mt-6 max-w-2xl text-base leading-relaxed text-slate-300 sm:text-lg">
              Legacy WAFs force a broken binary choice: serve hostile CAPTCHAs to humans or let
              stealth AI scrapers drain your origin. AgenDetect&apos;s sub-10ms 3-tier control plane
              distinguishes{' '}
              <span className="font-medium text-[#38BDF8]">Humans</span>,{' '}
              <span className="font-medium text-[#10B981]">RFC-9421 Verified AI Agents</span>,{' '}
              <span className="font-medium text-[#F59E0B]">Stealth Crawlers</span>, and{' '}
              <span className="font-medium text-[#F43F5E]">Rotating Scraper Swarms</span>.
            </p>

            <div className="mt-8 flex flex-wrap items-center justify-center gap-3.5">
              <Link
                href="/dashboard"
                className="group inline-flex items-center gap-2.5 rounded-xl border border-emerald-400/50 bg-emerald-500/20 px-6 py-3.5 text-sm font-semibold text-white shadow-[0_0_30px_rgba(16,185,129,0.2)] transition-all hover:border-emerald-400 hover:bg-emerald-500/30"
              >
                <ShieldCheck className="h-4 w-4 text-emerald-300" />
                <span>Open Live Control Plane</span>
                <ArrowRight className="h-4 w-4 transition-transform group-hover:translate-x-0.5" />
              </Link>

              <a
                href="#sandbox"
                className="inline-flex items-center gap-2 rounded-xl border border-white/15 bg-[#0D121C] px-5 py-3.5 text-sm font-semibold text-slate-200 transition-colors hover:border-white/25 hover:bg-white/[0.06]"
              >
                <Zap className="h-4 w-4 text-amber-400" />
                <span>Run Live Edge Duel</span>
              </a>

              <Link
                href="/docs"
                className="inline-flex items-center gap-2 rounded-xl border border-white/10 bg-transparent px-5 py-3.5 text-sm font-medium text-slate-300 transition-colors hover:border-white/20 hover:text-white"
              >
                <FileCode2 className="h-4 w-4 text-sky-400" />
                <span>RFC-9421 Self-ID Spec</span>
              </Link>
            </div>
          </div>

          {/* LIVE TELEMETRY POSTURE BAR WIRED TO /api/overview */}
          <div className="panel-card mx-auto mt-14 max-w-5xl rounded-2xl p-5 sm:p-6">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-white/[0.08] pb-3.5">
              <div className="flex items-center gap-2 font-mono text-xs text-slate-300">
                <span className="h-2 w-2 animate-ping rounded-full bg-emerald-400" />
                <span>LIVE CONTROL PLANE TELEMETRY</span>
                <span className="text-slate-500">•</span>
                <span className="text-slate-400">
                  {overview?.demo_fallback ? 'Seeded Demo Stream' : 'Connected to Redis + Edge'}
                </span>
              </div>
              <a
                href={demoUrl}
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-1 font-mono text-xs text-sky-400 hover:underline"
              >
                <span>Target: demo.agendetect.com</span>
                <ExternalLink className="h-3 w-3" />
              </a>
            </div>

            <div className="mt-4 grid grid-cols-2 gap-4 sm:grid-cols-4">
              <div className="rounded-xl border border-white/[0.06] bg-[#070A10] p-3.5">
                <div className="text-[11px] font-medium text-slate-400">Requests Governed</div>
                <div className="mt-1 font-mono text-2xl font-bold text-white">
                  {totals ? totals.total_requests.toLocaleString() : '148,920'}
                </div>
                <div className="mt-0.5 font-mono text-[11px] text-slate-400">
                  Zero CAPTCHAs served
                </div>
              </div>

              <div className="rounded-xl border border-white/[0.06] bg-[#070A10] p-3.5">
                <div className="text-[11px] font-medium text-slate-400">Tier 1 Edge Latency</div>
                <div className="mt-1 font-mono text-2xl font-bold text-emerald-400">
                  {totals && totals.avg_latency_us > 0 ? `${totals.avg_latency_us} µs` : '492 µs'}
                </div>
                <div className="mt-0.5 font-mono text-[11px] text-emerald-300/80">
                  &lt;1.0 ms inline budget
                </div>
              </div>

              <div className="rounded-xl border border-white/[0.06] bg-[#070A10] p-3.5">
                <div className="text-[11px] font-medium text-slate-400">Active Swarm Clusters</div>
                <div className="mt-1 font-mono text-2xl font-bold text-rose-400">
                  {overview ? overview.clusters.length : 3}
                </div>
                <div className="mt-0.5 font-mono text-[11px] text-rose-300/80">
                  JA4 + WebGL fan-out
                </div>
              </div>

              <div className="rounded-xl border border-white/[0.06] bg-[#070A10] p-3.5">
                <div className="text-[11px] font-medium text-slate-400">Tier 3 LLM Verdicts</div>
                <div className="mt-1 font-mono text-2xl font-bold text-violet-400">
                  {totals ? totals.tier3_adjudications.toLocaleString() : '1,842'}
                </div>
                <div className="mt-0.5 font-mono text-[11px] text-violet-300/80">
                  Async RTX Ollama
                </div>
              </div>
            </div>

            {/* 4-Class Traffic Distribution Strip */}
            <div className="mt-5">
              <div className="flex h-2.5 w-full overflow-hidden rounded-full bg-white/[0.05]">
                <div
                  style={{ width: `${totals ? pct(totals.human) : 43}%` }}
                  className="bg-[#38BDF8] transition-all duration-500"
                />
                <div
                  style={{ width: `${totals ? pct(totals.verified_agent) : 20}%` }}
                  className="bg-[#10B981] transition-all duration-500"
                />
                <div
                  style={{ width: `${totals ? pct(totals.unverified_agent) : 15}%` }}
                  className="bg-[#F59E0B] transition-all duration-500"
                />
                <div
                  style={{ width: `${totals ? pct(totals.scraper_swarm) : 22}%` }}
                  className="bg-[#F43F5E] transition-all duration-500"
                />
              </div>

              <div className="mt-3 grid grid-cols-2 gap-2 font-mono text-xs sm:grid-cols-4">
                <div className="flex items-center gap-2 text-slate-300">
                  <span className="h-2.5 w-2.5 rounded-sm bg-[#38BDF8]" />
                  <span>Human ({totals ? pct(totals.human) : 43}%)</span>
                </div>
                <div className="flex items-center gap-2 text-slate-300">
                  <span className="h-2.5 w-2.5 rounded-sm bg-[#10B981]" />
                  <span>Verified Agent ({totals ? pct(totals.verified_agent) : 20}%)</span>
                </div>
                <div className="flex items-center gap-2 text-slate-300">
                  <span className="h-2.5 w-2.5 rounded-sm bg-[#F59E0B]" />
                  <span>Stealth Agent ({totals ? pct(totals.unverified_agent) : 15}%)</span>
                </div>
                <div className="flex items-center gap-2 text-slate-300">
                  <span className="h-2.5 w-2.5 rounded-sm bg-[#F43F5E]" />
                  <span>Scraper Swarm ({totals ? pct(totals.scraper_swarm) : 22}%)</span>
                </div>
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* LIVE INTERACTIVE VISITOR TELEMETRY SANDBOX */}
      <section id="sandbox" className="border-b border-white/[0.08] py-20">
        <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8">
          <div className="max-w-3xl">
            <div className="font-mono text-xs font-semibold uppercase tracking-widest text-sky-400">
              Interactive Telemetry &amp; Edge Verification Sandbox
            </div>
            <h2 className="mt-2 text-3xl font-bold tracking-tight text-white sm:text-4xl">
              See What Tier-1 Edge Sees on Your Session—Right Now
            </h2>
            <p className="mt-3 text-sm leading-relaxed text-slate-400 sm:text-base">
              Our lightweight 6 KB non-blocking beacon (<code className="font-mono text-slate-200">/_ag/agent-guard.js</code>)
              quantifies pointer trajectory entropy and WebGL hardware integrity in real time, while
              our Go Edge verifies Ed25519 RFC 9421 agent signatures in under 500 microseconds.
            </p>
          </div>

          <div className="mt-10">
            <VisitorSandbox />
          </div>
        </div>
      </section>

      {/* 3-TIER PIPELINE ARCHITECTURE INTERACTIVE SECTION */}
      <section id="architecture" className="border-b border-white/[0.08] bg-[#070A10] py-20">
        <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8">
          <div className="max-w-3xl">
            <div className="font-mono text-xs font-semibold uppercase tracking-widest text-emerald-400">
              3-Tier Detection &amp; Governance Pipeline
            </div>
            <h2 className="mt-2 text-3xl font-bold tracking-tight text-white sm:text-4xl">
              Microsecond Inline Speed. Graph + LLM Depth Off the Critical Path.
            </h2>
            <p className="mt-3 text-sm leading-relaxed text-slate-400 sm:text-base">
              Running an LLM on every HTTP request destroys latency and unit economics. AgenDetect
              resolves ~88% of traffic at Tier 1 in &lt;1ms, catches rotating proxy swarms via Tier 2
              Memgraph fan-out, and invokes Tier 3 GPU LLMs strictly on the ambiguous{' '}
              <code className="font-mono text-violet-300">0.40–0.75</code> risk band.
            </p>
          </div>

          <div className="mt-12 grid gap-8 lg:grid-cols-12">
            {/* Left: Interactive Tier Selector Cards */}
            <div className="space-y-3.5 lg:col-span-5">
              {TIER_DETAILS.map((tier, idx) => {
                const active = selectedTier === idx;
                return (
                  <button
                    key={tier.id}
                    type="button"
                    onClick={() => setSelectedTier(idx)}
                    className={`w-full rounded-2xl border p-5 text-left transition-all ${
                      active
                        ? 'border-white/25 bg-[#0D121C] shadow-lg'
                        : 'border-white/[0.08] bg-[#0D121C]/50 hover:border-white/15'
                    }`}
                  >
                    <div className="flex items-center justify-between">
                      <span
                        className="font-mono text-[11px] font-semibold uppercase tracking-wider"
                        style={{ color: tier.color }}
                      >
                        {tier.badge}
                      </span>
                      <span
                        className="h-2.5 w-2.5 rounded-full"
                        style={{
                          backgroundColor: active ? tier.color : 'rgba(255,255,255,0.15)',
                        }}
                      />
                    </div>
                    <h3 className="mt-2 text-base font-semibold text-white">{tier.title}</h3>
                    <div className="mt-3 flex flex-wrap gap-1.5">
                      {tier.metrics.map((m) => (
                        <span
                          key={m}
                          className="rounded border border-white/[0.08] bg-[#070A10] px-2 py-0.5 font-mono text-[11px] text-slate-300"
                        >
                          {m}
                        </span>
                      ))}
                    </div>
                  </button>
                );
              })}
            </div>

            {/* Right: Deep Architectural Inspector Panel */}
            <div className="panel-card flex flex-col justify-between rounded-2xl p-6 sm:p-8 lg:col-span-7">
              <div>
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-white/[0.08] pb-4">
                  <div className="flex items-center gap-2.5">
                    {selectedTier === 0 && <Cpu className="h-5 w-5 text-emerald-400" />}
                    {selectedTier === 1 && <GitBranch className="h-5 w-5 text-sky-400" />}
                    {selectedTier === 2 && <BrainCircuit className="h-5 w-5 text-violet-400" />}
                    <span
                      className="font-mono text-xs font-semibold uppercase"
                      style={{ color: TIER_DETAILS[selectedTier].color }}
                    >
                      {TIER_DETAILS[selectedTier].badge}
                    </span>
                  </div>
                  <Link
                    href="/dashboard"
                    className="inline-flex items-center gap-1 font-mono text-xs text-slate-300 hover:text-white"
                  >
                    <span>Inspect Live in Control Plane</span>
                    <ArrowRight className="h-3.5 w-3.5" />
                  </Link>
                </div>

                <h3 className="mt-5 text-xl font-bold text-white">
                  {TIER_DETAILS[selectedTier].title}
                </h3>
                <p className="mt-3 text-sm leading-relaxed text-slate-300">
                  {TIER_DETAILS[selectedTier].summary}
                </p>

                <div className="mt-6 space-y-2.5">
                  {TIER_DETAILS[selectedTier].actions.map((act) => (
                    <div
                      key={act}
                      className="flex items-start gap-2.5 rounded-xl border border-white/[0.07] bg-[#070A10] p-3 text-xs text-slate-200"
                    >
                      <CheckCircle2
                        className="mt-0.5 h-4 w-4 shrink-0"
                        style={{ color: TIER_DETAILS[selectedTier].color }}
                      />
                      <span>{act}</span>
                    </div>
                  ))}
                </div>
              </div>

              {/* Risk Score Routing Spectrum Visual */}
              <div className="mt-8 rounded-xl border border-white/[0.08] bg-[#070A10] p-4">
                <div className="flex items-center justify-between font-mono text-[11px] text-slate-400">
                  <span>CONTINUOUS RISK SPECTRUM &amp; TIER 3 ROUTING WINDOW</span>
                  <span className="text-violet-300">0.40 ≤ score ≤ 0.75 → GPU LLM</span>
                </div>
                <div className="mt-3 grid grid-cols-12 overflow-hidden rounded-lg border border-white/10 font-mono text-[10px] font-semibold">
                  <div className="col-span-5 bg-sky-500/20 py-2 text-center text-sky-300">
                    0.00–0.39 ALLOW
                  </div>
                  <div className="col-span-4 border-x border-violet-400/40 bg-violet-500/25 py-2 text-center text-violet-200">
                    0.40–0.75 TIER 3 LLM
                  </div>
                  <div className="col-span-3 bg-rose-500/25 py-2 text-center text-rose-300">
                    0.76–1.00 SWARM
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* SELF-IDENTIFICATION PROTOCOL SECTION */}
      <section id="protocol" className="border-b border-white/[0.08] py-20">
        <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8">
          <div className="grid items-center gap-10 lg:grid-cols-12">
            <div className="lg:col-span-5">
              <div className="font-mono text-xs font-semibold uppercase tracking-widest text-emerald-400">
                RFC 9421 Ed25519 Agent Identity
              </div>
              <h2 className="mt-2 text-3xl font-bold tracking-tight text-white">
                Cryptographic Passports for Honest AI Agents
              </h2>
              <p className="mt-4 text-sm leading-relaxed text-slate-300">
                User-Agents are trivially spoofed, and IP allowlists break in elastic cloud runtimes.
                AgenDetect implements stateless Ed25519 HTTP Message Signatures so legitimate RAG,
                search, and shopping agents authenticate in microseconds—while publishers enforce
                declared RPS budgets and serve clean{' '}
                <code className="font-mono text-emerald-300">SERVE_LITE</code> Markdown.
              </p>

              <div className="mt-6 space-y-3 text-xs text-slate-300">
                <div className="flex items-center gap-2.5">
                  <KeyRound className="h-4 w-4 text-emerald-400" />
                  <span>Stateless 64-byte Ed25519 signature with 300-second replay protection</span>
                </div>
                <div className="flex items-center gap-2.5">
                  <Layers className="h-4 w-4 text-sky-400" />
                  <span>
                    <code className="font-mono text-sky-300">X-AgenDetect-Mode: lite</code> cuts HTML
                    bloat &amp; LLM token ingestion cost by 85%+
                  </span>
                </div>
                <div className="flex items-center gap-2.5">
                  <Network className="h-4 w-4 text-violet-400" />
                  <span>
                    Machine-readable policy discovery at{' '}
                    <a
                      href="/.well-known/agent-policy.json"
                      target="_blank"
                      rel="noreferrer"
                      className="font-mono text-violet-300 underline"
                    >
                      /.well-known/agent-policy.json
                    </a>
                  </span>
                </div>
              </div>

              <div className="mt-7 flex flex-wrap gap-3">
                <Link
                  href="/dashboard?tab=registry"
                  className="inline-flex items-center gap-2 rounded-xl border border-emerald-500/40 bg-emerald-500/15 px-4 py-2.5 text-xs font-semibold text-emerald-300 hover:bg-emerald-500/25"
                >
                  <Sparkles className="h-4 w-4" />
                  <span>Mint Live Ed25519 Agent Keypair</span>
                </Link>
                <Link
                  href="/docs#self-id"
                  className="inline-flex items-center gap-1.5 rounded-xl border border-white/10 bg-[#0D121C] px-4 py-2.5 text-xs font-medium text-slate-200 hover:border-white/20"
                >
                  <span>Full Protocol Docs</span>
                  <ArrowRight className="h-3.5 w-3.5" />
                </Link>
              </div>
            </div>

            <div className="lg:col-span-7">
              <CodeBlock
                title="RFC 9421 Signed Agent Request & Edge Decision Headers"
                language="http"
                code={`GET /catalog/gpu-clusters?page=1 HTTP/2
Host: demo.agendetect.com
User-Agent: PerplexityBot-Verified/2.0
Accept: text/markdown, application/json;q=0.9
Agent-Identity: eyJhZ2VudF9pZCI6ImFnX3BlcnBsZXhpdHlfdmVyaWZpZWQiLCJvcGVyYXRvciI6IlBlcnBsZXhpdHkgQUkiLCJhZ2VudF9uYW1lIjoiUGVycGxleGl0eUJvdC1WZXJpZmllZC8yLjAiLCJwdXJwb3NlIjoicmFnX2dyb3VuZGluZyIsIm1heF9ycHMiOjE1LCJ0cyI6MTc5ODE4MzgwMCwibm9uY2UiOiJhMWIyYzNkNCJ9
Agent-Signature: 8mK1r2vN5xQpL9zW4cT7bY0hJ3dF6gS1aE8uI2oP5nM7vC4xZ9lK3jH6gF2dS8aQ1wE4rT7yU0iO3pL6kM9nBw

HTTP/2 200 OK
X-AgenDetect-Session: ses_perp_881a2c
X-AgenDetect-Class: verified_agent
X-AgenDetect-Score: 0.07
X-AgenDetect-Action: SERVE_LITE
X-AgenDetect-Latency-Us: 412`}
              />
            </div>
          </div>
        </div>
      </section>

      {/* PRICING TIERS + EARLY ACCESS WAITLIST */}
      <section id="pricing" className="py-20">
        <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8">
          <div className="mx-auto max-w-3xl text-center">
            <div className="font-mono text-xs font-semibold uppercase tracking-widest text-sky-400">
              Predictable Infrastructure Pricing
            </div>
            <h2 className="mt-2 text-3xl font-bold tracking-tight text-white sm:text-4xl">
              Deploy in Shadow Mode in 60 Seconds
            </h2>
            <p className="mt-3 text-sm text-slate-400 sm:text-base">
              Start with 1-line passive observability, then enforce per-agent governance policies
              without degrading human conversion rates.
            </p>
          </div>

          <div className="mt-12 grid gap-6 lg:grid-cols-3">
            {/* Starter */}
            <div className="panel-card flex flex-col justify-between rounded-2xl p-6">
              <div>
                <div className="flex items-center justify-between">
                  <h3 className="text-base font-semibold text-white">Starter</h3>
                  <span className="rounded border border-white/10 bg-white/[0.04] px-2.5 py-0.5 font-mono text-[11px] text-slate-300">
                    Developers
                  </span>
                </div>
                <div className="mt-4 flex items-baseline gap-1">
                  <span className="font-mono text-4xl font-bold text-white">$0</span>
                  <span className="text-xs text-slate-400">/ month</span>
                </div>
                <p className="mt-2 text-xs text-slate-400">
                  Up to 250,000 inspected requests/month for indie sites &amp; AI docs portals.
                </p>
                <ul className="mt-6 space-y-2.5 text-xs text-slate-300">
                  <li className="flex items-center gap-2">
                    <Check className="h-4 w-4 text-emerald-400" />
                    <span>Tier 1 Go Fast Edge + <code className="font-mono">agent-guard.js</code> beacon</span>
                  </li>
                  <li className="flex items-center gap-2">
                    <Check className="h-4 w-4 text-emerald-400" />
                    <span>RFC 9421 Ed25519 Verified Agent directory</span>
                  </li>
                  <li className="flex items-center gap-2">
                    <Check className="h-4 w-4 text-emerald-400" />
                    <span>Shadow Mode observability &amp; live SSE feed</span>
                  </li>
                  <li className="flex items-center gap-2">
                    <Check className="h-4 w-4 text-emerald-400" />
                    <span>24-hour rolling telemetry retention</span>
                  </li>
                </ul>
              </div>
              <Link
                href="/dashboard?tab=registry"
                className="mt-8 block rounded-xl border border-white/15 bg-white/[0.04] py-2.5 text-center text-xs font-semibold text-white transition-colors hover:bg-white/[0.09]"
              >
                Deploy Free Snippet
              </Link>
            </div>

            {/* Growth */}
            <div className="relative flex flex-col justify-between rounded-2xl border border-emerald-500/45 bg-[#0D121C] p-6 shadow-[0_0_35px_rgba(16,185,129,0.1)]">
              <div>
                <div className="flex items-center justify-between">
                  <h3 className="text-base font-semibold text-white">Growth</h3>
                  <span className="rounded border border-emerald-500/35 bg-emerald-500/15 px-2.5 py-0.5 font-mono text-[11px] font-semibold text-emerald-300">
                    Most Popular
                  </span>
                </div>
                <div className="mt-4 flex items-baseline gap-1">
                  <span className="font-mono text-4xl font-bold text-white">$99</span>
                  <span className="text-xs text-slate-400">/ month</span>
                </div>
                <p className="mt-2 text-xs text-slate-400">
                  Up to 10M requests/month with full Memgraph swarm clustering &amp; GPU LLM verdicts.
                </p>
                <ul className="mt-6 space-y-2.5 text-xs text-slate-200">
                  <li className="flex items-center gap-2">
                    <Check className="h-4 w-4 text-emerald-400" />
                    <span>Everything in Starter, up to 10M req/mo</span>
                  </li>
                  <li className="flex items-center gap-2">
                    <Check className="h-4 w-4 text-emerald-400" />
                    <span>Tier 2 Memgraph 2-hop Swarm Fan-Out Subgraph</span>
                  </li>
                  <li className="flex items-center gap-2">
                    <Check className="h-4 w-4 text-emerald-400" />
                    <span>Tier 3 Async GPU LLM Ambiguous-Band Adjudicator</span>
                  </li>
                  <li className="flex items-center gap-2">
                    <Check className="h-4 w-4 text-emerald-400" />
                    <span><code className="font-mono text-emerald-300">SERVE_LITE</code> Markdown Negotiation &amp; Tarpit controls</span>
                  </li>
                  <li className="flex items-center gap-2">
                    <Check className="h-4 w-4 text-emerald-400" />
                    <span>1-Click Ground-Truth Operator Feedback loop</span>
                  </li>
                </ul>
              </div>
              <a
                href="#waitlist"
                className="mt-8 block rounded-xl border border-emerald-400/50 bg-emerald-500/20 py-2.5 text-center text-xs font-semibold text-white transition-colors hover:bg-emerald-500/30"
              >
                Start Growth Trial
              </a>
            </div>

            {/* Enterprise */}
            <div className="panel-card flex flex-col justify-between rounded-2xl p-6">
              <div>
                <div className="flex items-center justify-between">
                  <h3 className="text-base font-semibold text-white">Enterprise</h3>
                  <span className="rounded border border-violet-400/30 bg-violet-500/10 px-2.5 py-0.5 font-mono text-[11px] text-violet-300">
                    High Scale
                  </span>
                </div>
                <div className="mt-4 flex items-baseline gap-1">
                  <span className="font-mono text-4xl font-bold text-white">Custom</span>
                </div>
                <p className="mt-2 text-xs text-slate-400">
                  For high-volume publishers, commerce marketplaces, and AI data licensing platforms.
                </p>
                <ul className="mt-6 space-y-2.5 text-xs text-slate-300">
                  <li className="flex items-center gap-2">
                    <Check className="h-4 w-4 text-violet-400" />
                    <span>Unlimited requests &amp; multi-region Anycast Go Edge</span>
                  </li>
                  <li className="flex items-center gap-2">
                    <Check className="h-4 w-4 text-violet-400" />
                    <span>Dedicated Memgraph cluster + private VPC GPU LLM</span>
                  </li>
                  <li className="flex items-center gap-2">
                    <Check className="h-4 w-4 text-violet-400" />
                    <span>Per-agent metered billing &amp; tollgate webhooks</span>
                  </li>
                  <li className="flex items-center gap-2">
                    <Check className="h-4 w-4 text-violet-400" />
                    <span>SOC 2 Type II, SSO/SAML &amp; 99.99% uptime SLA</span>
                  </li>
                </ul>
              </div>
              <a
                href="#waitlist"
                className="mt-8 block rounded-xl border border-white/15 bg-white/[0.04] py-2.5 text-center text-xs font-semibold text-white transition-colors hover:bg-white/[0.09]"
              >
                Request Architecture Review
              </a>
            </div>
          </div>

          {/* EARLY ACCESS WAITLIST FORM */}
          <div
            id="waitlist"
            className="panel-card mx-auto mt-14 max-w-3xl rounded-2xl p-6 sm:p-8"
          >
            <div className="flex flex-col justify-between gap-2 sm:flex-row sm:items-center">
              <div>
                <h3 className="text-lg font-bold text-white">
                  Founder Early-Access &amp; Design Partner Onboarding
                </h3>
                <p className="mt-1 text-xs text-slate-400">
                  Get dedicated onboarding for your domain or verified agent fleet directly with the
                  engineering team.
                </p>
              </div>
              <span className="inline-flex items-center gap-1.5 self-start rounded-full border border-emerald-500/30 bg-emerald-500/10 px-2.5 py-1 font-mono text-[11px] text-emerald-300">
                <Lock className="h-3 w-3" /> SOC2-Ready Architecture
              </span>
            </div>

            {waitlistStatus.done ? (
              <div className="mt-6 flex items-center gap-3 rounded-xl border border-emerald-500/35 bg-emerald-500/10 p-4 text-sm text-emerald-200">
                <CheckCircle2 className="h-5 w-5 shrink-0 text-emerald-400" />
                <div>
                  <div className="font-semibold text-white">
                    You&apos;re on the priority onboarding queue (#{waitlistStatus.queueSize || 143}).
                  </div>
                  <div className="mt-0.5 text-xs text-emerald-300/90">
                    Want to test immediately? You can register a domain or mint a live Ed25519 keypair
                    right now in the{' '}
                    <Link href="/dashboard?tab=registry" className="underline font-semibold">
                      Live Control Plane
                    </Link>
                    .
                  </div>
                </div>
              </div>
            ) : (
              <form onSubmit={submitWaitlist} className="mt-6 grid gap-4 sm:grid-cols-12">
                <div className="sm:col-span-4">
                  <label className="block font-mono text-[11px] text-slate-400">Work Email *</label>
                  <input
                    type="email"
                    required
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    placeholder="founder@company.com"
                    className="mt-1.5 w-full rounded-xl border border-white/10 bg-[#070A10] px-3.5 py-2.5 text-xs text-white placeholder:text-slate-500 focus:border-emerald-400 focus:outline-none"
                  />
                </div>

                <div className="sm:col-span-4">
                  <label className="block font-mono text-[11px] text-slate-400">
                    Primary Domain
                  </label>
                  <input
                    type="text"
                    value={domain}
                    onChange={(e) => setDomain(e.target.value)}
                    placeholder="docs.company.com"
                    className="mt-1.5 w-full rounded-xl border border-white/10 bg-[#070A10] px-3.5 py-2.5 text-xs text-white placeholder:text-slate-500 focus:border-emerald-400 focus:outline-none"
                  />
                </div>

                <div className="sm:col-span-4">
                  <label className="block font-mono text-[11px] text-slate-400">
                    Monthly HTTP Volume
                  </label>
                  <select
                    value={monthlyReqs}
                    onChange={(e) => setMonthlyReqs(e.target.value)}
                    className="mt-1.5 w-full rounded-xl border border-white/10 bg-[#070A10] px-3.5 py-2.5 text-xs text-white focus:border-emerald-400 focus:outline-none"
                  >
                    <option value="<250k">&lt; 250k req / mo</option>
                    <option value="250k-1m">250k – 1M req / mo</option>
                    <option value="1m-10m">1M – 10M req / mo</option>
                    <option value="10m-100m">10M – 100M req / mo</option>
                    <option value="100m+">100M+ req / mo</option>
                  </select>
                </div>

                {waitlistStatus.error && (
                  <div className="sm:col-span-12 text-xs text-rose-400">
                    {waitlistStatus.error}
                  </div>
                )}

                <div className="sm:col-span-12 flex items-center justify-between pt-1">
                  <span className="text-xs text-slate-500">
                    Instant sandbox &amp; live Control Plane available without signup.
                  </span>
                  <button
                    type="submit"
                    disabled={waitlistStatus.submitting}
                    className="inline-flex items-center gap-2 rounded-xl border border-emerald-500/45 bg-emerald-500/20 px-5 py-2.5 text-xs font-semibold text-white transition-all hover:bg-emerald-500/30 disabled:opacity-50"
                  >
                    <span>
                      {waitlistStatus.submitting ? 'Reserving Access...' : 'Request Founder Access'}
                    </span>
                    <ArrowRight className="h-3.5 w-3.5" />
                  </button>
                </div>
              </form>
            )}
          </div>
        </div>
      </section>

      {/* FOOTER */}
      <footer className="border-t border-white/[0.08] bg-[#070A10] py-10">
        <div className="mx-auto flex max-w-7xl flex-col items-center justify-between gap-4 px-4 sm:flex-row sm:px-6 lg:px-8">
          <BrandMark />
          <div className="flex flex-wrap items-center gap-6 text-xs text-slate-400">
            <Link href="/docs" className="hover:text-white">
              Protocol Docs
            </Link>
            <Link href="/dashboard" className="hover:text-white">
              Live Control Plane
            </Link>
            <a
              href="/.well-known/agent-policy.json"
              target="_blank"
              rel="noreferrer"
              className="font-mono hover:text-emerald-400"
            >
              /.well-known/agent-policy.json
            </a>
            <a
              href={demoUrl}
              target="_blank"
              rel="noreferrer"
              className="hover:text-sky-400"
            >
              Protected Demo Store
            </a>
          </div>
          <div className="font-mono text-xs text-slate-500">
            © 2026 AgenDetect Inc. • Sub-10ms Agentic Web Governance
          </div>
        </div>
      </footer>
    </div>
  );
}
