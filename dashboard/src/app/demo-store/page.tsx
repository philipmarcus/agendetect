import React from 'react';
import Link from 'next/link';
import { headers } from 'next/headers';
import {
  ArrowRight,
  BookOpen,
  Cpu,
  ExternalLink,
  FileText,
  Layers,
  Server,
  ShieldAlert,
  ShieldCheck,
  Terminal,
} from 'lucide-react';
import { evaluateCloudRequest, extractNormalizedHeaders } from '@/lib/cloud-engine';
import { DEMO_CATALOG_PRODUCTS, DEMO_RESEARCH_ARTICLES } from '@/lib/demo-store-data';
import type { TrafficClassification } from '@/lib/types';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

const CATEGORIES = [
  'All Systems',
  'GPU Clusters',
  'Edge Inference',
  'Optical Networking',
  'Sovereign Appliances',
];

function classTone(cls: TrafficClassification): string {
  switch (cls) {
    case 'human':
      return 'border-sky-400/40 bg-sky-400/15 text-sky-300';
    case 'verified_agent':
      return 'border-emerald-500/40 bg-emerald-500/15 text-emerald-300';
    case 'unverified_agent':
      return 'border-amber-500/40 bg-amber-500/15 text-amber-300';
    case 'scraper_swarm':
      return 'border-rose-500/40 bg-rose-500/15 text-rose-300';
  }
}

