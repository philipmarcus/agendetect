'use client';

import React, { useState } from 'react';
import Link from 'next/link';
import {
  ArrowRight,
  ArrowUpRight,
  Check,
  CheckCircle2,
  Clock,
  Lock,
  Play,
  RotateCcw,
  ShieldCheck,
  Terminal,
  XCircle,
} from 'lucide-react';

export interface HitlRequest {
  id: string;
  approval_id?: string;
  kind?: string;
  type?: string;
  action?: string;
  tool?: string;
  status: 'pending' | 'approved' | 'rejected' | string;
  agent_name: string;
  agent_client?: string;
  owner_email?: string;
  workspace_name?: string;
  project_slug?: string;
  slug?: string;
  app_name?: string;
  framework?: string;
  summary?: string;
  description?: string;
  cost_estimate?: string;
  approval_url?: string;
  details?: {
    framework?: string;
    region?: string;
    estimated_cost?: string;
    env_keys?: string[];
    version?: string;
    files_count?: number;
  };
  created_at?: string | number;
  ts_ms?: number;
  resolved_at?: number;
  resolved_by?: string;
  decided_at?: string | number;
  decided_by?: string;
  env_keys?: string[];
}

export interface HostedApp {
  slug: string;
  project_slug?: string;
  name?: string;
  app_name?: string;
  framework: string;
  status: 'live' | 'awaiting_hitl' | 'pending_hitl' | 'rolled_back' | 'rejected' | string;
  live_url?: string;
  agent_name: string;
  owner_email?: string;
  region?: string;
  active_version?: string;
  version?: number | string;
  summary?: string;
  url?: string;
  deploy_time_ms?: number;
  deploy_ms?: number;
  created_at?: string | number;
  updated_at?: string | number;
  env_keys?: string[];
  logs?: string[];
}

export interface McpAuditLog {
  id?: string;
  ts?: number;
  tool?: string;
  tool_name?: string;
  method?: string;
  agent_name?: string;
  project_slug?: string;
  slug?: string;
  outcome?: 'ok' | 'hitl_required' | 'error' | string;
  status?: string;
  latency_ms?: number;
  duration_ms?: number;
  summary?: string;
  message?: string;
  created_at?: string | number;
  ts_ms?: number;
}

export interface HostingStats {
  live_apps: number;
  pending_approvals: number;
  total_mcp_deploys: number;
  avg_deploy_ms: number;
}

export interface HostingOverviewResponse {
  stats: HostingStats;
  approvals: HitlRequest[];
  apps: HostedApp[];
  audit_logs: McpAuditLog[];
  approval?: HitlRequest | null;
}

export function normalizeSlug(raw: string): string {
  const cleaned = raw
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return cleaned || 'agent-app';
}

export function getRequestId(req: HitlRequest): string {
  return req.id || req.approval_id || 'apr_unknown';
}

export function getRequestSlug(req: HitlRequest): string {
  return req.project_slug || req.slug || '';
}

export function getRequestActionLabel(req: HitlRequest): string {
  const kind = (req.kind || req.type || req.action || req.tool || 'deploy_app').toLowerCase();
  if (kind.includes('signup')) return 'Agent workspace signup';
  if (kind.includes('env')) return 'Update production secrets';
  if (kind.includes('rollback')) return 'Rollback production release';
  return 'Deploy production app';
}

export function getRequestToolBadge(req: HitlRequest): string {
  return req.kind || req.type || req.tool || req.action || 'deploy_app';
}

export function getAppSlug(app: HostedApp): string {
  return app.slug || app.project_slug || 'app';
}

export function getAppDisplayName(app: HostedApp): string {
  return app.app_name || app.name || getAppSlug(app);
}

export function formatAppVersion(v: number | string | undefined): string {
  if (v === undefined || v === null || v === '') return 'v1';
  const str = String(v);
  return str.startsWith('v') ? str : `v${str}`;
}

