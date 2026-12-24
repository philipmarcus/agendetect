'use client';

import React, { useCallback, useEffect, useRef, useState } from 'react';
import Script from 'next/script';
import {
  Activity,
  Bot,
  CheckCircle2,
  Cpu,
  Fingerprint,
  KeyRound,
  MousePointer,
  RefreshCw,
  ShieldAlert,
  Swords,
  Zap,
} from 'lucide-react';
import type { InspectResponse, PlaygroundCompareResponse } from '@/lib/types';

declare global {
  interface Window {
    __agentGuard?: {
      getSignals?: () => {
        pointer_entropy?: number;
        pointer_events?: number;
        scroll_entropy?: number;
        scroll_events?: number;
        webdriver?: boolean;
        cdp_artifacts?: boolean;
        webgl_renderer?: string;
        software_gl?: boolean;
        hw_concurrency?: number;
      };
      identify?: (opts: { token: string }) => void;
    };
  }
}

interface LocalSignals {
  pointerEntropy: number;
  pointerEvents: number;
  scrollEvents: number;
  webdriver: boolean;
  cdpArtifacts: boolean;
  webglRenderer: string;
  softwareGl: boolean;
  hwConcurrency: number;
  languagesCount: number;
  sdkLoaded: boolean;
}

export function VisitorSandbox() {
  const [signals, setSignals] = useState<LocalSignals>({
    pointerEntropy: 0,
    pointerEvents: 0,
    scrollEvents: 0,
    webdriver: false,
    cdpArtifacts: false,
    webglRenderer: 'Detecting GPU...',
    softwareGl: false,
    hwConcurrency: 8,
    languagesCount: 1,
    sdkLoaded: false,
  });

  const [inspectData, setInspectData] = useState<InspectResponse | null>(null);
  const [inspectLoading, setInspectLoading] = useState(false);

  const [duelData, setDuelData] = useState<PlaygroundCompareResponse | null>(null);
  const [duelLoading, setDuelLoading] = useState(false);
  const [showSignedPayload, setShowSignedPayload] = useState(false);

  const lastPos = useRef<{ x: number; y: number; t: number } | null>(null);
  const angleBins = useRef<number[]>(new Array(16).fill(0));
  const totalSamples = useRef(0);
  const scrollCount = useRef(0);

  const runInspect = useCallback(async () => {
    setInspectLoading(true);
    try {
      const res = await fetch('/api/v1/inspect', { cache: 'no-store' });
      if (res.ok) {
        const json = (await res.json()) as InspectResponse;
        setInspectData(json);
      }
    } catch {
      // ignore transient network errors
    } finally {
      setInspectLoading(false);
    }
  }, []);

  const runDuel = async () => {
    setDuelLoading(true);
    try {
      const res = await fetch('/api/playground/compare', {
        method: 'POST',
        cache: 'no-store',
      });
      if (res.ok) {
        const json = (await res.json()) as PlaygroundCompareResponse;
        setDuelData(json);
      }
    } catch {
      // ignore
    } finally {
      setDuelLoading(false);
    }
  };

  useEffect(() => {
    // Hardware & WebGL audit on mount
    let renderer = 'Standard Browser WebGL';
    let softwareGl = false;
    try {
      const canvas = document.createElement('canvas');
      const gl =
        canvas.getContext('webgl') ||
        (canvas.getContext('experimental-webgl') as WebGLRenderingContext | null);
      if (gl) {
        const dbg = gl.getExtension('WEBGL_debug_renderer_info');
        if (dbg) {
          renderer = String(gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) || renderer);
        }
      }
      softwareGl = /swiftshader|llvmpipe|software/i.test(renderer);
    } catch {
      // ignore
    }

    const webdriver = Boolean(navigator.webdriver);
    const cdp = Boolean(
      (window as unknown as Record<string, unknown>).cdc_adoQpoasnfa76pfcZLmcfl_Array ||
        (document as unknown as Record<string, unknown>).$cdc_asdjflasutopfhvcZLmcfl_
    );

    setSignals((prev) => ({
      ...prev,
      webdriver,
      cdpArtifacts: cdp,
      webglRenderer: renderer,
      softwareGl,
      hwConcurrency: navigator.hardwareConcurrency || 8,
      languagesCount: navigator.languages?.length || 1,
    }));

    runInspect();

    const onPointerMove = (e: PointerEvent) => {
      const now = performance.now();
      if (lastPos.current) {
        const dx = e.clientX - lastPos.current.x;
        const dy = e.clientY - lastPos.current.y;
        const dist = Math.hypot(dx, dy);
        if (dist >= 3) {
          const angle = Math.atan2(dy, dx); // -PI..PI
          const speedBand = dist > 28 ? 1 : 0;
          const dirBin = Math.min(7, Math.max(0, Math.floor(((angle + Math.PI) / (2 * Math.PI)) * 8)));
          const bin = dirBin * 2 + speedBand;
          angleBins.current[bin] += 1;
          totalSamples.current += 1;

          let entropy = 0;
          const n = totalSamples.current;
          for (const count of angleBins.current) {
            if (count > 0) {
              const p = count / n;
              entropy -= p * Math.log2(p);
            }
          }

          setSignals((prev) => ({
            ...prev,
            pointerEntropy: Math.max(prev.pointerEntropy * 0.25, Number(entropy.toFixed(2))),
            pointerEvents: n,
          }));
          lastPos.current = { x: e.clientX, y: e.clientY, t: now };
        }
      } else {
        lastPos.current = { x: e.clientX, y: e.clientY, t: now };
      }
    };

    const onScroll = () => {
      scrollCount.current += 1;
      setSignals((prev) => ({
        ...prev,
        scrollEvents: scrollCount.current,
      }));
    };

    window.addEventListener('pointermove', onPointerMove, { passive: true });
    window.addEventListener('scroll', onScroll, { passive: true });

    // Poll window.__agentGuard?.getSignals() if /_ag/agent-guard.js is active
    const pollSdk = setInterval(() => {
      const sdkSignals = window.__agentGuard?.getSignals?.();
      if (sdkSignals) {
        setSignals((prev) => ({
          ...prev,
          sdkLoaded: true,
          pointerEntropy:
            typeof sdkSignals.pointer_entropy === 'number' && sdkSignals.pointer_entropy > 0
              ? Number(sdkSignals.pointer_entropy.toFixed(2))
              : prev.pointerEntropy,
          pointerEvents:
            typeof sdkSignals.pointer_events === 'number' &&
            sdkSignals.pointer_events > prev.pointerEvents
              ? sdkSignals.pointer_events
              : prev.pointerEvents,
          webdriver: sdkSignals.webdriver ?? prev.webdriver,
          cdpArtifacts: sdkSignals.cdp_artifacts ?? prev.cdpArtifacts,
          webglRenderer: sdkSignals.webgl_renderer || prev.webglRenderer,
          softwareGl: sdkSignals.software_gl ?? prev.softwareGl,
        }));
      }
    }, 500);

    return () => {
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('scroll', onScroll);
      clearInterval(pollSdk);
    };
  }, [runInspect]);

  const entropyPct = Math.min(100, Math.round((signals.pointerEntropy / 4.0) * 100));
  const classColor =
    inspectData?.classification === 'human'
      ? 'text-[#38BDF8] border-[#38BDF8]/30 bg-[#38BDF8]/10'
      : inspectData?.classification === 'verified_agent'
        ? 'text-[#10B981] border-[#10B981]/30 bg-[#10B981]/10'
        : inspectData?.classification === 'scraper_swarm'
          ? 'text-[#F43F5E] border-[#F43F5E]/30 bg-[#F43F5E]/10'
          : 'text-[#F59E0B] border-[#F59E0B]/30 bg-[#F59E0B]/10';

  return (
    <div className="space-y-6">
      <Script src="/_ag/agent-guard.js" strategy="afterInteractive" />

      {/* Top Row: Live Visitor Telemetry & Edge Inspection */}
      <div className="grid gap-6 lg:grid-cols-12">
        {/* Left: Live Browser Beacon & Pointer Entropy */}
        <div className="panel-card rounded-2xl p-6 lg:col-span-7">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-white/[0.08] pb-4">
            <div className="flex items-center gap-2.5">
              <div className="flex h-8 w-8 items-center justify-center rounded-lg border border-sky-400/30 bg-sky-400/10">
                <MousePointer className="h-4 w-4 text-sky-400" />
              </div>
              <div>
                <h3 className="text-sm font-semibold text-white">
                  Live Browser Telemetry Beacon (<code className="font-mono text-xs text-sky-400">agent-guard.js</code>)
                </h3>
                <p className="text-xs text-slate-400">
                  Move your cursor anywhere on screen to watch real-time Shannon kinematic entropy
                </p>
              </div>
            </div>
            <span className="inline-flex items-center gap-1.5 rounded-full border border-emerald-500/30 bg-emerald-500/10 px-2.5 py-1 font-mono text-[11px] text-emerald-300">
              <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-emerald-400" />
              {signals.sdkLoaded ? 'Edge SDK Active' : 'Beacon Sensor Live'}
            </span>
          </div>

          {/* Shannon Entropy Meter */}
          <div className="mt-5 rounded-xl border border-white/[0.08] bg-[#070A10] p-4">
            <div className="flex items-baseline justify-between">
              <span className="text-xs font-medium uppercase tracking-wider text-slate-400">
                Pointer Trajectory Shannon Entropy
              </span>
              <div className="flex items-baseline gap-2 font-mono">
                <span className="text-xl font-bold text-sky-400">
                  {signals.pointerEntropy.toFixed(2)}
                </span>
                <span className="text-xs text-slate-400">bits / 4.00 max</span>
              </div>
            </div>

            <div className="mt-3 h-2.5 w-full overflow-hidden rounded-full bg-white/[0.06]">
              <div
                className="h-full rounded-full bg-sky-400 transition-all duration-200"
                style={{ width: `${Math.max(4, entropyPct)}%` }}
              />
            </div>

            <div className="mt-2.5 flex items-center justify-between font-mono text-[11px] text-slate-400">
              <span>0.00 bits (Headless / Synthetic Linear Bot)</span>
              <span>
                {signals.pointerEvents} samples • {signals.scrollEvents} scrolls
              </span>
              <span className="text-sky-400">&gt;2.40 bits (Organic Human)</span>
            </div>
          </div>

          {/* Environment Audit Badges */}
          <div className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-4">
            <div className="rounded-xl border border-white/[0.08] bg-[#070A10] p-3">
              <div className="text-[11px] text-slate-400">navigator.webdriver</div>
              <div className="mt-1 flex items-center gap-1.5 font-mono text-xs font-semibold">
                {signals.webdriver ? (
                  <span className="text-rose-400">TRUE (Automation)</span>
                ) : (
                  <>
                    <CheckCircle2 className="h-3.5 w-3.5 text-emerald-400" />
                    <span className="text-emerald-300">false (Clean)</span>
                  </>
                )}
              </div>
            </div>

            <div className="rounded-xl border border-white/[0.08] bg-[#070A10] p-3">
              <div className="text-[11px] text-slate-400">CDP / Stealth Hooks</div>
              <div className="mt-1 flex items-center gap-1.5 font-mono text-xs font-semibold">
                {signals.cdpArtifacts ? (
                  <span className="text-rose-400">Detected</span>
                ) : (
                  <>
                    <CheckCircle2 className="h-3.5 w-3.5 text-emerald-400" />
                    <span className="text-emerald-300">0 artifacts</span>
                  </>
                )}
              </div>
            </div>

            <div className="rounded-xl border border-white/[0.08] bg-[#070A10] p-3">
              <div className="text-[11px] text-slate-400">WebGL Hardware</div>
              <div className="mt-1 truncate font-mono text-xs font-semibold text-slate-200" title={signals.webglRenderer}>
                {signals.softwareGl ? (
                  <span className="text-amber-400">SwiftShader (SW)</span>
                ) : (
                  <span className="text-sky-300">HW Accelerated</span>
                )}
              </div>
            </div>

            <div className="rounded-xl border border-white/[0.08] bg-[#070A10] p-3">
              <div className="text-[11px] text-slate-400">CPU / Locales</div>
              <div className="mt-1 font-mono text-xs font-semibold text-slate-200">
                {signals.hwConcurrency} cores • {signals.languagesCount} lang
              </div>
            </div>
          </div>

          <div className="mt-3 truncate rounded-lg border border-white/[0.06] bg-white/[0.02] px-3 py-2 font-mono text-[11px] text-slate-400">
            GPU Renderer: <span className="text-slate-200">{signals.webglRenderer}</span>
          </div>
        </div>

        {/* Right: Your Live Tier-1 Fast Edge Verdict */}
        <div className="panel-card flex flex-col justify-between rounded-2xl p-6 lg:col-span-5">
          <div>
            <div className="flex items-center justify-between border-b border-white/[0.08] pb-4">
              <div className="flex items-center gap-2.5">
                <div className="flex h-8 w-8 items-center justify-center rounded-lg border border-emerald-500/30 bg-emerald-500/10">
                  <Fingerprint className="h-4 w-4 text-emerald-400" />
                </div>
                <div>
                  <h3 className="text-sm font-semibold text-white">Your Live Edge Inspection</h3>
                  <p className="font-mono text-[11px] text-slate-400">GET /api/v1/inspect</p>
                </div>
              </div>
              <button
                type="button"
                onClick={runInspect}
                disabled={inspectLoading}
                className="inline-flex items-center gap-1.5 rounded-lg border border-white/10 bg-white/[0.04] px-2.5 py-1.5 text-xs font-medium text-slate-200 transition-colors hover:border-white/20 hover:bg-white/[0.08]"
              >
                <RefreshCw className={`h-3.5 w-3.5 ${inspectLoading ? 'animate-spin' : ''}`} />
                <span>Re-Inspect</span>
              </button>
            </div>

            {inspectData ? (
              <div className="mt-5 space-y-3">
                <div className="flex items-center justify-between">
                  <span className="text-xs text-slate-400">Classification</span>
                  <span
                    className={`rounded-md border px-2.5 py-0.5 font-mono text-xs font-semibold uppercase ${classColor}`}
                  >
                    {inspectData.classification}
                  </span>
                </div>

                <div className="flex items-center justify-between">
                  <span className="text-xs text-slate-400">Risk Score &amp; Action</span>
                  <div className="flex items-center gap-2 font-mono text-xs">
                    <span className="text-white font-semibold">
                      {inspectData.risk_score.toFixed(2)}
                    </span>
                    <span className="rounded bg-emerald-500/15 px-2 py-0.5 text-emerald-300 border border-emerald-500/30">
                      {inspectData.action}
                    </span>
                  </div>
                </div>

                <div className="flex items-center justify-between">
                  <span className="text-xs text-slate-400">Edge Decision Latency</span>
                  <span className="font-mono text-xs font-semibold text-emerald-400">
                    {inspectData.latency_us} µs ({(inspectData.latency_us / 1000).toFixed(2)} ms)
                  </span>
                </div>

                <div className="flex items-center justify-between">
                  <span className="text-xs text-slate-400">TLS / JA4 Signature</span>
                  <span className="font-mono text-[11px] text-slate-200">
                    {inspectData.ja4}
                  </span>
                </div>

                <div className="flex items-center justify-between">
                  <span className="text-xs text-slate-400">Session ID</span>
                  <span className="font-mono text-[11px] text-slate-300">
                    {inspectData.session_id}
                  </span>
                </div>

                <div className="pt-2">
                  <div className="text-[11px] uppercase tracking-wider text-slate-500">
                    Decision Signals
                  </div>
                  <div className="mt-1.5 flex flex-wrap gap-1.5">
                    {(inspectData.reasons || []).map((r) => (
                      <span
                        key={r}
                        className="rounded border border-white/[0.08] bg-[#070A10] px-2 py-0.5 font-mono text-[11px] text-slate-300"
                      >
                        {r}
                      </span>
                    ))}
                  </div>
                </div>
              </div>
            ) : (
              <div className="mt-8 flex items-center justify-center py-8 font-mono text-xs text-slate-400">
                Inspecting visitor session at Tier 1 Edge...
              </div>
            )}
          </div>

          <div className="mt-5 rounded-xl border border-sky-400/20 bg-sky-400/[0.05] px-3.5 py-2.5 text-xs text-slate-300">
            Zero CAPTCHAs served. Human sessions pass cleanly in{' '}
            <span className="font-mono font-semibold text-sky-300">&lt;1ms</span> using passive TLS
            + header coherence + async kinematic beacons.
          </div>
        </div>
      </div>

      {/* Live Stealth Bot vs Signed RFC-9421 Agent Duel */}
      <div className="panel-card rounded-2xl p-6">
        <div className="flex flex-col justify-between gap-4 border-b border-white/[0.08] pb-5 md:flex-row md:items-center">
          <div>
            <div className="inline-flex items-center gap-2 rounded-full border border-amber-500/30 bg-amber-500/10 px-2.5 py-0.5 font-mono text-[11px] font-medium text-amber-300">
              <Swords className="h-3.5 w-3.5" />
              <span>LIVE SERVER-TO-EDGE CRYPTOGRAPHIC DUEL</span>
            </div>
            <h3 className="mt-2 text-lg font-semibold text-white">
              Stealth Spoofed Crawler vs. RFC-9421 Ed25519 Verified AI Agent
            </h3>
            <p className="mt-0.5 text-xs text-slate-400">
              Fires two real HTTP probes against <code className="font-mono text-slate-300">/edge</code>:
              a spoofed Chrome/126 scraper omitting <code className="font-mono text-slate-300">Sec-Fetch-*</code>{' '}
              vs. an Ed25519-signed <code className="font-mono text-emerald-400">ag_perplexity_verified</code> request.
            </p>
          </div>

          <button
            type="button"
            onClick={runDuel}
            disabled={duelLoading}
            className="inline-flex shrink-0 items-center justify-center gap-2 rounded-xl border border-emerald-500/50 bg-emerald-500/20 px-5 py-3 text-sm font-semibold text-white shadow-[0_0_25px_rgba(16,185,129,0.18)] transition-all hover:border-emerald-400 hover:bg-emerald-500/30 disabled:opacity-60"
          >
            <Zap className={`h-4 w-4 text-emerald-300 ${duelLoading ? 'animate-bounce' : ''}`} />
            <span>
              {duelLoading
                ? 'Firing Live Edge Requests...'
                : 'Run Live Stealth Bot vs Signed RFC-9421 Agent Duel'}
            </span>
          </button>
        </div>

        {duelData ? (
          <div className="mt-6 space-y-4">
            <div className="grid gap-5 lg:grid-cols-2">
              {/* Request A: Stealth Scraper */}
              <div className="rounded-xl border border-amber-500/30 bg-[#070A10] p-5">
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-2">
                    <ShieldAlert className="h-4 w-4 text-amber-400" />
                    <span className="font-mono text-xs font-semibold uppercase tracking-wider text-amber-300">
                      Request A • Spoofed Chrome UA
                    </span>
                  </div>
                  <span className="rounded border border-amber-500/30 bg-amber-500/10 px-2 py-0.5 font-mono text-xs font-semibold text-amber-300">
                    {duelData.stealth_bot.decision.action}
                  </span>
                </div>

                <div className="mt-4 grid grid-cols-3 gap-3 rounded-lg border border-white/[0.07] bg-[#0D121C] p-3 font-mono">
                  <div>
                    <div className="text-[10px] uppercase text-slate-400">Class</div>
                    <div className="mt-0.5 text-xs font-semibold text-amber-400">
                      {duelData.stealth_bot.decision.classification}
                    </div>
                  </div>
                  <div>
                    <div className="text-[10px] uppercase text-slate-400">Risk Score</div>
                    <div className="mt-0.5 text-xs font-semibold text-rose-400">
                      {duelData.stealth_bot.decision.risk_score.toFixed(2)}
                    </div>
                  </div>
                  <div>
                    <div className="text-[10px] uppercase text-slate-400">Edge Latency</div>
                    <div className="mt-0.5 text-xs font-semibold text-slate-200">
                      {duelData.stealth_bot.edge_latency_us} µs
                    </div>
                  </div>
                </div>

                <div className="mt-3">
                  <div className="text-[11px] font-medium text-slate-400">
                    Edge Response Headers
                  </div>
                  <pre className="mt-1.5 overflow-x-auto rounded-lg border border-white/[0.06] bg-[#0D121C] p-3 font-mono text-[11px] text-slate-300">
                    {Object.entries(duelData.stealth_bot.headers)
                      .map(([k, v]) => `${k}: ${v}`)
                      .join('\n') ||
                      `x-agendetect-class: ${duelData.stealth_bot.decision.classification}\nx-agendetect-score: ${duelData.stealth_bot.decision.risk_score}\nx-agendetect-action: ${duelData.stealth_bot.decision.action}`}
                  </pre>
                </div>

                <div className="mt-3 flex flex-wrap gap-1.5">
                  {duelData.stealth_bot.decision.reasons.map((r) => (
                    <span
                      key={r}
                      className="rounded border border-amber-500/20 bg-amber-500/10 px-2 py-0.5 font-mono text-[10px] text-amber-200"
                    >
                      {r}
                    </span>
                  ))}
                </div>
              </div>

              {/* Request B: Ed25519 Verified Agent */}
              <div className="rounded-xl border border-emerald-500/35 bg-[#070A10] p-5">
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-2">
                    <KeyRound className="h-4 w-4 text-emerald-400" />
                    <span className="font-mono text-xs font-semibold uppercase tracking-wider text-emerald-300">
                      Request B • Ed25519 Signed Agent
                    </span>
                  </div>
                  <span className="rounded border border-emerald-500/40 bg-emerald-500/15 px-2 py-0.5 font-mono text-xs font-semibold text-emerald-300">
                    {duelData.verified_agent.decision.action}
                  </span>
                </div>

                <div className="mt-4 grid grid-cols-3 gap-3 rounded-lg border border-white/[0.07] bg-[#0D121C] p-3 font-mono">
                  <div>
                    <div className="text-[10px] uppercase text-slate-400">Class</div>
                    <div className="mt-0.5 text-xs font-semibold text-emerald-400">
                      {duelData.verified_agent.decision.classification}
                    </div>
                  </div>
                  <div>
                    <div className="text-[10px] uppercase text-slate-400">Risk Score</div>
                    <div className="mt-0.5 text-xs font-semibold text-emerald-300">
                      {duelData.verified_agent.decision.risk_score.toFixed(2)}
                    </div>
                  </div>
                  <div>
                    <div className="text-[10px] uppercase text-slate-400">Edge Latency</div>
                    <div className="mt-0.5 text-xs font-semibold text-emerald-300">
                      {duelData.verified_agent.edge_latency_us} µs
                    </div>
                  </div>
                </div>

                <div className="mt-3">
                  <div className="flex items-center justify-between text-[11px] font-medium text-slate-400">
                    <span>Edge Response Headers</span>
                    <button
                      type="button"
                      onClick={() => setShowSignedPayload((v) => !v)}
                      className="font-mono text-[11px] text-emerald-400 underline hover:text-emerald-300"
                    >
                      {showSignedPayload ? 'Hide RFC-9421 Signature' : 'Inspect Ed25519 Signature'}
                    </button>
                  </div>
                  <pre className="mt-1.5 overflow-x-auto rounded-lg border border-white/[0.06] bg-[#0D121C] p-3 font-mono text-[11px] text-slate-300">
                    {Object.entries(duelData.verified_agent.headers)
                      .map(([k, v]) => `${k}: ${v}`)
                      .join('\n') ||
                      `x-agendetect-class: ${duelData.verified_agent.decision.classification}\nx-agendetect-score: ${duelData.verified_agent.decision.risk_score}\nx-agendetect-action: ${duelData.verified_agent.decision.action}`}
                  </pre>
                </div>

                <div className="mt-3 flex flex-wrap gap-1.5">
                  {duelData.verified_agent.decision.reasons.map((r) => (
                    <span
                      key={r}
                      className="rounded border border-emerald-500/25 bg-emerald-500/10 px-2 py-0.5 font-mono text-[10px] text-emerald-200"
                    >
                      {r}
                    </span>
                  ))}
                </div>
              </div>
            </div>

            {showSignedPayload && (
              <div className="rounded-xl border border-emerald-500/25 bg-[#070A10] p-4 font-mono text-xs">
                <div className="text-[11px] font-semibold uppercase tracking-wider text-emerald-400">
                  Cryptographic Signing Payload (Ed25519 • ag_perplexity_verified)
                </div>
                <div className="mt-2 grid gap-3 lg:grid-cols-2">
                  <div>
                    <div className="text-[11px] text-slate-400">Decoded Agent-Identity JSON:</div>
                    <pre className="mt-1 overflow-x-auto rounded border border-white/[0.06] bg-[#0D121C] p-2.5 text-[11px] text-slate-200">
                      {JSON.stringify(duelData.verified_agent.decoded_identity, null, 2)}
                    </pre>
                  </div>
                  <div>
                    <div className="text-[11px] text-slate-400">Wire Headers Sent:</div>
                    <pre className="mt-1 overflow-x-auto rounded border border-white/[0.06] bg-[#0D121C] p-2.5 text-[11px] text-emerald-300">
                      {`Agent-Identity: ${duelData.verified_agent.sent_headers['Agent-Identity']}\nAgent-Signature: ${duelData.verified_agent.sent_headers['Agent-Signature']}\nSignature-Input: ${duelData.verified_agent.sent_headers['Signature-Input']}`}
                    </pre>
                  </div>
                </div>
              </div>
            )}
          </div>
        ) : (
          <div className="mt-5 flex flex-col items-center justify-between gap-4 rounded-xl border border-dashed border-white/10 bg-[#070A10]/70 px-6 py-6 sm:flex-row">
            <div className="flex items-center gap-3.5">
              <div className="flex h-10 w-10 items-center justify-center rounded-xl border border-white/10 bg-[#0D121C]">
                <Bot className="h-5 w-5 text-emerald-400" />
              </div>
              <div>
                <div className="text-sm font-medium text-slate-200">
                  Ready to execute live cryptographic verification against <code className="font-mono text-xs text-emerald-400">/edge</code>
                </div>
                <div className="text-xs text-slate-400">
                  Click the button above to compare microsecond risk scoring &amp; header decisions side-by-side.
                </div>
              </div>
            </div>
            <div className="flex items-center gap-4 font-mono text-xs text-slate-400">
              <span className="inline-flex items-center gap-1.5">
                <Cpu className="h-3.5 w-3.5 text-sky-400" /> Ed25519
              </span>
              <span className="inline-flex items-center gap-1.5">
                <Activity className="h-3.5 w-3.5 text-emerald-400" /> &lt;1ms Verify
              </span>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
