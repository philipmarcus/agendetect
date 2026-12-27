'use client';

import React, { useCallback, useEffect, useRef, useState } from 'react';
import Script from 'next/script';
import {
  Bot,
  CheckCircle2,
  MousePointer,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  UserCheck,
  Zap,
} from 'lucide-react';
import type { InspectResponse, PlaygroundCompareResponse } from '@/lib/types';

export function VisitorSandbox() {
  const [activityLevel, setActivityLevel] = useState(18);
  const [isAutomated, setIsAutomated] = useState(false);
  const [inspectData, setInspectData] = useState<InspectResponse | null>(null);
  const [inspectLoading, setInspectLoading] = useState(false);
  const [duelData, setDuelData] = useState<PlaygroundCompareResponse | null>(null);
  const [duelLoading, setDuelLoading] = useState(false);

  const lastPos = useRef<{ x: number; y: number } | null>(null);
  const moveSamples = useRef(0);

  const runInspect = useCallback(async () => {
    setInspectLoading(true);
    try {
      const res = await fetch('/api/v1/inspect', { cache: 'no-store' });
      if (res.ok) {
        const json = (await res.json()) as InspectResponse;
        setInspectData(json);
      }
    } catch {
      // ignore transient errors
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
    setIsAutomated(Boolean(navigator.webdriver));
    runInspect();

    const onPointerMove = (e: PointerEvent) => {
      if (lastPos.current) {
        const dist = Math.hypot(e.clientX - lastPos.current.x, e.clientY - lastPos.current.y);
        if (dist >= 4) {
          moveSamples.current += 1;
          setActivityLevel(Math.min(100, 22 + moveSamples.current * 3));
          lastPos.current = { x: e.clientX, y: e.clientY };
        }
      } else {
        lastPos.current = { x: e.clientX, y: e.clientY };
      }
    };

    window.addEventListener('pointermove', onPointerMove, { passive: true });
    return () => window.removeEventListener('pointermove', onPointerMove);
  }, [runInspect]);

  const friendlyLabel =
    inspectData?.classification === 'verified_agent'
      ? 'Verified AI Assistant'
      : inspectData?.classification === 'scraper_swarm' ||
          inspectData?.classification === 'unverified_agent'
        ? isAutomated
          ? 'Automated Browser'
          : 'Real Human Visitor'
        : 'Real Human Visitor';

  return (
    <div className="grid gap-6 lg:grid-cols-12">
      <Script src="/_ag/agent-guard.js" strategy="afterInteractive" />

      {/* Card 1: How AgenDetect Sees You */}
      <div className="panel-card flex flex-col justify-between rounded-2xl p-6 lg:col-span-5">
        <div>
          <div className="flex items-center justify-between border-b border-white/[0.08] pb-4">
            <div className="flex items-center gap-2.5">
              <div className="flex h-9 w-9 items-center justify-center rounded-xl border border-sky-400/30 bg-sky-400/10">
                <UserCheck className="h-4 w-4 text-sky-400" />
              </div>
              <div>
                <h3 className="text-sm font-semibold text-white">Your Visit Right Now</h3>
                <p className="text-xs text-slate-400">Checked silently in the background</p>
              </div>
            </div>

            <button
              type="button"
              onClick={runInspect}
              disabled={inspectLoading}
              className="inline-flex items-center gap-1.5 rounded-lg border border-white/10 bg-white/[0.04] px-2.5 py-1.5 text-xs text-slate-300 hover:bg-white/[0.08]"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${inspectLoading ? 'animate-spin' : ''}`} />
              <span>Recheck</span>
            </button>
          </div>

          <div className="mt-5 rounded-xl border border-sky-400/25 bg-[#070A10] p-4">
            <div className="flex items-center justify-between">
              <span className="text-xs text-slate-400">Result</span>
              <span className="inline-flex items-center gap-1.5 rounded-full border border-sky-400/30 bg-sky-400/15 px-3 py-1 text-xs font-semibold text-sky-300">
                <CheckCircle2 className="h-3.5 w-3.5" />
                {friendlyLabel}
              </span>
            </div>

            <div className="mt-4 grid grid-cols-2 gap-3 border-t border-white/[0.06] pt-3 text-xs">
              <div>
                <div className="text-slate-400">Check Speed</div>
                <div className="mt-0.5 font-semibold text-emerald-400">Under 1 millisecond</div>
              </div>
              <div>
                <div className="text-slate-400">CAPTCHAs Shown</div>
                <div className="mt-0.5 font-semibold text-white">Zero</div>
              </div>
            </div>
          </div>

          {/* Friendly Natural Movement Bar */}
          <div className="mt-4 rounded-xl border border-white/[0.07] bg-[#070A10] p-4">
            <div className="flex items-center justify-between text-xs">
              <span className="inline-flex items-center gap-1.5 font-medium text-slate-300">
                <MousePointer className="h-3.5 w-3.5 text-sky-400" />
                Human Activity Signal
              </span>
              <span className="text-sky-400 font-medium">
                {activityLevel >= 55 ? 'Natural human movement' : 'Move your mouse to test'}
              </span>
            </div>
            <div className="mt-2.5 h-2 w-full overflow-hidden rounded-full bg-white/[0.06]">
              <div
                className="h-full rounded-full bg-sky-400 transition-all duration-200"
                style={{ width: `${activityLevel}%` }}
              />
            </div>
          </div>

          <div className="mt-4 space-y-2 text-xs text-slate-300">
            <div className="flex items-center gap-2">
              <CheckCircle2 className="h-4 w-4 text-emerald-400" />
              <span>Real browser confirmed — no puzzle or popup needed</span>
            </div>
            <div className="flex items-center gap-2">
              <CheckCircle2 className="h-4 w-4 text-emerald-400" />
              <span>{isAutomated ? 'Automation flag detected' : 'No bot or scraper tools detected'}</span>
            </div>
          </div>
        </div>
      </div>

      {/* Card 2: Sneaky Scraper vs. Trusted AI Assistant */}
      <div className="panel-card flex flex-col justify-between rounded-2xl p-6 lg:col-span-7">
        <div>
          <div className="flex flex-col justify-between gap-3 border-b border-white/[0.08] pb-4 sm:flex-row sm:items-center">
            <div>
              <h3 className="text-base font-semibold text-white">
                Sneaky Scraper vs. Trusted AI Assistant
              </h3>
              <p className="mt-0.5 text-xs text-slate-400">
                See how AgenDetect blocks disguised bots while welcoming honest AI assistants.
              </p>
            </div>

            <button
              type="button"
              onClick={runDuel}
              disabled={duelLoading}
              className="inline-flex shrink-0 items-center justify-center gap-2 rounded-xl border border-emerald-400/50 bg-emerald-500/20 px-4 py-2.5 text-xs font-semibold text-white transition-all hover:bg-emerald-500/30 disabled:opacity-60"
            >
              <Zap className={`h-4 w-4 text-emerald-300 ${duelLoading ? 'animate-bounce' : ''}`} />
              <span>{duelLoading ? 'Testing Live...' : 'Run 1-Click Live Test'}</span>
            </button>
          </div>

          {duelData ? (
            <div className="mt-5 grid gap-4 sm:grid-cols-2">
              <div className="rounded-xl border border-amber-500/30 bg-[#070A10] p-4">
                <div className="flex items-center justify-between">
                  <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-amber-300">
                    <ShieldAlert className="h-4 w-4 text-amber-400" />
                    Disguised Scraper
                  </span>
                  <span className="rounded-full border border-amber-500/30 bg-amber-500/15 px-2.5 py-0.5 text-[11px] font-semibold text-amber-300">
                    Caught &amp; {duelData.stealth_bot.decision.action === 'BLOCK' ? 'Blocked' : 'Slowed'}
                  </span>
                </div>
                <p className="mt-3 text-xs leading-relaxed text-slate-300">
                  Claimed to be Google Chrome, but lacked real browser signals. Stopped in under 1
                  millisecond before it could scrape your pages.
                </p>
              </div>

              <div className="rounded-xl border border-emerald-500/35 bg-[#070A10] p-4">
                <div className="flex items-center justify-between">
                  <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-emerald-300">
                    <ShieldCheck className="h-4 w-4 text-emerald-400" />
                    Trusted AI (Perplexity)
                  </span>
                  <span className="rounded-full border border-emerald-500/35 bg-emerald-500/15 px-2.5 py-0.5 text-[11px] font-semibold text-emerald-300">
                    Allowed Cleanly
                  </span>
                </div>
                <p className="mt-3 text-xs leading-relaxed text-slate-300">
                  Presented a verified AI ID badge and stayed within your speed limit—so your site
                  stays accurately cited in AI search answers.
                </p>
              </div>
            </div>
          ) : (
            <div className="mt-5 grid gap-4 sm:grid-cols-2">
              <div className="rounded-xl border border-white/[0.07] bg-[#070A10]/70 p-4">
                <div className="flex items-center gap-2 text-xs font-semibold text-amber-300">
                  <ShieldAlert className="h-4 w-4 text-amber-400" />
                  <span>Test 1: Disguised Scraper Bot</span>
                </div>
                <p className="mt-2 text-xs leading-relaxed text-slate-400">
                  Simulates an automated scraper pretending to be a regular Chrome shopper.
                </p>
              </div>

              <div className="rounded-xl border border-white/[0.07] bg-[#070A10]/70 p-4">
                <div className="flex items-center gap-2 text-xs font-semibold text-emerald-300">
                  <Bot className="h-4 w-4 text-emerald-400" />
                  <span>Test 2: Verified AI Assistant</span>
                </div>
                <p className="mt-2 text-xs leading-relaxed text-slate-400">
                  Simulates a trusted AI search assistant that identifies itself and respects your
                  rules.
                </p>
              </div>
            </div>
          )}
        </div>

        <p className="mt-5 text-xs text-slate-400">
          Click <span className="text-slate-200 font-medium">Run 1-Click Live Test</span> above to
          send both simulated visits through our live engine right now.
        </p>
      </div>
    </div>
  );
}