export function formatRelativeTime(ts?: string | number): string {
  if (!ts) return 'just now';
  const ms = typeof ts === 'number' ? (ts < 10_000_000_000 ? ts * 1000 : ts) : Date.parse(ts);
  if (Number.isNaN(ms)) return 'just now';
  const diffSec = Math.max(0, Math.floor((Date.now() - ms) / 1000));
  if (diffSec < 5) return 'just now';
  if (diffSec < 60) return `${diffSec}s ago`;
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)}m ago`;
  if (diffSec < 86400) return `${Math.floor(diffSec / 3600)}h ago`;
  return `${Math.floor(diffSec / 86400)}d ago`;
}

export async function callMcpTool<T = Record<string, unknown>>(
  name: string,
  args: Record<string, unknown>,
  id = 1
): Promise<{ data: T; latencyMs: number }> {
  const started = performance.now();
  const res = await fetch('/api/mcp', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id,
      method: 'tools/call',
      params: {
        name,
        arguments: args,
      },
    }),
  });

  const latencyMs = Math.max(12, Math.round(performance.now() - started));
  const json = await res.json();

  if (json?.error) {
    throw new Error(json.error.message || 'MCP JSON-RPC error');
  }

  const result = json?.result;
  if (result?.structuredContent) {
    return { data: result.structuredContent as T, latencyMs };
  }

  const textBlock = result?.content?.[0]?.text;
  if (typeof textBlock === 'string') {
    try {
      return { data: JSON.parse(textBlock) as T, latencyMs };
    } catch {
      // fall through
    }
  }

  return { data: (result ?? json) as T, latencyMs };
}

export function buildSampleAppHtml(opts: {
  appName: string;
  slug: string;
  framework: string;
  agentName: string;
  summary: string;
}): string {
  const safeTitle = opts.appName.replace(/[<>&"]/g, '');
  const safeFramework = opts.framework.replace(/[<>&"]/g, '');
  const safeAgent = opts.agentName.replace(/[<>&"]/g, '');
  const safeSummary = opts.summary.replace(/[<>&"]/g, '');

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${safeTitle} — Hosted on agendetect</title>
  <style>
    * { box-sizing: border-box; margin: 0; padding: 0; }
    body {
      background: #09090b;
      color: #f4f4f5;
      font-family: -apple-system, BlinkMacSystemFont, "Inter", "Segoe UI", Roboto, sans-serif;
      min-height: 100vh;
      padding: 32px 20px;
      -webkit-font-smoothing: antialiased;
    }
    .wrap { max-width: 960px; margin: 0 auto; }
    .topbar {
      display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between;
      gap: 12px; padding-bottom: 20px; border-bottom: 1px solid rgba(255,255,255,0.08);
    }
    .brand { display: flex; align-items: center; gap: 10px; }
    .cube {
      width: 28px; height: 28px; border-radius: 6px; background: #111113;
      border: 1px solid rgba(255,255,255,0.16); display: grid; place-items: center;
      font-weight: 600; font-size: 13px;
    }
    .badge {
      display: inline-flex; align-items: center; gap: 6px;
      padding: 4px 10px; border-radius: 999px; font-size: 12px;
      background: #111113; border: 1px solid rgba(255,255,255,0.1); color: #d4d4d8;
    }
    .dot { width: 7px; height: 7px; border-radius: 50%; background: #34d399; }
    .hero { margin-top: 28px; display: flex; flex-wrap: wrap; justify-content: space-between; align-items: flex-end; gap: 16px; }
    h1 { font-size: 26px; font-weight: 600; letter-spacing: -0.02em; }
    .sub { color: #a1a1aa; font-size: 14px; margin-top: 6px; max-width: 600px; }
    .btn {
      background: #ffffff; color: #09090b; border: none; border-radius: 8px;
      padding: 9px 15px; font-size: 13px; font-weight: 500; cursor: pointer;
    }
    .btn:hover { background: #e4e4e7; }
    .grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(200px, 1fr)); gap: 14px; margin-top: 24px; }
    .card {
      background: #111113; border: 1px solid rgba(255,255,255,0.08);
      box-shadow: inset 0 1px 0 rgba(255,255,255,0.04);
      border-radius: 12px; padding: 18px;
    }
    .label { color: #a1a1aa; font-size: 12px; }
    .val { font-size: 24px; font-weight: 600; margin-top: 6px; letter-spacing: -0.02em; }
    .delta { color: #34d399; font-size: 12px; margin-top: 4px; }
    .table-card { margin-top: 18px; overflow: hidden; }
    .table-head {
      display: flex; justify-content: space-between; align-items: center;
      padding-bottom: 14px; border-bottom: 1px solid rgba(255,255,255,0.08);
    }
    input {
      background: #09090b; border: 1px solid rgba(255,255,255,0.12); color: #fff;
      border-radius: 7px; padding: 7px 11px; font-size: 12px; width: 210px;
    }
    table { width: 100%; border-collapse: collapse; margin-top: 8px; font-size: 13px; }
    th { text-align: left; color: #71717a; font-weight: 500; padding: 10px 8px; border-bottom: 1px solid rgba(255,255,255,0.06); }
    td { padding: 12px 8px; border-bottom: 1px solid rgba(255,255,255,0.05); color: #e4e4e7; }
    .pill-ok { color: #34d399; background: rgba(52,211,153,0.1); border: 1px solid rgba(52,211,153,0.25); padding: 2px 8px; border-radius: 999px; font-size: 11px; }
    .pill-wait { color: #fbbf24; background: rgba(251,191,36,0.1); border: 1px solid rgba(251,191,36,0.25); padding: 2px 8px; border-radius: 999px; font-size: 11px; }
    .act { background: #18181b; color: #e4e4e7; border: 1px solid rgba(255,255,255,0.12); border-radius: 6px; padding: 4px 9px; font-size: 12px; cursor: pointer; }
    .act:hover { background: #27272a; }
    .footer { margin-top: 24px; display: flex; justify-content: space-between; color: #71717a; font-size: 12px; }
    a { color: #d4d4d8; text-decoration: none; }
    a:hover { color: #ffffff; text-decoration: underline; }
  </style>
</head>
<body>
  <div class="wrap">
    <div class="topbar">
      <div class="brand">
        <div class="cube">▲</div>
        <div>
          <div style="font-weight:600;font-size:14px;">${safeTitle}</div>
          <div style="font-size:11px;color:#71717a;">/apps/${opts.slug} • ${safeFramework}</div>
        </div>
      </div>
      <div class="badge">
        <span class="dot"></span>
        <span>Deployed by ${safeAgent} via MCP • HITL Approved</span>
      </div>
    </div>

    <div class="hero">
      <div>
        <h1>${safeTitle}</h1>
        <p class="sub">${safeSummary}</p>
      </div>
      <button class="btn" onclick="addRecord()">+ Run Autonomous Sync</button>
    </div>

    <div class="grid">
      <div class="card">
        <div class="label">Processed Volume (30d)</div>
        <div class="val" id="metric-vol">$142,850</div>
        <div class="delta">+18.4% automated accuracy</div>
      </div>
      <div class="card">
        <div class="label">Active Workflows</div>
        <div class="val" id="metric-count">4</div>
        <div class="delta">Zero manual interventions</div>
      </div>
      <div class="card">
        <div class="label">Edge Latency</div>
        <div class="val">19ms</div>
        <div class="delta">TLS 1.3 • agendetect MCP Cloud</div>
      </div>
    </div>

    <div class="card table-card">
      <div class="table-head">
        <div style="font-weight:600;font-size:14px;">Live Agentic Queue</div>
        <input id="filter" placeholder="Filter records..." oninput="renderRows()" />
      </div>
      <table>
        <thead>
          <tr>
            <th>Account</th>
            <th>Operation</th>
            <th>Amount</th>
            <th>Status</th>
            <th>Action</th>
          </tr>
        </thead>
        <tbody id="rows"></tbody>
      </table>
    </div>

    <div class="footer">
      <span>Hosted on <strong>agendetect</strong> — Agent-native MCP Cloud</span>
      <a href="/dashboard">Inspect in HITL Console →</a>
    </div>
  </div>

  <script>
    const items = [
      { account: 'Linear Systems Inc.', op: 'Q4 Enterprise Seat Expansion', amount: '$24,000', status: 'Settled' },
      { account: 'Raycast Labs', op: 'Usage Tier Reconciliation', amount: '$8,450', status: 'Pending Review' },
      { account: 'Vercel Partner Studio', op: 'Automated Invoice Match #1049', amount: '$19,200', status: 'Settled' },
      { account: 'Anthropic Research', op: 'Batch Compute Allocation', amount: '$41,200', status: 'Pending Review' },
    ];
    function renderRows() {
      const q = (document.getElementById('filter').value || '').toLowerCase();
      const tbody = document.getElementById('rows');
      tbody.innerHTML = items
        .map((item, idx) => ({ item, idx }))
        .filter(({ item }) => item.account.toLowerCase().includes(q) || item.op.toLowerCase().includes(q))
        .map(({ item, idx }) => \`
          <tr>
            <td style="font-weight:500;color:#fff;">\${item.account}</td>
            <td>\${item.op}</td>
            <td style="font-family:monospace;">\${item.amount}</td>
            <td><span class="\${item.status === 'Settled' ? 'pill-ok' : 'pill-wait'}">\${item.status}</span></td>
            <td>
              \${item.status === 'Settled'
                ? '<span style="color:#71717a;font-size:12px;">Verified ✓</span>'
                : '<button class="act" onclick="approveRow(' + idx + ')">Approve</button>'}
            </td>
          </tr>
        \`).join('');
      document.getElementById('metric-count').textContent = String(items.length);
    }
    function approveRow(i) {
      items[i].status = 'Settled';
      renderRows();
    }
    function addRecord() {
      const n = 1050 + items.length;
      items.unshift({
        account: 'New MCP Client #' + n,
        op: 'Autonomous Billing Webhook #' + n,
        amount: '$12,600',
        status: 'Pending Review'
      });
      renderRows();
    }
    renderRows();
  </script>
</body>
</html>`;
}

