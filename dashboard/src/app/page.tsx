'use client';

import React, { useState } from 'react';
import Link from 'next/link';
import {
  ArrowRight,
  Check,
  Copy,
  ShieldCheck,
  Terminal,
  Workflow,
  Zap,
} from 'lucide-react';
import { Navbar, BrandMark } from '@/components/Navbar';
import { LiveMcpDemo } from '@/components/LiveMcpDemo';

type AgentSetupKey = 'claude' | 'cursor' | 'antigravity' | 'stdio';

const MCP_SETUP_TABS: Record<
  AgentSetupKey,
  { label: string; filename: string; language: string; snippet: string; note: string }
> = {
  claude: {
    label: 'Claude Code',
    filename: 'Terminal — Claude Code CLI',
    language: 'bash',
    snippet: `# Connect Claude Code directly to agendetect MCP Cloud
claude mcp add --transport http agendetect https://mcp.agendetect.com/mcp

# Then ask Claude inside your repo:
claude "Sign up on agendetect for you@company.com and deploy this app to production"`,
    note: 'Uses native Streamable HTTP JSON-RPC 2.0 transport with zero local daemon installation.',
  },
  cursor: {
    label: 'Cursor',
    filename: '.cursor/mcp.json',
    language: 'json',
    snippet: `{
  "mcpServers": {
    "agendetect": {
      "url": "https://mcp.agendetect.com/mcp",
      "headers": {
        "Accept": "application/json"
      }
    }
  }
}`,
    note: 'Drop into .cursor/mcp.json or ~/.cursor/mcp.json. All 7 hosting & HITL tools appear in Composer.',
  },
  antigravity: {
    label: 'Antigravity',
    filename: 'mcp_config.json',
    language: 'json',
    snippet: `{
  "mcpServers": {
    "agendetect": {
      "serverUrl": "https://mcp.agendetect.com/mcp",
      "fallbackUrl": "https://agendetect.com/api/mcp",
      "transport": "http"
    }
  }
}`,
    note: 'Compatible with Google Antigravity agent workflows for autonomous deploys, log inspection, and rollbacks.',
  },
  stdio: {
    label: 'Node Stdio Bridge',
    filename: 'claude_desktop_config.json',
    language: 'json',
    snippet: `{
  "mcpServers": {
    "agendetect": {
      "command": "npx",
      "args": [
        "-y",
        "mcp-remote",
        "https://agendetect.com/api/mcp"
      ]
    }
  }
}`,
    note: 'Bridges stdio-only MCP hosts to https://agendetect.com/api/mcp using npx mcp-remote.',
  },
};

const HOW_IT_WORKS_STEPS = [
  {
    step: '01 · Agentic Signup',
    icon: Terminal,
    title: 'Zero forms or OAuth mazes',
    description:
      'Your agent calls agent_signup over MCP with your email and project spec—creating an isolated workspace draft in one RPC round-trip.',
    rpc: 'tools/call → agent_signup',
  },
  {
    step: '02 · HITL Approval',
    icon: ShieldCheck,
    title: 'Human sign-off on critical gates',
    description:
      'Every account creation, secret change, and production release pauses for your 1-click approval via magic link or the HITL Console.',
    rpc: 'agendetect.com/approve/apr_...',
  },
  {
    step: '03 · Autonomous MCP Ops',
    icon: Workflow,
    title: 'Ship, observe, and self-heal',
    description:
      'Once approved, our MCP server handles builds, TLS, env vars, log streaming, and instant rollbacks—so your agent can ship and self-heal.',
    rpc: 'deploy_app · get_deploy_logs · rollback_app',
  },
];

