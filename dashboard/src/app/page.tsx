'use client';

import React, { useEffect, useState } from 'react';
import Link from 'next/link';
import {
  ArrowRight,
  Bot,
  Check,
  CheckCircle2,
  Eye,
  ShieldAlert,
  ShieldCheck,
  Sliders,
  Sparkles,
  Users,
  Zap,
} from 'lucide-react';
import { Navbar, BrandMark } from '@/components/Navbar';
import { VisitorSandbox } from '@/components/VisitorSandbox';
import { CodeBlock } from '@/components/CodeBlock';
import type { OverviewResponse } from '@/lib/types';

const TRAFFIC_CARDS = [
  {
    title: 'Real Customers',
    tag: 'Let right in',
    color: 'text-sky-300 border-sky-400/25 bg-sky-400/10',
    icon: Users,
    iconColor: 'text-sky-400',
    description:
      'Real shoppers and readers get instant access with zero CAPTCHAs, puzzles, or annoying popups.',
  },
  {
    title: 'Trusted AI Assistants',
    tag: 'Welcome on your terms',
    color: 'text-emerald-300 border-emerald-400/25 bg-emerald-400/10',
    icon: Bot,
    iconColor: 'text-emerald-400',
    description:
      'Stay visible in ChatGPT, Perplexity, Claude, and shopping assistants—while setting fair speed limits and serving lightweight pages that cut server costs by 85%.',
  },
  {
    title: 'Disguised Bots',
    tag: 'Slow down or filter',
    color: 'text-amber-300 border-amber-400/25 bg-amber-400/10',
    icon: Eye,
    iconColor: 'text-amber-400',
    description:
      'Spot automated scripts pretending to be regular Chrome or Safari browsers before they copy your catalog or pricing.',
  },
  {
    title: 'Scraper Swarms',
    tag: 'Block automatically',
    color: 'text-rose-300 border-rose-400/25 bg-rose-400/10',
    icon: ShieldAlert,
    iconColor: 'text-rose-400',
    description:
      'Stop aggressive scraper networks cold—even when they rotate across dozens of different IP addresses.',
  },
];