export default async function DemoStorePage({
  searchParams,
}: {
  searchParams: Promise<{ category?: string; page?: string }>;
}) {
  const resolvedHeaders = await headers();
  const resolvedParams = await searchParams;
  const selectedCategory = (resolvedParams.category || 'All Systems').trim();

  const qs = new URLSearchParams();
  if (resolvedParams.category) qs.set('category', resolvedParams.category);
  if (resolvedParams.page) qs.set('page', resolvedParams.page);
  const pathWithQuery = `/demo-store${qs.toString() ? `?${qs.toString()}` : ''}`;

  const decision = await evaluateCloudRequest({
    method: 'GET',
    pathWithQuery,
    site_id: 'demo.agendetect.com',
    headers: extractNormalizedHeaders(resolvedHeaders),
    persist: true,
  });

  const filteredProducts =
    selectedCategory && selectedCategory !== 'All Systems'
      ? DEMO_CATALOG_PRODUCTS.filter(
          (p) => p.category.toLowerCase() === selectedCategory.toLowerCase()
        )
      : DEMO_CATALOG_PRODUCTS;

  const isBlocked = !decision.shadow_mode && decision.action === 'BLOCK';

  return (
    <div className="min-h-screen bg-[#070B12] text-slate-100">
      {/* Live AgenDetect Browser Beacon */}
      <script src="/_ag/agent-guard.js" data-site-id="demo.agendetect.com" async />

      {/* Invisible Crawler Honeypot Trap Link (ignored by humans & compliant robots.txt agents) */}
      <a
        href="/_ag/trap"
        rel="nofollow"
        tabIndex={-1}
        aria-hidden="true"
        style={{ display: 'none' }}
      >
        Meridian Internal Raw Pricing Snapshot Export
      </a>

      {/* STICKY AGENDETECT EDGE TELEMETRY STRIP */}
      <div className="sticky top-0 z-50 border-b border-sky-400/25 bg-[#08111F]/95 px-4 py-2.5 font-mono text-xs backdrop-blur-md">
        <div className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-2.5">
          <div className="flex flex-wrap items-center gap-2">
            <span className="inline-flex items-center gap-1.5 rounded border border-emerald-500/40 bg-emerald-500/15 px-2.5 py-0.5 text-[11px] font-semibold text-emerald-300">
              <ShieldCheck className="h-3.5 w-3.5 text-emerald-400" />
              PROTECTED BY AGENDETECT EDGE
            </span>

            <span className={`rounded border px-2 py-0.5 text-[11px] font-semibold uppercase ${classTone(decision.classification)}`}>
              class: {decision.classification}
            </span>

            <span className="rounded border border-white/10 bg-[#0D1421] px-2 py-0.5 text-[11px] text-slate-300">
              score: <strong className="text-white">{decision.risk_score.toFixed(2)}</strong>
            </span>

            <span className="rounded border border-white/10 bg-[#0D1421] px-2 py-0.5 text-[11px] text-slate-300">
              action: <strong className="text-emerald-300">{decision.action}</strong>
            </span>

            <span className="hidden rounded border border-white/10 bg-[#0D1421] px-2 py-0.5 text-[11px] text-slate-400 md:inline-block">
              session: <strong className="text-slate-200">{decision.session_id}</strong>
            </span>

            <span className="hidden rounded border border-white/10 bg-[#0D1421] px-2 py-0.5 text-[11px] text-slate-400 xl:inline-block">
              latency: <strong className="text-emerald-400">{decision.latency_us} µs</strong>
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <a
              href="/demo-store?format=lite"
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center gap-1 rounded border border-teal-400/40 bg-teal-400/10 px-2.5 py-1 text-[11px] font-semibold text-teal-300 transition-colors hover:bg-teal-400/20"
              title="Preview token-efficient Markdown served under SERVE_LITE"
            >
              <FileText className="h-3 w-3" />
              <span>SERVE_LITE Markdown</span>
            </a>

            <Link
              href="/dashboard"
              className="inline-flex items-center gap-1 rounded border border-sky-400/40 bg-sky-400/10 px-2.5 py-1 text-[11px] font-semibold text-sky-300 transition-colors hover:bg-sky-400/20"
            >
              <span>Control Plane</span>
              <ArrowRight className="h-3 w-3" />
            </Link>
          </div>
        </div>
      </div>

      {/* MERIDIAN STOREFRONT HEADER */}
      <header className="border-b border-white/[0.08] bg-[#0D1421]/85">
        <div className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-4 px-4 py-5 sm:px-6 lg:px-8">
          <div className="flex items-center gap-3">
            <div className="flex h-10 w-10 items-center justify-center rounded-xl border border-sky-400/35 bg-sky-400/10">
              <Server className="h-5 w-5 text-sky-300" />
            </div>
            <div>
              <div className="flex items-center gap-2">
                <span className="text-lg font-bold tracking-tight text-white">
                  MERIDIAN <span className="text-sky-400">COMPUTE &amp; RESEARCH</span>
                </span>
                <span className="rounded border border-white/10 bg-white/[0.04] px-2 py-0.5 font-mono text-[10px] text-slate-400">
                  ORIGIN DEMO TARGET
                </span>
              </div>
              <p className="text-xs text-slate-400">
                Enterprise AI Cluster Hardware, Co-Packaged 800G Photonics &amp; Systems Telemetry
              </p>
            </div>
          </div>

          <nav className="flex flex-wrap items-center gap-4 text-xs font-medium text-slate-300">
            <a href="#catalog" className="hover:text-white">
              Hardware Catalog
            </a>
            <a href="#pricing-feed" className="hover:text-white">
              Spot &amp; Reserved Feed
            </a>
            <a href="#research" className="hover:text-white">
              Research Briefs
            </a>
            <a
              href="/.well-known/agent-policy.json"
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center gap-1 font-mono text-emerald-300 hover:underline"
            >
              <span>agent-policy.json</span>
              <ExternalLink className="h-3 w-3" />
            </a>
          </nav>
        </div>
      </header>

      {isBlocked ? (
        <main className="mx-auto max-w-3xl px-4 py-16">
          <div className="rounded-2xl border border-rose-500/40 bg-[#0D1421] p-8">
            <div className="inline-flex items-center gap-2 rounded-full border border-rose-500/40 bg-rose-500/15 px-3 py-1 font-mono text-xs font-semibold text-rose-300">
              <ShieldAlert className="h-4 w-4" />
              <span>HTTP 403 • AGENDETECT EDGE ENFORCEMENT BLOCK</span>
            </div>
            <h1 className="mt-4 text-2xl font-bold text-white">
              Automated Swarm or Honeypot Session Blocked at Edge
            </h1>
            <p className="mt-2 text-sm leading-relaxed text-slate-300">
              Session <code className="font-mono text-rose-300">{decision.session_id}</code> scored{' '}
              <strong className="font-mono text-white">{decision.risk_score.toFixed(2)}</strong> (
              <code className="font-mono text-rose-300">{decision.classification}</code>). Legitimate
              AI agents and procurement crawlers can authenticate in microseconds using stateless
              RFC 9421 Ed25519 signatures.
            </p>
            <div className="mt-6 flex flex-wrap gap-3">
              <Link
                href="/docs#self-id"
                className="inline-flex items-center gap-2 rounded-xl border border-emerald-500/40 bg-emerald-500/20 px-4 py-2.5 text-xs font-semibold text-white hover:bg-emerald-500/30"
              >
                <span>View RFC 9421 Self-ID Spec</span>
                <ArrowRight className="h-3.5 w-3.5" />
              </Link>
              <Link
                href="/dashboard"
                className="inline-flex items-center gap-2 rounded-xl border border-white/15 bg-white/[0.04] px-4 py-2.5 text-xs font-semibold text-slate-200 hover:bg-white/[0.08]"
              >
                <span>Inspect Session in Control Plane</span>
              </Link>
            </div>
          </div>
        </main>
      ) : (
        <main className="mx-auto max-w-7xl space-y-12 px-4 py-10 sm:px-6 lg:px-8">
          {/* HERO BANNER */}
          <section className="rounded-2xl border border-white/[0.09] bg-gradient-to-br from-[#0F1A2E] via-[#0D1421] to-[#090F1A] p-6 sm:p-8">
            <div className="grid items-center gap-6 lg:grid-cols-12">
              <div className="lg:col-span-8">
                <div className="inline-flex items-center gap-2 rounded-full border border-sky-400/30 bg-sky-400/10 px-3 py-1 font-mono text-[11px] text-sky-300">
                  <Layers className="h-3.5 w-3.5" />
                  <span>DUAL-AUDIENCE ORIGIN • HUMANS (HTML) + VERIFIED AGENTS (SERVE_LITE MARKDOWN)</span>
                </div>
                <h1 className="mt-4 text-2xl font-bold tracking-tight text-white sm:text-4xl">
                  Turnkey H200 / Blackwell Clusters &amp; 800G Optical Fabrics
                </h1>
                <p className="mt-3 max-w-2xl text-sm leading-relaxed text-slate-300">
                  This live storefront is protected inline by AgenDetect. Every page view is scored in
                  microseconds, streams real-time events to the{' '}
                  <Link href="/dashboard" className="font-semibold text-emerald-300 underline">
                    Control Plane SSE Feed
                  </Link>
                  , and serves clean 2.2 KB Markdown when queried with{' '}
                  <code className="font-mono text-teal-300">Accept: text/markdown</code> or{' '}
                  <code className="font-mono text-teal-300">?format=lite</code>.
                </p>
              </div>

              <div className="rounded-xl border border-white/10 bg-[#070B12]/90 p-4 font-mono text-xs lg:col-span-4">
                <div className="flex items-center gap-1.5 text-[11px] font-semibold text-emerald-300">
                  <Terminal className="h-3.5 w-3.5" />
                  <span>TRY AGENT LITE NEGOTIATION</span>
                </div>
                <pre className="mt-2 overflow-x-auto rounded-lg border border-white/[0.06] bg-[#0D1421] p-2.5 text-[11px] text-slate-300">
{`curl -i -H "Accept: text/markdown" \\
  https://agendetect.com/demo-store`}
                </pre>
                <div className="mt-2.5 flex items-center justify-between text-[11px] text-slate-400">
                  <span>86% smaller payload</span>
                  <a
                    href="/demo-store?format=lite"
                    target="_blank"
                    rel="noreferrer"
                    className="text-teal-300 underline hover:text-teal-200"
                  >
                    Open raw Markdown →
                  </a>
                </div>
              </div>
            </div>
          </section>

          {/* HARDWARE CATALOG */}
          <section id="catalog" className="space-y-5">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h2 className="text-xl font-bold text-white">
                  Validated Cluster &amp; Fabric SKU Catalog
                </h2>
                <p className="text-xs text-slate-400">
                  Live allocation availability across North America &amp; European sovereign regions
                </p>
              </div>

              <div className="flex flex-wrap items-center gap-1.5">
                {CATEGORIES.map((cat) => {
                  const active = selectedCategory.toLowerCase() === cat.toLowerCase();
                  const href =
                    cat === 'All Systems'
                      ? '/demo-store'
                      : `/demo-store?category=${encodeURIComponent(cat)}`;
                  return (
                    <Link
                      key={cat}
                      href={href}
                      className={`rounded-lg border px-3 py-1.5 font-mono text-xs transition-colors ${
                        active
                          ? 'border-sky-400/50 bg-sky-400/15 font-semibold text-sky-200'
                          : 'border-white/10 bg-[#0D1421] text-slate-400 hover:border-white/20 hover:text-slate-200'
                      }`}
                    >
                      {cat}
                    </Link>
                  );
                })}
              </div>
            </div>

            <div className="grid gap-5 md:grid-cols-2">
              {filteredProducts.map((item) => (
                <div
                  key={item.sku}
                  className="flex flex-col justify-between rounded-2xl border border-white/[0.08] bg-[#0D1421] p-5 transition-colors hover:border-sky-400/30"
                >
                  <div>
                    <div className="flex items-center justify-between gap-2 font-mono text-xs">
                      <span className="rounded border border-sky-400/30 bg-sky-400/10 px-2 py-0.5 text-[11px] font-semibold text-sky-300">
                        {item.sku} • {item.category}
                      </span>
                      <span className="text-emerald-300">
                        {item.stock_units} in stock • {item.lead_time_days}d lead
                      </span>
                    </div>

                    <h3 className="mt-3 text-base font-bold text-white">{item.name}</h3>
                    <p className="mt-1 text-xs leading-relaxed text-slate-300">{item.tagline}</p>

                    <div className="mt-4 space-y-1.5 rounded-xl border border-white/[0.06] bg-[#070B12] p-3 font-mono text-[11px] text-slate-300">
                      <div>
                        <span className="text-slate-500">Compute:</span> {item.specs.accelerators}
                      </div>
                      <div>
                        <span className="text-slate-500">Bandwidth:</span>{' '}
                        {item.specs.memory_bandwidth}
                      </div>
                      <div>
                        <span className="text-slate-500">Fabric:</span> {item.specs.nvlink_fabric}
                      </div>
                      <div>
                        <span className="text-slate-500">Storage:</span> {item.specs.local_nvme}
                      </div>
                    </div>
                  </div>

                  <div className="mt-4 flex flex-wrap items-end justify-between gap-3 border-t border-white/[0.07] pt-3.5">
                    <div>
                      <div className="font-mono text-[10px] uppercase text-slate-400">
                        CapEx Purchase / Bare-Metal Spot
                      </div>
                      <div className="mt-0.5 flex items-baseline gap-2.5 font-mono">
                        <span className="text-lg font-bold text-white">
                          ${item.unit_price_usd.toLocaleString()}
                        </span>
                        <span className="text-xs text-teal-300">
                          ${item.hourly_spot_usd.toFixed(2)}/hr spot
                        </span>
                      </div>
                    </div>

                    <div className="flex flex-wrap gap-1">
                      {item.datacenter_regions.map((reg) => (
                        <span
                          key={reg}
                          className="rounded border border-white/10 bg-white/[0.03] px-1.5 py-0.5 font-mono text-[10px] text-slate-400"
                        >
                          {reg}
                        </span>
                      ))}
                    </div>
                  </div>
                </div>
              ))}
            </div>
          </section>

          {/* REAL-TIME PRICING MATRIX */}
          <section id="pricing-feed" className="rounded-2xl border border-white/[0.08] bg-[#0D1421] p-6">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-white/[0.08] pb-4">
              <div className="flex items-center gap-2.5">
                <Cpu className="h-5 w-5 text-teal-300" />
                <div>
                  <h2 className="text-base font-bold text-white">
                    Bare-Metal Spot &amp; Reserved Allocation Feed
                  </h2>
                  <p className="text-xs text-slate-400">
                    High-scrape-value pricing table monitored by AgenDetect Tier 1–3 telemetry
                  </p>
                </div>
              </div>
              <a
                href="/demo-store?format=lite"
                target="_blank"
                rel="noreferrer"
                className="font-mono text-xs text-teal-300 hover:underline"
              >
                Export Markdown Table (?format=lite) →
              </a>
            </div>

            <div className="mt-4 overflow-x-auto">
              <table className="w-full text-left font-mono text-xs">
                <thead className="border-b border-white/[0.08] text-[10px] uppercase text-slate-400">
                  <tr>
                    <th className="py-2.5 pr-4">SKU</th>
                    <th className="py-2.5 pr-4">System Configuration</th>
                    <th className="py-2.5 pr-4 text-right">Purchase USD</th>
                    <th className="py-2.5 pr-4 text-right">Spot / Hr</th>
                    <th className="py-2.5 pr-4 text-right">Reserved / Mo</th>
                    <th className="py-2.5 text-right">Units Ready</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-white/[0.05] text-slate-200">
                  {DEMO_CATALOG_PRODUCTS.map((p) => (
                    <tr key={p.sku} className="hover:bg-white/[0.02]">
                      <td className="py-2.5 pr-4 font-semibold text-sky-300">{p.sku}</td>
                      <td className="py-2.5 pr-4">{p.name}</td>
                      <td className="py-2.5 pr-4 text-right">${p.unit_price_usd.toLocaleString()}</td>
                      <td className="py-2.5 pr-4 text-right text-teal-300">
                        ${p.hourly_spot_usd.toFixed(2)}
                      </td>
                      <td className="py-2.5 pr-4 text-right">
                        ${p.monthly_reserved_usd.toLocaleString()}
                      </td>
                      <td className="py-2.5 text-right text-emerald-300">{p.stock_units}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>

          {/* RESEARCH PUBLICATIONS */}
          <section id="research" className="space-y-4">
            <div className="flex items-center gap-2.5">
              <BookOpen className="h-5 w-5 text-sky-400" />
              <div>
                <h2 className="text-xl font-bold text-white">
                  Meridian Systems Telemetry &amp; Protocol Research
                </h2>
                <p className="text-xs text-slate-400">
                  Technical monographs indexed by RFC-9421 verified RAG grounding agents
                </p>
              </div>
            </div>

            <div className="grid gap-4 md:grid-cols-2">
              {DEMO_RESEARCH_ARTICLES.map((art) => (
                <article
                  key={art.slug}
                  className="rounded-2xl border border-white/[0.08] bg-[#0D1421] p-5"
                >
                  <div className="flex items-center justify-between font-mono text-[11px] text-slate-400">
                    <span className="text-sky-300">{art.category}</span>
                    <span>
                      {art.published_at} • {art.read_minutes} min read
                    </span>
                  </div>
                  <h3 className="mt-2 text-base font-bold text-white">{art.title}</h3>
                  <p className="mt-2 text-xs leading-relaxed text-slate-300">{art.summary}</p>
                  <ul className="mt-3 space-y-1.5 border-t border-white/[0.06] pt-3 text-xs text-slate-400">
                    {art.key_findings.map((finding) => (
                      <li key={finding} className="flex items-start gap-2">
                        <span className="mt-1 h-1.5 w-1.5 shrink-0 rounded-full bg-teal-400" />
                        <span>{finding}</span>
                      </li>
                    ))}
                  </ul>
                </article>
              ))}
            </div>
          </section>
        </main>
      )}

      <footer className="mt-12 border-t border-white/[0.08] bg-[#070B12] py-8 font-mono text-xs text-slate-500">
        <div className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-4 px-4 sm:px-6 lg:px-8">
          <span>Meridian Compute &amp; Research • Protected Reference Storefront</span>
          <div className="flex items-center gap-4">
            <Link href="/" className="text-slate-400 hover:text-white">
              AgenDetect Home
            </Link>
            <Link href="/dashboard" className="text-emerald-400 hover:underline">
              Live Control Plane
            </Link>
            <Link href="/docs#self-id" className="text-sky-400 hover:underline">
              RFC 9421 Spec
            </Link>
          </div>
        </div>
      </footer>
    </div>
  );
}