export default function HomePage() {
  const [heroCopied, setHeroCopied] = useState(false);
  const [activeSetupTab, setActiveSetupTab] = useState<AgentSetupKey>('claude');
  const [setupCopied, setSetupCopied] = useState(false);

  const heroCommand =
    'claude mcp add --transport http agendetect https://mcp.agendetect.com/mcp';

  const copyHeroCommand = async () => {
    try {
      await navigator.clipboard.writeText(heroCommand);
      setHeroCopied(true);
      setTimeout(() => setHeroCopied(false), 1800);
    } catch {
      // ignore
    }
  };

  const copySetupSnippet = async () => {
    try {
      await navigator.clipboard.writeText(MCP_SETUP_TABS[activeSetupTab].snippet);
      setSetupCopied(true);
      setTimeout(() => setSetupCopied(false), 1800);
    } catch {
      // ignore
    }
  };

  const currentTab = MCP_SETUP_TABS[activeSetupTab];

  return (
    <div className="min-h-screen bg-[#09090B] text-zinc-100">
      <Navbar />

      {/* HERO SECTION */}
      <section className="bg-top-spotlight relative border-b border-white/[0.08] pt-16 pb-20 sm:pt-24 sm:pb-24">
        <div className="mx-auto max-w-6xl px-4 sm:px-6 lg:px-8">
          <div className="mx-auto max-w-3xl text-center">
            <div className="inline-flex items-center gap-2 rounded-full border border-white/10 bg-[#111113] px-3.5 py-1.5 text-xs font-medium text-zinc-300 shadow-[inset_0_1px_0_rgba(255,255,255,0.04)]">
              <span className="h-1.5 w-1.5 rounded-full bg-emerald-400" />
              <span>MCP-Native Hosting • Human-in-the-Loop Security</span>
            </div>

            <h1 className="mt-6 text-4xl font-semibold tracking-tight text-white sm:text-6xl sm:leading-[1.08]">
              Hosting for agentic-coded apps, deployed in seconds.
            </h1>

            <p className="mx-auto mt-6 max-w-2xl text-base leading-relaxed text-zinc-400 sm:text-lg">
              Your AI coding agent builds the app—let it deploy it too. Agents sign up,
              wire environments, and ship directly over MCP. You just approve with one
              click.
            </p>

            {/* Primary & Secondary CTAs */}
            <div className="mt-8 flex flex-wrap items-center justify-center gap-3">
              <a
                href="#demo"
                className="group inline-flex items-center gap-2 rounded-lg bg-white px-5 py-2.5 text-sm font-medium text-zinc-950 transition-colors hover:bg-zinc-200"
              >
                <span>Deploy Live Demo</span>
                <ArrowRight className="h-4 w-4 transition-transform group-hover:translate-x-0.5" />
              </a>

              <a
                href="#mcp-setup"
                className="inline-flex items-center gap-2 rounded-lg border border-white/10 bg-zinc-900 px-5 py-2.5 text-sm font-medium text-zinc-200 transition-colors hover:border-white/20 hover:bg-zinc-800"
              >
                <span>Connect Your Agent</span>
              </a>
            </div>

            {/* 1-Line Copyable MCP Command Bar */}
            <div className="mx-auto mt-7 max-w-2xl">
              <div className="flex items-center justify-between gap-3 rounded-xl border border-white/[0.08] bg-[#111113] px-4 py-2.5 shadow-[inset_0_1px_0_rgba(255,255,255,0.04)]">
                <div className="flex items-center gap-2.5 overflow-x-auto">
                  <span className="select-none font-mono text-xs text-zinc-500">$</span>
                  <code className="whitespace-nowrap font-mono text-xs text-zinc-200">
                    {heroCommand}
                  </code>
                </div>
                <button
                  type="button"
                  onClick={copyHeroCommand}
                  className="inline-flex shrink-0 items-center gap-1.5 rounded-md border border-white/10 bg-zinc-900 px-2.5 py-1 font-mono text-[11px] text-zinc-300 transition-colors hover:border-white/20 hover:bg-zinc-800 hover:text-white"
                >
                  {heroCopied ? (
                    <>
                      <Check className="h-3 w-3 text-emerald-400" />
                      <span className="text-emerald-400">Copied</span>
                    </>
                  ) : (
                    <>
                      <Copy className="h-3 w-3" />
                      <span>Copy</span>
                    </>
                  )}
                </button>
              </div>
            </div>
          </div>

          {/* EMBEDDED LIVE INTERACTIVE DEMO */}
          <div id="demo" className="mt-14 scroll-mt-20">
            <LiveMcpDemo />
          </div>
        </div>
      </section>

      {/* HOW IT WORKS — 3 CLEAN ARCHITECTURAL COLUMNS */}
      <section id="how-it-works" className="scroll-mt-16 border-b border-white/[0.08] py-20 sm:py-24">
        <div className="mx-auto max-w-6xl px-4 sm:px-6 lg:px-8">
          <div className="max-w-2xl">
            <div className="font-mono text-xs font-medium uppercase tracking-wider text-zinc-400">
              Architecture
            </div>
            <h2 className="mt-2 text-3xl font-semibold tracking-tight text-white sm:text-4xl">
              Built for agents to operate, designed for humans to govern.
            </h2>
            <p className="mt-3 text-sm leading-relaxed text-zinc-400 sm:text-base">
              Traditional cloud dashboards assume a human clicking through twenty setup
              screens. agendetect exposes infrastructure as deterministic MCP tools with
              cryptographic Human-in-the-Loop checkpoints.
            </p>
          </div>

          <div className="mt-12 grid gap-5 md:grid-cols-3">
            {HOW_IT_WORKS_STEPS.map((item) => {
              const Icon = item.icon;
              return (
                <div
                  key={item.step}
                  className="surface-card flex flex-col justify-between rounded-2xl p-6"
                >
                  <div>
                    <div className="flex items-center justify-between">
                      <span className="font-mono text-xs font-medium text-zinc-400">
                        {item.step}
                      </span>
                      <div className="flex h-8 w-8 items-center justify-center rounded-lg border border-white/10 bg-[#09090B]">
                        <Icon className="h-4 w-4 text-zinc-200" />
                      </div>
                    </div>
                    <h3 className="mt-5 text-lg font-semibold tracking-tight text-white">
                      {item.title}
                    </h3>
                    <p className="mt-2.5 text-sm leading-relaxed text-zinc-400">
                      {item.description}
                    </p>
                  </div>

                  <div className="mt-6 border-t border-white/[0.07] pt-3.5 font-mono text-[11px] text-zinc-500">
                    {item.rpc}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      </section>

      {/* CONNECT ANY CODING AGENT IN 10 SECONDS (#mcp-setup) */}
      <section id="mcp-setup" className="scroll-mt-16 border-b border-white/[0.08] py-20 sm:py-24">
        <div className="mx-auto max-w-6xl px-4 sm:px-6 lg:px-8">
          <div className="grid items-start gap-10 lg:grid-cols-12">
            <div className="lg:col-span-5">
              <div className="font-mono text-xs font-medium uppercase tracking-wider text-zinc-400">
                MCP Integration
              </div>
              <h2 className="mt-2 text-3xl font-semibold tracking-tight text-white sm:text-4xl">
                Connect any coding agent in 10 seconds.
              </h2>
              <p className="mt-3 text-sm leading-relaxed text-zinc-400">
                Point your MCP client at{' '}
                <code className="font-mono text-zinc-200">
                  https://mcp.agendetect.com/mcp
                </code>{' '}
                (or{' '}
                <code className="font-mono text-zinc-200">
                  https://agendetect.com/api/mcp
                </code>
                ). Your agent immediately discovers 7 production hosting tools.
              </p>

              <div className="mt-6 space-y-2.5 rounded-xl border border-white/[0.08] bg-[#111113] p-4 text-xs">
                <div className="font-medium text-zinc-200">
                  Exposed MCP Tool Surface
                </div>
                <div className="grid grid-cols-2 gap-2 pt-1 font-mono text-[11px] text-zinc-400">
                  <div>• agent_signup</div>
                  <div>• check_hitl_approval</div>
                  <div>• deploy_app</div>
                  <div>• set_environment</div>
                  <div>• list_apps</div>
                  <div>• get_deploy_logs</div>
                  <div>• rollback_app</div>
                </div>
                <div className="border-t border-white/[0.06] pt-2.5">
                  <Link
                    href="/docs"
                    className="inline-flex items-center gap-1 text-xs font-medium text-white hover:text-zinc-300"
                  >
                    <span>Explore full JSON-RPC tool schemas</span>
                    <ArrowRight className="h-3.5 w-3.5" />
                  </Link>
                </div>
              </div>
            </div>

            {/* Tabbed Code Card */}
            <div className="surface-card overflow-hidden rounded-2xl lg:col-span-7">
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-white/[0.08] bg-[#0C0C0E] px-3 py-2.5">
                <div className="flex flex-wrap items-center gap-1">
                  {(Object.keys(MCP_SETUP_TABS) as AgentSetupKey[]).map((key) => {
                    const tab = MCP_SETUP_TABS[key];
                    const active = activeSetupTab === key;
                    return (
                      <button
                        key={key}
                        type="button"
                        onClick={() => setActiveSetupTab(key)}
                        className={`rounded-lg px-3 py-1.5 text-xs font-medium transition-colors ${
                          active
                            ? 'bg-white text-zinc-950'
                            : 'text-zinc-400 hover:bg-white/[0.04] hover:text-zinc-200'
                        }`}
                      >
                        {tab.label}
                      </button>
                    );
                  })}
                </div>

                <button
                  type="button"
                  onClick={copySetupSnippet}
                  className="inline-flex items-center gap-1.5 rounded-md border border-white/10 bg-zinc-900 px-2.5 py-1 font-mono text-[11px] text-zinc-300 transition-colors hover:border-white/20 hover:text-white"
                >
                  {setupCopied ? (
                    <>
                      <Check className="h-3 w-3 text-emerald-400" />
                      <span className="text-emerald-400">Copied</span>
                    </>
                  ) : (
                    <>
                      <Copy className="h-3 w-3" />
                      <span>Copy</span>
                    </>
                  )}
                </button>
              </div>

              <div className="border-b border-white/[0.06] bg-[#09090B] px-4 py-2 font-mono text-[11px] text-zinc-500">
                {currentTab.filename}
              </div>

              <pre className="overflow-x-auto bg-[#09090B] p-4 font-mono text-xs leading-relaxed text-zinc-200 sm:p-5">
                <code>{currentTab.snippet}</code>
              </pre>

              <div className="flex items-center gap-2 border-t border-white/[0.08] bg-[#111113] px-4 py-3 text-xs text-zinc-400">
                <Zap className="h-3.5 w-3.5 shrink-0 text-zinc-300" />
                <span>{currentTab.note}</span>
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* TRANSPARENT, BUILDER-FIRST PRICING (#pricing) */}
      <section id="pricing" className="scroll-mt-16 py-20 sm:py-24">
        <div className="mx-auto max-w-6xl px-4 sm:px-6 lg:px-8">
          <div className="mx-auto max-w-2xl text-center">
            <div className="font-mono text-xs font-medium uppercase tracking-wider text-zinc-400">
              Pricing
            </div>
            <h2 className="mt-2 text-3xl font-semibold tracking-tight text-white sm:text-4xl">
              Transparent, builder-first pricing.
            </h2>
            <p className="mt-3 text-sm text-zinc-400 sm:text-base">
              Let your coding agents prototype and stage for free. Upgrade when you want
              custom domains, trusted auto-deploys, and team governance.
            </p>
          </div>

          <div className="mt-12 grid gap-6 lg:grid-cols-3">
            {/* Starter */}
            <div className="surface-card flex flex-col justify-between rounded-2xl p-6">
              <div>
                <h3 className="text-base font-semibold text-white">Starter</h3>
                <div className="mt-4 flex items-baseline gap-1">
                  <span className="text-4xl font-semibold tracking-tight text-white">
                    $0
                  </span>
                  <span className="text-xs text-zinc-500">/ mo</span>
                </div>
                <p className="mt-2 text-xs text-zinc-400">
                  For solo builders shipping agentic prototypes and side projects.
                </p>

                <ul className="mt-6 space-y-3 text-xs text-zinc-300">
                  <li className="flex items-center gap-2.5">
                    <Check className="h-4 w-4 shrink-0 text-zinc-400" />
                    <span>Unlimited agentic previews</span>
                  </li>
                  <li className="flex items-center gap-2.5">
                    <Check className="h-4 w-4 shrink-0 text-zinc-400" />
                    <span>3 live production apps</span>
                  </li>
                  <li className="flex items-center gap-2.5">
                    <Check className="h-4 w-4 shrink-0 text-zinc-400" />
                    <span>Mandatory HITL approval gates</span>
                  </li>
                  <li className="flex items-center gap-2.5">
                    <Check className="h-4 w-4 shrink-0 text-zinc-400" />
                    <span>Full 7-tool MCP server access</span>
                  </li>
                </ul>
              </div>

              <a
                href="#demo"
                className="mt-8 block rounded-lg border border-white/10 bg-zinc-900 py-2.5 text-center text-xs font-medium text-zinc-200 transition-colors hover:border-white/20 hover:bg-zinc-800"
              >
                Deploy Free via MCP
              </a>
            </div>

            {/* Pro (Recommended) */}
            <div className="flex flex-col justify-between rounded-2xl border border-white/20 bg-[#111113] p-6 shadow-[inset_0_1px_0_rgba(255,255,255,0.08)]">
              <div>
                <div className="flex items-center justify-between">
                  <h3 className="text-base font-semibold text-white">Pro</h3>
                  <span className="rounded-full border border-white/15 bg-white/[0.06] px-2.5 py-0.5 text-[11px] font-medium text-white">
                    Recommended
                  </span>
                </div>
                <div className="mt-4 flex items-baseline gap-1">
                  <span className="text-4xl font-semibold tracking-tight text-white">
                    $29
                  </span>
                  <span className="text-xs text-zinc-500">/ mo</span>
                </div>
                <p className="mt-2 text-xs text-zinc-400">
                  For founders and product engineers running production agentic apps.
                </p>

                <ul className="mt-6 space-y-3 text-xs text-zinc-200">
                  <li className="flex items-center gap-2.5">
                    <Check className="h-4 w-4 shrink-0 text-white" />
                    <span>Unlimited live apps</span>
                  </li>
                  <li className="flex items-center gap-2.5">
                    <Check className="h-4 w-4 shrink-0 text-white" />
                    <span>Custom domains &amp; automatic SSL</span>
                  </li>
                  <li className="flex items-center gap-2.5">
                    <Check className="h-4 w-4 shrink-0 text-white" />
                    <span>Auto-deploy after initial HITL trust</span>
                  </li>
                  <li className="flex items-center gap-2.5">
                    <Check className="h-4 w-4 shrink-0 text-white" />
                    <span>Log streaming &amp; instant 1-click rollbacks</span>
                  </li>
                </ul>
              </div>

              <Link
                href="/dashboard"
                className="mt-8 block rounded-lg bg-white py-2.5 text-center text-xs font-medium text-zinc-950 transition-colors hover:bg-zinc-200"
              >
                Open HITL Console →
              </Link>
            </div>

            {/* Team */}
            <div className="surface-card flex flex-col justify-between rounded-2xl p-6">
              <div>
                <h3 className="text-base font-semibold text-white">Team</h3>
                <div className="mt-4 flex items-baseline gap-1">
                  <span className="text-4xl font-semibold tracking-tight text-white">
                    $99
                  </span>
                  <span className="text-xs text-zinc-500">/ mo</span>
                </div>
                <p className="mt-2 text-xs text-zinc-400">
                  For engineering teams governing fleets of autonomous coding agents.
                </p>

                <ul className="mt-6 space-y-3 text-xs text-zinc-300">
                  <li className="flex items-center gap-2.5">
                    <Check className="h-4 w-4 shrink-0 text-zinc-400" />
                    <span>Multi-developer HITL approval policies</span>
                  </li>
                  <li className="flex items-center gap-2.5">
                    <Check className="h-4 w-4 shrink-0 text-zinc-400" />
                    <span>Slack &amp; email approval webhooks</span>
                  </li>
                  <li className="flex items-center gap-2.5">
                    <Check className="h-4 w-4 shrink-0 text-zinc-400" />
                    <span>Signed MCP audit log exports</span>
                  </li>
                  <li className="flex items-center gap-2.5">
                    <Check className="h-4 w-4 shrink-0 text-zinc-400" />
                    <span>Dedicated isolated compute regions</span>
                  </li>
                </ul>
              </div>

              <Link
                href="/dashboard"
                className="mt-8 block rounded-lg border border-white/10 bg-zinc-900 py-2.5 text-center text-xs font-medium text-zinc-200 transition-colors hover:border-white/20 hover:bg-zinc-800"
              >
                Start Team Workspace
              </Link>
            </div>
          </div>
        </div>
      </section>

      {/* FOOTER */}
      <footer className="border-t border-white/[0.08] bg-[#09090B] py-10">
        <div className="mx-auto flex max-w-6xl flex-col items-center justify-between gap-4 px-4 sm:flex-row sm:px-6 lg:px-8">
          <div className="flex items-center gap-4">
            <BrandMark compact />
            <span className="inline-flex items-center gap-1.5 font-mono text-[11px] text-zinc-500">
              <span className="h-1.5 w-1.5 rounded-full bg-emerald-400" />
              mcp.agendetect.com operational
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-6 text-xs text-zinc-400">
            <Link href="/#how-it-works" className="hover:text-white">
              How It Works
            </Link>
            <Link href="/#demo" className="hover:text-white">
              Interactive Demo
            </Link>
            <Link href="/#mcp-setup" className="hover:text-white">
              MCP Setup
            </Link>
            <Link href="/dashboard" className="hover:text-white">
              HITL Console
            </Link>
            <Link href="/docs" className="hover:text-white">
              Docs
            </Link>
          </div>

          <div className="text-xs text-zinc-500">© 2026 agendetect</div>
        </div>
      </footer>
    </div>
  );
}