const AGENTS = ['Claude Code', 'Cursor', 'Antigravity', 'Codex'] as const;
const FRAMEWORKS = ['Next.js', 'React + Tailwind', 'FastAPI'] as const;

type DemoPhase = 'idle' | 'deploying' | 'pending' | 'approving' | 'live' | 'rejected';

interface DeployMcpResult {
  status?: 'live' | 'awaiting_hitl' | 'pending_hitl' | string;
  approval_id?: string;
  approval_url?: string;
  deploy_time_ms?: number;
  app?: HostedApp;
  approval?: HitlRequest;
  request?: HitlRequest;
}

export function LiveMcpDemo() {
  const [selectedAgent, setSelectedAgent] = useState<string>('Claude Code');
  const [appNameInput, setAppNameInput] = useState<string>('invoice-copilot');
  const [selectedFramework, setSelectedFramework] = useState<string>('Next.js');

  const [phase, setPhase] = useState<DemoPhase>('idle');
  const [activeSlug, setActiveSlug] = useState<string>('invoice-copilot');
  const [pendingRequest, setPendingRequest] = useState<HitlRequest | null>(null);
  const [liveDeployMs, setLiveDeployMs] = useState<number>(380);
  const [terminalLines, setTerminalLines] = useState<string[]>([]);
  const [errorText, setErrorText] = useState<string | null>(null);

  const computedSlug = normalizeSlug(appNameInput);

  const handleRunAgentDeploy = async () => {
    setErrorText(null);
    const baseSlug = normalizeSlug(appNameInput);
    const suffix = Math.floor(100 + Math.random() * 900);
    const uniqueSlug = `${baseSlug}-${suffix}`;
    setActiveSlug(uniqueSlug);
    setPhase('deploying');

    const summary = `${baseSlug} (${selectedFramework}) packaged and deployed autonomously by ${selectedAgent}.`;

    setTerminalLines([
      `$ # ${selectedAgent} invoking agendetect MCP Server over HTTPS`,
      `→ POST https://mcp.agendetect.com/mcp (JSON-RPC 2.0)`,
      JSON.stringify(
        {
          jsonrpc: '2.0',
          id: 2,
          method: 'tools/call',
          params: {
            name: 'deploy_app',
            arguments: {
              project_slug: uniqueSlug,
              app_name: baseSlug,
              framework: selectedFramework,
              agent_name: selectedAgent,
              owner_email: 'founder@acme.dev',
              require_hitl: true,
            },
          },
        },
        null,
        2
      ),
    ]);

    try {
      const html = buildSampleAppHtml({
        appName: baseSlug,
        slug: uniqueSlug,
        framework: selectedFramework,
        agentName: selectedAgent,
        summary,
      });

      const { data, latencyMs } = await callMcpTool<DeployMcpResult>(
        'deploy_app',
        {
          project_slug: uniqueSlug,
          app_name: baseSlug,
          framework: selectedFramework,
          summary,
          html,
          agent_name: selectedAgent,
          owner_email: 'founder@acme.dev',
          require_hitl: true,
        },
        2
      );

      const approvalObj: HitlRequest =
        data?.approval ||
        data?.request || {
          id: data?.approval_id || `apr_${Date.now().toString(36)}`,
          kind: 'deploy_app',
          type: 'deploy_app',
          status: 'pending',
          agent_name: selectedAgent,
          owner_email: 'founder@acme.dev',
          project_slug: uniqueSlug,
          app_name: baseSlug,
          framework: selectedFramework,
          summary,
        };

      const resolvedSlug =
        data?.app?.slug ||
        data?.app?.project_slug ||
        approvalObj.project_slug ||
        approvalObj.slug ||
        uniqueSlug;

      const reqId = data?.approval_id || getRequestId(approvalObj);
      setActiveSlug(resolvedSlug);
      setPendingRequest({ ...approvalObj, id: reqId });

      if (data?.status === 'live') {
        setLiveDeployMs(
          data?.deploy_time_ms || data?.app?.deploy_time_ms || data?.app?.deploy_ms || 380
        );
        setPhase('live');
        setTerminalLines((prev) => [
          ...prev,
          `← 200 OK (${latencyMs}ms)`,
          `● Live at https://agendetect.com/apps/${resolvedSlug}`,
        ]);
      } else {
        setPhase('pending');
        setTerminalLines((prev) => [
          ...prev,
          `← 200 OK (${latencyMs}ms) • status: "${data?.status || 'awaiting_hitl'}"`,
          `⏸ Paused: Waiting for Human-in-the-Loop approval (${reqId})`,
        ]);
      }
    } catch (err) {
      setPhase('idle');
      setErrorText(
        err instanceof Error ? err.message : 'Unable to reach /api/mcp right now.'
      );
    }
  };

  const handleDecision = async (decision: 'approved' | 'rejected') => {
    if (!pendingRequest) return;
    setErrorText(null);
    const reqId = getRequestId(pendingRequest);
    setPhase('approving');
    const started = performance.now();

    try {
      const res = await fetch('/api/hosting/approve', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          approval_id: reqId,
          decision,
          actor: 'founder@acme.dev',
        }),
      });

      const json = await res.json();
      if (!res.ok || json?.error) {
        throw new Error(json?.error || 'Failed to record HITL decision');
      }

      const elapsed = Math.round(performance.now() - started);
      const displayMs =
        json?.app?.deploy_time_ms ||
        json?.app?.deploy_ms ||
        Math.min(460, Math.max(240, elapsed || 380));
      const finalSlug =
        json?.app?.slug || json?.app?.project_slug || activeSlug;

      setActiveSlug(finalSlug);

      if (decision === 'approved') {
        setLiveDeployMs(displayMs);
        setPhase('live');
        setTerminalLines((prev) => [
          ...prev,
          `✓ HITL Approved (${reqId}) by founder@acme.dev`,
          `● Deployed & TLS provisioned in ${displayMs}ms → https://agendetect.com/apps/${finalSlug}`,
        ]);
      } else {
        setPhase('rejected');
        setTerminalLines((prev) => [
          ...prev,
          `✕ HITL Rejected (${reqId}) — deployment halted cleanly.`,
        ]);
      }
    } catch (err) {
      setPhase('pending');
      setErrorText(
        err instanceof Error ? err.message : 'Approval request failed.'
      );
    }
  };

  const handleReset = () => {
    setPhase('idle');
    setPendingRequest(null);
    setTerminalLines([]);
    setErrorText(null);
  };

  const approvalId = pendingRequest ? getRequestId(pendingRequest) : '';

  return (
    <div className="surface-card overflow-hidden rounded-2xl">
      {/* Top Window Chrome */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-white/[0.08] bg-[#0C0C0E] px-4 py-3 sm:px-6">
        <div className="flex items-center gap-3">
          <div className="flex items-center gap-1.5">
            <span className="h-2.5 w-2.5 rounded-full bg-zinc-700" />
            <span className="h-2.5 w-2.5 rounded-full bg-zinc-700" />
            <span className="h-2.5 w-2.5 rounded-full bg-zinc-700" />
          </div>
          <span className="font-mono text-xs text-zinc-400">
            Interactive MCP Loop • Real <code className="text-zinc-200">POST /api/mcp</code> Backend
          </span>
        </div>

        <div className="flex items-center gap-2 font-mono text-[11px]">
          <span
            className={
              phase === 'idle' || phase === 'deploying'
                ? 'font-medium text-white'
                : 'text-zinc-500'
            }
          >
            1. Agent Deploy
          </span>
          <span className="text-zinc-700">→</span>
          <span
            className={
              phase === 'pending' || phase === 'approving'
                ? 'font-medium text-amber-400'
                : 'text-zinc-500'
            }
          >
            2. HITL Gate
          </span>
          <span className="text-zinc-700">→</span>
          <span
            className={
              phase === 'live' ? 'font-medium text-emerald-400' : 'text-zinc-500'
            }
          >
            3. Live URL
          </span>
        </div>
      </div>

      {/* 2-Column Split */}
      <div className="grid divide-y divide-white/[0.08] lg:grid-cols-12 lg:divide-x lg:divide-y-0">
        {/* LEFT COLUMN: CODING AGENT TERMINAL (MCP CLIENT) */}
        <div className="flex flex-col justify-between p-5 sm:p-6 lg:col-span-7">
          <div className="space-y-4">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <Terminal className="h-4 w-4 text-zinc-400" />
                <span className="text-xs font-medium uppercase tracking-wider text-zinc-400">
                  Coding Agent — MCP Client
                </span>
              </div>
              <span className="rounded border border-white/[0.08] bg-[#09090B] px-2 py-0.5 font-mono text-[11px] text-zinc-400">
                JSON-RPC 2.0
              </span>
            </div>

            {/* Agent Selector Pills */}
            <div>
              <label className="block text-xs font-medium text-zinc-400">
                Select Coding Agent
              </label>
              <div className="mt-1.5 flex flex-wrap gap-1.5">
                {AGENTS.map((agent) => {
                  const active = selectedAgent === agent;
                  return (
                    <button
                      key={agent}
                      type="button"
                      onClick={() => setSelectedAgent(agent)}
                      disabled={phase === 'deploying' || phase === 'approving'}
                      className={`rounded-lg border px-3 py-1.5 text-xs font-medium transition-colors ${
                        active
                          ? 'border-white/25 bg-white text-zinc-950'
                          : 'border-white/[0.08] bg-[#09090B] text-zinc-300 hover:border-white/20 hover:text-white'
                      }`}
                    >
                      {agent}
                    </button>
                  );
                })}
              </div>
            </div>

            {/* App Name & Framework */}
            <div className="grid gap-3 sm:grid-cols-12">
              <div className="sm:col-span-7">
                <div className="flex items-center justify-between">
                  <label className="block text-xs font-medium text-zinc-400">
                    Application Slug
                  </label>
                  <button
                    type="button"
                    onClick={() =>
                      setAppNameInput((prev) =>
                        prev === 'invoice-copilot'
                          ? 'ai-crm-dashboard'
                          : 'invoice-copilot'
                      )
                    }
                    className="font-mono text-[11px] text-zinc-500 hover:text-zinc-300"
                  >
                    Try preset ↻
                  </button>
                </div>
                <input
                  type="text"
                  value={appNameInput}
                  onChange={(e) => setAppNameInput(e.target.value)}
                  placeholder="invoice-copilot"
                  disabled={phase === 'deploying' || phase === 'approving'}
                  className="mt-1.5 w-full rounded-lg border border-white/10 bg-[#09090B] px-3 py-2 font-mono text-xs text-white placeholder:text-zinc-600 focus:border-white/30 focus:outline-none"
                />
              </div>

              <div className="sm:col-span-5">
                <label className="block text-xs font-medium text-zinc-400">
                  Framework
                </label>
                <select
                  value={selectedFramework}
                  onChange={(e) => setSelectedFramework(e.target.value)}
                  disabled={phase === 'deploying' || phase === 'approving'}
                  className="mt-1.5 w-full rounded-lg border border-white/10 bg-[#09090B] px-3 py-2 text-xs text-white focus:border-white/30 focus:outline-none"
                >
                  {FRAMEWORKS.map((fw) => (
                    <option key={fw} value={fw}>
                      {fw}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            {/* Trigger Button */}
            <div className="flex flex-wrap items-center gap-3 pt-1">
              <button
                type="button"
                onClick={handleRunAgentDeploy}
                disabled={phase === 'deploying' || phase === 'approving'}
                className="group inline-flex items-center gap-2 rounded-lg bg-white px-4 py-2.5 text-xs font-medium text-zinc-950 transition-colors hover:bg-zinc-200 disabled:opacity-60"
              >
                <Play className="h-3.5 w-3.5 fill-zinc-950" />
                <span>
                  {phase === 'deploying'
                    ? 'Sending MCP tools/call...'
                    : phase === 'pending'
                    ? 'Re-send Agent Deploy via MCP →'
                    : 'Run Agent Deploy via MCP →'}
                </span>
              </button>

              {phase !== 'idle' && (
                <button
                  type="button"
                  onClick={handleReset}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-white/10 bg-zinc-900 px-3 py-2.5 text-xs font-medium text-zinc-300 transition-colors hover:border-white/20 hover:bg-zinc-800"
                >
                  <RotateCcw className="h-3.5 w-3.5" />
                  <span>Reset</span>
                </button>
              )}
            </div>

            {errorText && (
              <div className="rounded-lg border border-rose-500/25 bg-rose-500/10 px-3 py-2 text-xs text-rose-300">
                {errorText}
              </div>
            )}
          </div>

          {/* Live JSON-RPC Terminal Output */}
          <div className="mt-5 overflow-hidden rounded-xl border border-white/[0.08] bg-[#09090B]">
            <div className="flex items-center justify-between border-b border-white/[0.06] px-3.5 py-2 font-mono text-[11px] text-zinc-500">
              <span>mcp-client — {selectedAgent.toLowerCase().replace(/\s+/g, '-')}</span>
              <span>https://mcp.agendetect.com/mcp</span>
            </div>
            <pre className="max-h-64 overflow-auto p-3.5 font-mono text-[11.5px] leading-relaxed text-zinc-300">
              {terminalLines.length === 0 ? (
                <code>{`$ # Ready to invoke agendetect MCP server
POST https://mcp.agendetect.com/mcp
{
  "jsonrpc": "2.0",
  "id": 2,
  "method": "tools/call",
  "params": {
    "name": "deploy_app",
    "arguments": {
      "project_slug": "${computedSlug}",
      "framework": "${selectedFramework}",
      "agent_name": "${selectedAgent}",
      "require_hitl": true
    }
  }
}`}</code>
              ) : (
                <code>
                  {terminalLines.map((line, i) => {
                    const isPause = line.startsWith('⏸');
                    const isLive = line.startsWith('●') || line.startsWith('✓');
                    const isErr = line.startsWith('✕');
                    return (
                      <div
                        key={i}
                        className={
                          isPause
                            ? 'mt-1.5 font-medium text-amber-400'
                            : isLive
                            ? 'mt-1 font-medium text-emerald-400'
                            : isErr
                            ? 'mt-1 font-medium text-rose-400'
                            : ''
                        }
                      >
                        {line}
                      </div>
                    );
                  })}
                </code>
              )}
            </pre>
          </div>
        </div>

        {/* RIGHT COLUMN: HUMAN-IN-THE-LOOP GATE & LIVE APP OUTPUT */}
        <div className="flex flex-col justify-between bg-[#0E0E11] p-5 sm:p-6 lg:col-span-5">
          <div>
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <ShieldCheck className="h-4 w-4 text-zinc-400" />
                <span className="text-xs font-medium uppercase tracking-wider text-zinc-400">
                  Human-in-the-Loop Gate
                </span>
              </div>
              {phase === 'pending' || phase === 'approving' ? (
                <span className="inline-flex items-center gap-1.5 rounded-full border border-amber-400/25 bg-amber-400/10 px-2.5 py-0.5 font-mono text-[11px] font-medium text-amber-400">
                  <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-amber-400" />
                  Awaiting HITL Approval
                </span>
              ) : phase === 'live' ? (
                <span className="inline-flex items-center gap-1.5 rounded-full border border-emerald-400/25 bg-emerald-400/10 px-2.5 py-0.5 font-mono text-[11px] font-medium text-emerald-400">
                  <span className="h-1.5 w-1.5 rounded-full bg-emerald-400" />
                  Live in {liveDeployMs}ms
                </span>
              ) : (
                <span className="font-mono text-[11px] text-zinc-500">
                  1-Click Governance
                </span>
              )}
            </div>

            {/* STATE 1: IDLE / DEPLOYING */}
            {(phase === 'idle' || phase === 'deploying') && (
              <div className="mt-5 rounded-xl border border-white/[0.08] bg-[#111113] p-5 shadow-[inset_0_1px_0_rgba(255,255,255,0.04)]">
                <div className="flex h-9 w-9 items-center justify-center rounded-lg border border-white/10 bg-[#09090B]">
                  <Lock className="h-4 w-4 text-zinc-300" />
                </div>
                <h3 className="mt-4 text-base font-semibold tracking-tight text-white">
                  Your agent handles config &amp; packaging. You stay in control with one
                  approval click.
                </h3>
                <p className="mt-2 text-xs leading-relaxed text-zinc-400">
                  Click <span className="font-medium text-zinc-200">Run Agent Deploy via MCP</span>{' '}
                  on the left to trigger a real JSON-RPC deployment request. Production rollout
                  pauses automatically until you approve below.
                </p>

                <div className="mt-5 space-y-2.5 border-t border-white/[0.07] pt-4 text-xs text-zinc-400">
                  <div className="flex items-center gap-2.5">
                    <Check className="h-3.5 w-3.5 text-zinc-300" />
                    <span>Zero forms, API key copy-pasting, or manual YAML</span>
                  </div>
                  <div className="flex items-center gap-2.5">
                    <Check className="h-3.5 w-3.5 text-zinc-300" />
                    <span>Every account signup, secret change, and release is gated</span>
                  </div>
                  <div className="flex items-center gap-2.5">
                    <Check className="h-3.5 w-3.5 text-zinc-300" />
                    <span>Instant live `/apps/&lt;slug&gt;` URL upon human approval</span>
                  </div>
                </div>
              </div>
            )}

            {/* STATE 2: PENDING HITL APPROVAL CARD */}
            {(phase === 'pending' || phase === 'approving') && pendingRequest && (
              <div className="mt-5 rounded-xl border border-white/[0.12] bg-[#111113] p-5 shadow-[inset_0_1px_0_rgba(255,255,255,0.06)]">
                <div className="flex items-start justify-between gap-3">
                  <div>
                    <div className="text-sm font-semibold text-white">
                      Approval Requested by {pendingRequest.agent_name || selectedAgent}
                    </div>
                    <p className="mt-0.5 text-xs text-zinc-400">
                      Review target route and authorize production release.
                    </p>
                  </div>
                  <Clock className="h-4 w-4 shrink-0 text-amber-400" />
                </div>

                <dl className="mt-4 divide-y divide-white/[0.06] rounded-lg border border-white/[0.07] bg-[#09090B] px-3.5 text-xs">
                  <div className="flex items-center justify-between py-2.5">
                    <dt className="text-zinc-500">Agent</dt>
                    <dd className="font-medium text-zinc-200">
                      {pendingRequest.agent_name || selectedAgent}
                    </dd>
                  </div>
                  <div className="flex items-center justify-between py-2.5">
                    <dt className="text-zinc-500">Action</dt>
                    <dd className="font-medium text-zinc-200">Deploy production app</dd>
                  </div>
                  <div className="flex items-center justify-between py-2.5">
                    <dt className="text-zinc-500">Target</dt>
                    <dd className="font-mono text-[11px] text-white">
                      agendetect.com/apps/{activeSlug}
                    </dd>
                  </div>
                  <div className="flex items-center justify-between py-2.5">
                    <dt className="text-zinc-500">Framework</dt>
                    <dd className="text-zinc-300">
                      {pendingRequest.details?.framework ||
                        pendingRequest.framework ||
                        selectedFramework}
                    </dd>
                  </div>
                  <div className="flex items-center justify-between py-2.5">
                    <dt className="text-zinc-500">Cost</dt>
                    <dd className="text-zinc-300">
                      {pendingRequest.details?.estimated_cost ||
                        pendingRequest.cost_estimate ||
                        '$0.00 • Sandbox'}
                    </dd>
                  </div>
                </dl>

                <div className="mt-4 flex items-center gap-2.5">
                  <button
                    type="button"
                    onClick={() => handleDecision('approved')}
                    disabled={phase === 'approving'}
                    className="flex-1 rounded-lg bg-white px-4 py-2.5 text-xs font-medium text-zinc-950 transition-colors hover:bg-zinc-200 disabled:opacity-60"
                  >
                    {phase === 'approving' ? 'Provisioning...' : 'Approve & Deploy'}
                  </button>
                  <button
                    type="button"
                    onClick={() => handleDecision('rejected')}
                    disabled={phase === 'approving'}
                    className="rounded-lg border border-white/10 bg-zinc-900 px-4 py-2.5 text-xs font-medium text-zinc-200 transition-colors hover:border-white/20 hover:bg-zinc-800 disabled:opacity-60"
                  >
                    Reject
                  </button>
                </div>

                <div className="mt-3 flex items-center justify-between text-[11px] text-zinc-500">
                  <span className="font-mono">{approvalId}</span>
                  <Link
                    href={`/approve/${encodeURIComponent(approvalId)}`}
                    className="text-zinc-400 underline-offset-2 hover:text-white hover:underline"
                  >
                    Open standalone magic link →
                  </Link>
                </div>
              </div>
            )}

            {/* STATE 3: LIVE DEPLOYED OUTPUT */}
            {phase === 'live' && (
              <div className="mt-5 rounded-xl border border-white/[0.12] bg-[#111113] p-5 shadow-[inset_0_1px_0_rgba(255,255,255,0.06)]">
                <div className="flex items-center gap-2 text-emerald-400">
                  <CheckCircle2 className="h-4 w-4" />
                  <span className="font-mono text-xs font-medium">
                    ● Live in {liveDeployMs}ms
                  </span>
                </div>

                <h3 className="mt-2.5 text-base font-semibold tracking-tight text-white">
                  Application deployed &amp; serving traffic
                </h3>
                <p className="mt-1 text-xs leading-relaxed text-zinc-400">
                  Approved by human operator. Automatic TLS, edge routing, and MCP log
                  streaming are active.
                </p>

                <div className="mt-4 rounded-lg border border-white/[0.08] bg-[#09090B] p-3">
                  <div className="text-[11px] text-zinc-500">Production Endpoint</div>
                  <div className="mt-1 truncate font-mono text-xs text-white">
                    https://agendetect.com/apps/{activeSlug}
                  </div>
                </div>

                <div className="mt-4 space-y-2.5">
                  <a
                    href={`/apps/${encodeURIComponent(activeSlug)}`}
                    target="_blank"
                    rel="noreferrer"
                    className="flex w-full items-center justify-center gap-2 rounded-lg bg-white px-4 py-2.5 text-xs font-medium text-zinc-950 transition-colors hover:bg-zinc-200"
                  >
                    <span>Open Live Deployed App</span>
                    <ArrowUpRight className="h-3.5 w-3.5" />
                  </a>

                  <Link
                    href="/dashboard"
                    className="flex w-full items-center justify-center gap-1.5 rounded-lg border border-white/10 bg-zinc-900 px-4 py-2.5 text-xs font-medium text-zinc-200 transition-colors hover:border-white/20 hover:bg-zinc-800"
                  >
                    <span>Inspect in HITL Console</span>
                    <ArrowRight className="h-3.5 w-3.5" />
                  </Link>
                </div>
              </div>
            )}

            {/* STATE 4: REJECTED */}
            {phase === 'rejected' && (
              <div className="mt-5 rounded-xl border border-white/[0.08] bg-[#111113] p-5">
                <div className="flex items-center gap-2 text-zinc-300">
                  <XCircle className="h-4 w-4 text-rose-400" />
                  <span className="text-sm font-semibold text-white">
                    Deployment Denied by Operator
                  </span>
                </div>
                <p className="mt-2 text-xs leading-relaxed text-zinc-400">
                  The agent received a structured rejection response over MCP and halted
                  execution without modifying production resources.
                </p>
                <button
                  type="button"
                  onClick={handleReset}
                  className="mt-4 w-full rounded-lg border border-white/10 bg-zinc-900 px-4 py-2 text-xs font-medium text-zinc-200 transition-colors hover:border-white/20 hover:bg-zinc-800"
                >
                  Reset &amp; Try Again
                </button>
              </div>
            )}
          </div>

          <div className="mt-5 border-t border-white/[0.06] pt-3.5 flex items-center justify-between text-[11px] text-zinc-500">
            <span>Audit trail recorded in Console</span>
            <Link href="/dashboard" className="text-zinc-300 hover:text-white">
              View all requests →
            </Link>
          </div>
        </div>
      </div>
    </div>
  );
}
