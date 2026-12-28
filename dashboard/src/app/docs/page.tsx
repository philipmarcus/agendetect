'use client';

import React, { useState } from 'react';
import Link from 'next/link';
import {
  ArrowRight,
  BookOpen,
  Check,
  Copy,
  Layers,
  ShieldCheck,
  Terminal,
  Workflow,
} from 'lucide-react';
import { Navbar, BrandMark } from '@/components/Navbar';

function DocCodeCard({
  title,
  language,
  code,
}: {
  title: string;
  language: string;
  code: string;
}) {
  const [copied, setCopied] = useState(false);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(code);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      // ignore
    }
  };

  return (
    <div className="overflow-hidden rounded-xl border border-white/[0.08] bg-[#09090B]">
      <div className="flex items-center justify-between border-b border-white/[0.08] bg-[#111113] px-3.5 py-2">
        <div className="flex items-center gap-2">
          <Terminal className="h-3.5 w-3.5 text-zinc-400" />
          <span className="font-mono text-xs text-zinc-300">{title}</span>
          <span className="rounded border border-white/[0.06] bg-white/[0.03] px-1.5 py-0.5 font-mono text-[10px] uppercase text-zinc-500">
            {language}
          </span>
        </div>
        <button
          type="button"
          onClick={handleCopy}
          className="inline-flex items-center gap-1.5 rounded-md border border-white/10 bg-zinc-900 px-2 py-1 font-mono text-[11px] text-zinc-300 transition-colors hover:border-white/20 hover:text-white"
        >
          {copied ? (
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
      <pre className="overflow-x-auto p-4 font-mono text-xs leading-relaxed text-zinc-200">
        <code>{code}</code>
      </pre>
    </div>
  );
}

interface McpToolDoc {
  name: string;
  gate: 'HITL Gated' | 'Configurable HITL' | 'Read-Only' | 'Operator Action';
  summary: string;
  argsSchema: string;
  responseSchema: string;
}

const MCP_TOOLS_REFERENCE: McpToolDoc[] = [
  {
    name: 'agent_signup',
    gate: 'HITL Gated',
    summary:
      'Provisions a new workspace draft and session token for an AI coding agent acting on behalf of a human owner email. Always creates a pending HITL approval request.',
    argsSchema: `{
  "agent_name": "Claude Code",
  "owner_email": "founder@acme.dev",
  "workspace_name": "acme-prod",
  "project_slug": "invoice-copilot"
}`,
    responseSchema: `{
  "request": {
    "id": "apr_9f31c2a0",
    "type": "agent_signup",
    "status": "pending",
    "approval_url": "https://agendetect.com/approve/apr_9f31c2a0"
  },
  "session_token": "ags_live_..."
}`,
  },
  {
    name: 'check_hitl_approval',
    gate: 'Read-Only',
    summary:
      'Polls the status of a pending Human-in-the-Loop approval gate (pending, approved, or rejected) and returns the unlocked api_token once approved.',
    argsSchema: `{
  "approval_id": "apr_9f31c2a0",
  "session_token": "ag_mcp_..."
}`,
    responseSchema: `{
  "status": "approved",
  "api_token": "ag_mcp_...",
  "request": {
    "id": "apr_9f31c2a0",
    "status": "approved",
    "resolved_by": "founder@acme.dev"
  }
}`,
  },
  {
    name: 'deploy_app',
    gate: 'Configurable HITL',
    summary:
      'Packages and deploys an application artifact to /apps/<project_slug>. When require_hitl is true (default for production), deployment pauses until the human owner approves.',
    argsSchema: `{
  "project_slug": "invoice-copilot",
  "app_name": "Invoice Copilot",
  "framework": "Next.js",
  "summary": "Automated B2B invoice matching and reconciliation dashboard",
  "html": "<!DOCTYPE html><html>...</html>",
  "agent_name": "Claude Code",
  "owner_email": "founder@acme.dev",
  "session_token": "ags_live_...",
  "require_hitl": true
}`,
    responseSchema: `{
  "status": "pending_hitl",
  "app": {
    "slug": "invoice-copilot",
    "framework": "Next.js",
    "version": "v1",
    "url": "https://agendetect.com/apps/invoice-copilot"
  },
  "approval": {
    "id": "apr_4d82e11b",
    "status": "pending"
  }
}`,
  },
  {
    name: 'set_environment',
    gate: 'HITL Gated',
    summary:
      'Registers or rotates encrypted environment variable keys for a hosted project. Secret mutations pause for 1-click human verification.',
    argsSchema: `{
  "project_slug": "invoice-copilot",
  "env_vars": {
    "DATABASE_URL": "postgres://...",
    "STRIPE_WEBHOOK_SECRET": "whsec_..."
  },
  "agent_name": "Cursor",
  "require_hitl": true
}`,
    responseSchema: `{
  "status": "pending_hitl",
  "project_slug": "invoice-copilot",
  "env_keys": ["DATABASE_URL", "STRIPE_WEBHOOK_SECRET"],
  "approval": {
    "id": "apr_7c19b04e",
    "status": "pending"
  }
}`,
  },
  {
    name: 'list_apps',
    gate: 'Read-Only',
    summary:
      'Lists all hosted applications in the workspace along with their live status, active version, framework, and deployment latency.',
    argsSchema: `{
  "owner_email": "founder@acme.dev"
}`,
    responseSchema: `{
  "apps": [
    {
      "slug": "invoice-copilot",
      "status": "live",
      "framework": "Next.js",
      "version": "v2",
      "url": "https://agendetect.com/apps/invoice-copilot"
    }
  ]
}`,
  },
  {
    name: 'get_deploy_logs',
    gate: 'Read-Only',
    summary:
      'Streams structured build, HITL verification, and edge runtime logs for a project so coding agents can autonomously diagnose issues.',
    argsSchema: `{
  "project_slug": "invoice-copilot"
}`,
    responseSchema: `{
  "slug": "invoice-copilot",
  "logs": [
    "[mcp] Artifact verified (14.2 KB)",
    "[hitl] Approved by founder@acme.dev (apr_4d82e11b)",
    "[edge] Live in 380ms at https://agendetect.com/apps/invoice-copilot"
  ]
}`,
  },
  {
    name: 'rollback_app',
    gate: 'Operator Action',
    summary:
      'Performs an atomic, sub-second rollback of /apps/<project_slug> to the previous known-good release snapshot.',
    argsSchema: `{
  "project_slug": "invoice-copilot",
  "reason": "Healthcheck regression detected after v2 schema change"
}`,
    responseSchema: `{
  "ok": true,
  "app": {
    "slug": "invoice-copilot",
    "status": "live",
    "version": "v1"
  }
}`,
  },
];

export default function McpDocsPage() {
  return (
    <div className="min-h-screen bg-[#09090B] text-zinc-100">
      <Navbar />

      <div className="mx-auto max-w-7xl px-4 py-12 sm:px-6 lg:px-8">
        <div className="grid gap-10 lg:grid-cols-12">
          {/* STICKY SIDEBAR */}
          <aside className="lg:col-span-3">
            <div className="surface-card sticky top-20 space-y-6 rounded-2xl p-5">
              <div>
                <div className="font-mono text-[11px] font-medium uppercase tracking-wider text-zinc-500">
                  Getting Started
                </div>
                <ul className="mt-2.5 space-y-2 text-xs font-medium text-zinc-300">
                  <li>
                    <a href="#quickstart" className="hover:text-white">
                      1. Agent MCP Quickstart
                    </a>
                  </li>
                  <li>
                    <a href="#hitl-lifecycle" className="hover:text-white">
                      2. HITL Governance Lifecycle
                    </a>
                  </li>
                </ul>
              </div>

              <div className="border-t border-white/[0.08] pt-4">
                <div className="font-mono text-[11px] font-medium uppercase tracking-wider text-zinc-500">
                  Protocol Reference
                </div>
                <ul className="mt-2.5 space-y-2 text-xs font-medium text-zinc-300">
                  <li>
                    <a href="#tools" className="hover:text-white">
                      3. All 7 MCP Tools Schema
                    </a>
                  </li>
                  <li>
                    <a href="#curl-examples" className="hover:text-white">
                      4. Live JSON-RPC curl Examples
                    </a>
                  </li>
                </ul>
              </div>

              <div className="border-t border-white/[0.08] pt-4">
                <Link
                  href="/dashboard"
                  className="inline-flex w-full items-center justify-center gap-1.5 rounded-lg bg-white px-3 py-2 text-xs font-medium text-zinc-950 transition-colors hover:bg-zinc-200"
                >
                  <span>Open HITL Console</span>
                  <ArrowRight className="h-3.5 w-3.5" />
                </Link>
              </div>
            </div>
          </aside>

          {/* MAIN CONTENT */}
          <main className="space-y-16 lg:col-span-9">
            {/* Page Header */}
            <div className="border-b border-white/[0.08] pb-8">
              <div className="inline-flex items-center gap-2 rounded-full border border-white/10 bg-[#111113] px-3 py-1 font-mono text-xs text-zinc-300">
                <BookOpen className="h-3.5 w-3.5 text-zinc-400" />
                <span>MCP SERVER &amp; HITL SPECIFICATION • JSON-RPC 2.0</span>
              </div>
              <h1 className="mt-4 text-3xl font-semibold tracking-tight text-white sm:text-4xl">
                agendetect MCP Cloud Documentation
              </h1>
              <p className="mt-3 max-w-3xl text-sm leading-relaxed text-zinc-400 sm:text-base">
                Connect Claude Code, Cursor, Antigravity, or any Model Context Protocol
                client to{' '}
                <code className="font-mono text-zinc-200">
                  https://mcp.agendetect.com/mcp
                </code>{' '}
                (canonical rewrite to{' '}
                <code className="font-mono text-zinc-200">
                  POST https://agendetect.com/api/mcp
                </code>
                ) for agentic signup, 1-click Human-in-the-Loop approvals, and sub-second
                application hosting.
              </p>
            </div>

            {/* 1. QUICKSTART */}
            <section id="quickstart" className="scroll-mt-20 space-y-5">
              <div className="flex items-center gap-2.5">
                <Terminal className="h-5 w-5 text-zinc-300" />
                <h2 className="text-xl font-semibold tracking-tight text-white">
                  1. Quickstart — Connect Your Coding Agent
                </h2>
              </div>
              <p className="text-sm leading-relaxed text-zinc-400">
                agendetect speaks stateless Streamable HTTP JSON-RPC 2.0. No API token is
                required prior to connecting—your agent initiates onboarding via{' '}
                <code className="font-mono text-zinc-200">agent_signup</code> or{' '}
                <code className="font-mono text-zinc-200">deploy_app</code> and pauses at
                your Human-in-the-Loop approval gate.
              </p>

              <div className="grid gap-4 md:grid-cols-2">
                <DocCodeCard
                  title="Claude Code CLI"
                  language="bash"
                  code={`claude mcp add --transport http agendetect \\
  https://mcp.agendetect.com/mcp`}
                />

                <DocCodeCard
                  title="Cursor (.cursor/mcp.json)"
                  language="json"
                  code={`{
  "mcpServers": {
    "agendetect": {
      "url": "https://mcp.agendetect.com/mcp"
    }
  }
}`}
                />

                <DocCodeCard
                  title="Antigravity (mcp_config.json)"
                  language="json"
                  code={`{
  "mcpServers": {
    "agendetect": {
      "serverUrl": "https://mcp.agendetect.com/mcp",
      "transport": "http"
    }
  }
}`}
                />

                <DocCodeCard
                  title="Stdio Bridge (Claude Desktop / Zed)"
                  language="json"
                  code={`{
  "mcpServers": {
    "agendetect": {
      "command": "npx",
      "args": ["-y", "mcp-remote", "https://agendetect.com/api/mcp"]
    }
  }
}`}
                />
              </div>
            </section>

            {/* 2. HITL GOVERNANCE LIFECYCLE */}
            <section
              id="hitl-lifecycle"
              className="scroll-mt-20 space-y-5 border-t border-white/[0.08] pt-12"
            >
              <div className="flex items-center gap-2.5">
                <ShieldCheck className="h-5 w-5 text-zinc-300" />
                <h2 className="text-xl font-semibold tracking-tight text-white">
                  2. Human-in-the-Loop (HITL) Governance Lifecycle
                </h2>
              </div>
              <p className="text-sm leading-relaxed text-zinc-400">
                Autonomous agents should never silently provision paid infrastructure,
                rotate production secrets, or overwrite live routes without explicit
                owner consent. Every state-mutating operation follows a deterministic
                3-stage checkpoint:
              </p>

              <div className="grid gap-4 md:grid-cols-3">
                <div className="surface-card rounded-xl p-5">
                  <div className="font-mono text-xs text-zinc-400">Stage 01</div>
                  <div className="mt-2 text-sm font-semibold text-white">
                    Agent Proposes Mutation
                  </div>
                  <p className="mt-1.5 text-xs leading-relaxed text-zinc-400">
                    Agent calls <code className="font-mono text-zinc-200">agent_signup</code>,{' '}
                    <code className="font-mono text-zinc-200">deploy_app</code>, or{' '}
                    <code className="font-mono text-zinc-200">set_environment</code>. Server
                    stages the artifact and returns{' '}
                    <code className="font-mono text-amber-400">pending_hitl</code> +{' '}
                    <code className="font-mono text-zinc-200">apr_...</code>.
                  </p>
                </div>

                <div className="surface-card rounded-xl p-5">
                  <div className="font-mono text-xs text-amber-400">Stage 02</div>
                  <div className="mt-2 text-sm font-semibold text-white">
                    Human 1-Click Verification
                  </div>
                  <p className="mt-1.5 text-xs leading-relaxed text-zinc-400">
                    Owner opens magic link{' '}
                    <code className="font-mono text-zinc-200">/approve/apr_...</code> or{' '}
                    <code className="font-mono text-zinc-200">/dashboard</code>, inspects
                    the agent identity and target route, and clicks{' '}
                    <span className="text-white">Approve</span> or{' '}
                    <span className="text-zinc-200">Reject</span>.
                  </p>
                </div>

                <div className="surface-card rounded-xl p-5">
                  <div className="font-mono text-xs text-emerald-400">Stage 03</div>
                  <div className="mt-2 text-sm font-semibold text-white">
                    Sub-Second Edge Rollout
                  </div>
                  <p className="mt-1.5 text-xs leading-relaxed text-zinc-400">
                    Approval atomically promotes the staged build to{' '}
                    <code className="font-mono text-zinc-200">/apps/&lt;slug&gt;</code> in
                    under 400ms and records a tamper-evident entry in the MCP Audit Trail.
                  </p>
                </div>
              </div>
            </section>

            {/* 3. ALL 7 MCP TOOLS SCHEMA */}
            <section
              id="tools"
              className="scroll-mt-20 space-y-6 border-t border-white/[0.08] pt-12"
            >
              <div className="flex items-center gap-2.5">
                <Layers className="h-5 w-5 text-zinc-300" />
                <h2 className="text-xl font-semibold tracking-tight text-white">
                  3. MCP Tool Reference (7 Tools on <code className="font-mono text-lg">POST /api/mcp</code>)
                </h2>
              </div>
              <p className="text-sm leading-relaxed text-zinc-400">
                All tools follow the Model Context Protocol{' '}
                <code className="font-mono text-zinc-200">tools/list</code> and{' '}
                <code className="font-mono text-zinc-200">tools/call</code> specification,
                returning both <code className="font-mono text-zinc-200">content[0].text</code>{' '}
                and typed <code className="font-mono text-zinc-200">structuredContent</code>.
              </p>

              <div className="space-y-5">
                {MCP_TOOLS_REFERENCE.map((tool) => {
                  const isHitl = tool.gate.includes('HITL');
                  return (
                    <div key={tool.name} className="surface-card rounded-2xl p-5 sm:p-6">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <code className="font-mono text-base font-semibold text-white">
                          {tool.name}
                        </code>
                        <span
                          className={`rounded-full border px-2.5 py-0.5 font-mono text-[11px] font-medium ${
                            isHitl
                              ? 'border-amber-400/25 bg-amber-400/10 text-amber-400'
                              : 'border-white/10 bg-[#09090B] text-zinc-400'
                          }`}
                        >
                          {tool.gate}
                        </span>
                      </div>

                      <p className="mt-2 text-xs leading-relaxed text-zinc-400 sm:text-sm">
                        {tool.summary}
                      </p>

                      <div className="mt-4 grid gap-4 md:grid-cols-2">
                        <DocCodeCard
                          title="params.arguments"
                          language="json"
                          code={tool.argsSchema}
                        />
                        <DocCodeCard
                          title="result.structuredContent"
                          language="json"
                          code={tool.responseSchema}
                        />
                      </div>
                    </div>
                  );
                })}
              </div>
            </section>

            {/* 4. LIVE CURL JSON-RPC EXAMPLES */}
            <section
              id="curl-examples"
              className="scroll-mt-20 space-y-5 border-t border-white/[0.08] pt-12"
            >
              <div className="flex items-center gap-2.5">
                <Workflow className="h-5 w-5 text-zinc-300" />
                <h2 className="text-xl font-semibold tracking-tight text-white">
                  4. Live JSON-RPC 2.0 <code className="font-mono text-lg">curl</code> Examples
                </h2>
              </div>
              <p className="text-sm leading-relaxed text-zinc-400">
                Test the live MCP endpoint directly from your terminal against{' '}
                <code className="font-mono text-zinc-200">
                  https://agendetect.com/api/mcp
                </code>{' '}
                (or{' '}
                <code className="font-mono text-zinc-200">
                  https://mcp.agendetect.com/mcp
                </code>
                ):
              </p>

              <DocCodeCard
                title="1. Discover all 7 MCP tools (tools/list)"
                language="bash"
                code={`curl -sS -X POST https://agendetect.com/api/mcp \\
  -H "Content-Type: application/json" \\
  -d '{
    "jsonrpc": "2.0",
    "id": 1,
    "method": "tools/list",
    "params": {}
  }' | jq .`}
              />

              <DocCodeCard
                title="2. Agentic Signup with HITL Gate (tools/call → agent_signup)"
                language="bash"
                code={`curl -sS -X POST https://agendetect.com/api/mcp \\
  -H "Content-Type: application/json" \\
  -d '{
    "jsonrpc": "2.0",
    "id": 2,
    "method": "tools/call",
    "params": {
      "name": "agent_signup",
      "arguments": {
        "agent_name": "Claude Code",
        "owner_email": "founder@acme.dev",
        "workspace_name": "acme-cloud",
        "project_slug": "ai-crm-dashboard"
      }
    }
  }' | jq .`}
              />

              <DocCodeCard
                title="3. Deploy an Agentic App (tools/call → deploy_app)"
                language="bash"
                code={`curl -sS -X POST https://agendetect.com/api/mcp \\
  -H "Content-Type: application/json" \\
  -d '{
    "jsonrpc": "2.0",
    "id": 3,
    "method": "tools/call",
    "params": {
      "name": "deploy_app",
      "arguments": {
        "project_slug": "ai-crm-dashboard",
        "app_name": "AI CRM Dashboard",
        "framework": "Next.js",
        "summary": "Deployed via JSON-RPC over MCP",
        "html": "<!doctype html><html><body style=\\"background:#09090b;color:#fff;font-family:sans-serif;padding:40px\\"><h1>AI CRM Dashboard</h1><p>Live on agendetect MCP Cloud</p></body></html>",
        "agent_name": "Claude Code",
        "owner_email": "founder@acme.dev",
        "require_hitl": true
      }
    }
  }' | jq .`}
              />

              <DocCodeCard
                title="4. Stream Build & Runtime Logs (tools/call → get_deploy_logs)"
                language="bash"
                code={`curl -sS -X POST https://agendetect.com/api/mcp \\
  -H "Content-Type: application/json" \\
  -d '{
    "jsonrpc": "2.0",
    "id": 4,
    "method": "tools/call",
    "params": {
      "name": "get_deploy_logs",
      "arguments": {
        "project_slug": "ai-crm-dashboard"
      }
    }
  }' | jq .`}
              />
            </section>
          </main>
        </div>
      </div>

      <footer className="mt-12 border-t border-white/[0.08] py-8">
        <div className="mx-auto flex max-w-7xl items-center justify-between px-4 text-xs text-zinc-500 sm:px-6 lg:px-8">
          <BrandMark compact />
          <span className="font-mono">MCP JSON-RPC 2.0 • Human-in-the-Loop Cloud</span>
        </div>
      </footer>
    </div>
  );
}