export default function HomePage() {
  const [overview, setOverview] = useState<OverviewResponse | null>(null);

  const [email, setEmail] = useState('');
  const [domain, setDomain] = useState('');
  const [monthlyReqs, setMonthlyReqs] = useState('250k-1m');
  const [waitlistStatus, setWaitlistStatus] = useState<{
    submitting: boolean;
    done: boolean;
    error: string | null;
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
    const timer = setInterval(fetchOverview, 10000);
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

  const barWidth = (val: number | undefined) =>
    Math.max(4, Math.round(((val || 0) / sumClasses) * 100));

  const humanPct = totals ? Math.round(((totals.human || 0) / sumClasses) * 100) : 45;
  const trustedPct = totals ? Math.round(((totals.verified_agent || 0) / sumClasses) * 100) : 20;
  const unwantedPct = totals ? Math.max(0, 100 - humanPct - trustedPct) : 35;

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
          error: data.error || 'Could not submit right now.',
        });
        return;
      }
      setWaitlistStatus({ submitting: false, done: true, error: null });
    } catch {
      setWaitlistStatus({
        submitting: false,
        done: false,
        error: 'Network error—please try again.',
      });
    }
  };

  const demoUrl = process.env.NEXT_PUBLIC_DEMO_URL || '/demo-store';

  return (
    <div className="min-h-screen bg-[#070A10] text-slate-100">
      <Navbar />

      {/* HERO */}
      <section className="relative overflow-hidden border-b border-white/[0.08] pt-16 pb-20 sm:pt-24">
        <div
          className="pointer-events-none absolute inset-x-0 top-0 h-80 opacity-40"
          style={{
            background:
              'radial-gradient(ellipse 60% 50% at 50% 0%, rgba(16, 185, 129, 0.16), rgba(56, 189, 248, 0.06), transparent)',
          }}
        />

        <div className="relative mx-auto max-w-6xl px-4 sm:px-6 lg:px-8">
          <div className="mx-auto max-w-3xl text-center">
            <div className="inline-flex items-center gap-2 rounded-full border border-emerald-500/30 bg-[#0D121C] px-3.5 py-1.5 text-xs font-medium text-emerald-300">
              <span className="h-2 w-2 rounded-full bg-emerald-400" />
              <span>AI Traffic Control for Website Owners, Stores &amp; Publishers</span>
            </div>

            <h1 className="mt-6 text-4xl font-bold tracking-tight text-white sm:text-6xl sm:leading-[1.1]">
              Know Which Visitors Are Human—
              <span className="text-emerald-400">and Which Are AI.</span>
            </h1>

            <p className="mx-auto mt-6 max-w-2xl text-base leading-relaxed text-slate-300 sm:text-lg">
              AI agents now make up half of web traffic. AgenDetect lets real customers browse with{' '}
              <span className="font-semibold text-white">zero CAPTCHAs</span>, welcomes helpful AI
              assistants like ChatGPT and Perplexity, and blocks sneaky scrapers from stealing your
              content or slowing down your site.
            </p>

            <div className="mt-8 flex flex-wrap items-center justify-center gap-3.5">
              <a
                href="#waitlist"
                className="group inline-flex items-center gap-2.5 rounded-xl border border-emerald-400/50 bg-emerald-500/20 px-6 py-3.5 text-sm font-semibold text-white shadow-[0_0_30px_rgba(16,185,129,0.18)] transition-all hover:border-emerald-400 hover:bg-emerald-500/30"
              >
                <span>Protect Your Website Free</span>
                <ArrowRight className="h-4 w-4 transition-transform group-hover:translate-x-0.5" />
              </a>

              <Link
                href="/dashboard"
                className="inline-flex items-center gap-2 rounded-xl border border-white/15 bg-[#0D121C] px-5 py-3.5 text-sm font-semibold text-slate-200 transition-colors hover:border-white/25 hover:bg-white/[0.06]"
              >
                <ShieldCheck className="h-4 w-4 text-emerald-400" />
                <span>Explore Live Dashboard</span>
              </Link>
            </div>
          </div>

          {/* SIMPLE LIVE SNAPSHOT */}
          <div className="panel-card mx-auto mt-14 max-w-4xl rounded-2xl p-5 sm:p-6">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-white/[0.08] pb-3">
              <div className="flex items-center gap-2 text-xs font-medium text-slate-300">
                <span className="h-2 w-2 animate-pulse rounded-full bg-emerald-400" />
                <span>Live Demo Traffic Breakdown</span>
              </div>
              <Link href="/dashboard" className="text-xs font-medium text-emerald-400 hover:underline">
                Open full dashboard →
              </Link>
            </div>

            <div className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-4">
              <div className="rounded-xl border border-white/[0.06] bg-[#070A10] p-3.5">
                <div className="text-xs text-slate-400">Visits Checked</div>
                <div className="mt-1 text-2xl font-bold text-white">
                  {totals ? totals.total_requests.toLocaleString() : '148,920'}
                </div>
                <div className="mt-0.5 text-[11px] text-slate-400">0 CAPTCHAs shown</div>
              </div>

              <div className="rounded-xl border border-white/[0.06] bg-[#070A10] p-3.5">
                <div className="text-xs text-slate-400">Real Humans</div>
                <div className="mt-1 text-2xl font-bold text-[#38BDF8]">{humanPct}%</div>
                <div className="mt-0.5 text-[11px] text-slate-400">Instant access</div>
              </div>

              <div className="rounded-xl border border-white/[0.06] bg-[#070A10] p-3.5">
                <div className="text-xs text-slate-400">Trusted AI</div>
                <div className="mt-1 text-2xl font-bold text-emerald-400">{trustedPct}%</div>
                <div className="mt-0.5 text-[11px] text-slate-400">Allowed &amp; paced</div>
              </div>

              <div className="rounded-xl border border-white/[0.06] bg-[#070A10] p-3.5">
                <div className="text-xs text-slate-400">Unwanted Bots</div>
                <div className="mt-1 text-2xl font-bold text-rose-400">{unwantedPct}%</div>
                <div className="mt-0.5 text-[11px] text-slate-400">Filtered automatically</div>
              </div>
            </div>

            <div className="mt-5">
              <div className="flex h-2.5 w-full overflow-hidden rounded-full bg-white/[0.05]">
                <div
                  style={{ width: `${totals ? barWidth(totals.human) : 45}%` }}
                  className="bg-[#38BDF8] transition-all duration-500"
                />
                <div
                  style={{ width: `${totals ? barWidth(totals.verified_agent) : 20}%` }}
                  className="bg-[#10B981] transition-all duration-500"
                />
                <div
                  style={{ width: `${totals ? barWidth(totals.unverified_agent) : 15}%` }}
                  className="bg-[#F59E0B] transition-all duration-500"
                />
                <div
                  style={{ width: `${totals ? barWidth(totals.scraper_swarm) : 20}%` }}
                  className="bg-[#F43F5E] transition-all duration-500"
                />
              </div>

              <div className="mt-3 flex flex-wrap items-center justify-between gap-2 text-xs text-slate-300">
                <span className="inline-flex items-center gap-1.5">
                  <span className="h-2.5 w-2.5 rounded-full bg-[#38BDF8]" /> Real Humans
                </span>
                <span className="inline-flex items-center gap-1.5">
                  <span className="h-2.5 w-2.5 rounded-full bg-[#10B981]" /> Trusted AI Assistants
                </span>
                <span className="inline-flex items-center gap-1.5">
                  <span className="h-2.5 w-2.5 rounded-full bg-[#F59E0B]" /> Disguised Bots
                </span>
                <span className="inline-flex items-center gap-1.5">
                  <span className="h-2.5 w-2.5 rounded-full bg-[#F43F5E]" /> Scraper Swarms
                </span>
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* NOT ALL BOTS ARE THE SAME — 4 SIMPLE CARDS */}
      <section className="border-b border-white/[0.08] py-20">
        <div className="mx-auto max-w-6xl px-4 sm:px-6 lg:px-8">
          <div className="mx-auto max-w-2xl text-center">
            <div className="text-xs font-semibold uppercase tracking-wider text-emerald-400">
              Smarter Than Old Bot Blockers
            </div>
            <h2 className="mt-2 text-3xl font-bold tracking-tight text-white sm:text-4xl">
              Stop Bad Scrapers Without Blocking Good AI
            </h2>
            <p className="mt-3 text-sm leading-relaxed text-slate-400 sm:text-base">
              Old security tools treat every bot the same—either blocking AI search assistants you
              actually want, or forcing real customers to click traffic lights. AgenDetect separates
              your visitors into four clear groups:
            </p>
          </div>

          <div className="mt-12 grid gap-5 sm:grid-cols-2">
            {TRAFFIC_CARDS.map((card) => {
              const Icon = card.icon;
              return (
                <div key={card.title} className="panel-card rounded-2xl p-6">
                  <div className="flex items-center justify-between gap-3">
                    <div className="flex items-center gap-3">
                      <div className="flex h-10 w-10 items-center justify-center rounded-xl border border-white/10 bg-[#070A10]">
                        <Icon className={`h-5 w-5 ${card.iconColor}`} />
                      </div>
                      <h3 className="text-lg font-semibold text-white">{card.title}</h3>
                    </div>
                    <span className={`rounded-full border px-3 py-1 text-xs font-semibold ${card.color}`}>
                      {card.tag}
                    </span>
                  </div>
                  <p className="mt-4 text-sm leading-relaxed text-slate-300">{card.description}</p>
                </div>
              );
            })}
          </div>
        </div>
      </section>

      {/* HOW IT WORKS IN 3 SIMPLE STEPS */}
      <section id="how-it-works" className="border-b border-white/[0.08] py-20">
        <div className="mx-auto max-w-6xl px-4 sm:px-6 lg:px-8">
          <div className="grid items-center gap-12 lg:grid-cols-12">
            <div className="lg:col-span-6">
              <div className="text-xs font-semibold uppercase tracking-wider text-sky-400">
                2-Minute Setup
              </div>
              <h2 className="mt-2 text-3xl font-bold tracking-tight text-white sm:text-4xl">
                Up and Running in Three Simple Steps
              </h2>

              <div className="mt-8 space-y-6">
                <div className="flex gap-4">
                  <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full border border-emerald-400/40 bg-emerald-500/15 text-sm font-bold text-emerald-300">
                    1
                  </div>
                  <div>
                    <h3 className="text-base font-semibold text-white">
                      Paste one line onto your website
                    </h3>
                    <p className="mt-1 text-sm text-slate-400">
                      Works with Shopify, WordPress, Next.js, Webflow, or any custom site. Starts in
                      safe <span className="text-slate-200 font-medium">Preview Mode</span> so
                      nothing is blocked until you flip the switch.
                    </p>
                  </div>
                </div>

                <div className="flex gap-4">
                  <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full border border-sky-400/40 bg-sky-500/15 text-sm font-bold text-sky-300">
                    2
                  </div>
                  <div>
                    <h3 className="text-base font-semibold text-white">
                      See every AI bot visiting your pages
                    </h3>
                    <p className="mt-1 text-sm text-slate-400">
                      Watch a live, plain-English feed showing which pages AI assistants and
                      scrapers are reading—and how much bandwidth they use.
                    </p>
                  </div>
                </div>

                <div className="flex gap-4">
                  <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full border border-violet-400/40 bg-violet-500/15 text-sm font-bold text-violet-300">
                    3
                  </div>
                  <div>
                    <h3 className="text-base font-semibold text-white">
                      Choose your rules in one click
                    </h3>
                    <p className="mt-1 text-sm text-slate-400">
                      Allow trusted AI search bots, serve them fast text-only pages, or block
                      content scrapers automatically.
                    </p>
                  </div>
                </div>
              </div>
            </div>

            <div className="space-y-4 lg:col-span-6">
              <CodeBlock
                title="1-Line Website Install"
                language="html"
                code={`<!-- Paste inside your site's <head> -->
<script src="https://edge.agendetect.com/_ag/agent-guard.js" defer></script>`}
              />

              <div className="panel-card rounded-2xl p-5">
                <div className="flex items-center gap-2 text-xs font-semibold text-emerald-300">
                  <Sliders className="h-4 w-4 text-emerald-400" />
                  <span>You Stay in Full Control</span>
                </div>
                <div className="mt-3 grid grid-cols-3 gap-2.5 text-center text-xs">
                  <div className="rounded-xl border border-white/[0.07] bg-[#070A10] p-3">
                    <div className="font-semibold text-white">Preview Mode</div>
                    <div className="mt-0.5 text-[11px] text-slate-400">Watch traffic safely</div>
                  </div>
                  <div className="rounded-xl border border-white/[0.07] bg-[#070A10] p-3">
                    <div className="font-semibold text-emerald-300">Lite Pages</div>
                    <div className="mt-0.5 text-[11px] text-slate-400">85% lower server load</div>
                  </div>
                  <div className="rounded-xl border border-white/[0.07] bg-[#070A10] p-3">
                    <div className="font-semibold text-rose-300">Auto-Block</div>
                    <div className="mt-0.5 text-[11px] text-slate-400">Stop scraper theft</div>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* LIVE INTERACTIVE TEST */}
      <section id="live-test" className="border-b border-white/[0.08] py-20">
        <div className="mx-auto max-w-6xl px-4 sm:px-6 lg:px-8">
          <div className="max-w-2xl">
            <div className="text-xs font-semibold uppercase tracking-wider text-sky-400">
              Try It Live
            </div>
            <h2 className="mt-2 text-3xl font-bold tracking-tight text-white sm:text-4xl">
              See It Working in Real Time
            </h2>
            <p className="mt-3 text-sm leading-relaxed text-slate-400 sm:text-base">
              AgenDetect already verified your browser with zero popups. Try the one-click test
              below to see how it handles a sneaky scraper versus a trusted AI assistant.
            </p>
          </div>

          <div className="mt-10">
            <VisitorSandbox />
          </div>
        </div>
      </section>

      {/* SIMPLE PRICING + SIGNUP */}
      <section id="pricing" className="py-20">
        <div className="mx-auto max-w-6xl px-4 sm:px-6 lg:px-8">
          <div className="mx-auto max-w-2xl text-center">
            <div className="text-xs font-semibold uppercase tracking-wider text-emerald-400">
              Simple Pricing
            </div>
            <h2 className="mt-2 text-3xl font-bold tracking-tight text-white sm:text-4xl">
              Start Free in Preview Mode
            </h2>
            <p className="mt-3 text-sm text-slate-400 sm:text-base">
              See exactly how many AI agents and scrapers are visiting your website before paying a
              cent.
            </p>
          </div>

          <div className="mt-12 grid gap-6 lg:grid-cols-3">
            {/* Free */}
            <div className="panel-card flex flex-col justify-between rounded-2xl p-6">
              <div>
                <h3 className="text-base font-semibold text-white">Free</h3>
                <div className="mt-4 flex items-baseline gap-1">
                  <span className="text-4xl font-bold text-white">$0</span>
                  <span className="text-xs text-slate-400">/ month</span>
                </div>
                <p className="mt-2 text-xs text-slate-400">
                  Great for personal websites, blogs, and small projects.
                </p>
                <ul className="mt-6 space-y-2.5 text-xs text-slate-300">
                  <li className="flex items-center gap-2">
                    <Check className="h-4 w-4 text-emerald-400" />
                    <span>Up to 250,000 visits / month</span>
                  </li>
                  <li className="flex items-center gap-2">
                    <Check className="h-4 w-4 text-emerald-400" />
                    <span>Live human vs. AI traffic dashboard</span>
                  </li>
                  <li className="flex items-center gap-2">
                    <Check className="h-4 w-4 text-emerald-400" />
                    <span>Safe Preview Mode &amp; basic bot blocking</span>
                  </li>
                </ul>
              </div>
              <Link
                href="/dashboard?tab=registry"
                className="mt-8 block rounded-xl border border-white/15 bg-white/[0.04] py-2.5 text-center text-xs font-semibold text-white transition-colors hover:bg-white/[0.09]"
              >
                Get Free Snippet
              </Link>
            </div>

            {/* Pro */}
            <div className="relative flex flex-col justify-between rounded-2xl border border-emerald-500/45 bg-[#0D121C] p-6 shadow-[0_0_35px_rgba(16,185,129,0.1)]">
              <div>
                <div className="flex items-center justify-between">
                  <h3 className="text-base font-semibold text-white">Pro</h3>
                  <span className="rounded-full border border-emerald-500/35 bg-emerald-500/15 px-2.5 py-0.5 text-[11px] font-semibold text-emerald-300">
                    Most Popular
                  </span>
                </div>
                <div className="mt-4 flex items-baseline gap-1">
                  <span className="text-4xl font-bold text-white">$99</span>
                  <span className="text-xs text-slate-400">/ month</span>
                </div>
                <p className="mt-2 text-xs text-slate-400">
                  For growing online stores, SaaS apps, and content sites.
                </p>
                <ul className="mt-6 space-y-2.5 text-xs text-slate-200">
                  <li className="flex items-center gap-2">
                    <Check className="h-4 w-4 text-emerald-400" />
                    <span>Up to 10M visits / month</span>
                  </li>
                  <li className="flex items-center gap-2">
                    <Check className="h-4 w-4 text-emerald-400" />
                    <span>Automatic rotating-IP scraper protection</span>
                  </li>
                  <li className="flex items-center gap-2">
                    <Check className="h-4 w-4 text-emerald-400" />
                    <span>Custom rules for ChatGPT, Claude &amp; Perplexity</span>
                  </li>
                  <li className="flex items-center gap-2">
                    <Check className="h-4 w-4 text-emerald-400" />
                    <span>Lightweight AI page mode (85% lower server load)</span>
                  </li>
                </ul>
              </div>
              <a
                href="#waitlist"
                className="mt-8 block rounded-xl border border-emerald-400/50 bg-emerald-500/20 py-2.5 text-center text-xs font-semibold text-white transition-colors hover:bg-emerald-500/30"
              >
                Start Free Trial
              </a>
            </div>

            {/* Business */}
            <div className="panel-card flex flex-col justify-between rounded-2xl p-6">
              <div>
                <h3 className="text-base font-semibold text-white">Business</h3>
                <div className="mt-4 flex items-baseline gap-1">
                  <span className="text-4xl font-bold text-white">Custom</span>
                </div>
                <p className="mt-2 text-xs text-slate-400">
                  For high-volume media publishers, marketplaces, and enterprises.
                </p>
                <ul className="mt-6 space-y-2.5 text-xs text-slate-300">
                  <li className="flex items-center gap-2">
                    <Check className="h-4 w-4 text-violet-400" />
                    <span>Unlimited traffic &amp; multi-site management</span>
                  </li>
                  <li className="flex items-center gap-2">
                    <Check className="h-4 w-4 text-violet-400" />
                    <span>Paid access &amp; licensing controls for AI crawlers</span>
                  </li>
                  <li className="flex items-center gap-2">
                    <Check className="h-4 w-4 text-violet-400" />
                    <span>Dedicated onboarding, SSO &amp; 99.99% SLA</span>
                  </li>
                </ul>
              </div>
              <a
                href="#waitlist"
                className="mt-8 block rounded-xl border border-white/15 bg-white/[0.04] py-2.5 text-center text-xs font-semibold text-white transition-colors hover:bg-white/[0.09]"
              >
                Talk to Us
              </a>
            </div>
          </div>

          {/* EARLY ACCESS FORM */}
          <div
            id="waitlist"
            className="panel-card mx-auto mt-14 max-w-3xl rounded-2xl p-6 sm:p-8"
          >
            <div className="flex flex-col justify-between gap-2 sm:flex-row sm:items-center">
              <div>
                <h3 className="text-lg font-bold text-white">Get Early Access for Your Website</h3>
                <p className="mt-1 text-xs text-slate-400">
                  Enter your domain and we&apos;ll help you set up free AI traffic visibility in
                  minutes.
                </p>
              </div>
              <span className="inline-flex items-center gap-1.5 self-start rounded-full border border-emerald-500/30 bg-emerald-500/10 px-2.5 py-1 text-[11px] font-medium text-emerald-300">
                <Sparkles className="h-3 w-3" /> Free 2-minute install
              </span>
            </div>

            {waitlistStatus.done ? (
              <div className="mt-6 flex items-center gap-3 rounded-xl border border-emerald-500/35 bg-emerald-500/10 p-4 text-sm text-emerald-200">
                <CheckCircle2 className="h-5 w-5 shrink-0 text-emerald-400" />
                <div>
                  <div className="font-semibold text-white">You&apos;re on the list!</div>
                  <div className="mt-0.5 text-xs text-emerald-300/90">
                    Want to explore right away? Check out the{' '}
                    <Link href="/dashboard" className="font-semibold underline">
                      Live Dashboard
                    </Link>{' '}
                    to see AgenDetect in action.
                  </div>
                </div>
              </div>
            ) : (
              <form onSubmit={submitWaitlist} className="mt-6 grid gap-4 sm:grid-cols-12">
                <div className="sm:col-span-4">
                  <label className="block text-xs text-slate-400">Work Email *</label>
                  <input
                    type="email"
                    required
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    placeholder="you@yourcompany.com"
                    className="mt-1.5 w-full rounded-xl border border-white/10 bg-[#070A10] px-3.5 py-2.5 text-xs text-white placeholder:text-slate-500 focus:border-emerald-400 focus:outline-none"
                  />
                </div>

                <div className="sm:col-span-4">
                  <label className="block text-xs text-slate-400">Your Website</label>
                  <input
                    type="text"
                    value={domain}
                    onChange={(e) => setDomain(e.target.value)}
                    placeholder="yourstore.com"
                    className="mt-1.5 w-full rounded-xl border border-white/10 bg-[#070A10] px-3.5 py-2.5 text-xs text-white placeholder:text-slate-500 focus:border-emerald-400 focus:outline-none"
                  />
                </div>

                <div className="sm:col-span-4">
                  <label className="block text-xs text-slate-400">Monthly Visitors</label>
                  <select
                    value={monthlyReqs}
                    onChange={(e) => setMonthlyReqs(e.target.value)}
                    className="mt-1.5 w-full rounded-xl border border-white/10 bg-[#070A10] px-3.5 py-2.5 text-xs text-white focus:border-emerald-400 focus:outline-none"
                  >
                    <option value="<250k">Under 250,000 / mo</option>
                    <option value="250k-1m">250,000 – 1M / mo</option>
                    <option value="1m-10m">1M – 10M / mo</option>
                    <option value="10m+">10M+ / mo</option>
                  </select>
                </div>

                {waitlistStatus.error && (
                  <div className="sm:col-span-12 text-xs text-rose-400">{waitlistStatus.error}</div>
                )}

                <div className="sm:col-span-12 flex flex-wrap items-center justify-between gap-3 pt-1">
                  <span className="text-xs text-slate-500">
                    No credit card required. Technical docs available at{' '}
                    <Link href="/docs" className="text-slate-300 underline hover:text-white">
                      /docs
                    </Link>
                    .
                  </span>
                  <button
                    type="submit"
                    disabled={waitlistStatus.submitting}
                    className="inline-flex items-center gap-2 rounded-xl border border-emerald-500/45 bg-emerald-500/20 px-5 py-2.5 text-xs font-semibold text-white transition-all hover:bg-emerald-500/30 disabled:opacity-50"
                  >
                    <span>{waitlistStatus.submitting ? 'Submitting...' : 'Get Early Access'}</span>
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
        <div className="mx-auto flex max-w-6xl flex-col items-center justify-between gap-4 px-4 sm:flex-row sm:px-6 lg:px-8">
          <BrandMark compact />
          <div className="flex flex-wrap items-center gap-6 text-xs text-slate-400">
            <Link href="/#how-it-works" className="hover:text-white">
              How It Works
            </Link>
            <Link href="/dashboard" className="hover:text-white">
              Live Dashboard
            </Link>
            <Link href="/docs" className="hover:text-white">
              Developer Docs
            </Link>
            <a href={demoUrl} target="_blank" rel="noreferrer" className="hover:text-sky-400">
              Demo Store
            </a>
          </div>
          <div className="text-xs text-slate-500">© 2026 AgenDetect</div>
        </div>
      </footer>
    </div>
  );
}
